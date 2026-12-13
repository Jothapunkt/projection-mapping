'use strict';
// Checked capture for Gray-code scans. Real webcams deliver frames late (buffering, latency) and
// change exposure on their own; a frame grabbed too early still shows the previous pattern (or half
// of it), and the decode silently goes wrong. So:
//  - measureLatency: how long after a projector change the webcam image follows (flash test);
//  - frameCheck: does a frame show the new pattern (changed enough vs. the previous frame, given
//    how much the two patterns differ)?
//  - captureFrames: show each pattern, wait, grab, check, wait longer / re-show on failure, and
//    fail with a reason instead of returning a bad scan.

const G = require('./graycode');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const luma = (d, p) => 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];

/** Mean luma of a frame (every `step`-th pixel). */
function meanLuma(f, step = 4) {
  let s = 0;
  let n = 0;
  for (let y = 0; y < f.height; y += step) {
    for (let x = 0; x < f.width; x += step) {
      s += luma(f.data, (y * f.width + x) * 4);
      n++;
    }
  }
  return n ? s / n : 0;
}

/** Fraction of projector pixels whose lit state differs between two scan frame specs. */
function expectedChange(a, b, width, height, step = 3) {
  // An odd step: an even one would see only every other column of the finest stripes.
  const lit = (spec, x, y) => (spec.stripes ? G.stripeOn(spec.stripes, x, y) : spec.background === '#ffffff');
  let n = 0;
  let d = 0;
  for (let y = 0.5; y < height; y += step) {
    for (let x = 0.5; x < width; x += step) {
      n++;
      if (lit(a, x, y) !== lit(b, x, y)) d++;
    }
  }
  return n ? d / n : 0;
}

/**
 * Compare a frame with the previous one, on the pixels the projector lights (white - black > minLit):
 *  changed: fraction that moved by more than 25% of their contrast,
 *  crisp:   fraction close (within 25%) to their black or white level: the pattern is resolved.
 */
function frameCheck(prev, cur, black, white, { step = 2, minLit = 20 } = {}) {
  if (cur.width !== black.width || cur.height !== black.height) return { changed: 0, crisp: 0, lit: 0, sizeChanged: true };
  let lit = 0;
  let changed = 0;
  let crisp = 0;
  for (let y = 0; y < cur.height; y += step) {
    for (let x = 0; x < cur.width; x += step) {
      const p = (y * cur.width + x) * 4;
      const b = luma(black.data, p);
      const c = luma(white.data, p) - b;
      if (c < minLit) continue;
      lit++;
      const v = luma(cur.data, p);
      if (prev && Math.abs(v - luma(prev.data, p)) > 0.25 * c) changed++;
      const t = (v - b) / c;
      if (t < 0.25 || t > 0.75) crisp++;
    }
  }
  return { lit, changed: lit ? changed / lit : 0, crisp: lit ? crisp / lit : 0 };
}

/**
 * Flash test: show black, then white, and time how long until the webcam image is bright and steady.
 * io: { showPattern, grabFrame }. Returns { latencyMs, steadyMs, contrast }. Throws when the image
 * doesn't follow the projector at all.
 */
async function measureLatency(io, { width, height, camera = 'main', settleMs = 400, timeoutMs = 4000 } = {}) {
  const spec = (bg) => ({ width, height, background: bg, color: bg, radius: 0, points: [] });
  const grab = () => io.grabFrame({ maxWidth: 320, camera });
  await io.showPattern(spec('#000000'));
  await sleep(Math.max(settleMs, 300));
  const dark = meanLuma(await grab());
  // End dark, so the scan's first (black) frame can't be mistaken for a late white one.
  const backToBlack = async (bright) => {
    await io.showPattern(spec('#000000'));
    const t1 = Date.now();
    while (Date.now() - t1 < timeoutMs && meanLuma(await grab()) > dark + Math.max(3, 0.1 * (bright - dark))) await sleep(15);
  };
  await io.showPattern(spec('#ffffff'));
  const t0 = Date.now();
  let latency = null;
  let last = null;
  let lastAt = 0;
  for (;;) {
    const v = meanLuma(await grab());
    const t = Date.now() - t0;
    if (latency === null && v - dark > 6) latency = t;
    if (latency !== null && last !== null && Math.abs(v - last) <= Math.max(1, 0.02 * (v - dark))) {
      await backToBlack(v);
      return { latencyMs: latency, steadyMs: lastAt, contrast: Math.round(v - dark), dark };
    }
    if (latency !== null) {
      last = v;
      lastAt = t;
    }
    if (t > timeoutMs) {
      if (latency === null) {
        const e = new Error(`The webcam image did not change in ${timeoutMs / 1000} s when the projector went from black to white (brightness ${Math.round(dark)} -> ${Math.round(v)}). Is the projector on and in the webcam's view, the right webcam selected, and the image not frozen?`);
        e.status = 422;
        throw e;
      }
      await backToBlack(v);
      return { latencyMs: latency, steadyMs: t, contrast: Math.round(v - dark), dark, unsteady: true };
    }
    await sleep(15);
  }
}

