'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/main/calib/math');
const D = require('../src/main/calib/dots');
const { calibrate } = require('../src/main/calib/solve');
const { createSimulation } = require('../src/main/calib/sim');
const { projectLandmarks, occluded, raycast } = require('../src/main/calib/model');
const { defaultState } = require('../src/main/state');

const lookAt = (pos, target) => {
  const d = M.norm(M.sub(target, pos));
  return { x: Math.asin(d.y) / M.DEG, y: Math.atan2(-d.x, -d.z) / M.DEG, z: 0 };
};

test('project and pixelRay are inverse, including lens shift', () => {
  const v = { position: { x: 0.1, y: 0.6, z: 2 }, rotation: { x: -9, y: 4, z: 1.5 }, fov: 28, lensShift: { x: 0.02, y: 0.3 }, width: 1920, height: 1080 };
  const ray = M.pixelRay(v, 500, 300);
  const q = M.project(v, M.add(ray.origin, M.scale(ray.dir, 2)));
  assert.ok(Math.abs(q.x - 500) < 1e-6 && Math.abs(q.y - 300) < 1e-6);
});

test('lens shift moves the image up like the renderer (axis lands at the bottom edge for 0.5)', () => {
  const v = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, fov: 30, lensShift: { x: 0, y: 0.5 }, width: 100, height: 100 };
  const q = M.project(v, { x: 0, y: 0, z: -1 });
  assert.ok(Math.abs(q.y - 100) < 1e-9);
});

test('robust solve recovers a view from noisy pairs with outliers', () => {
  const truth = { position: { x: 0.1, y: 0.6, z: 2.1 }, rotation: { x: -9, y: 4, z: 1.5 }, fov: 28, lensShift: { x: 0.02, y: 0.3 }, width: 1920, height: 1080 };
  let s = 7;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const P3 = [];
  const P2 = [];
  for (let i = 0; i < 80; i++) {
    const p = { x: rnd() - 0.5, y: rnd() * 0.5, z: rnd() * 0.4 - 0.2 };
    const q = M.project(truth, p);
    P3.push(p);
    P2.push({ x: q.x + rnd() - 0.5, y: q.y + rnd() - 0.5 });
  }
  for (let i = 0; i < 20; i++) {
    P3.push({ x: rnd() - 0.5, y: rnd() * 0.5, z: 0 });
    P2.push({ x: rnd() * 1920, y: rnd() * 1080 });
  }
  const r = M.solveViewRobust(P3, P2, { width: 1920, height: 1080, rng: rnd });
  assert.ok(M.len(M.sub(r.view.position, truth.position)) < 0.02, JSON.stringify(r.view.position));
  assert.ok(Math.abs(r.view.fov - truth.fov) < 0.3);
  assert.ok(r.inliers.slice(80).filter(Boolean).length <= 2);
});

test('dot ids round-trip through the frame sequence', () => {
  const layout = D.dotLayout({ cols: 10, rows: 7 }, 1000, 700);
  const frames = D.frameSequence(layout);
  assert.strictEqual(frames.length, 3 + 2 * D.bitCount(70));
  // Every dot is in exactly one of each bit pair.
  for (const f of frames.filter((x) => x.show === 'bit' && x.value === 1)) {
    const on = D.frameSpec(layout, f).points.length / 2;
    const off = D.frameSpec(layout, { ...f, value: 0 }).points.length / 2;
    assert.strictEqual(on + off, 70);
  }
});

test('raycast hits the front of a box and the floor', () => {
  const state = defaultState();
  const hit = raycast(state, { x: -0.3, y: 0.15, z: 2 }, { x: 0, y: 0, z: -1 });
  assert.match(hit.surface, /^box1:/);
  const floor = raycast(state, { x: 0, y: 1, z: 1 }, { x: 0, y: -1, z: 0 });
  assert.strictEqual(floor.surface, 'floor');
});

