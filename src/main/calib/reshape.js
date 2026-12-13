'use strict';
// Reshape (shape.deform) for the API and CLI: the 8 corners of a shape's bounding box, where they
// are in the world and on the projector, and moving them in meters or in projector pixels.
// The same dots are dragged in the config window's views and on the projector (renderer side).

const G = require('../../shared/geometry');
const MC = require('./meshcast');
const M = require('./math');
const { worldShapes, httpError } = require('../state');

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const r2 = (v) => Math.round(v * 100) / 100;

function shapeInfo(state, id) {
  const s = worldShapes(state).find((x) => x.id === id);
  if (!s) throw httpError(404, `No shape with id "${id}"`);
  const model = s.type === 'mesh' ? MC.loadModel(s.model) : null;
  const rest = G.restCage(s, model && model.data);
  if (!rest) throw httpError(409, `Shape "${id}" has no geometry yet${s.type === 'mesh' ? ' (model not loaded)' : ''}`);
  const R = M.rotationMatrix(s.rotation);
  const moved = s.deform ? s.deform.corners : Array.from({ length: 8 }, () => [0, 0, 0]);
  const local = rest.corners.map((c, k) => [0, 1, 2].map((i) => c[i] + moved[k][i]));
  const toWorld = (p) => M.add(M.mat3Vec(R, { x: p[0], y: p[1], z: p[2] }), s.position);
  const toLocal = (w) => {
    const q = M.mat3Vec(M.mat3T(R), M.sub(w, s.position));
    return [q.x, q.y, q.z];
  };
  return { s, rest, moved, local, toWorld, toLocal };
}

/**
 * Corners selected by a name: an index 0..7, a full name ("top-front-left"), or part of one ("top" =
 * the 4 top corners, "front-left" = 2). Words: top/bottom, front/back, left/right, in any order.
 */
function pickCorners(sel) {
  if (sel === 'all' || sel === '*') return [0, 1, 2, 3, 4, 5, 6, 7];
  if (/^[0-7]$/.test(String(sel))) return [Number(sel)];
  const words = String(sel).toLowerCase().split(/[-_ ,]+/).filter(Boolean);
  const bits = { left: [1, 0], right: [1, 1], bottom: [2, 0], top: [2, 2], back: [4, 0], front: [4, 4] };
  for (const w of words) if (!bits[w]) throw httpError(400, `Unknown corner "${sel}": use top/bottom, front/back, left/right (e.g. top-front-left), an index 0-7 or all`);
  const out = [];
  for (let k = 0; k < 8; k++) if (words.every((w) => (k & bits[w][0]) === bits[w][1])) out.push(k);
  return out;
}

/** The cage of a shape: rest and moved corners, world positions and projector pixels. */
function cage(state, id, size = null) {
  const { s, moved, local, toWorld } = shapeInfo(state, id);
  const view = size ? M.prepared({ ...state.projector, width: size.width, height: size.height }) : null;
  const pixel = (w) => {
    const px = view ? M.project(view, w) : null;
    return view ? { projector: px && { x: r2(px.x), y: r2(px.y) } } : {};
  };
  // Polygon vertices ("v0", ...) and a curved plane's bend point ("bend"), where they are shown.
  const points = G.editPoints(s).map((pt) => {
    const w = toWorld(pt.local);
    return { name: pt.name, kind: pt.kind, local: { x: r6(pt.rest[0]), y: r6(pt.rest[1]), z: r6(pt.rest[2]) }, world: { x: r6(w.x), y: r6(w.y), z: r6(w.z) }, ...pixel(w) };
  });
  return {
    id,
    editing: state.settings.shapeEdit === id,
    reshaped: G.deformActive(s),
    ...(size ? { output: size } : {}),
    ...(points.length ? { points } : {}),
    corners: local.map((p, k) => {
      const w = toWorld(p);
      const px = view ? M.project(view, w) : null;
      return {
        index: k,
        name: G.CORNER_NAMES[k],
        moved: { x: r6(moved[k][0]), y: r6(moved[k][1]), z: r6(moved[k][2]) },
        world: { x: r6(w.x), y: r6(w.y), z: r6(w.z) },
        ...(view ? { projector: px && { x: r2(px.x), y: r2(px.y) } } : {}),
      };
    }),
  };
}

/**
 * New deform after moves: [{ corner, dx, dy, dz }] in meters along the shape's own axes, or
 * [{ corner, px, py }] in projector pixels (the corner keeps its distance from the projector), or
 * [{ corner, x, y, z }] = its new position in the world, or [{ corner, reset: true }].
 */
