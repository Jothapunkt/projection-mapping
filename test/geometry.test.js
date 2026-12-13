'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('../src/shared/geometry');
const MC = require('../src/main/calib/meshcast');
const M = require('../src/main/calib/math');
const D = require('../src/main/calib/dots');
const { normalizeShape, normalizeState, SceneStore } = require('../src/main/state');
const { raycast, landmarkPoints, modelEdges, projectLandmarks, occluded } = require('../src/main/calib/model');
const { createSimulation } = require('../src/main/calib/sim');
const { calibrate } = require('../src/main/calib/solve');
const { shapeGeometry } = require('../src/main/calib/geometryinfo');

function volume(m) {
  const P = m.positions;
  const I = m.indices;
  let v = 0;
  for (let k = 0; k < I.length; k += 3) {
    const [a, b, c] = [I[k] * 3, I[k + 1] * 3, I[k + 2] * 3];
    v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  return v;
}

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);

test('closed shapes have outward triangles and the right volume', () => {
  const cases = [
    [{ type: 'cuboid', size: { x: 1, y: 2, z: 3 } }, 6, 1e-9],
    [{ type: 'cylinder', radius: 1, height: 2, segments: 256 }, 2 * Math.PI, 0.01],
    [{ type: 'cylinder', radius: 1, radiusTop: 0, height: 3, segments: 256 }, Math.PI, 0.01],
    [{ type: 'sphere', radius: 1, segments: 128 }, (4 / 3) * Math.PI, 0.01],
    [{ type: 'wedge', size: { x: 1, y: 1, z: 1 } }, 0.5, 1e-9],
    [{ type: 'extrusion', outline: [[0, 0], [1, 0], [1, 1], [0.5, 0.3], [0, 1]], depth: 2 }, 1.3, 1e-6],
    [{ type: 'extrusion', outline: [[0, 1], [0.5, 0.3], [1, 1], [1, 0], [0, 0]], depth: 2 }, 1.3, 1e-6], // clockwise input
  ];
  for (const [s, v, tol] of cases) close(volume(G.buildMesh(normalizeShape(s))), v, tol, s.type);
  // Rounded box: slightly less than the sharp box.
  const rb = volume(G.buildMesh(normalizeShape({ type: 'cuboid', size: { x: 1, y: 1, z: 1 }, bevel: 0.1 })));
  assert.ok(rb < 1 && rb > 0.97, `${rb}`);
});

test('state keeps the geometry of every shape type and rejects unknown types', () => {
  const store = new SceneStore(null);
  const lathe = store.addShape({ type: 'lathe', profile: [{ r: 0, y: 0 }, { r: 0.05, y: 0 }, [0.04, 0.2]] });
  assert.deepStrictEqual(lathe.profile, [[0, 0], [0.05, 0], [0.04, 0.2]]);
  assert.deepStrictEqual(lathe.faces && Object.keys(lathe.faces), ['side', 'top', 'bottom']);
  assert.strictEqual(lathe.id, 'lathe1');
  const m = store.addShape({ type: 'mesh', model: 'cup.stl', scale: 0.001, points: { handle: [0.05, 0.08, 0] } });
  assert.deepStrictEqual(m.scale, { x: 0.001, y: 0.001, z: 0.001 });
  assert.deepStrictEqual(m.points.handle, { x: 0.05, y: 0.08, z: 0 });
  const cone = store.addShape({ type: 'cylinder', radius: 0.1, radiusTop: 0 });
  assert.strictEqual(cone.radiusTop, 0);
  assert.strictEqual(store.patchShape(cone.id, { radiusTop: null }).radiusTop, undefined);
  const box = store.patchShape('box1', { bevel: 1 });
  assert.strictEqual(box.bevel, 0.15); // limited to half the smallest size
  assert.throws(() => store.addShape({ type: 'torus' }), /Unknown shape type/);
  assert.deepStrictEqual(Object.keys(store.addShape({ type: 'wedge' }).faces), ['slope', 'back', 'bottom', 'left', 'right']);
});

