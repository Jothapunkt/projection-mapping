'use strict';
// Webcam lens calibration: find a printed checkerboard in webcam frames, solve the camera's
// intrinsics and lens distortion from several views (Zhang's method + Levenberg-Marquardt), and
// undistort frames so every later step (dots, landmarks, Gray-code scan, reconstruction) works on an
// ideal pinhole image.
//
// Lens model (OpenCV convention), normalized coordinates x = (u - cx) / fx, y = (v - cy) / fy:
//   r2 = x² + y², radial = 1 + k1 r2 + k2 r2² + k3 r2³
//   xd = x radial + 2 p1 x y + p2 (r2 + 2 x²),  yd = y radial + p1 (r2 + 2 y²) + 2 p2 x y
//   u = fx xd + cx, v = fy yd + cy
//
// Pixel coordinates: the center of pixel (i, j) is at (i, j).
//
// The undistorted image has the same size as the frame, square pixels, the principal point in the
// middle and focal length (fx + fy) / 2, so it is exactly a camera with fov = 2 atan(h / 2f) and no
// lens shift.

const { solveLinear, symEigen } = require('./math');

// ---------------------------------------------------------------------------------------------
// Image helpers
// ---------------------------------------------------------------------------------------------
function grayOf(frame) {
  const { width: w, height: h, data } = frame;
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  return g;
}

function blur(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += k[i + r] * src[y * w + Math.min(w - 1, Math.max(0, x + i))];
      tmp[y * w + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += k[i + r] * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x];
      out[y * w + x] = s;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Checkerboard detection: saddle points (inner corners) grown into a cols x rows grid
// ---------------------------------------------------------------------------------------------

/** Saddle points of the smoothed image: where the Hessian determinant is strongly negative. */
function saddlePoints(g, w, h, sigma) {
  const s = blur(g, w, h, sigma);
  const resp = new Float32Array(w * h);
  let max = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      const ixx = s[i - 1] - 2 * s[i] + s[i + 1];
      const iyy = s[i - w] - 2 * s[i] + s[i + w];
      const ixy = (s[i + w + 1] - s[i + w - 1] - s[i - w + 1] + s[i - w - 1]) / 4;
      const r = -(ixx * iyy - ixy * ixy);
      if (r > 0) {
        resp[i] = r;
        if (r > max) max = r;
      }
    }
  }
  const thr = max * 0.04;
  const nms = Math.max(3, Math.round(sigma * 2.5));
  const pts = [];
  for (let y = nms; y < h - nms; y++) {
    for (let x = nms; x < w - nms; x++) {
      const v = resp[y * w + x];
      if (v < thr) continue;
      let isMax = true;
      for (let dy = -nms; dy <= nms && isMax; dy++) {
        for (let dx = -nms; dx <= nms; dx++) {
          const o = resp[(y + dy) * w + x + dx];
          if (o > v || (o === v && (dy < 0 || (dy === 0 && dx < 0)))) {
            isMax = false;
            break;
          }
        }
      }
      if (!isMax) continue;
      const ref = refineSaddle(s, w, h, x, y);
      if (ref) pts.push({ x: ref.x, y: ref.y, score: v });
    }
  }
  return pts;
}

/** Sub-pixel saddle: fit I = a x² + b x y + c y² + d x + e y + f in a 5x5 window, iterate. */
function refineSaddle(s, w, h, x0, y0) {
  let cx = x0;
  let cy = y0;
  for (let it = 0; it < 4; it++) {
    const ix = Math.round(cx);
    const iy = Math.round(cy);
    if (ix < 3 || iy < 3 || ix >= w - 3 || iy >= h - 3) return null;
    const AtA = Array.from({ length: 6 }, () => new Array(6).fill(0));
    const Atb = new Array(6).fill(0);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const row = [dx * dx, dx * dy, dy * dy, dx, dy, 1];
        const val = s[(iy + dy) * w + ix + dx];
        for (let i = 0; i < 6; i++) {
          Atb[i] += row[i] * val;
          for (let j = 0; j < 6; j++) AtA[i][j] += row[i] * row[j];
        }
      }
    }
    const c = solveLinear(AtA, Atb);
    if (!c) return null;
    const [a, b, cc, d, e] = c;
    const det = 4 * a * cc - b * b;
    if (det >= 0) return null; // not a saddle
    const ox = (-2 * cc * d + b * e) / det;
    const oy = (-2 * a * e + b * d) / det;
    if (Math.abs(ox) > 2 || Math.abs(oy) > 2) return null;
    cx = ix + ox;
    cy = iy + oy;
    if (Math.abs(ox) <= 0.5 && Math.abs(oy) <= 0.5) return { x: cx, y: cy };
  }
  return { x: cx, y: cy };
}

