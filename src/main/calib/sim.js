'use strict';
// Simulated webcam: renders what a camera would see when the projector lights the modeled scene.
// Used by the unit tests and by the app's --sim-camera option to test calibration without hardware.

const M = require('./math');
const { raycast, occluded } = require('./model');
const { hexRgb } = require('./dots');
const { stripeOn } = require('./graycode');

/**
 * Prepare a simulation. truth = { state (shapes), projector (true projector view incl. width/height),
 * camera (true webcam view incl. width/height), wallZ (optional back wall), ambient, noise, supersample }.
 * Returns { render(spec) -> RGBA frame }, spec as produced by dots.frameSpec (or null = projector dark).
 */
function createSimulation({ state, projector, camera, wallZ = -0.6, ambient = 12, noise = 2, supersample = 2, seed = 1, albedo: albedos = {} }) {
  const cam = M.prepared(camera);
  const proj = M.prepared(projector);
  const W = camera.width;
  const H = camera.height;
  const ss = supersample;
  const n = W * H * ss * ss;
  // Per sample: projector pixel it receives light from (or NaN), albedo * cos factor.
  const qx = new Float32Array(n).fill(NaN);
  const qy = new Float32Array(n).fill(NaN);
  const gain = new Float32Array(n);
  const planes = wallZ === null ? [] : [{ name: 'wall', point: { x: 0, y: 0, z: wallZ }, normal: { x: 0, y: 0, z: 1 } }];
  const opts = { floor: true, floorExtent: 3, planes };
  let k = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++, k++) {
          const ray = M.pixelRay(cam, x + (sx + 0.5) / ss, y + (sy + 0.5) / ss);
          const hit = raycast(state, ray.origin, ray.dir, opts);
          if (!hit) continue;
          const albedo = hit.surface === 'floor' ? 0.55 : hit.surface === 'wall' ? 0.65 : albedos[hit.shape] ?? 0.8;
          const toProj = M.norm(M.sub(proj.position, hit.point));
          const cos = M.dot(hit.normal, toProj);
          gain[k] = albedo * Math.max(0.15, cos) * 0.9;
          if (cos <= 0) continue;
          if (occluded(state, proj.position, hit.point, { floor: false })) continue; // shadow
          const q = M.project(proj, hit.point);
          if (!q || q.x < 0 || q.y < 0 || q.x >= projector.width || q.y >= projector.height) continue;
          qx[k] = q.x;
          qy[k] = q.y;
        }
      }
    }
  }
  let s = seed >>> 0;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);

  /** opts.exposure: camera exposure factor (light and ambient scale with it; the noise does not). */
  function render(spec, { exposure = 1 } = {}) {
    const out = new Uint8ClampedArray(W * H * 4);
    const bg = spec ? hexRgb(spec.background) : [0, 0, 0];
    const fg = spec ? hexRgb(spec.color) : [0, 0, 0];
    // Index the points on a grid of cells for fast lookup.
    const pts = spec ? spec.points : [];
    const cell = spec ? Math.max(4, spec.radius * 2) : 1;
    const grid = new Map();
    for (let i = 0; i < pts.length; i += 2) {
      const key = `${Math.floor(pts[i] / cell)},${Math.floor(pts[i + 1] / cell)}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(pts[i], pts[i + 1]);
    }
    const r2 = spec ? spec.radius * spec.radius : 0;
    const lit = (x, y) => {
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const list = grid.get(`${cx + a},${cy + b}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i += 2) if ((list[i] - x) ** 2 + (list[i + 1] - y) ** 2 <= r2) return true;
      }
      return false;
    };
    let k = 0;
    for (let p = 0; p < W * H; p++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = 0; i < ss * ss; i++, k++) {
        let c = [0, 0, 0];
        if (spec && !Number.isNaN(qx[k])) {
          const sx = spec.width > 1 ? qx[k] * (spec.width / projector.width) : qx[k];
          const sy = spec.height > 1 ? qy[k] * (spec.height / projector.height) : qy[k];
          c = spec.stripes ? (stripeOn(spec.stripes, sx, sy) ? fg : bg) : lit(sx, sy) ? fg : bg;
        }
        r += c[0] * gain[k];
        g += c[1] * gain[k];
        b += c[2] * gain[k];
      }
      const d = ss * ss;
      // Quantized like a real 8-bit camera: faint light below one step is lost.
      out[p * 4] = Math.round((r / d + ambient) * exposure + (rand() - 0.5) * 2 * noise);
      out[p * 4 + 1] = Math.round((g / d + ambient) * exposure + (rand() - 0.5) * 2 * noise);
      out[p * 4 + 2] = Math.round((b / d + ambient) * exposure + (rand() - 0.5) * 2 * noise);
      out[p * 4 + 3] = 255;
    }
    return { width: W, height: H, data: out };
  }

  return { render, width: W, height: H };
}

module.exports = { createSimulation };
