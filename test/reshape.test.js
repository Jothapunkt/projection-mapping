'use strict';
const test = require('node:test');
const assert = require('node:assert');
const G = require('../src/shared/geometry');
const M = require('../src/main/calib/math');
const RS = require('../src/main/calib/reshape');
const MC = require('../src/main/calib/meshcast');
const { landmarkPoints, raycast } = require('../src/main/calib/model');
const { normalizeShape, defaultState, SceneStore } = require('../src/main/state');

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);

test('a moved corner moves the box vertex exactly; the opposite corner stays', () => {
  const s = normalizeShape({ type: 'cuboid', size: { x: 0.4, y: 0.2, z: 0.3 } });
  const corners = Array.from({ length: 8 }, () => [0, 0, 0]);
  corners[7] = [0.05, 0.02, -0.01]; // top-front-right
  const m = G.buildMesh({ ...s, deform: { corners } });
  const P = m.positions;
  let found = 0;
  let still = 0;
  for (let i = 0; i < P.length; i += 3) {
    if (Math.abs(P[i] - 0.25) < 1e-6 && Math.abs(P[i + 1] - 0.12) < 1e-6 && Math.abs(P[i + 2] - 0.14) < 1e-6) found++;
    if (Math.abs(P[i] + 0.2) < 1e-6 && Math.abs(P[i + 1] + 0.1) < 1e-6 && Math.abs(P[i + 2] + 0.15) < 1e-6) still++;
  }
  assert.ok(found > 0, 'moved corner vertex');
  assert.ok(still > 0, 'opposite corner untouched');
  assert.strictEqual(G.CORNER_NAMES[7], 'top-front-right');
});

test('normalize drops an all-zero deform and clamps values', () => {
  assert.strictEqual(normalizeShape({ type: 'cuboid', deform: { corners: Array(8).fill([0, 0, 0]) } }).deform, undefined);
  const d = normalizeShape({ type: 'panel', deform: { corners: [{ x: 0.01, y: 0, z: 0 }, ...Array(7).fill([0, 0, 0])] } }).deform;
  assert.deepStrictEqual(d.corners[0], [0.01, 0, 0]);
});

test('corner names select corners', () => {
  assert.deepStrictEqual(RS.pickCorners('top-front-left'), [6]);
  assert.deepStrictEqual(RS.pickCorners('front-left'), [4, 6]);
  assert.strictEqual(RS.pickCorners('top').length, 4);
  assert.deepStrictEqual(RS.pickCorners('3'), [3]);
  assert.throws(() => RS.pickCorners('upper'));
});

test('reshaped shapes: landmarks and ray casting follow the corners', () => {
  const st = defaultState();
  const box = st.shapes.find((x) => x.id === 'box1');
  const before = landmarkPoints(st).find((l) => l.name === 'box1:top-front-right').world;
  const deform = RS.moveCorners(st, 'box1', [{ corner: 'top-front-right', dy: 0.05 }]);
  box.deform = deform;
  const after = landmarkPoints(st).find((l) => l.name === 'box1:top-front-right').world;
  close(after.y - before.y, 0.05, 1e-6, 'landmark moved up');
  assert.strictEqual(MC.isAnalytic(box), false);
  // A ray straight down onto the raised corner region hits higher than the flat top.
  const hit = raycast(st, { x: after.x - 0.01 * Math.sign(after.x - box.position.x), y: 2, z: after.z - 0.01 * Math.sign(after.z) }, { x: 0, y: -1, z: 0 });
  assert.ok(hit && hit.point.y > 0.3, `hit at ${hit && hit.point.y}`);
});

test('moves in projector pixels land on that pixel at the same depth', () => {
  const st = defaultState();
  const size = { width: 1280, height: 720 };
  const c0 = RS.cage(st, 'box1', size).corners[6];
  st.shapes[0].deform = RS.moveCorners(st, 'box1', [{ corner: 6, px: 10, py: -4 }], size);
  const c1 = RS.cage(st, 'box1', size).corners[6];
  close(c1.projector.x - c0.projector.x, 10, 0.02, 'px');
  close(c1.projector.y - c0.projector.y, -4, 0.02, 'py');
  const view = M.prepared({ ...st.projector, ...size });
  const axis = M.mat3Vec(view._R, { x: 0, y: 0, z: -1 });
  close(M.dot(M.sub(c1.world, view.position), axis), M.dot(M.sub(c0.world, view.position), axis), 1e-5, 'depth');
});

test('live drags make one undo step; dragging back leaves none', () => {
  const store = new SceneStore(null);
  const n = store.history.length;
  const d = (y) => ({ corners: [[0, y, 0], ...Array.from({ length: 7 }, () => [0, 0, 0])] });
  store.reshapeShape('box1', d(0.01), { live: true });
  store.reshapeShape('box1', d(0.02), { live: true });
  store.reshapeShape('box1', d(0.03));
  assert.strictEqual(store.history.length, n + 1);
  assert.strictEqual(store.getShape('box1').deform.corners[0][1], 0.03);
  store.undo();
  assert.strictEqual(store.getShape('box1').deform, undefined);
  const m = store.history.length;
  store.reshapeShape('box1', d(0.01), { live: true });
  store.reshapeShape('box1', null);
  assert.strictEqual(store.history.length, m);
  assert.strictEqual(store.getShape('box1').deform, undefined);
});

test('shapeEdit is cleared when the shape goes away and follows a rename', () => {
  const store = new SceneStore(null);
  store.patchSettings({ shapeEdit: 'box1' });
  store.patchShape('box1', { id: 'boxA' });
  assert.strictEqual(store.get().settings.shapeEdit, 'boxA');
  store.removeShape('boxA');
  assert.strictEqual(store.get().settings.shapeEdit, null);
});

test('the reshape is saved with the scene (workspace / project file)', () => {
  const { normalizeState } = require('../src/main/state');
  const st = defaultState();
  st.shapes[0].deform = { corners: [[0, 0.01, 0], ...Array.from({ length: 7 }, () => [0, 0, 0])] };
  st.settings.shapeEdit = 'box1';
  const back = normalizeState(JSON.parse(JSON.stringify(st)));
  assert.deepStrictEqual(back.shapes[0].deform, st.shapes[0].deform);
  assert.strictEqual(back.settings.shapeEdit, 'box1');
});

test('live projector drags make one undo step', () => {
  const store = new SceneStore(null);
  const n = store.history.length;
  store.patchProjector({ position: { x: 0.1 } }, { live: true });
  store.patchProjector({ position: { x: 0.2 } }, { live: true });
  store.patchProjector({ position: { x: 0.25 } });
  assert.strictEqual(store.history.length, n + 1);
  store.undo();
  assert.strictEqual(store.get().projector.position.x, 0);
});
