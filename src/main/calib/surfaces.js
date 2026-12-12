'use strict';
// Projector-space mapping: find the surfaces in a Gray-code scan and turn each into a polygon in
// projector pixels, without any 3D model or pose.
//
// The scan says which projector pixel lights each webcam pixel. Across one physical surface that map
// is smooth; at the edge of an object it jumps (a depth step: the neighbor is lit by a far-away
// projector pixel), and where two faces of a box meet its slope changes (a crease). Both are found as
// barriers in the camera image; the areas between them are the surfaces. Each surface's camera
// pixels are carried over to the projector through the scan, which gives its mask and outline in
// projector pixels directly. For content, four corners are found in the camera image and mapped
// through the surface's camera->projector homography, so images look straight from the camera's
// point of view (a stand-in for the audience).

const G = require('./graycode');
const img = require('./image');
const { symEigen } = require('./math');

// ---------------------------------------------------------------------------------------------
// Sampled scan
// ---------------------------------------------------------------------------------------------

/** Projector position per step x step block of webcam pixels (mean of the decoded ones). */
function sampleScan(scan, step) {
  const gw = Math.floor(scan.width / step);
  const gh = Math.floor(scan.height / step);
  const X = new Float32Array(gw * gh).fill(NaN);
  const Y = new Float32Array(gw * gh).fill(NaN);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let dy = 0; dy < step; dy++) {
        for (let dx = 0; dx < step; dx++) {
          const k = (gy * step + dy) * scan.width + gx * step + dx;
          const a = scan.px[k];
          const b = scan.py[k];
          if (Number.isNaN(a) || Number.isNaN(b)) continue;
          sx += a;
          sy += b;
          n++;
        }
      }
      if (n * 2 >= step * step) {
        X[gy * gw + gx] = sx / n;
        Y[gy * gw + gx] = sy / n;
      }
    }
  }
  return { gw, gh, X, Y, step };
}

/** Local slope of the map (projector px per webcam px) from differences over +-k cells. */
function jacobian(s, k) {
  const { gw, gh, X, Y, step } = s;
  const J = new Float32Array(gw * gh * 4).fill(NaN);
  const ok = (i) => !Number.isNaN(X[i]);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      if (!ok(i)) continue;
      // One-sided where needed (near an edge of the valid area), so slopes don't straddle a jump.
      const dxs = [];
      for (const [a, b] of [[x + k, x - k], [x + k, x], [x, x - k]]) {
        if (a >= gw || b < 0) continue;
        const ia = y * gw + a;
        const ib = y * gw + b;
        if (ok(ia) && ok(ib)) {
          dxs.push([(X[ia] - X[ib]) / ((a - b) * step), (Y[ia] - Y[ib]) / ((a - b) * step)]);
          break;
        }
      }
      const dys = [];
      for (const [a, b] of [[y + k, y - k], [y + k, y], [y, y - k]]) {
        if (a >= gh || b < 0) continue;
        const ia = a * gw + x;
        const ib = b * gw + x;
        if (ok(ia) && ok(ib)) {
          dys.push([(X[ia] - X[ib]) / ((a - b) * step), (Y[ia] - Y[ib]) / ((a - b) * step)]);
          break;
        }
      }
      if (!dxs.length || !dys.length) continue;
      J.set([dxs[0][0], dys[0][0], dxs[0][1], dys[0][1]], i * 4);
    }
  }
  return J;
}

// ---------------------------------------------------------------------------------------------
// Segmentation
// ---------------------------------------------------------------------------------------------

/**
 * Find surfaces. opts: { step (webcam px per cell, default ~1/320 of the width), depthJump (relative,
 * default 0.6), crease (relative slope change, default 0.22), color (0 = off; else max color
 * difference 0-255 between neighbors), minArea (fraction of the decoded area, default 0.004),
 * maxSurfaces (40), projScale (projector px per mask cell, default 2) }
 * Returns { regions: [...], labels (cell labels), grid } ; regions are described by describeRegion().
 */
