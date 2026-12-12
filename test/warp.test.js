'use strict';
const test = require('node:test');
const assert = require('node:assert');
const W = require('../src/shared/warp');
const { SceneStore, normalizeState } = require('../src/main/state');

const close = (a, b, eps = 1e-9) => Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps;

test('corner pin maps the image corners to the dragged points and is perspective-correct', () => {
  const w = W.normalize({ cols: 1, rows: 1, points: [[0.1, 0.1], [0.9, 0], [0, 0.9], [1, 1]] });
  assert.ok(close(W.evaluate(w, 0, 0), [0.1, 0.1]));
  assert.ok(close(W.evaluate(w, 1, 0), [0.9, 0]));
  assert.ok(close(W.evaluate(w, 0, 1), [0, 0.9]));
  assert.ok(close(W.evaluate(w, 1, 1), [1, 1]));
  // Straight lines stay straight: three points of the image's diagonal stay collinear.
  const [a, b, c] = [0.1, 0.5, 0.8].map((t) => W.evaluate(w, t, t));
  assert.ok(Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-9);
});

test('identity warps are inactive; invalid point lists are replaced by the identity', () => {
  assert.strictEqual(W.active(W.identity(3, 2)), false);
  const w = W.normalize({ cols: 2, rows: 2, points: [[0, 0]] });
  assert.strictEqual(w.points.length, 9);
  assert.ok(W.isIdentity(w));
  assert.strictEqual(W.normalize(null), null);
});

test('resampling to a finer grid keeps the shape of the warp', () => {
  const w = W.normalize({ cols: 1, rows: 1, points: [[0.05, 0.02], [0.97, 0], [0, 1], [1, 0.95]] });
  const r = W.resample(w, 4, 4);
  for (const [u, v] of [[0, 0], [0.25, 0.5], [1, 1], [0.5, 0.75]]) assert.ok(close(W.evaluate(r, u, v), W.evaluate(w, u, v), 1e-5), `${u},${v}`);
});

test('mesh covers the grid with two triangles per sub-cell', () => {
  const m = W.mesh(W.identity(2, 1), 4);
  assert.strictEqual(m.positions.length / 2, 9 * 5);
  assert.strictEqual(m.indices.length, 8 * 4 * 6);
});

test('store: setWarp creates, resamples on a new grid size, disables, undoes and removes', () => {
  const store = new SceneStore(null);
  assert.strictEqual(store.get().warp, null);
  store.setWarp({ points: [[0.1, 0], [1, 0], [0, 1], [1, 1]] });
  assert.ok(W.active(store.get().warp));
  const g = store.setWarp({ cols: 3, rows: 3 });
  assert.strictEqual(g.points.length, 16);
  assert.ok(close(g.points[0], [0.1, 0]));
  assert.strictEqual(store.setWarp({ enabled: false }).enabled, false);
  store.undo();
  assert.strictEqual(store.get().warp.enabled, true);
  assert.strictEqual(store.setWarp(null), null);
});

test('warpEdit is an output toggle and not saved in workspaces; the warp is', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { MediaLibrary } = require('../src/main/media');
  const { WorkspaceManager } = require('../src/main/workspace');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmwarp-'));
  const store = new SceneStore(null);
  const ws = new WorkspaceManager({ store, media: new MediaLibrary(path.join(root, 'media')), file: path.join(root, 'ws.json') });
  store.setWarp({ points: [[0.1, 0], [1, 0], [0, 1], [1, 1]] });
  store.patchSettings({ warpEdit: true });
  const file = path.join(root, 'a.pmws');
  ws.save(file);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(doc.scene.settings.warpEdit, undefined);
  assert.deepStrictEqual(doc.scene.warp.points[0], [0.1, 0]);
  assert.strictEqual(normalizeState({}).warp, null);
});
