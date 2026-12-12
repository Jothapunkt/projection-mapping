'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/main/calib/lens');

const { TRUE, TRUE_PX, COLS, ROWS, SQ, POSES, rotation, renderBoard, truthCorners } = require('./helpers/checkerboard');

test('finds the inner corners of a checkerboard through a distorting lens to a fraction of a pixel', () => {
  const [a, t] = POSES[1];
  const R = rotation(...a);
  const frame = renderBoard(R, t);
  const found = L.detectCheckerboard(frame, COLS, ROWS);
  assert.ok(found, 'board found');
  const truth = truthCorners(R, t);
  // The detector orders corners consistently, but the board is symmetric: match either orientation.
  const err = (list) => Math.max(...list.map((p, k) => Math.hypot(p.x - truth[k].x, p.y - truth[k].y)));
  const e = Math.min(err(found.corners), err(found.corners.slice().reverse()));
  assert.ok(e < 0.35, `max corner error ${e.toFixed(3)} px`);
  assert.strictEqual(L.detectCheckerboard(frame, 8, 6), null, 'wrong board size is not accepted');
});

test('calibrates intrinsics and distortion from several views and undistorts', () => {
  const views = POSES.map(([a, t]) => {
    const f = L.detectCheckerboard(renderBoard(rotation(...a), t), COLS, ROWS);
    assert.ok(f, `view ${a} found`);
    return f;
  });
  const lens = L.calibrateLens(views, { cols: COLS, rows: ROWS, square: SQ, width: TRUE.width, height: TRUE.height });
  assert.ok(lens.rms < 0.3, `rms ${lens.rms}`);
  assert.ok(lens.coverage > 0.3 && lens.coverage < 0.8, `coverage ${lens.coverage}`);
  assert.ok(Math.abs(lens.fx / TRUE.fx - 1) < 0.01, `fx ${lens.fx}`);
  assert.ok(Math.abs(lens.fy / TRUE.fy - 1) < 0.01, `fy ${lens.fy}`);
  assert.ok(Math.abs(lens.cx - TRUE.cx) < 4 && Math.abs(lens.cy - TRUE.cy) < 4, `principal point ${lens.cx}, ${lens.cy}`);
  assert.ok(Math.abs(lens.k1 - TRUE.k1) < 0.01 && Math.abs(lens.k2 - TRUE.k2) < 0.02, `k1 ${lens.k1} k2 ${lens.k2}`);
  // The lens maps pixels like the true one wherever the board was seen.
  for (const [x, y] of [[220, 60], [740, 60], [480, 270], [230, 390], [730, 390]]) {
    const a = L.undistortPixel(lens, 960, 540, x, y);
    const b = L.undistortPixel(TRUE_PX, 960, 540, x, y);
    // Same ideal camera size within 1%: compare as angles (normalized by focal length).
    const ia = L.idealCamera(lens, 960, 540);
    const ib = L.idealCamera(TRUE_PX, 960, 540);
    const da = Math.hypot((a.x - ia.cx) / ia.f - (b.x - ib.cx) / ib.f, (a.y - ia.cy) / ia.f - (b.y - ib.cy) / ib.f);
    assert.ok(da * ib.f < 0.6, `pixel ${x},${y}: ${(da * ib.f).toFixed(2)} px apart`);
  }
  // Undistorted board: corners lie on straight lines.
  const [a0, t0] = POSES[6];
  const R = rotation(...a0);
  const und = L.remap(renderBoard(R, t0), L.undistortMap(lens, 960, 540));
  const c = L.detectCheckerboard(und, COLS, ROWS).corners;
  let worst = 0;
  for (let j = 0; j < ROWS; j++) {
    const row = c.slice(j * COLS, (j + 1) * COLS);
    const p = row[0];
    const q = row[COLS - 1];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    for (const r of row) worst = Math.max(worst, Math.abs((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)) / len);
  }
  assert.ok(worst < 0.6, `rows bend by ${worst.toFixed(2)} px after undistortion`);
});

test('lensFor scales to other resolutions of the same aspect and refuses others', () => {
  const half = L.lensFor(TRUE, 480, 270);
  assert.strictEqual(half.fx, TRUE.fx / 2);
  assert.strictEqual(L.lensFor(TRUE, 640, 480), null);
});

test('lens session: capture views from a camera, solve, apply; landmarks move with the lens', async () => {
  const { SceneStore } = require('../src/main/state');
  const { createLensCalibrator, createUndistorter } = require('../src/main/calib/lenscal');
  const store = new SceneStore(null);
  store.patchCalibration({ landmarks: [{ point: 'box1:top-front-left', u: 0.05, v: 0.06 }, { point: 'box1:top-front-right', u: 0.5, v: 0.5 }] });
  const frames = POSES.map(([a, t]) => renderBoard(rotation(...a), t));
  let k = 0;
  const lc = createLensCalibrator(store, { grabRaw: async () => frames[k++ % frames.length] });
  const cap = await lc.capture({ cols: COLS, rows: ROWS, square: SQ, count: POSES.length, interval: 200 });
  assert.strictEqual(cap.views, POSES.length);
  const r = lc.solve({});
  assert.ok(r.applied && r.lens.rms < 0.3, JSON.stringify(r.lens));
  const cal = store.get().calibration;
  assert.ok(cal.lens && Math.abs(cal.lens.fx / TRUE.fx - 1) < 0.01);
  // Landmarks move into the undistorted image: the one in the middle only by the principal point
  // moving to the center, the one near the corner by the distortion too.
  const [a, b] = cal.landmarks;
  const mid = { x: (b.u - 0.5) * 960, y: (b.v - 0.5) * 540 };
  assert.ok(Math.abs(mid.x - (480 - TRUE_PX.cx)) < 2 && Math.abs(mid.y - (270 - TRUE_PX.cy)) < 2, JSON.stringify(mid));
  assert.ok(Math.hypot((a.u - 0.05) * 960, (a.v - 0.06) * 540) > 20, JSON.stringify(a));
  // Frames come out undistorted.
  const und = createUndistorter((cam) => store.cameraCalibration(cam).lens)(frames[0]);
  assert.notStrictEqual(und, frames[0]);
  // Removing the lens moves the landmarks back.
  lc.remove({});
  const back = store.get().calibration.landmarks;
  assert.ok(Math.abs(back[0].u - 0.05) < 1e-4 && Math.abs(back[0].v - 0.06) < 1e-4, JSON.stringify(back[0]));
  assert.strictEqual(store.get().calibration.lens, null);
});
