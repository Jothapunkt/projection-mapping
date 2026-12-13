// Reshape dots: the corners of a shape's bounding box (shape.deform, see src/shared/geometry.js),
// shown and dragged in the config window's 3D view and "Through projector" view, and on the
// projector itself. A dot keeps its distance from the camera it is dragged in (moves parallel to the
// image), so a drag on the projector moves the corner exactly to the pixel under the mouse.
import * as THREE from 'three';

const G = globalThis.PMGeometry;
const DEG = Math.PI / 180;
const ZERO = () => Array.from({ length: 8 }, () => [0, 0, 0]);

function objectMatrix(o) {
  const m = new THREE.Matrix4();
  m.compose(
    new THREE.Vector3(o.position.x, o.position.y, o.position.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(o.rotation.x * DEG, o.rotation.y * DEG, o.rotation.z * DEG, 'YXZ')),
    new THREE.Vector3(1, 1, 1)
  );
  return m;
}

/** Shape coordinates -> world (its group's transform included). */
export function shapeMatrix(state, shape) {
  const m = objectMatrix(shape);
  const g = shape.group && (state.groups || []).find((x) => x.id === shape.group);
  return g ? objectMatrix(g).multiply(m) : m;
}

/**
 * The cage of a shape: { id, shape, rest, moved, matrix, inverse, dots, edges } or null.
 * dots: [{ ks: [corner indices], local: Vector3, world: Vector3, name }]. Corners at the same rest
 * position (a panel's front and back) are one dot and move together.
 */
export function cageFor(state, media, id) {
  const shape = id && state.shapes.find((s) => s.id === id);
  if (!shape) return null;
  const entry = shape.type === 'mesh' ? media.get(shape.model) : null;
  const rest = G.restCage(shape, entry && entry.data);
  if (!rest) return null;
  const moved = shape.deform ? shape.deform.corners : ZERO();
  const matrix = shapeMatrix(state, shape);
  const inverse = matrix.clone().invert();
  const dots = [];
  const dotOf = [];
  rest.corners.forEach((c, k) => {
    const key = c.map((v) => v.toFixed(6)).join(',');
    let d = dots.find((x) => x.key === key);
    if (!d) {
      const local = new THREE.Vector3(c[0] + moved[k][0], c[1] + moved[k][1], c[2] + moved[k][2]);
      d = { key, ks: [], local, world: local.clone().applyMatrix4(matrix) };
      dots.push(d);
    }
    d.ks.push(k);
    dotOf[k] = dots.indexOf(d);
  });
  for (const d of dots) {
    // A merged dot is named by what its corners share ("top-left" for a panel).
    const words = G.CORNER_NAMES[d.ks[0]].split('-').filter((w) => d.ks.every((k) => G.CORNER_NAMES[k].includes(w)));
    d.name = words.join('-');
  }
  const edges = [];
  for (let k = 0; k < 8; k++) {
    for (const b of [1, 2, 4]) {
      if (k & b) continue;
      const a = dotOf[k];
      const c = dotOf[k | b];
      if (a !== c && !edges.some(([x, y]) => (x === a && y === c) || (x === c && y === a))) edges.push([a, c]);
    }
  }
  return { id, shape, rest, moved, matrix, inverse, dots, edges };
}

/** Deform with dot i moved to newLocal (shape coordinates). */
function withDot(cage, i, newLocal) {
  const d = cage.dots[i];
  const delta = newLocal.clone().sub(d.local);
  const corners = cage.moved.map((p) => p.slice());
  for (const k of d.ks) corners[k] = [corners[k][0] + delta.x, corners[k][1] + delta.y, corners[k][2] + delta.z].map((v) => Math.round(v * 1e6) / 1e6);
  return { corners };
}

