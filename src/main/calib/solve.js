'use strict';
// Calibration pipeline: webcam frames of the coded dot grid + webcam landmarks -> projector pose and lens.
//
// 1. Find the dots in the webcam frames and decode which projector dot each one is.
// 2. Solve the webcam's pose and field of view from the landmarks (model corners clicked in the
//    webcam image).
// 3. Cast a ray from the webcam through every decoded dot onto the modeled shapes (and the floor).
//    That gives a 3D point on the model for each projector dot.
// 4. Solve the projector pose and lens from those 3D <-> projector pixel pairs (RANSAC + least squares).

const M = require('./math');
const { landmarkPoints, raycast } = require('./model');
const { signal, ratio, detectBlobs, decodeBlobs } = require('./dots');

const CAMERA_POSE = ['position.x', 'position.y', 'position.z', 'rotation.x', 'rotation.y', 'rotation.z'];

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const r3 = (x) => Math.round(x * 1e3) / 1e3;
const roundView = (v) => ({
  position: { x: r4(v.position.x), y: r4(v.position.y), z: r4(v.position.z) },
  rotation: { x: r3(v.rotation.x), y: r3(v.rotation.y), z: r3(v.rotation.z) },
  fov: r3(v.fov),
  lensShift: { x: r4(v.lensShift?.x || 0), y: r4(v.lensShift?.y || 0) },
});

/** Detect and decode the dots. frames = { black, white, all, bits: [{ on, off }] } (RGBA images). */
function findDots(frames, layout, opts = {}) {
  const { width, height } = frames.all;
  const whiteSig = signal(frames.white, frames.black, layout.color);
  const allSig = signal(frames.all, frames.black, layout.color);
  const { blobs, threshold } = detectBlobs(ratio(allSig, whiteSig, opts.minLit), width, height, { threshold: opts.threshold, maxArea: (width * height) / Math.max(8, layout.dots.length / 2) });
  const pairs = frames.bits.map((p) => ({ on: signal(p.on, frames.black, layout.color), off: signal(p.off, frames.black, layout.color) }));
  const decoded = decodeBlobs(blobs, allSig, pairs, layout.dots.length, { minConfidence: opts.minConfidence ?? 0.2 });
  return { blobs: decoded, threshold };
}

/** Solve the webcam view from landmarks [{ point, x, y }] (pixels in a width x height frame). */
function solveCamera(state, landmarks, width, height, { previous, fov = null } = {}) {
  const named = new Map(landmarkPoints(state).map((l) => [l.name, l.world]));
  const used = landmarks.filter((l) => named.has(l.point));
  const unknown = landmarks.filter((l) => !named.has(l.point)).map((l) => l.point);
  const P3 = used.map((l) => named.get(l.point));
  const P2 = used.map((l) => ({ x: l.x, y: l.y }));
  const n = used.length;
  const candidates = [];
  const prev = previous && previous.position ? { ...previous, width, height } : null;
  const flat = M.planarity(P3) < 0.02;
  if (n >= 6 && !flat) {
    const d = M.dlt(P3, P2, width, height);
    if (d) candidates.push({ ...d, lensShift: { x: 0, y: 0 } });
  }
  if (prev) candidates.push(prev);
  if (!candidates.length) {
    throw Object.assign(
      new Error(
        n < 6
          ? `Need at least 6 webcam landmarks (have ${n}${unknown.length ? `; unknown names: ${unknown.join(', ')}` : ''}). Set them with "pm landmarks set".`
          : 'The landmarks all lie on one plane. Add corners from another face (e.g. the top and the front of a box).'
      ),
      { status: 400 }
    );
  }
  // fov: known from a lens calibration (undistorted frames: centered, no lens shift). Then only the
  // pose is solved.
  const free = fov ? CAMERA_POSE : n >= 5 ? [...CAMERA_POSE, 'fov'] : CAMERA_POSE;
  if (fov) for (const c of candidates) Object.assign(c, { fov, lensShift: { x: 0, y: 0 } });
  let best = null;
  for (const c of candidates) {
    let v = M.refineView(c, P3, P2, { free: CAMERA_POSE }).view;
    const res = M.refineView(v, P3, P2, { free });
    if (!best || res.rms < best.rms) best = res;
  }
  const errors = M.reprojectionErrors(best.view, P3, P2);
  return {
    view: best.view,
    rms: best.rms,
    landmarks: used.map((l, i) => ({ point: l.point, x: r3(l.x), y: r3(l.y), ...(l.snappedPx !== undefined ? { snappedPx: l.snappedPx } : {}), errorPx: r3(errors[i]) })),
    unknown,
    stats: M.stats(errors),
  };
}

