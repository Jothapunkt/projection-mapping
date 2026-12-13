'use strict';
// Coded dot grid: layout in projector pixels, the frame sequence that gives every dot a binary id,
// and detection + decoding of the dots in webcam frames.
//
// Sequence: black, white, all dots, then for every bit k of the dot index two frames: the dots whose
// bit k is 1, and the dots whose bit k is 0. Comparing each pair per dot makes the decoding
// independent of surface color and exposure.

const DEFAULT_DOTS = { cols: 24, rows: 14, size: 0.25, margin: 0.03, color: '#ffffff', background: '#000000' };

function hexRgb(hex) {
  const n = parseInt(String(hex || '#ffffff').slice(1), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Dot centers in output pixels. size = dot radius as a fraction of the dot spacing. */
function dotLayout(cfg, width, height) {
  const c = { ...DEFAULT_DOTS, ...cfg };
  const cols = Math.max(2, Math.round(c.cols));
  const rows = Math.max(2, Math.round(c.rows));
  const x0 = c.margin * width;
  const y0 = c.margin * height;
  const dx = (width - 2 * x0) / (cols - 1);
  const dy = (height - 2 * y0) / (rows - 1);
  const radius = Math.max(1.5, Math.min(0.45, Math.max(0.05, c.size)) * Math.min(dx, dy));
  const dots = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) dots.push({ id: j * cols + i, col: i, row: j, x: x0 + i * dx, y: y0 + j * dy });
  return { width, height, cols, rows, x0, y0, dx, dy, radius, dots, color: c.color, background: c.background };
}

/** The same layout with only some dots (by id), numbered again from 0; dot.src = the id in `layout`. */
function subsetLayout(layout, ids) {
  return { ...layout, dots: ids.map((id, i) => ({ ...layout.dots[id], id: i, src: id })) };
}

function bitCount(n) {
  return Math.max(1, Math.ceil(Math.log2(Math.max(2, n))));
}

/** Frames to project. Each frame: { name, show: 'none'|'all'|'white'|'bit', bit, value }. */
function frameSequence(layout) {
  const frames = [
    { name: 'black', show: 'none' },
    { name: 'white', show: 'white' },
    { name: 'all', show: 'all' },
  ];
  for (let k = 0; k < bitCount(layout.dots.length); k++) {
    frames.push({ name: `bit${k}-1`, show: 'bit', bit: k, value: 1 });
    frames.push({ name: `bit${k}-0`, show: 'bit', bit: k, value: 0 });
  }
  return frames;
}

/** What the output window should draw for a frame: { width, height, background, color, radius, points:[x,y,...] }. */
function frameSpec(layout, frame) {
  const spec = { width: layout.width, height: layout.height, background: layout.background, color: layout.color, radius: layout.radius, points: [] };
  if (frame.show === 'white') return { ...spec, background: '#ffffff' };
  if (frame.show === 'none') return { ...spec, background: '#000000' };
  for (const d of layout.dots) {
    if (frame.show === 'all' || ((d.id >> frame.bit) & 1) === frame.value) spec.points.push(d.x, d.y);
  }
  return spec;
}

// ---------------------------------------------------------------------------------------------
// Detection. Frames are { width, height, data } with RGBA bytes.
// ---------------------------------------------------------------------------------------------

/** Per-pixel brightness gain of `frame` over `ref`, weighted toward the dot color. */
function signal(frame, ref, color) {
  const [r, g, b] = hexRgb(color);
  const s = r + g + b || 1;
  const w = [r / s, g / s, b / s];
  const n = frame.width * frame.height;
  const out = new Float32Array(n);
  const a = frame.data;
  const k = ref.data;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    out[i] = w[0] * (a[p] - k[p]) + w[1] * (a[p + 1] - k[p + 1]) + w[2] * (a[p + 2] - k[p + 2]);
  }
  return out;
}

/**
 * Fraction of full brightness at each pixel: (dots - black) / (white - black). This makes dark or
 * steeply lit surfaces as easy to read as bright ones. Pixels the projector does not light get 0.
 */
