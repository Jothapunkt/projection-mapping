'use strict';
// Camera / projector model and the solvers used by the automatic calibration.
//
// A "view" is anything that projects the world onto an image the way the app's projector camera
// does (see applyProjector in src/renderer/shared/scene.js):
//   { position:{x,y,z}, rotation:{x,y,z} (degrees, YXZ order), fov (vertical, degrees),
//     lensShift:{x,y} (fraction of the image), width, height (pixels) }
// The camera looks down -Z, +Y is up in the image. Pixel (0,0) is the top-left corner of the image,
// pixel centers are at +0.5.

const DEG = Math.PI / 180;

// ---------- small vector / matrix helpers (3x3 matrices are arrays of 9, row-major) ----------
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a) => Math.hypot(a.x, a.y, a.z);
const norm = (a) => scale(a, 1 / (len(a) || 1));

function mat3Mul(a, b) {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}
const mat3T = (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const mat3Vec = (m, v) => ({ x: m[0] * v.x + m[1] * v.y + m[2] * v.z, y: m[3] * v.x + m[4] * v.y + m[5] * v.z, z: m[6] * v.x + m[7] * v.y + m[8] * v.z });

/** Rotation matrix for Euler angles in degrees, YXZ order (same as three.js 'YXZ'): R = Ry * Rx * Rz. */
function rotationMatrix(rot) {
  const [a, b, g] = [rot.x * DEG, rot.y * DEG, rot.z * DEG];
  const [ca, sa, cb, sb, cg, sg] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(g), Math.sin(g)];
  const Rx = [1, 0, 0, 0, ca, -sa, 0, sa, ca];
  const Ry = [cb, 0, sb, 0, 1, 0, -sb, 0, cb];
  const Rz = [cg, -sg, 0, sg, cg, 0, 0, 0, 1];
  return mat3Mul(mat3Mul(Ry, Rx), Rz);
}

/** Inverse of rotationMatrix: Euler angles (degrees, YXZ) from a rotation matrix. */
function eulerFromMatrix(m) {
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  const x = Math.asin(-clamp(m[5]));
  let y;
  let z;
  if (Math.abs(m[5]) < 0.9999999) {
    y = Math.atan2(m[2], m[8]);
    z = Math.atan2(m[3], m[4]);
  } else {
    y = Math.atan2(-m[6], m[0]);
    z = 0;
  }
  return { x: x / DEG, y: y / DEG, z: z / DEG };
}

/** Project a world point into a view. Returns { x, y } in pixels, or null if it is behind the view. */
function project(view, p) {
  const R = view._R || rotationMatrix(view.rotation);
  const c = mat3Vec(mat3T(R), sub(p, view.position));
  if (c.z > -1e-9) return null;
  const f = 1 / Math.tan((view.fov * DEG) / 2);
  const aspect = view.width / view.height;
  const ls = view.lensShift || { x: 0, y: 0 };
  const nx = (f / aspect) * (c.x / -c.z) - 2 * ls.x;
  const ny = f * (c.y / -c.z) - 2 * ls.y;
  return { x: ((nx + 1) / 2) * view.width, y: ((1 - ny) / 2) * view.height };
}

/** World-space ray through a pixel of a view: { origin, dir } (dir normalized). */
function pixelRay(view, px, py) {
  const R = view._R || rotationMatrix(view.rotation);
  const f = 1 / Math.tan((view.fov * DEG) / 2);
  const aspect = view.width / view.height;
  const ls = view.lensShift || { x: 0, y: 0 };
  const nx = (2 * px) / view.width - 1;
  const ny = 1 - (2 * py) / view.height;
  const d = { x: ((nx + 2 * ls.x) * aspect) / f, y: (ny + 2 * ls.y) / f, z: -1 };
  return { origin: { ...view.position }, dir: norm(mat3Vec(R, d)) };
}

/** Cache the rotation matrix on a view object (speeds up projecting many points). */
function prepared(view) {
  return { ...view, _R: rotationMatrix(view.rotation) };
}

// ---------- linear algebra ----------
/** Solve A x = b (A: n x n array of rows) with partial pivoting. Returns null if singular. */
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const k = M[r][c] / M[c][c];
      if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j];
    x[r] = s / M[r][r];
  }
  return x.every(Number.isFinite) ? x : null;
}