function segment(scan, opts = {}) {
  const step = Math.max(1, Math.round(opts.step || Math.max(2, scan.width / 320)));
  const s = sampleScan(scan, step);
  const { gw, gh, X, Y } = s;
  const k = 3;
  const J = jacobian(s, k);
  const n = gw * gh;
  const valid = (i) => !Number.isNaN(X[i]) && !Number.isNaN(J[i * 4]);
  const depthJump = opts.depthJump ?? 0.6;
  const crease = opts.crease ?? 0.22;
  const colorTol = opts.color || 0;
  // Mean color per cell from the white frame, for optional color edges.
  let C = null;
  if (colorTol && scan.white) {
    C = new Float32Array(n * 3);
    const f = scan.white;
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const p = 4 * ((y * step + (step >> 1)) * f.width + x * step + (step >> 1));
        C.set([f.data[p], f.data[p + 1], f.data[p + 2]], 3 * (y * gw + x));
      }
    }
  }
  const jn = (i) => Math.hypot(J[4 * i], J[4 * i + 1], J[4 * i + 2], J[4 * i + 3]);
  const jdiff = (a, b) => Math.hypot(J[4 * a] - J[4 * b], J[4 * a + 1] - J[4 * b + 1], J[4 * a + 2] - J[4 * b + 2], J[4 * a + 3] - J[4 * b + 3]) / (((jn(a) + jn(b)) / 2) || 1);

  // Barriers: invalid cells, depth jumps between neighbors, creases (slope changes over +-k cells).
  const barrier = new Uint8Array(n);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      if (!valid(i)) {
        barrier[i] = 1;
        continue;
      }
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        const xb = x + dx;
        const yb = y + dy;
        if (xb >= gw || yb >= gh) continue;
        const b = yb * gw + xb;
        if (!valid(b)) continue;
        // Predicted step in projector px from the slope; a much larger step is a depth jump.
        const px = J[4 * i] * dx * step + J[4 * i + 1] * dy * step;
        const py = J[4 * i + 2] * dx * step + J[4 * i + 3] * dy * step;
        const ex = X[b] - X[i] - px;
        const ey = Y[b] - Y[i] - py;
        const pred = Math.hypot(px, py);
        if (Math.hypot(ex, ey) > Math.max(2.5, depthJump * pred + 1.5)) barrier[i] = barrier[b] = 2;
        if (C) {
          const dc = Math.hypot(C[3 * i] - C[3 * b], C[3 * i + 1] - C[3 * b + 1], C[3 * i + 2] - C[3 * b + 2]);
          if (dc > colorTol) barrier[i] = Math.max(barrier[i], 3);
        }
      }
      // Crease: the slope left and right (or above and below) of this cell differs.
      for (const [dx, dy] of [[k, 0], [0, k]]) {
        const xa = x - dx;
        const ya = y - dy;
        const xb = x + dx;
        const yb = y + dy;
        const a = xa >= 0 && ya >= 0 ? ya * gw + xa : -1;
        const b = xb < gw && yb < gh ? yb * gw + xb : -1;
        const va = a >= 0 && valid(a);
        const vb = b >= 0 && valid(b);
        // Both sides if possible; at the edge of the lit area, one side against this cell.
        const d = va && vb ? jdiff(a, b) : va ? jdiff(a, i) * 1.5 : vb ? jdiff(i, b) * 1.5 : 0;
        if (d > crease) barrier[i] = Math.max(barrier[i], 4);
      }
    }
  }

  // Connected areas between the barriers.
  const labels = new Int32Array(n).fill(-1);
  const areas = [];
  const queue = new Int32Array(n);
  for (let i0 = 0; i0 < n; i0++) {
    if (barrier[i0] || labels[i0] >= 0) continue;
    const L = areas.length;
    let qh = 0;
    let qt = 0;
    queue[qt++] = i0;
    labels[i0] = L;
    while (qh < qt) {
      const i = queue[qh++];
      const x = i % gw;
      const y = (i / gw) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xb = x + dx;
        const yb = y + dy;
        if (xb < 0 || yb < 0 || xb >= gw || yb >= gh) continue;
        const b = yb * gw + xb;
        if (barrier[b] || labels[b] >= 0) continue;
        labels[b] = L;
        queue[qt++] = b;
      }
    }
    areas.push(qt);
  }
  let decoded = 0;
  for (let i = 0; i < n; i++) if (valid(i)) decoded++;
  const minCells = Math.max(12, (opts.minArea ?? 0.004) * decoded);
  // Keep the big areas (largest first), then let them grow into the crease / color barrier cells and
  // the small areas they surround, but not across depth jumps.
  const keep = areas.map((a, L) => [a, L]).filter(([a]) => a >= minCells).sort((p, q) => q[0] - p[0]).slice(0, opts.maxSurfaces || 40);
  const remap = new Int32Array(areas.length).fill(-1);
  keep.forEach(([, L], r) => (remap[L] = r));
  for (let i = 0; i < n; i++) labels[i] = labels[i] >= 0 ? remap[labels[i]] : -1;
  let frontier = [];
  for (let i = 0; i < n; i++) if (labels[i] >= 0) frontier.push(i);
  for (let round = 0; round < 2 * k + 2 && frontier.length; round++) {
    const next = [];
    const claims = [];
    for (const i of frontier) {
      const x = i % gw;
      const y = (i / gw) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xb = x + dx;
        const yb = y + dy;
        if (xb < 0 || yb < 0 || xb >= gw || yb >= gh) continue;
        const b = yb * gw + xb;
        if (labels[b] >= 0 || !valid(b)) continue;
        // Don't cross a depth jump.
        const ex = X[b] - X[i] - (J[4 * i] * dx + J[4 * i + 1] * dy) * step;
        const ey = Y[b] - Y[i] - (J[4 * i + 2] * dx + J[4 * i + 3] * dy) * step;
        if (Math.hypot(ex, ey) > Math.max(2.5, depthJump * Math.hypot(J[4 * i], J[4 * i + 2]) * step + 1.5)) continue;
        claims.push([b, labels[i]]);
      }
    }
    for (const [b, L] of claims) {
      if (labels[b] >= 0) continue;
      labels[b] = L;
      next.push(b);
    }
    frontier = next;
  }
  const grid = { ...s, J, labels, decoded, barrier };
  const regions = keep.map((_, r) => describeRegion(scan, grid, (i) => labels[i] === r, opts));
  return { regions: regions.filter(Boolean), grid };
}

