'use strict';
// Measured 3D shape of the scene from a Gray-code scan, and how well the model matches it.
//
// The scan says which projector pixel lights each webcam pixel. With the webcam pose (landmarks) and
// the projector pose (calibration) known, every such pair is two rays that meet on the real surface:
// triangulating them gives a point cloud of what the camera sees. That cloud is then
//  - compared with the model (deviation per shape, in millimeters, and a heat map),
//  - used to fit a shape's parameters (position, size, radii, profile ...) by least squares,
//  - turned into a mesh of the visible surface for objects no primitive describes well.

const M = require('./math');
const G = require('../../shared/geometry');
const MC = require('./meshcast');
const { raycast } = require('./model');
const { normalizeShape, worldTransform } = require('../state');

const r1 = (v) => Math.round(v * 10) / 10;
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const r6 = (v) => Math.round(v * 1e6) / 1e6;

// ---------------------------------------------------------------------------------------------
// Triangulation
// ---------------------------------------------------------------------------------------------

/** Closest points of two rays: { t, s, gap, mid } (t along a, s along b). null if parallel. */
function rayMeet(a, b) {
  const w = M.sub(a.origin, b.origin);
  const A = M.dot(a.dir, a.dir);
  const B = M.dot(a.dir, b.dir);
  const C = M.dot(b.dir, b.dir);
  const Dd = M.dot(a.dir, w);
  const E = M.dot(b.dir, w);
  const den = A * C - B * B;
  if (Math.abs(den) < 1e-12) return null;
  const t = (B * E - C * Dd) / den;
  const s = (A * E - B * Dd) / den;
  const p = M.add(a.origin, M.scale(a.dir, t));
  const q = M.add(b.origin, M.scale(b.dir, s));
  return { t, s, gap: M.len(M.sub(p, q)), mid: M.scale(M.add(p, q), 0.5) };
}

/**
 * Point cloud from a scan. camera / projector: views with width/height (camera = the scan's webcam
 * frame size, projector = the scan's output size). Every `step`-th webcam pixel; the projector
 * position is the mean of the decoded pixels around it (sub-pixel). Points whose rays miss each
 * other by more than maxGap are dropped (wrong decode or wrong poses).
 * Returns { width, height, step, n, x, y, z (Float32Array), gap, pix (webcam pixel index), camera }.
 */
function triangulate(scan, camera, projector, { step = 2, maxGap = 0.01, window = 1 } = {}) {
  const cam = M.prepared({ ...camera, width: scan.width, height: scan.height });
  const proj = M.prepared({ ...projector, width: scan.projWidth, height: scan.projHeight });
  const out = { x: [], y: [], z: [], gap: [], pix: [] };
  let rejected = 0;
  const W = scan.width;
  const H = scan.height;
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      let sx = 0;
      let sy = 0;
      let n = 0;
      let total = 0;
      for (let j = y - window; j <= y + window; j++) {
        for (let i = x - window; i <= x + window; i++) {
          if (i < 0 || j < 0 || i >= W || j >= H) continue;
          total++;
          const k = j * W + i;
          if (Number.isNaN(scan.px[k]) || Number.isNaN(scan.py[k])) continue;
          sx += scan.px[k];
          sy += scan.py[k];
          n++;
        }
      }
      const k = y * W + x;
      if (n < Math.max(1, total / 2)) continue;
      const mx = sx / n;
      const my = sy / n;
      // Reject mixed neighborhoods (a depth edge): the center must agree with the mean. An undecoded
      // center (a stripe border) takes the mean of its neighbors.
      if (!Number.isNaN(scan.px[k]) && (Math.abs(scan.px[k] - mx) > 3 || Math.abs(scan.py[k] - my) > 3)) continue;
      const a = M.pixelRay(cam, x + 0.5, y + 0.5);
      const b = M.pixelRay(proj, mx, my);
      const m = rayMeet(a, b);
      if (!m || m.t <= 0 || m.s <= 0 || m.gap > maxGap) {
        rejected++;
        continue;
      }
      out.x.push(m.mid.x);
      out.y.push(m.mid.y);
      out.z.push(m.mid.z);
      out.gap.push(m.gap);
      out.pix.push(k);
    }
  }
  const gaps = out.gap.slice().sort((p, q) => p - q);
  return {
    width: W,
    height: H,
    step,
    n: out.x.length,
    x: Float32Array.from(out.x),
    y: Float32Array.from(out.y),
    z: Float32Array.from(out.z),
    gap: Float32Array.from(out.gap),
    pix: Int32Array.from(out.pix),
    rejected,
    medianGapMm: gaps.length ? r1(gaps[gaps.length >> 1] * 1000) : null,
    camera: { position: { ...camera.position }, rotation: { ...camera.rotation }, fov: camera.fov, lensShift: { ...(camera.lensShift || { x: 0, y: 0 }) }, width: W, height: H },
  };
}

const pt = (c, i) => ({ x: c.x[i], y: c.y[i], z: c.z[i] });

// ---------------------------------------------------------------------------------------------
// Model vs. measurement
// ---------------------------------------------------------------------------------------------

