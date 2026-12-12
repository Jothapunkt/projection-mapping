'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SceneStore, normalizeShape } = require('../src/main/state');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-')), 'project.json');

test('default scene has a cuboid and a cylinder', () => {
  const s = new SceneStore(null).get();
  assert.deepStrictEqual(s.shapes.map((x) => x.type), ['cuboid', 'cylinder']);
});

test('patching a shape merges partial vectors and faces', () => {
  const store = new SceneStore(null);
  const s = store.patchShape('box1', { position: { x: 0.5 }, faces: { front: { kind: 'media', media: 'a.gif' } } });
  assert.strictEqual(s.position.x, 0.5);
  assert.strictEqual(s.position.y, 0.15);
  assert.strictEqual(s.faces.front.kind, 'media');
  assert.strictEqual(s.faces.front.media, 'a.gif');
  assert.ok(s.faces.front.color.startsWith('#'));
});

test('addShape picks free ids and rejects duplicates', () => {
  const store = new SceneStore(null);
  assert.strictEqual(store.addShape({ type: 'cuboid' }).id, 'box2');
  assert.strictEqual(store.addShape({ type: 'cylinder' }).id, 'cyl2');
  assert.throws(() => store.addShape({ id: 'box1' }), /already exists/);
});

test('setFaces validates face names', () => {
  const store = new SceneStore(null);
  const s = store.setFaces('cyl1', 'all', { kind: 'color', color: '#00ff00' });
  assert.deepStrictEqual(Object.values(s.faces).map((f) => f.color), ['#00ff00', '#00ff00', '#00ff00']);
  assert.throws(() => store.setFaces('cyl1', ['front'], { kind: 'off' }), /no face "front"/);
});

test('undo and redo', () => {
  const store = new SceneStore(null);
  store.patchProjector({ fov: 40 });
  assert.strictEqual(store.get().projector.fov, 40);
  store.undo();
  assert.strictEqual(store.get().projector.fov, 30);
  store.redo();
  assert.strictEqual(store.get().projector.fov, 40);
});

test('invalid values fall back to defaults', () => {
  const s = normalizeShape({ type: 'cylinder', radius: 'abc', faces: { side: { kind: 'bogus', color: 'red' } } });
  assert.strictEqual(s.radius, 0.15);
  assert.strictEqual(s.faces.side.kind, 'color');
  assert.match(s.faces.side.color, /^#[0-9a-f]{6}$/);
});

test('state persists to disk and reloads', () => {
  const file = tmpFile();
  const a = new SceneStore(file);
  a.patchShape('box1', { size: { x: 0.42 } });
  a.saveNow();
  const b = new SceneStore(file);
  assert.strictEqual(b.getShape('box1').size.x, 0.42);
});

test('batch applies many operations as one undo step, or none on error', () => {
  const store = new SceneStore(null);
  const r = store.batch([
    { op: 'add', type: 'cuboid', id: 'box2', position: { x: 1 } },
    { op: 'patch', id: 'box1', position: { x: 0.5 } },
    { op: 'nudge', id: 'projector', values: { 'rotation.y': 2 } },
    { op: 'settings', testPattern: true },
    { op: 'remove', id: 'cyl1' },
  ]);
  assert.strictEqual(r.applied, 5);
  assert.deepStrictEqual(store.get().shapes.map((s) => s.id), ['box1', 'box2']);
  assert.strictEqual(store.get().projector.rotation.y, 2);
  store.undo();
  assert.deepStrictEqual(store.get().shapes.map((s) => s.id), ['box1', 'cyl1']);
  assert.throws(() => store.batch([{ op: 'patch', id: 'box1', position: { x: 9 } }, { op: 'remove', id: 'nope' }]), /Operation 2/);
  assert.strictEqual(store.get().shapes[0].position.x, -0.3);
});

test('calibration settings are normalized and kept', () => {
  const store = new SceneStore(null);
  const c = store.patchCalibration({ dots: { cols: 500, color: '#00FF00' }, landmarks: [{ point: 'box1:top-front-left', u: 0.5, v: 0.4 }, { bad: 1 }] });
  assert.strictEqual(c.dots.cols, 128);
  assert.strictEqual(c.dots.color, '#00ff00');
  assert.strictEqual(c.landmarks.length, 1);
});
