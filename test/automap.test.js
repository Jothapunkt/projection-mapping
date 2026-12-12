'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/main/calib/math');
const G = require('../src/main/calib/graycode');
const X = require('../src/main/calib/reconstruct');
const A = require('../src/main/calib/automap');
const { createSimulation } = require('../src/main/calib/sim');
const { createCalibrator } = require('../src/main/calib/runner');
const { defaultState, SceneStore } = require('../src/main/state');

const lookAt = (pos, target) => {
  const d = M.norm(M.sub(target, pos));
  return { x: Math.asin(d.y) / M.DEG, y: Math.atan2(-d.x, -d.z) / M.DEG, z: 0 };
};

// The default scene (box 0.3 m cube at yaw 20, cylinder r 0.12 h 0.4, floor, back wall at z = -0.6).
const PW = 800;
const PH = 600;
const truth = defaultState();
const proj = { ...truth.projector, position: { x: 0, y: 0.5, z: 2 }, rotation: { x: -8, y: 0, z: 0 }, fov: 30, lensShift: { x: 0, y: 0 }, width: PW, height: PH };
const camPos = { x: 0.5, y: 0.8, z: 1.7 };
const camera = { position: camPos, rotation: lookAt(camPos, { x: 0, y: 0.15, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 640, height: 360 };
const sim = createSimulation({ state: truth, projector: proj, camera, supersample: 1 });

let cached = null;
function scanScene() {
  if (cached) return cached;
  const plan = G.scanFrames(PW, PH);
  const captured = {};
  for (const f of plan.frames) captured[f.name] = sim.render(G.scanSpec(PW, PH, f));
  cached = G.decodeScan(captured, plan, PW, PH);
  cached.white = captured.white;
  return cached;
}

const dist = (a, b) => M.len(M.sub(a, b));

test('self-calibration recovers webcam and projector poses from the scan alone', () => {
  const scan = scanScene();
  // Projector fov only roughly known (26 instead of 30); scale from the projector height.
  const res = A.selfCalibrate(scan, { fov: 45 }, { fov: 26, lensShift: { x: 0, y: 0 } }, { projectorHeight: 0.5 });
  assert.ok(res.errorPx < 0.5, `rays agree to ${res.errorPx} px`);
  assert.ok(Math.abs(res.projector.fov - 30) < 1, `projector fov ${res.projector.fov}`);
  assert.ok(Math.abs(res.projector.rotation.x - -8) < 0.5, `projector pitch ${res.projector.rotation.x}`);
  assert.ok(Math.abs(res.camera.position.y - 0.8) < 0.02, `webcam height ${res.camera.position.y}`);
  // The world origin is chosen under the objects, so compare what does not depend on it.
  assert.ok(Math.abs(dist(res.camera.position, res.projector.position) - dist(camPos, proj.position)) < 0.02);
  assert.ok(Math.abs(res.camera.rotation.x - camera.rotation.x) < 1, `webcam pitch ${res.camera.rotation.x} vs ${camera.rotation.x}`);
});

test('the proposal has the wall, a box and a cylinder with the right sizes', () => {
  const scan = scanScene();
  const cloud = X.triangulate(scan, camera, proj, { step: 2, window: 0 });
  const p = A.propose(cloud);
  assert.strictEqual(p.objects.length, 2, JSON.stringify(p.objects.map((o) => o.shape)));
  const cyl = p.objects.find((o) => o.shape.type === 'cylinder');
  const box = p.objects.find((o) => o.shape.type === 'cuboid');
  assert.ok(cyl && box);
  assert.ok(Math.abs(cyl.shape.radius - 0.12) < 0.01 && Math.abs(cyl.shape.height - 0.4) < 0.01, JSON.stringify(cyl.shape));
  assert.ok(dist(cyl.shape.position, { x: 0.3, y: 0.2, z: 0 }) < 0.015, JSON.stringify(cyl.shape.position));
  assert.ok(Math.abs(box.shape.rotation.y - 20) < 3, `yaw ${box.shape.rotation.y}`);
  for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(box.shape.size[k] - 0.3) < 0.03, `box size ${JSON.stringify(box.shape.size)}`);
  assert.ok(dist(box.shape.position, { x: -0.3, y: 0.15, z: 0 }) < 0.03, JSON.stringify(box.shape.position));
  assert.strictEqual(p.walls.length, 1);
  assert.ok(Math.abs(p.walls[0].shape.position.z - -0.61) < 0.02 && Math.abs(p.walls[0].shape.rotation.y) < 2, JSON.stringify(p.walls[0].shape));
});

test('pm automap end to end: scan, self-calibrate, apply named shapes as one undo step', async () => {
  const store = new SceneStore(null);
  // A fresh scene: nothing calibrated, the projector roughly where it is.
  store.replace({ ...store.get(), shapes: [], projector: { ...store.get().projector, position: { x: 0, y: 0.5, z: 1.8 }, rotation: { x: -5, y: 0, z: 0 }, fov: 28 } });
  let spec = null;
  const io = {
    outputSize: async () => ({ width: PW, height: PH }),
    showPattern: async (s) => {
      spec = s;
    },
    grabFrame: async () => sim.render(spec),
  };
  const cal = createCalibrator(store, io);
  const r = await cal.automap({ cameraFov: 45, projectorHeight: 0.5, settleMs: 0 });
  assert.strictEqual(r.source, 'scan');
  assert.strictEqual(r.objects.length, 2);
  const cylId = r.objects.find((o) => o.shape.type === 'cylinder').id;
  const out = cal.automapApply({ names: { [cylId]: 'Vase' }, ids: { [cylId]: 'vase' } });
  assert.ok(out.posesApplied);
  const st = store.get();
  assert.ok(Math.abs(st.projector.fov - 30) < 1, `fov ${st.projector.fov}`);
  assert.ok(st.calibration.camera && Math.abs(st.calibration.camera.position.y - 0.8) < 0.02);
  const vase = st.shapes.find((s) => s.id === 'vase');
  assert.ok(vase && vase.name === 'Vase' && vase.type === 'cylinder');
  assert.strictEqual(st.shapes.length, 3); // vase, box, wall
  for (const f of out.refined) assert.ok(f.afterMm < 5, `${f.id} fit ${f.afterMm} mm`);
  // With the poses now calibrated, a second run uses them.
  const again = await cal.automap({});
  assert.strictEqual(again.source, 'calibration');
  assert.strictEqual(again.objects.length, 2);
});