test('raycast hits curved and meshed shapes where they really are', () => {
  const state = normalizeState({
    shapes: [
      { id: 'ball', type: 'sphere', radius: 0.1, segments: 96, position: { x: 0, y: 0.1, z: 0 } },
      { id: 'vase', type: 'lathe', profile: [[0, 0], [0.05, 0], [0.08, 0.1], [0.03, 0.25], [0, 0.25]], position: { x: 0.5, y: 0, z: 0 } },
      { id: 'ramp', type: 'wedge', size: { x: 0.2, y: 0.1, z: 0.2 }, position: { x: -0.5, y: 0.05, z: 0 } },
    ],
  });
  const ball = raycast(state, { x: 0, y: 0.1, z: 2 }, { x: 0, y: 0, z: -1 });
  assert.strictEqual(ball.surface, 'ball:surface');
  close(ball.point.z, 0.1, 0.001);
  close(ball.normal.z, 1, 0.01);
  // The vase is widest (r = 0.08) at y = 0.1.
  const vase = raycast(state, { x: 0.5, y: 0.1, z: 2 }, { x: 0, y: 0, z: -1 });
  assert.strictEqual(vase.surface, 'vase:side');
  close(vase.point.z, 0.08, 0.001);
  // Down onto the ramp's slope at its middle: height 0.05.
  const ramp = raycast(state, { x: -0.5, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }, { floor: false });
  assert.strictEqual(ramp.surface, 'ramp:slope');
  close(ramp.point.y, 0.05, 1e-6);
  // Edge distance: the middle of the slope is far from its borders, a hit near the side is not.
  assert.ok(ramp.edgeDistance > 0.09);
  const near = raycast(state, { x: -0.595, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }, { floor: false });
  close(near.edgeDistance, 0.005, 1e-4);
});

test('landmarks and wireframes exist for every new shape type', () => {
  const state = normalizeState({
    shapes: [
      { id: 'ball', type: 'sphere', radius: 0.1 },
      { id: 'cone', type: 'cylinder', radius: 0.1, radiusTop: 0, height: 0.2 },
      { id: 'ramp', type: 'wedge' },
      { id: 'vase', type: 'lathe', profile: [[0, 0], [0.05, 0], [0.05, 0.2]] },
      { id: 'sign', type: 'extrusion', outline: [[0, 0], [0.2, 0], [0.1, 0.15]], depth: 0.01, points: { tip: [0.1, 0.15, 0.005] } },
    ],
  });
  const names = landmarkPoints(state).map((l) => l.name);
  for (const n of ['ball:top', 'cone:top-center', 'cone:bottom-front', 'ramp:top-back-left', 'vase:p1-front', 'vase:top-center', 'sign:front-2', 'sign:back-0', 'sign:tip']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('cone:top-front')); // a pointed cone has no top rim
  // The sphere has no creases; seen from a camera it gets a silhouette.
  const view = { position: { x: 0, y: 0.5, z: 2 } };
  const ballOnly = normalizeState({ shapes: [{ id: 'ball', type: 'sphere', radius: 0.1 }] });
  assert.strictEqual(modelEdges(ballOnly).length, 0);
  assert.ok(modelEdges(ballOnly, view).length > 20);
  assert.ok(modelEdges(state).length > 10);
});

// ---------- model files ----------
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pm-models-'));
}

const CUBE_OBJ = `# unit cube
v -0.5 -0.5 -0.5
v 0.5 -0.5 -0.5
v 0.5 0.5 -0.5
v -0.5 0.5 -0.5
v -0.5 -0.5 0.5
v 0.5 -0.5 0.5
v 0.5 0.5 0.5
v -0.5 0.5 0.5
f 1 4 3 2
f 5 6 7 8
f 1 2 6 5
f 4 8 7 3
f 1 5 8 4
f 2 3 7 6
`;

