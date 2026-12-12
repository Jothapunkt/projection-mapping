'use strict';
// Gray-code structured light: stripe patterns that tell, for every webcam pixel, which projector
// pixel lights it. Column and row codes each with their inverse, so no global threshold is needed.

const gray = (n) => n ^ (n >> 1);
function grayToBinary(g) {
  let b = g;
  for (let s = g >> 1; s; s >>= 1) b ^= s;
  return b;
}

/** Frame list: black, white, then x and y bits (most significant first), each with its inverse. */
function scanFrames(width, height, { skip = 0 } = {}) {
  const nx = Math.ceil(Math.log2(width));
  const ny = Math.ceil(Math.log2(height));
  const frames = [{ name: 'black' }, { name: 'white' }];
  for (const [axis, n] of [['x', nx], ['y', ny]]) {
    for (let b = n - 1; b >= skip; b--) {
      frames.push({ name: `${axis}${b}`, axis, bit: b, inverse: false });
      frames.push({ name: `${axis}${b}i`, axis, bit: b, inverse: true });
    }
  }
  return { frames, nx, ny, skip };
}

/** Output spec for a frame (drawn by the output window and the simulated camera). */
function scanSpec(width, height, f) {
  const base = { width, height, color: '#ffffff', radius: 0, points: [] };
  if (f.name === 'black') return { ...base, background: '#000000' };
  if (f.name === 'white') return { ...base, background: '#ffffff' };
  return { ...base, background: '#000000', stripes: { axis: f.axis, bit: f.bit, inverse: f.inverse } };
}

/** Is projector pixel (x, y) lit in a stripe spec? */
function stripeOn(stripes, x, y) {
  const v = Math.floor(stripes.axis === 'x' ? x : y);
  const on = (gray(Math.max(0, v)) >> stripes.bit) & 1;
  return stripes.inverse ? !on : !!on;
}

/** Runs of lit columns/rows for drawing: [[start, end), ...]. */
function stripeRuns(stripes, size) {
  const runs = [];
  let start = -1;
  for (let i = 0; i <= size; i++) {
    const on = i < size && stripeOn(stripes, stripes.axis === 'x' ? i : 0, stripes.axis === 'y' ? i : 0);
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      runs.push([start, i]);
      start = -1;
    }
  }
  return runs;
}

const luma = (d, p) => 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];

/**
 * Decode captured frames ({ name -> RGBA frame }) into per-webcam-pixel projector coordinates.
 * Returns { width, height, projWidth, projHeight, px, py } (Float32Array, NaN = unknown).
 */
function decodeScan(captured, plan, projWidth, projHeight, { minLit = 10, minContrast = 0.15 } = {}) {
  const black = captured.black;
  const white = captured.white;
  const W = black.width;
  const H = black.height;
  const n = W * H;
  const px = new Float32Array(n).fill(NaN);
  const py = new Float32Array(n).fill(NaN);
  const lit = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) lit[i] = luma(white.data, p) - luma(black.data, p);
  const prec = { x: new Uint16Array(n), y: new Uint16Array(n) };
  for (const [axis, nb, out, size] of [['x', plan.nx, px, projWidth], ['y', plan.ny, py, projHeight]]) {
    const codes = new Int32Array(n);
    // Lowest bit decoded so far per pixel. Stripes finer than the webcam can resolve lose contrast:
    // then the pixel keeps the coarser position (block center) instead of being dropped.
    const low = new Int8Array(n).fill(nb);
    const done = new Uint8Array(n);
    for (let b = nb - 1; b >= plan.skip; b--) {
      const on = captured[`${axis}${b}`].data;
      const off = captured[`${axis}${b}i`].data;
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        if (done[i]) continue;
        if (lit[i] < minLit) {
          done[i] = 1;
          continue;
        }
        const d = luma(on, p) - luma(off, p);
        if (Math.abs(d) < minContrast * lit[i]) {
          done[i] = 1;
          continue;
        }
        if (d > 0) codes[i] |= 1 << b;
        low[i] = b;
      }
    }
    const maxBlock = Math.max(1, Math.min(16, size / 32));
    const pr = prec[axis];
    for (let i = 0; i < n; i++) {
      const b = low[i];
      if (b >= nb || lit[i] < minLit) continue;
      const block = 1 << b;
      if (block > maxBlock) continue;
      const g = codes[i] >> b;
      const v = (grayToBinary(g) << b) + block / 2;
      if (v < size) {
        out[i] = v;
        pr[i] = block;
      }
    }
  }
  return { width: W, height: H, projWidth, projHeight, px, py, precision: prec };
}

/** Projector pixel for a webcam pixel: median of the decoded pixels within `radius`. */
function lookup(scan, x, y, radius = 2) {
  const xs = [];
  const ys = [];
  const ps = [];
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  for (let j = cy - radius; j <= cy + radius; j++) {
    for (let i = cx - radius; i <= cx + radius; i++) {
      if (i < 0 || j < 0 || i >= scan.width || j >= scan.height) continue;
      const k = j * scan.width + i;
      if (!Number.isNaN(scan.px[k]) && !Number.isNaN(scan.py[k])) {
        xs.push(scan.px[k]);
        ys.push(scan.py[k]);
        if (scan.precision) ps.push(Math.max(scan.precision.x[k], scan.precision.y[k]));
      }
    }
  }
  if (!xs.length) return null;
  const med = (a) => {
    a.sort((p, q) => p - q);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  };
  const mx = med(xs);
  const my = med(ys);
  return { x: mx, y: my, u: mx / scan.projWidth, v: my / scan.projHeight, samples: xs.length, precisionPx: ps.length ? med(ps) : 1 };
}

/** Color image of a scan: red = projector x, green = projector y, black = unknown. */
function scanImage(scan) {
  const data = new Uint8ClampedArray(scan.width * scan.height * 4);
  for (let i = 0; i < scan.width * scan.height; i++) {
    const ok = !Number.isNaN(scan.px[i]) && !Number.isNaN(scan.py[i]);
    data[i * 4] = ok ? (scan.px[i] / scan.projWidth) * 255 : 0;
    data[i * 4 + 1] = ok ? (scan.py[i] / scan.projHeight) * 255 : 0;
    data[i * 4 + 2] = ok ? 60 : 0;
    data[i * 4 + 3] = 255;
  }
  return { width: scan.width, height: scan.height, data };
}

module.exports = { gray, grayToBinary, scanFrames, scanSpec, stripeOn, stripeRuns, decodeScan, lookup, scanImage };
