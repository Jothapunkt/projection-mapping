'use strict';
// Scene state: the single source of truth for shapes, projector pose and output settings.
// Both windows, the HTTP API and the CLI all read and change the scene through this module.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const GEOMETRY = require('../shared/geometry');
const WIDGETS = require('../widgets/catalog');
const MODES = require('../shared/modes');
const WARP = require('../shared/warp');
const DIFF = require('./collab/diff');

const CUBOID_FACES = GEOMETRY.FACES.cuboid;
const CYLINDER_FACES = GEOMETRY.FACES.cylinder;
const PANEL_FACES = GEOMETRY.FACES.panel;
const SHAPE_TYPES = GEOMETRY.SHAPE_TYPES;
const ID_PREFIX = { cuboid: 'box', cylinder: 'cyl', panel: 'panel', sphere: 'sphere', wedge: 'wedge', lathe: 'lathe', extrusion: 'extr', mesh: 'mesh', polygon: 'poly', curved: 'curve' };
const ANCHORS = ['origin', 'center', 'bottom'];
const FACE_KINDS = ['color', 'media', 'html', 'off'];
const FITS = ['stretch', 'cover', 'contain'];
const PALETTE = ['#ff3b30', '#34c759', '#007aff', '#ffcc00', '#af52de', '#ff9500', '#5ac8fa', '#ff2d55'];

function facesFor(type) {
  return GEOMETRY.FACES[type] || CUBOID_FACES;
}

// A list of 2D points: [[a, b], ...] or [{ <ka>, <kb> }, ...]. Returns null if fewer than `min`.
function pointList(v, ka, kb, min) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const p of v) {
    const a = num(Array.isArray(p) ? p[0] : isObj(p) ? p[ka] : NaN, NaN);
    const b = num(Array.isArray(p) ? p[1] : isObj(p) ? p[kb] : NaN, NaN);
    if (Number.isFinite(a) && Number.isFinite(b)) out.push([Math.round(a * 1e6) / 1e6, Math.round(b * 1e6) / 1e6]);
  }
  return out.length >= min ? out.slice(0, 4096) : null;
}

// Named points on a shape in its own coordinates, used as extra calibration landmarks.
function namedPoints(v) {
  if (!isObj(v)) return null;
  const out = {};
  for (const [k, p] of Object.entries(v)) {
    if (!/^[\w.-]+$/.test(k) || !(isObj(p) || Array.isArray(p))) continue;
    out[k] = vec3(p, { x: 0, y: 0, z: 0 });
  }
  return Object.keys(out).length ? out : null;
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
  if (typeof face.html === 'string' && face.html) out.html = face.html; // id of an HTML source (state.html)
  out.fit = FITS.includes(face.fit) ? face.fit : 'stretch';
  out.rotation = num(face.rotation, 0); // degrees, rotates the image on the face
  out.brightness = Math.max(0, Math.min(1, num(face.brightness, 1)));
  // Part of the image or page shown on this face: { x, y, width, height } as fractions of the
  // image (0..1, from its top left). Lets one page or picture span several faces.
  const rg = normalizeRegion(face.region);
  if (rg) out.region = rg;
  return out;
}

function normalizeRegion(r) {
  if (Array.isArray(r)) r = { x: r[0], y: r[1], width: r[2], height: r[3] };
  if (!isObj(r)) return null;
  const c = (v, d) => Math.max(0, Math.min(1, num(v, d)));
  const out = { x: c(r.x, 0), y: c(r.y, 0), width: c(r.width, 1), height: c(r.height, 1) };
  out.width = Math.max(0.001, Math.min(out.width, 1 - out.x));
  out.height = Math.max(0.001, Math.min(out.height, 1 - out.y));
  if (out.x === 0 && out.y === 0 && out.width === 1 && out.height === 1) return null;
  return out;
}

// ---------- HTML sources: live web pages rendered offscreen and used as face textures ----------
// widget: a prebuilt widget from src/widgets (catalog.js) with its options.
const HTML_KINDS = ['url', 'file', 'markup', 'widget'];
const HTML_ID = /^[\w.-]{1,64}$/;

/** One HTML source. Exactly one of url / file / markup says what is shown. */
function normalizeHtmlSource(src) {
  src = isObj(src) ? src : {};
  const clamp = (v, lo, hi, d) => Math.max(lo, Math.min(hi, num(v, d)));
  let kind = HTML_KINDS.includes(src.kind) ? src.kind : null;
  if (!kind || typeof src[kind] !== 'string') kind = HTML_KINDS.find((k) => typeof src[k] === 'string' && src[k]) || 'markup';
  const out = {
    id: String(src.id || ''),
    name: typeof src.name === 'string' ? src.name : '',
    kind,
    [kind]: typeof src[kind] === 'string' ? src[kind] : '',
    // Page size in CSS pixels (= texture pixels at zoom 1) and how often it is redrawn.
    width: Math.round(clamp(src.width, 16, 4096, 1280)),
    height: Math.round(clamp(src.height, 16, 4096, 720)),
    fps: Math.round(clamp(src.fps, 1, 60, 30)),
    // Page zoom (2 = everything twice as big on the same texture).
    zoom: clamp(src.zoom, 0.25, 5, 1),
    // Transparent page background: the face color shows through where the page is transparent.
    transparent: !!src.transparent,
    // Play the page's sound (muted by default).
    audio: !!src.audio,
  };
  if (kind === 'widget') {
    out.options = WIDGETS.options(out.widget, src.options);
    // Size the page to the face it is shown on: its aspect, `resolution` pixels on the long side.
    out.autosize = src.autosize !== false;
    out.resolution = Math.round(clamp(src.resolution, 64, 4096, 1024));
  }
  return out;
}

/**
 * Page size for a source that sizes itself to its face (widgets): the aspect of the first face it is
 * shown on (taking region and rotation into account), `resolution` pixels on the long side.
 * usage: entries of htmlUsage(state)[id]. outputAspect: projector width / height (for surfaces).
 * Returns null when the source keeps its own width and height.
 */