/** Eigen decomposition of a symmetric matrix (Jacobi). Returns { values, vectors } with vectors[k] the k-th eigenvector. */
function symEigen(S) {
  const n = S.length;
  const a = S.map((r) => r.slice());
  const v = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j];
    if (off < 1e-22) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-300) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: a.map((r, i) => r[i]), vectors: Array.from({ length: n }, (_, k) => v.map((r) => r[k])) };
}

/** How flat a point set is: smallest / largest spread (0 = all on one plane). */
function planarity(pts) {
  const n = pts.length;
  if (n < 4) return 0;
  const m = pts.reduce((s, p) => add(s, p), { x: 0, y: 0, z: 0 });
  const c = scale(m, 1 / n);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pts) {
    const d = [p.x - c.x, p.y - c.y, p.z - c.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += d[i] * d[j];
  }
  const vals = symEigen(C).values.map(Math.abs).sort((a, b) => a - b);
  return vals[2] > 0 ? Math.sqrt(vals[0] / vals[2]) : 0;
}

// ---------- DLT: a first guess of a view from >= 6 non-coplanar 3D-2D pairs ----------
function dlt(P3, P2, width, height) {
  const n = P3.length;
  if (n < 6) return null;
  // Hartley normalization.
  const c2 = P2.reduce((s, p) => ({ x: s.x + p.x / n, y: s.y + p.y / n }), { x: 0, y: 0 });
  const d2 = P2.reduce((s, p) => s + Math.hypot(p.x - c2.x, p.y - c2.y), 0) / n || 1;
  const s2 = Math.SQRT2 / d2;
  const c3 = scale(P3.reduce((s, p) => add(s, p), { x: 0, y: 0, z: 0 }), 1 / n);
  const d3 = P3.reduce((s, p) => s + len(sub(p, c3)), 0) / n || 1;
  const s3 = Math.sqrt(3) / d3;
  const AtA = Array.from({ length: 12 }, () => new Array(12).fill(0));
  const addRow = (r) => {
    for (let i = 0; i < 12; i++) if (r[i]) for (let j = 0; j < 12; j++) AtA[i][j] += r[i] * r[j];
  };
  for (let i = 0; i < n; i++) {
    const X = [(P3[i].x - c3.x) * s3, (P3[i].y - c3.y) * s3, (P3[i].z - c3.z) * s3, 1];
    const u = (P2[i].x - c2.x) * s2;
    const v = (P2[i].y - c2.y) * s2;
    addRow([...X, 0, 0, 0, 0, ...X.map((x) => -u * x)]);
    addRow([0, 0, 0, 0, ...X, ...X.map((x) => -v * x)]);
  }
  const { values, vectors } = symEigen(AtA);
  let k = 0;
  for (let i = 1; i < 12; i++) if (values[i] < values[k]) k = i;
  const p = vectors[k];
  const Pn = [p.slice(0, 4), p.slice(4, 8), p.slice(8, 12)];
  // Undo normalization: P = T2^-1 * Pn * T3
  const T2inv = [[1 / s2, 0, c2.x], [0, 1 / s2, c2.y], [0, 0, 1]];
  const T3 = [[s3, 0, 0, -s3 * c3.x], [0, s3, 0, -s3 * c3.y], [0, 0, s3, -s3 * c3.z], [0, 0, 0, 1]];
  const mul = (A, B) => A.map((row) => B[0].map((_, j) => row.reduce((s, a, i) => s + a * B[i][j], 0)));
  const P = mul(mul(T2inv, Pn), T3);
  return viewFromProjectionMatrix(P, width, height);
}

