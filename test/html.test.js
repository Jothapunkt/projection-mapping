'use strict';
// HTML sources in the scene model: creating, changing, showing on faces, removing, workspaces.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SceneStore, htmlUsage, normalizeState } = require('../src/main/state');
const { MediaLibrary } = require('../src/main/media');
const { WorkspaceManager } = require('../src/main/workspace');

test('setHtml creates a source with defaults and shows it on faces in one undo step', () => {
  const s = new SceneStore(null);
  const src = s.setHtml('clock', { url: 'https://example.com/clock', on: { box1: ['front', 'top'], cyl1: 'all' } });
  assert.deepStrictEqual(src, { id: 'clock', name: '', kind: 'url', url: 'https://example.com/clock', width: 1280, height: 720, fps: 30, zoom: 1, transparent: false, audio: false });
  const st = s.get();
  assert.strictEqual(st.shapes[0].faces.front.kind, 'html');
  assert.strictEqual(st.shapes[0].faces.front.html, 'clock');
  assert.strictEqual(st.shapes[0].faces.left.kind, 'color');
  assert.deepStrictEqual(htmlUsage(st).clock.map((u) => `${u.shape}.${u.face}`), ['box1.front', 'box1.top', 'cyl1.side', 'cyl1.top', 'cyl1.bottom']);
  s.undo();
  assert.strictEqual(s.get().html.length, 0);
  assert.strictEqual(s.get().shapes[0].faces.front.kind, 'color');
});

test('changing the content switches kind; PATCH keeps other fields; PUT resets them', () => {
  const s = new SceneStore(null);
  s.setHtml('a', { markup: '<b>hi</b>', width: 640, fps: 12 });
  let a = s.setHtml('a', { url: 'http://localhost:3000' });
  assert.strictEqual(a.kind, 'url');
  assert.strictEqual(a.markup, undefined);
  assert.strictEqual(a.width, 640);
  a = s.setHtml('a', { fps: 500, width: 5 });
  assert.strictEqual(a.fps, 60);
  assert.strictEqual(a.width, 16);
  a = s.setHtml('a', { file: 'page.html' }, { replace: true });
  assert.strictEqual(a.kind, 'file');
  assert.strictEqual(a.width, 1280);
  assert.throws(() => s.setHtml('b', { width: 3 }), /needs url, file, markup or widget/);
  assert.throws(() => s.setHtml('b', { url: 'javascript:alert(1)' }), /url must start/);
  assert.throws(() => s.setHtml('b c', { markup: 'x' }), /id may use/);
  assert.throws(() => s.setHtml('b', { markup: 'x', url: 'http://x' }), /only one/);
});

test('removing a source turns its faces back to color; clear removes all', () => {
  const s = new SceneStore(null);
  s.setHtml('a', { markup: 'a', on: { box1: 'all' } });
  s.setHtml('b', { markup: 'b', on: { cyl1: ['side'] } });
  s.removeHtml(['a']);
  let st = s.get();
  assert.deepStrictEqual(st.html.map((x) => x.id), ['b']);
  assert.ok(Object.values(st.shapes[0].faces).every((f) => f.kind === 'color' && f.html === undefined));
  assert.strictEqual(st.shapes[1].faces.side.html, 'b');
  s.removeHtml([]);
  st = s.get();
  assert.strictEqual(st.html.length, 0);
  assert.strictEqual(st.shapes[1].faces.side.kind, 'color');
  assert.throws(() => s.removeHtml(['nope']), /No HTML source/);
});

test('htmlUsage ignores hidden shapes, masks and modes that replace content', () => {
  const s = new SceneStore(null);
  s.setHtml('a', { markup: 'a', on: { box1: ['front'] } });
  assert.ok(htmlUsage(s.get()).a);
  s.patchShape('box1', { visible: false });
  assert.deepStrictEqual(htmlUsage(s.get()), {});
  s.patchShape('box1', { visible: true, mask: true });
  assert.deepStrictEqual(htmlUsage(s.get()), {});
  s.patchShape('box1', { mask: null });
  s.patchSettings({ testPattern: true });
  assert.deepStrictEqual(htmlUsage(s.get()), {});
});

test('face regions are normalized and dropped when they cover everything', () => {
  const st = normalizeState({ shapes: [{ id: 'p', type: 'panel', faces: { front: { kind: 'html', html: 'a', region: [0.5, 0, 0.8, 2] } } }] });
  assert.deepStrictEqual(st.shapes[0].faces.front.region, { x: 0.5, y: 0, width: 0.5, height: 1 });
  const full = normalizeState({ shapes: [{ id: 'p', type: 'panel', faces: { front: { region: { x: 0, y: 0, width: 1, height: 1 } } } }] });
  assert.strictEqual(full.shapes[0].faces.front.region, undefined);
});

test('batch ops html and removeHtml', () => {
  const s = new SceneStore(null);
  const r = s.batch([
    { op: 'html', id: 'x', url: 'https://example.com' },
    { op: 'faces', id: 'box1', faces: ['front'], content: { kind: 'html', html: 'x' } },
    { op: 'html', id: 'y', markup: '<p>y</p>' },
    { op: 'removeHtml', id: 'y' },
  ]);
  assert.deepStrictEqual(r.results, ['x', 'box1', 'y', 'y']);
  assert.deepStrictEqual(s.get().html.map((h) => h.id), ['x']);
  s.undo();
  assert.strictEqual(s.get().html.length, 0);
});

test('workspaces carry HTML sources and HTML files from the media library', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmhtml-'));
  const store = new SceneStore(null);
  const media = new MediaLibrary(path.join(root, 'media'));
  const ws = new WorkspaceManager({ store, media, file: path.join(root, 'workspaces.json') });
  media.save('page.html', Buffer.from('<h1>page</h1>'));
  store.setHtml('p', { file: 'page.html', on: { box1: ['front'] } });
  store.setHtml('q', { file: path.join(root, 'elsewhere.html') });
  const file = path.join(root, 'show.pmws');
  const r = ws.save(file, { copyMedia: true });
  assert.deepStrictEqual(r.media.map((m) => m.name), ['page.html']);
  assert.ok(fs.existsSync(path.join(root, 'show-media', 'page.html')));

  // Open in a fresh app whose library already has a different page.html: it gets renamed.
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'pmhtml-'));
  const store2 = new SceneStore(null);
  const media2 = new MediaLibrary(path.join(root2, 'media'));
  media2.save('page.html', Buffer.from('<h1>other</h1>'));
  const ws2 = new WorkspaceManager({ store: store2, media: media2, file: path.join(root2, 'workspaces.json') });
  ws2.open(file);
  const st = store2.get();
  const p = st.html.find((h) => h.id === 'p');
  assert.notStrictEqual(p.file, 'page.html');
  assert.strictEqual(fs.readFileSync(path.join(root2, 'media', p.file), 'utf8'), '<h1>page</h1>');
  assert.strictEqual(st.html.find((h) => h.id === 'q').file, path.join(root, 'elsewhere.html'));
  assert.strictEqual(st.shapes[0].faces.front.html, 'p');
});
