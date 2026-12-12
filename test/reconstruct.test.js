'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/main/calib/math');
const GC = require('../src/main/calib/graycode');
const X = require('../src/main/calib/reconstruct');
const { createSimulation } = require('../src/main/calib/sim');
const { normalizeState } = require('../src/main/state');

const lookAt = (pos, t) => {
  const d = M.norm(M.sub(t, pos));
  return { x: Math.asin(d.y) / M.DEG, y: Math.atan2(-d.x, -d.z) / M.DEG, z: 0 };
};

// The real scene the simulated camera sees.
const real = normalizeState({
  shapes: [
    { id: 'ball', type: 'sphere', radius: 0.1, position: { x: 0.2, y: 0.1, z: 0 } },
    { id: 'vase', type: 'lathe', profile: [[0, 0], [0.06, 0], [0.09, 0.08], [0.045, 0.22], [0.035, 0.27], [0.045, 0.3]], position: { x: -0.2, y: 0, z: 0 } },
    { id: 'box', type: 'cuboid', size: { x: 0.2, y: 0.12, z: 0.15 }, position: { x: 0, y: 0.06, z: 0.25 }, rotation: { x: 0, y: 15, z: 0 } },
  ],
});
// The model: each shape a bit off, and the vase only a cylinder.
const model = normalizeState({
  shapes: [
    { id: 'ball', type: 'sphere', radius: 0.11, position: { x: 0.22, y: 0.11, z: -0.015 } },
    { id: 'vase', type: 'lathe', profile: [[0, 0], [0.07, 0], [0.07, 0.3], [0, 0.3]], position: { x: -0.19, y: 0, z: 0.01 } },
    { id: 'box', type: 'cuboid', size: { x: 0.22, y: 0.12, z: 0.15 }, position: { x: 0.01, y: 0.06, z: 0.26 }, rotation: { x: 0, y: 10, z: 0 } },
  ],
});
const proj = { position: { x: 0, y: 0.5, z: 1.6 }, rotation: { x: -12, y: 0, z: 0 }, fov: 30, lensShift: { x: 0, y: 0 }, width: 800, height: 600 };
const camPos = { x: 0.5, y: 0.8, z: 1.4 };
const camera = { position: camPos, rotation: lookAt(camPos, { x: 0, y: 0.12, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 560, height: 315 };

let cache = null;
function measured() {
  if (cache) return cache;
  const sim = createSimulation({ state: real, projector: proj, camera, supersample: 1 });
  const plan = GC.scanFrames(proj.width, proj.height);
  const cap = {};
  for (const f of plan.frames) cap[f.name] = sim.render(GC.scanSpec(proj.width, proj.height, f));
  const scan = GC.decodeScan(cap, plan, proj.width, proj.height);
  cache = { scan, cloud: X.triangulate(scan, camera, proj, { step: 2 }), white: cap.white };
  return cache;
}

test('rays meet where two lines cross', () => {
  const m = X.rayMeet({ origin: { x: 0, y: 0, z: 0 }, dir: { x: 1, y: 0, z: 0 } }, { origin: { x: 1, y: 1, z: 0.002 }, dir: { x: 0, y: -1, z: 0 } });
  assert.ok(Math.abs(m.t - 1) < 1e-9 && Math.abs(m.gap - 0.002) < 1e-9);
});

test('a scan triangulates to the real surfaces within a millimeter or two', () => {
  const { cloud } = measured();
  assert.ok(cloud.n > 3000, `${cloud.n} points`);
  assert.ok(cloud.medianGapMm < 1);
  const dev = X.deviation(cloud, real);
  for (const id of ['ball', 'vase', 'box']) {
    const s = dev.shapes[id];
    assert.ok(s.points > 100, `${id}: ${s.points} points`);
    assert.ok(s.rmsMm < 2, `${id}: ${s.rmsMm} mm`);
    assert.strictEqual(s.hint, 'ok');
  }
});

test('deviation tells how the model is off', () => {
  const { cloud } = measured();
  const dev = X.deviation(cloud, model);
  assert.ok(dev.shapes.box.meanMm > 4, 'box modeled too far forward: the real surface is behind it');
  assert.ok(dev.shapes.vase.overhang > 50 && dev.shapes.vase.beyond > 50, JSON.stringify(dev.shapes.vase));
  assert.ok(dev.shapes.ball.rmsMm > 5);
});

test('fitting recovers position and size', () => {
  const { cloud } = measured();
  const ball = X.fitShape(cloud, model, 'ball');
  assert.ok(Math.abs(ball.shape.radius - 0.1) < 0.002, `radius ${ball.shape.radius}`);
  assert.ok(M.len(M.sub(ball.shape.position, { x: 0.2, y: 0.1, z: 0 })) < 0.003, JSON.stringify(ball.shape.position));
  assert.ok(ball.after.rmsMm < 1.5 && ball.after.rmsMm < ball.before.rmsMm);
  const box = X.fitShape(cloud, model, 'box');
  assert.ok(Math.abs(box.shape.rotation.y - 15) < 1.5, `rotation ${box.shape.rotation.y}`);
  assert.ok(Math.abs(box.shape.size.x - 0.2) < 0.02, `size.x ${box.shape.size.x}`);
  assert.ok(box.after.coversBackground < box.before.coversBackground);
});

test('a lathe profile is measured from the points', () => {
  const { cloud } = measured();
  const r = X.fitLatheProfile(cloud, model, 'vase', { bins: 10 });
  const truth = real.shapes.find((s) => s.id === 'vase');
  const S = X.surfaceDistance(truth);
  // The measured profile, sampled around the axis, lies on the real vase.
  const fitted = r.shape;
  let worst = 0;
  for (const [rad, y] of fitted.profile.slice(2, -1)) {
    for (const a of [0, 1, 2]) {
      const p = { x: fitted.position.x + rad * Math.sin(a) - truth.position.x, y, z: fitted.position.z + rad * Math.cos(a) - truth.position.z };
      worst = Math.max(worst, S(p));
    }
  }
  assert.ok(worst < 0.008, `profile off by ${worst} m`);
  assert.ok(r.after.rmsMm < 3, `${r.after.rmsMm} mm`);
});

test('the measured surface becomes a connected mesh', () => {
  const { cloud } = measured();
  const idx = X.shapePoints(cloud, real, 'box', { maxPoints: Infinity });
  const res = X.surfaceMesh(cloud, idx);
  const tris = res.mesh.indices.length / 3;
  assert.ok(tris > 1.6 * idx.length, `${tris} triangles from ${idx.length} points`);
  // It lies on the real box.
  const box = real.shapes.find((s) => s.id === 'box');
  const S = X.surfaceDistance(box);
  const Rt = M.mat3T(M.rotationMatrix(box.rotation));
  const P = res.mesh.positions;
  let sum = 0;
  for (let i = 0; i < P.length; i += 3) {
    const w = M.add({ x: P[i], y: P[i + 1], z: P[i + 2] }, res.origin);
    sum += S(M.mat3Vec(Rt, M.sub(w, box.position))) ** 2;
  }
  assert.ok(Math.sqrt(sum / (P.length / 3)) < 0.002);
});

test('surface distances match the mesh distances for every primitive', () => {
  const G = require('../src/shared/geometry');
  const MC = require('../src/main/calib/meshcast');
  const shapes = [
    { type: 'cuboid', size: { x: 0.3, y: 0.2, z: 0.1 }, bevel: 0.02 },
    { type: 'cylinder', radius: 0.1, radiusTop: 0.05, height: 0.2, segments: 256 },
    { type: 'sphere', radius: 0.1, segments: 128 },
    { type: 'wedge', size: { x: 0.2, y: 0.1, z: 0.3 } },
    { type: 'lathe', profile: [[0, 0], [0.05, 0], [0.08, 0.1], [0.03, 0.2]], segments: 256 },
    { type: 'extrusion', outline: [[0, 0], [0.2, 0], [0.1, 0.15]], depth: 0.04 },
  ].map((s) => require('../src/main/state').normalizeShape(s));
  let k = 3;
  const rnd = () => ((k = (k * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5) * 0.5;
  for (const s of shapes) {
    const f = X.surfaceDistance(s);
    const g = X.meshDistance(MC.prepare(G.buildMesh(s), true));
    for (let i = 0; i < 40; i++) {
      const p = { x: rnd(), y: rnd(), z: rnd() };
      assert.ok(Math.abs(f(p) - g(p)) < 0.0015, `${s.type} at ${JSON.stringify(p)}: ${f(p)} vs ${g(p)}`);
    }
  }
});