// ---------------------------------------------------------------------------------------------
// One region: camera stats, projector mask -> outline, homography, content corners
// ---------------------------------------------------------------------------------------------

/**
 * Describe the cells for which inside(i) is true.
 * Returns { cells, camera: { centroid, bbox, areaPct }, outline (projector px), corners (projector px,
 * TL TR BR BL), planarRmsPx, homography (camera -> projector) } or null if too small.
 */
function describeRegion(scan, grid, inside, opts = {}) {
  const { gw, gh, X, Y, step } = grid;
  const cells = [];
  for (let i = 0; i < gw * gh; i++) if (inside(i) && !Number.isNaN(X[i])) cells.push(i);
  if (cells.length < 6) return null;
  const cam = (i) => ({ x: (i % gw) * step + step / 2, y: ((i / gw) | 0) * step + step / 2 });
  let cx = 0;
  let cy = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const i of cells) {
    const p = cam(i);
    cx += p.x;
    cy += p.y;
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  cx /= cells.length;
  cy /= cells.length;

  // Projector mask: splat every cell's projector position (with its footprint) into a grid.
  const ps = Math.max(1, opts.projScale || 2);
  const mw = Math.ceil(scan.projWidth / ps);
  const mh = Math.ceil(scan.projHeight / ps);
  const mask = new Uint8Array(mw * mh);
  const J = grid.J;
  for (const i of cells) {
    const fx = Math.max(Math.abs(J[4 * i]) + Math.abs(J[4 * i + 1]), 0.5) * step;
    const fy = Math.max(Math.abs(J[4 * i + 2]) + Math.abs(J[4 * i + 3]), 0.5) * step;
    const r = Math.ceil(Math.max(fx, fy) / ps / 2 + 0.5);
    const mx = Math.floor(X[i] / ps);
    const my = Math.floor(Y[i] / ps);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = mx + dx;
        const y = my + dy;
        if (x >= 0 && y >= 0 && x < mw && y < mh) mask[y * mw + x] = 1;
      }
    }
  }
  const outlineCells = traceOutline(mask, mw, mh);
  if (!outlineCells || outlineCells.length < 3) return null;
  const outline = simplify(outlineCells.map(([x, y]) => [x * ps, y * ps]), Math.max(2, 1.5 * ps));

  // Camera -> projector homography of the region (planar surfaces fit it to ~1 px).
  const sub = cells.length > 400 ? cells.filter((_, k) => k % Math.ceil(cells.length / 400) === 0) : cells;
  const H = fitHomography(sub.map((i) => [cam(i).x, cam(i).y]), sub.map((i) => [X[i], Y[i]]));
  let rms = null;
  if (H) {
    let e = 0;
    for (const i of sub) {
      const q = applyH(H, cam(i).x, cam(i).y);
      e += (q[0] - X[i]) ** 2 + (q[1] - Y[i]) ** 2;
    }
    rms = Math.sqrt(e / sub.length);
  }
  const planar = rms !== null && rms < Math.max(2, 0.004 * scan.projWidth);
  // Content corners: the region's outline in the camera image reduced to 4 points, carried over.
  const hull = convexHull(cells.map((i) => [cam(i).x, cam(i).y]));
  const quadCam = reduceToQuad(hull);
  const toProj = (p) => {
    if (planar) return applyH(H, p[0], p[1]);
    const hit = G.lookup(scan, p[0], p[1], Math.max(3, step * 3));
    return hit ? [hit.x, hit.y] : null;
  };
  let corners = quadCam ? orderCorners(quadCam.map(toProj)) : null;
  if (!corners || corners.some((c) => !c)) corners = orderCorners(reduceToQuad(convexHull(outline)));
  return {
    cells,
    camera: { centroid: [Math.round(cx), Math.round(cy)], bbox: [Math.round(x0), Math.round(y0), Math.round(x1 - x0 + step), Math.round(y1 - y0 + step)], areaPct: Math.round((cells.length / grid.decoded) * 1000) / 10, quad: quadCam && orderCorners(quadCam).map((p) => p.map(Math.round)) },
    outline,
    corners,
    planarRmsPx: rms === null ? null : Math.round(rms * 10) / 10,
    planar,
  };
}

