'use strict';
// The modeled scene as geometry for calibration: named landmark points (shape corners) and
// ray casting against the shapes (plus the floor y = 0).

const { rotationMatrix, mat3Vec, mat3T, sub, add, scale, dot, prepared, project } = require('./math');
const { worldShapes } = require('../state');
const MC = require('./meshcast');
const G = require('../../shared/geometry');

function toWorld(shape, local) {
  if (shape._deformBox) {
    const [x, y, z] = G.deformPoint(shape.deform, shape._deformBox, [local.x, local.y, local.z]);
    local = { x, y, z };
  }
  return add(mat3Vec(rotationMatrix(shape.rotation), local), shape.position);
}

/**
 * Named points on the model that are easy to find in a webcam image.
 * Cuboid corners: "<id>:<top|bottom>-<front|back>-<left|right>" (front = +Z side of the shape, left = -X).
 * Cylinders: "<id>:<top|bottom>-<center|front|back|left|right>" (rim points in the shape's own axes).
 */
function landmarkPoints(state) {
  const out = [];
  for (const s0 of worldShapes(state)) {
    if (!s0.visible) continue;
    // Reshaped shapes: the same named points, moved with the shape's corners.
    const box = G.deformActive(s0) ? G.restCage(s0, s0.type === 'mesh' ? (MC.loadModel(s0.model) || {}).data : null) : null;
    const s = box ? { ...s0, _deformBox: box } : s0;
    if (s.type === 'panel') {
      for (const y of [1, -1]) for (const x of [-1, 1]) {
        out.push({ name: `${s.id}:${y > 0 ? 'top' : 'bottom'}-${x > 0 ? 'right' : 'left'}`, shape: s.id, world: toWorld(s, { x: (x * s.size.x) / 2, y: (y * s.size.y) / 2, z: 0 }) });
      }
    } else if (s.type === 'cuboid') {
      for (const y of [1, -1]) for (const z of [1, -1]) for (const x of [-1, 1]) {
        const name = `${s.id}:${y > 0 ? 'top' : 'bottom'}-${z > 0 ? 'front' : 'back'}-${x > 0 ? 'right' : 'left'}`;
        out.push({ name, shape: s.id, world: toWorld(s, { x: (x * s.size.x) / 2, y: (y * s.size.y) / 2, z: (z * s.size.z) / 2 }) });
      }
    } else if (s.type === 'cylinder') {
      for (const y of [1, -1]) {
        const cap = y > 0 ? 'top' : 'bottom';
        const h = (y * s.height) / 2;
        const r = y > 0 ? s.radiusTop ?? s.radius : s.radius;
        const pts = r > 0 ? { center: [0, 0], front: [0, r], back: [0, -r], left: [-r, 0], right: [r, 0] } : { center: [0, 0] };
        for (const [k, [x, z]] of Object.entries(pts)) out.push({ name: `${s.id}:${cap}-${k}`, shape: s.id, world: toWorld(s, { x, y: h, z }) });
      }
    } else if (s.type === 'sphere') {
      const r = s.radius;
      const pts = { top: [0, r, 0], bottom: [0, -r, 0], front: [0, 0, r], back: [0, 0, -r], left: [-r, 0, 0], right: [r, 0, 0] };
      for (const [k, [x, y, z]] of Object.entries(pts)) out.push({ name: `${s.id}:${k}`, shape: s.id, world: toWorld(s, { x, y, z }) });
    } else if (s.type === 'wedge') {
      const [x, y, z] = [s.size.x / 2, s.size.y / 2, s.size.z / 2];
      for (const sx of [-1, 1]) {
        const lr = sx > 0 ? 'right' : 'left';
        out.push({ name: `${s.id}:bottom-front-${lr}`, shape: s.id, world: toWorld(s, { x: sx * x, y: -y, z }) });
        out.push({ name: `${s.id}:bottom-back-${lr}`, shape: s.id, world: toWorld(s, { x: sx * x, y: -y, z: -z }) });
        out.push({ name: `${s.id}:top-back-${lr}`, shape: s.id, world: toWorld(s, { x: sx * x, y, z: -z }) });
      }
    } else if (s.type === 'lathe') {
      // Rim points of every profile point: "<id>:p<i>-<front|back|left|right>", centers on the axis.
      const P = s.profile;
      out.push({ name: `${s.id}:bottom-center`, shape: s.id, world: toWorld(s, { x: 0, y: P[0][1], z: 0 }) });
      out.push({ name: `${s.id}:top-center`, shape: s.id, world: toWorld(s, { x: 0, y: P[P.length - 1][1], z: 0 }) });
      const step = Math.max(1, Math.ceil(P.length / 24));
      P.forEach(([r, y], i) => {
        if (r <= 0 || (i % step && i !== P.length - 1)) return;
        for (const [k, x, z] of [['front', 0, r], ['back', 0, -r], ['left', -r, 0], ['right', r, 0]]) out.push({ name: `${s.id}:p${i}-${k}`, shape: s.id, world: toWorld(s, { x, y, z }) });
      });
    } else if (s.type === 'extrusion') {
      // Outline corners on both sides: "<id>:<front|back>-<i>" (i = index in the outline).
      const O = s.outline;
      const n = O.length;
      O.forEach(([x, y], i) => {
        if (n > 24) {
          const [ax, ay] = O[(i + n - 1) % n];
          const [bx, by] = O[(i + 1) % n];
          const a1 = Math.atan2(y - ay, x - ax);
          const a2 = Math.atan2(by - y, bx - x);
          let turn = Math.abs(a2 - a1);
          if (turn > Math.PI) turn = 2 * Math.PI - turn;
          if (turn < (30 * Math.PI) / 180) return; // only real corners of long, smooth outlines
        }
        out.push({ name: `${s.id}:front-${i}`, shape: s.id, world: toWorld(s, { x, y, z: s.depth / 2 }) });
        out.push({ name: `${s.id}:back-${i}`, shape: s.id, world: toWorld(s, { x, y, z: -s.depth / 2 }) });
      });
    } else if (s.type === 'polygon') {
      // Vertices: "<id>:v<i>" (i = index in the outline).
      s.outline.forEach(([x, y], i) => out.push({ name: `${s.id}:v${i}`, shape: s.id, world: toWorld(s, { x, y, z: 0 }) }));
    } else if (s.type === 'curved') {
      // The four corners (the bend leaves them in place) and the bent middle: "<id>:bend".
      for (const y of [1, -1]) for (const x of [-1, 1]) {
        out.push({ name: `${s.id}:${y > 0 ? 'top' : 'bottom'}-${x > 0 ? 'right' : 'left'}`, shape: s.id, world: toWorld(s, { x: (x * s.size.x) / 2, y: (y * s.size.y) / 2, z: 0 }) });
      }
      out.push({ name: `${s.id}:bend`, shape: s.id, world: toWorld(s, s.bend) });
    } else if (s.type === 'mesh') {
      // Extreme vertices along the shape's own axes: "<id>:<min|max>-<x|y|z>".
      const m = MC.shapeMesh(s);
      if (m) for (const [k, p] of Object.entries(MC.extremes(m))) out.push({ name: `${s.id}:${k}`, shape: s.id, world: toWorld(s0, p) });
    }
    // Named points of any shape (shape.points), in its own coordinates.
    for (const [k, p] of Object.entries(s.points || {})) out.push({ name: `${s.id}:${k}`, shape: s.id, world: toWorld(s, p) });
  }
  return out;
}

