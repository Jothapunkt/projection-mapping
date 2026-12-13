'use strict';
// Runs a calibration against the live app: projects the coded dot frames, grabs webcam frames,
// solves, and applies the result. Independent of Electron so it can be tested with the simulated camera.
//
// io = {
//   outputSize() -> Promise<{ width, height }>            output window size in device pixels
//   showPattern(spec | null) -> Promise                    draw a dot frame (null = back to the scene)
//   grabFrame({ maxWidth }) -> Promise<{ width, height, data }>   raw RGBA webcam frame
//   webcamSize() -> Promise<{ width, height }>
//   lockExposure(bool) -> Promise                          optional, best effort
//   setExposure(factor, camera) -> Promise<{ factor }>     optional: raise exposure/gain (1 = back)
// }

const D = require('./dots');
const { calibrate, findDots, snapLandmarks } = require('./solve');
const { landmarkPoints, projectLandmarks, raycast } = require('./model');
const { drawOverlay, drawModel } = require('./overlay');
const X = require('./reconstruct');
const G3 = require('../../shared/geometry');
const img = require('./image');
const G = require('./graycode');
const M = require('./math');
const LENS = require('./lens');
const { fovRangeFromThrowRatio, roundView } = require('./solve');
const { httpError, normalizeShape } = require('../state');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function quality(rms) {
  if (rms === null || rms === undefined) return 'failed';
  return rms <= 1.5 ? 'good' : rms <= 4 ? 'ok' : 'poor';
}

/** Shape id hit by the projector ray through output pixel (x, y), with the current projector pose. */
function shapeAtDot(state, proj, d) {
  const ray = M.pixelRay(proj, d.x, d.y);
  const hit = raycast(state, ray.origin, ray.dir, { floor: false });
  return hit && hit.shape ? hit.shape : null;
}

/** Ids of the shapes in `focus` (true = every visible shape; or a list of shape / group ids). */
function focusShapes(state, focus) {
  if (focus === true || focus === 'shapes' || focus === 'all') return null;
  const want = new Set([].concat(focus).flatMap((f) => String(f).split(',')).map((x) => x.trim()).filter(Boolean));
  const ids = new Set();
  for (const s of state.shapes) if (want.has(s.id) || (s.group && want.has(s.group))) ids.add(s.id);
  const unknown = [...want].filter((w) => !state.shapes.some((s) => s.id === w || s.group === w));
  if (unknown.length) throw httpError(400, `Unknown shape or group: ${unknown.join(', ')}`);
  return ids;
}

/**
 * Dot layout that concentrates the dots on the modeled shapes (as the current projector pose sees
 * them): a denser grid on the shapes, plus the normal grid everywhere else so the wall and floor
 * still take part. focus: true (all visible shapes) or shape / group ids.
 */
function focusLayout(state, cfg, width, height, focus) {
  const only = focusShapes(state, focus);
  const proj = M.prepared({ ...state.projector, width, height });
  const on = (d) => {
    const id = shapeAtDot(state, proj, d);
    return !!id && (!only || only.has(id));
  };
  const base = D.dotLayout(cfg, width, height);
  const baseOn = base.dots.filter(on).length;
  if (!baseOn) throw httpError(422, 'With the current projector pose no dot lands on the focused shapes. Check the projector pose (pm projector) or calibrate without --focus first.');
  // Aim for about as many dots on the shapes as the whole grid has (at most 4x denser, 120 columns).
  const factor = Math.max(1, Math.min(4, Math.sqrt((0.8 * base.dots.length) / baseOn), 120 / base.cols));
  const dense = D.dotLayout({ ...cfg, cols: Math.round(base.cols * factor), rows: Math.round(base.rows * factor) }, width, height);
  const denseOn = dense.dots.filter(on);
  const far = (d) => denseOn.every((q) => Math.hypot(q.x - d.x, q.y - d.y) > 0.75 * dense.dx);
  const off = base.dots.filter((d) => !on(d) && far(d));
  const dots = [...denseOn, ...off].map((d, i) => ({ ...d, id: i }));
  return { ...dense, dots, focus: { shapes: only ? [...only] : 'all', onShapes: denseOn.length, elsewhere: off.length, density: Math.round(factor * 100) / 100 } };
}