/** World bounding box of a shape (from its mesh), expanded by margin. */
function worldBox(state, s, margin = 0) {
  const w = s.group ? { ...s, ...worldTransform(state, s) } : s;
  let mesh;
  if (s.type === 'mesh') {
    const m = MC.shapeMesh(w);
    mesh = m && m.mesh;
  } else mesh = G.buildMesh(w);
  if (!mesh) return null;
  const R = M.rotationMatrix(w.rotation);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const P = mesh.positions;
  for (let i = 0; i < P.length; i += 3) {
    const p = M.add(M.mat3Vec(R, { x: P[i], y: P[i + 1], z: P[i + 2] }), w.position);
    [p.x, p.y, p.z].forEach((v, k) => ((lo[k] = Math.min(lo[k], v - margin)), (hi[k] = Math.max(hi[k], v + margin))));
  }
  return { lo, hi, has: (p) => p.x >= lo[0] && p.x <= hi[0] && p.y >= lo[1] && p.y <= hi[1] && p.z >= lo[2] && p.z <= hi[2] };
}

/**
 * Classify every point against the model, as seen from the scan's camera:
 *  label[i] = shape id (point on that shape, |dev| <= tolerance), 'floor', or null (unmodeled);
 *  dev[i]   = measured depth - model depth along the camera ray (m; + = real surface behind the model);
 *  hitShape[i] = the shape the camera ray hits in the model (even if far off).
 */
function classify(cloud, state, { tolerance = 0.03, floor = true } = {}) {
  const cam = cloud.camera.position;
  const label = new Array(cloud.n).fill(null);
  const dev = new Float32Array(cloud.n).fill(NaN);
  const hitShape = new Array(cloud.n).fill(null);
  for (let i = 0; i < cloud.n; i++) {
    const p = pt(cloud, i);
    const d = M.sub(p, cam);
    const L = M.len(d);
    const hit = raycast(state, cam, M.scale(d, 1 / L), { floor, floorExtent: 3 });
    if (!hit) continue;
    const e = L - hit.t;
    dev[i] = e;
    hitShape[i] = hit.shape || 'floor';
    if (Math.abs(e) <= tolerance) label[i] = hit.shape || 'floor';
  }
  return { label, dev, hitShape };
}

