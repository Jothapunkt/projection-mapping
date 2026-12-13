'use strict';
// Safety of the calibration helpers: landmark snapping, pixel scales, dark surfaces.
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/main/calib/math');
const D = require('../src/main/calib/dots');
const { guardedSnap, snapLandmarks } = require('../src/main/calib/solve');
const { createSimulation } = require('../src/main/calib/sim');
const { createCalibrator, focusLayout } = require('../src/main/calib/runner');
const { projectLandmarks, occluded, raycast } = require('../src/main/calib/model');
const { defaultState, SceneStore } = require('../src/main/state');

const lookAt = (pos, target) => {
  const d = M.norm(M.sub(target, pos));
  return { x: Math.asin(d.y) / M.DEG, y: Math.atan2(-d.x, -d.z) / M.DEG, z: 0 };
};
const WHITE = { width: 1, height: 1, background: '#ffffff', color: '#ffffff', radius: 0, points: [] };
const state = defaultState();
const truthProj = { ...state.projector, position: { x: 0.04, y: 0.55, z: 1.95 }, rotation: { x: -10.5, y: 1.5, z: 0.8 }, fov: 27, lensShift: { x: 0, y: 0.1 }, width: 1280, height: 720 };
const camPos = { x: 0.6, y: 0.9, z: 1.6 };
const camera = { position: camPos, rotation: lookAt(camPos, { x: 0, y: 0.15, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 800, height: 450 };
const visibleCorners = (st, cam) =>
  projectLandmarks(st, cam).filter((l) => l.pixel && l.name.startsWith('box1') && !occluded(st, cam.position, l.world, { floor: false })
    && l.pixel.x > 10 && l.pixel.x < cam.width - 10 && l.pixel.y > 10 && l.pixel.y < cam.height - 10);

test('snapping keeps a landmark off a corner of projected light', () => {
  const sim = createSimulation({ state, projector: truthProj, camera });
  const black = sim.render(null);
  const white = sim.render(WHITE);
  const truth = visibleCorners(state, camera);
  const offsets = [[2, -1], [-2, 1], [1, 2], [-1, -2], [2, 2], [-2, -1], [1, -2], [0, 1]];
  const clicked = truth.map((l, i) => ({ point: l.name, x: l.pixel.x + offsets[i % 8][0], y: l.pixel.y + offsets[i % 8][1] }));
  // A bright patch of projected light (up and left of the first landmark) whose corner sits 8 px away.
  const t0 = truth[0].pixel;
  const lit = { width: white.width, height: white.height, data: Uint8ClampedArray.from(white.data) };
  for (let k = 0; k < 55; k++) for (let j = 0; j < 55; j++) {
    const p = (Math.round(t0.y - 6 - k) * lit.width + Math.round(t0.x - 6 - j)) * 4;
    lit.data[p] = lit.data[p + 1] = lit.data[p + 2] = 255;
  }
  const radius = 0.012 * camera.width;
  const naive = snapLandmarks(lit, clicked, radius)[0];
  assert.ok(Math.hypot(naive.x - t0.x, naive.y - t0.y) > 4, 'the plain snap is fooled (test setup)');
  const { landmarks, report } = guardedSnap(state, [black, lit], clicked, radius, camera.width, camera.height, {});
  const l0 = landmarks[0];
  assert.ok(Math.hypot(l0.x - t0.x, l0.y - t0.y) < 3.5, `landmark 0 moved to ${l0.x},${l0.y} (truth ${t0.x},${t0.y})`);
  assert.ok(!report.kept.includes(truth[0].name) || Math.hypot(l0.x - t0.x, l0.y - t0.y) < 1.5);
  assert.ok(report.rms <= report.rmsClicked, JSON.stringify(report));
});

test('webcam pixels default to the full frame everywhere; out-of-image points are rejected', async () => {
  // The scan is decoded at 640 wide; the camera's full frame is 1280 wide.
  const cam = { ...camera, width: 640, height: 360 };
  const sim = createSimulation({ state, projector: { ...truthProj, width: 800, height: 450 }, camera: cam, supersample: 1 });
  let spec = null;
  const io = {
    outputSize: async () => ({ width: 800, height: 450 }),
    showPattern: async (s) => (spec = s),
    grabFrame: async () => sim.render(spec),
    webcamSize: async () => ({ width: 1280, height: 720 }),
  };
  const store = new SceneStore(null);
  const cal = createCalibrator(store, io);
  const scan = await cal.runScan({ settleMs: 0, checkLatency: false });
  assert.deepStrictEqual(scan.frame, { width: 1280, height: 720 });
  const p = visibleCorners(state, cam)[0].pixel;
  const inside = { x: p.x * 0.9 + 320 * 0.1, y: p.y * 0.9 + 180 * 0.1 };
  const full = cal.scanLookup({ points: [{ x: inside.x * 2, y: inside.y * 2 }] });
  const half = cal.scanLookup({ points: [inside], imageWidth: 640 });
  assert.strictEqual(full.image.width, 1280);
  assert.ok(full.image.assumed && !half.image.assumed);
  assert.ok(full.points[0].projector && half.points[0].projector);
  assert.ok(Math.abs(full.points[0].projector.x - half.points[0].projector.x) < 2);
  assert.throws(() => cal.scanLookup({ points: [{ x: 900, y: 100 }], imageWidth: 640 }), /outside the 640x360 image/);
  // Landmarks: same convention (full frame), same check.
  await cal.setLandmarks({ landmarks: [{ point: 'box1:top-front-left', x: 1000, y: 500 }] });
  assert.ok(Math.abs(store.cameraCalibration('main').landmarks[0].u - 1000 / 1280) < 1e-9);
  await assert.rejects(cal.setLandmarks({ landmarks: [{ point: 'box1:top-front-left', x: 1000, y: 500 }], imageWidth: 640 }), /outside/);
});

test('focus puts more dots on the shapes and keeps the normal grid elsewhere', () => {
  const st = { ...state, projector: truthProj };
  const base = D.dotLayout({ cols: 24, rows: 14 }, 1280, 720);
  const L = focusLayout(st, { cols: 24, rows: 14 }, 1280, 720, true);
  const proj = M.prepared(truthProj);
  const onShape = (d) => {
    const r = M.pixelRay(proj, d.x, d.y);
    const h = raycast(st, r.origin, r.dir, { floor: false });
    return !!(h && h.shape);
  };
  assert.ok(L.focus.onShapes > 2 * base.dots.filter(onShape).length, JSON.stringify(L.focus));
  assert.ok(L.focus.elsewhere > 0.5 * base.dots.filter((d) => !onShape(d)).length);
  assert.deepStrictEqual(L.dots.map((d) => d.id), L.dots.map((_, i) => i));
  const only = focusLayout(st, { cols: 24, rows: 14 }, 1280, 720, ['cyl1']);
  assert.deepStrictEqual(only.focus.shapes, ['cyl1']);
});

test('a dark box gets its dots from a second pass with more exposure', async (t) => {
  const sim = createSimulation({ state, projector: truthProj, camera, albedo: { box1: 0.015 }, supersample: 1 });
  let spec = null;
  let exposure = 1;
  const io = {
    outputSize: async () => ({ width: 1280, height: 720 }),
    showPattern: async (s) => (spec = s),
    grabFrame: async () => sim.render(spec, { exposure }),
    webcamSize: async () => ({ width: 800, height: 450 }),
    setExposure: async (f) => ({ factor: (exposure = f) }),
  };
  const store = new SceneStore(null);
  // Projector roughly known (as after an earlier mapping), landmarks clicked within 2 px.
  store.patch({ projector: { ...truthProj, position: { x: 0.05, y: 0.56, z: 1.93 }, rotation: { x: -10, y: 1.2, z: 0.6 } } });
  const offsets = [[2, -1], [-2, 1], [1, 2], [-1, -2], [2, 2], [-2, -1], [1, -2], [0, 1]];
  const lms = visibleCorners(state, camera).map((l, i) => ({ point: l.name, x: l.pixel.x + offsets[i % 8][0], y: l.pixel.y + offsets[i % 8][1] }));
  const cal = createCalibrator(store, io);
  await cal.setLandmarks({ landmarks: lms });
  const plain = await cal.run({ apply: false, boost: false, settleMs: 0, dots: { cols: 24, rows: 14 } });
  const boosted = await cal.run({ apply: false, settleMs: 0, dots: { cols: 24, rows: 14 } });
  assert.strictEqual(exposure, 1, 'exposure restored');
  const boxDots = (r) => Object.entries(r.perSurface).filter(([k]) => k.startsWith('box1')).reduce((a, [, s]) => a + s.dots, 0);
  assert.ok(boosted.boost && boosted.dots.boosted > 0, JSON.stringify(boosted.boost));
  assert.ok(boxDots(boosted) > boxDots(plain) + 10, `box dots ${boxDots(plain)} -> ${boxDots(boosted)}`);
  t.diagnostic(`box dots ${boxDots(plain)} -> ${boxDots(boosted)}, boost ${JSON.stringify(boosted.boost)}, rms ${plain.error.rms} -> ${boosted.error.rms}`);
  assert.ok(boosted.error.rms < 1.5, `rms ${boosted.error.rms}`);
});
