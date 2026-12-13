'use strict';
// Structural diff of scene states, used for the change history (per-user undo, src/main/state.js)
// and to send small updates to collaboration guests (src/main/collab/server.js).
//
// A change is { path, before, after }. A path is a list of segments:
//   - a string: an object key ("projector", "position", "x")
//   - { id }: the element with that id in an array of objects with ids (shapes, surfaces, groups,
//     html, photos, calibration.cameras). Adding or removing an element is a change at its { id }.
//   - { order: true }: the order of the ids in such an array (before / after are id lists).
// Every other array (outlines, landmarks, warp points, ...) is one value. `undefined` = not there.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function equal(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && equal(a[k], b[k]));
}

/** An array of objects with distinct string ids. */
function keyed(arr) {
  if (!Array.isArray(arr)) return false;
  const seen = new Set();
  for (const x of arr) {
    if (!isObj(x) || typeof x.id !== 'string' || seen.has(x.id)) return false;
    seen.add(x.id);
  }
  return true;
}

function diff(a, b, path = [], out = []) {
  if (equal(a, b)) return out;
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], [...path, k], out);
    return out;
  }
  if (keyed(a) && keyed(b) && (a.length || b.length)) {
    const ma = new Map(a.map((x) => [x.id, x]));
    const mb = new Map(b.map((x) => [x.id, x]));
    for (const id of new Set([...ma.keys(), ...mb.keys()])) {
      if (ma.has(id) && mb.has(id)) diff(ma.get(id), mb.get(id), [...path, { id }], out);
      else out.push({ path: [...path, { id }], before: clone(ma.get(id)), after: clone(mb.get(id)) });
    }
    const oa = a.map((x) => x.id);
    const ob = b.map((x) => x.id);
    // The full id order, so undoing a removal puts the element back where it was.
    if (!equal(oa, ob)) out.push({ path: [...path, { order: true }], before: oa, after: ob });
    return out;
  }
  out.push({ path, before: clone(a), after: clone(b) });
  return out;
}

const segEqual = (s, t) => (typeof s === 'string' || typeof t === 'string' ? s === t : !!s.order === !!t.order && s.id === t.id);

const isOrderPath = (p) => isOrder({ path: p });

/** Two changes touch the same thing (one path is the other or contains it). Two order changes of
 * the same list don't: both only add or remove their own elements, or move them. */
function conflicts(p, q) {
  return overlaps(p, q) && !(isOrderPath(p) && isOrderPath(q));
}

/** One path is the other or contains it. */
function overlaps(p, q) {
  const n = Math.min(p.length, q.length);
  for (let i = 0; i < n; i++) if (!segEqual(p[i], q[i])) return false;
  return true;
}

function child(node, seg) {
  if (node === undefined || node === null) return undefined;
  if (typeof seg === 'string') return isObj(node) ? node[seg] : undefined;
  if (!Array.isArray(node)) return undefined;
  if (seg.order) return node.map((x) => x && x.id);
  return node.find((x) => isObj(x) && x.id === seg.id);
}

/** The value at a path (undefined if it is not there). */
function get(root, path) {
  return path.reduce((node, seg) => child(node, seg), root);
}

function setIn(root, path, value) {
  if (!path.length) return value;
  let node = root;
  for (let i = 0; i < path.length - 1; i++) {
    node = child(node, path[i]);
    if (node === undefined || node === null || typeof node !== 'object') return root; // parent gone: skip
  }
  const last = path[path.length - 1];
  if (typeof last === 'string') {
    if (!isObj(node)) return root;
    if (value === undefined) delete node[last];
    else node[last] = clone(value);
  } else if (Array.isArray(node)) {
    if (last.order) {
      const rank = new Map((value || []).map((id, i) => [id, i]));
      const known = node.filter((x) => rank.has(x && x.id)).sort((x, y) => rank.get(x.id) - rank.get(y.id));
      const rest = node.filter((x) => !rank.has(x && x.id));
      node.splice(0, node.length, ...known, ...rest);
    } else {
      const i = node.findIndex((x) => isObj(x) && x.id === last.id);
      if (value === undefined) {
        if (i >= 0) node.splice(i, 1);
      } else if (i >= 0) node[i] = clone(value);
      else node.push(clone(value));
    }
  }
  return root;
}

/** Apply changes to a copy of state: side 'after' replays them, 'before' reverts them. */
function apply(state, changes, side = 'after') {
  let out = clone(state);
  // Elements first, orders last (an order may name elements that are added in the same step).
  const sorted = [...changes].sort((c, d) => (isOrder(c) ? 1 : 0) - (isOrder(d) ? 1 : 0));
  for (const c of sorted) out = setIn(out, c.path, c[side]);
  return out;
}
const isOrder = (c) => {
  const last = c.path[c.path.length - 1];
  return !!(last && typeof last === 'object' && last.order);
};

/** Readable path for messages: shapes[box1].position.x -> box1.position.x */
function formatPath(path) {
  const parts = [];
  path.forEach((seg, i) => {
    if (typeof seg === 'string') {
      // The element id says enough: "box1.size", not "shapes.box1.size".
      if (!(path[i + 1] && typeof path[i + 1] === 'object' && path[i + 1].id !== undefined)) parts.push(seg);
    } else if (seg.order) parts.push('order');
    else parts.push(seg.id);
  });
  return parts.join('.') || 'the scene';
}

module.exports = { diff, apply, get, overlaps, conflicts, equal, formatPath, clone };