function createCalibrator(store, io) {
  let running = false;
  let last = null; // { result, debugImage }

  /** Ids of the cameras to use: 'main' plus extra cameras (all, or opts.cameras). */
  function cameraIds(only) {
    const ids = ['main', ...store.get().calibration.cameras.map((c) => c.id)];
    if (!only || !only.length) return ids;
    const want = [].concat(only);
    for (const w of want) if (!ids.includes(w)) throw httpError(404, `No camera "${w}"`);
    return want;
  }

  async function grab(camera, maxWidth, average) {
    let frame = await io.grabFrame({ maxWidth, camera });
    if (average > 1) {
      const acc = new Float32Array(frame.data.length);
      for (let k = 0; k < average; k++) {
        if (k) {
          await sleep(40);
          frame = await io.grabFrame({ maxWidth, camera });
        }
        for (let i = 0; i < acc.length; i++) acc[i] += frame.data[i];
      }
      frame = { width: frame.width, height: frame.height, data: Uint8ClampedArray.from(acc, (v) => v / average) };
    }
    return frame;
  }

  /** Project the coded frames once and grab every camera for each. Returns { cameraId: frames }. */
  async function captureSequence(layout, cams, { settleMs, average = 1, maxWidth = 1280 } = {}) {
    const out = Object.fromEntries(cams.map((c) => [c, { bits: [] }]));
    const failed = {};
    for (const f of D.frameSequence(layout)) {
      await io.showPattern(D.frameSpec(layout, f));
      await sleep(settleMs);
      for (const c of cams) {
        if (failed[c]) continue;
        let frame;
        try {
          frame = await grab(c, maxWidth, average);
        } catch (err) {
          if (cams.length === 1) throw err;
          failed[c] = err.message;
          continue;
        }
        const frames = out[c];
        if (f.show === 'bit') (frames.bits[f.bit] ||= {})[f.value ? 'on' : 'off'] = frame;
        else frames[f.name] = frame;
      }
    }
    for (const c of Object.keys(failed)) delete out[c];
    return { frames: out, failed };
  }

  /**
   * Dark surfaces (a black board) reflect little light, so their dots are often lost in the noise.
   * After the normal capture, the dots that land on modeled shapes (current projector pose) but were
   * decoded by no camera are projected again on their own, with the camera's exposure raised (where
   * the camera allows it) and more frames averaged. calibrate() merges them as frames.passes.
   * Returns a summary, or null when no second pass was needed.
   */
  async function boostDark(state, layout, cams, framesByCam, opts) {
    const proj = M.prepared({ ...state.projector, width: layout.width, height: layout.height });
    const onShape = layout.dots.filter((d) => shapeAtDot(state, proj, d));
    if (!onShape.length) return null;
    const decoded = new Set();
    for (const c of cams) {
      const f = framesByCam[c];
      if (!f || !f.all) continue;
      for (const b of findDots(f, layout, opts).blobs) if (b.id >= 0) decoded.add(b.id);
    }
    const missing = onShape.filter((d) => !decoded.has(d.id));
    if (missing.length < 6 || missing.length < 0.15 * onShape.length) return null;
    const sub = D.subsetLayout(layout, missing.map((d) => d.id));
    const factor = Math.max(1, Number(opts.boostGain) || 4);
    const exposure = {};
    for (const c of cams) {
      if (!io.setExposure) break;
      const r = await io.setExposure(factor, c).catch(() => null);
      if (r && r.factor > 1) exposure[c] = Math.round(r.factor * 100) / 100;
    }
    const average = Math.max(4, (opts.average || 1) * 4);
    let pass;
    try {
      pass = await captureSequence(sub, cams, { settleMs: Math.round(opts.settleMs * (Object.keys(exposure).length ? 1.5 : 1)), average, maxWidth: opts.maxWidth });
    } finally {
      for (const c of Object.keys(exposure)) await io.setExposure(1, c).catch(() => {});
    }
    for (const [c, frames] of Object.entries(pass.frames)) if (framesByCam[c]) (framesByCam[c].passes ||= []).push({ layout: sub, frames, minLit: 2 });
    return { dots: missing.length, onShapes: onShape.length, average, exposure };
  }

  /**
   * opts: { apply (default true), dots: {cols, rows, size, color, background}, settleMs, average,
   *         floor, fix: ['fov','lensShift',...], snap (px | false), maxWidth,
   *         focus (true | shape/group ids: denser dots on those shapes), boost (default true), boostGain }
   */
  async function run(opts = {}) {
    if (running) throw httpError(409, 'A calibration is already running');
    // By default use every camera that is set up (6+ landmarks or a solved pose). If none is, use main
    // so the error says what to do.
    const ready = (id) => { const c = store.cameraCalibration(id); return c.landmarks.length >= 6 || !!c.camera; };
    const chosen = !!(opts.cameras && opts.cameras.length);
    let cams = chosen ? cameraIds(opts.cameras) : cameraIds().filter(ready);
    if (!cams.length) cams = ['main'];
    const skipped = chosen ? [] : cameraIds().filter((id) => !cams.includes(id));
    running = true;
    const t0 = Date.now();
    const state = store.get();
    const cal = state.calibration;
    let captured;
    let layout;
    let boost = null;
    try {
      const size = await io.outputSize();
      const cfg = { ...cal.dots, ...(opts.dots || {}) };
      layout = opts.focus ? focusLayout(state, cfg, size.width, size.height, opts.focus) : D.dotLayout(cfg, size.width, size.height);
      if (io.lockExposure) await io.lockExposure(true).catch(() => {});
      const settleMs = opts.settleMs ?? cal.settleMs;
      captured = await captureSequence(layout, cams, { settleMs, average: opts.average, maxWidth: opts.maxWidth });
      if (opts.boost !== false) boost = await boostDark(state, layout, cams, captured.frames, { ...opts, settleMs, size });
    } finally {
      await io.showPattern(null).catch(() => {});
      if (io.lockExposure) await io.lockExposure(false).catch(() => {});
      running = false;
    }
    const captureMs = Date.now() - t0;
    const views = Object.entries(captured.frames).map(([id, frames]) => {
      const cc = store.cameraCalibration(id);
      // With a calibrated lens the frames are undistorted and the camera's fov is known.
      const ideal = cc.lens && frames.all ? LENS.idealCamera(cc.lens, frames.all.width, frames.all.height) : null;
      return { id, frames, landmarks: cc.landmarks, previous: cc.camera, ...(ideal ? { fov: ideal.fov } : {}) };
    });
    let result;
    try {
      result = calibrate({ state, layout, views, options: opts });
    } catch (err) {
      // Keep debug images of what was detected, even when solving failed.
      try {
        const imgs = {};
        for (const v of views) {
          const dots = findDots(v.frames, layout, opts);
          imgs[v.id] = img.encodePNG(drawOverlay(v.frames.white, { state, blobs: dots.blobs, landmarks: toPixels(v.landmarks, v.frames.white) }));
        }
        last = { result: { ok: false, error: err.message }, debugImages: imgs };
      } catch {}
      err.details = { ...(err.details || {}), seconds: (Date.now() - t0) / 1000 };
      throw err;
    }
    const { _debug, ...summary } = result;
    if (state.warp && state.warp.enabled && require('../../shared/warp').active(state.warp)) {
      summary.warnings.push('An output warp (touch-up) is active. Calibrations measure the unwarped projector, so after applying this the warp corrects twice: reset it (pm warp reset) and touch up again if needed.');
    }
    if (layout.focus) summary.focus = layout.focus;
    if (boost) summary.boost = boost;
    for (const id of skipped) summary.warnings.push(`Camera "${id}" skipped: it needs 6 landmarks first ("pm landmarks set ... --camera ${id}").`);
    for (const [id, msg] of Object.entries(captured.failed)) summary.warnings.push(`Camera "${id}" could not be read: ${msg}`);
    const apply = opts.apply !== false;
    if (apply) {
      // One undo step: projector plus every camera pose.
      const pose = (c) => ({ position: c.position, rotation: c.rotation, fov: c.fov, lensShift: c.lensShift });
      const main = summary.cameras.find((c) => c.id === 'main');
      const cameras = cal.cameras.map((c) => {
        const solved = summary.cameras.find((x) => x.id === c.id);
        return solved ? { ...c, camera: pose(solved) } : c;
      });
      store.patch({ projector: summary.projector, calibration: { ...(main ? { camera: pose(main) } : {}), cameras } });
    }
    const out = {
      ok: true,
      applied: apply,
      quality: quality(summary.error.rms),
      ...summary,
      seconds: { capture: captureMs / 1000, total: (Date.now() - t0) / 1000 },
    };
    const debugImages = {};
    for (const dv of _debug.views) {
      const v = views.find((x) => x.id === dv.id);
      debugImages[dv.id] = img.encodePNG(
        drawOverlay(v.frames.white, {
          state: { ...state, projector: summary.projector },
          camera: dv.cameraView,
          landmarks: dv.landmarks.map((l) => ({ ...l, clicked: clickedFrom(v.frames.white, l, v.landmarks) })),
          blobs: dv.blobs,
          pairs: dv.pairs,
          inliers: dv.inliers,
        })
      );
    }
    last = { result: out, debugImages };
    return out;
  }

  function clickedFrom(frame, l, originals) {
    const o = (originals || []).find((x) => x.point === l.point);
    return o ? { x: o.u * frame.width, y: o.v * frame.height } : undefined;
  }

  /**
   * Webcam pixel coordinates sent by a caller are in the camera's full frame (what pm webcam saves
   * without --max-width, and the labels of pm landmarks overlay --grid), unless body.imageWidth says
   * they were read off an image of another width. Returns { f (multiply to get pixels of an image
   * targetWidth wide), image: { width, height, assumed } } and rejects points outside that image, so
   * a wrong scale fails loudly instead of silently giving wrong positions.
   * frame: the full frame size if known (else the target is taken as the full frame).
   */
  function pixelScale(body, frame, targetWidth, targetHeight, pts = []) {
    const full = frame || { width: targetWidth, height: targetHeight };
    const W = Number(body.imageWidth) || full.width;
    const H = Number(body.imageHeight) || Math.round((W * full.height) / full.width);
    const image = { width: W, height: H, assumed: !body.imageWidth };
    const tol = 0.02;
    const bad = pts.find((p) => p && (p.x < -tol * W || p.y < -tol * H || p.x > W * (1 + tol) || p.y > H * (1 + tol)));
    if (bad) {
      throw httpError(400, `Pixel ${bad.x},${bad.y} is outside the ${W}x${H} image the coordinates are read in (${image.assumed ? 'default: the full webcam frame' : 'from imageWidth'}). If you read it off another image, pass its width (--image-width W, or --image-width <the image file>).`);
    }
    return { f: targetWidth / W, image };
  }

  async function frameSize(camera) {
    try {
      return await io.webcamSize(camera || 'main');
    } catch {
      return null;
    }
  }

  function toPixels(landmarks, frame) {
    return landmarks.map((l) => ({ point: l.point, x: l.u * frame.width, y: l.v * frame.height }));
  }

  /** Model points that can be used as landmarks, with predicted webcam pixels if the webcam pose is known. */
  async function points({ camera = 'main' } = {}) {
    const state = store.get();
    const cc = store.cameraCalibration(camera);
    const cam = cc.camera;
    let size = null;
    if (cam) size = await io.webcamSize(camera).catch(() => null);
    const list = cam && size ? projectLandmarks(state, { ...cam, ...size }) : landmarkPoints(state);
    const r = (x) => Math.round(x * 10) / 10;
    const r4 = (x) => Math.round(x * 1e4) / 1e4;
    return list.map((l, i) => ({
      index: i,
      name: l.name,
      world: { x: r4(l.world.x), y: r4(l.world.y), z: r4(l.world.z) },
      ...(l.pixel !== undefined ? { webcam: l.pixel ? { x: r(l.pixel.x), y: r(l.pixel.y) } : null } : {}),
      set: cc.landmarks.some((m) => m.point === l.name),
    }));
  }

  /**
   * Set landmarks. body: { landmarks: [{ point, x, y } | { point, u, v }], imageWidth, imageHeight, replace }
   * x/y are pixels in an image of imageWidth x imageHeight (default: the full webcam frame).
   */
  async function setLandmarks(body = {}) {
    const list = Array.isArray(body) ? body : body.landmarks;
    if (!Array.isArray(list)) throw httpError(400, 'Send { "landmarks": [{ "point": "box1:top-front-left", "x": 412, "y": 233 }], "imageWidth": 1280 }');
    const names = new Set(landmarkPoints(store.get()).map((l) => l.name));
    const needPx = list.some((l) => l.u === undefined);
    let W = Number(body.imageWidth) || 0;
    let H = Number(body.imageHeight) || 0;
    const camera = body.camera || 'main';
    const cc = store.cameraCalibration(camera);
    if (needPx && (!W || !H)) {
      const s = await io.webcamSize(camera);
      if (!W) W = s.width;
      if (!H) H = Math.round((W * s.height) / s.width);
    }
    if (needPx) pixelScale({ imageWidth: W, imageHeight: H }, null, W, H, list.filter((l) => l && l.u === undefined));
    const parsed = list.map((l) => {
      if (!l || typeof l.point !== 'string') throw httpError(400, 'Each landmark needs a "point" name (see GET /api/calibration/points)');
      if (!names.has(l.point)) throw httpError(400, `Unknown point "${l.point}". GET /api/calibration/points lists them.`);
      const u = l.u !== undefined ? Number(l.u) : Number(l.x) / W;
      const v = l.v !== undefined ? Number(l.v) : Number(l.y) / H;
      if (!Number.isFinite(u) || !Number.isFinite(v)) throw httpError(400, `Landmark "${l.point}" needs x and y (or u and v)`);
      return { point: l.point, u, v };
    });
    const current = body.replace ? [] : cc.landmarks.filter((m) => !parsed.some((p) => p.point === m.point));
    store.patchCameraCalibration(camera, { landmarks: [...current, ...parsed] });
    return store.cameraCalibration(camera).landmarks;
  }

  function removeLandmarks(names, camera = 'main') {
    const cc = store.cameraCalibration(camera);
    const keep = names && names.length ? cc.landmarks.filter((l) => !names.includes(l.point)) : [];
    store.patchCameraCalibration(camera, { landmarks: keep });
    return store.cameraCalibration(camera).landmarks;
  }

  /**
   * A fresh webcam frame with landmarks, model wireframe (from the last solved webcam pose) and an
   * optional pixel grid. opts: { grid, maxWidth, crop: {x,y,width,height}, snap }
   */
  async function overlay(opts = {}) {
    const state = store.get();
    const camera = opts.camera || 'main';
    const cc = store.cameraCalibration(camera);
    const frame = await io.grabFrame({ maxWidth: 0, camera });
    let lms = toPixels(cc.landmarks, frame);
    if (opts.snap) lms = snapLandmarks(frame, lms, opts.snap === true ? 0.012 * frame.width : Number(opts.snap));
    const cam = cc.camera ? { ...cc.camera, width: frame.width, height: frame.height } : null;
    let out = drawOverlay(frame, { state, camera: cam, landmarks: lms, grid: 0 });
    const ox = opts.crop ? Math.max(0, Math.floor(opts.crop.x)) : 0;
    const oy = opts.crop ? Math.max(0, Math.floor(opts.crop.y)) : 0;
    if (opts.crop) out = img.crop(out, opts.crop);
    const cropW = out.width;
    out = img.resize(out, opts.maxWidth);
    // Grid labels in full-frame pixel coordinates, so they can be used for landmarks directly.
    if (opts.grid) drawGridFull(out, opts.grid, ox, oy, cropW / out.width);
    return img.encodePNG(out);
  }

  function drawGridFull(out, step, ox, oy, scale) {
    const s = Math.max(1, Math.round(out.width / 900));
    for (let X = Math.ceil(ox / step) * step; (X - ox) / scale < out.width; X += step) {
      const x = (X - ox) / scale;
      if (x < 1) continue;
      img.line(out, { x, y: 0 }, { x, y: out.height - 1 }, '#00e5ff', 1, 0.35);
      img.text(out, x + 3, 3, X, '#00e5ff', 2 * s);
    }
    for (let Y = Math.ceil(oy / step) * step; (Y - oy) / scale < out.height; Y += step) {
      const y = (Y - oy) / scale;
      if (y < 1) continue;
      img.line(out, { x: 0, y }, { x: out.width - 1, y }, '#00e5ff', 1, 0.35);
      img.text(out, 3, y + 3, Y, '#00e5ff', 2 * s);
    }
  }

  /**
   * Suggest a dot color that stands out in this scene, like choosing a key color for a greenscreen.
   * Grabs the scene with the projector black (ambient: what could be mistaken for a dot) and white
   * (how well the surfaces reflect each color). Returns candidates sorted best first.
   */
  async function suggestColor(opts2 = {}) {
    const { settleMs, apply = false } = opts2;
    if (running) throw httpError(409, 'A calibration is running');
    running = true;
    const wait = settleMs ?? store.get().calibration.settleMs;
    let black;
    let white;
    try {
      await io.showPattern({ width: 1, height: 1, background: '#000000', color: '#000000', radius: 0, points: [] });
      await sleep(wait);
      black = await io.grabFrame({ maxWidth: 640, camera: opts2.camera || 'main' });
      await io.showPattern({ width: 1, height: 1, background: '#ffffff', color: '#ffffff', radius: 0, points: [] });
      await sleep(wait);
      white = await io.grabFrame({ maxWidth: 640, camera: opts2.camera || 'main' });
    } finally {
      await io.showPattern(null).catch(() => {});
      running = false;
    }
    const candidates = { '#ffffff': 'white', '#00ff00': 'green', '#00ffff': 'cyan', '#ff00ff': 'magenta', '#ffff00': 'yellow', '#ff0000': 'red', '#0000ff': 'blue' };
    const n = black.width * black.height;
    const results = Object.entries(candidates).map(([hex, name]) => {
      const c = D.hexRgb(hex).map((v) => v / 255);
      const sum = c[0] + c[1] + c[2];
      const w = c.map((v) => v / sum);
      let signal = 0;
      let lit = 0;
      let conflict = 0;
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const b = [black.data[p], black.data[p + 1], black.data[p + 2]];
        const wh = [white.data[p], white.data[p + 1], white.data[p + 2]];
        const gain = w[0] * (wh[0] - b[0]) + w[1] * (wh[1] - b[1]) + w[2] * (wh[2] - b[2]);
        const total = (wh[0] - b[0] + wh[1] - b[1] + wh[2] - b[2]) / 3;
        if (total > 8) {
          lit++;
          signal += Math.max(0, gain) / 255;
        }
        // Bright things that already look like this color without projector light (lamps, screens, colored objects).
        const lum = (b[0] + b[1] + b[2]) / 3;
        if (lum > 50) {
          const m = Math.max(...b);
          const chroma = b.map((v) => v / m);
          const sim = 1 - Math.max(...chroma.map((v, k) => Math.abs(v - c[k])));
          if (sim > 0.75) conflict++;
        }
      }
      const s = lit ? signal / lit : 0;
      const cf = conflict / n;
      return { color: hex, name, signal: Math.round(s * 1000) / 1000, conflict: Math.round(cf * 10000) / 10000, score: Math.round(s * Math.max(0, 1 - 20 * cf) * 1000) / 1000 };
    });
    results.sort((a, b) => b.score - a.score);
    if (apply) store.patchCalibration({ dots: { color: results[0].color, background: '#000000' } });
    return { suggested: results[0].color, applied: !!apply, candidates: results };
  }

  // ---------- Gray-code scan: webcam pixel -> projector pixel ----------
  let scan = null;

  /** opts: { skip (finest bits to leave out), settleMs, maxWidth } */
  async function runScan(opts = {}) {
    if (running) throw httpError(409, 'A calibration or scan is already running');
    running = true;
    const t0 = Date.now();
    const CAP = require('./capture');
    const camera = opts.camera || 'main';
    const warnings = [];
    let captured;
    let size;
    let plan;
    let latency = null;
    let settle = opts.settleMs ?? store.get().calibration.settleMs;
    let report;
    let drift = null;
    try {
      size = await io.outputSize();
      plan = G.scanFrames(size.width, size.height, { skip: opts.skip ?? 0 });
      if (io.lockExposure) await io.lockExposure(true).catch(() => {});
      // Flash test: how long the webcam takes to show a projector change. Sets the wait per frame
      // unless --settle was given.
      if (opts.checkLatency !== false) {
        latency = await CAP.measureLatency(io, { width: size.width, height: size.height, camera, settleMs: settle });
        const need = Math.round(latency.steadyMs * 1.25 + 40);
        if (opts.settleMs === undefined) settle = Math.max(60, Math.min(3000, need));
        else if (opts.settleMs < need) warnings.push(`--settle ${opts.settleMs} ms is shorter than the webcam needs (${need} ms measured); frames are checked and grabbed again when late, but a longer settle is faster.`);
        if (latency.unsteady) warnings.push('The webcam image kept changing after the projector went white (auto exposure?): lock the exposure (pm webcam lock on).');
      }
      const res = await CAP.captureFrames(io, plan, { width: size.width, height: size.height, settleMs: settle, camera, maxWidth: opts.maxWidth ?? 1280, ...(latency ? { darkLevel: latency.dark, contrast: latency.contrast } : {}) });
      captured = res.captured;
      report = res.frames;
      // Exposure drift: the white frame again at the end.
      await io.showPattern(G.scanSpec(size.width, size.height, { name: 'white' }));
      await sleep(settle);
      const again = await io.grabFrame({ maxWidth: opts.maxWidth ?? 1280, camera });
      const a = CAP.meanLuma(captured.white) - CAP.meanLuma(captured.black);
      const b = CAP.meanLuma(again) - CAP.meanLuma(captured.black);
      drift = a > 0 ? Math.round(((b - a) / a) * 100) : null;
      if (drift !== null && Math.abs(drift) > 15) warnings.push(`The webcam brightness changed by ${drift}% during the scan (auto exposure or room light): lock the exposure (pm webcam lock on) and keep the room light steady, then scan again.`);
    } catch (err) {
      if (err.status) throw httpError(err.status, `Scan failed: ${err.message}`);
      throw err;
    } finally {
      await io.showPattern(null).catch(() => {});
      if (io.lockExposure) await io.lockExposure(false).catch(() => {});
      running = false;
    }
    scan = G.decodeScan(captured, plan, size.width, size.height, { minContrast: opts.minContrast ?? 0.15 });
    scan.camera = camera;
    // The scan is decoded at a reduced width (maxWidth); pixel coordinates in and out of the API are
    // full-frame pixels, so remember the full frame size.
    scan.frame = (await frameSize(camera)) || { width: scan.width, height: scan.height };
    let valid = 0;
    for (let i = 0; i < scan.px.length; i++) if (!Number.isNaN(scan.px[i]) && !Number.isNaN(scan.py[i])) valid++;
    scan.white = captured.white;
    const decodedFraction = Math.round((valid / scan.px.length) * 1000) / 1000;
    if (decodedFraction < 0.05) warnings.push(`Only ${Math.round(decodedFraction * 1000) / 10}% of the webcam image was decoded: check pm scan image (projector in view, room dark enough, webcam focused).`);
    const late = report.filter((r) => r.grabs > 1 && !['black'].includes(r.name));
    return {
      ok: true,
      frames: plan.frames.length,
      webcam: { width: scan.width, height: scan.height },
      // Pixel coordinates for lookup, surfaces and scanmesh: this frame (unless imageWidth is given).
      frame: scan.frame,
      projector: { width: size.width, height: size.height },
      decodedPixels: valid,
      decodedFraction,
      camera: scan.camera,
      latencyMs: latency ? latency.latencyMs : null,
      settleMs: settle,
      lateFrames: late.map((r) => r.name),
      exposureDriftPct: drift,
      quality: opts.report ? report : undefined,
      warnings,
      seconds: (Date.now() - t0) / 1000,
    };
  }

  /**
   * Projector position for webcam pixels. body: { points: [{ x, y, name? }], imageWidth, radius }
   * (x, y in an image imageWidth wide; default: the scan's webcam frame).
   */
  function scanLookup(body = {}) {
    if (!scan) throw httpError(404, 'No scan yet. Run POST /api/scan (pm scan) first.');
    const { f, image } = pixelScale(body, scan.frame, scan.width, scan.height, body.points || []);
    const r1 = (x) => Math.round(x * 10) / 10;
    const r4 = (x) => Math.round(x * 1e4) / 1e4;
    const points = (body.points || []).map((p) => {
      const hit = G.lookup(scan, p.x * f, p.y * f, (body.radius ?? 2) * Math.max(1, f));
      return { ...p, projector: hit ? { x: r1(hit.x), y: r1(hit.y), u: r4(hit.u), v: r4(hit.v), samples: hit.samples, precisionPx: hit.precisionPx } : null };
    });
    return { image, points };
  }

  function scanPicture({ maxWidth = 0 } = {}) {
    if (!scan) throw httpError(404, 'No scan yet. Run POST /api/scan (pm scan) first.');
    return img.encodePNG(img.resize(G.scanImage(scan), maxWidth));
  }

  // ---------- projector-space surfaces from the scan (no 3D model) ----------
  const SF = require('./surfaces');
  // Last detection: { grid, regions: Map(region key -> region) }. A surface knows its region by
  // source.region, so renaming it keeps the link.
  let surfaceSeg = null;
  let regionCount = 0;
  const regionOf = (su) => (surfaceSeg && su && su.source && surfaceSeg.regions.get(su.source.region)) || null;

  // Scan pixels -> full-frame pixels (for what we report).
  const toFrame = (arr) => {
    const k = scan.frame ? scan.frame.width / scan.width : 1;
    return arr.map((x) => Math.round(x * k));
  };

  function toSurface(r, extra = {}) {
    const key = `r${++regionCount}`;
    if (surfaceSeg) surfaceSeg.regions.set(key, r);
    const W = scan.projWidth;
    const H = scan.projHeight;
    const uv = (p) => [Math.round((p[0] / W) * 1e5) / 1e5, Math.round((p[1] / H) * 1e5) / 1e5];
    return {
      ...extra,
      outline: r.outline.map(uv),
      ...(r.corners ? { corners: r.corners.map(uv) } : {}),
      source: { region: key, camera: scan.camera, centroid: toFrame(r.camera.centroid), bbox: toFrame(r.camera.bbox), areaPct: r.camera.areaPct, planarRmsPx: r.planarRmsPx },
    };
  }

  /**
   * Find the surfaces in the last scan and store them. opts: { replace (default true), color,
   * minArea, crease, depthJump, step, maxSurfaces, image }
   */
  function detectSurfaces(opts = {}) {
    if (!scan) throw httpError(404, 'No scan yet. Run POST /api/scan (pm scan) first.');
    const t0 = Date.now();
    const seg = SF.segment(scan, opts);
    if (!seg.regions.length) throw httpError(422, 'No surfaces found: is the scan mostly decoded (pm scan image)? Try --min-area 0.001.');
    const before = new Set(opts.replace === false ? store.get().surfaces.map((x) => x.id) : []);
    surfaceSeg = { grid: seg.grid, regions: new Map() };
    const surfaces = store.addSurfaces(seg.regions.map((r) => toSurface(r)), { replace: opts.replace !== false });
    const added = surfaces.filter((x) => !before.has(x.id));
    const out = { surfaces: added.map(summary), seconds: (Date.now() - t0) / 1000 };
    if (opts.image) out.image = surfacePicture({}).toString('base64');
    return out;
  }

  function summary(su) {
    return { id: su.id, name: su.name, points: su.outline.length, corners: !!su.corners, ...(su.source || {}) };
  }

  function needSeg() {
    if (!scan || !surfaceSeg) throw httpError(404, 'No surface detection in this session. Run pm scan and pm surfaces detect first.');
    return surfaceSeg;
  }

  /** Camera image with the current surfaces from the last detection colored and numbered (1 = first surface). */
  function surfacePicture({ maxWidth = 0 } = {}) {
    const seg = needSeg();
    const list = store.get().surfaces.map(regionOf).filter(Boolean);
    const im = SF.regionImage(scan, seg.grid, list, scan.white);
    return img.encodePNG(img.resize(im, maxWidth));
  }

  /** New surface from a polygon in the camera image. body: { id, polygon: [[x, y], ...], imageWidth } */
  function surfaceFromPolygon(body = {}) {
    if (!scan) throw httpError(404, 'No scan yet. Run POST /api/scan (pm scan) first.');
    const { f } = pixelScale(body, scan.frame, scan.width, scan.height, (body.polygon || []).map((p) => ({ x: p[0], y: p[1] })));
    const poly = (body.polygon || []).map((p) => [p[0] * f, p[1] * f]);
    if (poly.length < 3) throw httpError(400, 'polygon needs at least 3 points [[x, y], ...] in camera pixels');
    if (!surfaceSeg) surfaceSeg = { grid: SF.segment(scan, { maxSurfaces: 0 }).grid, regions: new Map() };
    const r = SF.regionFromPolygon(scan, surfaceSeg.grid, poly);
    if (!r) throw httpError(422, 'Too few scanned pixels inside the polygon');
    if (body.id && store.get().surfaces.some((x) => x.id === body.id)) throw httpError(409, `Surface "${body.id}" already exists`);
    const [su] = store.addSurfaces([toSurface(r, { id: body.id, name: body.name || '' })]).slice(-1);
    return summary(su);
  }

  /** Detected surface under a camera pixel. body: { x, y, imageWidth } */
  function surfaceAt(body = {}) {
    const seg = needSeg();
    const { f } = pixelScale(body, scan.frame, scan.width, scan.height, [body]);
    const gx = Math.floor((body.x * f) / seg.grid.step);
    const gy = Math.floor((body.y * f) / seg.grid.step);
    const cell = gy * seg.grid.gw + gx;
    for (const su of store.get().surfaces) {
      const r = regionOf(su);
      if (r && r.cells.includes(cell)) return summary(su);
    }
    throw httpError(404, `No detected surface at ${body.x},${body.y}`);
  }

  /** Merge surfaces into the first one. body: { ids: [...] } */
  function mergeSurfaces(body = {}) {
    const ids = [].concat(body.ids || []);
    if (ids.length < 2) throw httpError(400, 'Give at least two surface ids');
    needSeg();
    for (const id of ids) {
      if (!regionOf(store.getSurface(id))) throw httpError(422, `Surface "${id}" was not detected in this session; only detected surfaces can be merged`);
    }
    const cells = new Set(ids.flatMap((id) => regionOf(store.getSurface(id)).cells));
    const r = SF.describeRegion(scan, surfaceSeg.grid, (i) => cells.has(i));
    if (!r) throw httpError(422, 'Merge failed');
    const first = store.getSurface(ids[0]);
    const merged = toSurface(r);
    // One undo step: the first surface takes the merged outline, the others go.
    const list = store.get().surfaces.filter((x) => !ids.slice(1).includes(x.id)).map((x) => {
      if (x.id !== ids[0]) return x;
      const { corners, ...rest } = x;
      return { ...rest, outline: merged.outline, ...(merged.corners ? { corners: merged.corners } : {}), source: merged.source };
    });
    const su = store.addSurfaces(list, { replace: true }).find((x) => x.id === ids[0]);
    return { merged: ids, into: first.id, ...summary(su) };
  }

  // ---------- 3D measurement: triangulated scan, deviation per shape, fitting, scanned meshes ----------
  let cloud = null;

  function needCloud() {
    if (!cloud) throw httpError(404, 'No measurement yet. Run pm scan, then pm reconstruct.');
    return cloud;
  }

  /** opts: { step (webcam pixels between points, default 2), maxGap (m, default 0.01) } */
  function reconstruct(opts = {}) {
    if (!scan) throw httpError(404, 'No scan yet. Run POST /api/scan (pm scan) first.');
    const state = store.get();
    const cam = store.cameraCalibration(scan.camera).camera;
    if (!cam) throw httpError(422, `Camera "${scan.camera}" has no solved pose yet. Set landmarks and run pm calibrate first.`);
    const t0 = Date.now();
    cloud = X.triangulate(scan, cam, state.projector, { step: Math.max(1, Math.round(opts.step ?? 2)), maxGap: opts.maxGap ?? 0.01 });
    cloud.cameraId = scan.camera;
    cloud.white = scan.white;
    if (cloud.n < 50) throw httpError(422, `Only ${cloud.n} points could be triangulated (${cloud.rejected} rejected). Check the projector and webcam calibration (pm measure) and the scan (pm scan image).`);
    const dev = X.deviation(cloud, state, { tolerance: opts.tolerance ?? 0.03 });
    const warnings = [];
    if (cloud.medianGapMm > 3) warnings.push(`The camera and projector rays miss each other by ${cloud.medianGapMm} mm (median): the poses are off. Calibrate again before trusting the measurement.`);
    if (dev.unmodeled > 0.2 * cloud.n) warnings.push(`${dev.unmodeled} measured points are not on any modeled shape: objects are missing from the model, or are far from where they are modeled.`);
    return { points: cloud.n, rejected: cloud.rejected, medianGapMm: cloud.medianGapMm, camera: cloud.cameraId, seconds: (Date.now() - t0) / 1000, ...dev, warnings };
  }

  function deviationReport({ shapes = null, tolerance = 0.03 } = {}) {
    const c = needCloud();
    return X.deviation(c, store.get(), { tolerance, shapes });
  }

  function deviationPicture({ maxWidth = 0, crop = null, tolerance = 0.03 } = {}) {
    const c = needCloud();
    const state = store.get();
    let out = X.deviationImage(c, X.classify(c, state, { tolerance }), c.white);
    drawModel(out, state, c.camera, '#ffffff');
    if (crop) out = img.crop(out, crop);
    return img.encodePNG(img.resize(out, maxWidth));
  }

  function pointCloud({ shape = null, tolerance = 0.03 } = {}) {
    const c = needCloud();
    const idx = shape ? X.shapePoints(c, store.get(), shape, { tolerance, maxPoints: Infinity }) : null;
    return { type: 'text/plain', buffer: Buffer.from(X.toPLY(c, idx)) };
  }

  /**
   * Fit a shape to the measurement. body: { shape, params?: [...], profile?: bins (lathe: measure the
   * profile), apply (default true), tolerance, margin }.
   */
  function fit(body = {}) {
    const c = needCloud();
    const state = store.get();
    const id = String(body.shape || '');
    const s = store.getShape(id);
    const opts = { tolerance: body.tolerance ?? 0.03, margin: body.margin ?? 0.03 };
    let fitState = { ...state, shapes: state.shapes.map((x) => (x.id === id ? { ...x, visible: true } : x)) };
    let converted = false;
    if (body.profile && s.type === 'cylinder') {
      // Measuring a profile turns a cylinder / cone into a lathe around the same center (same faces).
      const hh = s.height / 2;
      const lathe = { ...s, type: 'lathe', profile: [[0, -hh], [s.radius, -hh], [s.radiusTop ?? s.radius, hh], [0, hh]] };
      fitState = { ...fitState, shapes: fitState.shapes.map((x) => (x.id === id ? normalizeShape({ ...lathe, visible: true }) : x)) };
      converted = true;
    } else if (body.profile && s.type !== 'lathe') throw httpError(400, '--profile works on lathe and cylinder shapes');
    const res = body.profile
      ? X.fitLatheProfile(c, fitState, id, { ...opts, bins: Number(body.profile) || 12 })
      : X.fitShape(c, fitState, id, { ...opts, params: body.params });
    const keys = ['position', 'rotation', 'size', 'radius', 'radiusTop', 'height', 'bevel', 'profile', 'outline', 'depth', 'scale'];
    const patch = converted ? { type: 'lathe', faces: s.faces } : {};
    for (const k of keys) if (res.shape[k] !== undefined && JSON.stringify(res.shape[k]) !== JSON.stringify(s[k])) patch[k] = res.shape[k];
    const apply = body.apply !== false && res.after.rmsMm <= res.before.rmsMm;
    if (apply && Object.keys(patch).length) store.patchShape(id, patch);
    return { shape: id, applied: apply, params: res.params, values: res.values, before: res.before, after: res.after, change: patch };
  }

  /**
   * Mesh of the measured surface of one object, saved as an OBJ model and added as a mesh shape.
   * body: { shape (take the points of this shape) | crop: {x,y,width,height} (webcam pixels), id,
   *   smooth (rounds, default 2), jump (m, default 0.015), hide (hide the shape it replaces) }
   */
  function scanMesh(body = {}) {
    const c = needCloud();
    const state = store.get();
    let idx;
    if (body.crop) {
      const r = body.crop;
      const frame = scan && scan.width === c.width ? scan.frame : null;
      const { f } = pixelScale(body, frame, c.width, c.height, [{ x: r.x, y: r.y }, { x: r.x + r.width, y: r.y + r.height }]);
      idx = X.pointsInRect(c, { x: r.x * f, y: r.y * f, width: r.width * f, height: r.height * f });
    } else if (body.shape) {
      store.getShape(body.shape);
      // Measure against the shape itself, even if hidden or already replaced by an earlier scanned mesh.
      const newId = String(body.id || `${body.shape}-scan`);
      const st = { ...state, shapes: state.shapes.filter((x) => x.id !== newId).map((x) => (x.id === body.shape ? { ...x, visible: true } : x)) };
      idx = X.shapePoints(c, st, body.shape, { tolerance: body.tolerance ?? 0.03, margin: body.margin ?? 0.03, maxPoints: Infinity });
    } else throw httpError(400, 'Give a shape (its measured points) or a crop rectangle');
    const res = X.surfaceMesh(c, idx, { smooth: body.smooth ?? 2, jump: body.jump ?? 0.015 });
    if (!res) throw httpError(422, `Too few connected points (${idx.length}) to build a mesh. Scan with the object lit, or use a smaller step in pm reconstruct.`);
    const id = String(body.id || (body.shape ? `${body.shape}-scan` : 'scan1'));
    const file = `${id.replace(/[^\w.-]+/g, '_')}.obj`;
    if (!io.saveModel) throw httpError(500, 'Saving models is not available');
    io.saveModel(file, Buffer.from(G3.toOBJ(res.mesh, `Measured surface from a Gray-code scan, ${new Date().toISOString()}\nWorld axes, origin at ${JSON.stringify(res.origin)}`)));
    const exists = state.shapes.some((x) => x.id === id);
    const ops = [exists
      ? { op: 'patch', id, type: 'mesh', model: file, anchor: 'origin', scale: { x: 1, y: 1, z: 1 }, position: res.origin, rotation: { x: 0, y: 0, z: 0 } }
      : { op: 'add', id, type: 'mesh', name: body.shape ? `${body.shape} (scanned)` : 'Scanned surface', model: file, anchor: 'origin', position: res.origin }];
    if (body.shape && body.hide !== false) ops.push({ op: 'patch', id: body.shape, visible: false });
    store.batch(ops);
    return { id, model: file, triangles: res.mesh.indices.length / 3, points: idx.length, position: res.origin, hidden: body.shape && body.hide !== false ? body.shape : null };
  }

  // ---------- automap: one-shot model from a scan (poses, segmentation, primitives) ----------
  const AM = require('./automap');
  let automapLast = null; // { cloud, proposal, poses, source, camera }

  /**
   * opts: { scan (scan first even if there is one), self (self-calibrate even if calibrated),
   *   projectorHeight | cameraHeight (m, scale for self-calibration), cameraFov, step }
   */
  async function automap(opts = {}) {
    const t0 = Date.now();
    if (!scan || opts.scan) await runScan(opts);
    const state = store.get();
    const camId = scan.camera;
    const cc = store.cameraCalibration(camId);
    const warnings = [];
    let camera;
    let projector;
    let source;
    let self = null;
    if (cc.camera && !opts.self) {
      camera = cc.camera;
      projector = state.projector;
      source = 'calibration';
    } else {
      const ideal = cc.lens ? LENS.idealCamera(cc.lens, scan.width, scan.height) : null;
      const camFov = Number(opts.cameraFov) || (ideal && ideal.fov) || (cc.camera && cc.camera.fov) || 60;
      if (!opts.cameraFov && !ideal && !(cc.camera && cc.camera.fov)) warnings.push('The webcam field of view is a guess (60 degrees): run the lens calibration (pm lens capture/solve) or give --camera-fov for accurate poses.');
      const projectorHeight = opts.cameraHeight ? null : Number(opts.projectorHeight) || state.projector.position.y;
      if (!opts.projectorHeight && !opts.cameraHeight) warnings.push(`Scale from the projector height in the scene (${state.projector.position.y} m above the floor). If that is not the real height, run again with --projector-height.`);
      try {
        self = AM.selfCalibrate(scan, { fov: camFov, lensShift: ideal ? { x: 0, y: 0 } : (cc.camera && cc.camera.lensShift) || { x: 0, y: 0 } }, state.projector, { projectorHeight, cameraHeight: opts.cameraHeight, refineProjector: opts.refineProjector !== false });
      } catch (err) {
        throw httpError(422, `Self-calibration failed: ${err.message}`);
      }
      warnings.push(...self.warnings);
      camera = self.camera;
      projector = { ...state.projector, ...self.projector };
      source = 'scan';
    }
    const c = X.triangulate(scan, camera, projector, { step: Math.max(1, Math.round(opts.step ?? 2)), maxGap: opts.maxGap ?? 0.01, window: 0 });
    c.cameraId = camId;
    c.white = scan.white;
    if (c.n < 200) throw httpError(422, `Only ${c.n} points could be triangulated. Check the scan (pm scan image)${source === 'calibration' ? ' and the calibration, or try --self' : ''}.`);
    if (c.medianGapMm > 3) warnings.push(`Webcam and projector rays miss each other by ${c.medianGapMm} mm (median): the poses are off${source === 'calibration' ? '; try --self' : ''}.`);
    const proposal = AM.propose(c, opts);
    if (!proposal.objects.length) warnings.push('No objects found above the floor.');
    const pose = (v) => ({ position: v.position, rotation: v.rotation, fov: v.fov, lensShift: v.lensShift });
    automapLast = { cloud: c, proposal, source, camera: camId, poses: { camera: pose(camera), projector: pose(projector) }, selfCalibration: self ? { errorPx: self.errorPx, inlierFraction: self.inlierFraction, scaleFrom: self.scaleFrom } : null };
    return {
      source,
      camera: camId,
      poses: automapLast.poses,
      ...(self ? { selfCalibration: automapLast.selfCalibration } : {}),
      points: c.n,
      medianGapMm: c.medianGapMm,
      floorPoints: proposal.floorPoints,
      unassigned: proposal.unassigned,
      objects: proposal.objects,
      walls: proposal.walls,
      warnings,
      seconds: (Date.now() - t0) / 1000,
    };
  }

  function needAutomap() {
    if (!automapLast) throw httpError(404, 'No automap proposal in this session. Run pm automap first.');
    return automapLast;
  }

  const AUTO_COLORS = ['#ff4d4d', '#4dd2ff', '#ffd24d', '#7dff4d', '#ff4dd2', '#4d79ff', '#ff9f4d', '#4dffb8', '#b84dff', '#d2ff4d'];

  /** Webcam image (lit by the scan's white frame) with objects colored and numbered, walls W1.., floor gray. */
  function automapPicture({ maxWidth = 0 } = {}) {
    const { cloud: c, proposal } = needAutomap();
    const out = c.white ? img.copyImage(c.white) : { width: c.width, height: c.height, data: new Uint8ClampedArray(c.width * c.height * 4).fill(40) };
    const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    const half = Math.ceil(c.step / 2);
    for (let i = 0; i < c.n; i++) {
      const l = proposal.label[i];
      const rgb = l >= 0 ? hex(AUTO_COLORS[l % AUTO_COLORS.length]) : l === -1 ? [150, 150, 150] : l === -2 ? [90, 90, 200] : null;
      if (!rgb) continue;
      const x = c.pix[i] % c.width;
      const y = Math.floor(c.pix[i] / c.width);
      for (let dy = -half; dy < half; dy++) for (let dx = -half; dx < half; dx++) img.plot(out, x + dx, y + dy, rgb, l >= 0 ? 0.55 : 0.3);
    }
    const s = Math.max(2, Math.round(c.width / 320));
    for (const o of proposal.objects) img.text(out, o.webcam.x - 4 * s, o.webcam.y - 4 * s, String(o.label), '#ffffff', s);
    return img.encodePNG(img.resize(out, maxWidth));
  }

  /**
   * Apply the proposal as one undo step: poses (when self-calibrated) and a shape per object and wall.
   * body: { names: { obj1: 'Books', ... }, ids: { obj1: 'books' }, drop: ['obj3', 'wall1'],
   *   types: { obj2: 'cylinder' | 'cuboid' }, keep (keep existing shapes), walls (default true),
   *   refine (default true: fit each new shape to the measurement) }
   */
  function automapApply(body = {}) {
    const last = needAutomap();
    const { proposal } = last;
    const state = store.get();
    const drop = new Set([].concat(body.drop || []));
    const names = body.names || {};
    const ids = body.ids || {};
    const types = body.types || {};
    const keep = !!body.keep;
    const ops = [];
    const warnings = [];
    if (last.source === 'scan') {
      ops.push({ op: 'projector', ...last.poses.projector });
      if (last.camera === 'main') ops.push({ op: 'calibration', camera: last.poses.camera });
    }
    if (!keep) for (const s of state.shapes) ops.push({ op: 'remove', id: s.id });
    const taken = new Set(keep ? state.shapes.map((s) => s.id) : []);
    const uniq = (id) => {
      let k = id;
      for (let n = 2; taken.has(k); n++) k = `${id}-${n}`;
      taken.add(k);
      return k;
    };
    const added = [];
    const items = [...proposal.objects, ...(body.walls === false ? [] : proposal.walls)];
    for (const o of items) {
      if (drop.has(o.id) || drop.has(String(o.label))) continue;
      let shape = o.shape;
      const want = types[o.id];
      if (want && want !== shape.type) {
        if (!o.alternative || o.alternative.type !== want) throw httpError(400, `${o.id}: no ${want} fit (have ${shape.type}${o.alternative ? ` and ${o.alternative.type}` : ''})`);
        shape = AM.fitObject(last.cloud ? pointsOf(last, o) : [], { force: want }).shape;
      }
      const id = uniq(String(ids[o.id] || o.id).replace(/[^\w.-]+/g, '_'));
      const name = names[o.id] || names[id] || (o.id.startsWith('wall') ? `Wall ${o.id.slice(4)}` : `Object ${o.label}`);
      ops.push({ op: 'add', id, name, ...shape });
      added.push({ from: o.id, id, type: shape.type, wall: o.id.startsWith('wall') });
    }
    for (const k of Object.keys(names)) if (!items.some((o) => o.id === k)) warnings.push(`No proposal item "${k}" (names use the proposal ids: obj1, obj2, ..., wall1)`);
    store.batch(ops);
    if (last.source === 'scan' && last.camera !== 'main') store.patchCameraCalibration(last.camera, { camera: last.poses.camera });
    // Refine each new object against the measurement (the automap cloud is in the new world frame).
    const refined = [];
    if (body.refine !== false) {
      cloud = last.cloud;
      for (const a of added) {
        if (a.wall) continue;
        try {
          const r = fit({ shape: a.id });
          refined.push({ id: a.id, beforeMm: r.before.rmsMm, afterMm: r.after.rmsMm, applied: r.applied });
        } catch (err) {
          warnings.push(`${a.id}: refinement failed (${err.message})`);
        }
      }
    }
    return { source: last.source, posesApplied: last.source === 'scan', removed: keep ? 0 : state.shapes.length, added, refined, warnings };
  }

  function pointsOf(last, o) {
    const k = last.proposal.objects.indexOf(o);
    const c = last.cloud;
    const pts = [];
    for (let i = 0; i < c.n; i++) if (last.proposal.label[i] === k) pts.push({ x: c.x[i], y: c.y[i], z: c.z[i] });
    return pts;
  }

  // ---------- anchor faces: projector pose from corners dragged onto a measured face ----------
  const AN = require('./anchor');
  const anchorList = () => store.get().surfaces.filter((s) => s.source && s.source.anchor);
  const FACE_AXES = { front: ['x', 'y'], back: ['x', 'y'], left: ['z', 'y'], right: ['z', 'y'], top: ['x', 'z'], bottom: ['x', 'z'] };

  function anchorInfo(su) {
    const state = store.get();
    const a = su.source.anchor;
    const shape = state.shapes.find((s) => s.id === a.shape);
    const corners = shape ? AN.faceCorners(state, shape, a.face) : null;
    const size = corners ? AN.faceSize(corners) : null;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    return { id: su.id, shape: a.shape, face: a.face, width: size && r3(size.width), height: size && r3(size.height), corners: su.corners, visible: su.visible, editing: state.settings.surfaceEdit === su.id, missingShape: !shape };
  }

  /**
   * Add (or reset) an anchor face and show its corners on the projector for dragging.
   * body: { shape (default 'anchor'), face ('front'), width, height (m, the face's measured size),
   *   depth (new shape, default 0.02), bottom (new shape: lower edge above the floor, default 0),
   *   x, z (new shape: center of the face across, its distance along z; default 0), name }
   */
  async function anchorAdd(body = {}) {
    let state = store.get();
    const shapeId = String(body.shape || 'anchor');
    const face = String(body.face || 'front');
    if (!AN.FACES.includes(face)) throw httpError(400, `Unknown face "${face}" (${AN.FACES.join(', ')})`);
    const width = body.width !== undefined ? Number(body.width) : null;
    const height = body.height !== undefined ? Number(body.height) : null;
    if ((width !== null && !(width > 0)) || (height !== null && !(height > 0))) throw httpError(400, 'width and height are positive sizes in meters');
    let shape = state.shapes.find((s) => s.id === shapeId);
    if (!shape) {
      if (face !== 'front') throw httpError(400, `No shape "${shapeId}". Create it with its front face first (face front, --width, --height, --depth), then add other faces.`);
      if (!width || !height) throw httpError(400, `New anchor shape "${shapeId}" needs the measured width and height of its front face (m)`);
      const depth = Number(body.depth) > 0 ? Number(body.depth) : 0.02;
      const bottom = Number(body.bottom) || 0;
      store.addShape({ id: shapeId, name: body.name || 'Anchor', type: 'cuboid', size: { x: width, y: height, z: depth }, position: { x: Number(body.x) || 0, y: bottom + height / 2, z: (Number(body.z) || 0) - depth / 2 } });
    } else {
      if (shape.type !== 'cuboid') throw httpError(400, `Anchor faces must be on a cuboid ("${shapeId}" is a ${shape.type})`);
      const [wa, ha] = FACE_AXES[face];
      const size = { ...shape.size };
      if (width) size[wa] = width;
      if (height) size[ha] = height;
      if (body.depth && face === 'front') size.z = Number(body.depth);
      if (JSON.stringify(size) !== JSON.stringify(shape.size)) store.patchShape(shapeId, { size });
    }
    state = store.get();
    shape = state.shapes.find((s) => s.id === shapeId);
    const corners = AN.faceCorners(state, shape, face);
    const out = await io.outputSize();
    const id = `${shapeId}-${face}`;
    const uv = AN.initialCorners(state.projector, corners, out.width, out.height);
    const fields = { name: body.name ? `${body.name} (${face})` : `Anchor ${shapeId} ${face}`, visible: true, outline: uv, corners: uv, source: { anchor: { shape: shapeId, face } } };
    if (state.surfaces.some((s) => s.id === id)) store.patchSurface(id, fields);
    else store.addSurfaces([{ id, ...fields, face: { kind: 'color', color: '#ffffff', brightness: 0.35 } }]);
    store.patchSettings({ surfaceEdit: id });
    return { ...anchorInfo(store.getSurface(id)), next: 'Drag the four square corners on the projector onto the real corners of the face (pm anchor edit off when done), then pm anchor solve.' };
  }

  function anchors() {
    return anchorList().map(anchorInfo);
  }

  /** Show an anchor's corners on the projector for dragging (id), or stop (null: hides the anchors). */
  function anchorEdit(id) {
    if (!id) {
      const st = store.get();
      if (st.settings.surfaceEdit && anchorList().some((s) => s.id === st.settings.surfaceEdit)) store.patchSettings({ surfaceEdit: null });
      return anchors();
    }
    const su = store.getSurface(id);
    if (!su.source || !su.source.anchor) throw httpError(400, `"${id}" is not an anchor face`);
    store.patchSurface(id, { visible: true });
    store.patchSettings({ surfaceEdit: id });
    return anchorInfo(store.getSurface(id));
  }

  /**
   * Projector pose from the anchors' corners. One face: position and rotation (fov and lens shift
   * stay); two or more faces at different angles: also fov and vertical lens shift.
   * body: { fix: [...], apply (true), hide (true: hide the anchor surfaces afterwards) }
   */
  async function anchorSolve(body = {}) {
    const list = anchorList();
    if (!list.length) throw httpError(404, 'No anchor faces yet: pm anchor add ...');
    const state = store.get();
    const points = [];
    for (const su of list) {
      const a = su.source.anchor;
      const shape = state.shapes.find((s) => s.id === a.shape);
      if (!shape) throw httpError(422, `Anchor ${su.id}: shape "${a.shape}" no longer exists`);
      if (!su.corners) throw httpError(422, `Anchor ${su.id} has no corners`);
      AN.faceCorners(state, shape, a.face).forEach((w, k) => points.push({ world: w, u: su.corners[k][0], v: su.corners[k][1], anchor: su.id }));
    }
    const fix = body.fix ? [].concat(body.fix) : ['lensShift.x'];
    const res = await solvePoints({ target: 'projector', points, fix, apply: body.apply !== false });
    const perAnchor = {};
    res.points.forEach((p, i) => {
      const id = points[i].anchor;
      perAnchor[id] = Math.max(perAnchor[id] || 0, p.errorPx);
    });
    if (res.applied && body.hide !== false) {
      for (const su of list) if (su.visible) store.patchSurface(su.id, { visible: false });
      if (anchorList().some((s) => s.id === store.get().settings.surfaceEdit)) store.patchSettings({ surfaceEdit: null });
    }
    const warnings = [];
    if (list.length === 1) warnings.push('One face: fov and lens shift were kept as they are. Add a second face at another angle (pm anchor add <shape> --face top|left|right) to solve them too.');
    if (res.error.max > 4) warnings.push(`A corner is ${res.error.max} px off the solved pose: check the dragged corners and the measured sizes.`);
    return { ...res, anchors: list.length, maxErrorPxPerAnchor: perAnchor, warnings };
  }

  /**
   * Webcam pose from the last scan, with the projector already solved from anchors: scan pixels on an
   * anchor face are lit by known projector rays, which meet the face's plane at known world points.
   * body: { cameraFov (when there is no lens calibration), apply (true) }
   */
  async function anchorCamera(body = {}) {
    if (!scan) throw httpError(404, 'No scan yet. Run pm scan first.');
    const list = anchorList();
    if (!list.length) throw httpError(404, 'No anchor faces yet');
    const state = store.get();
    const camId = scan.camera;
    const cc = store.cameraCalibration(camId);
    const ideal = cc.lens ? LENS.idealCamera(cc.lens, scan.width, scan.height) : null;
    const fov = Number(body.cameraFov) || (ideal && ideal.fov) || (cc.camera && cc.camera.fov);
    if (!fov) throw httpError(400, 'The webcam field of view is unknown: run the lens calibration (pm lens) or give --camera-fov');
    const proj = M.prepared({ ...state.projector, width: scan.projWidth, height: scan.projHeight });
    const faces = list.map((su) => {
      const a = su.source.anchor;
      const shape = state.shapes.find((s) => s.id === a.shape);
      const corners = AN.faceCorners(state, shape, a.face);
      const quad = su.corners.map(([u, v]) => [u * scan.projWidth, v * scan.projHeight]);
      return { plane: AN.facePlane(corners), quad };
    });
        const step = Math.max(2, Math.round(scan.width / 200));
    const pts = [];
    for (let y = 0; y < scan.height; y += step) {
      for (let x = 0; x < scan.width; x += step) {
        const k = y * scan.width + x;
        const px = scan.px[k];
        const py = scan.py[k];
        if (Number.isNaN(px) || Number.isNaN(py)) continue;
        // Shrink a little: corners dragged by hand are not exact at the edges.
        const f = faces.find((fc) => insetOk(px, py, fc.quad));
        if (!f) continue;
        const w = AN.rayPlane(M.pixelRay(proj, px, py), f.plane);
        if (w) pts.push({ world: w, u: (x + 0.5) / scan.width, v: (y + 0.5) / scan.height });
      }
    }
    if (pts.length < 30) throw httpError(422, `Only ${pts.length} scan points on the anchor faces: is the anchor face lit and seen by the webcam?`);
    // Starting pose from the scan's epipolar geometry, scaled by the anchor points.
    const AM = require('./automap');
    const corr = AM.correspondences(scan, { step });
    const cam0 = { fov, lensShift: { x: 0, y: 0 }, width: scan.width, height: scan.height };
    const rel = AM.relativePose(corr, cam0, proj, { refineProjector: false });
    const Rp = M.rotationMatrix(state.projector.rotation);
    const Rt = [rel.R[0], rel.R[3], rel.R[6], rel.R[1], rel.R[4], rel.R[7], rel.R[2], rel.R[5], rel.R[8]];
    const Rwc = M.mat3Mul(Rp, Rt); // world <- webcam
    const camInProj = M.mat3Vec(Rt, M.scale(rel.t, -1)); // webcam center in projector coordinates, unit baseline
    const dirW = M.mat3Vec(Rp, camInProj);
    // Scale: the webcam ray through each anchor point must pass through it.
    const ratios = [];
    for (const p of pts.slice(0, 400)) {
      const ray = M.pixelRay(M.prepared({ ...cam0, position: { x: 0, y: 0, z: 0 }, rotation: M.eulerFromMatrix(Rwc) }), p.u * scan.width, p.v * scan.height);
      // Camera center C = Cp + s dirW; the point P = C + d ray.dir: solve for s, d (least squares).
      const r = M.sub(p.world, state.projector.position);
      const a11 = M.dot(dirW, dirW);
      const a12 = M.dot(dirW, ray.dir);
      const a22 = M.dot(ray.dir, ray.dir);
      const b1 = M.dot(dirW, r);
      const b2 = M.dot(ray.dir, r);
      const det = a11 * a22 - a12 * a12;
      if (Math.abs(det) < 1e-12) continue;
      const s = (b1 * a22 - a12 * b2) / det;
      if (s > 0) ratios.push(s);
    }
    ratios.sort((a, b) => a - b);
    const s = ratios.length ? ratios[ratios.length >> 1] : 1;
    const start = { position: M.add(state.projector.position, M.scale(dirW, s)), rotation: M.eulerFromMatrix(Rwc), fov, lensShift: { x: 0, y: 0 } };
    // solvePoints starts from the stored webcam pose: store the estimate (restored if not applying).
    const previous = cc.camera;
    store.patchCameraCalibration(camId, { camera: roundView({ ...start, width: scan.width, height: scan.height }) });
    let res;
    try {
      res = await solvePoints({ target: 'webcam', camera: camId, points: pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 600)) === 0), fov, apply: body.apply !== false });
    } finally {
      if (body.apply === false || !res) store.patchCameraCalibration(camId, { camera: previous || null });
    }
    const warnings = [];
    if (res.error.median > 2) warnings.push(`The webcam pose fits the anchor points only to ${res.error.median} px (median): check the webcam fov and the anchor corners.`);
    return { ...res, scanPoints: pts.length, warnings };
  }

  function insetOk(px, py, quad) {
    // Inside the quad shrunk by 3% toward its center.
    const c = quad.reduce((a, q) => [a[0] + q[0] / 4, a[1] + q[1] / 4], [0, 0]);
    const inner = quad.map((q) => [c[0] + (q[0] - c[0]) * 0.94, c[1] + (q[1] - c[1]) * 0.94]);
    return SF.insidePoly(px, py, inner);
  }

  // ---------- pose from a list of known points ----------
  /**
   * body: { target: 'projector' | 'webcam', points: [{ world: {x,y,z} | point: '<landmark name>',
   *   u, v | x, y }], imageWidth, imageHeight, fov, fovRange: [min,max], fix: [...], apply }
   * Projector x/y are output pixels; webcam x/y pixels of an image imageWidth wide (default full frame).
   */
  async function solvePoints(body = {}) {
    const target = body.target === 'webcam' || body.target === 'camera' ? 'webcam' : 'projector';
    const state = store.get();
    const named = new Map(landmarkPoints(state).map((l) => [l.name, l.world]));
    const camId = body.camera || 'main';
    const size = target === 'projector' ? await io.outputSize() : await io.webcamSize(camId);
    const W = Number(body.imageWidth) || size.width;
    const H = Number(body.imageHeight) || (body.imageWidth ? Math.round((W * size.height) / size.width) : size.height);
    if (target === 'webcam') pixelScale({ imageWidth: W, imageHeight: H }, null, W, H, (body.points || []).filter((p) => p.u === undefined));
    const P3 = [];
    const P2 = [];
    for (const p of body.points || []) {
      const w = p.world || named.get(p.point);
      if (!w) throw httpError(400, `Point needs "world": {x,y,z} or a known "point" name (got ${JSON.stringify(p).slice(0, 80)})`);
      const u = p.u !== undefined ? Number(p.u) : Number(p.x) / W;
      const v = p.v !== undefined ? Number(p.v) : Number(p.y) / H;
      if (!Number.isFinite(u) || !Number.isFinite(v)) throw httpError(400, 'Each point needs u,v or x,y');
      P3.push({ x: +w.x, y: +w.y, z: +w.z });
      P2.push({ x: u * size.width, y: v * size.height });
    }
    if (P3.length < 4) throw httpError(400, `Need at least 4 points (have ${P3.length}), 6+ for fov and lens shift`);
    const base = target === 'projector' ? state.projector : store.cameraCalibration(camId).camera || { ...state.projector, fov: 60, lensShift: { x: 0, y: 0 } };
    const fix = new Set([].concat(body.fix || []).flatMap((f) => (f === 'lensShift' ? ['lensShift.x', 'lensShift.y'] : [f])));
    if (target === 'webcam' && !body.fix) fix.add('lensShift.x').add('lensShift.y');
    let fovRange = body.fovRange || (target === 'projector' ? fovRangeFromThrowRatio(state.projector.throwRatio, size.width / size.height) : null);
    const start = { ...base, width: size.width, height: size.height };
    if (body.fov !== undefined) {
      start.fov = Number(body.fov);
      fix.add('fov');
      fovRange = null;
    }
    if (P3.length < 6) fix.add('fov').add('lensShift.x').add('lensShift.y');
    const free = M.PARAMS.filter((p) => !fix.has(p));
    let solved = M.solveViewRobust(P3, P2, { width: size.width, height: size.height, guesses: [start], free, fovRange });
    if (!solved) {
      // Too few points agree for the robust fit: plain least squares over all of them.
      const v = M.refineView(M.refineView(start, P3, P2, { free: free.filter((p) => /^(position|rotation)/.test(p)), fovRange }).view, P3, P2, { free, fovRange }).view;
      solved = { view: v, inliers: P3.map(() => true) };
    }
    const view = solved.view;
    for (const p of fix) {
      const [a, b] = p.split('.');
      if (b) view[a][b] = start[a][b];
      else view[a] = start[a];
    }
    const errors = M.reprojectionErrors(view, P3, P2);
    const result = roundView(view);
    const apply = body.apply !== false;
    if (apply) {
      if (target === 'projector') store.patchProjector(result);
      else store.patchCameraCalibration(camId, { camera: result });
    }
    return {
      ok: true,
      target,
      applied: apply,
      [target]: result,
      error: { ...M.stats(errors, solved.inliers), unit: `${target} px`, inliers: solved.inliers.filter(Boolean).length, points: P3.length },
      points: errors.map((e, i) => ({ index: i, errorPx: Math.round(e * 1000) / 1000, inlier: solved.inliers[i] })),
      solved: free,
      ...(fovRange ? { fovRange } : {}),
    };
  }

  /** Dot grid spec for showing the pattern by hand (settings.dots). */
  async function dotsSpec() {
    const size = await io.outputSize();
    const layout = D.dotLayout(store.get().calibration.dots, size.width, size.height);
    return D.frameSpec(layout, { show: 'all' });
  }

  return {
    run,
    points,
    setLandmarks,
    removeLandmarks,
    overlay,
    dotsSpec,
    suggestColor,
    runScan,
    scanLookup,
    detectSurfaces,
    surfacePicture,
    surfaceFromPolygon,
    surfaceAt,
    mergeSurfaces,
    scanPicture,
    reconstruct,
    deviationReport,
    deviationPicture,
    pointCloud,
    fit,
    scanMesh,
    solvePoints,
    anchors,
    anchorAdd,
    anchorEdit,
    anchorSolve,
    anchorCamera,
    automap,
    automapPicture,
    automapApply,
    automapProposal: () => {
      const { label, ...rest } = needAutomap().proposal;
      return { source: automapLast.source, camera: automapLast.camera, poses: automapLast.poses, ...(automapLast.selfCalibration ? { selfCalibration: automapLast.selfCalibration } : {}), ...rest };
    },
    get running() {
      return running;
    },
    last: () => last && last.result,
    debugImage: (camera = 'main') => {
      if (!last) throw httpError(404, 'No calibration has run yet');
      const im = last.debugImages[camera] || (camera === 'main' && Object.values(last.debugImages)[0]);
      if (!im) throw httpError(404, `No debug image for camera "${camera}" (have: ${Object.keys(last.debugImages).join(', ')})`);
      return im;
    },
    cameraIds,
  };
}

module.exports = { createCalibrator, focusLayout };