const quant = (arr, q) => {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

/**
 * Per-shape comparison: { shapes: { id: { points, rmsMm, meanMm, p90Mm, overhang, beyond, coverage, hint } }, ... }
 *  points   measured points on the shape (|dev| <= tolerance)
 *  meanMm   mean measured - model depth: + = the real surface is behind the model (move back / smaller)
 *  overhang points where the model covers something much further back: the model is too big there
 *  beyond   unmodeled points within `margin` of the shape: the real object is bigger than the model
 */
function deviation(cloud, state, { tolerance = 0.03, margin = 0.03, shapes = null, cls = null } = {}) {
  cls = cls || classify(cloud, state, { tolerance });
  const want = shapes ? new Set(shapes) : null;
  const boxes = new Map();
  for (const s of state.shapes) if (s.visible && (!want || want.has(s.id))) boxes.set(s.id, worldBox(state, s, margin));
  const per = new Map([...boxes.keys()].map((id) => [id, { devs: [], overhang: 0, front: 0, beyond: 0 }]));
  let unmodeled = 0;
  let onFloor = 0;
  for (let i = 0; i < cloud.n; i++) {
    const l = cls.label[i];
    if (l === 'floor') onFloor++;
    if (l && per.has(l)) per.get(l).devs.push(cls.dev[i]);
    else if (!l) {
      const h = cls.hitShape[i];
      if (h && per.has(h)) {
        if (cls.dev[i] > 0) per.get(h).overhang++;
        else per.get(h).front++;
      }
      const p = pt(cloud, i);
      if (p.y > 0.005) {
        unmodeled++;
        for (const [id, b] of boxes) if (b && b.has(p)) per.get(id).beyond++;
      }
    }
  }
  const out = {};
  for (const [id, s] of per) {
    const d = s.devs;
    const n = d.length;
    const mean = n ? d.reduce((a, x) => a + x, 0) / n : 0;
    const rms = n ? Math.sqrt(d.reduce((a, x) => a + x * x, 0) / n) : 0;
    const abs = d.map(Math.abs);
    const r = {
      points: n,
      rmsMm: n ? r1(rms * 1000) : null,
      meanMm: n ? r1(mean * 1000) : null,
      p90Mm: n ? r1(quant(abs, 0.9) * 1000) : null,
      overhang: s.overhang,
      beyond: s.beyond,
      inFront: s.front,
    };
    const hints = [];
    if (n < 30) hints.push('few measured points: is the shape lit by the projector and seen by this camera?');
    else {
      if (Math.abs(mean) > 0.004) hints.push(mean > 0 ? `the real surface is ${r1(mean * 1000)} mm behind the model on average: move it back or make it smaller` : `the real surface is ${r1(-mean * 1000)} mm in front of the model on average: move it forward or make it bigger`);
      if (rms > Math.abs(mean) + 0.004) hints.push('the error varies over the surface: rotation or form is off (try pm fit)');
    }
    if (s.overhang > Math.max(20, 0.1 * n)) hints.push(`${s.overhang} points: the model covers background there, so it is too big or misplaced`);
    if (s.beyond > Math.max(20, 0.1 * n)) hints.push(`${s.beyond} unmodeled points next to it: the real object extends beyond the model`);
    if (s.front > Math.max(20, 0.1 * n)) hints.push(`${s.front} points: something in front of it is not modeled`);
    r.hint = hints.join('; ') || 'ok';
    out[id] = r;
  }
  return { tolerance, points: cloud.n, onFloor, unmodeled, shapes: out };
}

/** Webcam-sized RGBA heat map of the deviation over a base image (the scan's white frame). */
function deviationImage(cloud, cls, base) {
  const img = { width: base.width, height: base.height, data: new Uint8ClampedArray(base.data) };
  // Darken the base so the colors stand out.
  for (let i = 0; i < img.data.length; i += 4) for (let k = 0; k < 3; k++) img.data[i + k] *= 0.35;
  const s = cloud.step;
  const color = (i) => {
    const l = cls.label[i];
    const d = cls.dev[i];
    if (l === 'floor') return [70, 70, 70];
    if (!l) return Number.isNaN(d) || d > 0 ? [255, 0, 255] : [255, 140, 0]; // unmodeled: magenta / in front of the model: orange
    const mm = d * 1000;
    if (Math.abs(mm) <= 3) return [40, 220, 60];
    const t = Math.min(1, (Math.abs(mm) - 3) / 17);
    return mm > 0 ? [40 * (1 - t), 120 * (1 - t) + 60, 255] : [255, 220 * (1 - t), 40 * (1 - t)]; // behind: blue, in front: yellow -> red
  };
  for (let i = 0; i < cloud.n; i++) {
    const k = cloud.pix[i];
    const x0 = k % cloud.width;
    const y0 = (k - x0) / cloud.width;
    const c = color(i);
    for (let y = y0; y < Math.min(img.height, y0 + s); y++) {
      for (let x = x0; x < Math.min(img.width, x0 + s); x++) {
        const p = (y * img.width + x) * 4;
        img.data[p] = c[0];
        img.data[p + 1] = c[1];
        img.data[p + 2] = c[2];
      }
    }
  }
  return img;
}

/** ASCII PLY of the cloud (optionally only the points with indices `idx`). */
function toPLY(cloud, idx = null) {
  const list = idx || Array.from({ length: cloud.n }, (_, i) => i);
  const lines = ['ply', 'format ascii 1.0', `element vertex ${list.length}`, 'property float x', 'property float y', 'property float z', 'end_header'];
  for (const i of list) lines.push(`${r6(cloud.x[i])} ${r6(cloud.y[i])} ${r6(cloud.z[i])}`);
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------
// Distances from points to a shape's surface (local coordinates), for fitting
// ---------------------------------------------------------------------------------------------
function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy || 1e-18;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L));
  const ex = px - ax - dx * t;
  const ey = py - ay - dy * t;
  return ex * ex + ey * ey;
}

function polyDist(px, py, poly, closed) {
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % n];
    best = Math.min(best, segDist2(px, py, ax, ay, bx, by));
  }
  return Math.sqrt(best);
}

function insidePoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Prism: polygon in (a, b), extruded along c by `depth` (centered).
function prismDist(a, b, c, poly, depth) {
  const d2 = polyDist(a, b, poly, true);
  const dz = Math.abs(c) - depth / 2;
  if (insidePoly(a, b, poly)) return dz > 0 ? dz : Math.min(d2, -dz);
  return dz > 0 ? Math.hypot(d2, dz) : d2;
}

/** Unsigned distance function of a (normalized) shape's surface, in its own coordinates. null for meshes. */
function surfaceDistance(s) {
  switch (s.type) {
    case 'cuboid': {
      const r = s.bevel || 0;
      const h = [Math.abs(s.size.x) / 2 - r, Math.abs(s.size.y) / 2 - r, Math.abs(s.size.z) / 2 - r];
      return (p) => {
        const q = [Math.abs(p.x) - h[0], Math.abs(p.y) - h[1], Math.abs(p.z) - h[2]];
        const outside = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0));
        return Math.abs(outside + Math.min(Math.max(q[0], q[1], q[2]), 0) - r);
      };
    }
    case 'panel':
      return (p) => {
        const dx = Math.max(Math.abs(p.x) - s.size.x / 2, 0);
        const dy = Math.max(Math.abs(p.y) - s.size.y / 2, 0);
        return Math.hypot(dx, dy, p.z);
      };
    case 'sphere':
      return (p) => Math.abs(M.len(p) - s.radius);
    case 'cylinder':
    case 'lathe': {
      // Profile in the (radius, y) half plane, closed to the axis by the caps.
      let prof = s.type === 'cylinder' ? [[s.radius, -s.height / 2], [s.radiusTop ?? s.radius, s.height / 2]] : s.profile.map((q) => q.slice());
      if (prof[0][0] > 0) prof = [[0, prof[0][1]], ...prof];
      if (prof[prof.length - 1][0] > 0) prof = [...prof, [0, prof[prof.length - 1][1]]];
      return (p) => polyDist(Math.hypot(p.x, p.z), p.y, prof, false);
    }
    case 'extrusion': {
      let poly = s.outline;
      if (G.polygonArea(poly) < 0) poly = poly.slice().reverse();
      return (p) => prismDist(p.x, p.y, p.z, poly, s.depth);
    }
    case 'wedge': {
      const [hx, hy, hz] = [s.size.x / 2, s.size.y / 2, s.size.z / 2];
      const tri = [[hz, -hy], [-hz, -hy], [-hz, hy]]; // (z, y)
      return (p) => prismDist(p.z, p.y, p.x, tri, 2 * hx);
    }
    default:
      return null;
  }
}

