'use strict';
// Workspaces: save the whole setup (shapes, projector, calibration, output settings) to a file of the
// user's choice, open it again later, and keep a list of recently used workspace files.
//
// The app still autosaves its live state to project.json, so nothing is lost between restarts. A
// workspace is the named, portable copy of that state. Media files are referenced, not embedded: each
// used file is stored with a path relative to the workspace file (absolute only when that's not
// possible, e.g. another drive on Windows). With copyMedia the files are copied next to the workspace
// first, so the folder can be moved or shared as a whole.
// Reference photos (src/main/photos.js) always travel with the workspace: they are copied into
// "<workspace>-photos/" next to the file on every save.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { normalizeState, defaultState, httpError } = require('./state');

const FORMAT = 'projection-mapping-workspace';
const EXTENSION = 'pmws';
const MAX_RECENT = 10;
// Output toggles that describe what is on the projector right now, not the workspace. They are not
// saved, don't mark the workspace as changed, and are kept as they are when a workspace is opened.
const TRANSIENT_SETTINGS = ['testPattern', 'blackout', 'dots', 'warpEdit', 'surfaceEdit', 'shapeEdit'];

const isWin = process.platform === 'win32';
const samePath = (a, b) => (isWin ? a.toLowerCase() === b.toLowerCase() : a === b);
const toSlash = (p) => p.split(path.sep).join('/');

/** Scene as stored in a workspace: normalized, without the transient output toggles. */
function workspaceScene(state) {
  const s = normalizeState(state);
  for (const k of TRANSIENT_SETTINGS) delete s.settings[k];
  return s;
}

function mediaNames(state) {
  const names = new Set();
  for (const sh of state.shapes) {
    for (const f of Object.values(sh.faces)) if (f.media) names.add(f.media);
    if (sh.type === 'mesh' && sh.model) names.add(sh.model); // 3D model files travel like media
  }
  // HTML files from the media library (a plain name, not a path) travel like media too.
  for (const h of state.html || []) if (h.kind === 'file' && isLibraryName(h.file)) names.add(h.file);
  return [...names].sort();
}

function renameMedia(state, renames) {
  for (const sh of state.shapes) {
    for (const f of Object.values(sh.faces)) if (f.media && renames[f.media]) f.media = renames[f.media];
    if (sh.model && renames[sh.model]) sh.model = renames[sh.model];
  }
  for (const h of state.html || []) if (h.kind === 'file' && renames[h.file]) h.file = renames[h.file];
}

const isLibraryName = (f) => typeof f === 'string' && !!f && !/[\\/:]/.test(f);