/**
 * Full solve.
 * input: { state, frames, layout, landmarks: [{ point, u, v }] (0..1), options }
 * options: { floor: true, floorExtent: 1, edgeMargin: 0.008, fix: [], threshold }
 */
/**
 * Prepare one camera: find its dots, solve its pose from its landmarks, and turn its dots into
 * 3D <-> projector pixel pairs. Throws (with status 422/400) if the camera can't be used.
 */
function prepareView(state, layout, v, options, warnings) {
  const { frames } = v;
  const { width: cw, height: ch } = frames.all;
  const label = v.id === 'main' ? 'webcam' : `camera "${v.id}"`;
  const dots = findDots(frames, layout, options);
  // Extra passes (dark surfaces, captured again with more exposure / averaging): their dots map back
  // to the main layout by dot.src. Dots already decoded in the main pass keep that decode.
  const have = new Set(dots.blobs.filter((b) => b.id >= 0).map((b) => b.id));
  let boosted = 0;
  for (const p of frames.passes || []) {
    const pd = findDots(p.frames, p.layout, { ...options, threshold: undefined, minLit: p.minLit ?? 2 });
    for (const b of pd.blobs) {
      if (b.id < 0) continue;
      const id = p.layout.dots[b.id].src;
      if (id === undefined || have.has(id)) continue;
      have.add(id);
      dots.blobs.push({ ...b, id, boosted: true });
      boosted++;
    }
  }
  dots.boosted = boosted;
  const decoded = dots.blobs.filter((b) => b.id >= 0);
  if (decoded.length < 6) {
    throw Object.assign(
      new Error(
        `Only ${decoded.length} of ${layout.dots.length} dots were found and decoded in the ${label} image (${dots.blobs.length} bright spots). ` +
          'Check that the camera sees the projection, lock its exposure if you can, try a longer --settle, bigger dots (--size) or fewer dots.'
      ),
      { status: 422, details: { camera: v.id, dots: summarizeDots(dots, layout) } }
    );
  }
  const clicked = (v.landmarks || []).map((l) => ({ point: l.point, x: l.u * cw, y: l.v * ch }));
  const camOpts = { previous: v.previous, fov: v.fov || null };
  let lms = clicked;
  let snapReport = null;
  // Snap clicked landmarks to the nearest image corner (default radius: 1.2% of the image width),
  // looked for with the projector dark and with it white. With the projector on, the edges of the
  // projected light (shadows, the image border, bright patches) make corners that are not the
  // object's, so a snap is kept only if it makes the landmarks agree better with each other (lower
  // rms of the webcam solve).
  const snap = options.snap === false ? 0 : options.snap === true || options.snap === undefined ? 0.012 * cw : Number(options.snap);
  if (snap > 0 && clicked.length) {
    const r = guardedSnap(state, [frames.black, frames.white], clicked, snap, cw, ch, camOpts);
    lms = r.landmarks;
    snapReport = r.report;
  }
  const camera = solveCamera(state, lms, cw, ch, camOpts);
  if (snapReport) camera.snap = snapReport;
  if (camera.unknown.length) warnings.push(`${label}: unknown landmark names ignored: ${camera.unknown.join(', ')}`);
  if (camera.stats.rms > 0.01 * Math.hypot(cw, ch)) {
    warnings.push(`${label}: landmarks fit poorly (rms ${camera.stats.rms} px). Check the landmark with the largest errorPx, or the shape sizes.`);
  }
  // Dots -> 3D points on the model.
  const cam = M.prepared(camera.view);
  // A dot cut by a face border has a shifted center, so skip dots closer to a border than their size.
  // Dot radius on a surface ~ radius in px * distance * (2 tan(fov/2) / height), from the current projector estimate.
  const pixelAngle = (2 * Math.tan((state.projector.fov * M.DEG) / 2)) / layout.height;
  const pairs = [];
  for (const b of decoded) {
    const ray = M.pixelRay(cam, b.x, b.y);
    const hit = raycast(state, ray.origin, ray.dir, { floor: options.floor !== false, floorExtent: options.floorExtent ?? 1 });
    if (!hit) continue;
    const dotRadius = layout.radius * pixelAngle * M.len(M.sub(hit.point, state.projector.position));
    if (hit.edgeDistance < (options.edgeMargin ?? 0.003) + 1.5 * dotRadius) continue;
    if (Math.abs(M.dot(hit.normal, ray.dir)) < 0.2) continue; // grazing for the camera
    // Grazing projector light stretches a dot into a long smear whose center is not the dot's
    // center (typical for floor dots in front of an object): leave those out (incidence > ~78°).
    if (Math.abs(M.dot(hit.normal, M.norm(M.sub(state.projector.position, hit.point)))) < 0.2) continue;
    const d = layout.dots[b.id];
    pairs.push({ id: b.id, view: v.id, cam: { x: b.x, y: b.y }, world: hit.point, proj: { x: d.x, y: d.y }, surface: hit.surface });
  }
  const all = decoded.map((b) => ({ cam: { x: b.x, y: b.y }, proj: layout.dots[b.id] }));
  return { id: v.id, dots, camera, lms, pairs, all, fixedFov: !!v.fov };
}