/** Outer boundary of the largest blob of a binary mask (Moore neighbor tracing), after closing gaps. */
function traceOutline(mask, w, h) {
  // Close: dilate then erode once, so the splat grid has no pinholes.
  const dil = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h) dil[yy * w + xx] = 1;
      }
    }
  }
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let all = 1;
      for (let dy = -1; dy <= 1 && all; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && !dil[yy * w + xx]) {
          all = 0;
          break;
        }
      }
      m[y * w + x] = all && dil[y * w + x];
    }
  }
  // Largest component.
  const lab = new Int32Array(w * h).fill(-1);
  let best = -1;
  let bestSize = 0;
  let bestStart = -1;
  const q = new Int32Array(w * h);
  let L = 0;
  for (let i0 = 0; i0 < w * h; i0++) {
    if (!m[i0] || lab[i0] >= 0) continue;
    let qh = 0;
    let qt = 0;
    q[qt++] = i0;
    lab[i0] = L;
    while (qh < qt) {
      const i = q[qh++];
      const x = i % w;
      const y = (i / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const b = yy * w + xx;
        if (m[b] && lab[b] < 0) {
          lab[b] = L;
          q[qt++] = b;
        }
      }
    }
    if (qt > bestSize) {
      bestSize = qt;
      best = L;
      bestStart = i0; // first in scan order = top-left-most pixel, on the outer boundary
    }
    L++;
  }
  if (best < 0) return null;
  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h && lab[y * w + x] === best;
  // Moore neighbor tracing, clockwise, starting at the top-left pixel coming from the left.
  const dirs = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]];
  const sx = bestStart % w;
  const sy = (bestStart / w) | 0;
  const out = [[sx, sy]];
  let cx = sx;
  let cy = sy;
  let back = 0; // index in dirs of the neighbor we came from (west)
  for (let guard = 0; guard < 4 * w * h; guard++) {
    let found = false;
    for (let t = 1; t <= 8; t++) {
      const d = (back + t) % 8;
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (inside(nx, ny)) {
        // The new "came from" direction: the neighbor checked just before d, seen from the new pixel.
        const prev = (d + 7) % 8;
        const px = cx + dirs[prev][0] - nx;
        const py = cy + dirs[prev][1] - ny;
        back = dirs.findIndex(([a, b]) => a === px && b === py);
        cx = nx;
        cy = ny;
        found = true;
        break;
      }
    }
    if (!found) break; // single pixel
    if (cx === sx && cy === sy) break;
    out.push([cx, cy]);
  }
  // Pixel centers -> outer edge: push each point half a pixel outwards from the blob's center.
  return out.map(([x, y]) => [x + 0.5, y + 0.5]);
}

