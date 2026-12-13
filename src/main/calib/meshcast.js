'use strict';
// Triangle meshes for calibration: ray casting with a bounding volume hierarchy, distance to the
// nearest feature edge (crease, border or face boundary), and silhouette edges for wireframes.
// Shapes are meshed by src/shared/geometry.js; imported models are read through a model source
// that main.js connects to the media folder.

const fs = require('fs');
const path = require('path');
const G = require('../../shared/geometry');

const CREASE_DEG = 30;
const EDGE_CELL = 0.03; // m, cell size of the edge lookup grid
const EDGE_RINGS = 4; // edge distances are exact up to EDGE_RINGS * EDGE_CELL; larger ones are reported as that
const EDGE_MAX = EDGE_RINGS * EDGE_CELL;

let modelSource = { dir: null };
const modelCache = new Map(); // name -> { mtime, data }
const meshCache = new Map(); // key -> prepared mesh

/** Where model files (OBJ/STL/PLY/GLB) are read from: { dir } (the media folder). */
function setModelDir(dir) {
  modelSource = { dir };
  modelCache.clear();
  meshCache.clear();
}

/** Parsed model data for a file in the model folder, or null (missing / unreadable). */
function loadModel(name) {
  if (!name || !modelSource.dir) return null;
  const file = path.join(modelSource.dir, path.basename(name));
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const c = modelCache.get(name);
  if (c && c.mtime === st.mtimeMs) return c;
  let data = null;
  let error = null;
  try {
    data = G.parseModel(name, fs.readFileSync(file));
  } catch (err) {
    error = err.message;
  }
  const entry = { mtime: st.mtimeMs, data, error };
  modelCache.set(name, entry);
  return entry;
}

function modelInfo(name) {
  const e = loadModel(name);
  if (!e) return { name, error: 'file not found' };
  if (e.error) return { name, error: e.error };
  const P = e.data.positions;
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) {
    mn[i % 3] = Math.min(mn[i % 3], P[i]);
    mx[i % 3] = Math.max(mx[i % 3], P[i]);
  }
  const r = (v) => Math.round(v * 1e5) / 1e5;
  return {
    name,
    vertices: P.length / 3,
    triangles: e.data.indices.length / 3,
    uvs: !!e.data.uvs,
    bounds: { min: { x: r(mn[0]), y: r(mn[1]), z: r(mn[2]) }, max: { x: r(mx[0]), y: r(mx[1]), z: r(mx[2]) } },
    size: { x: r(mx[0] - mn[0]), y: r(mx[1] - mn[1]), z: r(mx[2] - mn[2]) },
  };
}

const GEOMETRY_KEYS = ['type', 'size', 'radius', 'radiusTop', 'height', 'segments', 'bevel', 'profile', 'outline', 'depth', 'model', 'scale', 'anchor', 'deform', 'bend', 'bendAxis'];

/** Is this shape cast analytically in model.js (exact and fast) rather than as a mesh? */
function isAnalytic(s) {
  if (G.deformActive(s)) return false; // reshaped: cast against its mesh
  return (s.type === 'cuboid' && !(s.bevel > 0)) || s.type === 'panel' || (s.type === 'cylinder' && (s.radiusTop === undefined || s.radiusTop === s.radius));
}

/** The prepared mesh of a shape (local coordinates), cached by its geometry. null if not available. */
function shapeMesh(s) {
  const geo = {};
  for (const k of GEOMETRY_KEYS) if (s[k] !== undefined) geo[k] = s[k];
  let model = null;
  if (s.type === 'mesh') {
    model = loadModel(s.model);
    if (!model || !model.data) return null;
    geo.mtime = model.mtime;
  }
  const key = JSON.stringify(geo);
  if (meshCache.has(key)) {
    const m = meshCache.get(key);
    meshCache.delete(key);
    meshCache.set(key, m); // LRU order
    return m;
  }
  const mesh = G.buildMesh(s, model && model.data);
  if (!mesh || !mesh.indices.length) return null;
  const prepared = prepare(mesh);
  meshCache.set(key, prepared);
  while (meshCache.size > 64) meshCache.delete(meshCache.keys().next().value);
  return prepared;
}

// ---------------------------------------------------------------------------------------------
function prepare(mesh, light = false) {
  const P = mesh.positions;
  const I = mesh.indices;
  const nt = I.length / 3;
  const faceOf = new Array(nt);
  for (const g of mesh.groups) for (let k = g.start / 3; k < (g.start + g.count) / 3; k++) faceOf[k] = g.face;
  const normals = new Float64Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const [a, b, c] = [I[t * 3] * 3, I[t * 3 + 1] * 3, I[t * 3 + 2] * 3];
    const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const L = Math.hypot(...n) || 1;
    normals.set([n[0] / L, n[1] / L, n[2] / L], t * 3);
  }
  const m = { mesh, positions: P, indices: I, faceOf, normals, triangles: nt };
  m.bvh = buildBVH(m);
  if (!light) buildEdges(m);
  return m;
}