/**
 * Full solve.
 * input: { state, layout, views: [{ id, frames, landmarks: [{ point, u, v }], previous }], options }
 *   (or the single-camera form { state, frames, layout, landmarks, options })
 * options: { floor: true, floorExtent: 1, edgeMargin: 0.003, fix: [], threshold, fovRange, snap, joint }
 */
function calibrate({ state, frames, layout, landmarks, views, options = {} }) {
  const warnings = [];
  views = views || [{ id: 'main', frames, landmarks, previous: state.calibration?.camera }];
  const prepared = [];
  let firstError = null;
  for (const v of views) {
    try {
      prepared.push(prepareView(state, layout, v, options, warnings));
    } catch (err) {
      if (views.length === 1) throw err;
      firstError ||= err;
      warnings.push(`Camera "${v.id}" skipped: ${err.message}`);
    }
  }
  if (!prepared.length) throw firstError;
  const pairs = prepared.flatMap((pv) => pv.pairs);
  if (pairs.length < 6) {
    throw Object.assign(
      new Error(`Only ${pairs.length} decoded dots land on the modeled shapes or floor as seen from the solved camera pose(s). Check the landmarks and the shape positions.`),
      { status: 422, details: { cameras: prepared.map((pv) => ({ id: pv.id, dots: summarizeDots(pv.dots, layout), camera: cameraSummary(pv.camera) })) } }
    );
  }
  // Projector from the 3D <-> projector pixel pairs.
  const P3 = pairs.map((p) => p.world);
  const P2 = pairs.map((p) => p.proj);
  const fix = new Set([].concat(options.fix || []).flatMap((f) => (f === 'lensShift' ? ['lensShift.x', 'lensShift.y'] : f === 'position' ? ['position.x', 'position.y', 'position.z'] : f === 'rotation' ? ['rotation.x', 'rotation.y', 'rotation.z'] : [f])));
  const flatness = M.planarity(P3);
  if (flatness < 0.02 && !fix.has('fov')) {
    fix.add('fov').add('lensShift.x').add('lensShift.y');
    warnings.push('All matched dots lie on one plane, so the lens (fov, lensShift) was kept and only the pose was solved. Project onto shapes with several faces in view for a full solve.');
  }
  const surfaces = new Set(pairs.map((p) => p.surface));
  if (surfaces.size < 2) warnings.push(`All matched dots are on one surface (${[...surfaces][0]}).`);
  const free = M.PARAMS.filter((p) => !fix.has(p));
  const current = { ...state.projector, width: layout.width, height: layout.height };
  const fovRange = options.fovRange || fovRangeFromThrowRatio(state.projector.throwRatio, layout.width / layout.height);
  if (fovRange && (current.fov < fovRange[0] - 0.01 || current.fov > fovRange[1] + 0.01)) {
    warnings.push(`The current fov ${current.fov} is outside the range the throw ratio allows (${fovRange.map((x) => x.toFixed(2)).join('-')}°).`);
  }
  // Dots on the modeled shapes are trusted more than floor dots (the floor model does not know where
  // a wall starts), so a shapes-only solution is one of the starting points for the full robust fit.
  const onShape = pairs.map((p) => p.surface !== 'floor');
  const shapeCount = onShape.filter(Boolean).length;
  const pick = (arr, mask) => arr.filter((_, i) => mask[i]);
  const opts = { width: layout.width, height: layout.height, guesses: [current], free, fovRange };
  if (shapeCount >= 12 && shapeCount < pairs.length && M.planarity(pick(P3, onShape)) >= 0.02) {
    const first = M.solveViewRobust(pick(P3, onShape), pick(P2, onShape), opts);
    if (first) opts.guesses.push(first.view);
  }
  const solved = M.solveViewRobust(P3, P2, opts);
  if (!solved) throw Object.assign(new Error('Could not solve the projector pose from the matched dots.'), { status: 422 });
  // Fixed parameters keep their current values.
  let view = solved.view;
  for (const p of M.PARAMS) {
    if (!fix.has(p)) continue;
    const [a, b] = p.split('.');
    if (b) view[a][b] = current[a][b];
    else view[a] = current[a];
  }
  let inliers = solved.inliers;
  // Joint refinement: adjust webcam and projector together, so the many dots also correct small
  // errors in the clicked landmarks.
  if (options.joint !== false) {
    const joint = jointRefine({ state, prepared, pairs, inliers, view, free, fovRange });
    if (joint) {
      view = joint.projector;
      joint.cameras.forEach((c, k) => (prepared[k].camera = c));
      pairs.forEach((p, i) => (p.world = joint.worlds[i] || p.world));
      P3.splice(0, P3.length, ...pairs.map((p) => p.world));
    }
  }
  const errors = M.reprojectionErrors(view, P3, P2);
  {
    const t = Math.max(1, 3 * 1.4826 * M.median(errors.filter((_, i) => inliers[i])));
    inliers = errors.map((e) => e < t);
  }
  const perSurface = {};
  const beforeErr = M.reprojectionErrors(current, P3, P2);
  pairs.forEach((p, i) => {
    const s = (perSurface[p.surface] ||= { dots: 0, inliers: 0, errs: [], before: [] });
    s.dots++;
    if (Number.isFinite(beforeErr[i])) s.before.push(beforeErr[i]);
    if (inliers[i]) {
      s.inliers++;
      s.errs.push(errors[i]);
    }
  });
  const rmsOf = (e) => (e.length ? r3(Math.sqrt(e.reduce((a, x) => a + x * x, 0) / e.length)) : null);
  for (const [name, s] of Object.entries(perSurface)) {
    s.rmsPx = rmsOf(s.errs);
    s.beforeRmsPx = rmsOf(s.before); // with the projector as it was: shows which shape is off
    delete s.errs;
    delete s.before;
    // Warn only when a surface clearly disagrees: enough dots, several outliers, and most of its
    // dots off. A handful of outliers on a few dots is normal (dots on edges, grazing light).
    const out = s.dots - s.inliers;
    if (name === 'floor') {
      if (s.dots >= 12 && out >= 6 && s.inliers < 0.5 * s.dots) {
        warnings.push(`floor: only ${s.inliers} of ${s.dots} floor dots agree with the solution. If the floor matters for this mapping, check that the shapes stand on y = 0; otherwise use --no-floor.`);
      }
    } else if (s.dots >= 8 && out >= 4 && s.inliers < 0.6 * s.dots) {
      warnings.push(`${name}: only ${s.inliers} of ${s.dots} dots agree with the solution. That shape is probably modeled in the wrong place, rotation or size.`);
    }
  }
  const projStats = M.stats(errors, inliers);
  const beforeStats = M.stats(M.reprojectionErrors(current, P3, P2), inliers);
  const inlierCount = inliers.filter(Boolean).length;
  if (inlierCount < 0.6 * pairs.length) {
    warnings.push(`Only ${inlierCount} of ${pairs.length} matched dots agree with the solution. A shape is probably modeled in the wrong place or size, or the floor option does not match your setup (try --no-floor).`);
  }
  if (inlierCount < 40) {
    warnings.push(`Only ${inlierCount} dots support the solution, so it may be imprecise even with a small error. Use more dots (--cols/--rows) or get more of the shapes and floor into the projection.`);
  }
  const projector = roundView(view);
  const prev = roundView(state.projector);
  return {
    projector,
    previous: prev,
    change: {
      position: { x: r4(projector.position.x - prev.position.x), y: r4(projector.position.y - prev.position.y), z: r4(projector.position.z - prev.position.z) },
      rotation: { x: r3(projector.rotation.x - prev.rotation.x), y: r3(projector.rotation.y - prev.rotation.y), z: r3(projector.rotation.z - prev.rotation.z) },
      fov: r3(projector.fov - prev.fov),
      lensShift: { x: r4(projector.lensShift.x - prev.lensShift.x), y: r4(projector.lensShift.y - prev.lensShift.y) },
    },
    error: { ...projStats, unit: 'projector px', inliers: inlierCount, matched: pairs.length },
    // How far off the projector was before this calibration, on the same dots.
    before: { rms: beforeStats.rms, median: beforeStats.median, max: beforeStats.max },
    solved: free,
    ...(fovRange ? { fovRange: fovRange.map(r3) } : {}),
    perSurface,
    dots: sumDots(prepared, layout),
    // The main camera (first one), and every camera that took part.
    camera: cameraSummary(prepared[0].camera),
    cameras: prepared.map((pv) => ({
      id: pv.id,
      ...cameraSummary(pv.camera),
      dots: summarizeDots(pv.dots, layout, pv.pairs.length),
    })),
    warnings,
    // For the debug images (not returned over the API).
    _debug: {
      projectorView: view,
      views: prepared.map((pv) => {
        const idx = pairs.map((p, i) => (p.view === pv.id ? i : -1)).filter((i) => i >= 0);
        return { id: pv.id, blobs: pv.dots.blobs, pairs: idx.map((i) => pairs[i]), inliers: idx.map((i) => inliers[i]), cameraView: pv.camera.view, landmarks: pv.camera.landmarks };
      }),
    },
  };
}