/**
 * Capture every frame of a scan plan with checks. io: { showPattern, grabFrame }.
 * opts: { width, height, settleMs, camera, maxWidth, retries (re-grabs per frame, 3),
 *   reshows (pattern shown again, 1), log }.
 * Returns { captured, frames: [{ name, changedPct, expectedPct, crispPct, grabs, waitedMs, ok }] }.
 */
async function captureFrames(io, plan, opts) {
  const { width, height, camera = 'main', maxWidth = 1280 } = opts;
  const settle = opts.settleMs;
  const retries = opts.retries ?? 3;
  const reshows = opts.reshows ?? 1;
  const captured = {};
  const report = [];
  let prevSpec = null;
  let prevFrame = null;
  let prevCrisp = false;
  for (const f of plan.frames) {
    const spec = G.scanSpec(width, height, f);
    const expected = prevSpec ? expectedChange(prevSpec, spec, width, height) : 1;
    let frame = null;
    let chk = null;
    let grabs = 0;
    let waited = 0;
    let ok = false;
    let prevMean = null;
    let changedEnough = true;
    const expectCrisp = f.bit === undefined || f.bit >= 4;
    for (let show = 0; show <= reshows && !ok; show++) {
      await io.showPattern(spec);
      for (let r = 0; r <= retries + (f.name === 'black' ? 1 : 0) && !ok; r++) {
        const wait = r === 0 ? settle : Math.max(50, settle / 2) * r;
        await sleep(wait);
        waited += wait;
        frame = await io.grabFrame({ maxWidth, camera });
        grabs++;
        if (f.name === 'black') {
          // Black: accept once two grabs agree (the image has settled after whatever was shown before).
          const m = meanLuma(frame);
          ok = prevMean !== null && Math.abs(m - prevMean) <= Math.max(1.5, 0.03 * m) && (opts.darkLevel === undefined || m <= opts.darkLevel + Math.max(3, 0.1 * (opts.contrast || 0)));
          prevMean = m;
          if (!ok && r === retries + 1) ok = true; // a flickering dark room: keep the last one
          continue;
        }
        if (f.name === 'white') {
          ok = meanLuma(frame) - meanLuma(captured.black) > 6;
          continue;
        }
        chk = frameCheck(prevFrame, frame, captured.black, captured.white);
        if (chk.sizeChanged) throw Object.assign(new Error(`Frame ${f.name}: the webcam frame size changed during the scan`), { status: 422 });
        // After a resolved (crisp) frame, the new one must have changed about as much as the patterns
        // differ. Coarse stripes (16+ projector px) must come out crisp themselves; fine stripes the
        // webcam can't resolve are blurred gray, and the decode drops those bits anyway.
        changedEnough = !prevCrisp || chk.changed >= 0.6 * expected;
        ok = changedEnough && (chk.crisp >= 0.5 || !expectCrisp);
      }
    }
    if (f.name === 'white') {
      chk = frameCheck(null, frame, captured.black, frame);
      if (!ok || chk.lit < 50) throw Object.assign(new Error('The projector barely lights anything the webcam sees (white and black frames look the same). Is the projector on, in view, and the room dark enough?'), { status: 422 });
    }
    const row = { name: f.name, expectedPct: Math.round(expected * 100), grabs, waitedMs: waited, ok };
    if (chk && f.name !== 'white') Object.assign(row, { changedPct: Math.round(chk.changed * 100), crispPct: Math.round(chk.crisp * 100) });
    report.push(row);
    if (!ok && changedEnough && chk) {
      // Changed as expected but blurry (focus, a fine pattern on a far surface): keep it, flagged.
      ok = true;
      row.ok = true;
      row.blurry = true;
    }
    if (!ok) {
      const e = new Error(`Frame ${f.name} still looks like the previous pattern after ${grabs} grabs over ${waited} ms (changed ${row.changedPct}% of lit pixels, expected about ${row.expectedPct}%). The webcam delivers frames late or not at all: raise --settle, close other apps using the webcam, or lower its resolution.`);
      e.status = 422;
      e.frames = report;
      throw e;
    }
    captured[f.name] = frame;
    prevSpec = spec;
    prevFrame = frame;
    prevCrisp = f.name === 'white' || f.name === 'black' || (chk ? chk.crisp >= 0.5 : false);
  }
  return { captured, frames: report };
}

module.exports = { meanLuma, expectedChange, frameCheck, measureLatency, captureFrames };