function moveCorners(state, id, moves, size = null) {
  const info = shapeInfo(state, id);
  const corners = info.moved.map((p) => p.slice());
  const view = size ? M.prepared({ ...state.projector, width: size.width, height: size.height }) : null;
  const R = view ? view._R : null;
  for (const m of [].concat(moves || [])) {
    const ks = pickCorners(m.corner ?? 'all');
    for (const k of ks) {
      const cur = [0, 1, 2].map((i) => info.rest.corners[k][i] + corners[k][i]);
      let next = cur;
      if (m.reset) next = info.rest.corners[k];
      else if (m.px !== undefined || m.py !== undefined) {
        if (!view) throw httpError(409, 'Projector pixel moves need the output window');
        const w = info.toWorld(cur);
        const p = M.project(view, w);
        if (!p) throw httpError(409, `Corner ${G.CORNER_NAMES[k]} is behind the projector`);
        const ray = M.pixelRay(view, p.x + (Number(m.px) || 0), p.y + (Number(m.py) || 0));
        // Keep the depth along the projector's axis.
        const axis = M.mat3Vec(R, { x: 0, y: 0, z: -1 });
        const depth = M.dot(M.sub(w, view.position), axis);
        const t = depth / M.dot(ray.dir, axis);
        next = info.toLocal(M.add(ray.origin, M.scale(ray.dir, t)));
      } else if (m.x !== undefined || m.y !== undefined || m.z !== undefined) {
        const w = info.toWorld(cur);
        next = info.toLocal({ x: m.x ?? w.x, y: m.y ?? w.y, z: m.z ?? w.z });
      } else {
        next = [cur[0] + (Number(m.dx) || 0), cur[1] + (Number(m.dy) || 0), cur[2] + (Number(m.dz) || 0)];
      }
      corners[k] = [0, 1, 2].map((i) => next[i] - info.rest.corners[k][i]);
    }
  }
  return { corners };
}

/** Is a move for an edit point (polygon vertex "v3", curved plane "bend") rather than a corner? */
const isPointMove = (m) => /^(v\d+|bend)$/.test(String(m.corner ?? m.point ?? ''));

/**
 * Shape patch ({ outline } or { bend }) after moving edit points: [{ point: "v2" | "bend", dx, dy,
 * dz }] in meters along the shape's axes, { px, py } in projector pixels (a polygon vertex stays in
 * the polygon's plane, a bend point keeps its distance from the projector), { x, y, z } world, or
 * { reset: true } (bend: flat again).
 */
function movePoints(state, id, moves, size = null) {
  const info = shapeInfo(state, id);
  let s = info.s;
  const patch = {};
  const view = size ? M.prepared({ ...state.projector, width: size.width, height: size.height }) : null;
  const R = view ? view._R : null;
  const shapeR = M.rotationMatrix(s.rotation);
  for (const m of [].concat(moves || [])) {
    const name = String(m.point ?? m.corner);
    const pt = G.editPoints(s).find((p) => p.name === name);
    if (!pt) throw httpError(400, `Shape "${id}" has no point "${name}" (${G.editPoints(s).map((p) => p.name).join(', ') || 'only corners'})`);
    let next;
    if (m.reset) {
      if (pt.kind === 'bend') {
        patch.bend = { x: 0, y: 0, z: 0 };
        s = { ...s, bend: patch.bend };
      }
      continue;
    }
    if (m.px !== undefined || m.py !== undefined) {
      if (!view) throw httpError(409, 'Projector pixel moves need the output window');
      const w = info.toWorld(pt.local);
      const p = M.project(view, w);
      if (!p) throw httpError(409, `Point ${name} is behind the projector`);
      const ray = M.pixelRay(view, p.x + (Number(m.px) || 0), p.y + (Number(m.py) || 0));
      const normal = M.mat3Vec(shapeR, { x: 0, y: 0, z: 1 });
      const den = M.dot(ray.dir, normal);
      if (pt.kind === 'vertex' && Math.abs(den) > 1e-9) {
        // Where the ray meets the polygon's plane.
        const t = M.dot(M.sub(w, ray.origin), normal) / den;
        next = info.toLocal(M.add(ray.origin, M.scale(ray.dir, t)));
      } else {
        const axis = M.mat3Vec(R, { x: 0, y: 0, z: -1 });
        const depth = M.dot(M.sub(w, view.position), axis);
        next = info.toLocal(M.add(ray.origin, M.scale(ray.dir, depth / M.dot(ray.dir, axis))));
      }
    } else if (m.x !== undefined || m.y !== undefined || m.z !== undefined) {
      const w = info.toWorld(pt.local);
      next = info.toLocal({ x: m.x ?? w.x, y: m.y ?? w.y, z: m.z ?? w.z });
    } else {
      next = [pt.local[0] + (Number(m.dx) || 0), pt.local[1] + (Number(m.dy) || 0), pt.local[2] + (Number(m.dz) || 0)];
    }
    const p = G.editPointPatch(s, pt, next);
    Object.assign(patch, p);
    s = { ...s, ...p };
  }
  return patch;
}

module.exports = { cage, moveCorners, movePoints, isPointMove, pickCorners };