/**
 * Straight edges of the model (for drawing wireframes into debug images). Cylinders get their rims.
 * Other shapes get their creases and borders and, when `view` is given, their silhouette as seen
 * from it (curved surfaces have no other edges).
 */
function modelEdges(state, view = null) {
  const edges = [];
  for (const s of worldShapes(state)) {
    if (!s.visible) continue;
    if (!MC.isAnalytic(s)) {
      const m = MC.shapeMesh(s);
      if (!m) continue;
      const Rt = mat3T(rotationMatrix(s.rotation));
      const eye = view ? mat3Vec(Rt, sub(view.position, s.position)) : null;
      for (const [a, b] of MC.wireEdges(m, eye)) edges.push([toWorld(s, a), toWorld(s, b)]);
    } else if (s.type === 'panel') {
      const c = (x, y) => toWorld(s, { x: (x * s.size.x) / 2, y: (y * s.size.y) / 2, z: 0 });
      edges.push([c(-1, -1), c(1, -1)], [c(1, -1), c(1, 1)], [c(1, 1), c(-1, 1)], [c(-1, 1), c(-1, -1)]);
    } else if (s.type === 'cuboid') {
      const c = (x, y, z) => toWorld(s, { x: (x * s.size.x) / 2, y: (y * s.size.y) / 2, z: (z * s.size.z) / 2 });
      for (const a of [-1, 1]) for (const b of [-1, 1]) {
        edges.push([c(-1, a, b), c(1, a, b)], [c(a, -1, b), c(a, 1, b)], [c(a, b, -1), c(a, b, 1)]);
      }
    } else {
      const N = 48;
      for (const y of [1, -1]) {
        for (let i = 0; i < N; i++) {
          const p = (k) => toWorld(s, { x: s.radius * Math.sin((2 * Math.PI * k) / N), y: (y * s.height) / 2, z: s.radius * Math.cos((2 * Math.PI * k) / N) });
          edges.push([p(i), p(i + 1)]);
        }
      }
    }
  }
  return edges;
}