/**
 * Move each landmark to the strongest corner within `radius` px in the image (a frame with the
 * projector showing white, so the objects' corners stand out), with sub-pixel precision.
 * Returns landmarks with { x, y, snappedPx } (snappedPx = how far it moved, null if no corner found).
 */
function snapLandmarks(img, lms, radius) {
  const { width: W, height: H, data } = img;
  const luma = (x, y) => {
    const p = (y * W + x) * 4;
    return 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  };
  return lms.map((l) => {
    const r = Math.max(2, Math.round(radius));
    const pad = r + 4;
    const x0 = Math.max(1, Math.floor(l.x) - pad);
    const y0 = Math.max(1, Math.floor(l.y) - pad);
    const x1 = Math.min(W - 2, Math.floor(l.x) + pad);
    const y1 = Math.min(H - 2, Math.floor(l.y) + pad);
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (w < 7 || h < 7) return { ...l, snappedPx: null };
    const ixx = new Float64Array(w * h);
    const iyy = new Float64Array(w * h);
    const ixy = new Float64Array(w * h);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const gx = luma(x + 1, y - 1) + 2 * luma(x + 1, y) + luma(x + 1, y + 1) - luma(x - 1, y - 1) - 2 * luma(x - 1, y) - luma(x - 1, y + 1);
        const gy = luma(x - 1, y + 1) + 2 * luma(x, y + 1) + luma(x + 1, y + 1) - luma(x - 1, y - 1) - 2 * luma(x, y - 1) - luma(x + 1, y - 1);
        const i = (y - y0) * w + (x - x0);
        ixx[i] = gx * gx;
        iyy[i] = gy * gy;
        ixy[i] = gx * gy;
      }
    }
    const R = new Float64Array(w * h);
    let best = -Infinity;
    let bi = -1;
    let maxR = 0;
    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        let a = 0;
        let b = 0;
        let c = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const j = (y + dy) * w + x + dx;
          a += ixx[j];
          b += iyy[j];
          c += ixy[j];
        }
        const v = a * b - c * c - 0.05 * (a + b) ** 2;
        R[y * w + x] = v;
        maxR = Math.max(maxR, v);
        const px = x + x0 + 0.5;
        const py = y + y0 + 0.5;
        if (Math.hypot(px - l.x, py - l.y) <= r && v > best) {
          best = v;
          bi = y * w + x;
        }
      }
    }
    if (bi < 0 || best <= 1e6) return { ...l, snappedPx: null };
    const bx = bi % w;
    const by = (bi - bx) / w;
    // Sub-pixel: fit a parabola through the response in x and y.
    const sub1 = (m, c0, p) => {
      const d = m - 2 * c0 + p;
      return Math.abs(d) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (m - p)) / d)) : 0;
    };
    const ox = bx > 2 && bx < w - 3 ? sub1(R[bi - 1], R[bi], R[bi + 1]) : 0;
    const oy = by > 2 && by < h - 3 ? sub1(R[bi - w], R[bi], R[bi + w]) : 0;
    let nx = bx + x0 + 0.5 + ox;
    let ny = by + y0 + 0.5 + oy;
    // Refine like OpenCV's cornerSubPix: at the true corner q, every image gradient g at p is
    // perpendicular to (p - q), so solve sum(g g^T) q = sum(g g^T p) a few times.
    const win = 5;
    for (let iter = 0; iter < 8; iter++) {
      let a = 0;
      let b = 0;
      let c = 0;
      let bx2 = 0;
      let by2 = 0;
      const cx = Math.round(nx - 0.5);
      const cy = Math.round(ny - 0.5);
      for (let y = cy - win; y <= cy + win; y++) {
        for (let x = cx - win; x <= cx + win; x++) {
          if (x < x0 || y < y0 || x > x1 || y > y1) continue;
          const i = (y - y0) * w + (x - x0);
          const wt = Math.exp(-((x + 0.5 - nx) ** 2 + (y + 0.5 - ny) ** 2) / (2 * (win / 2) ** 2));
          const gxx = ixx[i] * wt;
          const gyy = iyy[i] * wt;
          const gxy = ixy[i] * wt;
          a += gxx;
          b += gxy;
          c += gyy;
          bx2 += gxx * (x + 0.5) + gxy * (y + 0.5);
          by2 += gxy * (x + 0.5) + gyy * (y + 0.5);
        }
      }
      const det = a * c - b * b;
      if (!(det > 1e-9 * (a + c) ** 2)) break;
      const qx = (c * bx2 - b * by2) / det;
      const qy = (a * by2 - b * bx2) / det;
      if (Math.hypot(qx - l.x, qy - l.y) > r + 1) break;
      const moved = Math.hypot(qx - nx, qy - ny);
      nx = qx;
      ny = qy;
      if (moved < 0.01) break;
    }
    return { ...l, x: nx, y: ny, clicked: { x: l.x, y: l.y }, snappedPx: r3(Math.hypot(nx - l.x, ny - l.y)) };
  });
}

