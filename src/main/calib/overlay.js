'use strict';
// Debug overlays on webcam frames: model wireframe as seen from the solved webcam pose, landmarks,
// and the detected dots colored by how they were used.

const M = require('./math');
const { modelEdges, projectLandmarks } = require('./model');
const img = require('./image');

function drawModel(out, state, cameraView, color = '#ff40ff') {
  const cam = M.prepared(cameraView);
  for (const [a, b] of modelEdges(state, cameraView)) {
    const p = M.project(cam, a);
    const q = M.project(cam, b);
    if (p && q) img.line(out, p, q, color, Math.max(1, Math.round(out.width / 800)));
  }
}

/**
 * base: RGBA webcam frame. info: { state, camera (view or null), landmarks: [{ point, x, y }] in base pixels,
 * blobs, pairs, inliers (from a calibration run, optional), grid: step or 0 }
 */
function drawOverlay(base, { state, camera, landmarks = [], blobs, pairs, inliers, grid = 0 }) {
  const out = img.copyImage(base);
  const s = Math.max(1, Math.round(out.width / 800));
  if (grid) img.grid(out, grid);
  if (camera) drawModel(out, state, camera);
  if (blobs) {
    const used = new Map();
    (pairs || []).forEach((p, i) => used.set(p.id, inliers && inliers[i]));
    for (const b of blobs) {
      const color = b.id < 0 ? '#ff3030' : used.has(b.id) ? (used.get(b.id) ? '#30ff60' : '#ffa000') : '#4080ff';
      img.circle(out, b, 3 * s, color, s);
    }
  }
  if (camera) {
    const predicted = projectLandmarks(state, camera);
    predicted.forEach((l, i) => {
      if (!l.pixel) return;
      img.circle(out, l.pixel, 5 * s, '#00e5ff', s);
      img.text(out, l.pixel.x + 6 * s, l.pixel.y + 4 * s, i, '#00e5ff', 2 * s);
    });
  }
  for (const l of landmarks) {
    if (l.clicked) img.line(out, l.clicked, l, '#ffff00', s);
    img.cross(out, l, 7 * s, '#ffff00', s);
  }
  return out;
}

module.exports = { drawOverlay, drawModel };
