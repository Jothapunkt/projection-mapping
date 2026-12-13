'use strict';
// Anchor faces ("anchor" mode): the user drags four corners on the projector onto a real flat face
// whose size they measured. The face is a face of a cuboid shape in the model, so its four world
// corners are known; the corners in projector pixels give the projector pose exactly (and, with a
// second face at another angle, its fov and vertical lens shift). Pure Node.

const M = require('./math');
const { worldTransform } = require('../state');

const FACES = ['front', 'back', 'left', 'right', 'top', 'bottom'];

// Corners TL, TR, BR, BL as seen looking at the face from outside ("up" = +y for side faces, the
// back edge for top, the front edge for bottom), in units of the half size.
const LOCAL = {
  front: [[-1, 1, 1], [1, 1, 1], [1, -1, 1], [-1, -1, 1]],
  back: [[1, 1, -1], [-1, 1, -1], [-1, -1, -1], [1, -1, -1]],
  right: [[1, 1, 1], [1, 1, -1], [1, -1, -1], [1, -1, 1]],
  left: [[-1, 1, -1], [-1, 1, 1], [-1, -1, 1], [-1, -1, -1]],
  top: [[-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]],
  bottom: [[-1, -1, 1], [1, -1, 1], [1, -1, -1], [-1, -1, -1]],
};

/** World corners [TL, TR, BR, BL] of a cuboid face. */
function faceCorners(state, shape, face) {
  if (shape.type !== 'cuboid') throw new Error(`Anchor faces must be on a cuboid (${shape.id} is a ${shape.type})`);
  if (!LOCAL[face]) throw new Error(`Unknown face "${face}" (${FACES.join(', ')})`);
  const w = worldTransform(state, shape);
  const R = M.rotationMatrix(w.rotation);
  const h = { x: shape.size.x / 2, y: shape.size.y / 2, z: shape.size.z / 2 };
  return LOCAL[face].map(([a, b, c]) => M.add(w.position, M.mat3Vec(R, { x: a * h.x, y: b * h.y, z: c * h.z })));
}

/** Size of a face in meters: { width, height } (along TL->TR, TL->BL). */
function faceSize(corners) {
  return { width: M.len(M.sub(corners[1], corners[0])), height: M.len(M.sub(corners[3], corners[0])) };
}

/**
 * Starting corners (0..1 of the output) for a new anchor: the face projected with the current
 * projector pose when it lands well inside the image, else a centered rectangle with the face's aspect.
 */
function initialCorners(projector, corners, width, height) {
  const view = M.prepared({ ...projector, width, height });
  const q = corners.map((p) => M.project(view, p));
  if (q.every((p) => p && p.x > 0.02 * width && p.x < 0.98 * width && p.y > 0.02 * height && p.y < 0.98 * height)) {
    return q.map((p) => [p.x / width, p.y / height]);
  }
  const { width: fw, height: fh } = faceSize(corners);
  const aspect = (fw / fh) * (height / width); // in output units
  let w = 0.4;
  let h = w / aspect;
  if (h > 0.6) {
    h = 0.6;
    w = h * aspect;
  }
  return [[0.5 - w / 2, 0.5 - h / 2], [0.5 + w / 2, 0.5 - h / 2], [0.5 + w / 2, 0.5 + h / 2], [0.5 - w / 2, 0.5 + h / 2]];
}

/** Plane of a face: { n, d } with n . p + d = 0. */
function facePlane(corners) {
  const n = M.norm(cross(M.sub(corners[3], corners[0]), M.sub(corners[1], corners[0]))); // outward
  return { n, d: -M.dot(n, corners[0]) };
}
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Where a ray meets a plane (t > 0), or null. */
function rayPlane(ray, plane) {
  const den = M.dot(plane.n, ray.dir);
  if (Math.abs(den) < 1e-9) return null;
  const t = -(M.dot(plane.n, ray.origin) + plane.d) / den;
  return t > 0 ? M.add(ray.origin, M.scale(ray.dir, t)) : null;
}

module.exports = { FACES, faceCorners, faceSize, initialCorners, facePlane, rayPlane };
