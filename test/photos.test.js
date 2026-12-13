'use strict';
// Reference photos: stored in the photo library, linked to shapes/faces in the scene, saved with workspaces.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { SceneStore } = require('../src/main/state');
const { MediaLibrary } = require('../src/main/media');
const { WorkspaceManager } = require('../src/main/workspace');
const { PhotoLibrary, createPhotoService, imageSize, sniff } = require('../src/main/photos');

// A real (tiny) PNG, w x h, so size sniffing is tested on actual bytes.
function png(w, h, seed = 0) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, seed);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Minimal JPEG header with a SOF0 segment (enough for size sniffing).
function jpegHeader(w, h) {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0]), sof, Buffer.from([0xff, 0xd9])]);
}

function setup(root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmphoto-'))) {
  const data = path.join(root, 'data');
  const store = new SceneStore(null);
  const media = new MediaLibrary(path.join(data, 'media'));
  const library = new PhotoLibrary(path.join(data, 'photos'));
  const ws = new WorkspaceManager({ store, media, photos: library, file: path.join(data, 'workspaces.json') });
  const photos = createPhotoService({ store, library, grab: async () => png(8, 6, 77) });
  return { root, data, store, media, library, ws, photos };
}

test('image type and size are read from the file header', () => {
  assert.strictEqual(sniff(png(4, 3)), 'image/png');
  assert.deepStrictEqual(imageSize(png(40, 30)), { width: 40, height: 30 });
  assert.strictEqual(sniff(jpegHeader(4032, 3024)), 'image/jpeg');
  assert.deepStrictEqual(imageSize(jpegHeader(4032, 3024)), { width: 4032, height: 3024 });
  assert.strictEqual(sniff(Buffer.from('not an image at all')), null);
});

test('a photo is stored, linked to a shape face, changed and removed (undo brings it back)', () => {
  const a = setup();
  const p = a.photos.add(png(16, 9), { shape: 'box1', face: 'front', note: 'tape along the top edge', camera: 'phone:iphone' });
  assert.strictEqual(p.id, 'p1');
  assert.strictEqual(p.width, 16);
  assert.strictEqual(p.height, 9);
  assert.match(p.linkedTo, /box1\.front, cuboid 0\.3×0\.3×0\.3 m/);
  assert.ok(fs.existsSync(path.join(a.library.dir, p.file)));
  assert.strictEqual(a.store.get().photos.length, 1);

  assert.throws(() => a.photos.add(png(2, 2), { shape: 'box1', face: 'side' }), /no face "side"/);
  assert.throws(() => a.photos.add(png(2, 2), { shape: 'nope' }), /No shape "nope"/);
  assert.throws(() => a.photos.add(Buffer.from('hello world, not a picture'), { shape: '' }), /JPEG, PNG or WebP/);

  const r = a.photos.patch('p1', { reading: 'front is 0.812 m wide' });
  assert.strictEqual(r.reading, 'front is 0.812 m wide');
  assert.strictEqual(r.note, 'tape along the top edge');
  // Linking to another shape drops the old face.
  assert.strictEqual(a.photos.patch('p1', { shape: 'cyl1' }).face, undefined);
  assert.deepStrictEqual(a.photos.list({ shape: 'cyl1' }).map((x) => x.id), ['p1']);
  assert.deepStrictEqual(a.photos.list({ shape: 'box1' }), []);

  const p2 = a.photos.add(png(4, 4), { shape: '' });
  assert.strictEqual(p2.id, 'p2');
  assert.strictEqual(p2.linkedTo, null);
  a.photos.remove(['p2']);
  assert.strictEqual(a.photos.add(png(4, 4), { shape: '' }).id, 'p2', 'counts up from the highest id still there');
  a.photos.remove(['p1']);
  assert.deepStrictEqual(a.store.get().photos.map((x) => x.id), ['p2']);
  a.store.undo();
  assert.deepStrictEqual(a.store.get().photos.map((x) => x.id), ['p1', 'p2']);
  assert.strictEqual(a.photos.image('p1').type, 'image/png');
});

test('without a link a photo goes to the anchor face being dragged', async () => {
  const a = setup();
  a.store.addSurfaces([{ id: 'a1', name: 'Shelf front', outline: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]], source: { anchor: { shape: 'box1', face: 'front' } } }]);
  a.store.patchSettings({ surfaceEdit: 'a1' });
  const t = a.photos.targets();
  assert.deepStrictEqual(t.default, { shape: 'box1', face: 'front', surface: 'a1' });
  assert.deepStrictEqual(t.anchors.map((x) => x.surface), ['a1']);
  const p = await a.photos.take({ camera: 'phone:pixel' });
  assert.strictEqual(p.shape, 'box1');
  assert.strictEqual(p.face, 'front');
  assert.strictEqual(p.surface, 'a1');
  assert.strictEqual(p.camera, 'phone:pixel');
  assert.match(p.linkedTo, /anchor a1/);
  // Linking to an anchor surface alone links its shape and face too.
  const q = a.photos.patch(p.id, { shape: null, face: null, surface: 'a1' });
  assert.deepStrictEqual([q.shape, q.face, q.surface], ['box1', 'front', 'a1']);
  // An explicit "nothing" is respected.
  assert.strictEqual(a.photos.add(png(3, 3), { shape: '' }).linkedTo, null);
});

test('workspaces always carry their photos, also into another data folder', () => {
  const a = setup();
  a.photos.add(png(10, 10, 1), { shape: 'box1', face: 'top', note: 'depth' });
  const file = path.join(a.root, 'shows', 'shelf.pmws');
  const r = a.ws.save(file);
  assert.strictEqual(r.photos.length, 1);
  const copied = path.join(a.root, 'shows', 'shelf-photos', r.photos[0].name);
  assert.ok(fs.existsSync(copied));
  assert.strictEqual(r.photos[0].path, `shelf-photos/${r.photos[0].name}`);
  assert.strictEqual(a.ws.status().dirty, false);

  // Another machine: a fresh data folder where a different file already has the same name.
  const b = setup();
  fs.writeFileSync(path.join(b.library.dir, r.photos[0].name), png(5, 5, 200));
  const o = b.ws.open(file);
  assert.deepStrictEqual(o.warnings, []);
  const got = b.store.get().photos[0];
  assert.notStrictEqual(got.file, r.photos[0].name, 'imported under a new name');
  assert.ok(fs.readFileSync(path.join(b.library.dir, got.file)).equals(fs.readFileSync(copied)));
  assert.strictEqual(got.note, 'depth');

  // Opening again in the first data folder reuses the identical file.
  const o2 = a.ws.open(file);
  assert.deepStrictEqual(o2.photosRenamed, {});

  // A missing photo file is reported, not fatal.
  fs.rmSync(path.join(a.root, 'shows', 'shelf-photos'), { recursive: true });
  const c = setup();
  assert.match(c.ws.open(file).warnings.join('\n'), /Photo file ".*" not found/);
});
