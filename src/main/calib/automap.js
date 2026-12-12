'use strict';
// One-shot automatic mapping from a Gray-code scan ("automap" mode):
//  1. poses: the existing calibration, or self-calibration from the scan alone (essential matrix
//     between webcam and projector, scale from the projector's height above the floor);
//  2. point cloud (reconstruct.triangulate);
//  3. segmentation: floor, walls (large vertical planes), objects (connected clusters);
//  4. a primitive per object (cuboid or cylinder), fitted in code.
// The agent only labels and approves the proposal. Pure Node, tested with the simulator.

const M = require('./math');
const X = require('./reconstruct');

const DEG = Math.PI / 180;
const r3 = (v) => Math.round(v * 1000) / 1000;
const r1 = (v) => Math.round(v * 10) / 10;
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const mv = (R, v) => ({ x: R[0] * v.x + R[1] * v.y + R[2] * v.z, y: R[3] * v.x + R[4] * v.y + R[5] * v.z, z: R[6] * v.x + R[7] * v.y + R[8] * v.z });
const mtv = (R, v) => ({ x: R[0] * v.x + R[3] * v.y + R[6] * v.z, y: R[1] * v.x + R[4] * v.y + R[7] * v.z, z: R[2] * v.x + R[5] * v.y + R[8] * v.z });
const mm = (a, b) => M.mat3Mul(a, b);
const tr = (R) => [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
const median = (arr) => {
  if (!arr.length) return NaN;
  const s = Float64Array.from(arr).sort();
  return s[s.length >> 1];
};
const quantile = (arr, q) => {
  const s = Float64Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
};

function rng(seed = 7) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** Rotation matrix (flat 3x3) from a rotation vector, and back. */
function rotvec(v) {
  const th = Math.hypot(v[0], v[1], v[2]);
  if (th < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const [x, y, z] = v.map((e) => e / th);
  const c = Math.cos(th);
  const s = Math.sin(th);
  const C = 1 - c;
  return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
}
function rotvecOf(R) {
  const c = Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2));
  const th = Math.acos(c);
  if (th < 1e-9) return [0, 0, 0];
  if (Math.PI - th < 1e-6) {
    // 180 degrees: axis from the diagonal.
    const x = Math.sqrt(Math.max(0, (R[0] + 1) / 2));
    const y = Math.sqrt(Math.max(0, (R[4] + 1) / 2)) * (R[1] < 0 ? -1 : 1);
    const z = Math.sqrt(Math.max(0, (R[8] + 1) / 2)) * (R[2] < 0 ? -1 : 1);
    return [x * th, y * th, z * th];
  }
  const k = th / (2 * Math.sin(th));
  return [(R[7] - R[5]) * k, (R[2] - R[6]) * k, (R[3] - R[1]) * k];
}

