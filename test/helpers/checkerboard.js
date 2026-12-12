'use strict';
// Synthetic webcam with a distorting lens looking at a printed checkerboard, for lens tests.
const L = require('../../src/main/calib/lens');

const TRUE = { width: 960, height: 540, fx: 700, fy: 703, cx: 488, cy: 262, k1: -0.28, k2: 0.09, p1: 0.0008, p2: -0.0006, k3: 0 };
const COLS = 9;
const ROWS = 6;
const SQ = 25; // mm

function rotation(ax, ay, az) {
  const r = (a) => (a * Math.PI) / 180;
  return L.rodrigues([r(ax), r(ay), r(az)]);
}

/** Render the board (white margin of one square around it) seen with pose R, t. */
function renderBoard(R, t, lens = TRUE) {
  const { width: w, height: h } = lens;
  const data = new Uint8ClampedArray(w * h * 4);
  // Plane Z = 0 in board coordinates: camera point = R [X Y 0] + t. Ray d: solve s d = R [X Y 0] + t.
  const n = [R[0][2], R[1][2], R[2][2]]; // plane normal in camera coordinates
  const nt = n[0] * t[0] + n[1] * t[1] + n[2] * t[2];
  const sample = (u, v) => {
    const q = L.undistortNormalized(lens, (u - lens.cx) / lens.fx, (v - lens.cy) / lens.fy);
    const d = [q.x, q.y, 1];
    const s = nt / (n[0] * d[0] + n[1] * d[1] + n[2] * d[2]);
    if (!(s > 0)) return 60;
    const p = [d[0] * s - t[0], d[1] * s - t[1], d[2] * s - t[2]];
    // Back to board coordinates: R^T p.
    const X = R[0][0] * p[0] + R[1][0] * p[1] + R[2][0] * p[2];
    const Y = R[0][1] * p[0] + R[1][1] * p[1] + R[2][1] * p[2];
    const i = Math.floor(X / SQ) + 1;
    const j = Math.floor(Y / SQ) + 1;
    if (i < -1 || j < -1 || i > COLS + 1 || j > ROWS + 1) return 70; // background
    if (i < 0 || j < 0 || i > COLS || j > ROWS) return 235; // white border
    return (i + j) % 2 ? 235 : 25;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) s += sample(x + ox, y + oy);
      const o = 4 * (y * w + x);
      data[o] = data[o + 1] = data[o + 2] = s / 4;
      data[o + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

// The renderer samples pixel (i, j) around (i + 0.5, j + 0.5); the app puts pixel centers at (i, j).
const TRUE_PX = { ...TRUE, cx: TRUE.cx - 0.5, cy: TRUE.cy - 0.5 };

function truthCorners(R, t) {
  const out = [];
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) out.push(L.projectPoint(TRUE_PX, R, t, i * SQ, j * SQ));
  return out;
}

const POSES = [
  [[0, 0, 0], [-100, -60, 420]],
  [[25, 0, 5], [-110, -50, 400]],
  [[-25, 10, 0], [-90, -70, 430]],
  [[0, 30, -8], [-80, -60, 380]],
  [[10, -30, 10], [-120, -55, 420]],
  [[-15, -20, 20], [-20, -110, 360]],
  [[20, 20, -15], [-190, -20, 450]],
  [[5, 5, 30], [-60, -140, 440]],
];

module.exports = { TRUE, TRUE_PX, COLS, ROWS, SQ, POSES, rotation, renderBoard, truthCorners };
