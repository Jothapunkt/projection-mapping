'use strict';
// Lens calibration session (pm lens): capture checkerboard views from a camera, solve its lens, and
// store it with the camera. Once a camera has a lens, every frame the calibration, the scan and the
// webcam images use is undistorted (see undistorter below), and the webcam's fov is known exactly.

const LENS = require('./lens');
const img = require('./image');
const { httpError } = require('../state');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEFAULT_BOARD = { cols: 9, rows: 6, square: 25 };

/**
 * Undistorts frames of cameras that have a lens. Maps are cached per camera and size.
 * lensOf(cameraId) -> lens or null.
 */
function createUndistorter(lensOf) {
  const cache = new Map();
  return function undistort(frame, camera = 'main') {
    const lens = lensOf(camera);
    if (!lens) return frame;
    const key = `${camera}:${frame.width}x${frame.height}:${JSON.stringify(lens)}`;
    let map = cache.get(key);
    if (map === undefined) {
      map = LENS.undistortMap(lens, frame.width, frame.height); // null if the aspect doesn't match
      for (const k of cache.keys()) if (k.startsWith(`${camera}:`)) cache.delete(k);
      cache.set(key, map);
    }
    return map ? LENS.remap(frame, map) : frame;
  };
}

/** io: { grabRaw({ camera, maxWidth }), lockExposure(lock) } */
function createLensCalibrator(store, io) {
  const sessions = new Map(); // camera -> { board, views: [{ corners, center, size }], width, height }
  let busy = false;

  const lensOf = (camera) => store.cameraCalibration(camera).lens || null;
  const boardOf = (body, s) => {
    const b = { ...DEFAULT_BOARD, ...(s ? s.board : {}) };
    for (const k of ['cols', 'rows', 'square']) if (body[k] !== undefined) b[k] = Number(body[k]);
    if (!(b.cols >= 3 && b.rows >= 3 && b.square > 0)) throw httpError(400, 'cols and rows (inner corners, at least 3) and square (size, e.g. mm) are needed');
    return b;
  };

  function session(camera) {
    if (!sessions.has(camera)) sessions.set(camera, { board: { ...DEFAULT_BOARD }, views: [], width: 0, height: 0 });
    return sessions.get(camera);
  }

  /** How different a new view is from the ones already taken (same place and same tilt = no new information). */
  function isNew(s, v) {
    return s.views.every((o) => Math.hypot(o.center.x - v.center.x, o.center.y - v.center.y) > 0.04 * s.width || Math.abs(o.size / v.size - 1) > 0.12 || Math.abs(o.skew - v.skew) > 0.08);
  }

  function describe(corners, cols, rows) {
    const n = corners.length;
    const center = corners.reduce((a, p) => ({ x: a.x + p.x / n, y: a.y + p.y / n }), { x: 0, y: 0 });
    const c = (i, j) => corners[j * cols + i];
    const top = Math.hypot(c(cols - 1, 0).x - c(0, 0).x, c(cols - 1, 0).y - c(0, 0).y);
    const bottom = Math.hypot(c(cols - 1, rows - 1).x - c(0, rows - 1).x, c(cols - 1, rows - 1).y - c(0, rows - 1).y);
    const left = Math.hypot(c(0, rows - 1).x - c(0, 0).x, c(0, rows - 1).y - c(0, 0).y);
    const right = Math.hypot(c(cols - 1, rows - 1).x - c(cols - 1, 0).x, c(cols - 1, rows - 1).y - c(cols - 1, 0).y);
    // skew: how much the board is tilted (perspective), from the ratio of opposite edges.
    return { center, size: (top + bottom + left + right) / 4, skew: Math.abs(Math.log(top / bottom)) + Math.abs(Math.log(left / right)) };
  }

  /**
   * Take views. body: { camera, cols, rows, square, count (views to collect, default 1),
   *   interval (ms between tries, default 1200), timeout (s, default 20 + 3 per view), image (return
   *   a PNG of the last frame with the corners) }
   */
  async function capture(body = {}) {
    if (busy) throw httpError(409, 'A lens capture is already running');
    const camera = body.camera || 'main';
    store.cameraCalibration(camera);
    const s = session(camera);
    const board = boardOf(body, s);
    if (JSON.stringify(board) !== JSON.stringify(s.board)) s.views = [];
    s.board = board;
    const want = Math.max(1, Math.min(40, Number(body.count) || 1));
    const interval = Math.max(200, Number(body.interval) || 1200);
    const deadline = Date.now() + 1000 * (Number(body.timeout) || 20 + 3 * want);
    busy = true;
    let added = 0;
    let tries = 0;
    let lastFrame = null;
    let lastCorners = null;
    let skipped = 0;
    try {
      while (added < want && Date.now() < deadline) {
        if (tries++) await sleep(interval);
        const frame = await io.grabRaw({ camera, maxWidth: 0 });
        lastFrame = frame;
        if (s.width && (frame.width !== s.width || frame.height !== s.height)) s.views = [];
        s.width = frame.width;
        s.height = frame.height;
        const found = LENS.detectCheckerboard(frame, board.cols, board.rows);
        lastCorners = found ? found.corners : null;
        if (!found) continue;
        const v = { corners: found.corners, ...describe(found.corners, board.cols, board.rows) };
        if (!isNew(s, v)) {
          skipped++;
          continue;
        }
        s.views.push(v);
        added++;
      }
    } finally {
      busy = false;
    }
    const out = { camera, board, added, views: s.views.length, tries, ...(skipped ? { sameAsBefore: skipped } : {}), coverage: coverage(s), frame: { width: s.width, height: s.height } };
    if (!added) out.hint = lastCorners === null ? `No ${board.cols}x${board.rows} checkerboard found. cols/rows count the inner corners (a board of 10x7 squares has 9x6). Hold the whole board in view, flat, well lit, without glare.` : 'The board was found but in the same place and angle as before. Move or tilt it.';
    if (body.image && lastFrame) out.image = debugImage(lastFrame, lastCorners, s);
    return out;
  }

  function coverage(s) {
    const seen = new Set();
    for (const v of s.views) for (const c of v.corners) seen.add(`${Math.min(5, Math.floor((c.x / s.width) * 6))},${Math.min(3, Math.floor((c.y / s.height) * 4))}`);
    return Math.round((seen.size / 24) * 100) / 100;
  }

  function debugImage(frame, corners, s) {
    const out = img.copyImage(frame);
    for (const v of s.views) for (const c of v.corners) img.plot(out, Math.round(c.x), Math.round(c.y), [80, 160, 255]);
    if (corners) {
      corners.forEach((c, k) => img.circle(out, c, 4, k === 0 ? '#ff3b30' : '#34c759', 2));
      for (let k = 1; k < corners.length; k++) img.line(out, corners[k - 1], corners[k], '#34c759', 1, 0.6);
    }
    return img.encodePNG(out).toString('base64');
  }

  /**
   * Solve the lens from the collected views. body: { camera, apply (default true), tangential, k3 }.
   * Applying converts the camera's landmarks to the undistorted image and keeps its pose as a start.
   */
  function solve(body = {}) {
    const camera = body.camera || 'main';
    const s = sessions.get(camera);
    if (!s || !s.views.length) throw httpError(404, `No checkerboard views for camera "${camera}" yet. Run pm lens capture first.`);
    const res = LENS.calibrateLens(s.views, { ...s.board, width: s.width, height: s.height, tangential: body.tangential !== false, k3: !!body.k3 });
    const lens = { width: res.width, height: res.height, fx: res.fx, fy: res.fy, cx: res.cx, cy: res.cy, k1: res.k1, k2: res.k2, p1: res.p1, p2: res.p2, k3: res.k3, rms: res.rms, coverage: res.coverage, views: s.views.length, date: new Date().toISOString() };
    const warnings = [];
    if (s.views.length < 6) warnings.push(`Only ${s.views.length} views: take 10-15, with the board tilted in different directions and in every part of the image.`);
    if (res.coverage < 0.6) warnings.push(`The board was seen in ${Math.round(res.coverage * 100)}% of the image. Hold it near the corners and edges too, where the distortion is strongest.`);
    if (res.rms > 1) warnings.push(`Reprojection error ${res.rms} px is high: a view may be blurred or the board not flat. pm lens reset and capture again.`);
    const apply = body.apply !== false;
    if (apply) setLens(camera, lens);
    const ideal = LENS.idealCamera(lens, lens.width, lens.height);
    return { camera, applied: apply, lens, model: res.model, perView: res.views, distortion: LENS.distortionSummary(lens), fov: Math.round(ideal.fov * 100) / 100, warnings };
  }

  /** Store a lens (or null) and move the landmarks into the new image geometry. */
  function setLens(camera, lens) {
    const cc = store.cameraCalibration(camera);
    const old = cc.lens;
    const W = (lens || old || {}).width || 1;
    const H = (lens || old || {}).height || 1;
    const landmarks = cc.landmarks.map((l) => {
      let p = { x: l.u * W, y: l.v * H };
      if (old) p = LENS.distortPixel(old, W, H, p.x, p.y); // back to the raw image
      if (lens) p = LENS.undistortPixel(lens, W, H, p.x, p.y);
      return { ...l, u: p.x / W, v: p.y / H };
    });
    store.patchCameraCalibration(camera, { lens, landmarks });
  }

  function status({ camera = 'main' } = {}) {
    const s = sessions.get(camera);
    const lens = lensOf(camera);
    return {
      camera,
      lens,
      ...(lens ? { distortion: LENS.distortionSummary(lens), fov: Math.round(LENS.idealCamera(lens, lens.width, lens.height).fov * 100) / 100 } : {}),
      session: s ? { board: s.board, views: s.views.length, coverage: coverage(s), frame: { width: s.width, height: s.height } } : null,
    };
  }

  function reset({ camera = 'main' } = {}) {
    sessions.delete(camera);
    return { camera, reset: true };
  }

  function remove({ camera = 'main' } = {}) {
    if (!lensOf(camera)) return { camera, removed: false };
    setLens(camera, null);
    return { camera, removed: true };
  }

  return { capture, solve, status, reset, remove, lensOf, get busy() { return busy; } };
}

module.exports = { createLensCalibrator, createUndistorter, DEFAULT_BOARD };