/** Decompose a 3x4 pinhole matrix (pixel y down) into the app's view parameters. */
function viewFromProjectionMatrix(P, width, height) {
  let M = [P[0][0], P[0][1], P[0][2], P[1][0], P[1][1], P[1][2], P[2][0], P[2][1], P[2][2]];
  let p4 = [P[0][3], P[1][3], P[2][3]];
  const det = M[0] * (M[4] * M[8] - M[5] * M[7]) - M[1] * (M[3] * M[8] - M[5] * M[6]) + M[2] * (M[3] * M[7] - M[4] * M[6]);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-300) return null;
  if (det < 0) {
    M = M.map((x) => -x);
    p4 = p4.map((x) => -x);
  }
  const Mi = inv3(M);
  if (!Mi) return null;
  const C = mat3Vec(Mi, { x: -p4[0], y: -p4[1], z: -p4[2] });
  // M = K R  <=>  M^-1 = R^T K^-1 = Q U (QR decomposition of M^-1, Gram-Schmidt on columns).
  const col = (m, j) => ({ x: m[j], y: m[3 + j], z: m[6 + j] });
  const a = [col(Mi, 0), col(Mi, 1), col(Mi, 2)];
  const q0 = norm(a[0]);
  const q1 = norm(sub(a[1], scale(q0, dot(q0, a[1]))));
  const q2 = norm(sub(sub(a[2], scale(q0, dot(q0, a[2]))), scale(q1, dot(q1, a[2]))));
  const U = [dot(q0, a[0]), dot(q0, a[1]), dot(q0, a[2]), 0, dot(q1, a[1]), dot(q1, a[2]), 0, 0, dot(q2, a[2])];
  const K = inv3(U);
  if (!K) return null;
  // R = Q^T (rows are q0, q1, q2), camera frame in computer-vision convention (x right, y down, z forward).
  const Rcv = [q0.x, q0.y, q0.z, q1.x, q1.y, q1.z, q2.x, q2.y, q2.z];
  const F = [1, 0, 0, 0, -1, 0, 0, 0, -1];
  const Rwc = mat3Mul(mat3T(Rcv), F);
  const k = K[8];
  const fx = K[0] / k;
  const fy = K[4] / k;
  const cx = K[2] / k;
  const cy = K[5] / k;
  const f = (Math.abs(fx) + Math.abs(fy)) / height;
  const view = {
    position: C,
    rotation: eulerFromMatrix(Rwc),
    fov: (2 * Math.atan(1 / f)) / DEG,
    lensShift: { x: 0.5 - cx / width, y: cy / height - 0.5 },
    width,
    height,
  };
  const ok = [C.x, C.y, C.z, view.fov, view.lensShift.x, view.lensShift.y].every(Number.isFinite);
  return ok && view.fov > 0.5 && view.fov < 170 ? view : null;
}

function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-300) return null;
  const s = 1 / det;
  return [A * s, -(b * i - c * h) * s, (b * f - c * e) * s, B * s, (a * i - c * g) * s, -(a * f - c * d) * s, C * s, -(a * h - b * g) * s, (a * e - b * d) * s];
}

// ---------- Levenberg-Marquardt over view parameters ----------
// Parameter vector: [pos.x, pos.y, pos.z, rot.x, rot.y, rot.z, fov, lensShift.x, lensShift.y]
const PARAMS = ['position.x', 'position.y', 'position.z', 'rotation.x', 'rotation.y', 'rotation.z', 'fov', 'lensShift.x', 'lensShift.y'];
const STEPS = [1e-5, 1e-5, 1e-5, 1e-4, 1e-4, 1e-4, 1e-4, 1e-6, 1e-6];
const toVec = (v) => [v.position.x, v.position.y, v.position.z, v.rotation.x, v.rotation.y, v.rotation.z, v.fov, v.lensShift?.x || 0, v.lensShift?.y || 0];
const fromVec = (x, base) => ({
  ...base,
  _R: undefined,
  position: { x: x[0], y: x[1], z: x[2] },
  rotation: { x: x[3], y: x[4], z: x[5] },
  fov: x[6],
  lensShift: { x: x[7], y: x[8] },
});

/** Reprojection errors in pixels for each pair (Infinity if the point is behind the view). */
function reprojectionErrors(view, P3, P2) {
  const v = prepared(view);
  return P3.map((p, i) => {
    const q = project(v, p);
    return q ? Math.hypot(q.x - P2[i].x, q.y - P2[i].y) : Infinity;
  });
}

/**
 * Refine a view so the 3D points project onto the 2D points (least squares, Levenberg-Marquardt).
 * free: names from PARAMS that may change (default: all).
 */