/** Deform with dot i under NDC point (x, y) of the camera, at its current distance. */
export function dragDot(cage, i, camera, x, y) {
  const v = cage.dots[i].world.clone().project(camera);
  const w = new THREE.Vector3(x, y, v.z).unproject(camera);
  return withDot(cage, i, w.applyMatrix4(cage.inverse));
}

/** Deform with dot i moved by `meters` away from the camera (negative = toward it). */
export function pushDot(cage, i, camera, meters) {
  const d = cage.dots[i];
  const dir = d.world.clone().sub(camera.position).normalize();
  const w = d.world.clone().addScaledVector(dir, meters);
  return withDot(cage, i, w.applyMatrix4(cage.inverse));
}

/** Deform with the corners of dot i back where they started. */
export function resetDot(cage, i) {
  const corners = cage.moved.map((p) => p.slice());
  for (const k of cage.dots[i].ks) corners[k] = [0, 0, 0];
  return { corners };
}

/** The shape with another deform (for showing a drag before it is committed). */
export function withDeform(state, id, deform) {
  return { ...state, shapes: state.shapes.map((s) => (s.id === id ? { ...s, deform } : s)) };
}

/** Which dots are hidden behind a surface, seen from the camera. */
export function hiddenDots(cage, camera, objects) {
  const ray = new THREE.Raycaster();
  return cage.dots.map((d) => {
    const dir = d.world.clone().sub(camera.position);
    const dist = dir.length();
    if (dist < 1e-6) return false;
    ray.set(camera.position, dir.normalize());
    ray.far = dist;
    const hit = ray.intersectObjects(objects, true).find((h) => h.object.isMesh);
    return !!hit && hit.distance < dist - Math.max(0.004, dist * 0.004);
  });
}

/**
 * Draw the cage on a 2D context. at(world) -> [x, y] in the context's pixels or null (behind the
 * camera); hidden: from hiddenDots (drawn hollow).
 */
export function drawCage(g, cage, at, { selected = -1, hidden = [], label = '' } = {}) {
  const pts = cage.dots.map((d) => at(d.world));
  g.save();
  g.lineWidth = 1.5;
  g.strokeStyle = 'rgba(255, 196, 0, 0.75)';
  g.setLineDash([5, 4]);
  g.beginPath();
  for (const [a, b] of cage.edges) {
    if (!pts[a] || !pts[b]) continue;
    g.moveTo(pts[a][0], pts[a][1]);
    g.lineTo(pts[b][0], pts[b][1]);
  }
  g.stroke();
  g.setLineDash([]);
  pts.forEach((p, i) => {
    if (!p) return;
    const sel = i === selected;
    g.beginPath();
    g.arc(p[0], p[1], sel ? 8 : 6, 0, Math.PI * 2);
    g.lineWidth = 2;
    if (hidden[i] && !sel) {
      g.strokeStyle = '#ffc400';
      g.stroke();
    } else {
      g.fillStyle = sel ? '#ffffff' : '#ffc400';
      g.fill();
      g.strokeStyle = '#000';
      g.stroke();
    }
  });
  if (selected >= 0 && pts[selected]) {
    g.font = '12px sans-serif';
    g.fillStyle = '#fff';
    g.strokeStyle = 'rgba(0,0,0,0.8)';
    g.lineWidth = 3;
    const t = `${label}${cage.dots[selected].name}`;
    g.strokeText(t, pts[selected][0] + 11, pts[selected][1] - 9);
    g.fillText(t, pts[selected][0] + 11, pts[selected][1] - 9);
  }
  g.restore();
  return pts;
}

/** Index of the dot nearest to (x, y) within `radius` pixels (visible dots win ties), or -1. */
export function nearestDot(pts, x, y, hidden = [], radius = 14) {
  let best = -1;
  let bd = Infinity;
  pts.forEach((p, i) => {
    if (!p) return;
    const d = Math.hypot(p[0] - x, p[1] - y) + (hidden[i] ? 3 : 0);
    if (d < radius + 3 && d < bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}