// Closest distance from a point to a prepared mesh (BVH), for mesh shapes.
function meshDistance(m) {
  const { positions: P, indices: I } = m;
  const { nodes, order } = m.bvh;
  const boxDist2 = (n, p) => {
    let d = 0;
    for (let a = 0; a < 3; a++) {
      const v = p[a] < n.min[a] ? n.min[a] - p[a] : p[a] > n.max[a] ? p[a] - n.max[a] : 0;
      d += v * v;
    }
    return d;
  };
  const triDist2 = (p, t) => {
    // Ericson, Real-Time Collision Detection 5.1.5
    const a = I[t * 3] * 3;
    const b = I[t * 3 + 1] * 3;
    const c = I[t * 3 + 2] * 3;
    const A = [P[a], P[a + 1], P[a + 2]];
    const ab = [P[b] - A[0], P[b + 1] - A[1], P[b + 2] - A[2]];
    const ac = [P[c] - A[0], P[c + 1] - A[1], P[c + 2] - A[2]];
    const ap = [p[0] - A[0], p[1] - A[1], p[2] - A[2]];
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const at = (u, v) => {
      const q = [A[0] + ab[0] * u + ac[0] * v, A[1] + ab[1] * u + ac[1] * v, A[2] + ab[2] * u + ac[2] * v];
      return (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
    };
    const d1 = dot(ab, ap);
    const d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return at(0, 0);
    const bp = [p[0] - P[b], p[1] - P[b + 1], p[2] - P[b + 2]];
    const d3 = dot(ab, bp);
    const d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return at(1, 0);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
    const cp = [p[0] - P[c], p[1] - P[c + 1], p[2] - P[c + 2]];
    const d5 = dot(ab, cp);
    const d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return at(0, 1);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      return at(1 - w, w);
    }
    const den = 1 / (va + vb + vc);
    return at(vb * den, vc * den);
  };
  return (pp) => {
    const p = [pp.x, pp.y, pp.z];
    let best = Infinity;
    const stack = [0];
    while (stack.length) {
      const n = nodes[stack.pop()];
      if (boxDist2(n, p) >= best) continue;
      if (n.left < 0) {
        for (let i = n.start; i < n.start + n.count; i++) best = Math.min(best, triDist2(p, order[i]));
      } else {
        const l = nodes[n.left];
        const r = nodes[n.right];
        if (boxDist2(l, p) < boxDist2(r, p)) stack.push(n.right, n.left);
        else stack.push(n.left, n.right);
      }
    }
    return Math.sqrt(best);
  };
}

// ---------------------------------------------------------------------------------------------
// Fitting
// ---------------------------------------------------------------------------------------------

/** Parameters fitted by default, per shape type. */
function defaultParams(s) {
  const pos = ['position.x', 'position.y', 'position.z'];
  switch (s.type) {
    case 'cuboid':
      return [...pos, 'rotation.y', 'size.x', 'size.y', 'size.z', ...(s.bevel ? ['bevel'] : [])];
    case 'cylinder':
      return ['position.x', 'position.z', 'position.y', 'radius', 'height', ...(s.radiusTop !== undefined ? ['radiusTop'] : [])];
    case 'sphere':
      return [...pos, 'radius'];
    case 'wedge':
      return [...pos, 'rotation.y', 'size.x', 'size.y', 'size.z'];
    case 'lathe':
      return ['position.x', 'position.z', ...s.profile.map((q, i) => (q[0] > 0 ? `profile.${i}.0` : null)).filter(Boolean)];
    case 'extrusion':
      return [...pos, 'rotation.y'];
    case 'panel':
      return [...pos, 'rotation.y', 'rotation.x', 'size.x', 'size.y'];
    case 'mesh':
      return [...pos, 'rotation.y', 'scale'];
    default:
      return pos;
  }
}

function getPath(obj, p) {
  if (p === 'scale') return obj.scale.x;
  const v = p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  // Optional geometry starts from its neutral value, so it can be fitted too.
  if (v === undefined && p === 'bevel' && obj.type === 'cuboid') return 0;
  if (v === undefined && p === 'radiusTop' && obj.type === 'cylinder') return obj.radius;
  return v;
}

function setPath(obj, p, v) {
  if (p === 'scale') {
    const f = v / (obj.scale.x || 1);
    obj.scale = { x: obj.scale.x * f, y: obj.scale.y * f, z: obj.scale.z * f };
    return;
  }
  const keys = p.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys[keys.length - 1]] = v;
}