/** Direction of a pixel's ray in the view's own frame (x right, y up, looking down -z). */
function localRay(view, px, py) {
  return M.pixelRay({ ...view, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, _R: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, px, py).dir;
}

/** Webcam pixel -> projector pixel pairs from a scan, every `step` pixels. */
function correspondences(scan, { step = 4 } = {}) {
  const out = [];
  for (let y = 0; y < scan.height; y += step) {
    for (let x = 0; x < scan.width; x += step) {
      const k = y * scan.width + x;
      const px = scan.px[k];
      const py = scan.py[k];
      if (Number.isNaN(px) || Number.isNaN(py)) continue;
      out.push({ cx: x + 0.5, cy: y + 0.5, px, py });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Essential matrix between webcam (a) and projector (b): a^T E b = 0, E = [t]x R, Xcam = R Xproj + t
// ---------------------------------------------------------------------------------------------

function eightPoint(A, B, idx) {
  const S = Array.from({ length: 9 }, () => new Array(9).fill(0));
  for (const i of idx) {
    const a = A[i];
    const b = B[i];
    const row = [a.x * b.x, a.x * b.y, a.x * b.z, a.y * b.x, a.y * b.y, a.y * b.z, a.z * b.x, a.z * b.y, a.z * b.z];
    for (let p = 0; p < 9; p++) for (let q = p; q < 9; q++) S[p][q] += row[p] * row[q];
  }
  for (let p = 0; p < 9; p++) for (let q = 0; q < p; q++) S[p][q] = S[q][p];
  const { values, vectors } = M.symEigen(S);
  let k = 0;
  for (let i = 1; i < 9; i++) if (values[i] < values[k]) k = i;
  return essentialSVD(vectors[k]).E;
}

/** SVD of a 3x3 matrix (flat) with det(U) = det(V) = +1, singular values sorted descending. */
function svd3(E) {
  const Et = tr(E);
  const S = mm(Et, E);
  const { values, vectors } = M.symEigen([[S[0], S[1], S[2]], [S[3], S[4], S[5]], [S[6], S[7], S[8]]]);
  const order = [0, 1, 2].sort((i, j) => values[j] - values[i]);
  const v = order.map((i) => ({ x: vectors[i][0], y: vectors[i][1], z: vectors[i][2] }));
  v[2] = cross(v[0], v[1]);
  const sig = order.map((i) => Math.sqrt(Math.max(0, values[i])));
  const u0 = M.norm(mv(E, v[0]));
  let u1 = mv(E, v[1]);
  u1 = M.norm(M.sub(u1, M.scale(u0, M.dot(u0, u1))));
  const u2 = cross(u0, u1);
  const U = [u0.x, u1.x, u2.x, u0.y, u1.y, u2.y, u0.z, u1.z, u2.z];
  const V = [v[0].x, v[1].x, v[2].x, v[0].y, v[1].y, v[2].y, v[0].z, v[1].z, v[2].z];
  return { U, V, sig };
}

function essentialSVD(e) {
  const E = Array.isArray(e) && e.length === 9 ? e.slice() : e;
  const { U, V } = svd3(E);
  // Closest essential matrix: singular values (1, 1, 0).
  const D = [1, 0, 0, 0, 1, 0, 0, 0, 0];
  return { E: mm(mm(U, D), tr(V)), U, V };
}

function epiError(E, a, b) {
  const Eb = mv(E, b);
  const Eta = mtv(E, a);
  const d = M.dot(a, Eb);
  return Math.max(Math.abs(d) / (Math.hypot(Eb.x, Eb.y, Eb.z) || 1e-12), Math.abs(d) / (Math.hypot(Eta.x, Eta.y, Eta.z) || 1e-12));
}

/** The four (R, t) of an essential matrix; picks the one with the scene in front of both views. */
function decompose(E, A, B, sample) {
  const { U, V } = essentialSVD(E);
  const W = [0, -1, 0, 1, 0, 0, 0, 0, 1];
  const R1 = mm(mm(U, W), tr(V));
  const R2 = mm(mm(U, tr(W)), tr(V));
  const u3 = { x: U[2], y: U[5], z: U[8] };
  let best = null;
  for (const R of [R1, R2]) {
    for (const t of [u3, M.scale(u3, -1)]) {
      let good = 0;
      for (const i of sample) {
        const m = X.rayMeet({ origin: { x: 0, y: 0, z: 0 }, dir: A[i] }, { origin: t, dir: mv(R, B[i]) });
        if (m && m.t > 0 && m.s > 0) good++;
      }
      if (!best || good > best.good) best = { R, t, good };
    }
  }
  return best;
}

/**
 * Relative pose of webcam and projector from scan correspondences, both with known intrinsics.
 * camera / projector: views (fov, lensShift, width, height; pose ignored).
 * Refines the projector fov and vertical lens shift unless refineProjector is false.
 * Returns { R, t (|t| = 1), projector: {fov, lensShift}, inliers, errorPx, ... } in the webcam frame.
 */
function relativePose(corr, camera, projector, opts = {}) {
  // Wrong projector intrinsics bias the first robust estimate; start again from the refined ones.
  let best = null;
  let proj = projector;
  for (let round = 0; round < (opts.refineProjector === false ? 1 : 4); round++) {
    const r = relativePoseOnce(corr, camera, proj, { ...opts, seed: (opts.seed || 7) + round });
    if (!best || r.errorPx < best.errorPx * 0.98) best = r;
    else break;
    if (r.errorPx < 0.3 && r.inlierFraction > 0.97) break;
    proj = { ...proj, ...r.projector };
  }
  return best;
}

function relativePoseOnce(corr, camera, projector, { iterations = 400, refineProjector = true, seed = 7 } = {}) {
  if (corr.length < 30) throw new Error(`Only ${corr.length} scan correspondences: scan with more of the scene lit`);
  const rand = rng(seed);
  const pick = corr.length > 3000 ? Array.from({ length: 3000 }, () => corr[Math.floor(rand() * corr.length)]) : corr;
  const A = pick.map((c) => localRay(camera, c.cx, c.cy));
  let proj = { ...projector, lensShift: { ...(projector.lensShift || { x: 0, y: 0 }) } };
  let B = pick.map((c) => localRay(proj, c.px, c.py));
  const pxAngle = (camera.fov * DEG) / camera.height;
  // Loose at first: with wrong projector intrinsics even good correspondences are pixels off.
  const thr = 8 * pxAngle;
  const all = A.map((_, i) => i);
  let best = null;
  for (let it = 0; it < iterations; it++) {
    const s = new Set();
    while (s.size < 8) s.add(Math.floor(rand() * A.length));
    const E = eightPoint(A, B, [...s]);
    let n = 0;
    for (let i = 0; i < A.length; i++) if (epiError(E, A[i], B[i]) < thr) n++;
    if (!best || n > best.n) best = { E, n };
  }
  let inl = all.filter((i) => epiError(best.E, A[i], B[i]) < thr);
  let E = eightPoint(A, B, inl);
  inl = all.filter((i) => epiError(E, A[i], B[i]) < thr * 1.5);
  const sample = inl.filter((_, k) => k % Math.max(1, Math.floor(inl.length / 200)) === 0);
  const pose = decompose(E, A, B, sample);
  // Refine: rotation vector, translation direction (spherical), projector fov and vertical shift.
  const t0 = M.norm(pose.t);
  const x0 = [...rotvecOf(pose.R), Math.acos(Math.max(-1, Math.min(1, t0.z))), Math.atan2(t0.y, t0.x), proj.fov, proj.lensShift.y];
  const use = all.filter((_, k) => k % Math.max(1, Math.floor(all.length / 600)) === 0);
  let scale = 10 * pxAngle;
  const fov0 = proj.fov;
  const shift0 = proj.lensShift.y;
  const residuals = (x) => {
    if (x[5] < 5 || x[5] > 120) return null;
    const R = rotvec(x.slice(0, 3));
    const t = { x: Math.sin(x[3]) * Math.cos(x[4]), y: Math.sin(x[3]) * Math.sin(x[4]), z: Math.cos(x[3]) };
    const tx = [0, -t.z, t.y, t.z, 0, -t.x, -t.y, t.x, 0];
    const Ex = mm(tx, R);
    const pv = { ...proj, fov: x[5], lensShift: { x: proj.lensShift.x, y: x[6] } };
    const r = use.map((i) => {
      const b = localRay(pv, pick[i].px, pick[i].py);
      const Eb = mv(Ex, b);
      const e = M.dot(A[i], Eb) / (Math.hypot(Eb.x, Eb.y, Eb.z) || 1e-12);
      // Robust (Cauchy-like) weighting against wrong decodes.
      return e / pxAngle / Math.sqrt(1 + (e / scale) ** 2);
    });
    // Weak priors keep poorly constrained intrinsics near the configured values.
    const w = Math.sqrt(use.length) * 0.05;
    r.push(((x[5] - fov0) / (0.15 * fov0)) * w, ((x[6] - shift0) / 0.2) * w);
    return r;
  };
  const free = refineProjector ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4];
  // Annealing: shrink the robust scale as the model gets better.
  let x = x0;
  for (const px of [10, 4, 2]) {
    scale = px * pxAngle;
    x = M.levenberg(residuals, x, free, [1e-4, 1e-4, 1e-4, 1e-4, 1e-4, 0.01, 1e-4], { maxIter: 60 }).x;
  }
  const R = rotvec(x.slice(0, 3));
  const t = { x: Math.sin(x[3]) * Math.cos(x[4]), y: Math.sin(x[3]) * Math.sin(x[4]), z: Math.cos(x[3]) };
  proj = { ...proj, fov: x[5], lensShift: { x: proj.lensShift.x, y: x[6] } };
  B = pick.map((c) => localRay(proj, c.px, c.py));
  const tx = [0, -t.z, t.y, t.z, 0, -t.x, -t.y, t.x, 0];
  const Ef = mm(tx, R);
  const errs = all.map((i) => epiError(Ef, A[i], B[i]) / pxAngle);
  const inliers = errs.filter((e) => e < 2).length;
  return { R, t, projector: { fov: proj.fov, lensShift: proj.lensShift }, inliers, used: A.length, inlierFraction: inliers / A.length, errorPx: median(errs) };
}

// ---------------------------------------------------------------------------------------------
// Planes
// ---------------------------------------------------------------------------------------------

function planeFrom3(p, q, r) {
  const n = cross(M.sub(q, p), M.sub(r, p));
  const L = M.len(n);
  if (L < 1e-12) return null;
  const nn = M.scale(n, 1 / L);
  return { n: nn, d: -M.dot(nn, p) };
}

function fitPlane(pts) {
  let c = { x: 0, y: 0, z: 0 };
  for (const p of pts) c = M.add(c, p);
  c = M.scale(c, 1 / pts.length);
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pts) {
    const d = [p.x - c.x, p.y - c.y, p.z - c.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) S[i][j] += d[i] * d[j];
  }
  const { values, vectors } = M.symEigen(S);
  let k = 0;
  for (let i = 1; i < 3; i++) if (values[i] < values[k]) k = i;
  const n = { x: vectors[k][0], y: vectors[k][1], z: vectors[k][2] };
  return { n, d: -M.dot(n, c) };
}

/** Up to maxPlanes planes, largest first, each with at least minFraction of the points. */
function findPlanes(pts, thr, { maxPlanes = 4, minFraction = 0.06, iterations = 300, seed = 3 } = {}) {
  const rand = rng(seed);
  let left = pts.map((_, i) => i);
  const planes = [];
  while (planes.length < maxPlanes && left.length > 30) {
    let best = null;
    for (let it = 0; it < iterations; it++) {
      const pl = planeFrom3(pts[left[Math.floor(rand() * left.length)]], pts[left[Math.floor(rand() * left.length)]], pts[left[Math.floor(rand() * left.length)]]);
      if (!pl) continue;
      let n = 0;
      for (const i of left) if (Math.abs(M.dot(pl.n, pts[i]) + pl.d) < thr) n++;
      if (!best || n > best.n) best = { pl, n };
    }
    if (!best || best.n < minFraction * pts.length) break;
    let members = left.filter((i) => Math.abs(M.dot(best.pl.n, pts[i]) + best.pl.d) < thr);
    const pl = fitPlane(members.map((i) => pts[i]));
    members = left.filter((i) => Math.abs(M.dot(pl.n, pts[i]) + pl.d) < thr);
    planes.push({ ...pl, members });
    const set = new Set(members);
    left = left.filter((i) => !set.has(i));
  }
  return planes;
}

// ---------------------------------------------------------------------------------------------
// Self-calibration: webcam and projector poses in a floor-based world frame
// ---------------------------------------------------------------------------------------------

/**
 * Poses from the scan alone. camera / projector: intrinsics (fov, lensShift; width/height of the
 * scan's webcam frame and projector output). Scale: opts.projectorHeight (m above the floor) or
 * opts.cameraHeight. The world: floor y = 0, z toward the projector, origin under the objects.
 */
function selfCalibrate(scan, camera, projector, opts = {}) {
  const cam = { ...camera, width: scan.width, height: scan.height, lensShift: camera.lensShift || { x: 0, y: 0 } };
  const proj0 = { ...projector, width: scan.projWidth, height: scan.projHeight, lensShift: projector.lensShift || { x: 0, y: 0 } };
  const corr = correspondences(scan, { step: opts.step || Math.max(2, Math.round(scan.width / 160)) });
  const rel = relativePose(corr, cam, proj0, { refineProjector: opts.refineProjector !== false });
  const warnings = [];
  if (rel.errorPx > 1.5) warnings.push(`Webcam and projector rays agree only to ${r1(rel.errorPx)} px (median): check the webcam fov (lens calibration) and the scan.`);
  if (rel.inlierFraction < 0.6) warnings.push(`Only ${Math.round(rel.inlierFraction * 100)}% of the scan agrees with one pose: reflections or a bad decode.`);
  const proj = { ...proj0, ...rel.projector };
  // Triangulate in the webcam frame (baseline 1).
  const pts = [];
  for (let i = 0; i < corr.length; i += Math.max(1, Math.floor(corr.length / 4000))) {
    const c = corr[i];
    const m = X.rayMeet({ origin: { x: 0, y: 0, z: 0 }, dir: localRay(cam, c.cx, c.cy) }, { origin: rel.t, dir: mv(rel.R, localRay(proj, c.px, c.py)) });
    if (m && m.t > 0 && m.s > 0 && m.gap < 0.01 * m.t) pts.push(m.mid);
  }
  if (pts.length < 100) throw new Error(`Only ${pts.length} points in front of both webcam and projector: the self-calibration failed`);
  const depth = median(pts.map((p) => M.len(p)));
  const planes = findPlanes(pts, 0.005 * depth);
  const up = { x: 0, y: 1, z: 0 };
  let floor = null;
  for (const pl of planes) {
    let n = pl.n;
    let d = pl.d;
    if (M.dot(n, up) < 0) [n, d] = [M.scale(n, -1), -d];
    const score = M.dot(n, up);
    if (score > 0.5 && d > 0 && (!floor || score > floor.score)) floor = { n, d, score, members: pl.members };
  }
  if (!floor) throw new Error('No floor found: the webcam must see the floor (or the table top the objects stand on), with the camera above it');
  // Scale: heights above the floor in scan units.
  const hp = M.dot(floor.n, rel.t) + floor.d;
  const hc = floor.d;
  let s;
  let scaleFrom;
  if (opts.cameraHeight) {
    s = Number(opts.cameraHeight) / hc;
    scaleFrom = `webcam height ${opts.cameraHeight} m`;
  } else {
    const h = Number(opts.projectorHeight) || 0;
    if (!(h > 0.02)) throw new Error('Give the projector height above the floor (projectorHeight) or the webcam height (cameraHeight) for the scale');
    if (hp <= 0) throw new Error('The projector came out below the floor: the self-calibration failed');
    s = h / hp;
    scaleFrom = `projector height ${h} m`;
  }
  // World axes in webcam coordinates: Y = floor normal, Z = horizontal, toward the projector's back.
  const Y = floor.n;
  const fwd = mv(rel.R, { x: 0, y: 0, z: -1 });
  let Z = M.scale(M.sub(fwd, M.scale(Y, M.dot(fwd, Y))), -1);
  if (M.len(Z) < 1e-3) Z = M.sub({ x: 0, y: 0, z: 1 }, M.scale(Y, Y.z));
  Z = M.norm(Z);
  const Xa = cross(Y, Z);
  // Origin: on the floor, under the middle of everything that is not floor or a large plane.
  const floorSet = new Set(floor.members);
  const big = new Set(planes.filter((p) => p.members.length > 0.2 * pts.length).flatMap((p) => p.members));
  const rest = pts.filter((_, i) => !floorSet.has(i) && !big.has(i) && M.dot(Y, pts[i]) + floor.d > 0.02 * hc);
  let o;
  if (rest.length > 30) {
    o = { x: median(rest.map((p) => p.x)), y: median(rest.map((p) => p.y)), z: median(rest.map((p) => p.z)) };
  } else {
    // Where the webcam's optical axis meets the floor.
    const dir = { x: 0, y: 0, z: -1 };
    const tHit = -floor.d / M.dot(Y, dir);
    o = tHit > 0 ? M.scale(dir, tHit) : M.scale(dir, depth);
  }
  o = M.sub(o, M.scale(Y, M.dot(Y, o) + floor.d));
  const Rw = [Xa.x, Xa.y, Xa.z, Y.x, Y.y, Y.z, Z.x, Z.y, Z.z]; // world <- webcam (rows are the axes)
  const toWorld = (p) => M.scale(mv(Rw, M.sub(p, o)), s);
  const view = (pos, R, base) => {
    const e = M.eulerFromMatrix(R);
    return { position: { x: r3(pos.x), y: r3(pos.y), z: r3(pos.z) }, rotation: { x: r3(e.x), y: r3(e.y), z: r3(e.z) }, fov: r3(base.fov), lensShift: { x: r3(base.lensShift.x), y: r3(base.lensShift.y) } };
  };
  return {
    camera: view(toWorld({ x: 0, y: 0, z: 0 }), Rw, cam),
    projector: view(toWorld(rel.t), mm(Rw, rel.R), proj),
    errorPx: Math.round(rel.errorPx * 100) / 100,
    inlierFraction: Math.round(rel.inlierFraction * 100) / 100,
    scaleFrom,
    planes: planes.length,
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------
// Segmentation and primitive fitting (world coordinates, meters, floor at y = 0)
// ---------------------------------------------------------------------------------------------

function boxResidual(p, c, yaw, size) {
  const ca = Math.cos(yaw * DEG);
  const sa = Math.sin(yaw * DEG);
  const dx = p.x - c.x;
  const dz = p.z - c.z;
  const u = Math.abs(dx * ca - dz * sa) - size.x / 2;
  const w = Math.abs(dx * sa + dz * ca) - size.z / 2;
  const v = Math.abs(p.y - c.y) - size.y / 2;
  const out = Math.hypot(Math.max(u, 0), Math.max(v, 0), Math.max(w, 0));
  return out > 0 ? out : -Math.max(u, v, w);
}

function cylResidual(p, c, radius, bottom, top) {
  const rho = Math.hypot(p.x - c.x, p.z - c.z);
  const dr = rho - radius;
  const dt = Math.max(p.y - top, bottom - p.y);
  const out = Math.hypot(Math.max(dr, 0), Math.max(dt, 0));
  return out > 0 ? out : Math.min(-dr, -dt);
}

const rms = (arr) => Math.sqrt(arr.reduce((s, e) => s + e * e, 0) / (arr.length || 1));

function fitCuboid(P, bottom, top) {
  let best = null;
  for (let yaw = 0; yaw < 90; yaw += 1) {
    const ca = Math.cos(yaw * DEG);
    const sa = Math.sin(yaw * DEG);
    const us = P.map((p) => p.x * ca - p.z * sa);
    const ws = P.map((p) => p.x * sa + p.z * ca);
    const u0 = quantile(us, 0.01);
    const u1 = quantile(us, 0.99);
    const w0 = quantile(ws, 0.01);
    const w1 = quantile(ws, 0.99);
    const area = (u1 - u0) * (w1 - w0);
    if (!best || area < best.area) best = { area, yaw, u0, u1, w0, w1 };
  }
  const { yaw, u0, u1, w0, w1 } = best;
  const ca = Math.cos(yaw * DEG);
  const sa = Math.sin(yaw * DEG);
  const um = (u0 + u1) / 2;
  const wm = (w0 + w1) / 2;
  // Inverse of (u, w) = (x ca - z sa, x sa + z ca).
  const c = { x: um * ca + wm * sa, y: (bottom + top) / 2, z: -um * sa + wm * ca };
  const size = { x: u1 - u0, y: top - bottom, z: w1 - w0 };
  // Prefer the yaw closest to 0 among the equivalent ones (x the wider side, facing the camera).
  let y = yaw > 45 ? yaw - 90 : yaw;
  const sz = yaw > 45 ? { x: size.z, y: size.y, z: size.x } : size;
  const res = rms(P.map((p) => boxResidual(p, c, y, sz)));
  y = Math.round(y * 10) / 10;
  return { type: 'cuboid', position: c, rotation: { x: 0, y, z: 0 }, size: sz, rms: res };
}

function fitCylinder(P, bottom, top) {
  const side = P.filter((p) => p.y < top - Math.max(0.01, 0.08 * (top - bottom)));
  const use = side.length > 20 ? side : P;
  // Kasa circle fit on (x, z).
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  for (const p of use) {
    const row = [p.x, p.z, 1];
    const rhs = p.x * p.x + p.z * p.z;
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) A[i][j] += row[i] * row[j];
      b[i] += row[i] * rhs;
    }
  }
  const sol = M.solveLinear(A, b);
  if (!sol) return null;
  const cx = sol[0] / 2;
  const cz = sol[1] / 2;
  const radius = Math.sqrt(Math.max(0, sol[2] + cx * cx + cz * cz));
  if (!(radius > 0.005) || radius > 3) return null;
  const c = { x: cx, y: (bottom + top) / 2, z: cz };
  const res = rms(P.map((p) => cylResidual(p, c, radius, bottom, top)));
  return { type: 'cylinder', position: c, radius, height: top - bottom, rms: res };
}

/**
 * Segment a world point cloud (reconstruct.triangulate output) into floor, walls and objects.
 * Returns { label: Int32Array (-1 floor, -2 wall, -3 noise, >= 0 object index), objects, walls }.
 */
function segmentCloud(cloud, { floorTol = 0.015, join = 0.02, minPoints = 0, wallTol = 0.015, reach = 2 } = {}) {
  const n = cloud.n;
  const P = Array.from({ length: n }, (_, i) => ({ x: cloud.x[i], y: cloud.y[i], z: cloud.z[i] }));
  const label = new Int32Array(n).fill(-3);
  for (let i = 0; i < n; i++) if (Math.abs(P[i].y) < floorTol) label[i] = -1;
  // Walls: big vertical planes among the rest.
  const restIdx = [];
  for (let i = 0; i < n; i++) if (label[i] !== -1) restIdx.push(i);
  const walls = [];
  if (restIdx.length > 100) {
    const sub = restIdx.map((i) => P[i]);
    for (const pl of findPlanes(sub, wallTol, { maxPlanes: 3, minFraction: 0.08 })) {
      if (Math.abs(pl.n.y) > 0.2) continue;
      const members = pl.members.map((k) => restIdx[k]);
      let nrm = { x: pl.n.x, y: 0, z: pl.n.z };
      nrm = M.norm(nrm);
      // Normal toward the webcam.
      if (M.dot(nrm, M.sub(cloud.camera.position, P[members[0]])) < 0) nrm = M.scale(nrm, -1);
      const side = { x: -nrm.z, y: 0, z: nrm.x };
      const along = members.map((i) => M.dot(side, P[i]));
      const a0 = quantile(along, 0.01);
      const a1 = quantile(along, 0.99);
      const top = quantile(members.map((i) => P[i].y), 0.99);
      // A wall is wide and reaches up; a large box side is not.
      if (a1 - a0 < 0.5 || top < 0.4) continue;
      for (const i of members) label[i] = -2;
      walls.push({ normal: nrm, along: [a0, a1], top, points: members.length, offset: M.dot(nrm, P[members[0]]) });
    }
  }
  // Objects: connected clusters on the webcam grid.
  const index = new Map();
  for (let i = 0; i < n; i++) if (label[i] === -3) index.set(cloud.pix[i], i);
  const W = cloud.width;
  const st = cloud.step;
  const objects = [];
  const minPts = minPoints || Math.max(30, Math.round(0.004 * n));
  const seen = new Uint8Array(n);
  for (const [, seed] of index) {
    if (seen[seed]) continue;
    const members = [];
    const queue = [seed];
    seen[seed] = 1;
    while (queue.length) {
      const i = queue.pop();
      members.push(i);
      const px = cloud.pix[i] % W;
      // 5x5 neighborhood: grazing surfaces decode in patches, with gaps of a sample or two.
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          if (!dx && !dy) continue;
          const x = px + dx * st;
          if (x < 0 || x >= W) continue;
          const j = index.get(cloud.pix[i] + dy * st * W + dx * st);
          if (j === undefined || seen[j]) continue;
          if (M.len(M.sub(P[i], P[j])) > join * Math.max(1, Math.hypot(dx, dy))) continue;
          seen[j] = 1;
          queue.push(j);
        }
      }
    }
    if (members.length < minPts) continue;
    objects.push(members);
  }
  objects.sort((a, b) => b.length - a.length);
  objects.forEach((m, k) => m.forEach((i) => (label[i] = k)));
  return { label, objects, walls, points: P };
}