// ---------- BVH ----------
function buildBVH(m) {
  const { positions: P, indices: I, triangles: nt } = m;
  const order = new Uint32Array(nt).map((_, i) => i);
  const cen = new Float64Array(nt * 3);
  const tb = new Float64Array(nt * 6);
  for (let t = 0; t < nt; t++) {
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 3; k++) {
      const v = I[t * 3 + k] * 3;
      for (let a = 0; a < 3; a++) {
        mn[a] = Math.min(mn[a], P[v + a]);
        mx[a] = Math.max(mx[a], P[v + a]);
      }
    }
    for (let a = 0; a < 3; a++) {
      tb[t * 6 + a] = mn[a];
      tb[t * 6 + 3 + a] = mx[a];
      cen[t * 3 + a] = (mn[a] + mx[a]) / 2;
    }
  }
  const nodes = []; // { min, max, left, right, start, count }
  const build = (start, end) => {
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) {
      const t = order[i];
      for (let a = 0; a < 3; a++) {
        mn[a] = Math.min(mn[a], tb[t * 6 + a]);
        mx[a] = Math.max(mx[a], tb[t * 6 + 3 + a]);
      }
    }
    const node = { min: mn, max: mx, left: -1, right: -1, start, count: end - start };
    const id = nodes.push(node) - 1;
    if (end - start <= 4) return id;
    const ext = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
    const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
    const sub = Array.from(order.subarray(start, end)).sort((p, q) => cen[p * 3 + axis] - cen[q * 3 + axis]);
    order.set(sub, start);
    const mid = (start + end) >> 1;
    node.left = build(start, mid);
    node.right = build(mid, end);
    node.count = 0;
    return id;
  };
  build(0, nt);
  return { nodes, order };
}

function hitAABB(node, o, inv, tmax) {
  let t0 = 0;
  let t1 = tmax;
  for (let a = 0; a < 3; a++) {
    let ta = (node.min[a] - o[a]) * inv[a];
    let tb = (node.max[a] - o[a]) * inv[a];
    if (ta > tb) [ta, tb] = [tb, ta];
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return false;
  }
  return true;
}

/** Nearest hit of a ray (local coordinates, arrays) with the mesh: { t, tri } or null. Both sides count. */
function intersect(m, o, d) {
  const { positions: P, indices: I } = m;
  const { nodes, order } = m.bvh;
  const inv = [1 / d[0], 1 / d[1], 1 / d[2]];
  let best = Infinity;
  let bestTri = -1;
  const stack = [0];
  while (stack.length) {
    const node = nodes[stack.pop()];
    if (!hitAABB(node, o, inv, best)) continue;
    if (node.left < 0) {
      for (let i = node.start; i < node.start + node.count; i++) {
        const t = order[i];
        const a = I[t * 3] * 3;
        const b = I[t * 3 + 1] * 3;
        const c = I[t * 3 + 2] * 3;
        const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
        const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
        const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-14) continue;
        const id = 1 / det;
        const sx = o[0] - P[a], sy = o[1] - P[a + 1], sz = o[2] - P[a + 2];
        const u = (sx * px + sy * py + sz * pz) * id;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (d[0] * qx + d[1] * qy + d[2] * qz) * id;
        if (v < 0 || u + v > 1) continue;
        const tt = (e2x * qx + e2y * qy + e2z * qz) * id;
        if (tt > 1e-9 && tt < best) {
          best = tt;
          bestTri = t;
        }
      }
    } else {
      stack.push(node.left, node.right);
    }
  }
  return bestTri < 0 ? null : { t: best, tri: bestTri };
}

// ---------- edges ----------
function weld(m) {
  const P = m.positions;
  const ids = new Uint32Array(P.length / 3);
  const map = new Map();
  for (let i = 0; i < ids.length; i++) {
    const key = `${Math.round(P[i * 3] * 1e5)},${Math.round(P[i * 3 + 1] * 1e5)},${Math.round(P[i * 3 + 2] * 1e5)}`;
    let id = map.get(key);
    if (id === undefined) map.set(key, (id = i));
    ids[i] = id;
  }
  return ids;
}

function buildEdges(m) {
  const { indices: I, normals: N, faceOf, triangles: nt } = m;
  const w = weld(m);
  const edges = new Map(); // "a,b" (welded ids) -> [tri, ...]
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const a = w[I[t * 3 + k]];
      const b = w[I[t * 3 + ((k + 1) % 3)]];
      if (a === b) continue;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const list = edges.get(key);
      if (list) list.push(t);
      else edges.set(key, [t]);
    }
  }
  const cosLimit = Math.cos((CREASE_DEG * Math.PI) / 180);
  const feature = [];
  const pairs = [];
  for (const [key, tris] of edges) {
    const [a, b] = key.split(',').map(Number);
    if (tris.length === 2) {
      const [t1, t2] = tris;
      const c = N[t1 * 3] * N[t2 * 3] + N[t1 * 3 + 1] * N[t2 * 3 + 1] + N[t1 * 3 + 2] * N[t2 * 3 + 2];
      pairs.push(a, b, t1, t2);
      if (c >= cosLimit && faceOf[t1] === faceOf[t2]) continue;
    }
    feature.push(a, b);
  }
  m.featureEdges = Uint32Array.from(feature);
  m.edgePairs = Uint32Array.from(pairs);
  // Spatial hash of feature edges for edge distances.
  const P = m.positions;
  const grid = new Map();
  for (let e = 0; e < feature.length; e += 2) {
    const a = feature[e] * 3;
    const b = feature[e + 1] * 3;
    const L = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
    const steps = Math.max(1, Math.ceil(L / (EDGE_CELL / 2)));
    const seen = new Set();
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const key = [0, 1, 2].map((k) => Math.floor((P[a + k] + (P[b + k] - P[a + k]) * f) / EDGE_CELL)).join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(e);
    }
  }
  m.edgeGrid = grid;
}