/**
 * Measure a lathe's profile directly: find the axis (position.x / z) around which the points are
 * most rotationally symmetric, then take the median radius in `bins` height slices.
 * Returns { shape, values, before, after } like fitShape.
 */
function fitLatheProfile(cloud, state, id, { bins = 12, tolerance = 0.03, margin = 0.03 } = {}) {
  const shape = state.shapes.find((x) => x.id === id);
  if (!shape || shape.type !== 'lathe') throw Object.assign(new Error(`"${id}" is not a lathe shape`), { status: 400 });
  const idx = shapePoints(cloud, state, id, { tolerance, margin, maxPoints: 3000 });
  if (idx.length < 40) throw Object.assign(new Error(`Only ${idx.length} measured points near "${id}"`), { status: 422 });
  const w = shape.group ? { ...shape, ...worldTransform(state, shape) } : shape;
  const R = M.rotationMatrix(w.rotation);
  const Rt = M.mat3T(R);
  const local = idx.map((i) => M.mat3Vec(Rt, M.sub(pt(cloud, i), w.position)));
  const ys = local.map((q) => q.y).sort((a, b) => a - b);
  const y0 = quant(ys, 0.01);
  const y1 = quant(ys, 0.99);
  const nb = Math.max(3, Math.round(bins));
  const binOf = (y) => Math.min(nb - 1, Math.max(0, Math.floor(((y - y0) / (y1 - y0 || 1)) * nb)));
  const spread = ([ax, az]) => {
    const per = Array.from({ length: nb }, () => []);
    for (const q of local) per[binOf(q.y)].push(Math.hypot(q.x - ax, q.z - az));
    let s2 = 0;
    let n = 0;
    for (const list of per) {
      if (list.length < 3) continue;
      const m = quant(list, 0.5);
      for (const r of list) {
        const d = Math.min(Math.abs(r - m), 0.02);
        s2 += d * d;
        n++;
      }
    }
    return n ? s2 / n : 1;
  };
  const before = fitStat(surfaceDistance(shape), local);
  const axis = nelderMead(spread, [0, 0], [0.01, 0.01], { maxIter: 300 }).x;
  const per = Array.from({ length: nb }, () => []);
  for (const q of local) per[binOf(q.y)].push({ r: Math.hypot(q.x - axis[0], q.z - axis[1]), y: q.y });
  const profile = [[0, r4(y0)]];
  for (const list of per) {
    if (list.length < 3) continue;
    profile.push([r4(quant(list.map((p) => p.r), 0.5)), r4(quant(list.map((p) => p.y), 0.5))]);
  }
  profile.splice(1, 0, [profile[1][0], r4(y0)]); // flat foot at the bottom
  profile.push([profile[profile.length - 1][0], r4(y1)]); // rim at the top
  // Axis offset back into the shape's frame (world, through the shape's rotation).
  const shift = M.mat3Vec(R, { x: axis[0], y: 0, z: axis[1] });
  const next = normalizeShape({ ...JSON.parse(JSON.stringify(shape)), profile, position: { x: r6(shape.position.x + shift.x), y: shape.position.y, z: r6(shape.position.z + shift.z) } });
  const after = fitStat(surfaceDistance(next), local.map((q) => ({ x: q.x - axis[0], y: q.y, z: q.z - axis[1] })));
  return { shape: next, params: ['position.x', 'position.z', 'profile'], values: { 'position.x': next.position.x, 'position.z': next.position.z, profile: next.profile }, before, after: { ...after, usedPoints: local.length }, iterations: 0 };
}

function fitStat(fn, localPts) {
  const d = localPts.map(fn);
  const rms = Math.sqrt(d.reduce((a, x) => a + x * x, 0) / d.length);
  return { points: d.length, rmsMm: r1(rms * 1000), medianMm: r1(quant(d, 0.5) * 1000), p90Mm: r1(quant(d, 0.9) * 1000) };
}

function stepFor(p, v) {
  if (p.startsWith('position')) return 0.01;
  if (p.startsWith('rotation')) return 3;
  if (p === 'scale') return Math.abs(v) * 0.05 || 0.001;
  return Math.max(0.003, Math.abs(v) * 0.1);
}

/** Does the segment origin -> origin + d pass through the box? (slab test) */
function segmentHitsBox(o, d, box) {
  let t0 = 0;
  let t1 = 1;
  const O = [o.x, o.y, o.z];
  const D = [d.x, d.y, d.z];
  for (let a = 0; a < 3; a++) {
    if (Math.abs(D[a]) < 1e-12) {
      if (O[a] < box.lo[a] || O[a] > box.hi[a]) return false;
      continue;
    }
    let ta = (box.lo[a] - O[a]) / D[a];
    let tb = (box.hi[a] - O[a]) / D[a];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta);
    t1 = Math.min(t1, tb);
    if (t0 > t1) return false;
  }
  return true;
}