function sameFile(a, b) {
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    if (sa.size !== sb.size) return false;
    if (sa.ino && sa.ino === sb.ino && sa.dev === sb.dev) return true;
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

class WorkspaceManager extends EventEmitter {
  /**
   * store: SceneStore, media: MediaLibrary,
   * file: where the recent list and the current workspace path are kept (null = in memory only).
   */
  constructor({ store, media, photos = null, file = null }) {
    super();
    this.store = store;
    this.media = media;
    this.photos = photos; // PhotoLibrary (null: photos are not copied)
    this.file = file;
    this.current = null; // absolute path of the open workspace file
    this.recentList = [];
    this.baseline = null; // JSON of the scene as last saved/opened, to tell if there are unsaved changes
    this._read();
    if (this.current && fs.existsSync(this.current)) {
      try {
        this.baseline = JSON.stringify(workspaceScene(this._readFile(this.current).scene));
      } catch {
        this.current = null;
      }
    } else this.current = null;
    this._dirty = this._computeDirty();
    store.on('change', () => {
      const d = this._computeDirty();
      if (d !== this._dirty) {
        this._dirty = d;
        this.emit('change', this.status());
      }
    });
  }

  _read() {
    if (!this.file || !fs.existsSync(this.file)) return;
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.current = typeof j.current === 'string' ? j.current : null;
      this.recentList = (Array.isArray(j.recent) ? j.recent : []).filter((p) => typeof p === 'string').slice(0, MAX_RECENT);
    } catch (err) {
      console.error(`Could not read ${this.file}:`, err.message);
    }
  }

  _write() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ current: this.current, recent: this.recentList }, null, 2));
  }

  _computeDirty() {
    const now = JSON.stringify(workspaceScene(this.store.get()));
    return this.baseline === null ? now !== JSON.stringify(workspaceScene(defaultState())) : now !== this.baseline;
  }

  _touch(file) {
    this.recentList = [file, ...this.recentList.filter((p) => !samePath(p, file))].slice(0, MAX_RECENT);
  }

  _changed() {
    this._dirty = this._computeDirty();
    this._write();
    this.emit('change', this.status());
  }

  /** Reads a workspace file. A plain scene JSON (older `pm save` files) is accepted too. */
  _readFile(file) {
    let j;
    try {
      j = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      throw httpError(err.code === 'ENOENT' ? 404 : 400, err.code === 'ENOENT' ? `No file ${file}` : `${file} is not valid JSON: ${err.message}`);
    }
    if (j && j.format === FORMAT) return { scene: j.scene || {}, media: Array.isArray(j.media) ? j.media : [], photoFiles: Array.isArray(j.photos) ? j.photos : [], legacy: false };
    if (j && (Array.isArray(j.shapes) || j.projector)) return { scene: j, media: [], photoFiles: [], legacy: true };
    throw httpError(400, `${file} is not a projection mapping workspace`);
  }

  get dirty() {
    return this._dirty;
  }

  status() {
    return {
      path: this.current,
      name: this.current ? path.basename(this.current).replace(/\.[^.]+$/, '') : 'Untitled',
      dirty: this._dirty,
      recent: this.recent(),
    };
  }

  recent() {
    return this.recentList.map((p) => ({ path: p, name: path.basename(p).replace(/\.[^.]+$/, ''), exists: fs.existsSync(p) }));
  }

  clearRecent() {
    this.recentList = [];
    this._changed();
    return this.status();
  }

  /** Save to `file` (or the current workspace). Returns { path, media: [...], warnings }. */
  save(file, { copyMedia = false } = {}) {
    file = file ? path.resolve(String(file)) : this.current;
    if (!file) throw httpError(400, 'No workspace file yet: give a path (Save As)');
    if (!path.extname(file)) file += `.${EXTENSION}`;
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });

    const scene = workspaceScene(this.store.get());
    const warnings = [];
    const media = [];
    const mediaDir = path.join(dir, `${path.basename(file, path.extname(file))}-media`);
    for (const name of mediaNames(scene)) {
      let src;
      try {
        src = this.media.resolve(name).file;
      } catch {
        warnings.push(`Media "${name}" is used but not in the media library`);
        media.push({ name, missing: true });
        continue;
      }
      if (copyMedia) {
        fs.mkdirSync(mediaDir, { recursive: true });
        const dst = path.join(mediaDir, name);
        if (!sameFile(src, dst)) fs.copyFileSync(src, dst);
        src = dst;
      }
      const rel = path.relative(dir, src);
      media.push({
        name,
        // Relative to the workspace file, with forward slashes, so it works on every OS.
        path: path.isAbsolute(rel) ? src : toSlash(rel),
        absolute: src,
        bytes: fs.statSync(src).size,
      });
    }

    // Reference photos: always copied next to the workspace.
    const photos = [];
    if (this.photos && scene.photos.length) {
      const photoDir = path.join(dir, `${path.basename(file, path.extname(file))}-photos`);
      for (const name of [...new Set(scene.photos.map((p) => p.file))].sort()) {
        let src;
        try {
          src = this.photos.resolve(name).file;
        } catch {
          warnings.push(`Photo file "${name}" is missing from the photo library`);
          photos.push({ name, missing: true });
          continue;
        }
        fs.mkdirSync(photoDir, { recursive: true });
        const dst = path.join(photoDir, name);
        if (!sameFile(src, dst)) fs.copyFileSync(src, dst);
        photos.push({ name, path: toSlash(path.relative(dir, dst)), bytes: fs.statSync(dst).size });
      }
    }

    const doc = { format: FORMAT, version: 1, savedAt: new Date().toISOString(), scene, media, photos };
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2));
    fs.renameSync(tmp, file);

    this.current = file;
    this.baseline = JSON.stringify(scene);
    this._touch(file);
    this._changed();
    return { ...this.status(), saved: file, media, photos, warnings };
  }

  /**
   * Open a workspace file: replace the scene (one undo step) and bring its media into the library.
   * Media that is missing is reported; a file whose name is taken by a different file is imported
   * under a new name and the faces are updated.
   */
  open(file) {
    if (!file) throw httpError(400, 'Give the path of a workspace file');
    file = path.resolve(String(file));
    const { scene, media, photoFiles, legacy } = this._readFile(file);
    const dir = path.dirname(file);
    const warnings = [];
    const imported = [];
    const renames = {};
    for (const m of media) {
      if (!m || typeof m.name !== 'string') continue;
      const candidates = [m.path && path.resolve(dir, m.path), m.absolute].filter(Boolean);
      const src = candidates.find((p) => fs.existsSync(p));
      let have = null;
      try {
        have = this.media.resolve(m.name).file;
      } catch {}
      if (!src) {
        if (!have) warnings.push(`Media "${m.name}" not found (looked in ${candidates.join(', ') || 'nowhere'})`);
        continue;
      }
      if (have && sameFile(have, src)) continue;
      const added = this.media.importFile(src); // picks a free name if the name is taken
      imported.push(added.name);
      if (added.name !== m.name) renames[m.name] = added.name;
    }
    if (legacy) {
      for (const name of mediaNames(normalizeState(scene))) {
        try {
          this.media.resolve(name);
        } catch {
          warnings.push(`Media "${name}" is not in the media library`);
        }
      }
    }
    const next = normalizeState(scene);
    renameMedia(next, renames);
    // Reference photos: bring the files next to the workspace into the photo library.
    const photoRenames = {};
    if (this.photos) {
      const known = new Map(photoFiles.filter((p) => p && typeof p.name === 'string').map((p) => [p.name, p]));
      for (const name of new Set(next.photos.map((p) => p.file))) {
        const m = known.get(name);
        const src = m && m.path && path.resolve(dir, m.path);
        if (src && fs.existsSync(src)) {
          const got = this.photos.importFile(src, name);
          if (got !== name) photoRenames[name] = got;
        } else if (!this.photos.has(name)) warnings.push(`Photo file "${name}" not found${src ? ` (looked in ${src})` : ''}`);
      }
      for (const p of next.photos) if (photoRenames[p.file]) p.file = photoRenames[p.file];
    }
    // Keep what the projector is showing right now (pattern, blackout, dots).
    const live = this.store.get().settings;
    next.settings = { ...(next.settings || {}) };
    for (const k of TRANSIENT_SETTINGS) next.settings[k] = live[k];
    this.store.replace(next);
    this.store.saveNow();

    this.current = file;
    // Compare against the file as it is, so renamed media shows up as an unsaved change.
    this.baseline = JSON.stringify(workspaceScene(scene));
    this._touch(file);
    this._changed();
    return { ...this.status(), opened: file, imported, renamed: renames, photosRenamed: photoRenames, warnings, state: this.store.get() };
  }

  /** Start an untitled workspace: no shapes or groups. The projector, its calibration and the cameras are kept by default (landmarks are dropped: they name shapes). */
  newWorkspace({ keepProjector = true } = {}) {
    const cur = this.store.get();
    const next = keepProjector ? { projector: cur.projector, calibration: { ...cur.calibration, landmarks: [], cameras: (cur.calibration.cameras || []).map((c) => ({ ...c, landmarks: [] })) }, settings: { ...cur.settings, solo: null }, shapes: [] } : { settings: { ...cur.settings, solo: null }, shapes: [] };
    this.store.replace(next);
    this.current = null;
    this.baseline = JSON.stringify(workspaceScene(this.store.get()));
    this._changed();
    return { ...this.status(), state: this.store.get() };
  }
}

module.exports = { WorkspaceManager, workspaceScene, FORMAT, EXTENSION, TRANSIENT_SETTINGS };
