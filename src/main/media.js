'use strict';
// Media library: images, GIFs and videos that can be projected onto faces, and 3D model files
// (OBJ, STL, PLY, GLB) used by mesh shapes.
// Files live in one folder and are referenced from the scene by file name.

const fs = require('fs');
const path = require('path');
const { httpError } = require('./state');

const TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  // Web pages for HTML sources (kind "file"). Keep them self-contained (inline CSS/JS, data: URLs)
  // or reference other media files by name: they are loaded relative to the media folder.
  '.html': 'text/html',
  '.htm': 'text/html',
  // 3D models for mesh shapes (meters, Y up; see README "Shapes")
  '.obj': 'model/obj',
  '.stl': 'model/stl',
  '.ply': 'model/ply',
  '.glb': 'model/gltf-binary',
};

function mimeFor(name) {
  return TYPES[path.extname(name).toLowerCase()] || null;
}

function safeName(name) {
  const base = path.basename(String(name || '')).replace(/[^\w.\- ]+/g, '_').trim();
  if (!base || base.startsWith('.')) throw httpError(400, 'Invalid media file name');
  if (!mimeFor(base)) throw httpError(400, `Unsupported media type "${path.extname(base)}". Supported: ${Object.keys(TYPES).join(' ')}`);
  return base;
}

class MediaLibrary {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  list() {
    return fs
      .readdirSync(this.dir)
      .filter((f) => mimeFor(f))
      .sort()
      .map((name) => {
        const st = fs.statSync(path.join(this.dir, name));
        return { name, type: mimeFor(name), bytes: st.size, mtime: Math.round(st.mtimeMs) };
      });
  }

  // Pick a name that does not collide with an existing, different file.
  _uniqueName(name) {
    const ext = path.extname(name);
    const stem = name.slice(0, -ext.length);
    let candidate = name;
    let n = 2;
    while (fs.existsSync(path.join(this.dir, candidate))) candidate = `${stem}-${n++}${ext}`;
    return candidate;
  }

  save(name, buffer, { overwrite = false } = {}) {
    let finalName = safeName(name);
    if (!overwrite) finalName = this._uniqueName(finalName);
    fs.writeFileSync(path.join(this.dir, finalName), buffer);
    return { name: finalName, type: mimeFor(finalName), bytes: buffer.length };
  }

  importFile(srcPath, opts) {
    return this.save(path.basename(srcPath), fs.readFileSync(srcPath), opts);
  }

  resolve(name) {
    const file = path.join(this.dir, safeName(name));
    if (!fs.existsSync(file)) throw httpError(404, `No media named "${name}"`);
    return { file, type: mimeFor(file) };
  }

  remove(name) {
    const { file } = this.resolve(name);
    fs.unlinkSync(file);
    return { removed: path.basename(file) };
  }
}

module.exports = { MediaLibrary, mimeFor };