/** Nelder-Mead minimization. */
function nelderMead(f, x0, steps, { maxIter = 400, tol = 1e-7 } = {}) {
  const n = x0.length;
  let pts = [x0.slice()];
  for (let i = 0; i < n; i++) {
    const x = x0.slice();
    x[i] += steps[i];
    pts.push(x);
  }
  let vals = pts.map(f);
  let iter = 0;
  for (; iter < maxIter; iter++) {
    const idx = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
    pts = idx.map((i) => pts[i]);
    vals = idx.map((i) => vals[i]);
    if (Math.abs(vals[n] - vals[0]) < tol * (Math.abs(vals[0]) + 1e-12) && iter > 2 * n) break;
    const c = new Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) c[k] += pts[i][k] / n;
    const along = (t) => c.map((ck, k) => ck + t * (pts[n][k] - ck));
    const xr = along(-1);
    const fr = f(xr);
    if (fr < vals[0]) {
      const xe = along(-2);
      const fe = f(xe);
      [pts[n], vals[n]] = fe < fr ? [xe, fe] : [xr, fr];
    } else if (fr < vals[n - 1]) {
      [pts[n], vals[n]] = [xr, fr];
    } else {
      const xc = along(fr < vals[n] ? -0.5 : 0.5);
      const fc = f(xc);
      if (fc < Math.min(fr, vals[n])) [pts[n], vals[n]] = [xc, fc];
      else {
        for (let i = 1; i <= n; i++) {
          pts[i] = pts[i].map((v, k) => pts[0][k] + 0.5 * (v - pts[0][k]));
          vals[i] = f(pts[i]);
        }
      }
    }
  }
  const best = vals.indexOf(Math.min(...vals));
  return { x: pts[best], value: vals[best], iterations: iter };
}

/**
 * Points that belong to a shape for fitting: on it (by the model), or unmodeled points close to
 * it, but not on other shapes or the floor.
 */
function shapePoints(cloud, state, id, { tolerance = 0.03, margin = 0.03, cls = null, maxPoints = 1500 } = {}) {
  cls = cls || classify(cloud, state, { tolerance });
  const s = state.shapes.find((x) => x.id === id);
  const box = worldBox(state, s, margin);
  const idx = [];
  for (let i = 0; i < cloud.n; i++) {
    const l = cls.label[i];
    if (l === id) idx.push(i);
    else if (l === null && cloud.y[i] > 0.005 && box && box.has(pt(cloud, i))) idx.push(i);
    else if (l === 'floor' && cls.hitShape[i] === id) idx.push(i);
  }
  if (idx.length <= maxPoints) return idx;
  const out = [];
  const stride = idx.length / maxPoints;
  for (let k = 0; k < maxPoints; k++) out.push(idx[Math.floor(k * stride)]);
  return out;
}

/**
 * Fit a shape's parameters to the measured points (robust least squares of point-to-surface
 * distances, Huber loss). Returns { shape (new, normalized), before, after, params, values }.
 */