function stlBinary(mesh) {
  const n = mesh.indices.length / 3;
  const buf = Buffer.alloc(84 + n * 50);
  buf.writeUInt32LE(n, 80);
  for (let t = 0; t < n; t++) {
    for (let k = 0; k < 3; k++) {
      const v = mesh.indices[t * 3 + k] * 3;
      for (let a = 0; a < 3; a++) buf.writeFloatLE(mesh.positions[v + a], 84 + t * 50 + 12 + k * 12 + a * 4);
    }
  }
  return buf;
}

function glb(mesh, translation) {
  const pos = Buffer.from(mesh.positions.buffer.slice(0));
  const idx = Buffer.from(new Uint32Array(mesh.indices).buffer);
  const bin = Buffer.concat([pos, idx]);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, translation }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.length }, { buffer: 0, byteOffset: pos.length, byteLength: idx.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: mesh.positions.length / 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5125, count: mesh.indices.length, type: 'SCALAR' },
    ],
  };
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const ch = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([head, ch(js.length, 0x4e4f534a), js, ch(bin.length, 0x004e4942), bin]);
}

test('OBJ, STL, PLY and GLB files parse to the same solid', () => {
  const cube = G.parseModel('cube.obj', Buffer.from(CUBE_OBJ));
  close(volume(cube), 1, 1e-9, 'obj');
  const box = G.buildMesh(normalizeShape({ type: 'cuboid', size: { x: 1, y: 1, z: 1 } }));
  close(volume(G.parseModel('cube.stl', stlBinary(box))), 1, 1e-6, 'stl binary');
  const ascii = `solid t\n facet normal 0 0 1\n outer loop\n vertex 0 0 0\n vertex 1 0 0\n vertex 0 1 0\n endloop\n endfacet\nendsolid t\n`;
  assert.strictEqual(G.parseModel('t.stl', Buffer.from(ascii)).indices.length, 3);
  const ply = `ply\nformat ascii 1.0\nelement vertex 8\nproperty float x\nproperty float y\nproperty float z\nelement face 6\nproperty list uchar int vertex_indices\nend_header\n${CUBE_OBJ.split('\n').filter((l) => l.startsWith('v ')).map((l) => l.slice(2)).join('\n')}\n${CUBE_OBJ.split('\n').filter((l) => l.startsWith('f ')).map((l) => '4 ' + l.slice(2).split(' ').map((x) => x - 1).join(' ')).join('\n')}\n`;
  close(volume(G.parseModel('cube.ply', Buffer.from(ply))), 1, 1e-9, 'ply');
  const g = G.parseModel('cube.glb', glb(box, [0, 2, 0]));
  close(volume(g), 1, 1e-6, 'glb');
  assert.ok(Math.min(...Array.from(g.positions).filter((_, i) => i % 3 === 1)) > 1.49); // node translation applied
  // OBJ written by toOBJ reads back the same.
  close(volume(G.parseModel('x.obj', Buffer.from(G.toOBJ(G.buildMesh(normalizeShape({ type: 'sphere', radius: 0.5 })))))), (4 / 3) * Math.PI * 0.125, 0.01);
});