function refineView(view, P3, P2, { free = PARAMS, maxIter = 200, fovRange = null } = {}) {
  const idx = free.map((n) => PARAMS.indexOf(n)).filter((i) => i >= 0);
  const BEHIND = 1e4;
  const residuals = (x) => {
    const v = prepared(fromVec(x, view));
    if (!(v.fov > 0.5 && v.fov < 170)) return null;
    const r = new Array(P3.length * 2);
    for (let i = 0; i < P3.length; i++) {
      const q = project(v, P3[i]);
      r[2 * i] = q ? q.x - P2[i].x : BEHIND;
      r[2 * i + 1] = q ? q.y - P2[i].y : BEHIND;
    }
    if (fovRange) r.push(fovPenalty(v.fov, fovRange));
    return r;
  };
  if (fovRange) view = { ...view, fov: clampFov(view.fov, fovRange) };
  const { x, cost } = levenberg(residuals, toVec(view), idx, STEPS, { maxIter });
  const out = fromVec(x, view);
  delete out._R;
  return { view: out, rms: Math.sqrt(cost / Math.max(1, P3.length)) };
}

/** Residual that grows steeply when the fov leaves the allowed [min, max] range (degrees). */
function fovPenalty(fov, range) {
  if (!range) return 0;
  const over = fov > range[1] ? fov - range[1] : fov < range[0] ? range[0] - fov : 0;
  return over * 1000;
}
const clampFov = (fov, range) => (range ? Math.max(range[0], Math.min(range[1], fov)) : fov);

/**
 * Generic Levenberg-Marquardt with a numerical (central difference) Jacobian.
 * residuals(x) -> array (or null if x is invalid); idx = indices of x to optimize; steps[i] = difference step.
 */
function levenberg(residuals, x0, idx, steps, { maxIter = 200 } = {}) {
  const cost = (r) => (r ? r.reduce((s, e) => s + e * e, 0) : Infinity);
  let x = x0.slice();
  let r = residuals(x);
  let c = cost(r);
  let lambda = 1e-3;
  for (let it = 0; it < maxIter && Number.isFinite(c); it++) {
    const J = idx.map((k) => {
      const h = steps[k];
      const xp = x.slice();
      const xm = x.slice();
      xp[k] += h;
      xm[k] -= h;
      const rp = residuals(xp);
      const rm = residuals(xm);
      return rp && rm ? rp.map((e, i) => (e - rm[i]) / (2 * h)) : r.map(() => 0);
    });
    const m = idx.length;
    const A = Array.from({ length: m }, (_, i) => Array.from({ length: m }, (_, j) => J[i].reduce((s, e, t) => s + e * J[j][t], 0)));
    const g = J.map((col) => col.reduce((s, e, t) => s + e * r[t], 0));
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const Ad = A.map((row, i) => row.map((e, j) => (i === j ? e + lambda * (e || 1e-9) + 1e-12 : e)));
      const d = solveLinear(Ad, g.map((e) => -e));
      if (!d) {
        lambda *= 10;
        continue;
      }
      const xn = x.slice();
      idx.forEach((k, i) => (xn[k] += d[i]));
      const rn = residuals(xn);
      const cn = cost(rn);
      if (cn < c) {
        const rel = (c - cn) / (c || 1);
        x = xn;
        r = rn;
        c = cn;
        lambda = Math.max(1e-12, lambda / 3);
        improved = true;
        if (rel < 1e-12) it = maxIter;
        break;
      }
      lambda *= 4;
    }
    if (!improved) break;
  }
  return { x, cost: c, residuals: r };
}