/**
 * Refine a corner: at the true corner, every gradient in the window is perpendicular to the vector
 * from the corner to its pixel, so q = (Σ w g gᵀ)⁻¹ Σ w g gᵀ p.
 */
function cornerSubPix(s, w, h, p0, r) {
  let q = { x: p0.x, y: p0.y };
  const sig2 = 2 * (r / 2) * (r / 2);
  for (let it = 0; it < 30; it++) {
    const ix = Math.round(q.x);
    const iy = Math.round(q.y);
    if (ix - r - 1 < 0 || iy - r - 1 < 0 || ix + r + 1 >= w || iy + r + 1 >= h) return null;
    let a = 0;
    let b = 0;
    let c = 0;
    let bx = 0;
    let by = 0;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) continue; // gradients at the corner itself are undefined
        const x = ix + dx;
        const y = iy + dy;
        const i = y * w + x;
        const gx = (s[i + 1] - s[i - 1]) / 2;
        const gy = (s[i + w] - s[i - w]) / 2;
        const wt = Math.exp(-((x - q.x) ** 2 + (y - q.y) ** 2) / sig2);
        const gxx = wt * gx * gx;
        const gxy = wt * gx * gy;
        const gyy = wt * gy * gy;
        a += gxx;
        b += gxy;
        c += gyy;
        bx += gxx * x + gxy * y;
        by += gxy * x + gyy * y;
      }
    }
    const det = a * c - b * b;
    if (!(det > 1e-9)) return null;
    const nx = (c * bx - b * by) / det;
    const ny = (a * by - b * bx) / det;
    const move = Math.hypot(nx - q.x, ny - q.y);
    q = { x: nx, y: ny };
    if (Math.hypot(q.x - p0.x, q.y - p0.y) > r) return null;
    if (move < 0.005) break;
  }
  return q;
}

/** Grow a grid from a seed point over the candidates. Returns Map "i,j" -> point index. */
function growGrid(pts, seed, cell) {
  const n = pts.length;
  // Nearest neighbors of the seed define the two grid directions.
  const near = [];
  for (let k = 0; k < n; k++) {
    if (k === seed) continue;
    const dx = pts[k].x - pts[seed].x;
    const dy = pts[k].y - pts[seed].y;
    near.push({ k, dx, dy, d: Math.hypot(dx, dy) });
  }
  near.sort((a, b) => a.d - b.d);
  if (near.length < 4) return null;
  const e1 = near[0];
  const e2 = near.slice(1, 8).find((q) => Math.abs((q.dx * e1.dx + q.dy * e1.dy) / (q.d * e1.d)) < 0.5 && q.d < 2.5 * e1.d);
  if (!e2) return null;
  const basis = [
    { x: e1.dx, y: e1.dy },
    { x: e2.dx, y: e2.dy },
  ];
  const used = new Map([[seed, '0,0']]);
  const grid = new Map([['0,0', seed]]);
  const queue = [[0, 0]];
  const at = (i, j) => grid.get(`${i},${j}`);
  const findNear = (px, py, radius) => {
    let best = -1;
    let bd = radius;
    for (const c of cell(px, py, radius)) {
      if (used.has(c)) continue;
      const d = Math.hypot(pts[c].x - px, pts[c].y - py);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    return best;
  };
  while (queue.length) {
    const [i, j] = queue.shift();
    const p = pts[at(i, j)];
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di;
      const nj = j + dj;
      if (at(ni, nj) !== undefined) continue;
      // Prediction: continue the line through the previous point, else use the local step.
      let step = null;
      const prev = at(i - di, j - dj);
      if (prev !== undefined) step = { x: p.x - pts[prev].x, y: p.y - pts[prev].y };
      else {
        // The same step taken by a neighboring row / column, else the seed's grid direction.
        for (const o of [1, -1]) {
          const q0 = at(i + (dj ? o : 0), j + (di ? o : 0));
          const q1 = at(ni + (dj ? o : 0), nj + (di ? o : 0));
          if (q0 !== undefined && q1 !== undefined) {
            step = { x: pts[q1].x - pts[q0].x, y: pts[q1].y - pts[q0].y };
            break;
          }
        }
        if (!step) step = di !== 0 ? { x: basis[0].x * di, y: basis[0].y * di } : { x: basis[1].x * dj, y: basis[1].y * dj };
      }
      const len = Math.hypot(step.x, step.y);
      const k = findNear(p.x + step.x, p.y + step.y, 0.3 * len);
      if (k < 0) continue;
      used.set(k, `${ni},${nj}`);
      grid.set(`${ni},${nj}`, k);
      queue.push([ni, nj]);
    }
  }
  return grid;
}