test('mesh shapes load from the model folder, scale, anchor and raycast', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'cube.obj'), CUBE_OBJ);
  MC.setModelDir(dir);
  const state = normalizeState({ shapes: [{ id: 'm', type: 'mesh', model: 'cube.obj', scale: 0.2, anchor: 'bottom', position: { x: 0, y: 0, z: 0 } }] });
  const hit = raycast(state, { x: 0, y: 0.1, z: 2 }, { x: 0, y: 0, z: -1 }, { floor: false });
  assert.strictEqual(hit.surface, 'm:surface');
  close(hit.point.z, 0.1, 1e-6);
  const top = raycast(state, { x: 0.05, y: 2, z: 0 }, { x: 0, y: -1, z: 0 }, { floor: false });
  close(top.point.y, 0.2, 1e-6); // anchor bottom: sits on y = 0
  const names = landmarkPoints(state).map((l) => l.name);
  assert.ok(names.includes('m:max-y'));
  const info = shapeGeometry(state, 'm');
  close(info.worldBounds.size.y, 0.2, 1e-6);
  assert.strictEqual(info.model.triangles, 12);
  // Missing model: no hit, no crash.
  const missing = normalizeState({ shapes: [{ id: 'x', type: 'mesh', model: 'nope.obj' }] });
  assert.strictEqual(raycast(missing, { x: 0, y: 0, z: 2 }, { x: 0, y: 0, z: -1 }, { floor: false }), null);
  MC.setModelDir(null);
});

test('end to end: calibration works on a scene of curved shapes', () => {
  const state = normalizeState({
    projector: { position: { x: 0, y: 0.5, z: 2 }, rotation: { x: -8, y: 0, z: 0 }, fov: 30 },
    shapes: [
      { id: 'box1', type: 'cuboid', bevel: 0.01, size: { x: 0.3, y: 0.3, z: 0.3 }, position: { x: -0.3, y: 0.15, z: 0 }, rotation: { x: 0, y: 20, z: 0 } },
      { id: 'ball', type: 'sphere', radius: 0.12, position: { x: 0.3, y: 0.12, z: 0.05 } },
      { id: 'vase', type: 'lathe', profile: [[0, 0], [0.07, 0], [0.1, 0.1], [0.05, 0.3], [0, 0.3]], position: { x: 0.02, y: 0, z: -0.15 } },
    ],
  });
  const truth = { ...state.projector, position: { x: 0.04, y: 0.55, z: 1.95 }, rotation: { x: -10.5, y: 1.5, z: 0.8 }, fov: 27, lensShift: { x: 0, y: 0.1 }, width: 1280, height: 720 };
  const camPos = { x: 0.6, y: 0.9, z: 1.6 };
  const d = M.norm(M.sub({ x: 0, y: 0.15, z: 0 }, camPos));
  const camera = { position: camPos, rotation: { x: Math.asin(d.y) / M.DEG, y: Math.atan2(-d.x, -d.z) / M.DEG, z: 0 }, fov: 45, lensShift: { x: 0, y: 0 }, width: 800, height: 450 };
  const sim = createSimulation({ state, projector: truth, camera, supersample: 1 });
  const layout = D.dotLayout({ cols: 24, rows: 14 }, 1280, 720);
  const frames = { bits: [] };
  for (const f of D.frameSequence(layout)) {
    const img = sim.render(D.frameSpec(layout, f));
    if (f.show === 'bit') (frames.bits[f.bit] ||= {})[f.value ? 'on' : 'off'] = img;
    else frames[f.name] = img;
  }
  const landmarks = projectLandmarks(state, camera)
    .filter((l) => l.pixel && /^(box1|ball):/.test(l.name) && !occluded(state, camera.position, l.world, { floor: false }))
    .filter((l) => l.pixel.x > 0 && l.pixel.y > 0 && l.pixel.x < 800 && l.pixel.y < 450)
    .map((l) => ({ point: l.name, u: l.pixel.x / 800, v: l.pixel.y / 450 }));
  assert.ok(landmarks.length >= 6, `${landmarks.length} landmarks`);
  const res = calibrate({ state, frames, layout, landmarks, options: { snap: false } });
  assert.ok(res.error.rms < 1.5, `rms ${res.error.rms}`);
  for (const s of ['ball:surface', 'vase:side']) assert.ok(res.perSurface[s] && res.perSurface[s].inliers > 0, `dots on ${s}: ${JSON.stringify(res.perSurface)}`);
  assert.ok(M.len(M.sub(res.projector.position, truth.position)) < 0.05, `projector off by ${M.len(M.sub(res.projector.position, truth.position))} m`);
});