const median = (arr) => {
  const s = arr.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return Infinity;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Robustly solve a view from 3D-2D pairs that may contain outliers.
 * RANSAC over DLT (if the points are not all on one plane), then iterative LM refinement on the inliers.
 * guesses: extra starting views (e.g. the current projector pose).
 */
function solveViewRobust(P3, P2, { width, height, guesses = [], free = PARAMS, threshold, iterations = 400, rng = Math.random, fovRange = null } = {}) {
  const n = P3.length;
  const thr = threshold || Math.max(2, 0.008 * Math.max(width, height));
  const candidates = [];
  for (const g of guesses) if (g) candidates.push({ ...g, width, height });
  const flat = planarity(P3) < 0.02;
  if (!flat && n >= 6) {
    const full = dlt(P3, P2, width, height);
    if (full) candidates.push(full);
    for (let it = 0; it < iterations && n > 6; it++) {
      const pick = new Set();
      while (pick.size < 6) pick.add(Math.floor(rng() * n));
      const ids = [...pick];
      const v = dlt(ids.map((i) => P3[i]), ids.map((i) => P2[i]), width, height);
      if (v) candidates.push(v);
    }
  }
  if (!candidates.length) return null;
  // MSAC: score candidates by truncated squared error, then fully refine the best few and keep the
  // one with the lowest truncated error at a tight threshold.
  const msac = (e, T) => e.reduce((sum, x) => sum + Math.min(x, T) ** 2, 0);
  const scored = candidates.map((v) => (fovRange ? { ...v, fov: clampFov(v.fov, fovRange) } : v)).map((v) => ({ v, score: msac(reprojectionErrors(v, P3, P2), thr * 2) })).sort((a, b) => a.score - b.score);
  const poseOnly = free.filter((p) => p.startsWith('position') || p.startsWith('rotation'));
  // Refine with a shrinking inlier threshold (never growing again), so points that are a few pixels
  // off (e.g. dots on an unmodeled wall right next to the floor) cannot pull the fit toward themselves.
  const refine = (start) => {
    let view = start;
    let inl = null;
    let t = thr * 2;
    for (let round = 0; round < 25; round++) {
      const e = reprojectionErrors(view, P3, P2);
      const next = e.map((x) => x < t);
      if (next.filter(Boolean).length < Math.min(6, n)) break;
      const sel = (arr) => arr.filter((_, i) => next[i]);
      if (round === 0 && poseOnly.length < free.length) view = refineView(view, sel(P3), sel(P2), { free: poseOnly, fovRange }).view;
      view = refineView(view, sel(P3), sel(P2), { free, fovRange }).view;
      const same = inl && inl.every((x, i) => x === next[i]);
      inl = next;
      const e2 = reprojectionErrors(view, P3, P2).filter((_, i) => next[i]);
      const target = Math.max(0.75, 3 * 1.4826 * median(e2));
      const nt = Math.max(target, t * 0.7);
      if (same && nt >= t) break;
      t = Math.min(t, nt);
    }
    return inl && { view, inliers: inl };
  };
  let best = null;
  const tight = Math.max(1.5, thr / 4);
  for (const c of scored.slice(0, 8)) {
    const r = refine(c.v);
    if (!r) continue;
    const errors = reprojectionErrors(r.view, P3, P2);
    const score = msac(errors, tight);
    if (!best || score < best.score) best = { ...r, errors, score };
  }
  if (!best) return null;
  // Final inlier set at a tight threshold around the best solution, refined once more.
  const med = median(best.errors.filter((_, i) => best.inliers[i]));
  const t = Math.max(1, 3 * 1.4826 * med);
  const inliers = best.errors.map((x) => x < t);
  if (inliers.filter(Boolean).length >= Math.min(6, n)) {
    const sel = (arr) => arr.filter((_, i) => inliers[i]);
    const view = refineView(best.view, sel(P3), sel(P2), { free, fovRange }).view;
    return { view, inliers, errors: reprojectionErrors(view, P3, P2) };
  }
  return { view: best.view, inliers: best.inliers, errors: best.errors };
}

function stats(errors, mask) {
  const e = errors.filter((x, i) => (!mask || mask[i]) && Number.isFinite(x));
  if (!e.length) return { count: 0, rms: null, median: null, max: null };
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return {
    count: e.length,
    rms: r3(Math.sqrt(e.reduce((s, x) => s + x * x, 0) / e.length)),
    median: r3(median(e)),
    max: r3(Math.max(...e)),
  };
}

module.exports = {
  DEG,
  PARAMS,
  sub,
  add,
  scale,
  dot,
  len,
  norm,
  mat3Mul,
  mat3T,
  mat3Vec,
  rotationMatrix,
  eulerFromMatrix,
  project,
  pixelRay,
  prepared,
  solveLinear,
  symEigen,
  planarity,
  dlt,
  refineView,
  levenberg,
  fovPenalty,
  clampFov,
  toVec,
  fromVec,
  STEPS,
  reprojectionErrors,
  solveViewRobust,
  median,
  stats,
};