test('end to end: simulated camera, rough landmarks -> projector within a few mm', () => {
  const state = defaultState();
  const truth = { ...state.projector, position: { x: 0.04, y: 0.55, z: 1.95 }, rotation: { x: -10.5, y: 1.5, z: 0.8 }, fov: 27, lensShift: { x: 0, y: 0.1 }, width: 1280, height: 720 };
  const camPos = { x: 0.6, y: 0.9, z: 1.6 };
  const camera = { position: camPos, rotation: lookAt(camPos, { x: 0, y: 0.15, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 800, height: 450 };
  const sim = createSimulation({ state, projector: truth, camera });
  const layout = D.dotLayout({ cols: 24, rows: 14 }, 1280, 720);
  const frames = { bits: [] };
  for (const f of D.frameSequence(layout)) {
    const img = sim.render(D.frameSpec(layout, f));
    if (f.show === 'bit') (frames.bits[f.bit] ||= {})[f.value ? 'on' : 'off'] = img;
    else frames[f.name] = img;
  }
  // Visible box corners, clicked with up to +-3 px error.
  const offsets = [[3, -2], [-3, 2], [2, 3], [-2, -3], [3, 3], [-3, -1], [1, -3], [0, 2]];
  const landmarks = projectLandmarks(state, camera)
    .filter((l) => l.pixel && l.name.startsWith('box1') && !occluded(state, camera.position, l.world, { floor: false }))
    .map((l, i) => ({ point: l.name, u: (l.pixel.x + offsets[i][0]) / 800, v: (l.pixel.y + offsets[i][1]) / 450 }));
  const res = calibrate({ state, frames, layout, landmarks });
  assert.ok(res.error.rms < 1, `rms ${res.error.rms}`);
  // What matters: model points land where the true projector puts them.
  const solved = M.prepared({ ...res.projector, width: 1280, height: 720 });
  for (const l of projectLandmarks(state, truth)) {
    const p = M.project(solved, l.world);
    assert.ok(Math.hypot(p.x - l.pixel.x, p.y - l.pixel.y) < 3, `${l.name} off by ${Math.hypot(p.x - l.pixel.x, p.y - l.pixel.y)} px`);
  }
  assert.ok(M.len(M.sub(res.projector.position, truth.position)) < 0.05);
});

test('throw ratio limits the solved fov', () => {
  const { fovRangeFromThrowRatio } = require('../src/main/calib/solve');
  const range = fovRangeFromThrowRatio({ min: 1.96, max: 2.15 }, 800 / 600);
  assert.ok(Math.abs(range[0] - 19.79) < 0.01 && Math.abs(range[1] - 21.66) < 0.01);
  // Points on a plane: fov/distance are ambiguous; the range keeps the fov sane.
  const truth = { position: { x: 0, y: 0.5, z: 2 }, rotation: { x: -8, y: 0, z: 0 }, fov: 21, lensShift: { x: 0, y: 0 }, width: 800, height: 600 };
  const P3 = [];
  const P2 = [];
  for (let i = 0; i < 10; i++) for (let j = 0; j < 6; j++) {
    const p = { x: -0.3 + i * 0.06, y: 0.05 + j * 0.06, z: 0.01 * ((i * 7 + j * 3) % 5) };
    P3.push(p);
    P2.push(M.project(truth, p));
  }
  const start = { ...truth, fov: 40, position: { x: 0, y: 0.5, z: 1 } };
  const r = M.refineView(start, P3, P2, { fovRange: range });
  assert.ok(r.view.fov >= range[0] - 0.05 && r.view.fov <= range[1] + 0.05, `fov ${r.view.fov}`);
});

test('Gray-code scan maps webcam pixels to the right projector pixels', () => {
  const G = require('../src/main/calib/graycode');
  const state = defaultState();
  const proj = { ...state.projector, position: { x: 0, y: 0.5, z: 2 }, rotation: { x: -8, y: 0, z: 0 }, fov: 30, width: 400, height: 300 };
  const camPos = { x: 0.5, y: 0.8, z: 1.7 };
  const camera = { position: camPos, rotation: lookAt(camPos, { x: 0, y: 0.15, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 320, height: 180 };
  const sim = createSimulation({ state, projector: proj, camera, supersample: 1 });
  const plan = G.scanFrames(400, 300);
  const captured = {};
  for (const f of plan.frames) captured[f.name] = sim.render(G.scanSpec(400, 300, f));
  const scan = G.decodeScan(captured, plan, 400, 300);
  // Check against the truth at points on the box front face.
  let checked = 0;
  for (const l of projectLandmarks(state, camera).filter((x) => x.name.startsWith('box1:top-front'))) {
    // a point a little below the top edge, toward the face center
    const w = { ...l.world, y: l.world.y - 0.05, x: l.world.x * 0.8 + -0.3 * 0.2 };
    const c = M.project(camera, w);
    const truth = M.project(proj, w);
    const hit = G.lookup(scan, c.x, c.y, 1);
    assert.ok(hit, 'decoded');
    assert.ok(Math.hypot(hit.x - truth.x, hit.y - truth.y) < 2.5, `off by ${Math.hypot(hit.x - truth.x, hit.y - truth.y)}`);
    checked++;
  }
  assert.ok(checked >= 2);
});

test('two cameras solve the projector better together than either alone', () => {
  const state = defaultState();
  const truth = { ...state.projector, position: { x: 0.04, y: 0.55, z: 1.95 }, rotation: { x: -10.5, y: 1.5, z: 0.8 }, fov: 27, lensShift: { x: 0, y: 0.1 }, width: 1280, height: 720 };
  const mk = (pos) => ({ position: pos, rotation: lookAt(pos, { x: 0, y: 0.15, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 800, height: 450 });
  const cams = { main: mk({ x: 0.6, y: 0.9, z: 1.6 }), cam2: mk({ x: -0.9, y: 1.3, z: 1.2 }) };
  const layout = D.dotLayout({ cols: 24, rows: 14 }, 1280, 720);
  const offsets = [[4, -3], [-4, 3], [3, 4], [-3, -4], [4, 4], [-4, -2], [2, -4], [0, 3]];
  const views = Object.entries(cams).map(([id, camera]) => {
    const sim = createSimulation({ state, projector: truth, camera });
    const frames = { bits: [] };
    for (const f of D.frameSequence(layout)) {
      const img = sim.render(D.frameSpec(layout, f));
      if (f.show === 'bit') (frames.bits[f.bit] ||= {})[f.value ? 'on' : 'off'] = img;
      else frames[f.name] = img;
    }
    const landmarks = projectLandmarks(state, camera)
      .filter((l) => l.pixel && l.name.startsWith('box1') && !occluded(state, camera.position, l.world, { floor: false })
        && l.pixel.x > 0 && l.pixel.x < 800 && l.pixel.y > 0 && l.pixel.y < 450)
      .map((l, i) => ({ point: l.name, u: (l.pixel.x + offsets[i % 8][0]) / 800, v: (l.pixel.y + offsets[i % 8][1]) / 450 }));
    return { id, frames, landmarks };
  });
  const res = calibrate({ state, layout, views });
  assert.deepStrictEqual(res.cameras.map((c) => c.id), ['main', 'cam2']);
  const solved = M.prepared({ ...res.projector, width: 1280, height: 720 });
  const truthP = M.prepared(truth);
  for (const l of projectLandmarks(state, truth)) {
    const p = M.project(solved, l.world);
    const q = M.project(truthP, l.world);
    assert.ok(Math.hypot(p.x - q.x, p.y - q.y) < 6, `${l.name} off by ${Math.hypot(p.x - q.x, p.y - q.y)} px`);
  }
  assert.ok(M.len(M.sub(res.projector.position, truth.position)) < 0.04, JSON.stringify(res.projector.position));
  for (const c of res.cameras) assert.ok(M.len(M.sub(c.position, cams[c.id].position)) < 0.06, `${c.id} ${JSON.stringify(c.position)}`);
});

test('a camera with a known fov (calibrated lens) keeps it and still solves the projector', () => {
  const state = defaultState();
  const truth = { ...state.projector, position: { x: 0.04, y: 0.55, z: 1.95 }, rotation: { x: -10.5, y: 1.5, z: 0.8 }, fov: 27, lensShift: { x: 0, y: 0.1 }, width: 1280, height: 720 };
  const camPos = { x: 0.6, y: 0.9, z: 1.6 };
  const camera = { position: camPos, rotation: lookAt(camPos, { x: 0, y: 0.15, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 800, height: 450 };
  const sim = createSimulation({ state, projector: truth, camera });
  const layout = D.dotLayout({ cols: 24, rows: 14 }, 1280, 720);
  const frames = { bits: [] };
  for (const f of D.frameSequence(layout)) {
    const img = sim.render(D.frameSpec(layout, f));
    if (f.show === 'bit') (frames.bits[f.bit] ||= {})[f.value ? 'on' : 'off'] = img;
    else frames[f.name] = img;
  }
  const offsets = [[3, -2], [-3, 2], [2, 3], [-2, -3], [3, 3], [-3, -1], [1, -3], [0, 2]];
  const landmarks = projectLandmarks(state, camera)
    .filter((l) => l.pixel && l.name.startsWith('box1') && !occluded(state, camera.position, l.world, { floor: false }))
    .map((l, i) => ({ point: l.name, u: (l.pixel.x + offsets[i][0]) / 800, v: (l.pixel.y + offsets[i][1]) / 450 }));
  const res = calibrate({ state, layout, views: [{ id: 'main', frames, landmarks, fov: 45 }] });
  assert.ok(res.error.rms < 1, `rms ${res.error.rms}`);
  const cam = res.cameras.find((c) => c.id === 'main');
  assert.ok(Math.abs(cam.fov - 45) < 1e-9, `camera fov ${cam.fov}`);
  assert.ok(M.len(M.sub(res.projector.position, truth.position)) < 0.05);
});