/**
 * Snap landmarks, but keep a snap only where it improves how well the landmarks fit one camera pose.
 * img: the frame to look for corners in (projector dark). Returns { landmarks, report } where report
 * = { rmsClicked, rms, kept: [names], rejected: [names], none: [names] }.
 */
function guardedSnap(state, imgs, clicked, radius, width, height, camOpts) {
  // Corner candidates per landmark: from each image (dark projector first), nearest first.
  const sets = [].concat(imgs).filter(Boolean).map((im) => snapLandmarks(im, clicked, radius));
  const fit = (list) => {
    try {
      return solveCamera(state, list, width, height, camOpts).rms;
    } catch {
      return Infinity;
    }
  };
  const base = fit(clicked);
  const report = { rmsClicked: r3(base), rms: r3(base), kept: [], rejected: [], none: [] };
  if (!Number.isFinite(base)) return { landmarks: clicked, report };
  let current = clicked.slice();
  let rms = base;
  const moved = new Array(clicked.length).fill(0);
  // Try the snaps one landmark at a time, smallest move first; keep one only if the rms of the
  // webcam solve drops by 2% or more (a corner of projected light makes the landmarks disagree).
  const order = clicked
    .map((l, i) => ({ i, cands: sets.map((set) => set[i]).filter((c) => c.snappedPx > 0.05) }))
    .filter((x) => x.cands.length)
    .sort((a, b) => Math.min(...a.cands.map((c) => c.snappedPx)) - Math.min(...b.cands.map((c) => c.snappedPx)));
  for (const { i, cands } of order) {
    let best = null;
    for (const c of cands) {
      const trial = current.slice();
      trial[i] = { point: c.point, x: c.x, y: c.y };
      const r = fit(trial);
      if (r < rms * 0.98 && (!best || r < best.r)) best = { r, trial, c };
    }
    if (best) {
      current = best.trial;
      rms = best.r;
      moved[i] = best.c.snappedPx;
      report.kept.push(clicked[i].point);
    } else report.rejected.push(clicked[i].point);
  }
  for (let i = 0; i < clicked.length; i++) if (!order.some((x) => x.i === i)) report.none.push(clicked[i].point);
  report.rms = r3(rms);
  return { landmarks: current.map((l, i) => ({ ...l, snappedPx: moved[i] })), report };
}