function htmlPageSize(state, src, usage, outputAspect = 16 / 9) {
  if (!src || !src.autosize || !usage || !usage.length) return null;
  const u = usage[0];
  let aspect = 1;
  let face = null;
  if (u.surface) {
    const su = (state.surfaces || []).find((x) => x.id === u.surface);
    if (!su) return null;
    face = su.face;
    let c = su.corners;
    if (!c) {
      const xs = su.outline.map((p) => p[0]);
      const ys = su.outline.map((p) => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    }
    const len = (a, b) => Math.hypot((b[0] - a[0]) * outputAspect, b[1] - a[1]);
    const w = (len(c[0], c[1]) + len(c[3], c[2])) / 2;
    const h = (len(c[0], c[3]) + len(c[1], c[2])) / 2;
    if (w > 0 && h > 0) aspect = w / h;
  } else {
    const sh = state.shapes.find((x) => x.id === u.shape);
    if (!sh) return null;
    face = sh.faces[u.face];
    let mesh = null;
    if (!['cuboid', 'cylinder', 'panel', 'mesh'].includes(sh.type) || (sh.type === 'cuboid' && sh.bevel)) {
      try {
        mesh = GEOMETRY.buildMesh(sh);
      } catch {}
    }
    aspect = GEOMETRY.shapeFaceAspect(sh, u.face, mesh);
  }
  if (face) {
    if (Math.abs(((face.rotation || 0) % 180 + 180) % 180 - 90) < 1) aspect = 1 / aspect;
    // The face shows only a region of the page: the whole page is wider / taller by its inverse.
    if (face.region) aspect *= face.region.height / face.region.width;
  }
  if (!(aspect > 0) || !Number.isFinite(aspect)) aspect = 1;
  aspect = Math.max(1 / 16, Math.min(16, aspect));
  const long = src.resolution;
  return aspect >= 1 ? { width: long, height: Math.max(16, Math.round(long / aspect)) } : { width: Math.max(16, Math.round(long * aspect)), height: long };
}

function htmlSourceList(list) {
  const out = [];
  for (const src of Array.isArray(list) ? list : []) {
    const n = normalizeHtmlSource(src);
    if (HTML_ID.test(n.id) && !out.some((x) => x.id === n.id)) out.push(n);
  }
  return out;
}

/**
 * Which HTML sources are on screen right now: source id -> [{ shape, face }]. Hidden shapes, masks
 * and the output modes that replace face content (test pattern, solo, blackout) don't count.
 */
function htmlUsage(state) {
  const used = {};
  const s = state.settings || {};
  if (s.testPattern || s.solo || s.blackout) return used;
  for (const sh of state.shapes) {
    if (!sh.visible || sh.mask) continue;
    for (const [face, f] of Object.entries(sh.faces)) {
      if (f.kind === 'html' && f.html) (used[f.html] = used[f.html] || []).push({ shape: sh.id, face });
    }
  }
  for (const su of state.surfaces || []) {
    if (su.visible && !su.mask && su.face.kind === 'html' && su.face.html) (used[su.face.html] = used[su.face.html] || []).push({ surface: su.id });
  }
  return used;
}

// ---------- reference photos (src/main/photos.js): pictures for the agent, linked to a shape/face ----------
const PHOTO_ID = /^[\w.-]{1,64}$/;
const PHOTO_FILE = /^[\w.-]{1,96}$/;
const shortText = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * One reference photo: file (in the photo library), what it shows (shape + face and/or surface, all
 * optional), the user's note, what an agent read from it (reading), and where it came from.
 */
function normalizePhoto(p) {
  p = isObj(p) ? p : {};
  const out = { id: String(p.id || ''), file: String(p.file || '') };
  for (const k of ['shape', 'face', 'surface']) if (typeof p[k] === 'string' && p[k]) out[k] = p[k].slice(0, 64);
  out.note = shortText(p.note, 2000);
  out.reading = shortText(p.reading, 2000);
  out.camera = shortText(p.camera, 64);
  out.takenAt = typeof p.takenAt === 'string' && !Number.isNaN(Date.parse(p.takenAt)) ? p.takenAt : new Date(0).toISOString();
  for (const k of ['width', 'height']) if (Number.isFinite(p[k]) && p[k] > 0) out[k] = Math.round(p[k]);
  return out;
}

function photoList(list) {
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    const n = normalizePhoto(p);
    if (PHOTO_ID.test(n.id) && PHOTO_FILE.test(n.file) && !out.some((x) => x.id === n.id)) out.push(n);
  }
  return out;
}

// ---------- projector-space surfaces: 2D regions of the projector image (projector-space mode) ----------
const SURFACE_ID = /^[\w.-]{1,64}$/;

/** Points in output coordinates (0..1 from the top left), as [[x, y], ...]. */
function uvList(v, min) {
  const pts = pointList(v, 'x', 'y', min);
  return pts ? pts.map(([x, y]) => [Math.max(-0.5, Math.min(1.5, x)), Math.max(-0.5, Math.min(1.5, y))]) : null;
}

/**
 * One surface: an outline in the projector image and the content shown in it. corners (top-left,
 * top-right, bottom-right, bottom-left) say where the content's corners go; without them the content
 * fills the outline's bounding box. source: where it came from (camera centroid, bbox, area, how
 * planar), for agents.
 */
function normalizeSurface(su, index = 0) {
  su = isObj(su) ? su : {};
  const outline = uvList(su.outline, 3) || [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]];
  const out = {
    id: String(su.id || `s${index + 1}`),
    name: typeof su.name === 'string' ? su.name : '',
    visible: su.visible !== false,
    outline,
  };
  const corners = uvList(su.corners, 4);
  if (corners && corners.length === 4) out.corners = corners;
  // Curved quad: bend = where the middle of the content goes (output coordinates). The outline then
  // follows the bent edges (shared/geometry.js, curvedQuad).
  const bend = out.corners && uvList(Array.isArray(su.bend) ? [su.bend] : isObj(su.bend) ? [su.bend] : null, 1);
  if (bend) {
    out.bend = bend[0];
    out.outline = GEOMETRY.curvedQuadOutline(out.corners, out.bend).map(([x, y]) => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6]);
  }
  if (su.mask) out.mask = true;
  out.face = normalizeFace(su.face, PALETTE[index % PALETTE.length]);
  if (isObj(su.source)) out.source = clone(su.source);
  return out;
}

function surfaceList(list) {
  const out = [];
  (Array.isArray(list) ? list : []).forEach((su, i) => {
    const n = normalizeSurface(su, i);
    if (SURFACE_ID.test(n.id) && !out.some((x) => x.id === n.id)) out.push(n);
  });
  return out;
}

