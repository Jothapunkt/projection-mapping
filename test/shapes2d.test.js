'use strict';
// 2D shapes: polygon and curved plane shapes (3D scene), curved projector-space surfaces, their edit
// points (polygon vertices, bend point) and the simple-2d mapping mode.
const test = require('node:test');
const assert = require('node:assert');
const G = require('../src/shared/geometry');
const { SceneStore, normalizeState } = require('../src/main/state');
const RS = require('../src/main/calib/reshape');
const MODES = require('../src/shared/modes');

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('polygon shapes are flat, one-faced and triangulated', () => {
  const s = normalizeState({ shapes: [{ id: 'p', type: 'polygon', outline: [[0, 0], [0.4, 0], [0.4, 0.2], [0.2, 0.3], [0, 0.2]] }] }).shapes[0];
  assert.deepStrictEqual(Object.keys(s.faces), ['front']);
  const m = G.buildMesh(s);
  assert.strictEqual(m.indices.length / 3, 3);
  const b = G.meshBounds(m);
  assert.ok(near(b.min[2], 0) && near(b.max[2], 0));
  // Too few points fall back to the default outline.
  const d = normalizeState({ shapes: [{ type: 'polygon', outline: [[0, 0], [1, 1]] }] }).shapes[0];
  assert.ok(d.outline.length >= 3);
});

test('a curved plane keeps its corners and moves its middle by the bend', () => {
  const s = normalizeState({ shapes: [{ id: 'c', type: 'curved', size: { x: 0.4, y: 0.3 }, bend: { x: 0, y: 0, z: 0.05 }, segments: 8 }] }).shapes[0];
  const m = G.buildMesh(s);
  const P = m.positions;
  const pts = [];
  for (let i = 0; i < P.length; i += 3) pts.push([P[i], P[i + 1], P[i + 2]]);
  const has = (q) => pts.some((p) => near(p[0], q[0], 1e-6) && near(p[1], q[1], 1e-6) && near(p[2], q[2], 1e-6));
  assert.ok(has([-0.2, -0.15, 0]) && has([0.2, 0.15, 0]), 'corners stay in place');
  assert.ok(has([0, 0, 0.05]), 'middle bulges by bend.z');
  // Around the vertical axis: the left edge stays flat, the top edge bulges.
  assert.ok(has([-0.2, 0, 0]) && has([0, 0.15, 0.05]));
  // bendAxis x: around the horizontal axis.
  const h = G.buildMesh({ ...s, bendAxis: 'x' });
  const hp = [];
  for (let i = 0; i < h.positions.length; i += 3) hp.push([h.positions[i], h.positions[i + 1], h.positions[i + 2]]);
  assert.ok(hp.some((p) => near(p[0], -0.2) && near(p[1], 0) && near(p[2], 0.05)));
  // The texture is longer than the chord, so the face is a little wider than 0.4 / 0.3.
  assert.ok(G.faceAspect(m, 'front') > 0.4 / 0.3);
  // Its reshape cage is the flat rectangle (4 dots), not the bulge's bounding box.
  const cage = G.restCage(s);
  assert.ok(cage.corners.every((c) => c[2] === 0));
});

test('edit points: polygon vertices and the bend point round-trip through the reshape', () => {
  const poly = normalizeState({ shapes: [{ id: 'p', type: 'polygon', outline: [[0, 0], [0.4, 0], [0.2, 0.3]] }] }).shapes[0];
  const pts = G.editPoints(poly);
  assert.deepStrictEqual(pts.map((p) => p.name), ['v0', 'v1', 'v2']);
  const patch = G.editPointPatch(poly, pts[2], [0.25, 0.35, 0]);
  assert.deepStrictEqual(patch.outline[2], [0.25, 0.35]);
  // With a reshape, the shown point maps back to the stored one.
  const curved = normalizeState({ shapes: [{ id: 'c', type: 'curved', bend: { x: 0.01, y: 0, z: 0.03 }, deform: { corners: [[0.02, 0, 0], [0.02, 0, 0], [0, 0.01, 0], [0, 0.01, 0], [0.02, 0, 0], [0.02, 0, 0], [0, 0.01, 0], [0, 0.01, 0]] } }] }).shapes[0];
  const b = G.editPoints(curved)[0];
  assert.strictEqual(b.name, 'bend');
  const back = G.editPointPatch(curved, b, b.local);
  assert.ok(near(back.bend.x, 0.01, 1e-5) && near(back.bend.z, 0.03, 1e-5));
});