function jointRefine({ state, prepared, pairs, inliers, view, free, fovRange }) {
  const named = new Map(landmarkPoints(state).map((l) => [l.name, l.world]));
  const K = prepared.length;
  const usedIdx = pairs.map((_, i) => i).filter((i) => inliers[i]);
  if (usedIdx.length < 10) return null;
  const projErr = M.reprojectionErrors(view, usedIdx.map((i) => pairs[i].world), usedIdx.map((i) => pairs[i].proj));
  const sigmaD = Math.max(0.3, Math.sqrt(projErr.reduce((a, e) => a + e * e, 0) / projErr.length));
  // Every decoded dot, on the model or not (walls, other objects), also says that the camera ray and the
  // projector ray through it meet somewhere: the dot must lie on the epipolar line of the camera ray in
  // the projector image. That pins the camera-projector geometry with hundreds of points.
  const epiDist = (cam, proj, d) => {
    const ray = M.pixelRay(cam, d.cam.x, d.cam.y);
    const a = M.project(proj, M.add(ray.origin, M.scale(ray.dir, 0.2)));
    const b = M.project(proj, M.add(ray.origin, M.scale(ray.dir, 8)));
    if (!a || !b) return null;
    const lx = b.x - a.x;
    const ly = b.y - a.y;
    const L = Math.hypot(lx, ly);
    if (L < 1e-9) return null;
    return ((d.proj.x - a.x) * ly - (d.proj.y - a.y) * lx) / L;
  };
  const proj0 = M.prepared(view);
  const per = prepared.map((pv) => {
    const cam0 = M.prepared(pv.camera.view);
    const L = pv.lms.filter((l) => named.has(l.point));
    const used = usedIdx.filter((i) => pairs[i].view === pv.id).map((i) => pairs[i]);
    // Each dot's surface as its tangent plane at the current hit (keeps the residual smooth).
    const planes = used.map((p) => {
      const ray = M.pixelRay(cam0, p.cam.x, p.cam.y);
      const hit = raycast(state, ray.origin, ray.dir, { floor: true, floorExtent: 1e3 });
      return { point: p.world, normal: hit ? hit.normal : { x: 0, y: 1, z: 0 } };
    });
    const epi0 = pv.all.map((d) => epiDist(cam0, proj0, d));
    const epiAbs = epi0.filter((e) => e !== null).map(Math.abs);
    const epiThr = Math.max(2, 3 * 1.4826 * M.median(epiAbs));
    const epiUse = pv.all.filter((d, i) => epi0[i] !== null && Math.abs(epi0[i]) < epiThr);
    return { pv, L, used, planes, epiUse, sigmaL: 3 * Math.max(1, pv.camera.stats.rms || 1) };
  });
  const camFreeBase = [...CAMERA_POSE, 'fov'].map((n) => M.PARAMS.indexOf(n));
  const camPoseOnly = CAMERA_POSE.map((n) => M.PARAMS.indexOf(n));
  // A camera with a calibrated lens has a known fov: only its pose is refined.
  const idx = [...per.flatMap((c, k) => (c.pv.fixedFov ? camPoseOnly : camFreeBase).map((i) => i + 9 * k)), ...free.map((n) => M.PARAMS.indexOf(n) + 9 * K)];
  const x0 = [...per.flatMap((c) => M.toVec(c.pv.camera.view)), ...M.toVec(view)];
  const steps = [...per.flatMap(() => M.STEPS), ...M.STEPS];
  const residuals = (x) => {
    const proj = M.prepared(M.fromVec(x.slice(9 * K), view));
    if (!(proj.fov > 0.5 && proj.fov < 170)) return null;
    const r = [];
    for (let k = 0; k < K; k++) {
      const c = per[k];
      const cam = M.prepared(M.fromVec(x.slice(9 * k, 9 * k + 9), c.pv.camera.view));
      if (!(cam.fov > 1 && cam.fov < 170)) return null;
      for (const l of c.L) {
        const q = M.project(cam, named.get(l.point));
        r.push(q ? (q.x - l.x) / c.sigmaL : 1e4, q ? (q.y - l.y) / c.sigmaL : 1e4);
      }
      for (const d of c.epiUse) {
        const e = epiDist(cam, proj, d);
        r.push(e === null ? 0 : e / sigmaD);
      }
      c.used.forEach((p, i) => {
        const ray = M.pixelRay(cam, p.cam.x, p.cam.y);
        const pl = c.planes[i];
        const den = M.dot(ray.dir, pl.normal);
        const t = Math.abs(den) < 1e-6 ? -1 : M.dot(M.sub(pl.point, ray.origin), pl.normal) / den;
        const q = t > 0 && M.project(proj, M.add(ray.origin, M.scale(ray.dir, t)));
        r.push(q ? (q.x - p.proj.x) / sigmaD : 1e4, q ? (q.y - p.proj.y) / sigmaD : 1e4);
      });
    }
    if (fovRange) r.push(M.fovPenalty(proj.fov, fovRange));
    return r;
  };
  const { x } = M.levenberg(residuals, x0, idx, steps, { maxIter: 100 });
  const projView = M.fromVec(x.slice(9 * K), view);
  delete projView._R;
  const cameras = per.map((c, k) => {
    const camView = M.fromVec(x.slice(9 * k, 9 * k + 9), c.pv.camera.view);
    delete camView._R;
    const errs = M.reprojectionErrors(camView, c.L.map((l) => named.get(l.point)), c.L);
    return { ...c.pv.camera, view: camView, landmarks: c.pv.camera.landmarks.map((l, i) => ({ ...l, errorPx: r3(errs[i]) })), stats: M.stats(errs) };
  });
  // Re-cast all pairs (not just inliers) with the refined cameras.
  const byId = new Map(per.map((c, k) => [c.pv.id, M.prepared(cameras[k].view)]));
  const worlds = pairs.map((p) => {
    const cam = byId.get(p.view);
    const ray = M.pixelRay(cam, p.cam.x, p.cam.y);
    const hit = raycast(state, ray.origin, ray.dir, { floor: true, floorExtent: 1e3 });
    return hit ? hit.point : null;
  });
  return { projector: projView, worlds, cameras };
}

