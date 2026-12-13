'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/main/calib/math');
const AN = require('../src/main/calib/anchor');
const { createSimulation } = require('../src/main/calib/sim');
const { createCalibrator } = require('../src/main/calib/runner');
const { defaultState, SceneStore } = require('../src/main/state');

const lookAt = (pos, target) => {
  const d = M.norm(M.sub(target, pos));
  return { x: Math.asin(d.y) / M.DEG, y: Math.atan2(-d.x, -d.z) / M.DEG, z: 0 };
};

const PW = 800;
const PH = 600;
const truth = defaultState(); // box1: 0.3 m cube at (-0.3, 0.15, 0), yaw 20
const proj = { ...truth.projector, position: { x: 0.05, y: 0.55, z: 2.1 }, rotation: { x: -9, y: 1, z: 0.5 }, fov: 30, lensShift: { x: 0, y: 0.08 }, width: PW, height: PH };
const camPos = { x: 0.5, y: 0.8, z: 1.7 };
const camera = { position: camPos, rotation: lookAt(camPos, { x: 0, y: 0.15, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 640, height: 360 };

function setup() {
  const store = new SceneStore(null);
  // The model knows the box, but the projector only roughly (and the fov is off).
  store.replace({ ...store.get(), projector: { ...store.get().projector, position: { x: 0, y: 0.5, z: 2 }, rotation: { x: -8, y: 0, z: 0 }, fov: 27, lensShift: { x: 0, y: 0 } } });
  const sim = createSimulation({ state: truth, projector: proj, camera, supersample: 1 });
  let spec = null;
  const io = {
    outputSize: async () => ({ width: PW, height: PH }),
    webcamSize: async () => ({ width: 640, height: 360 }),
    showPattern: async (s) => {
      spec = s;
    },
    grabFrame: async () => sim.render(spec),
  };
  return { store, cal: createCalibrator(store, io) };
}

// What the user does on the projector: drag the corners onto the real corners of the face.
function drag(store, id) {
  const su = store.getSurface(id);
  const a = su.source.anchor;
  const state = store.get();
  const view = M.prepared(proj);
  const corners = AN.faceCorners(state, state.shapes.find((s) => s.id === a.shape), a.face).map((p) => {
    const q = M.project(view, p);
    return [q.x / PW, q.y / PH];
  });
  store.patchSurface(id, { corners });
}

test('cuboid face corners go around the face, seen from outside', () => {
  const st = defaultState();
  const box = st.shapes.find((s) => s.id === 'box1');
  for (const face of AN.FACES) {
    const c = AN.faceCorners(st, box, face);
    const pl = AN.facePlane(c);
    const out = M.sub(M.scale(M.add(c[0], c[2]), 0.5), box.position);
    assert.ok(M.dot(pl.n, out) > 0, `${face}: normal points out`);
    const s = AN.faceSize(c);
    assert.ok(Math.abs(s.width - 0.3) < 1e-9 && Math.abs(s.height - 0.3) < 1e-9);
  }
});

test('one anchor face gives the projector pose, two give fov and lens shift too', async () => {
  const { store, cal } = setup();
  const r = await cal.anchorAdd({ shape: 'box1', face: 'front' });
  assert.strictEqual(r.id, 'box1-front');
  assert.strictEqual(store.get().settings.surfaceEdit, 'box1-front');
  drag(store, 'box1-front');
  // The outline follows the dragged corners.
  assert.deepStrictEqual(store.getSurface('box1-front').outline, store.getSurface('box1-front').corners);
  await cal.anchorAdd({ shape: 'box1', face: 'top' });
  drag(store, 'box1-top');
  await cal.anchorAdd({ shape: 'box1', face: 'right' });
  drag(store, 'box1-right');
  const s = await cal.anchorSolve();
  const p = store.get().projector;
  assert.ok(s.error.max < 0.5, `max ${s.error.max} px`);
  assert.ok(Math.abs(p.fov - 30) < 0.5, `fov ${p.fov}`);
  assert.ok(M.len(M.sub(p.position, proj.position)) < 0.02, JSON.stringify(p.position));
  assert.ok(Math.abs(p.rotation.x - proj.rotation.x) < 0.5 && Math.abs(p.rotation.y - proj.rotation.y) < 0.5, JSON.stringify(p.rotation));
  // Solved: the anchors are hidden and editing stops.
  assert.ok(cal.anchors().every((a) => !a.visible));
  assert.ok(!store.get().settings.surfaceEdit);
});

test('a new anchor shape from measured sizes, then the webcam pose from a scan', async () => {
  const { store, cal } = setup();
  await assert.rejects(cal.anchorAdd({ shape: 'shelf' }), /width and height/);
  const r = await cal.anchorAdd({ shape: 'shelf', width: 0.8, height: 1.2, depth: 0.3, z: -0.4 });
  const shelf = store.get().shapes.find((s) => s.id === 'shelf');
  assert.deepStrictEqual(shelf.size, { x: 0.8, y: 1.2, z: 0.3 });
  assert.ok(Math.abs(shelf.position.y - 0.6) < 1e-9 && Math.abs(shelf.position.z - -0.55) < 1e-9);
  assert.strictEqual(r.width, 0.8);

  // Webcam pose: the projector is known from box1's faces (as above), then a scan.
  for (const face of ['front', 'top', 'right']) {
    await cal.anchorAdd({ shape: 'box1', face });
    drag(store, `box1-${face}`);
  }
  store.removeShape('shelf');
  store.removeSurfaces(['shelf-front']);
  await cal.anchorSolve();
  await cal.runScan({ settleMs: 0 });
  const c = await cal.anchorCamera({ cameraFov: 45 });
  const cam = store.get().calibration.camera;
  assert.ok(c.error.median < 1, `median ${c.error.median} px`);
  assert.ok(M.len(M.sub(cam.position, camPos)) < 0.03, JSON.stringify(cam.position));
});

test('with the projector fov known, one face is enough', async () => {
  const { store, cal } = setup();
  store.patchProjector({ fov: 30, lensShift: { x: 0, y: 0.08 } });
  await cal.anchorAdd({ shape: 'box1', face: 'front' });
  drag(store, 'box1-front');
  const s = await cal.anchorSolve();
  assert.ok(s.warnings.some((w) => /One face/.test(w)));
  const p = store.get().projector;
  assert.strictEqual(p.fov, 30);
  assert.ok(M.len(M.sub(p.position, proj.position)) < 0.03, JSON.stringify(p.position));
});
