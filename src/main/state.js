'use strict';
// Scene state: the single source of truth for shapes, projector pose and output settings.
// Both windows, the HTTP API and the CLI all read and change the scene through this module.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const CUBOID_FACES = ['front', 'back', 'left', 'right', 'top', 'bottom'];
const CYLINDER_FACES = ['side', 'top', 'bottom'];
const SHAPE_TYPES = ['cuboid', 'cylinder'];
const FACE_KINDS = ['color', 'media', 'off'];
const FITS = ['stretch', 'cover', 'contain'];
const PALETTE = ['#ff3b30', '#34c759', '#007aff', '#ffcc00', '#af52de', '#ff9500', '#5ac8fa', '#ff2d55'];

function facesFor(type) {
  return type === 'cylinder' ? CYLINDER_FACES : CUBOID_FACES;
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

// Deep merge for PATCH semantics: objects merge, everything else replaces. `null` deletes a key.
function deepMerge(target, patch) {
  if (!isObj(patch)) return clone(patch);
  const out = isObj(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (isObj(v)) out[k] = deepMerge(out[k], v);
    else out[k] = clone(v);
  }
  return out;
}

function num(v, fallback) {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : fallback;
}

// Accepts {x,y,z} objects or [x,y,z] arrays.
function vec3(v, d) {
  if (Array.isArray(v)) v = { x: v[0], y: v[1], z: v[2] };
  v = isObj(v) ? v : {};
  return { x: num(v.x, d.x), y: num(v.y, d.y), z: num(v.z, d.z) };
}

function color(v, fallback) {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : fallback;
}

function normalizeFace(face, fallbackColor) {
  face = isObj(face) ? face : {};
  const kind = FACE_KINDS.includes(face.kind) ? face.kind : 'color';
  const out = { kind, color: color(face.color, fallbackColor) };
  if (typeof face.media === 'string' && face.media) out.media = face.media;
  out.fit = FITS.includes(face.fit) ? face.fit : 'stretch';
  out.rotation = num(face.rotation, 0); // degrees, rotates the image on the face
  out.brightness = Math.max(0, Math.min(1, num(face.brightness, 1)));
  return out;
}

function normalizeShape(shape, index = 0) {
  shape = isObj(shape) ? shape : {};
  const type = SHAPE_TYPES.includes(shape.type) ? shape.type : 'cuboid';
  const out = {
    id: String(shape.id || `${type}-${Date.now().toString(36)}`),
    name: typeof shape.name === 'string' ? shape.name : '',
    type,
    visible: shape.visible !== false,
    position: vec3(shape.position, { x: 0, y: 0, z: 0 }),
    rotation: vec3(shape.rotation, { x: 0, y: 0, z: 0 }),
  };
  if (type === 'cuboid') {
    out.size = vec3(shape.size, { x: 0.3, y: 0.3, z: 0.3 });
  } else {
    out.radius = Math.max(0.001, num(shape.radius, 0.15));
    out.height = Math.max(0.001, num(shape.height, 0.4));
    out.segments = Math.round(Math.max(8, Math.min(256, num(shape.segments, 64))));
  }
  const faces = isObj(shape.faces) ? shape.faces : {};
  out.faces = {};
  facesFor(type).forEach((f, i) => {
    out.faces[f] = normalizeFace(faces[f], PALETTE[(index + i) % PALETTE.length]);
  });
  return out;
}

function normalizeThrowRatio(t) {
  if (typeof t === 'number' || typeof t === 'string') t = { min: t, max: t };
  if (!isObj(t)) return null;
  const a = num(t.min, NaN);
  const b = num(t.max, a);
  if (!(a > 0) || !(b > 0)) return null;
  return { min: Math.min(a, b), max: Math.max(a, b) };
}

function normalizeProjector(p) {
  p = isObj(p) ? p : {};
  const ls = isObj(p.lensShift) ? p.lensShift : {};
  return {
    position: vec3(p.position, { x: 0, y: 0.5, z: 2 }),
    // Degrees. Applied in YXZ order: yaw (y), then pitch (x), then roll (z).
    rotation: vec3(p.rotation, { x: -10, y: 0, z: 0 }),
    fov: Math.max(1, Math.min(170, num(p.fov, 30))), // vertical field of view in degrees
    // Lens shift as a fraction of the image size (0.5 = image moved up by half its height).
    lensShift: { x: num(ls.x, 0), y: num(ls.y, 0) },
    // Projector model and its throw ratio (distance / image width), e.g. from the spec sheet.
    // A zoom lens has a range. The calibration keeps the fov inside the range this allows.
    model: typeof p.model === 'string' ? p.model : '',
    throwRatio: normalizeThrowRatio(p.throwRatio),
    near: Math.max(0.001, num(p.near, 0.05)),
    far: Math.max(0.1, num(p.far, 100)),
  };
}

function normalizeSettings(s) {
  s = isObj(s) ? s : {};
  return {
    // Calibration pattern: labelled, distinctly colored faces with a grid and outlines.
    testPattern: !!s.testPattern,
    // Draw white outlines on all shape edges on top of the normal content.
    showEdges: !!s.showEdges,
    // Output pure black (e.g. to take a webcam reference frame).
    blackout: !!s.blackout,
    // Show the calibration dot grid (state.calibration.dots) full screen instead of the scene.
    dots: !!s.dots,
    background: color(s.background, '#000000'),
  };
}

const DOT_DEFAULTS = { cols: 24, rows: 14, size: 0.25, margin: 0.03, color: '#ffffff', background: '#000000' };

function normalizeCalibration(c) {
  c = isObj(c) ? c : {};
  const d = isObj(c.dots) ? c.dots : {};
  const clamp = (v, lo, hi, def) => Math.max(lo, Math.min(hi, num(v, def)));
  const out = {
    // Coded dot grid used for measuring (also shown by settings.dots).
    dots: {
      cols: Math.round(clamp(d.cols, 2, 128, DOT_DEFAULTS.cols)),
      rows: Math.round(clamp(d.rows, 2, 128, DOT_DEFAULTS.rows)),
      size: clamp(d.size, 0.05, 0.45, DOT_DEFAULTS.size), // dot radius as a fraction of the dot spacing
      margin: clamp(d.margin, 0, 0.3, DOT_DEFAULTS.margin), // empty border, fraction of the output size
      color: color(d.color, DOT_DEFAULTS.color),
      background: color(d.background, DOT_DEFAULTS.background),
    },
    // Wait after changing the projected image before grabbing a webcam frame (camera latency).
    settleMs: Math.round(clamp(c.settleMs, 0, 5000, 400)),
    // Model points marked in the webcam image, u/v = 0..1 across the frame.
    landmarks: (Array.isArray(c.landmarks) ? c.landmarks : [])
      .filter((l) => isObj(l) && typeof l.point === 'string' && Number.isFinite(+l.u) && Number.isFinite(+l.v))
      .map((l) => ({ point: l.point, u: +l.u, v: +l.v })),
    camera: null,
  };
  // Webcam pose and lens from the last calibration (start point for the next one).
  if (isObj(c.camera) && isObj(c.camera.position)) {
    out.camera = {
      position: vec3(c.camera.position, { x: 0, y: 0, z: 0 }),
      rotation: vec3(c.camera.rotation, { x: 0, y: 0, z: 0 }),
      fov: clamp(c.camera.fov, 1, 170, 60),
      lensShift: { x: num(c.camera.lensShift?.x, 0), y: num(c.camera.lensShift?.y, 0) },
    };
  }
  return out;
}

function normalizeState(s) {
  s = isObj(s) ? s : {};
  const shapes = Array.isArray(s.shapes) ? s.shapes.map(normalizeShape) : [];
  // Ensure unique ids.
  const seen = new Set();
  for (const sh of shapes) {
    let id = sh.id;
    let n = 2;
    while (seen.has(id)) id = `${sh.id}-${n++}`;
    sh.id = id;
    seen.add(id);
  }
  return {
    version: 1,
    projector: normalizeProjector(s.projector),
    settings: normalizeSettings(s.settings),
    calibration: normalizeCalibration(s.calibration),
    shapes,
  };
}

function defaultState() {
  return normalizeState({
    projector: { position: { x: 0, y: 0.5, z: 2 }, rotation: { x: -8, y: 0, z: 0 }, fov: 30 },
    shapes: [
      { id: 'box1', name: 'Box', type: 'cuboid', position: { x: -0.3, y: 0.15, z: 0 }, rotation: { x: 0, y: 20, z: 0 }, size: { x: 0.3, y: 0.3, z: 0.3 } },
      { id: 'cyl1', name: 'Cylinder', type: 'cylinder', position: { x: 0.3, y: 0.2, z: 0 }, radius: 0.12, height: 0.4 },
    ],
  });
}

class SceneStore extends EventEmitter {
  constructor(file) {
    super();
    this.file = file;
    this.history = [];
    this.future = [];
    this.state = defaultState();
    if (file && fs.existsSync(file)) {
      try {
        this.state = normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch (err) {
        console.error(`Could not read ${file}, starting with the default scene:`, err.message);
      }
    }
    this._saveTimer = null;
  }

  get() {
    return clone(this.state);
  }

  _commit(next, { record = true } = {}) {
    next = normalizeState(next);
    if (JSON.stringify(next) === JSON.stringify(this.state)) return this.get();
    if (record) {
      this.history.push(this.state);
      if (this.history.length > 200) this.history.shift();
      this.future = [];
    }
    this.state = next;
    this._scheduleSave();
    this.emit('change', this.get());
    return this.get();
  }

  _scheduleSave() {
    if (!this.file) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 300);
  }

  saveNow() {
    if (!this.file) return;
    clearTimeout(this._saveTimer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // Write to a temp file and rename, so a crash mid-write never leaves a broken project file.
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.file);
  }

  replace(state) {
    return this._commit(state);
  }

  patch(patch) {
    if (!isObj(patch)) throw httpError(400, 'Body must be a JSON object');
    const { shapes, ...rest } = patch;
    const next = deepMerge(this.state, rest);
    next.shapes = Array.isArray(shapes) ? shapes : this.state.shapes;
    return this._commit(next);
  }

  patchProjector(patch) {
    return this._commit({ ...this.state, projector: deepMerge(this.state.projector, patch) }).projector;
  }

  patchSettings(patch) {
    return this._commit({ ...this.state, settings: deepMerge(this.state.settings, patch) }).settings;
  }

  getShape(id) {
    const s = this.state.shapes.find((x) => x.id === id);
    if (!s) throw httpError(404, `No shape with id "${id}"`);
    return clone(s);
  }

  addShape(shape) {
    shape = isObj(shape) ? { ...shape } : {};
    const type = SHAPE_TYPES.includes(shape.type) ? shape.type : 'cuboid';
    if (!shape.id) {
      const prefix = type === 'cylinder' ? 'cyl' : 'box';
      let n = 1;
      while (this.state.shapes.some((s) => s.id === `${prefix}${n}`)) n++;
      shape.id = `${prefix}${n}`;
    } else if (this.state.shapes.some((s) => s.id === shape.id)) {
      throw httpError(409, `A shape with id "${shape.id}" already exists`);
    }
    const normalized = normalizeShape({ ...shape, type }, this.state.shapes.length);
    this._commit({ ...this.state, shapes: [...this.state.shapes, normalized] });
    return this.getShape(normalized.id);
  }

  patchShape(id, patch) {
    const current = this.getShape(id);
    if (!isObj(patch)) throw httpError(400, 'Body must be a JSON object');
    let merged = deepMerge(current, patch);
    if (patch.type && patch.type !== current.type) merged.faces = patch.faces || {};
    const newId = merged.id;
    if (newId !== id && this.state.shapes.some((s) => s.id === newId)) {
      throw httpError(409, `A shape with id "${newId}" already exists`);
    }
    const idx = this.state.shapes.findIndex((s) => s.id === id);
    const shapes = this.state.shapes.slice();
    shapes[idx] = normalizeShape(merged, idx);
    this._commit({ ...this.state, shapes });
    return this.getShape(newId);
  }

  // Set the same content on several faces at once ("all" = every face of the shape).
  setFaces(id, faces, content) {
    const shape = this.getShape(id);
    const names = faces === 'all' || !faces ? facesFor(shape.type) : [].concat(faces);
    const patch = { faces: {} };
    for (const f of names) {
      if (!facesFor(shape.type).includes(f)) throw httpError(400, `Shape "${id}" has no face "${f}" (faces: ${facesFor(shape.type).join(', ')})`);
      patch.faces[f] = content;
    }
    return this.patchShape(id, patch);
  }

  removeShape(id) {
    this.getShape(id);
    this._commit({ ...this.state, shapes: this.state.shapes.filter((s) => s.id !== id) });
    return { removed: id };
  }

  patchCalibration(patch) {
    return this._commit({ ...this.state, calibration: deepMerge(this.state.calibration, patch) }).calibration;
  }

  /**
   * Apply many changes at once, as one undo step. Nothing is applied if any operation fails.
   * ops: [{ op: 'add', ...shape } | { op: 'patch', id, ...changes } | { op: 'remove', id }
   *       | { op: 'faces', id, faces, content } | { op: 'nudge', id, values: { 'position.x': 0.01 } }
   *       | { op: 'projector', ...changes } | { op: 'settings', ...changes } | { op: 'calibration', ...changes }]
   * id may be 'projector' for nudge. Returns { applied, results, state }.
   */
  batch(ops) {
    if (isObj(ops) && Array.isArray(ops.ops)) ops = ops.ops;
    if (!Array.isArray(ops)) throw httpError(400, 'Send an array of operations, or { "ops": [...] }');
    const work = new SceneStore(null);
    work.state = clone(this.state);
    const results = [];
    ops.forEach((o, i) => {
      try {
        if (!isObj(o)) throw httpError(400, 'operation must be an object');
        const { op, id, ...rest } = o;
        switch (op) {
          case 'add':
            results.push(work.addShape(id ? { id, ...rest } : rest).id);
            break;
          case 'patch':
          case 'set':
            if (id === 'projector') work.patchProjector(rest.values || rest);
            else if (id === 'settings') work.patchSettings(rest.values || rest);
            else work.patchShape(id, rest.values || rest);
            results.push(id);
            break;
          case 'remove':
          case 'rm':
            work.removeShape(id);
            results.push(id);
            break;
          case 'faces':
            work.setFaces(id, rest.faces || 'all', rest.content || {});
            results.push(id);
            break;
          case 'nudge': {
            const cur = id === 'projector' ? work.state.projector : work.getShape(id);
            const patch = {};
            for (const [k, d] of Object.entries(rest.values || {})) {
              const keys = k.split('.');
              const base = keys.reduce((v, key) => (v == null ? undefined : v[key]), cur);
              if (typeof base !== 'number') throw httpError(400, `"${k}" is not a number on ${id}`);
              let t = patch;
              keys.slice(0, -1).forEach((key) => (t = t[key] = t[key] || {}));
              t[keys[keys.length - 1]] = Math.round((base + Number(d)) * 1e6) / 1e6;
            }
            if (id === 'projector') work.patchProjector(patch);
            else work.patchShape(id, patch);
            results.push(id);
            break;
          }
          case 'projector':
            work.patchProjector(rest);
            results.push('projector');
            break;
          case 'settings':
            work.patchSettings(rest);
            results.push('settings');
            break;
          case 'calibration':
            work.patchCalibration(rest);
            results.push('calibration');
            break;
          default:
            throw httpError(400, `unknown op "${op}" (add, patch, remove, faces, nudge, projector, settings, calibration)`);
        }
      } catch (err) {
        throw httpError(err.status || 400, `Operation ${i + 1} (${JSON.stringify(o).slice(0, 120)}): ${err.message}`);
      }
    });
    const state = this._commit(work.state);
    return { applied: ops.length, results, state };
  }

  undo() {
    if (!this.history.length) return { ok: false, state: this.get() };
    this.future.push(this.state);
    this.state = this.history.pop();
    this._scheduleSave();
    this.emit('change', this.get());
    return { ok: true, state: this.get() };
  }

  redo() {
    if (!this.future.length) return { ok: false, state: this.get() };
    this.history.push(this.state);
    this.state = this.future.pop();
    this._scheduleSave();
    this.emit('change', this.get());
    return { ok: true, state: this.get() };
  }
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

module.exports = {
  SceneStore,
  normalizeState,
  normalizeCalibration,
  normalizeShape,
  defaultState,
  deepMerge,
  facesFor,
  httpError,
  CUBOID_FACES,
  CYLINDER_FACES,
};