/** Distance (m) from a local point to the nearest feature edge, capped at EDGE_MAX. */
function edgeDistance(m, p) {
  const P = m.positions;
  const F = m.featureEdges;
  const c = p.map((v) => Math.floor(v / EDGE_CELL));
  let best = EDGE_MAX;
  const done = new Set();
  const check = (key) => {
    const list = m.edgeGrid.get(key);
    if (!list) return;
    for (const e of list) {
      if (done.has(e)) continue;
      done.add(e);
      const a = F[e] * 3;
      const b = F[e + 1] * 3;
      const ab = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
      const ap = [p[0] - P[a], p[1] - P[a + 1], p[2] - P[a + 2]];
      const L2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] || 1;
      const f = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L2));
      const d = Math.hypot(ap[0] - ab[0] * f, ap[1] - ab[1] * f, ap[2] - ab[2] * f);
      if (d < best) best = d;
    }
  };
  // Shells of cells around the point; an edge in shell R+1 is at least R cells away.
  for (let R = 0; R <= EDGE_RINGS; R++) {
    for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) for (let k = -R; k <= R; k++) {
      if (Math.max(Math.abs(i), Math.abs(j), Math.abs(k)) !== R) continue;
      check(`${c[0] + i},${c[1] + j},${c[2] + k}`);
    }
    if (best <= R * EDGE_CELL) break;
  }
  return best;
}

/**
 * Local ray hit with a shape's mesh: { t, n (normal facing the ray, {x,y,z}), face, edge } or null.
 * o, d: {x,y,z} in the shape's local coordinates.
 */
function hitMesh(m, o, d) {
  const O = [o.x, o.y, o.z];
  const D = [d.x, d.y, d.z];
  const hit = intersect(m, O, D);
  if (!hit) return null;
  const N = m.normals;
  let n = { x: N[hit.tri * 3], y: N[hit.tri * 3 + 1], z: N[hit.tri * 3 + 2] };
  if (n.x * d.x + n.y * d.y + n.z * d.z > 0) n = { x: -n.x, y: -n.y, z: -n.z };
  const p = [O[0] + D[0] * hit.t, O[1] + D[1] * hit.t, O[2] + D[2] * hit.t];
  return { t: hit.t, n, face: m.faceOf[hit.tri], edge: edgeDistance(m, p) };
}

/** Feature edges plus, seen from `eye` (local coordinates, optional), the silhouette edges. */
function wireEdges(m, eye = null, max = 20000) {
  const P = m.positions;
  const out = [];
  const pt = (i) => ({ x: P[i * 3], y: P[i * 3 + 1], z: P[i * 3 + 2] });
  const F = m.featureEdges;
  for (let e = 0; e < F.length && out.length < max; e += 2) out.push([pt(F[e]), pt(F[e + 1])]);
  if (eye) {
    const E = m.edgePairs;
    const N = m.normals;
    const I = m.indices;
    const facing = (t) => {
      const v = I[t * 3] * 3;
      return N[t * 3] * (eye.x - P[v]) + N[t * 3 + 1] * (eye.y - P[v + 1]) + N[t * 3 + 2] * (eye.z - P[v + 2]) > 0;
    };
    for (let e = 0; e < E.length && out.length < max; e += 4) if (facing(E[e + 2]) !== facing(E[e + 3])) out.push([pt(E[e]), pt(E[e + 1])]);
  }
  return out;
}

/** Vertices of the mesh with the smallest / largest coordinate along each local axis. */
function extremes(m) {
  const P = m.positions;
  const out = {};
  for (const [k, a] of [['x', 0], ['y', 1], ['z', 2]]) {
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < P.length / 3; i++) {
      if (P[i * 3 + a] < P[lo * 3 + a]) lo = i;
      if (P[i * 3 + a] > P[hi * 3 + a]) hi = i;
    }
    out[`min-${k}`] = { x: P[lo * 3], y: P[lo * 3 + 1], z: P[lo * 3 + 2] };
    out[`max-${k}`] = { x: P[hi * 3], y: P[hi * 3 + 1], z: P[hi * 3 + 2] };
  }
  return out;
}

module.exports = { prepare, setModelDir, loadModel, modelInfo, shapeMesh, isAnalytic, hitMesh, wireEdges, extremes, edgeDistance, intersect, EDGE_MAX };