// Reshape: how far each of the 8 bounding box corners moved (shared/geometry.js, "Reshape").
// Accepts { corners: [[dx, dy, dz] x 8] } (or {x, y, z} objects); null when nothing moved.
function normalizeDeform(d) {
  if (!isObj(d) || !Array.isArray(d.corners) || d.corners.length !== 8) return null;
  const r = (v) => Math.round(Math.max(-10, Math.min(10, num(v, 0))) * 1e6) / 1e6;
  const corners = d.corners.map((p) => (Array.isArray(p) ? [r(p[0]), r(p[1]), r(p[2])] : isObj(p) ? [r(p.x), r(p.y), r(p.z)] : [0, 0, 0]));
  return corners.some((p) => p[0] || p[1] || p[2]) ? { corners } : null;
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
  // Optional group: the shape's position/rotation are then relative to the group's transform.
  if (typeof shape.group === 'string' && shape.group) out.group = shape.group;
  // Mask / occluder: always black, but still hides what is behind it (and counts as a surface).
  if (shape.mask) out.mask = true;
  const pos = (v) => Math.max(0.001, v);
  const size3 = (d) => {
    const sz = vec3(shape.size, d);
    return { x: pos(sz.x), y: pos(sz.y), z: pos(sz.z) };
  };
  const segments = (d, lo = 8) => Math.round(Math.max(lo, Math.min(256, num(shape.segments, d))));
  if (type === 'cuboid') {
    out.size = vec3(shape.size, { x: 0.3, y: 0.3, z: 0.3 });
    // Rounded edges and corners: bevel radius in meters (0 = sharp box).
    const bevel = Math.max(0, num(shape.bevel, 0));
    if (bevel > 0) out.bevel = Math.min(bevel, Math.min(Math.abs(out.size.x), Math.abs(out.size.y), Math.abs(out.size.z)) / 2);
  } else if (type === 'panel') {
    // Flat rectangle in the shape's XY plane, facing +Z (front). size.z is ignored.
    const sz = vec3(shape.size, { x: 0.3, y: 0.3, z: 0 });
    out.size = { x: Math.max(0.001, sz.x), y: Math.max(0.001, sz.y), z: 0 };
  } else if (type === 'cylinder') {
    out.radius = pos(num(shape.radius, 0.15));
    // Cone / frustum: a different radius at the top (0 = pointed cone).
    if (shape.radiusTop !== undefined && shape.radiusTop !== null && Number.isFinite(num(shape.radiusTop, NaN))) out.radiusTop = Math.max(0, num(shape.radiusTop, out.radius));
    out.height = pos(num(shape.height, 0.4));
    out.segments = segments(64);
  } else if (type === 'sphere') {
    out.radius = pos(num(shape.radius, 0.15));
    out.segments = segments(48);
  } else if (type === 'wedge') {
    // Ramp: full height at the back (-Z), sloping down to the bottom front edge.
    out.size = size3({ x: 0.3, y: 0.2, z: 0.3 });
  } else if (type === 'lathe') {
    // Surface of revolution around the shape's Y axis: [[radius, y], ...] from bottom to top, meters.
    // The shape's position is the profile's origin (y = 0 of the profile), not its center.
    const prof = pointList(shape.profile, 'r', 'y', 2);
    out.profile = (prof || [[0, 0], [0.1, 0], [0.1, 0.2], [0, 0.2]]).map(([r, y]) => [Math.max(0, r), y]);
    out.segments = segments(64);
  } else if (type === 'extrusion') {
    // 2D outline in the shape's XY plane ([[x, y], ...], meters, around the shape's origin), extruded
    // along Z by `depth` (centered on z = 0). Front = +Z.
    out.outline = pointList(shape.outline, 'x', 'y', 3) || [[-0.15, -0.1], [0.15, -0.1], [0.15, 0.1], [-0.15, 0.1]];
    out.depth = pos(num(shape.depth, 0.02));
  } else if (type === 'polygon') {
    // Flat polygon in the shape's XY plane ([[x, y], ...], meters, any number of points >= 3),
    // facing +Z (front), like a panel with an arbitrary outline.
    out.outline = pointList(shape.outline, 'x', 'y', 3) || [[-0.15, -0.1], [0.15, -0.1], [0.15, 0.1], [0, 0.18], [-0.15, 0.1]];
  } else if (type === 'curved') {
    // Curved plane: a panel bent by one control point. bend = how far the middle moved (meters in
    // the shape's axes); bendAxis: the axis the depth bend curves around ('y' = like the front of a
    // standing column, 'x' = like a lying pipe). See shared/geometry.js, "Curved plane".
    const sz = vec3(shape.size, { x: 0.3, y: 0.3, z: 0 });
    out.size = { x: Math.max(0.001, sz.x), y: Math.max(0.001, sz.y), z: 0 };
    const b = vec3(shape.bend, { x: 0, y: 0, z: 0.03 });
    const lim = (v, m) => Math.max(-m, Math.min(m, v));
    out.bend = { x: lim(b.x, out.size.x), y: lim(b.y, out.size.y), z: lim(b.z, Math.max(out.size.x, out.size.y)) };
    out.bendAxis = shape.bendAxis === 'x' ? 'x' : 'y';
    out.segments = segments(24, 2);
  } else if (type === 'mesh') {
    // Imported model (OBJ, STL, PLY or GLB in the media folder), in meters after `scale`.
    // anchor: where the shape's position sits: the model's own origin, its bounding box center, or
    // the middle of its bounding box bottom.
    out.model = typeof shape.model === 'string' ? shape.model : '';
    out.scale = typeof shape.scale === 'number' || typeof shape.scale === 'string' ? (() => {
      const k = num(shape.scale, 1);
      return { x: k, y: k, z: k };
    })() : vec3(shape.scale, { x: 1, y: 1, z: 1 });
    out.anchor = ANCHORS.includes(shape.anchor) ? shape.anchor : 'origin';
  }
  const pts = namedPoints(shape.points);
  if (pts) out.points = pts;
  const deform = normalizeDeform(shape.deform);
  if (deform) out.deform = deform;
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
    // Show the warp's control points on the projector and let the mouse / arrow keys move them.
    warpEdit: !!s.warpEdit,
    // The same for one projector-space surface's outline and content corners (its id; null = off).
    surfaceEdit: typeof s.surfaceEdit === 'string' && s.surfaceEdit ? s.surfaceEdit : null,
    // Reshape dots: the corners of this shape's bounding box, draggable in the 3D view, the "Through
    // projector" view and on the projector (its id; null = off).
    shapeEdit: typeof s.shapeEdit === 'string' && s.shapeEdit ? s.shapeEdit : null,
    // Light only this shape or group (white), everything else black. null = off.
    solo: typeof s.solo === 'string' && s.solo ? s.solo : null,
    background: color(s.background, '#000000'),
  };
}

const DOT_DEFAULTS = { cols: 24, rows: 14, size: 0.25, margin: 0.03, color: '#ffffff', background: '#000000' };

function normalizeLandmarks(list) {
  return (Array.isArray(list) ? list : [])
    .filter((l) => isObj(l) && typeof l.point === 'string' && Number.isFinite(+l.u) && Number.isFinite(+l.v))
    .map((l) => ({ point: l.point, u: +l.u, v: +l.v }));
}

function normalizePose(c) {
  if (!isObj(c) || !isObj(c.position)) return null;
  return {
    position: vec3(c.position, { x: 0, y: 0, z: 0 }),
    rotation: vec3(c.rotation, { x: 0, y: 0, z: 0 }),
    fov: Math.max(1, Math.min(170, num(c.fov, 60))),
    lensShift: { x: num(c.lensShift?.x, 0), y: num(c.lensShift?.y, 0) },
  };
}