function fitShape(cloud, state, id, { params = null, tolerance = 0.03, margin = 0.03, huber = 0.005, rounds = 2 } = {}) {
  const shape = state.shapes.find((x) => x.id === id);
  if (!shape) throw Object.assign(new Error(`No shape with id "${id}"`), { status: 404 });
  let idx = shapePoints(cloud, state, id, { tolerance, margin });
  if (idx.length < 20) throw Object.assign(new Error(`Only ${idx.length} measured points near "${id}": scan with the shape lit and in the camera view, or move the shape closer to the real object first.`), { status: 422 });
  params = params && params.length ? params : defaultParams(shape);
  for (const p of params) if (typeof getPath(shape, p) !== 'number') throw Object.assign(new Error(`"${p}" is not a number on ${id}`), { status: 400 });
  const world = idx.map((i) => pt(cloud, i));

  let meshFn = null; // mesh shapes: the BVH is fixed, only scale / pose change
  const distances = (trial, pts) => {
    const w = trial.group ? { ...trial, ...worldTransform(state, trial) } : trial;
    const Rt = M.mat3T(M.rotationMatrix(w.rotation));
    let fn;
    let sc = null;
    if (trial.type === 'mesh' && !params.includes('scale')) {
      const m = MC.shapeMesh(trial); // pose changes only: the cached mesh stays valid
      if (!m) throw Object.assign(new Error(`Model "${trial.model}" is not loaded`), { status: 422 });
      if (!meshFn) meshFn = meshDistance(m);
      fn = meshFn;
    } else if (trial.type === 'mesh') {
      if (!meshFn) {
        const m = MC.shapeMesh({ ...trial, scale: { x: 1, y: 1, z: 1 } });
        if (!m) throw Object.assign(new Error(`Model "${trial.model}" is not loaded`), { status: 422 });
        meshFn = meshDistance(m);
      }
      sc = trial.scale;
      fn = meshFn;
    } else fn = surfaceDistance(trial);
    return pts.map((p) => {
      let q = M.mat3Vec(Rt, M.sub(p, w.position));
      if (sc) {
        // Anchor offsets scale with the model; distances are measured in unscaled model units.
        const k = (Math.abs(sc.x) + Math.abs(sc.y) + Math.abs(sc.z)) / 3 || 1;
        q = { x: q.x / sc.x, y: q.y / sc.y, z: q.z / sc.z };
        return fn(q) * k;
      }
      return fn(q);
    });
  };
  if (shape.type === 'mesh' && shape.anchor !== 'origin' && params.includes('scale')) {
    throw Object.assign(new Error('Fitting a mesh shape needs anchor "origin" (set anchor=origin and adjust the position first)'), { status: 400 });
  }
  const stat = (d) => {
    const n = d.length;
    const rms = Math.sqrt(d.reduce((a, x) => a + x * x, 0) / n);
    const med = quant(d, 0.5);
    return { points: n, rmsMm: r1(rms * 1000), medianMm: r1(med * 1000), p90Mm: r1(quant(d, 0.9) * 1000) };
  };
  const loss = (d) => d.reduce((a, x) => a + (x <= huber ? 0.5 * x * x : huber * (x - 0.5 * huber)), 0) / d.length;
  // Free space: measured points whose camera ray passes the shape's surroundings but that are not on
  // it (background, other objects). The model must not cover them: that is what stops a fit from
  // growing into areas the camera sees past the object.
  const cam = cloud.camera.position;
  const inSet = new Set(idx);
  const box = worldBox(state, shape, 0.05);
  const free = [];
  if (box) {
    for (let i = 0; i < cloud.n; i++) {
      if (inSet.has(i)) continue;
      const p = pt(cloud, i);
      const d = M.sub(p, cam);
      const L = M.len(d);
      if (segmentHitsBox(cam, d, box)) free.push({ origin: cam, dir: M.scale(d, 1 / L), L });
    }
  }
  const freeRays = free.length > 1500 ? free.filter((_, i) => i % Math.ceil(free.length / 1500) === 0) : free;
  const covered = (trial) => {
    if (!freeRays.length) return 0;
    let mesh;
    if (trial.type === 'mesh') mesh = MC.shapeMesh(trial);
    else {
      const g = G.buildMesh(trial.segments ? { ...trial, segments: Math.min(trial.segments, 24) } : trial); // coarse is enough here
      mesh = g && MC.prepare(g, true);
    }
    if (!mesh) return 0;
    const w = trial.group ? { ...trial, ...worldTransform(state, trial) } : trial;
    const Rt = M.mat3T(M.rotationMatrix(w.rotation));
    let n = 0;
    for (const r of freeRays) {
      const o = M.mat3Vec(Rt, M.sub(r.origin, w.position));
      const dd = M.mat3Vec(Rt, r.dir);
      const hit = MC.intersect(mesh, [o.x, o.y, o.z], [dd.x, dd.y, dd.z]);
      if (hit && hit.t < r.L - 0.01) n++;
    }
    return n;
  };
  const freeCost = huber * (0.01 - 0.5 * huber); // like a point 1 cm off
  const before = stat(distances(shape, world));
  const coveredBefore = covered(shape);
  let cur = JSON.parse(JSON.stringify(shape));
  let pts = world;
  let iterations = 0;
  for (let round = 0; round < rounds; round++) {
    const x0 = params.map((p) => getPath(cur, p));
    const steps = params.map((p, i) => stepFor(p, x0[i]));
    const make = (x) => {
      const t = JSON.parse(JSON.stringify(cur));
      params.forEach((p, i) => setPath(t, p, x[i]));
      return normalizeShape(t);
    };
    const f = (x) => {
      const t = make(x);
      // Keep sizes positive / profiles valid.
      for (let i = 0; i < params.length; i++) if (!params[i].startsWith('position') && !params[i].startsWith('rotation') && x[i] < 0) return 1e9;
      const d = distances(t, pts);
      return (loss(d) * d.length + covered(t) * freeCost) / (d.length + (freeRays.length ? Math.min(freeRays.length, d.length) : 0));
    };
    const res = nelderMead(f, x0, steps, { maxIter: 150 * params.length });
    iterations += res.iterations;
    cur = make(res.x);
    // Second round: drop points far from the fitted surface (background picked up by the margin).
    const d = distances(cur, world);
    const cut = Math.max(0.01, 3 * (quant(d, 0.5) || 0));
    pts = world.filter((_, i) => d[i] <= cut);
    if (pts.length < 20) break;
  }
  const after = { ...stat(distances(cur, pts)), coversBackground: covered(cur) };
  before.coversBackground = coveredBefore;
  const values = {};
  for (const p of params) values[p] = r4(getPath(cur, p));
  // Round the geometry to 0.1 mm / 0.01°.
  for (const p of params) setPath(cur, p, p.startsWith('rotation') ? Math.round(getPath(cur, p) * 100) / 100 : r4(getPath(cur, p)));
  return { shape: normalizeShape(cur), params, values, before, after: { ...after, usedPoints: pts.length }, iterations };
}

// ---------------------------------------------------------------------------------------------
// Mesh of the measured surface
// ---------------------------------------------------------------------------------------------

