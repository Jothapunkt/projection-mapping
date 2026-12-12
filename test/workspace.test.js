'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SceneStore } = require('../src/main/state');
const { MediaLibrary } = require('../src/main/media');
const { WorkspaceManager, FORMAT } = require('../src/main/workspace');

function setup(root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmws-'))) {
  const data = path.join(root, 'data');
  const store = new SceneStore(null);
  const media = new MediaLibrary(path.join(data, 'media'));
  const ws = new WorkspaceManager({ store, media, file: path.join(data, 'workspaces.json') });
  return { root, data, store, media, ws };
}

test('save writes the scene, media references and calibration; open restores them', () => {
  const a = setup();
  a.media.save('cat.gif', Buffer.from('GIF89a-cat'));
  a.store.setFaces('box1', ['front'], { kind: 'media', media: 'cat.gif' });
  a.store.patchProjector({ model: 'Acer P1120', throwRatio: { min: 1.96, max: 2.15 }, fov: 27 });
  a.store.patchCalibration({ landmarks: [{ point: 'box1.top.0', u: 0.4, v: 0.3 }] });
  a.store.patchSettings({ testPattern: true, showEdges: true });
  assert.strictEqual(a.ws.status().dirty, true);

  const file = path.join(a.root, 'shows', 'living room.pmws');
  const r = a.ws.save(file);
  assert.strictEqual(r.saved, file);
  assert.strictEqual(a.ws.status().dirty, false);
  assert.strictEqual(a.ws.status().name, 'living room');

  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(doc.format, FORMAT);
  assert.strictEqual(doc.scene.projector.model, 'Acer P1120');
  assert.strictEqual(doc.scene.calibration.landmarks.length, 1);
  assert.strictEqual(doc.scene.settings.showEdges, true);
  assert.strictEqual(doc.scene.settings.testPattern, undefined, 'transient toggles are not saved');
  assert.deepStrictEqual(doc.media.map((m) => [m.name, m.path]), [['cat.gif', '../data/media/cat.gif']]);

  // Toggling the test pattern does not count as an unsaved change.
  a.store.patchSettings({ testPattern: false });
  assert.strictEqual(a.ws.status().dirty, false);

  // Open in a fresh app with an empty media library: the media is imported.
  const b = setup();
  const o = b.ws.open(file);
  assert.deepStrictEqual(o.imported, ['cat.gif']);
  assert.deepStrictEqual(o.warnings, []);
  const st = b.store.get();
  assert.strictEqual(st.shapes.find((s) => s.id === 'box1').faces.front.media, 'cat.gif');
  assert.strictEqual(st.projector.fov, 27);
  assert.deepStrictEqual(st.calibration.landmarks, [{ point: 'box1.top.0', u: 0.4, v: 0.3 }]);
  assert.strictEqual(b.ws.status().dirty, false);
  assert.strictEqual(fs.readFileSync(path.join(b.data, 'media', 'cat.gif'), 'utf8'), 'GIF89a-cat');

  // Opening is one undo step.
  assert.ok(b.store.undo().ok);
  assert.strictEqual(b.store.get().projector.fov, 30);
});

test('a media name taken by a different file is imported under a new name', () => {
  const a = setup();
  a.media.save('logo.png', Buffer.from('logo-A'));
  a.store.setFaces('cyl1', 'all', { kind: 'media', media: 'logo.png' });
  const file = path.join(a.root, 'w.pmws');
  a.ws.save(file, { copyMedia: true });
  assert.ok(fs.existsSync(path.join(a.root, 'w-media', 'logo.png')));
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).media[0].path, 'w-media/logo.png');

  const b = setup();
  b.media.save('logo.png', Buffer.from('logo-B, different'));
  const o = b.ws.open(file);
  assert.deepStrictEqual(o.renamed, { 'logo.png': 'logo-2.png' });
  assert.strictEqual(b.store.get().shapes.find((s) => s.id === 'cyl1').faces.side.media, 'logo-2.png');
  assert.strictEqual(b.ws.status().dirty, true, 'renamed media differs from the file');
});

test('missing media is reported; plain scene JSON from older pm save opens too', () => {
  const a = setup();
  const legacy = path.join(a.root, 'old.json');
  fs.writeFileSync(legacy, JSON.stringify({ shapes: [{ id: 'b', type: 'cuboid', faces: { top: { kind: 'media', media: 'gone.mp4' } } }] }));
  const o = a.ws.open(legacy);
  assert.deepStrictEqual(a.store.get().shapes.map((s) => s.id), ['b']);
  assert.match(o.warnings.join(), /gone\.mp4/);
  assert.throws(() => a.ws.open(path.join(a.root, 'nope.pmws')), /No file/);
});

test('recent list is most-recent-first, deduplicated, persisted and clearable', () => {
  const a = setup();
  const f1 = path.join(a.root, 'one.pmws');
  const f2 = path.join(a.root, 'two'); // extension is added
  a.ws.save(f1);
  a.ws.save(f2);
  a.ws.open(f1);
  assert.deepStrictEqual(a.ws.recent().map((r) => r.name), ['one', 'two']);
  assert.ok(fs.existsSync(`${f2}.pmws`));

  // A restarted app remembers the open workspace and the list.
  const b = new WorkspaceManager({ store: a.store, media: a.media, file: path.join(a.data, 'workspaces.json') });
  assert.strictEqual(b.status().path, f1);
  assert.strictEqual(b.status().dirty, false);
  assert.strictEqual(b.recent().length, 2);
  fs.unlinkSync(f1);
  assert.strictEqual(b.recent()[0].exists, false);
  b.clearRecent();
  assert.deepStrictEqual(b.recent(), []);
});

test('save without a path needs an open workspace; new keeps the projector', () => {
  const a = setup();
  assert.throws(() => a.ws.save(), /Save As/);
  a.store.patchProjector({ fov: 22 });
  const r = a.ws.newWorkspace();
  assert.strictEqual(r.name, 'Untitled');
  assert.deepStrictEqual(a.store.get().shapes, []);
  assert.strictEqual(a.store.get().projector.fov, 22);
  assert.strictEqual(a.ws.status().dirty, false);
});
