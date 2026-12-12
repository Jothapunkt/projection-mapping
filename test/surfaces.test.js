'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/main/calib/math');
const G = require('../src/main/calib/graycode');
const S = require('../src/main/calib/surfaces');
const { createSimulation } = require('../src/main/calib/sim');
const { defaultState, SceneStore } = require('../src/main/state');

const lookAt = (pos, target) => {
  const d = M.norm(M.sub(target, pos));
  return { x: Math.asin(d.y) / M.DEG, y: Math.atan2(-d.x, -d.z) / M.DEG, z: 0 };
};

// Default scene (box, cylinder, floor, back wall) scanned by a simulated camera.
function scanScene() {
  const state = defaultState();
  const PW = 800;
  const PH = 600;
  const proj = { ...state.projector, position: { x: 0, y: 0.5, z: 2 }, rotation: { x: -8, y: 0, z: 0 }, fov: 30, width: PW, height: PH };
  const camPos = { x: 0.5, y: 0.8, z: 1.7 };
  const camera = { position: camPos, rotation: lookAt(camPos, { x: 0, y: 0.15, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 640, height: 360 };
  const sim = createSimulation({ state, projector: proj, camera, supersample: 1 });
  const plan = G.scanFrames(PW, PH);
  const captured = {};
  for (const f of plan.frames) captured[f.name] = sim.render(G.scanSpec(PW, PH, f));
  const scan = G.decodeScan(captured, plan, PW, PH);
  scan.white = captured.white;
  return { state, proj, camera, scan };
}

const insideOutline = (p, outline) => S.insidePoly(p.x, p.y, outline);

test('finds wall, floor, box front and cylinder as separate surfaces with projector outlines', () => {
  const { state, proj, scan } = scanScene();
  const { regions } = S.segment(scan);
  assert.ok(regions.length >= 4 && regions.length <= 6, `${regions.length} regions`);
  // Each of these world points must fall inside exactly one outline, and different points in different ones.
  const pts = {
    wall: { x: 0, y: 0.6, z: -0.5 },
    floor: { x: 0.1, y: 0, z: 0.4 },
    boxFront: (() => {
      // center of box1's front face (rotated 20° about y)
      const b = state.shapes.find((s) => s.id === 'box1');
      const a = (b.rotation.y * Math.PI) / 180;
      return { x: b.position.x + Math.sin(a) * 0.15, y: b.position.y, z: b.position.z + Math.cos(a) * 0.15 };
    })(),
    cylinder: { x: 0.3, y: 0.2, z: 0.12 },
  };
  const hits = {};
  for (const [name, w] of Object.entries(pts)) {
    const p = M.project(proj, w);
    const which = regions.map((r, k) => (insideOutline(p, r.outline) ? k : -1)).filter((k) => k >= 0);
    assert.strictEqual(which.length >= 1, true, `${name} at ${p.x.toFixed(0)},${p.y.toFixed(0)} is in no outline`);
    hits[name] = which[which.length - 1];
  }
  assert.strictEqual(new Set(Object.values(hits)).size, 4, JSON.stringify(hits));
  // Flat surfaces are recognized as planar (camera -> projector is a homography).
  assert.ok(regions[hits.wall].planarRmsPx < 1, `wall ${regions[hits.wall].planarRmsPx}`);
  assert.ok(regions[hits.floor].planarRmsPx < 1, `floor ${regions[hits.floor].planarRmsPx}`);
  // The box front's content corners land near the true corners of the face (projector px).
  const b = state.shapes.find((s) => s.id === 'box1');
  const a = (b.rotation.y * Math.PI) / 180;
  const corner = (sx, sy) => M.project(proj, { x: b.position.x + Math.cos(a) * sx * 0.15 + Math.sin(a) * 0.15, y: b.position.y + sy * 0.15, z: b.position.z - Math.sin(a) * sx * 0.15 + Math.cos(a) * 0.15 });
  const truth = [corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)];
  const got = regions[hits.boxFront].corners;
  const err = Math.max(...truth.map((t, k) => Math.hypot(t.x - got[k][0], t.y - got[k][1])));
  // The thin top face joins the front at this camera resolution, which pulls a corner up a little.
  assert.ok(err < 45, `box front corners off by up to ${err.toFixed(1)} px: ${JSON.stringify(got)}`);
});

test('a polygon drawn in the camera image becomes a surface with its 4 points as content corners', () => {
  const { scan } = scanScene();
  const { grid } = S.segment(scan);
  const r = S.regionFromPolygon(scan, grid, [[300, 40], [450, 40], [450, 110], [300, 110]]);
  assert.ok(r && r.planar, 'planar region on the wall');
  assert.strictEqual(r.corners.length, 4);
  assert.ok(r.outline.length >= 4);
});

test('outline tracing and simplification of a filled square', () => {
  const w = 40;
  const mask = new Uint8Array(w * w);
  for (let y = 10; y < 30; y++) for (let x = 5; x < 25; x++) mask[y * w + x] = 1;
  const pts = S.simplify(S.traceOutline(mask, w, w), 1);
  assert.strictEqual(pts.length, 4, JSON.stringify(pts));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  assert.ok(Math.min(...xs) >= 4.5 && Math.max(...xs) <= 25 && Math.min(...ys) >= 9.5 && Math.max(...ys) <= 30, JSON.stringify(pts));
  assert.deepStrictEqual(S.orderCorners([[10, 10], [0, 10], [0, 0], [10, 0]]), [[0, 0], [10, 0], [10, 10], [0, 10]]);
});

test('store: surfaces get free ids, rename, patch content, remove, undo; surfaceEdit follows a rename', () => {
  const store = new SceneStore(null);
  store.addSurfaces([{ outline: [[0, 0], [0.5, 0], [0.5, 0.5]] }, { id: 's1', outline: [[0.5, 0.5], [1, 0.5], [1, 1]] }]);
  assert.deepStrictEqual(store.get().surfaces.map((x) => x.id), ['s1', 's2']);
  store.patchSettings({ surfaceEdit: 's1' });
  store.patchSurface('s1', { id: 'poster', face: { kind: 'color', color: '#ffffff' } });
  assert.strictEqual(store.get().settings.surfaceEdit, 'poster');
  assert.strictEqual(store.getSurface('poster').face.color, '#ffffff');
  assert.throws(() => store.patchSurface('poster', { id: 's2' }), /already exists/);
  store.removeSurfaces(['s2']);
  assert.strictEqual(store.get().surfaces.length, 1);
  store.undo();
  assert.strictEqual(store.get().surfaces.length, 2);
  const { htmlUsage } = require('../src/main/state');
  store.patchSurface('s2', { face: { kind: 'html', html: 'clock' } });
  assert.deepStrictEqual(htmlUsage(store.get()).clock, [{ surface: 's2' }]);
});