/** Douglas-Peucker on a closed polygon. */
function simplify(pts, eps) {
  if (pts.length <= 4) return pts;
  // Split at the two points farthest apart so both halves are open polylines.
  let a = 0;
  let b = 0;
  let far = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
    if (d > far) {
      far = d;
      b = i;
    }
  }
  const dp = (list) => {
    if (list.length <= 2) return list;
    const [p, q] = [list[0], list[list.length - 1]];
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    let idx = -1;
    let dmax = 0;
    for (let i = 1; i < list.length - 1; i++) {
      const d = Math.abs((q[0] - p[0]) * (list[i][1] - p[1]) - (q[1] - p[1]) * (list[i][0] - p[0])) / L;
      if (d > dmax) {
        dmax = d;
        idx = i;
      }
    }
    if (dmax <= eps) return [p, q];
    return [...dp(list.slice(0, idx + 1)).slice(0, -1), ...dp(list.slice(idx))];
  };
  const first = dp(pts.slice(a, b + 1));
  const second = dp([...pts.slice(b), pts[a]]);
  return [...first.slice(0, -1), ...second.slice(0, -1)];
}

function convexHull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Reduce a convex polygon to 4 vertices by repeatedly dropping the vertex that loses the least area. */
function reduceToQuad(poly) {
  if (!poly || poly.length < 4) return null;
  let p = poly.slice();
  const tri = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  while (p.length > 4) {
    let k = 0;
    let best = Infinity;
    for (let i = 0; i < p.length; i++) {
      const a = tri(p[(i - 1 + p.length) % p.length], p[i], p[(i + 1) % p.length]);
      if (a < best) {
        best = a;
        k = i;
      }
    }
    p.splice(k, 1);
  }
  return p;
}

/** Corners in the order top-left, top-right, bottom-right, bottom-left (image coordinates, y down). */
function orderCorners(q) {
  if (!q || q.length !== 4 || q.some((c) => !c)) return null;
  const c = q.reduce((a, p) => [a[0] + p[0] / 4, a[1] + p[1] / 4], [0, 0]);
  const s = q.slice().sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
  // Clockwise on screen (y down) is increasing angle. Start at the one with the smallest x + y.
  let k = 0;
  for (let i = 1; i < 4; i++) if (s[i][0] + s[i][1] < s[k][0] + s[k][1]) k = i;
  return [0, 1, 2, 3].map((i) => s[(k + i) % 4]);
}

/** Homography src -> dst (normalized DLT). */
function fitHomography(src, dst) {
  if (src.length < 4) return null;
  const norm = (pts) => {
    const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const md = pts.reduce((s, p) => s + Math.hypot(p[0] - mx, p[1] - my), 0) / pts.length || 1;
    const k = Math.SQRT2 / md;
    return { k, mx, my };
  };
  const ns = norm(src);
  const nd = norm(dst);
  const A = Array.from({ length: 9 }, () => new Array(9).fill(0));
  for (let i = 0; i < src.length; i++) {
    const x = (src[i][0] - ns.mx) * ns.k;
    const y = (src[i][1] - ns.my) * ns.k;
    const u = (dst[i][0] - nd.mx) * nd.k;
    const v = (dst[i][1] - nd.my) * nd.k;
    for (const r of [[-x, -y, -1, 0, 0, 0, u * x, u * y, u], [0, 0, 0, -x, -y, -1, v * x, v * y, v]]) {
      for (let a = 0; a < 9; a++) for (let b = 0; b < 9; b++) A[a][b] += r[a] * r[b];
    }
  }
  const { values, vectors } = symEigen(A);
  let m = 0;
  for (let i = 1; i < 9; i++) if (values[i] < values[m]) m = i;
  const h = vectors[m];
  const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], h[8]]];
  const Ts = [[ns.k, 0, -ns.k * ns.mx], [0, ns.k, -ns.k * ns.my], [0, 0, 1]];
  const TdInv = [[1 / nd.k, 0, nd.mx], [0, 1 / nd.k, nd.my], [0, 0, 1]];
  const mul = (P, Q) => P.map((row) => [0, 1, 2].map((j) => row[0] * Q[0][j] + row[1] * Q[1][j] + row[2] * Q[2][j]));
  const H = mul(mul(TdInv, Hn), Ts);
  const s = H[2][2] || 1;
  return H.map((r) => r.map((v) => v / s));
}