/**
 * Find the inner corners of a checkerboard with cols x rows inner corners.
 * Returns { corners: [{x, y}] row by row (cols per row), sharpness } or null.
 */
function detectCheckerboard(frame, cols, rows, { sigma } = {}) {
  const g = grayOf(frame);
  // Try a few smoothing scales: fine for small or far boards, coarser against noise and texture.
  const base = Math.max(1.2, frame.width / 700);
  for (const sig of sigma ? [sigma] : [base, base * 1.6, base * 2.6]) {
    const found = detectAtScale(g, frame.width, frame.height, cols, rows, sig);
    if (found) return found;
  }
  return null;
}

function detectAtScale(g, w, h, cols, rows, sig) {
  const pts = saddlePoints(g, w, h, sig);
  if (pts.length < cols * rows) return null;
  // Spatial hash for neighbor search.
  const cs = Math.max(8, Math.round(w / 64));
  const buckets = new Map();
  pts.forEach((p, k) => {
    const key = `${Math.floor(p.x / cs)},${Math.floor(p.y / cs)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(k);
  });
  const cell = (x, y, r) => {
    const out = [];
    for (let gx = Math.floor((x - r) / cs); gx <= Math.floor((x + r) / cs); gx++) {
      for (let gy = Math.floor((y - r) / cs); gy <= Math.floor((y + r) / cs); gy++) out.push(...(buckets.get(`${gx},${gy}`) || []));
    }
    return out;
  };
  const order = pts.map((_, k) => k).sort((a, b) => pts[b].score - pts[a].score);
  for (const seed of order.slice(0, 40)) {
    const grid = growGrid(pts, seed, cell);
    if (!grid || grid.size < cols * rows) continue;
    const keys = [...grid.keys()].map((k) => k.split(',').map(Number));
    const is = keys.map((k) => k[0]);
    const js = keys.map((k) => k[1]);
    const [i0, i1, j0, j1] = [Math.min(...is), Math.max(...is), Math.min(...js), Math.max(...js)];
    const ni = i1 - i0 + 1;
    const nj = j1 - j0 + 1;
    let swap;
    if (ni === cols && nj === rows) swap = false;
    else if (ni === rows && nj === cols) swap = true;
    else continue;
    if (grid.size !== cols * rows) continue;
    // corners[j][i] with i along cols.
    const get = (i, j) => pts[grid.get(swap ? `${j + i0},${i + j0}` : `${i + i0},${j + j0}`)];
    let corners = [];
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) corners.push(get(i, j));
    corners = orient(corners, cols, rows);
    // Final accuracy from the gradients around each corner (like OpenCV's cornerSubPix).
    const spacing = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y);
    const gs = blur(g, w, h, 0.8);
    const radius = Math.max(3, Math.min(12, Math.round(spacing * 0.3)));
    corners = corners.map((p) => cornerSubPix(gs, w, h, p, radius) || p);
    return { corners: corners.map((p) => ({ x: p.x, y: p.y })), candidates: pts.length };
  }
  return null;
}

/** Consistent order: i to the right and j down in the image (same handedness), start near the top left. */
function orient(c, cols, rows) {
  const at = (cs, i, j) => cs[j * cols + i];
  const flipJ = (cs) => {
    const out = [];
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) out.push(at(cs, i, rows - 1 - j));
    return out;
  };
  const rot180 = (cs) => cs.slice().reverse();
  const e1 = { x: at(c, cols - 1, 0).x - at(c, 0, 0).x, y: at(c, cols - 1, 0).y - at(c, 0, 0).y };
  const e2 = { x: at(c, 0, rows - 1).x - at(c, 0, 0).x, y: at(c, 0, rows - 1).y - at(c, 0, 0).y };
  if (e1.x * e2.y - e1.y * e2.x < 0) c = flipJ(c);
  const first = c[0];
  const last = c[c.length - 1];
  if (first.x + first.y > last.x + last.y) c = rot180(c);
  return c;
}

// ---------------------------------------------------------------------------------------------
// Camera model
// ---------------------------------------------------------------------------------------------
function distortNormalized(L, x, y) {
  const r2 = x * x + y * y;
  const radial = 1 + (L.k1 || 0) * r2 + (L.k2 || 0) * r2 * r2 + (L.k3 || 0) * r2 * r2 * r2;
  const p1 = L.p1 || 0;
  const p2 = L.p2 || 0;
  return { x: x * radial + 2 * p1 * x * y + p2 * (r2 + 2 * x * x), y: y * radial + p1 * (r2 + 2 * y * y) + 2 * p2 * x * y };
}

/** Undistort normalized coordinates (iterative inverse). */
function undistortNormalized(L, xd, yd) {
  let x = xd;
  let y = yd;
  for (let i = 0; i < 20; i++) {
    const d = distortNormalized(L, x, y);
    const ex = d.x - xd;
    const ey = d.y - yd;
    x -= ex;
    y -= ey;
    if (Math.abs(ex) + Math.abs(ey) < 1e-10) break;
  }
  return { x, y };
}

const rodrigues = (r) => {
  const th = Math.hypot(r[0], r[1], r[2]);
  if (th < 1e-12) return [[1, -r[2], r[1]], [r[2], 1, -r[0]], [-r[1], r[0], 1]];
  const [kx, ky, kz] = [r[0] / th, r[1] / th, r[2] / th];
  const c = Math.cos(th);
  const s = Math.sin(th);
  const v = 1 - c;
  return [
    [c + kx * kx * v, kx * ky * v - kz * s, kx * kz * v + ky * s],
    [ky * kx * v + kz * s, c + ky * ky * v, ky * kz * v - kx * s],
    [kz * kx * v - ky * s, kz * ky * v + kx * s, c + kz * kz * v],
  ];
};

function rotToRodrigues(R) {
  const tr = R[0][0] + R[1][1] + R[2][2];
  const th = Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2)));
  if (th < 1e-9) return [0, 0, 0];
  if (Math.PI - th < 1e-6) {
    // 180°: axis from the diagonal.
    const x = Math.sqrt(Math.max(0, (R[0][0] + 1) / 2));
    const y = Math.sqrt(Math.max(0, (R[1][1] + 1) / 2)) * Math.sign(R[0][1] || 1);
    const z = Math.sqrt(Math.max(0, (R[2][2] + 1) / 2)) * Math.sign(R[0][2] || 1);
    return [x * th, y * th, z * th];
  }
  const k = th / (2 * Math.sin(th));
  return [(R[2][1] - R[1][2]) * k, (R[0][2] - R[2][0]) * k, (R[1][0] - R[0][1]) * k];
}

/** Project a model point (X, Y, 0) with intrinsics L and extrinsics (rvec, t). */
function projectPoint(L, R, t, X, Y) {
  const xc = R[0][0] * X + R[0][1] * Y + t[0];
  const yc = R[1][0] * X + R[1][1] * Y + t[1];
  const zc = R[2][0] * X + R[2][1] * Y + t[2];
  if (zc <= 1e-9) return null;
  const d = distortNormalized(L, xc / zc, yc / zc);
  return { x: L.fx * d.x + L.cx, y: L.fy * d.y + L.cy };
}

// ---------------------------------------------------------------------------------------------
// Calibration
// ---------------------------------------------------------------------------------------------

/** Homography model (X, Y) -> image (u, v), normalized DLT. Returns 3x3 rows. */
function homography(model, image) {
  const norm = (pts) => {
    const mx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const my = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const md = pts.reduce((s, p) => s + Math.hypot(p.x - mx, p.y - my), 0) / pts.length || 1;
    const k = Math.SQRT2 / md;
    return { T: [[k, 0, -k * mx], [0, k, -k * my], [0, 0, 1]], f: (p) => ({ x: (p.x - mx) * k, y: (p.y - my) * k }) };
  };
  const nm = norm(model);
  const ni = norm(image);
  const A = Array.from({ length: 9 }, () => new Array(9).fill(0));
  for (let k = 0; k < model.length; k++) {
    const m = nm.f(model[k]);
    const p = ni.f(image[k]);
    const rows = [
      [-m.x, -m.y, -1, 0, 0, 0, p.x * m.x, p.x * m.y, p.x],
      [0, 0, 0, -m.x, -m.y, -1, p.y * m.x, p.y * m.y, p.y],
    ];
    for (const r of rows) for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) A[i][j] += r[i] * r[j];
  }
  const { values, vectors } = symEigen(A);
  let best = 0;
  for (let i = 1; i < 9; i++) if (values[i] < values[best]) best = i;
  const h = vectors[best];
  const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], h[8]]];
  // H = Ti^-1 Hn Tm
  const Ti = ni.T;
  const TiInv = [[1 / Ti[0][0], 0, -Ti[0][2] / Ti[0][0]], [0, 1 / Ti[1][1], -Ti[1][2] / Ti[1][1]], [0, 0, 1]];
  const H = mul3(mul3(TiInv, Hn), nm.T);
  const s = H[2][2] || 1;
  return H.map((r) => r.map((v) => v / s));
}

const mul3 = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));

/** Intrinsics from homographies (Zhang). Needs 3+ views; null if the solution is not valid. */
function zhangIntrinsics(Hs) {
  const v = (H, i, j) => {
    const hi = [H[0][i], H[1][i], H[2][i]];
    const hj = [H[0][j], H[1][j], H[2][j]];
    return [hi[0] * hj[0], hi[0] * hj[1] + hi[1] * hj[0], hi[1] * hj[1], hi[2] * hj[0] + hi[0] * hj[2], hi[2] * hj[1] + hi[1] * hj[2], hi[2] * hj[2]];
  };
  const S = Array.from({ length: 6 }, () => new Array(6).fill(0));
  for (const H of Hs) {
    const a = v(H, 0, 1);
    const v11 = v(H, 0, 0);
    const v22 = v(H, 1, 1);
    const b = v11.map((x, i) => x - v22[i]);
    for (const r of [a, b]) for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) S[i][j] += r[i] * r[j];
  }
  const { values, vectors } = symEigen(S);
  let k = 0;
  for (let i = 1; i < 6; i++) if (values[i] < values[k]) k = i;
  let [B11, B12, B22, B13, B23, B33] = vectors[k];
  if (B11 < 0) [B11, B12, B22, B13, B23, B33] = [-B11, -B12, -B22, -B13, -B23, -B33];
  const den = B11 * B22 - B12 * B12;
  if (!(den > 0)) return null;
  const v0 = (B12 * B13 - B11 * B23) / den;
  const lambda = B33 - (B13 * B13 + v0 * (B12 * B13 - B11 * B23)) / B11;
  const alpha2 = lambda / B11;
  const beta2 = (lambda * B11) / den;
  if (!(alpha2 > 0) || !(beta2 > 0)) return null;
  const fx = Math.sqrt(alpha2);
  const fy = Math.sqrt(beta2);
  const u0 = (-B13 * fx * fx) / lambda; // zero skew
  return { fx, fy, cx: u0, cy: v0 };
}

/** Extrinsics of a view from its homography and the intrinsics (no distortion). */
function extrinsics(H, L) {
  const Kinv = (p) => [(p[0] - L.cx * p[2]) / L.fx, (p[1] - L.cy * p[2]) / L.fy, p[2]];
  const col = (i) => Kinv([H[0][i], H[1][i], H[2][i]]);
  const h1 = col(0);
  const h2 = col(1);
  const h3 = col(2);
  const l = 1 / Math.hypot(...h1);
  let r1 = h1.map((x) => x * l);
  let r2 = h2.map((x) => x * l);
  let t = h3.map((x) => x * l);
  if (t[2] < 0) {
    r1 = r1.map((x) => -x);
    r2 = r2.map((x) => -x);
    t = t.map((x) => -x);
  }
  // Orthonormalize (Gram-Schmidt).
  const n1 = Math.hypot(...r1);
  r1 = r1.map((x) => x / n1);
  const d = r1[0] * r2[0] + r1[1] * r2[1] + r1[2] * r2[2];
  r2 = r2.map((x, i) => x - d * r1[i]);
  const n2 = Math.hypot(...r2);
  r2 = r2.map((x) => x / n2);
  const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
  const R = [[r1[0], r2[0], r3[0]], [r1[1], r2[1], r3[1]], [r1[2], r2[2], r3[2]]];
  return { r: rotToRodrigues(R), t };
}

/**
 * Solve intrinsics and distortion.
 * views: [{ corners: [{x, y}] }] (from detectCheckerboard); cols, rows (inner corners); square (any
 * unit, e.g. mm); width, height (frame size).
 * Returns { width, height, fx, fy, cx, cy, k1, k2, p1, p2, k3, rms, views: [{ rms }], coverage, model }.
 */
function calibrateLens(views, { cols, rows, square = 1, width, height, tangential = true, k3 = false } = {}) {
  if (!views.length) throw new Error('No checkerboard views');
  const model = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) model.push({ x: i * square, y: j * square });
  const Hs = views.map((v) => homography(model, v.corners));
  // Start: Zhang with 3+ views; otherwise (or if it fails) principal point in the middle and a focal
  // length from the orthogonality of the board axes.
  let L = views.length >= 3 ? zhangIntrinsics(Hs) : null;
  const sane = (q) => q && q.fx > 0.2 * width && q.fx < 10 * width && q.fy > 0.2 * width && q.fy < 10 * width && Math.abs(q.cx - width / 2) < 0.3 * width && Math.abs(q.cy - height / 2) < 0.3 * height;
  if (!sane(L)) {
    const fs = [];
    for (const H of Hs) {
      const c = (i) => [H[0][i] - (width / 2) * H[2][i], H[1][i] - (height / 2) * H[2][i], H[2][i]];
      const a = c(0);
      const b = c(1);
      const f2 = -(a[0] * b[0] + a[1] * b[1]) / (a[2] * b[2]);
      if (f2 > 0) fs.push(Math.sqrt(f2));
    }
    fs.sort((a, b) => a - b);
    const f = fs.length ? fs[Math.floor(fs.length / 2)] : width;
    L = { fx: f, fy: f, cx: width / 2, cy: height / 2 };
  }
  L = { ...L, k1: 0, k2: 0, p1: 0, p2: 0, k3: 0 };
  const ext = Hs.map((H) => extrinsics(H, L));

  // Parameters: [fx, fy, cx, cy, k1, k2, p1, p2, k3] + 6 per view.
  const few = views.length < 3;
  const x = [L.fx, L.fy, L.cx, L.cy, 0, 0, 0, 0, 0];
  for (const e of ext) x.push(...e.r, ...e.t);
  const free = few ? [0, 4, 5] : [0, 1, 2, 3, 4, 5];
  if (tangential && !few) free.push(6, 7);
  if (k3 && !few) free.push(8);
  for (let v = 0; v < views.length; v++) for (let k = 0; k < 6; k++) free.push(9 + 6 * v + k);
  const lensOf = (p) => ({ fx: p[0], fy: few ? p[0] : p[1], cx: p[2], cy: p[3], k1: p[4], k2: p[5], p1: p[6], p2: p[7], k3: p[8] });
  const viewRes = (p, v) => {
    const Lp = lensOf(p);
    const o = 9 + 6 * v;
    const R = rodrigues([p[o], p[o + 1], p[o + 2]]);
    const t = [p[o + 3], p[o + 4], p[o + 5]];
    const out = [];
    for (let k = 0; k < model.length; k++) {
      const q = projectPoint(Lp, R, t, model[k].x, model[k].y);
      if (!q) {
        out.push(1e3, 1e3);
        continue;
      }
      out.push(q.x - views[v].corners[k].x, q.y - views[v].corners[k].y);
    }
    return out;
  };
  const res = levenbergBlocks(x, free, views.length, viewRes);
  const Lf = lensOf(res.x);
  const per = views.map((_, v) => {
    const r = viewRes(res.x, v);
    let s = 0;
    for (const e of r) s += e * e;
    return Math.sqrt(s / (r.length / 2));
  });
  let total = 0;
  for (let v = 0; v < views.length; v++) total += per[v] * per[v] * model.length;
  const r6 = (q) => Math.round(q * 1e6) / 1e6;
  // Coverage: share of a 6x4 grid over the frame that has seen at least one corner. The lens is only
  // known where the board has been, so low coverage leaves the edges of the image uncorrected.
  const seen = new Set();
  for (const v of views) for (const c of v.corners) seen.add(`${Math.min(5, Math.max(0, Math.floor((c.x / width) * 6)))},${Math.min(3, Math.max(0, Math.floor((c.y / height) * 4)))}`);
  return {
    width,
    height,
    fx: r6(Lf.fx),
    fy: r6(Lf.fy),
    cx: r6(Lf.cx),
    cy: r6(Lf.cy),
    k1: r6(Lf.k1),
    k2: r6(Lf.k2),
    p1: r6(Lf.p1),
    p2: r6(Lf.p2),
    k3: r6(Lf.k3),
    rms: Math.round(Math.sqrt(total / (views.length * model.length)) * 1000) / 1000,
    views: per.map((p) => ({ rms: Math.round(p * 1000) / 1000 })),
    coverage: Math.round((seen.size / 24) * 100) / 100,
    model: few ? 'f+k1+k2 (fewer than 3 views: principal point fixed in the middle)' : `fx,fy,cx,cy,k1,k2${tangential ? ',p1,p2' : ''}${k3 ? ',k3' : ''}`,
  };
}

/**
 * Levenberg-Marquardt for a problem with shared parameters (0..8) and per-view blocks of 6.
 * viewRes(x, v) gives the residuals of view v. Numerical Jacobian, but a view's block only changes
 * that view's residuals, so it stays fast with many views.
 */
function levenbergBlocks(x0, free, nViews, viewRes, { maxIter = 60 } = {}) {
  let x = x0.slice();
  const allRes = (p) => {
    const out = [];
    for (let v = 0; v < nViews; v++) out.push(viewRes(p, v));
    return out;
  };
  const cost = (rs) => rs.reduce((s, r) => s + r.reduce((a, e) => a + e * e, 0), 0);
  let rs = allRes(x);
  let c = cost(rs);
  let lambda = 1e-3;
  const m = free.length;
  for (let it = 0; it < maxIter; it++) {
    // Jacobian columns, stored per view (sparse: per-view params only touch their view).
    const J = free.map((k) => {
      const h = k < 4 ? 1e-3 * Math.max(1, Math.abs(x[k])) : k < 9 ? 1e-6 : 1e-6 * Math.max(1, Math.abs(x[k]));
      const xp = x.slice();
      xp[k] += h;
      if (k < 9) return allRes(xp).map((r, v) => r.map((e, i) => (e - rs[v][i]) / h));
      const v = Math.floor((k - 9) / 6);
      const col = rs.map(() => null);
      col[v] = viewRes(xp, v).map((e, i) => (e - rs[v][i]) / h);
      return col;
    });
    const A = Array.from({ length: m }, () => new Array(m).fill(0));
    const g = new Array(m).fill(0);
    for (let a = 0; a < m; a++) {
      for (let v = 0; v < nViews; v++) {
        const ca = J[a][v];
        if (!ca) continue;
        for (let i = 0; i < ca.length; i++) g[a] += ca[i] * rs[v][i];
        for (let b = a; b < m; b++) {
          const cb = J[b][v];
          if (!cb) continue;
          let s = 0;
          for (let i = 0; i < ca.length; i++) s += ca[i] * cb[i];
          A[a][b] += s;
        }
      }
      for (let b = 0; b < a; b++) A[a][b] = A[b][a];
    }
    let improved = false;
    for (let tries = 0; tries < 10; tries++) {
      const Ad = A.map((row, i) => row.map((e, j) => (i === j ? e * (1 + lambda) + 1e-12 : e)));
      const d = solveLinear(Ad, g.map((e) => -e));
      if (!d) {
        lambda *= 10;
        continue;
      }
      const xn = x.slice();
      free.forEach((k, i) => (xn[k] += d[i]));
      const rn = allRes(xn);
      const cn = cost(rn);
      if (cn < c) {
        const rel = (c - cn) / (c || 1);
        x = xn;
        rs = rn;
        c = cn;
        lambda = Math.max(1e-9, lambda / 3);
        improved = true;
        if (rel < 1e-10) it = maxIter;
        break;
      }
      lambda *= 5;
    }
    if (!improved) break;
  }
  return { x, cost: c };
}

// ---------------------------------------------------------------------------------------------
// Undistortion
// ---------------------------------------------------------------------------------------------

/** Lens scaled to a frame of another resolution with the same aspect. null if the aspect differs. */
function lensFor(lens, width, height) {
  if (!lens) return null;
  const sx = width / lens.width;
  const sy = height / lens.height;
  if (Math.abs(sx - sy) > 0.01 * Math.max(sx, sy)) return null;
  return { ...lens, width, height, fx: lens.fx * sx, fy: lens.fy * sy, cx: lens.cx * sx, cy: lens.cy * sy };
}

/** The ideal (undistorted) camera for a frame: focal length in pixels and the vertical fov. */
function idealCamera(lens, width, height) {
  const L = lensFor(lens, width, height);
  if (!L) return null;
  const f = (L.fx + L.fy) / 2;
  return { f, cx: width / 2, cy: height / 2, fov: (2 * Math.atan(height / 2 / f) * 180) / Math.PI };
}

/** Source pixel (in the raw frame) for every pixel of the undistorted frame. */
function undistortMap(lens, width, height) {
  const L = lensFor(lens, width, height);
  if (!L) return null;
  const ideal = idealCamera(lens, width, height);
  const map = new Float32Array(width * height * 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = distortNormalized(L, (x - ideal.cx) / ideal.f, (y - ideal.cy) / ideal.f);
      const i = 2 * (y * width + x);
      map[i] = L.fx * d.x + L.cx;
      map[i + 1] = L.fy * d.y + L.cy;
    }
  }
  return map;
}

/** Bilinear remap of an RGBA frame through a map from undistortMap. Outside the frame: black. */
function remap(frame, map) {
  const { width: w, height: h, data } = frame;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, o = 0; i < w * h; i++, o += 4) {
    const sx = map[2 * i];
    const sy = map[2 * i + 1];
    out[o + 3] = 255;
    if (!(sx >= 0 && sy >= 0 && sx <= w - 1 && sy <= h - 1)) continue;
    const x0 = Math.floor(sx);
    const y0 = Math.floor(sy);
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const fx = sx - x0;
    const fy = sy - y0;
    const p00 = 4 * (y0 * w + x0);
    const p10 = 4 * (y0 * w + x1);
    const p01 = 4 * (y1 * w + x0);
    const p11 = 4 * (y1 * w + x1);
    for (let c = 0; c < 3; c++) {
      out[o + c] = (data[p00 + c] * (1 - fx) + data[p10 + c] * fx) * (1 - fy) + (data[p01 + c] * (1 - fx) + data[p11 + c] * fx) * fy;
    }
  }
  return { width: w, height: h, data: out };
}

/** Raw frame pixel -> undistorted frame pixel (e.g. a point clicked on the live video). */
function undistortPixel(lens, width, height, x, y) {
  const L = lensFor(lens, width, height);
  if (!L) return { x, y };
  const ideal = idealCamera(lens, width, height);
  const n = undistortNormalized(L, (x - L.cx) / L.fx, (y - L.cy) / L.fy);
  return { x: n.x * ideal.f + ideal.cx, y: n.y * ideal.f + ideal.cy };
}

/** Undistorted frame pixel -> raw frame pixel (inverse of undistortPixel). */
function distortPixel(lens, width, height, x, y) {
  const L = lensFor(lens, width, height);
  if (!L) return { x, y };
  const ideal = idealCamera(lens, width, height);
  const d = distortNormalized(L, (x - ideal.cx) / ideal.f, (y - ideal.cy) / ideal.f);
  return { x: L.fx * d.x + L.cx, y: L.fy * d.y + L.cy };
}

/** How far (px) the lens moves points at the frame's corners and edges: a quick "how much it matters". */
function distortionSummary(lens) {
  const w = lens.width;
  const h = lens.height;
  let max = 0;
  for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h], [w / 2, 0], [0, h / 2]]) {
    const u = undistortPixel(lens, w, h, x, y);
    max = Math.max(max, Math.hypot(u.x - x, u.y - y));
  }
  return { maxShiftPx: Math.round(max * 10) / 10 };
}

module.exports = {
  detectCheckerboard,
  calibrateLens,
  distortNormalized,
  undistortNormalized,
  undistortMap,
  undistortPixel,
  distortPixel,
  remap,
  lensFor,
  idealCamera,
  distortionSummary,
  homography,
  rodrigues,
  projectPoint,
};