test('pm reshape moves polygon vertices in their plane and the bend point by projector pixels', () => {
  const store = new SceneStore(null);
  store.patchProjector({ position: { x: 0, y: 0.3, z: 2 }, rotation: { x: -5, y: 0, z: 0 }, fov: 30 });
  store.addShape({ id: 'p', type: 'polygon', outline: [[-0.1, 0], [0.1, 0], [0, 0.2]], position: { x: 0, y: 0.2, z: 0 }, rotation: { x: 0, y: 20, z: 0 } });
  store.addShape({ id: 'c', type: 'curved', size: { x: 0.3, y: 0.2 }, bend: { x: 0, y: 0, z: 0 }, position: { x: 0.4, y: 0.2, z: 0 } });
  const size = { width: 1920, height: 1080 };
  const before = RS.cage(store.get(), 'p', size);
  assert.deepStrictEqual(before.points.map((p) => p.name), ['v0', 'v1', 'v2']);
  store.patchShape('p', RS.movePoints(store.get(), 'p', [{ corner: 'v2', px: 10, py: -5 }], size));
  const after = RS.cage(store.get(), 'p', size);
  const a = before.points[2].projector;
  const b = after.points[2].projector;
  assert.ok(near(b.x - a.x, 10, 0.05) && near(b.y - a.y, -5, 0.05), `moved ${b.x - a.x}, ${b.y - a.y}`);
  assert.strictEqual(store.getShape('p').outline.length, 3);
  // Still in the polygon's plane.
  assert.ok(near(after.points[2].local.z, 0));
  // The bend point.
  const c0 = RS.cage(store.get(), 'c', size).points[0];
  store.patchShape('c', RS.movePoints(store.get(), 'c', [{ corner: 'bend', px: 0, py: 6 }], size));
  const c1 = RS.cage(store.get(), 'c', size).points[0];
  assert.ok(near(c1.projector.y - c0.projector.y, 6, 0.05));
  assert.ok(store.getShape('c').bend.y < 0, 'down in the image = down in the scene');
  assert.ok(RS.isPointMove({ corner: 'bend' }) && RS.isPointMove({ corner: 'v12' }) && !RS.isPointMove({ corner: 'top' }));
  assert.throws(() => RS.movePoints(store.get(), 'c', [{ corner: 'v0', dx: 0.01 }], size), /no point "v0"/);
});

test('live shape patches make one undo step', () => {
  const store = new SceneStore(null);
  store.addShape({ id: 'p', type: 'polygon', outline: [[0, 0], [1, 0], [0, 1]] });
  store.patchShape('p', { outline: [[0, 0], [1, 0], [0, 2]] }, { live: true });
  store.patchShape('p', { outline: [[0, 0], [1, 0], [0, 3]] }, { live: true });
  store.patchShape('p', { outline: [[0, 0], [1, 0], [0, 4]] });
  assert.deepStrictEqual(store.getShape('p').outline[2], [0, 4]);
  store.undo();
  assert.deepStrictEqual(store.getShape('p').outline[2], [0, 1]);
});

test('curved surfaces: the bend point is the middle, the outline follows corners and bend', () => {
  const corners = [[0.1, 0.1], [0.5, 0.1], [0.5, 0.4], [0.1, 0.4]];
  const P = G.curvedQuad(corners, [0.3, 0.3]);
  assert.deepStrictEqual(P(0.5, 0.5).map((v) => Math.round(v * 1e9) / 1e9), [0.3, 0.3]);
  assert.deepStrictEqual(P(0, 0), [0.1, 0.1]);
  // Bend down: the top and bottom edges bow down, the sides stay straight.
  assert.ok(near(P(0.5, 0)[1], 0.15) && near(P(0, 0.5)[0], 0.1));
  // A flat quad is the plain homography.
  const H = G.quadMap([[0, 0], [1, 0], [0.8, 1], [0.2, 1]]);
  assert.deepStrictEqual(H(1, 1), [0.8, 1]);

  const store = new SceneStore(null);
  store.addSurfaces([{ id: 'lamp', outline: corners, corners, bend: [0.3, 0.3] }]);
  const su = store.getSurface('lamp');
  assert.deepStrictEqual(su.bend, [0.3, 0.3]);
  assert.strictEqual(su.outline.length, 64);
  assert.ok(su.outline.some((p) => near(p[0], 0.3) && near(p[1], 0.15)));
  // Moving a corner re-derives the outline; bend null flattens it.
  store.patchSurface('lamp', { corners: [[0.05, 0.1], ...corners.slice(1)] });
  assert.ok(store.getSurface('lamp').outline.some((p) => near(p[0], 0.05) && near(p[1], 0.1)));
  store.patchSurface('lamp', { bend: null });
  assert.strictEqual(store.getSurface('lamp').bend, undefined);
  // A bend without corners is ignored.
  store.addSurfaces([{ id: 'poly', outline: [[0, 0], [0.2, 0], [0.1, 0.2]], bend: [0.1, 0.1] }]);
  assert.strictEqual(store.getSurface('poly').bend, undefined);
});

test('curved surfaces and 2D shapes survive a save and reload', () => {
  const s = normalizeState({
    shapes: [{ id: 'c', type: 'curved', bend: { z: 0.02 }, bendAxis: 'x' }, { id: 'p', type: 'polygon', outline: [[0, 0], [1, 0], [0, 1]] }],
    surfaces: [{ id: 'k', outline: [[0, 0], [1, 0], [1, 1], [0, 1]], corners: [[0, 0], [1, 0], [1, 1], [0, 1]], bend: [0.5, 0.6] }],
  });
  const again = normalizeState(JSON.parse(JSON.stringify(s)));
  assert.deepStrictEqual(again, s);
  assert.strictEqual(again.shapes[0].bendAxis, 'x');
});

test('the simple-2d mode exists and points to its AGENTS.md recipe', () => {
  const m = MODES.byId('simple-2d');
  assert.ok(m && /polygon/i.test(m.summary));
  const fs = require('fs');
  const path = require('path');
  const agents = fs.readFileSync(path.join(__dirname, '..', 'AGENTS.md'), 'utf8');
  for (const mode of MODES.MODES) assert.ok(agents.includes(`## Mode: ${mode.id}`), `AGENTS.md has "Mode: ${mode.id}"`);
});