/** Primitive for a cluster of world points (an object standing on the floor or on something). */
function fitObject(pts, { force = null } = {}) {
  const ys = pts.map((p) => p.y);
  const top = quantile(ys, 0.99);
  const low = quantile(ys, 0.01);
  const bottom = low < 0.05 ? 0 : low;
  const box = fitCuboid(pts, bottom, top);
  const cyl = fitCylinder(pts, bottom, top);
  const topSeen = pts.filter((p) => p.y > top - Math.max(0.01, 0.05 * (top - bottom))).length / pts.length;
  const pick = force === 'cuboid' || !cyl ? box : force === 'cylinder' ? cyl : cyl.rms < 0.7 * box.rms ? cyl : box;
  const notes = [];
  if (topSeen < 0.05) notes.push('top not seen: the depth (front to back) is a guess');
  if (bottom > 0) notes.push(`does not reach the floor (bottom at ${r3(bottom)} m): it stands on something, or its lower part is hidden`);
  const shape = { type: pick.type, position: { x: r3(pick.position.x), y: r3(pick.position.y), z: r3(pick.position.z) } };
  if (pick.type === 'cuboid') Object.assign(shape, { rotation: pick.rotation, size: { x: r3(pick.size.x), y: r3(pick.size.y), z: r3(pick.size.z) } });
  else Object.assign(shape, { radius: r3(pick.radius), height: r3(pick.height) });
  const alt = pick === box ? cyl : box;
  return { shape, rmsMm: r1(pick.rms * 1000), alternative: alt ? { type: alt.type, rmsMm: r1(alt.rms * 1000) } : null, notes };
}