function ratio(sig, whiteSig, minLit = 6) {
  const out = new Float32Array(sig.length);
  for (let i = 0; i < sig.length; i++) out[i] = whiteSig[i] >= minLit ? sig[i] / whiteSig[i] : 0;
  return out;
}

/**
 * Find bright blobs in a ratio image (0..1). Returns [{ x, y, area, pixels: Int32Array }],
 * x/y = weighted centroid in pixel coordinates (pixel centers at +0.5).
 */
function detectBlobs(img, width, height, { threshold = 0.45, minArea = 3, maxArea } = {}) {
  const thr = threshold;
  const n = width * height;
  maxArea = maxArea || n / 50;
  const label = new Int32Array(n).fill(-1);
  const blobs = [];
  const stack = new Int32Array(n);
  const sig = img;
  for (let start = 0; start < n; start++) {
    if (label[start] !== -1 || sig[start] < thr) continue;
    const id = blobs.length;
    let sp = 0;
    stack[sp++] = start;
    label[start] = id;
    const pix = [];
    let sw = 0;
    let sx = 0;
    let sy = 0;
    let touchesBorder = false;
    while (sp) {
      const i = stack[--sp];
      pix.push(i);
      const x = i % width;
      const y = (i - x) / width;
      const w = Math.min(1, sig[i]) - thr * 0.5;
      sw += w;
      sx += w * (x + 0.5);
      sy += w * (y + 0.5);
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;
      if (x > 0 && label[i - 1] === -1 && sig[i - 1] >= thr) (label[i - 1] = id), (stack[sp++] = i - 1);
      if (x < width - 1 && label[i + 1] === -1 && sig[i + 1] >= thr) (label[i + 1] = id), (stack[sp++] = i + 1);
      if (y > 0 && label[i - width] === -1 && sig[i - width] >= thr) (label[i - width] = id), (stack[sp++] = i - width);
      if (y < height - 1 && label[i + width] === -1 && sig[i + width] >= thr) (label[i + width] = id), (stack[sp++] = i + width);
    }
    blobs.push({ x: sx / sw, y: sy / sw, area: pix.length, pixels: Int32Array.from(pix), ok: !touchesBorder && pix.length >= minArea && pix.length <= maxArea });
  }
  return { blobs: blobs.filter((b) => b.ok).map(({ ok, ...b }) => b), threshold: thr };
}

/**
 * Decode the id of every blob from the bit frame pairs.
 * pairs: [{ on: signalImage, off: signalImage }] for bit 0, 1, ...
 * Returns blobs with { id, confidence } (id = -1 if unsure or not a valid dot).
 */
function decodeBlobs(blobs, allSig, pairs, dotCount, { minConfidence = 0.2 } = {}) {
  const mean = (img, pix) => {
    let s = 0;
    for (let i = 0; i < pix.length; i++) s += img[pix[i]];
    return s / pix.length;
  };
  const out = blobs.map((b) => {
    const ref = Math.max(1, mean(allSig, b.pixels));
    let id = 0;
    let conf = Infinity;
    pairs.forEach((p, k) => {
      const d = (mean(p.on, b.pixels) - mean(p.off, b.pixels)) / ref;
      if (d > 0) id |= 1 << k;
      conf = Math.min(conf, Math.abs(d));
    });
    const valid = conf >= minConfidence && id < dotCount;
    return { ...b, id: valid ? id : -1, confidence: Math.round(conf * 100) / 100 };
  });
  // The same id twice means at least one of them is wrong: drop both.
  const seen = new Map();
  for (const b of out) if (b.id >= 0) seen.set(b.id, (seen.get(b.id) || 0) + 1);
  for (const b of out) if (b.id >= 0 && seen.get(b.id) > 1) b.id = -1;
  return out;
}

module.exports = { DEFAULT_DOTS, hexRgb, dotLayout, subsetLayout, bitCount, frameSequence, frameSpec, signal, ratio, detectBlobs, decodeBlobs };