/** Webcam lens from a checkerboard calibration (src/main/calib/lens.js), or null. */
function normalizeLens(l) {
  if (!isObj(l)) return null;
  const n = (k, d) => num(l[k], d);
  const out = { width: Math.round(n('width', 0)), height: Math.round(n('height', 0)), fx: n('fx', 0), fy: n('fy', 0), cx: n('cx', 0), cy: n('cy', 0) };
  if (!(out.width > 0 && out.height > 0 && out.fx > 0 && out.fy > 0)) return null;
  for (const k of ['k1', 'k2', 'p1', 'p2', 'k3']) out[k] = n(k, 0);
  if (Number.isFinite(num(l.rms, NaN))) out.rms = num(l.rms, 0);
  if (Number.isFinite(num(l.coverage, NaN))) out.coverage = num(l.coverage, 0);
  if (Number.isFinite(num(l.views, NaN))) out.views = Math.round(num(l.views, 0));
  if (typeof l.date === 'string') out.date = l.date;
  return out;
}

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
    landmarks: normalizeLandmarks(c.landmarks),
    camera: null,
  };
  // Webcam pose and lens from the last calibration (start point for the next one).
  out.camera = normalizePose(c.camera);
  // Lens intrinsics and distortion of the main webcam (pm lens). Frames are undistorted with it.
  out.lens = normalizeLens(c.lens);
  // Extra cameras besides the config window's webcam ("main"), e.g. a second webcam or a phone.
  // source: { kind: 'device', deviceId } (a webcam / virtual webcam such as DroidCam or Iris)
  //      or { kind: 'url', url } (MJPEG stream or JPEG snapshot URL, e.g. http://phone:8080/video).
  out.cameras = [];
  for (const cam of Array.isArray(c.cameras) ? c.cameras : []) {
    if (!isObj(cam) || !cam.id || cam.id === 'main' || out.cameras.some((x) => x.id === cam.id)) continue;
    const src = isObj(cam.source) ? cam.source : {};
    const source = src.kind === 'url' && typeof src.url === 'string' ? { kind: 'url', url: src.url } : { kind: 'device', deviceId: typeof src.deviceId === 'string' ? src.deviceId : '', label: typeof src.label === 'string' ? src.label : '' };
    out.cameras.push({
      id: String(cam.id),
      name: typeof cam.name === 'string' ? cam.name : '',
      source,
      landmarks: normalizeLandmarks(cam.landmarks),
      camera: normalizePose(cam.camera),
      lens: normalizeLens(cam.lens),
    });
  }
  return out;
}

/** How the scene is mapped (see src/shared/modes.js): the mode and the fast agent's budget. */
function normalizeMapping(m) {
  m = isObj(m) ? m : {};
  const b = isObj(m.budget) ? m.budget : {};
  const clamp = (v, lo, hi, d) => Math.max(lo, Math.min(hi, num(v, d)));
  return {
    mode: MODES.byId(m.mode) ? m.mode : MODES.DEFAULT_MODE,
    // Fast agent mode: wall-clock minutes and measure/fit rounds before the agent must stop and report.
    budget: {
      minutes: Math.round(clamp(b.minutes, 1, 240, MODES.DEFAULT_BUDGET.minutes)),
      rounds: Math.round(clamp(b.rounds, 1, 20, MODES.DEFAULT_BUDGET.rounds)),
    },
  };
}

function normalizeGroup(g, i) {
  g = isObj(g) ? g : {};
  return {
    id: String(g.id || `group${i + 1}`),
    name: typeof g.name === 'string' ? g.name : '',
    position: vec3(g.position, { x: 0, y: 0, z: 0 }),
    rotation: vec3(g.rotation, { x: 0, y: 0, z: 0 }),
  };
}

function normalizeState(s) {
  s = isObj(s) ? s : {};
  const shapes = Array.isArray(s.shapes) ? s.shapes.map(normalizeShape) : [];
  const groups = [];
  for (const g of Array.isArray(s.groups) ? s.groups.map(normalizeGroup) : []) if (!groups.some((x) => x.id === g.id)) groups.push(g);
  for (const sh of shapes) if (sh.group && !groups.some((g) => g.id === sh.group)) delete sh.group;
  // Ensure unique ids.
  const seen = new Set();
  for (const sh of shapes) {
    let id = sh.id;
    let n = 2;
    while (seen.has(id)) id = `${sh.id}-${n++}`;
    sh.id = id;
    seen.add(id);
  }
  const settings = normalizeSettings(s.settings);
  if (settings.shapeEdit && !seen.has(settings.shapeEdit)) settings.shapeEdit = null;
  return {
    version: 1,
    projector: normalizeProjector(s.projector),
    settings,
    calibration: normalizeCalibration(s.calibration),
    mapping: normalizeMapping(s.mapping),
    // Projector-space surfaces (2D regions of the projector image), drawn over the 3D shapes.
    surfaces: surfaceList(s.surfaces),
    // Output warp (touch-up): moves parts of the rendered image, see src/shared/warp.js. null = none.
    warp: WARP.normalize(s.warp),
    groups,
    shapes,
    html: htmlSourceList(s.html),
    // Reference photos for the agent (measuring tape on a face, ...), see src/main/photos.js.
    photos: photoList(s.photos),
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

// ---------- group transforms (rotation order YXZ, like everything else) ----------
const D2R = Math.PI / 180;
function rotM(r) {
  const [a, b, g] = [r.x * D2R, r.y * D2R, r.z * D2R];
  const [ca, sa, cb, sb, cg, sg] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(g), Math.sin(g)];
  const mul = (A, B) => A.map((row, i) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  return mul(mul([[cb, 0, sb], [0, 1, 0], [-sb, 0, cb]], [[1, 0, 0], [0, ca, -sa], [0, sa, ca]]), [[cg, -sg, 0], [sg, cg, 0], [0, 0, 1]]);
}
const mulM = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
const tM = (A) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => A[j][i]));
const mulV = (A, v) => ({ x: A[0][0] * v.x + A[0][1] * v.y + A[0][2] * v.z, y: A[1][0] * v.x + A[1][1] * v.y + A[1][2] * v.z, z: A[2][0] * v.x + A[2][1] * v.y + A[2][2] * v.z });
function eulerYXZ(m) {
  const x = Math.asin(-Math.max(-1, Math.min(1, m[1][2])));
  const y = Math.abs(m[1][2]) < 0.9999999 ? Math.atan2(m[0][2], m[2][2]) : Math.atan2(-m[2][0], m[0][0]);
  const z = Math.abs(m[1][2]) < 0.9999999 ? Math.atan2(m[1][0], m[1][1]) : 0;
  const r = (v) => Math.round((v / D2R) * 1e6) / 1e6;
  return { x: r(x), y: r(y), z: r(z) };
}
const r6 = (v) => Math.round(v * 1e6) / 1e6;
const avg = (arr, k) => arr.reduce((s, p) => s + p[k], 0) / arr.length;

/** A shape's position and rotation in the world (its group's transform applied). */
function worldTransform(state, shape) {
  const g = shape.group && state.groups && state.groups.find((x) => x.id === shape.group);
  if (!g) return { position: { ...shape.position }, rotation: { ...shape.rotation } };
  const R = rotM(g.rotation);
  const p = mulV(R, shape.position);
  return {
    position: { x: r6(p.x + g.position.x), y: r6(p.y + g.position.y), z: r6(p.z + g.position.z) },
    rotation: eulerYXZ(mulM(R, rotM(shape.rotation))),
  };
}

/** The shape's transform relative to a group, so it stays where it is in the world. */
function toGroupLocal(state, shape, group) {
  const w = worldTransform(state, shape);
  const Rt = tM(rotM(group.rotation));
  const p = mulV(Rt, { x: w.position.x - group.position.x, y: w.position.y - group.position.y, z: w.position.z - group.position.z });
  return { position: { x: r6(p.x), y: r6(p.y), z: r6(p.z) }, rotation: eulerYXZ(mulM(Rt, rotM(w.rotation))) };
}

/** Shapes with group transforms applied (world positions/rotations), for geometry code. */
function worldShapes(state) {
  return state.shapes.map((s) => (s.group ? { ...s, ...worldTransform(state, s) } : s));
}

/**
 * Batch operations that build a shelf as a group of cuboid boards.
 * p: { id, position, rotation, width, height, depth, cols, rows, thickness, back }
 */