/** Vertical fov range (degrees) for a throw ratio range (distance / image width) and image aspect (w/h). */
function fovRangeFromThrowRatio(tr, aspect) {
  if (!tr) return null;
  const fov = (t) => (2 * Math.atan(1 / (2 * t * aspect))) / M.DEG;
  return [fov(tr.max), fov(tr.min)];
}

function sumDots(prepared, layout) {
  const each = prepared.map((pv) => summarizeDots(pv.dots, layout, pv.pairs.length));
  return {
    projected: layout.dots.length,
    detected: each.reduce((a, d) => a + d.detected, 0),
    decoded: each.reduce((a, d) => a + d.decoded, 0),
    threshold: each[0].threshold,
    onModel: each.reduce((a, d) => a + d.onModel, 0),
    boosted: each.reduce((a, d) => a + (d.boosted || 0), 0),
  };
}

function summarizeDots(dots, layout, onModel) {
  const out = {
    projected: layout.dots.length,
    detected: dots.blobs.length,
    decoded: dots.blobs.filter((b) => b.id >= 0).length,
    threshold: r3(dots.threshold),
  };
  if (dots.boosted) out.boosted = dots.boosted;
  if (onModel !== undefined) out.onModel = onModel;
  return out;
}

function cameraSummary(camera) {
  return {
    ...roundView(camera.view),
    width: camera.view.width,
    height: camera.view.height,
    error: { ...camera.stats, unit: 'webcam px' },
    landmarks: camera.landmarks,
    ...(camera.snap ? { snap: camera.snap } : {}),
  };
}

module.exports = { calibrate, findDots, solveCamera, snapLandmarks, guardedSnap, roundView, fovRangeFromThrowRatio };