/**
 * Cast a ray against the visible shapes and (optionally) the floor plane y = 0 and extra planes.
 * Returns the nearest hit { t, point, normal, surface, edgeDistance } or null.
 * edgeDistance: distance (m) from the hit to the border of the face it hit (Infinity for planes).
 */
function raycast(state, origin, dir, { floor = true, floorExtent = 1.0, planes = [] } = {}) {
  let best = null;
  const consider = (hit) => {
    if (hit && hit.t > 1e-6 && (!best || hit.t < best.t)) best = hit;
  };
  const shapes = worldShapes(state);
  for (const s of shapes) {
    if (!s.visible) continue;
    const R = rotationMatrix(s.rotation);
    const Rt = mat3T(R);
    const o = mat3Vec(Rt, sub(origin, s.position));
    const d = mat3Vec(Rt, dir);
    let local;
    if (MC.isAnalytic(s)) local = s.type === 'cuboid' ? hitBox(o, d, s) : s.type === 'panel' ? hitPanel(o, d, s) : hitCylinder(o, d, s);
    else {
      const m = MC.shapeMesh(s);
      local = m ? MC.hitMesh(m, o, d) : null;
    }
    if (local) {
      consider({
        t: local.t,
        point: add(origin, scale(dir, local.t)),
        normal: mat3Vec(R, local.n),
        surface: `${s.id}:${local.face}`,
        shape: s.id,
        edgeDistance: local.edge,
      });
    }
  }
  const allPlanes = planes.slice();
  if (floor) {
    // The floor around the shapes (their footprint + floorExtent).
    let [x0, x1, z0, z1] = [-floorExtent, floorExtent, -floorExtent, floorExtent];
    if (shapes.length) {
      const xs = shapes.map((s) => s.position.x);
      const zs = shapes.map((s) => s.position.z);
      [x0, x1, z0, z1] = [Math.min(...xs) - floorExtent, Math.max(...xs) + floorExtent, Math.min(...zs) - floorExtent, Math.max(...zs) + floorExtent];
    }
    allPlanes.push({ name: 'floor', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 }, bounds: (p) => p.x >= x0 && p.x <= x1 && p.z >= z0 && p.z <= z1 });
  }
  for (const pl of allPlanes) {
    const den = dot(dir, pl.normal);
    if (Math.abs(den) < 1e-9) continue;
    const t = dot(sub(pl.point, origin), pl.normal) / den;
    if (t <= 0) continue;
    const point = add(origin, scale(dir, t));
    if (pl.bounds && !pl.bounds(point)) continue;
    consider({ t, point, normal: den < 0 ? pl.normal : scale(pl.normal, -1), surface: pl.name, shape: null, edgeDistance: Infinity });
  }
  return best;
}