function shelfOps(p = {}) {
  const id = String(p.id || 'shelf');
  const W = num(p.width, 0.8);
  const H = num(p.height, 0.8);
  const Dp = num(p.depth, 0.3);
  const t = num(p.thickness, 0.018);
  const cols = Math.max(1, Math.round(num(p.cols, 1)));
  const rows = Math.max(1, Math.round(num(p.rows, 1)));
  const ops = [{ op: 'group', id, name: p.name || 'Shelf', position: vec3(p.position, { x: 0, y: 0, z: 0 }), rotation: vec3(p.rotation, { x: 0, y: 0, z: 0 }) }];
  // Group origin: bottom center of the front edge plane's middle (x centered, y = 0 at the bottom, z centered).
  const board = (bid, x, y, z, sx, sy, sz) => ops.push({ op: 'add', type: 'cuboid', id: `${id}-${bid}`, name: bid, group: id, position: { x, y, z }, size: { x: sx, y: sy, z: sz } });
  board('left', -W / 2 + t / 2, H / 2, 0, t, H, Dp);
  board('right', W / 2 - t / 2, H / 2, 0, t, H, Dp);
  board('bottom', 0, t / 2, 0, W - 2 * t, t, Dp);
  board('top', 0, H - t / 2, 0, W - 2 * t, t, Dp);
  const innerW = W - 2 * t;
  const innerH = H - 2 * t;
  for (let i = 1; i < cols; i++) board(`divider${i}`, -innerW / 2 + (innerW * i) / cols, H / 2, 0, t, innerH, Dp);
  for (let j = 1; j < rows; j++) board(`board${j}`, 0, t + (innerH * j) / rows, 0, innerW, t, Dp);
  if (p.back !== false) board('back', 0, H / 2, -Dp / 2 - t / 2, W, H, t);
  return ops;
}

const HISTORY_MAX = 200;

