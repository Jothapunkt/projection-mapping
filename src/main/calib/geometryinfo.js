'use strict';
// Numbers about a shape's geometry for agents and the CLI: triangle count, face areas, bounds.

const G = require('../../shared/geometry');
const MC = require('./meshcast');
const { rotationMatrix, mat3Vec, add } = require('./math');
const { worldShapes, httpError } = require('../state');

const r5 = (v) => Math.round(v * 1e5) / 1e5;
const vec = (a) => ({ x: r5(a[0]), y: r5(a[1]), z: r5(a[2]) });

function shapeGeometry(state, id) {
  const s = worldShapes(state).find((x) => x.id === id);
  if (!s) throw httpError(404, `No shape with id "${id}"`);
  let mesh = null;
  if (s.type === 'mesh') {
    const m = MC.shapeMesh(s);
    if (!m) return { id, type: s.type, model: MC.modelInfo(s.model), error: 'model not loaded' };
    mesh = m.mesh;
  } else mesh = G.buildMesh(s);
  const P = mesh.positions;
  const I = mesh.indices;
  const R = rotationMatrix(s.rotation);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const wlo = [Infinity, Infinity, Infinity];
  const whi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) {
    const w = add(mat3Vec(R, { x: P[i], y: P[i + 1], z: P[i + 2] }), s.position);
    [P[i], P[i + 1], P[i + 2]].forEach((v, k) => ((lo[k] = Math.min(lo[k], v)), (hi[k] = Math.max(hi[k], v))));
    [w.x, w.y, w.z].forEach((v, k) => ((wlo[k] = Math.min(wlo[k], v)), (whi[k] = Math.max(whi[k], v))));
  }
  const faces = {};
  for (const g of mesh.groups) {
    let area = 0;
    for (let k = g.start; k < g.start + g.count; k += 3) {
      const [a, b, c] = [I[k] * 3, I[k + 1] * 3, I[k + 2] * 3];
      const e1 = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
      const e2 = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      area += Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2;
    }
    faces[g.face] = { triangles: g.count / 3, areaM2: Math.round(area * 1e6) / 1e6, aspect: Math.round(G.faceAspect(mesh, g.face) * 1000) / 1000 };
  }
  const out = {
    id,
    type: s.type,
    triangles: I.length / 3,
    faces,
    localBounds: { min: vec(lo), max: vec(hi), size: vec(hi.map((v, k) => v - lo[k])) },
    worldBounds: { min: vec(wlo), max: vec(whi), size: vec(whi.map((v, k) => v - wlo[k])) },
  };
  if (s.type === 'mesh') out.model = MC.modelInfo(s.model);
  return out;
}

module.exports = { shapeGeometry };