/**
 * Triangle mesh of the measured surface for a set of cloud points (indices), connected along the
 * webcam pixel grid. Neighbors further apart in depth than `jump` (m) are not connected (an edge).
 * smooth: rounds of averaging the depth along the camera rays with valid neighbors (noise).
 * Returns { mesh: { positions, uvs, indices }, origin } with positions relative to origin (centroid, world axes).
 */
function surfaceMesh(cloud, idx, { jump = 0.015, smooth = 2, minTriangles = 20 } = {}) {
  const cam = cloud.camera.position;
  const gw = Math.ceil(cloud.width / cloud.step);
  const grid = new Map(); // grid cell -> cloud index
  const cellOf = (i) => {
    const k = cloud.pix[i];
    const x = k % cloud.width;
    const y = (k - x) / cloud.width;
    return Math.round(y / cloud.step) * gw + Math.round(x / cloud.step);
  };
  for (const i of idx) grid.set(cellOf(i), i);
  // Depth along the camera ray, smoothed with neighbors that are on the same surface.
  const depth = new Map();
  const dirs = new Map();
  for (const [c, i] of grid) {
    const d = M.sub(pt(cloud, i), cam);
    const L = M.len(d);
    depth.set(c, L);
    dirs.set(c, M.scale(d, 1 / L));
  }
  const near = (c) => [c - 1, c + 1, c - gw, c + gw, c - gw - 1, c - gw + 1, c + gw - 1, c + gw + 1];
  // Fill single missing cells between two cells on the same surface (undecoded pixels).
  for (let round = 0; round < 2; round++) {
    const add = [];
    const cells = new Set();
    for (const c of depth.keys()) for (const o of near(c)) if (!depth.has(o)) cells.add(o);
    for (const c of cells) {
      for (const [a, b] of [[c - 1, c + 1], [c - gw, c + gw], [c - gw - 1, c + gw + 1], [c - gw + 1, c + gw - 1]]) {
        const La = depth.get(a);
        const Lb = depth.get(b);
        if (La === undefined || Lb === undefined || Math.abs(La - Lb) >= jump) continue;
        add.push([c, (La + Lb) / 2, M.norm(M.add(dirs.get(a), dirs.get(b)))]);
        break;
      }
    }
    for (const [c, L, d] of add) {
      depth.set(c, L);
      dirs.set(c, d);
    }
  }
  for (let r = 0; r < smooth; r++) {
    const next = new Map();
    for (const [c, L] of depth) {
      let s = L;
      let n = 1;
      for (const o of near(c)) {
        const Lo = depth.get(o);
        if (Lo !== undefined && Math.abs(Lo - L) < jump) {
          s += Lo;
          n++;
        }
      }
      next.set(c, s / n);
    }
    for (const [c, L] of next) depth.set(c, L);
  }
  const vid = new Map();
  const pos = [];
  for (const [c, L] of depth) {
    const p = M.add(cam, M.scale(dirs.get(c), L));
    vid.set(c, pos.length / 3);
    pos.push(p.x, p.y, p.z);
  }
  const tris = [];
  const ok = (a, b) => Math.abs(depth.get(a) - depth.get(b)) < jump;
  for (const c of depth.keys()) {
    const [a, b, d, e] = [c, c + 1, c + gw, c + gw + 1];
    if ((c % gw) + 1 >= gw) continue;
    // Grid y grows downwards in the image; wind towards the camera.
    if (depth.has(b) && depth.has(d) && ok(a, b) && ok(a, d) && ok(b, d)) tris.push(vid.get(a), vid.get(d), vid.get(b));
    if (depth.has(b) && depth.has(d) && depth.has(e) && ok(b, e) && ok(d, e) && ok(b, d)) tris.push(vid.get(b), vid.get(d), vid.get(e));
  }
  if (tris.length / 3 < minTriangles) return null;
  // Keep only used vertices; center on the centroid.
  const used = new Map();
  const P = [];
  const I = [];
  for (const v of tris) {
    if (!used.has(v)) {
      used.set(v, P.length / 3);
      P.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
    }
    I.push(used.get(v));
  }
  const n = P.length / 3;
  const o = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < n; i++) {
    o.x += P[i * 3] / n;
    o.y += P[i * 3 + 1] / n;
    o.z += P[i * 3 + 2] / n;
  }
  for (let i = 0; i < n; i++) {
    P[i * 3] -= o.x;
    P[i * 3 + 1] -= o.y;
    P[i * 3 + 2] -= o.z;
  }
  return { mesh: { positions: Float32Array.from(P), uvs: null, indices: Uint32Array.from(I) }, origin: { x: r6(o.x), y: r6(o.y), z: r6(o.z) } };
}

/** Indices of the cloud points inside a webcam pixel rectangle { x, y, width, height }. */
function pointsInRect(cloud, r) {
  const out = [];
  for (let i = 0; i < cloud.n; i++) {
    const k = cloud.pix[i];
    const x = k % cloud.width;
    const y = (k - x) / cloud.width;
    if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) out.push(i);
  }
  return out;
}

module.exports = { fitLatheProfile, rayMeet, triangulate, classify, deviation, deviationImage, toPLY, surfaceDistance, meshDistance, fitShape, defaultParams, shapePoints, surfaceMesh, pointsInRect, nelderMead };
