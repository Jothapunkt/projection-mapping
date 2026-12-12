// Output warp ("touch-up"): a grid of control points that moves parts of the projector image after
// it is rendered, like the corner pin / mesh warp of VJ software. Shared by the main process (API,
// validation) and the output window (rendering, dragging).
//
// A warp is { enabled, cols, rows, points: [[x, y], ...] }: (cols + 1) * (rows + 1) points, row by
// row from the top left, in output image coordinates (0..1 left to right, 0..1 top to bottom). Point
// (i, j) is where the image's grid corner (i / cols, j / rows) ends up. 1 x 1 is a corner pin
// (perspective-correct); larger grids interpolate each cell bilinearly.
//
// UMD without dependencies: `require()` in Node, a classic <script> in the renderer (globalThis.PMWarp).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PMWarp = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX = 16;

  function identity(cols = 1, rows = 1) {
    const points = [];
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) points.push([i / cols, j / rows]);
    return { enabled: true, cols, rows, points };
  }

  const finite = (v) => typeof v === 'number' && Number.isFinite(v);

  /** Valid warp or null (null = no warp). */
  function normalize(w) {
    if (!w || typeof w !== 'object') return null;
    const cols = Math.round(Math.max(1, Math.min(MAX, Number(w.cols) || 1)));
    const rows = Math.round(Math.max(1, Math.min(MAX, Number(w.rows) || 1)));
    const n = (cols + 1) * (rows + 1);
    let points = Array.isArray(w.points) ? w.points.map((p) => (Array.isArray(p) ? [Number(p[0]), Number(p[1])] : p && typeof p === 'object' ? [Number(p.x), Number(p.y)] : null)) : null;
    if (!points || points.length !== n || !points.every((p) => p && finite(p[0]) && finite(p[1]))) points = identity(cols, rows).points;
    points = points.map(([x, y]) => [round(Math.max(-1, Math.min(2, x))), round(Math.max(-1, Math.min(2, y)))]);
    return { enabled: w.enabled !== false, cols, rows, points };
  }

  const round = (v) => Math.round(v * 1e6) / 1e6;

  function isIdentity(w) {
    if (!w) return true;
    const id = identity(w.cols, w.rows).points;
    return w.points.every((p, k) => Math.abs(p[0] - id[k][0]) < 1e-6 && Math.abs(p[1] - id[k][1]) < 1e-6);
  }

  const active = (w) => !!(w && w.enabled && !isIdentity(w));

  /** 3x3 homography mapping the unit square corners (0,0),(1,0),(1,1),(0,1) to quad q[0..3]. */
  function squareToQuad(q) {
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
    const dx1 = x1 - x2;
    const dx2 = x3 - x2;
    const dy1 = y1 - y2;
    const dy2 = y3 - y2;
    const sx = x0 - x1 + x2 - x3;
    const sy = y0 - y1 + y2 - y3;
    let g = 0;
    let h = 0;
    if (Math.abs(sx) > 1e-12 || Math.abs(sy) > 1e-12) {
      const den = dx1 * dy2 - dx2 * dy1;
      g = (sx * dy2 - dx2 * sy) / den;
      h = (dx1 * sy - sx * dy1) / den;
    }
    return [
      [x1 - x0 + g * x1, x3 - x0 + h * x3, x0],
      [y1 - y0 + g * y1, y3 - y0 + h * y3, y0],
      [g, h, 1],
    ];
  }

  function applyH(H, u, v) {
    const w = H[2][0] * u + H[2][1] * v + H[2][2];
    return [(H[0][0] * u + H[0][1] * v + H[0][2]) / w, (H[1][0] * u + H[1][1] * v + H[1][2]) / w];
  }

  function invert3(m) {
    const [a, b, c] = m[0];
    const [d, e, f] = m[1];
    const [g, h, i] = m[2];
    const A = e * i - f * h;
    const B = -(d * i - f * g);
    const C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-15) return null;
    return [
      [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
      [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
      [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
    ];
  }

  const at = (w, i, j) => w.points[j * (w.cols + 1) + i];

  /** Where image point (u, v) (0..1) lands in the output. */
  function evaluate(w, u, v) {
    if (!w) return [u, v];
    if (w.cols === 1 && w.rows === 1) return applyH(squareToQuad([at(w, 0, 0), at(w, 1, 0), at(w, 1, 1), at(w, 0, 1)]), u, v);
    const fu = Math.max(0, Math.min(w.cols - 1e-9, u * w.cols));
    const fv = Math.max(0, Math.min(w.rows - 1e-9, v * w.rows));
    const i = Math.floor(fu);
    const j = Math.floor(fv);
    const s = u * w.cols - i;
    const t = v * w.rows - j;
    const p00 = at(w, i, j);
    const p10 = at(w, i + 1, j);
    const p01 = at(w, i, j + 1);
    const p11 = at(w, i + 1, j + 1);
    return [0, 1].map((k) => (p00[k] * (1 - s) + p10[k] * s) * (1 - t) + (p01[k] * (1 - s) + p11[k] * s) * t);
  }

  /** Same warp on another grid size (keeps what was dragged as far as the new grid can). */
  function resample(w, cols, rows) {
    const out = identity(cols, rows);
    if (w) out.points = out.points.map(([u, v]) => evaluate(w, u, v).map(round));
    out.enabled = w ? w.enabled : true;
    return out;
  }

  /**
   * Triangle mesh for rendering: positions (output, 0..1, y down) and uvs (image, 0..1, y down),
   * `sub` subdivisions per cell (corner pins are subdivided too, so the perspective stays correct).
   */
  function mesh(w, sub = 8) {
    const cols = w.cols * sub;
    const rows = w.rows * sub;
    const positions = [];
    const uvs = [];
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        const u = i / cols;
        const v = j / rows;
        const p = evaluate(w, u, v);
        positions.push(p[0], p[1]);
        uvs.push(u, v);
      }
    }
    const indices = [];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const a = j * (cols + 1) + i;
        indices.push(a, a + cols + 1, a + 1, a + 1, a + cols + 1, a + cols + 2);
      }
    }
    return { positions, uvs, indices };
  }

  return { MAX, identity, normalize, isIdentity, active, evaluate, resample, mesh, squareToQuad, applyH, invert3 };
});