class SceneStore extends EventEmitter {
  constructor(file) {
    super();
    this.file = file;
    // Change history: entries { seq, author, changes } (changes from collab/diff.js), oldest first.
    // Global undo / redo step through it; undoMine / redoMine only through one author's entries.
    this.history = [];
    this.future = [];
    this._redoMine = new Map(); // author -> entries undone with undoMine (newest last)
    this._live = new Map(); // author -> { base, paths }: a drag in progress (see _commitLive)
    this._seq = 0;
    this.rev = 0; // counts every change of the state (collaboration guests follow it)
    this._author = 'local';
    // Name of an author for messages ("Anna changed box1.position after you").
    this.authorName = (id) => id;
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

  /** Run fn with changes attributed to author (collaboration: per-user undo). */
  as(author, fn) {
    const prev = this._author;
    this._author = author || 'local';
    try {
      return fn();
    } finally {
      this._author = prev;
    }
  }

  /** Make next the state and tell everyone: change(state, { rev, changes, author }). */
  _set(next, changes) {
    this.state = next;
    this.rev++;
    this._scheduleSave();
    this.emit('change', this.get(), { rev: this.rev, changes, author: this._author });
  }

  _record(author, changes) {
    if (!changes.length) return;
    this.history.push({ seq: ++this._seq, author, changes });
    if (this.history.length > HISTORY_MAX) this.history.shift();
    this.future = [];
    this._redoMine.delete(author);
  }

  _commit(next, { record = true } = {}) {
    next = normalizeState(next);
    const author = this._author;
    const live = this._live.get(author);
    const changes = DIFF.diff(this.state, next);
    if (!record) {
      // A live drag step: shown everywhere, remembered for the drag's one undo step.
      if (!changes.length) return this.get();
      if (!live) this._live.set(author, { base: this.state, paths: changes.map((c) => c.path) });
      else for (const c of changes) if (!live.paths.some((p) => samePath(p, c.path))) live.paths.push(c.path);
      this._set(next, changes);
      return this.get();
    }
    if (live) {
      // The end of a drag: one undo step from where the drag began, for the paths it touched.
      this._live.delete(author);
      for (const c of changes) if (!live.paths.some((p) => samePath(p, c.path))) live.paths.push(c.path);
      const entry = [];
      for (const p of live.paths) {
        const before = DIFF.get(live.base, p);
        const after = DIFF.get(next, p);
        if (!DIFF.equal(before, after)) entry.push({ path: p, before: DIFF.clone(before), after: DIFF.clone(after) });
      }
      this._record(author, entry);
      if (changes.length) this._set(next, changes);
      return this.get();
    }
    if (!changes.length) return this.get();
    this._record(author, changes);
    this._set(next, changes);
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

  patchProjector(patch, { live = false } = {}) {
    return this._commitLive({ ...this.state, projector: deepMerge(this.state.projector, patch) }, live).projector;
  }

  patchMapping(patch) {
    if (!isObj(patch)) throw httpError(400, 'Body must be a JSON object');
    if (patch.mode !== undefined && !MODES.byId(patch.mode)) throw httpError(400, `Unknown mapping mode "${patch.mode}". Modes: ${MODES.MODES.map((m) => m.id).join(', ')}`);
    return this._commit({ ...this.state, mapping: deepMerge(this.state.mapping, patch) }).mapping;
  }

  // ---------- projector-space surfaces ----------
  getSurface(id) {
    const su = (this.state.surfaces || []).find((x) => x.id === id);
    if (!su) throw httpError(404, `No surface "${id}"`);
    return clone(su);
  }

  /** Add surfaces (list), or replace all of them with { replace: true }. Returns the surfaces. */
  addSurfaces(list, { replace = false } = {}) {
    const cur = replace ? [] : this.state.surfaces;
    const taken = new Set(cur.map((x) => x.id));
    const added = [].concat(list).map((su, i) => {
      let id = String((su && su.id) || '');
      if (!id || taken.has(id)) {
        let n = cur.length + i + 1;
        while (taken.has(`s${n}`)) n++;
        id = `s${n}`;
      }
      taken.add(id);
      return { ...su, id };
    });
    return this._commit({ ...this.state, surfaces: [...cur, ...added] }).surfaces;
  }

  patchSurface(id, patch) {
    this.getSurface(id);
    if (!isObj(patch)) throw httpError(400, 'Body must be a JSON object');
    if (patch.id !== undefined && patch.id !== id) {
      if (!SURFACE_ID.test(String(patch.id))) throw httpError(400, 'Surface ids use letters, digits, ".", "_" and "-"');
      if (this.state.surfaces.some((x) => x.id === patch.id)) throw httpError(409, `Surface "${patch.id}" already exists`);
    }
    const surfaces = this.state.surfaces.map((x) => {
      if (x.id !== id) return x;
      const { outline, corners, bend, ...rest } = patch;
      const next = deepMerge(x, rest);
      if (outline) next.outline = outline;
      if (bend === null) delete next.bend;
      else if (bend !== undefined) next.bend = bend;
      if (corners === null) delete next.corners;
      else if (corners !== undefined) next.corners = corners;
      // An anchor face is lit exactly inside its corners.
      if (corners && !outline && next.source && next.source.anchor) next.outline = corners;
      return next;
    });
    const settings = this.state.settings.surfaceEdit === id && patch.id ? { ...this.state.settings, surfaceEdit: patch.id } : this.state.settings;
    const st = this._commit({ ...this.state, surfaces, settings });
    return st.surfaces.find((x) => x.id === (patch.id || id));
  }

  removeSurfaces(ids) {
    ids = ids && [].concat(ids).length ? [].concat(ids) : this.state.surfaces.map((x) => x.id);
    ids.forEach((x) => this.getSurface(x));
    this._commit({ ...this.state, surfaces: this.state.surfaces.filter((x) => !ids.includes(x.id)) });
    return { removed: ids };
  }

  // ---------- reference photos ----------
  getPhoto(id) {
    const p = this.state.photos.find((x) => x.id === id);
    if (!p) throw httpError(404, `No photo "${id}" (photos: ${this.state.photos.map((x) => x.id).join(', ') || 'none'})`);
    return clone(p);
  }

  checkPhotoLink(fields) {
    // An anchor surface alone: link its shape and face too.
    const su = fields.surface && !fields.shape && this.state.surfaces.find((x) => x.id === fields.surface);
    if (su && su.source && su.source.anchor) Object.assign(fields, { shape: su.source.anchor.shape, face: su.source.anchor.face });
    if (fields.shape) {
      const sh = this.state.shapes.find((x) => x.id === fields.shape);
      if (!sh) throw httpError(404, `No shape "${fields.shape}"`);
      if (fields.face && !sh.faces[fields.face]) throw httpError(400, `Shape "${sh.id}" has no face "${fields.face}" (${Object.keys(sh.faces).join(', ')})`);
    } else if (fields.face) throw httpError(400, 'A face needs its shape');
    if (fields.surface && !this.state.surfaces.some((x) => x.id === fields.surface)) throw httpError(404, `No surface "${fields.surface}"`);
  }

  /** Add a photo whose file is already in the photo library. Gets the next free id p1, p2, ... */
  addPhoto(fields) {
    if (!isObj(fields) || !fields.file) throw httpError(400, 'A photo needs its file');
    this.checkPhotoLink(fields);
    // Count up from the highest id, so a removed photo's id is not handed to the next one.
    const n = this.state.photos.reduce((m, x) => Math.max(m, /^p(\d+)$/.test(x.id) ? Number(x.id.slice(1)) : 0), 0) + 1;
    const id = `p${n}`;
    this._commit({ ...this.state, photos: [...this.state.photos, { takenAt: new Date().toISOString(), ...fields, id }] });
    return this.getPhoto(id);
  }

  /** Change a photo's note, reading or link. shape/face/surface null (or "") removes that part of the link. */
  patchPhoto(id, patch) {
    const cur = this.getPhoto(id);
    if (!isObj(patch)) throw httpError(400, 'Body must be a JSON object');
    const next = { ...cur };
    for (const k of ['note', 'reading']) if (patch[k] !== undefined) next[k] = String(patch[k] ?? '');
    for (const k of ['shape', 'face', 'surface']) {
      if (patch[k] === undefined) continue;
      if (patch[k] === null || patch[k] === '') delete next[k];
      else next[k] = String(patch[k]);
    }
    if (patch.shape !== undefined && patch.face === undefined && next.shape !== cur.shape) delete next.face;
    this.checkPhotoLink(next);
    this._commit({ ...this.state, photos: this.state.photos.map((x) => (x.id === id ? next : x)) });
    return this.getPhoto(id);
  }

  /** Remove photos from the scene (the image files stay in the library, so undo brings them back). */
  removePhotos(ids) {
    ids = [].concat(ids || []);
    if (!ids.length) throw httpError(400, 'Name the photos to remove');
    ids.forEach((x) => this.getPhoto(x));
    this._commit({ ...this.state, photos: this.state.photos.filter((x) => !ids.includes(x.id)) });
    return { removed: ids };
  }

  /** Replace or change the output warp. patch: { enabled, cols, rows, points } or null to remove it. */
  setWarp(warp) {
    if (warp === null) return this._commit({ ...this.state, warp: null }).warp;
    if (!isObj(warp)) throw httpError(400, 'Body must be a warp object or null');
    const cur = this.state.warp;
    let next = { ...(cur || WARP.identity(1, 1)), ...warp };
    // A new grid size without points: keep the current warp, resampled onto the new grid.
    if ((warp.cols !== undefined || warp.rows !== undefined) && !warp.points) next = { ...WARP.resample(cur, Math.round(num(next.cols, 1)), Math.round(num(next.rows, 1))), enabled: next.enabled };
    return this._commit({ ...this.state, warp: next }).warp;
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
    if (shape.type && !SHAPE_TYPES.includes(shape.type)) throw httpError(400, `Unknown shape type "${shape.type}" (${SHAPE_TYPES.join(', ')})`);
    if (!shape.id) {
      const prefix = ID_PREFIX[type];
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

  /** Change a shape. live: true while something is dragged (one undo step at the end, see _commitLive). */
  patchShape(id, patch, { live = false } = {}) {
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
    const settings = this.state.settings.shapeEdit === id && newId !== id ? { ...this.state.settings, shapeEdit: newId } : this.state.settings;
    this._commitLive({ ...this.state, shapes, settings }, live);
    return this.getShape(newId);
  }

  /**
   * Reshape a shape (deform = { corners } or null = undo the reshape). live: true while a dot is
   * being dragged: every window follows, but only the final call (live false) makes an undo step,
   * from the state before the drag began.
   */
  reshapeShape(id, deform, { live = false } = {}) {
    const current = this.getShape(id);
    const idx = this.state.shapes.findIndex((s) => s.id === id);
    const shapes = this.state.shapes.slice();
    const next = { ...current };
    delete next.deform;
    if (deform) next.deform = deform;
    shapes[idx] = normalizeShape(next, idx);
    this._commitLive({ ...this.state, shapes }, live);
    return this.getShape(id);
  }

  /**
   * Commit for drags: live (while dragging) changes are shown everywhere without an undo step; the
   * final, non-live commit records one undo step from the state before the drag began (per author,
   * so two people can drag at the same time).
   */
  _commitLive(next, live) {
    return this._commit(next, { record: !live });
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

  getGroup(id) {
    const g = this.state.groups.find((x) => x.id === id);
    if (!g) throw httpError(404, `No group with id "${id}"`);
    return clone(g);
  }

  /**
   * Create a group. body: { id, name, position, rotation, shapes: [ids] }. The listed shapes join it
   * and keep their place in the world (their transforms become relative to the group). Without a
   * position the group's origin is the middle of its shapes.
   */
  addGroup(body = {}) {
    const ids = [].concat(body.shapes || []);
    const id = String(body.id || '');
    if (!id) throw httpError(400, 'A group needs an id');
    if (this.state.groups.some((g) => g.id === id)) throw httpError(409, `A group with id "${id}" already exists`);
    if (this.state.shapes.some((s) => s.id === id)) throw httpError(409, `"${id}" is already a shape id`);
    const members = ids.map((x) => this.getShape(x));
    let position = body.position;
    if (!position) {
      const w = members.map((m) => worldTransform(this.state, m).position);
      position = w.length ? { x: avg(w, 'x'), y: avg(w, 'y'), z: avg(w, 'z') } : { x: 0, y: 0, z: 0 };
    }
    const group = normalizeGroup({ id, name: body.name, position, rotation: body.rotation }, 0);
    const shapes = this.state.shapes.map((s) => (ids.includes(s.id) ? { ...s, ...toGroupLocal(this.state, s, group), group: id } : s));
    this._commit({ ...this.state, groups: [...this.state.groups, group], shapes });
    return this.getGroup(id);
  }

  /** Move shapes into a group (or out of any group with groupId null), keeping their place in the world. */
  setShapesGroup(ids, groupId) {
    const group = groupId ? this.getGroup(groupId) : null;
    ids.forEach((x) => this.getShape(x));
    const shapes = this.state.shapes.map((s) => {
      if (!ids.includes(s.id)) return s;
      const { group: _old, ...rest } = s;
      return group ? { ...rest, ...toGroupLocal(this.state, s, group), group: group.id } : { ...rest, ...worldTransform(this.state, s) };
    });
    this._commit({ ...this.state, shapes });
    return ids.map((x) => this.getShape(x));
  }

  patchGroup(id, patch) {
    this.getGroup(id);
    if (!isObj(patch)) throw httpError(400, 'Body must be a JSON object');
    const groups = this.state.groups.map((g) => (g.id === id ? normalizeGroup(deepMerge(g, { ...patch, id }), 0) : g));
    this._commit({ ...this.state, groups });
    return this.getGroup(id);
  }

  /** Remove a group. Its shapes stay where they are in the world (or are deleted with deleteShapes). */
  removeGroup(id, { deleteShapes = false } = {}) {
    this.getGroup(id);
    const shapes = deleteShapes
      ? this.state.shapes.filter((s) => s.group !== id)
      : this.state.shapes.map((s) => {
          if (s.group !== id) return s;
          const { group, ...rest } = s;
          return { ...rest, ...worldTransform(this.state, s) };
        });
    this._commit({ ...this.state, groups: this.state.groups.filter((g) => g.id !== id), shapes });
    return { removed: id };
  }

  getHtml(id) {
    const src = this.state.html.find((x) => x.id === id);
    if (!src) throw httpError(404, `No HTML source "${id}" (sources: ${this.state.html.map((x) => x.id).join(', ') || 'none'})`);
    return clone(src);
  }

  /**
   * Create or change an HTML source. body: { url | file | markup, width, height, fps, zoom,
   * transparent, audio, name, on }. Giving url, file or markup switches the source to it.
   * `on`: { shapeId: "all" | ["front", ...] } shows the source on those faces (same undo step).
   * With replace, fields not in body go back to their defaults.
   */
  setHtml(id, body = {}, { replace = false } = {}) {
    id = String(id || '');
    if (!HTML_ID.test(id)) throw httpError(400, 'An HTML source id may use letters, digits, ".", "_" and "-" (max 64)');
    if (!isObj(body)) throw httpError(400, 'Body must be a JSON object');
    const { on, id: _ignored, ...fields } = body;
    const given = HTML_KINDS.filter((k) => typeof fields[k] === 'string');
    if (given.length > 1) throw httpError(400, 'Give only one of url, file, markup or widget');
    if (fields.kind !== undefined && !HTML_KINDS.includes(fields.kind)) throw httpError(400, `kind must be ${HTML_KINDS.join(', ')}`);
    if (typeof fields.url === 'string' && !/^(https?|file):\/\//i.test(fields.url)) throw httpError(400, 'url must start with http://, https:// or file://');
    const existing = this.state.html.find((x) => x.id === id);
    if (!existing && !given.length) throw httpError(400, `New HTML source "${id}" needs url, file, markup or widget`);
    // Widgets: known name; options checked against the catalog (fields.options patches them).
    const widget = given[0] === 'widget' ? fields.widget : existing && existing.kind === 'widget' && !given.length ? existing.widget : null;
    if (given[0] === 'widget' && !WIDGETS.get(fields.widget)) throw httpError(400, WIDGETS.check(fields.widget, {})[0]);
    if (fields.options !== undefined) {
      if (!widget) throw httpError(400, 'options are only for widgets');
      if (!isObj(fields.options)) throw httpError(400, 'options must be an object');
      const errors = WIDGETS.check(widget, fields.options);
      if (errors.length) throw httpError(400, errors.join('; '));
    }
    let next = replace || !existing ? { ...fields } : deepMerge(existing, fields);
    if (given.length) {
      for (const k of HTML_KINDS) if (k !== given[0]) delete next[k];
      next.kind = given[0];
      // Another widget starts from its own defaults.
      if (existing && existing.kind === 'widget' && given[0] === 'widget' && existing.widget !== fields.widget) next.options = fields.options || {};
    }
    next = normalizeHtmlSource({ ...next, id });
    const list = existing ? this.state.html.map((x) => (x.id === id ? next : x)) : [...this.state.html, next];
    if (on === undefined || on === null) {
      this._commit({ ...this.state, html: list });
      return this.getHtml(id);
    }
    // Faces too: one undo step for the source and where it is shown.
    if (!isObj(on)) throw httpError(400, 'on must be { "shapeId": "all" | ["front", ...], "surface:ID": true }');
    const work = new SceneStore(null);
    work.state = clone({ ...this.state, html: list });
    for (const [shape, faces] of Object.entries(on)) {
      if (shape.startsWith('surface:')) work.patchSurface(shape.slice(8), { face: { kind: 'html', html: id } });
      else work.setFaces(shape, faces === 'all' ? 'all' : [].concat(faces), { kind: 'html', html: id });
    }
    this._commit(work.state);
    return this.getHtml(id);
  }

  /** Remove HTML sources (all when ids is empty). Faces that showed them go back to their color. */
  removeHtml(ids) {
    ids = ids && [].concat(ids).length ? [].concat(ids) : this.state.html.map((x) => x.id);
    ids.forEach((x) => this.getHtml(x));
    const shapes = this.state.shapes.map((sh) => {
      const faces = {};
      for (const [k, f] of Object.entries(sh.faces)) {
        if (f.kind === 'html' && ids.includes(f.html)) {
          const { html, ...rest } = f;
          faces[k] = { ...rest, kind: 'color' };
        } else faces[k] = f;
      }
      return { ...sh, faces };
    });
    const surfaces = this.state.surfaces.map((su) => {
      if (su.face.kind !== 'html' || !ids.includes(su.face.html)) return su;
      const { html, ...rest } = su.face;
      return { ...su, face: { ...rest, kind: 'color' } };
    });
    this._commit({ ...this.state, html: this.state.html.filter((x) => !ids.includes(x.id)), shapes, surfaces });
    return { removed: ids };
  }

  /** Landmarks and solved pose of a camera ('main' = the config window's webcam). */
  cameraCalibration(id = 'main') {
    const c = this.state.calibration;
    if (!id || id === 'main') return clone({ id: 'main', landmarks: c.landmarks, camera: c.camera, lens: c.lens });
    const cam = c.cameras.find((x) => x.id === id);
    if (!cam) throw httpError(404, `No camera "${id}" (cameras: main${c.cameras.map((x) => ', ' + x.id).join('')})`);
    return clone(cam);
  }

  /** Change one camera's calibration data: { landmarks?, camera? }. */
  patchCameraCalibration(id, patch) {
    if (!id || id === 'main') return this.patchCalibration(patch);
    this.cameraCalibration(id);
    const cameras = this.state.calibration.cameras.map((x) => (x.id === id ? { ...x, ...patch } : x));
    return this.patchCalibration({ cameras });
  }

  addCamera(cam = {}) {
    const id = String(cam.id || '');
    if (!id || id === 'main') throw httpError(400, 'A camera needs an id other than "main"');
    if (this.state.calibration.cameras.some((x) => x.id === id)) throw httpError(409, `Camera "${id}" already exists`);
    if (!isObj(cam.source) || !['device', 'url'].includes(cam.source.kind)) throw httpError(400, 'source must be { "kind": "device", "deviceId" } or { "kind": "url", "url" }');
    this.patchCalibration({ cameras: [...this.state.calibration.cameras, { ...cam, id, landmarks: [], camera: null }] });
    return this.cameraCalibration(id);
  }

  patchCamera(id, patch) {
    this.cameraCalibration(id);
    const cameras = this.state.calibration.cameras.map((x) => (x.id === id ? deepMerge(x, { ...patch, id }) : x));
    this.patchCalibration({ cameras });
    return this.cameraCalibration(id);
  }

  removeCamera(id) {
    this.cameraCalibration(id);
    this.patchCalibration({ cameras: this.state.calibration.cameras.filter((x) => x.id !== id) });
    return { removed: id };
  }

  patchCalibration(patch) {
    return this._commit({ ...this.state, calibration: deepMerge(this.state.calibration, patch) }).calibration;
  }

  /**
   * Apply many changes at once, as one undo step. Nothing is applied if any operation fails.
   * ops: [{ op: 'add', ...shape } | { op: 'patch', id, ...changes } | { op: 'remove', id }
   *       | { op: 'faces', id, faces, content } | { op: 'nudge', id, values: { 'position.x': 0.01 } }
   *       | { op: 'projector', ...changes } | { op: 'settings', ...changes } | { op: 'calibration', ...changes }
   *       | { op: 'html', id, url|file|markup, ... } | { op: 'removeHtml', id }]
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
            else if (work.state.groups.some((g) => g.id === id)) work.patchGroup(id, rest.values || rest);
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
            const isGroup = work.state.groups.some((g) => g.id === id);
            const cur = id === 'projector' ? work.state.projector : isGroup ? work.getGroup(id) : work.getShape(id);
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
            else if (isGroup) work.patchGroup(id, patch);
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
          case 'group':
            results.push(work.addGroup({ id, ...rest }).id);
            break;
          case 'patchGroup':
            work.patchGroup(id, rest.values || rest);
            results.push(id);
            break;
          case 'joinGroup':
            work.setShapesGroup([].concat(rest.shapes || []), id);
            results.push(id);
            break;
          case 'leaveGroup':
            work.setShapesGroup([].concat(rest.shapes || []), null);
            results.push('ungrouped');
            break;
          case 'removeGroup':
            work.removeGroup(id, { deleteShapes: !!rest.deleteShapes });
            results.push(id);
            break;
          case 'html':
            work.setHtml(id, rest.values || rest, { replace: !!rest.replace });
            results.push(id);
            break;
          case 'removeHtml':
            results.push(...work.removeHtml(id ? [id] : rest.ids || []).removed);
            break;
          default:
            throw httpError(400, `unknown op "${op}" (add, patch, remove, faces, nudge, projector, settings, calibration, group, patchGroup, removeGroup, html, removeHtml)`);
        }
      } catch (err) {
        throw httpError(err.status || 400, `Operation ${i + 1} (${JSON.stringify(o).slice(0, 120)}): ${err.message}`);
      }
    });
    const state = this._commit(work.state);
    return { applied: ops.length, results, state };
  }

  /** Apply an entry's before (undo) or after (redo) values to the current state. */
  _applyEntry(entry, side) {
    const next = normalizeState(DIFF.apply(this.state, entry.changes, side));
    this._set(next, DIFF.diff(this.state, next));
  }

  /** Undo the last change, whoever made it. */
  undo() {
    this._live.clear();
    const e = this.history.pop();
    if (!e) return { ok: false, state: this.get() };
    this.future.push(e);
    this._applyEntry(e, 'before');
    return { ok: true, state: this.get() };
  }

  redo() {
    this._live.clear();
    const e = this.future.pop();
    if (!e) return { ok: false, state: this.get() };
    this.history.push(e);
    this._applyEntry(e, 'after');
    return { ok: true, state: this.get() };
  }

  /** A later change (after seq, by someone else) to what entry changed, or null. */
  _conflict(entry, afterSeq) {
    for (const later of this.history) {
      if (later.seq <= afterSeq) continue;
      for (const c of later.changes) {
        if (entry.changes.some((x) => DIFF.conflicts(x.path, c.path))) return { author: later.author, path: c.path };
      }
    }
    return null;
  }

  /**
   * Undo the author's own last change, if nobody changed the same things since. Returns
   * { ok, state } or { ok: false, conflict: "Anna changed box1.position after you", state }.
   */
  undoMine(author = this._author) {
    this._live.delete(author);
    const i = this.history.map((e) => e.author).lastIndexOf(author);
    if (i < 0) return { ok: false, state: this.get() };
    const e = this.history[i];
    const c = this._conflict(e, e.seq);
    if (c) return { ok: false, conflict: `${this.authorName(c.author)} changed ${DIFF.formatPath(c.path)} after you`, state: this.get() };
    this.history.splice(i, 1);
    e.undoneAt = this._seq;
    const stack = this._redoMine.get(author) || [];
    stack.push(e);
    this._redoMine.set(author, stack);
    this.future = [];
    this.as(author, () => this._applyEntry(e, 'before'));
    return { ok: true, state: this.get() };
  }

  redoMine(author = this._author) {
    this._live.delete(author);
    const stack = this._redoMine.get(author) || [];
    const e = stack[stack.length - 1];
    if (!e) return { ok: false, state: this.get() };
    const c = this._conflict(e, e.undoneAt);
    if (c) return { ok: false, conflict: `${this.authorName(c.author)} changed ${DIFF.formatPath(c.path)} since your undo`, state: this.get() };
    stack.pop();
    this.history.push({ seq: ++this._seq, author, changes: e.changes });
    if (this.history.length > HISTORY_MAX) this.history.shift();
    this.as(author, () => this._applyEntry(e, 'after'));
    return { ok: true, state: this.get() };
  }
}

const samePath = (p, q) => p.length === q.length && DIFF.overlaps(p, q);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

module.exports = {
  SceneStore,
  normalizeState,
  normalizeCalibration,
  normalizeMapping,
  normalizeSurface,
  worldTransform,
  worldShapes,
  shelfOps,
  normalizeShape,
  normalizeHtmlSource,
  htmlPageSize,
  normalizePhoto,
  htmlUsage,
  defaultState,
  deepMerge,
  facesFor,
  httpError,
  CUBOID_FACES,
  CYLINDER_FACES,
  PANEL_FACES,
  SHAPE_TYPES,
};
