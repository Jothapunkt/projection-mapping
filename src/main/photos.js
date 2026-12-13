'use strict';
// Reference photos: pictures the user takes with a phone (or any camera of the app) to show the agent
// something it would otherwise have to ask for, such as a measuring tape held against the anchor face.
//
// The image files live in one folder (data/photos) and are referenced from the scene by file name
// (state.photos, see normalizePhoto in state.js), so they are undoable and go with the workspace:
// saving a workspace always copies the photos into "<workspace>-photos/" next to the file.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { httpError } = require('./state');

const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const EXT_FOR = { 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const FILE = /^[\w.-]{1,96}$/;

/** Image type from the first bytes (null when it is not a JPEG, PNG or WebP). */
function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Pixel size read from the file header (JPEG SOF, PNG IHDR, WebP VP8/VP8L/VP8X); null if unknown. */
function imageSize(buf) {
  const type = sniff(buf);
  try {
    if (type === 'image/png') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (type === 'image/jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) return null;
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        i += 2 + len;
      }
    }
    if (type === 'image/webp') {
      const chunk = buf.toString('latin1', 12, 16);
      if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (chunk === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
      }
      if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
  } catch {}
  return null;
}

function sameContent(a, b) {
  try {
    return fs.statSync(a).size === fs.statSync(b).size && fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

class PhotoLibrary {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  /** Store image bytes under a new unique name. Returns { file, type, bytes, width, height }. */
  save(buffer, { takenAt = new Date() } = {}) {
    const type = sniff(buffer);
    if (!type) throw httpError(400, 'The photo must be a JPEG, PNG or WebP image');
    const stamp = new Date(takenAt).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    let file;
    do file = `photo-${stamp}-${crypto.randomBytes(3).toString('hex')}${EXT_FOR[type]}`;
    while (fs.existsSync(path.join(this.dir, file)));
    fs.writeFileSync(path.join(this.dir, file), buffer);
    return { file, type, bytes: buffer.length, ...(imageSize(buffer) || {}) };
  }

  resolve(file) {
    file = String(file || '');
    if (!FILE.test(file) || file.startsWith('.') || !TYPES[path.extname(file).toLowerCase()]) throw httpError(400, `Invalid photo file name "${file}"`);
    const abs = path.join(this.dir, file);
    if (!fs.existsSync(abs)) throw httpError(404, `Photo file "${file}" is missing from ${this.dir}`);
    return { file: abs, type: TYPES[path.extname(file).toLowerCase()] };
  }

  has(file) {
    try {
      this.resolve(file);
      return true;
    } catch {
      return false;
    }
  }

  /** Bring a file into the library under its own name, or a new one if that name holds something else. Returns the name used. */
  importFile(src, name = path.basename(src)) {
    if (!FILE.test(name) || !TYPES[path.extname(name).toLowerCase()]) name = `photo-imported${path.extname(src).toLowerCase() || '.jpg'}`;
    const dst = path.join(this.dir, name);
    if (fs.existsSync(dst)) {
      if (sameContent(src, dst)) return name;
      const ext = path.extname(name);
      const stem = name.slice(0, -ext.length);
      let n = 2;
      while (fs.existsSync(path.join(this.dir, `${stem}-${n}${ext}`))) n++;
      name = `${stem}-${n}${ext}`;
    }
    fs.copyFileSync(src, path.join(this.dir, name));
    return name;
  }
}

/**
 * Where a photo is linked: the face being edited (an anchor shown for dragging), else the shape
 * being reshaped, else nothing. Returns { shape, face, surface } with only the known parts.
 */
function defaultTarget(state) {
  const s = state.settings || {};
  const su = s.surfaceEdit && (state.surfaces || []).find((x) => x.id === s.surfaceEdit);
  if (su && su.source && su.source.anchor) return { shape: su.source.anchor.shape, face: su.source.anchor.face, surface: su.id };
  if (su) return { surface: su.id };
  if (s.shapeEdit) return { shape: s.shapeEdit };
  return {};
}

/** What a phone can link a photo to: shapes with their faces, and projector-space surfaces (anchors first). */
function photoTargets(state) {
  const anchors = (state.surfaces || []).filter((x) => x.source && x.source.anchor);
  return {
    default: defaultTarget(state),
    anchors: anchors.map((x) => ({ surface: x.id, name: x.name || x.id, shape: x.source.anchor.shape, face: x.source.anchor.face })),
    shapes: state.shapes.map((sh) => ({ id: sh.id, name: sh.name || sh.id, type: sh.type, faces: Object.keys(sh.faces) })),
    surfaces: (state.surfaces || []).filter((x) => !(x.source && x.source.anchor)).map((x) => ({ id: x.id, name: x.name || x.id })),
  };
}

/** A photo as agents see it: the stored fields plus what it is linked to, in words, and the image URL. */
function describePhoto(state, p) {
  const out = { ...p, image: `/api/photos/${encodeURIComponent(p.id)}/image` };
  const sh = p.shape && state.shapes.find((x) => x.id === p.shape);
  const su = p.surface && (state.surfaces || []).find((x) => x.id === p.surface);
  const parts = [];
  if (p.shape) parts.push(sh ? `${sh.name || sh.id} (${sh.id}${p.face ? `.${p.face}` : ''}, ${sh.type}${sh.type === 'cuboid' ? ` ${sh.size.x}×${sh.size.y}×${sh.size.z} m` : ''})` : `${p.shape}${p.face ? `.${p.face}` : ''} (shape no longer exists)`);
  if (p.surface) parts.push(su ? `${su.source && su.source.anchor ? 'anchor' : 'surface'} ${su.id}` : `surface ${p.surface} (no longer exists)`);
  out.linkedTo = parts.join(', ') || null;
  return out;
}

/**
 * Everything the API, the phone page and the config window do with photos.
 * store: SceneStore, library: PhotoLibrary,
 * grab({ camera }) -> Promise<Buffer> (a JPEG frame of an app camera; optional),
 * transform(buffer, { maxWidth, crop, format, quality }) -> { buffer, type } (resize/crop; optional).
 */
function createPhotoService({ store, library, grab = null, transform = null }) {
  const state = () => store.get();
  const list = ({ shape = null, face = null, surface = null } = {}) =>
    state().photos
      .filter((p) => (!shape || p.shape === shape) && (!face || p.face === face) && (!surface || p.surface === surface))
      .map((p) => describePhoto(state(), p));

  /** Store image bytes and add the photo to the scene. body: { shape, face, surface, note, camera, takenAt }. */
  function add(buffer, body = {}) {
    const takenAt = body.takenAt && !Number.isNaN(Date.parse(body.takenAt)) ? new Date(body.takenAt).toISOString() : new Date().toISOString();
    const link = {};
    // "default": link to whatever is being edited right now (the anchor face being dragged, ...).
    const target = body.target === 'default' || (body.shape === undefined && body.surface === undefined && body.target === undefined) ? defaultTarget(state()) : {};
    for (const k of ['shape', 'face', 'surface']) {
      const v = body[k] !== undefined ? body[k] : target[k];
      if (typeof v === 'string' && v) link[k] = v;
    }
    // Check the link before writing the file.
    if (link.shape || link.face || link.surface) store.checkPhotoLink(link);
    const saved = library.save(buffer, { takenAt });
    const p = store.addPhoto({
      file: saved.file,
      ...link,
      note: typeof body.note === 'string' ? body.note : '',
      camera: typeof body.camera === 'string' ? body.camera : '',
      takenAt,
      width: saved.width,
      height: saved.height,
    });
    return describePhoto(state(), p);
  }

  /** Take a photo with one of the app's cameras (main webcam, phone:<name>, extra cameras). */
  async function take(body = {}) {
    if (!grab) throw httpError(503, 'Taking photos with the app cameras is not available here');
    const camera = body.camera || 'main';
    const buffer = await grab({ camera });
    return add(buffer, { ...body, camera });
  }

  function image(id, opts = {}) {
    const p = store.getPhoto(id);
    const { file, type } = library.resolve(p.file);
    const buffer = fs.readFileSync(file);
    const wants = opts.crop || opts.maxWidth > 0 || (opts.format && opts.format !== 'original');
    if (!wants || !transform) return { buffer, type };
    return transform(buffer, opts);
  }

  return {
    list,
    get: (id) => describePhoto(state(), store.getPhoto(id)),
    add,
    take,
    image,
    patch: (id, patch) => describePhoto(state(), store.patchPhoto(id, patch)),
    remove: (ids) => store.removePhotos(ids),
    targets: () => photoTargets(state()),
  };
}

module.exports = { PhotoLibrary, createPhotoService, sniff, imageSize, defaultTarget, photoTargets, describePhoto };