function applyH(H, x, y) {
  const w = H[2][0] * x + H[2][1] * y + H[2][2];
  return [(H[0][0] * x + H[0][1] * y + H[0][2]) / w, (H[1][0] * x + H[1][1] * y + H[1][2]) / w];
}

const insidePoly = (x, y, poly) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};

/** A surface from a polygon drawn in the camera image (pixels of the scan's frame). */
function regionFromPolygon(scan, grid, poly, opts = {}) {
  const { gw, step } = grid;
  const r = describeRegion(scan, grid, (i) => insidePoly((i % gw) * step + step / 2, ((i / gw) | 0) * step + step / 2, poly), opts);
  if (r && poly.length === 4) {
    // A drawn quad says where the content's corners are.
    const H = fitHomography(r.cells.map((i) => [(i % gw) * step + step / 2, ((i / gw) | 0) * step + step / 2]), r.cells.map((i) => [grid.X[i], grid.Y[i]]));
    const cs = poly.map((p) => (r.planar && H ? applyH(H, p[0], p[1]) : (G.lookup(scan, p[0], p[1], Math.max(3, step * 3)) || {}).x !== undefined ? ((h) => [h.x, h.y])(G.lookup(scan, p[0], p[1], Math.max(3, step * 3))) : null));
    if (cs.every(Boolean)) r.corners = orderCorners(cs);
  }
  return r;
}

/** Camera image with the regions colored and numbered (1-based, in the given order). */
function regionImage(scan, grid, regions, base) {
  const out = base ? img.copyImage(base) : { width: scan.width, height: scan.height, data: new Uint8ClampedArray(scan.width * scan.height * 4).fill(255) };
  const colors = [[230, 25, 75], [60, 180, 75], [255, 225, 25], [0, 130, 200], [245, 130, 48], [145, 30, 180], [70, 240, 240], [240, 50, 230], [210, 245, 60], [250, 190, 212], [0, 128, 128], [220, 190, 255], [170, 110, 40], [255, 250, 200], [128, 0, 0], [170, 255, 195]];
  const { gw, step } = grid;
  const lab = new Int32Array(grid.gw * grid.gh).fill(-1);
  regions.forEach((r, k) => r.cells.forEach((i) => (lab[i] = k)));
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const gx = Math.min(gw - 1, Math.floor(x / step));
      const gy = Math.min(grid.gh - 1, Math.floor(y / step));
      const L = lab[gy * gw + gx];
      const p = 4 * (y * out.width + x);
      if (L < 0) {
        for (let c = 0; c < 3; c++) out.data[p + c] *= 0.35;
        continue;
      }
      const col = colors[L % colors.length];
      for (let c = 0; c < 3; c++) out.data[p + c] = out.data[p + c] * 0.45 + col[c] * 0.55;
    }
  }
  const sc = Math.max(2, Math.round(out.width / 320));
  regions.forEach((r, k) => {
    const [cx, cy] = r.camera.centroid;
    const label = String(k + 1);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) img.text(out, cx - 2 * sc + dx, cy - 2 * sc + dy, label, '#000000', sc);
    img.text(out, cx - 2 * sc, cy - 2 * sc, label, '#ffffff', sc);
    if (r.camera.quad) for (let i = 0; i < 4; i++) img.line(out, { x: r.camera.quad[i][0], y: r.camera.quad[i][1] }, { x: r.camera.quad[(i + 1) % 4][0], y: r.camera.quad[(i + 1) % 4][1] }, '#ffffff', 1, 0.8);
  });
  return out;
}

module.exports = { segment, describeRegion, regionFromPolygon, regionImage, sampleScan, traceOutline, simplify, convexHull, reduceToQuad, orderCorners, fitHomography, applyH, insidePoly };