/** The proposal: walls and objects with primitives, in world coordinates. */
function propose(cloud, opts = {}) {
  const seg = segmentCloud(cloud, opts);
  const objects = seg.objects.map((members, k) => {
    const pts = members.map((i) => seg.points[i]);
    const f = fitObject(pts);
    const px = members.map((i) => cloud.pix[i] % cloud.width);
    const py = members.map((i) => Math.floor(cloud.pix[i] / cloud.width));
    return {
      id: `obj${k + 1}`,
      label: k + 1,
      shape: f.shape,
      points: members.length,
      rmsMm: f.rmsMm,
      alternative: f.alternative,
      notes: f.notes,
      webcam: { x: Math.round(median(px)), y: Math.round(median(py)) },
    };
  });
  const walls = seg.walls.map((w, k) => {
    const mid = (w.along[0] + w.along[1]) / 2;
    const side = { x: -w.normal.z, y: 0, z: w.normal.x };
    const T = 0.02;
    // The wall's surface is at offset along the normal; the cuboid sits behind it.
    const c = M.add(M.scale(side, mid), M.scale(w.normal, w.offset - T / 2));
    const yaw = (Math.atan2(-w.normal.x, w.normal.z) / DEG) * -1;
    return {
      id: `wall${k + 1}`,
      label: `W${k + 1}`,
      shape: { type: 'cuboid', position: { x: r3(c.x), y: r3(w.top / 2), z: r3(c.z) }, rotation: { x: 0, y: r1(yaw), z: 0 }, size: { x: r3(w.along[1] - w.along[0]), y: r3(w.top), z: T } },
      points: w.points,
    };
  });
  let floorPts = 0;
  let noise = 0;
  for (const l of seg.label) if (l === -1) floorPts++;
  else if (l === -3) noise++;
  return { objects, walls, floorPoints: floorPts, unassigned: noise, label: seg.label };
}

module.exports = { relativePoseOnce, rotvec, rotvecOf, localRay, correspondences, eightPoint, svd3, relativePose, findPlanes, fitPlane, selfCalibrate, segmentCloud, fitObject, fitCuboid, fitCylinder, propose };