function hitBox(o, d, s) {
  const h = [s.size.x / 2, s.size.y / 2, s.size.z / 2];
  const O = [o.x, o.y, o.z];
  const D = [d.x, d.y, d.z];
  let tn = -Infinity;
  let tf = Infinity;
  let axis = -1;
  let sign = 0;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(D[i]) < 1e-12) {
      if (O[i] < -h[i] || O[i] > h[i]) return null;
      continue;
    }
    let t1 = (-h[i] - O[i]) / D[i];
    let t2 = (h[i] - O[i]) / D[i];
    let sg = -1;
    if (t1 > t2) {
      [t1, t2] = [t2, t1];
      sg = 1;
    }
    if (t1 > tn) {
      tn = t1;
      axis = i;
      sign = sg;
    }
    tf = Math.min(tf, t2);
    if (tn > tf) return null;
  }
  if (axis < 0 || tn <= 0) return null; // inside the box or no entry face
  const p = O.map((x, i) => x + D[i] * tn);
  const faces = [['left', 'right'], ['bottom', 'top'], ['back', 'front']];
  const n = [0, 0, 0];
  n[axis] = sign;
  let edge = Infinity;
  for (let i = 0; i < 3; i++) if (i !== axis) edge = Math.min(edge, h[i] - Math.abs(p[i]));
  return { t: tn, n: { x: n[0], y: n[1], z: n[2] }, face: faces[axis][sign > 0 ? 1 : 0], edge };
}

function hitPanel(o, d, s) {
  if (Math.abs(d.z) < 1e-12) return null;
  const t = -o.z / d.z;
  if (t <= 0) return null;
  const x = o.x + d.x * t;
  const y = o.y + d.y * t;
  const hx = s.size.x / 2;
  const hy = s.size.y / 2;
  if (Math.abs(x) > hx || Math.abs(y) > hy) return null;
  return { t, n: { x: 0, y: 0, z: d.z < 0 ? 1 : -1 }, face: 'front', edge: Math.min(hx - Math.abs(x), hy - Math.abs(y)) };
}

function hitCylinder(o, d, s) {
  const r = s.radius;
  const hh = s.height / 2;
  let best = null;
  // Side
  const a = d.x * d.x + d.z * d.z;
  if (a > 1e-12) {
    const b = 2 * (o.x * d.x + o.z * d.z);
    const c = o.x * o.x + o.z * o.z - r * r;
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / (2 * a);
      const y = o.y + d.y * t;
      if (t > 0 && Math.abs(y) <= hh) {
        const px = o.x + d.x * t;
        const pz = o.z + d.z * t;
        best = { t, n: { x: px / r, y: 0, z: pz / r }, face: 'side', edge: hh - Math.abs(y) };
      }
    }
  }
  // Caps
  if (Math.abs(d.y) > 1e-12) {
    for (const sgn of [1, -1]) {
      const t = (sgn * hh - o.y) / d.y;
      if (t <= 0 || (best && t >= best.t)) continue;
      if (Math.sign(d.y) === sgn) continue; // must hit the cap from outside
      const px = o.x + d.x * t;
      const pz = o.z + d.z * t;
      const rr = Math.hypot(px, pz);
      if (rr <= r) best = { t, n: { x: 0, y: sgn, z: 0 }, face: sgn > 0 ? 'top' : 'bottom', edge: r - rr };
    }
  }
  return best;
}

/** Is the straight path from `from` to `point` blocked by a shape? (shadows) */
function occluded(state, from, point, opts) {
  const d = sub(point, from);
  const L = Math.hypot(d.x, d.y, d.z);
  const hit = raycast(state, from, scale(d, 1 / L), opts);
  return !!hit && hit.t < L - 1e-4;
}

/** Project every landmark through a view (for overlays and listings). */
function projectLandmarks(state, view) {
  const v = prepared(view);
  return landmarkPoints(state).map((l) => ({ ...l, pixel: project(v, l.world) }));
}

module.exports = { landmarkPoints, modelEdges, raycast, occluded, projectLandmarks };
