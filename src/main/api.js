'use strict';
// HTTP API used by the CLI (bin/pm.js) and by anything else that wants to drive the app live,
// for example Claude reading the webcam image and nudging mapping parameters.
// See docs/API.md for the full reference.

const http = require('http');
const fs = require('fs');
const { URL } = require('url');
const { httpError, shelfOps } = require('./state');
const WIDGETS = require('../widgets/catalog');

const MAX_BODY = 512 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(httpError(413, 'Body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw httpError(400, 'Body is not valid JSON');
  }
}

function send(res, status, body, type = 'application/json') {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Cache-Control': 'no-store',
  };
  if (Buffer.isBuffer(body)) {
    res.writeHead(status, { ...headers, 'Content-Type': type, 'Content-Length': body.length });
    res.end(body);
  } else {
    const text = JSON.stringify(body, null, 2);
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(text);
  }
}

/**
 * services = {
 *   store, media,
 *   screenshot({ format, quality, maxWidth }) -> Promise<{ buffer, type }>
 *   webcamFrame({ format, quality, maxWidth }) -> Promise<{ buffer, type }>
 *   webcamDevices() -> Promise<[]>, setWebcam({ deviceId, width, height }) -> Promise<{}>
 *   displays() -> [], setOutput({ displayId, fullscreen }) -> {}
 *   lookAt({ x, y, z }) -> projector
 * }
 */
function createApiServer(services, { host = '127.0.0.1', port = 7777, token = null } = {}) {
  const { store, media } = services;

  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    routes.push({ method, re, keys, handler });
  };

  // crop=x,y,width,height in pixels of the full image
  const parseCrop = (q) => {
    if (!q.has('crop')) return null;
    const [x, y, width, height] = q.get('crop').split(',').map(Number);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw httpError(400, 'crop must be x,y,width,height');
    return { x, y, width, height };
  };
  const imageOpts = (q) => ({
    format: q.get('format') === 'jpeg' || q.get('format') === 'jpg' ? 'jpeg' : 'png',
    quality: q.has('quality') ? parseInt(q.get('quality'), 10) : 85,
    maxWidth: q.has('maxWidth') ? parseInt(q.get('maxWidth'), 10) : 0,
    crop: parseCrop(q),
    diff: q.get('diff') === '1' || q.get('diff') === 'true',
    gain: q.has('gain') ? parseFloat(q.get('gain')) || 1 : 1,
    settle: q.has('settle') ? parseInt(q.get('settle'), 10) || 0 : 0,
    camera: q.get('camera') || 'main',
    raw: q.get('raw') === '1' || q.get('raw') === 'true',
  });
  const png = (buffer) => ({ type: 'image/png', buffer });

  route('GET', '/api', () => ({
    name: 'projection-mapping',
    docs: 'See docs/API.md',
    endpoints: routes.map((r) => `${r.method} ${r.re.source.replace(/\\\//g, '/').replace(/\(\[\^\/\]\+\)/g, ':param').replace(/^\^|\/\?\$$/g, '')}`),
  }));
  route('GET', '/api/health', () => ({ ok: true }));

  // Whole scene
  route('GET', '/api/state', () => ((services.collab && services.collab.guest()) || store).get());
  route('PUT', '/api/state', async (req) => store.replace(await readJson(req)));
  route('PATCH', '/api/state', async (req) => store.patch(await readJson(req)));
  route('POST', '/api/undo', () => store.undo());
  route('POST', '/api/redo', () => store.redo());

  // Collaboration: host a session, or join another PC's (see docs/API.md, "Collaboration")
  const collab = services.collab;
  if (collab) {
    route('GET', '/api/collab', () => collab.status());
    route('POST', '/api/collab/host', async (req) => collab.host(await readJson(req)));
    route('POST', '/api/collab/stop', () => collab.stop());
    route('GET', '/api/collab/hosts', async (req, p, q) => {
      collab.hosts();
      // The first call starts listening; ?wait=ms collects announcements for that long first.
      const wait = Math.min(10000, Math.max(0, parseInt(q.get('wait') || '0', 10) || 0));
      if (wait) await new Promise((r) => setTimeout(r, wait));
      return collab.hosts();
    });
    route('POST', '/api/collab/join', async (req) => collab.join(await readJson(req)));
    route('POST', '/api/collab/leave', () => collab.leave());
    route('DELETE', '/api/collab/users/:id', (req, p) => collab.kick(p.id));
    // On a guest: a SceneStore method on the host, as this guest (undo / redo = your own changes).
    route('POST', '/api/collab/call', async (req) => {
      const g = collab.guest();
      if (!g) throw httpError(409, 'Not joined to a host (POST /api/collab/join first)');
      const { method, args } = await readJson(req);
      return g.call(method, Array.isArray(args) ? args : args === undefined ? [] : [args]);
    });
  }

  // Workspaces: save / open / recent (see docs/API.md, "Workspaces")
  const ws = services.workspace;
  route('GET', '/api/workspace', () => ws.status());
  route('POST', '/api/workspace/save', async (req) => {
    const body = await readJson(req);
    return ws.save(body.path, { copyMedia: !!body.copyMedia });
  });
  route('POST', '/api/workspace/open', async (req) => {
    const body = await readJson(req);
    let file = body.path;
    if (file === undefined && body.recent !== undefined) {
      const r = ws.recent()[parseInt(body.recent, 10) - 1];
      if (!r) throw httpError(404, `No recent workspace number ${body.recent}`);
      file = r.path;
    }
    const { state, ...rest } = ws.open(file);
    return rest;
  });
  route('POST', '/api/workspace/new', async (req) => {
    const { state, ...rest } = ws.newWorkspace(await readJson(req));
    return rest;
  });
  route('GET', '/api/workspace/recent', () => ws.recent());
  route('DELETE', '/api/workspace/recent', () => ws.clearRecent());

  // Projector pose / lens
  route('GET', '/api/projector', () => store.get().projector);
  route('PATCH', '/api/projector', async (req) => store.patchProjector(await readJson(req)));
  route('POST', '/api/projector/look-at', async (req) => services.lookAt(await readJson(req)));

  // Mapping mode (see AGENTS.md, "Mapping modes"): agents read it before a run and follow its recipe.
  const MODES = require('../shared/modes');
  let run = null; // { mode, startedAt } of the agent run in progress (pm mode start)
  const mapping = () => {
    const m = store.get().mapping;
    const def = MODES.byId(m.mode);
    const out = { mode: m.mode, label: def.label, summary: def.summary, recipe: MODES.recipe(m.mode) };
    if (def.budget) out.budget = m.budget;
    if (run) {
      const elapsed = (Date.now() - run.startedAt) / 60000;
      out.run = { mode: run.mode, startedAt: new Date(run.startedAt).toISOString(), elapsedMinutes: Math.round(elapsed * 10) / 10 };
      if (def.budget) {
        out.run.remainingMinutes = Math.round((m.budget.minutes - elapsed) * 10) / 10;
        out.run.overBudget = elapsed > m.budget.minutes;
      }
    }
    out.modes = MODES.MODES.map((x) => ({ id: x.id, label: x.label, summary: x.summary }));
    return out;
  };
  route('GET', '/api/mapping', () => mapping());
  route('PATCH', '/api/mapping', async (req) => (store.patchMapping(await readJson(req)), mapping()));
  route('PUT', '/api/mapping', async (req) => (store.patchMapping(await readJson(req)), mapping()));
  // Agent run timer: start when a run begins, so the agent can see how much of its budget is left.
  route('POST', '/api/mapping/run', async (req) => {
    const body = await readJson(req);
    if (body.action === 'stop') {
      const done = mapping();
      run = null;
      return { stopped: true, ...(done.run ? { elapsedMinutes: done.run.elapsedMinutes } : {}) };
    }
    run = { mode: store.get().mapping.mode, startedAt: Date.now() };
    return mapping();
  });

  // Output warp / touch-up (see docs/API.md, "Touch-up")
  const WARP = require('../shared/warp');
  const warpInfo = async () => {
    const w = store.get().warp;
    const size = await services.outputSize().catch(() => null);
    return { warp: w, active: WARP.active(w), editing: store.get().settings.warpEdit, output: size };
  };
  route('GET', '/api/warp', () => warpInfo());
  route('PUT', '/api/warp', async (req) => (store.setWarp(await readJson(req)), warpInfo()));
  route('PATCH', '/api/warp', async (req) => (store.setWarp(await readJson(req)), warpInfo()));
  route('DELETE', '/api/warp', async () => (store.setWarp(null), warpInfo()));
  route('POST', '/api/warp/reset', async (req) => {
    const b = await readJson(req);
    const cur = store.get().warp;
    store.setWarp(WARP.identity(Number(b.cols) || cur?.cols || 1, Number(b.rows) || cur?.rows || 1));
    return warpInfo();
  });
  // Move control points: { moves: [{ point: k | [i, j] | 'tl'|'tr'|'bl'|'br', du, dv | dx, dy (output pixels) | u, v }] }
  route('POST', '/api/warp/move', async (req) => {
    const b = await readJson(req);
    const w = JSON.parse(JSON.stringify(store.get().warp || WARP.identity(1, 1)));
    const size = await services.outputSize().catch(() => ({ width: 1920, height: 1080 }));
    for (const m of [].concat(b.moves || b)) {
      const corner = { tl: [0, 0], tr: [w.cols, 0], bl: [0, w.rows], br: [w.cols, w.rows] }[m.point];
      const ij = corner || (Array.isArray(m.point) ? m.point : null);
      const k = ij ? ij[1] * (w.cols + 1) + ij[0] : Number(m.point);
      if (!(k >= 0 && k < w.points.length)) throw httpError(400, `No warp point ${JSON.stringify(m.point)} (grid ${w.cols}x${w.rows}: points 0..${w.points.length - 1}, [i, j], tl, tr, bl, br)`);
      const p = w.points[k];
      if (m.u !== undefined) p[0] = Number(m.u);
      if (m.v !== undefined) p[1] = Number(m.v);
      p[0] += (Number(m.du) || 0) + (Number(m.dx) || 0) / size.width;
      p[1] += (Number(m.dv) || 0) + (Number(m.dy) || 0) / size.height;
    }
    store.setWarp({ ...w, enabled: true });
    return warpInfo();
  });

  // Output settings (test pattern, blackout, edges, background)
  route('GET', '/api/settings', () => store.get().settings);
  route('PATCH', '/api/settings', async (req) => store.patchSettings(await readJson(req)));

  // Many changes in one call, one undo step. Optional "calibrate": { ...options } measures right after.
  route('POST', '/api/batch', async (req) => {
    const body = await readJson(req);
    const result = store.batch(body);
    const { state, ...rest } = result;
    const out = { ...rest };
    if (body && body.calibrate) {
      const opts = body.calibrate === true ? {} : body.calibrate;
      out.calibration = await services.calibrator.run({ apply: false, ...opts }).catch((err) => ({ ok: false, error: err.message, ...(err.details || {}) }));
    }
    out.state = state;
    return out;
  });

  // Automatic calibration (see docs/API.md, "Calibration")
  const cal = services.calibrator;
  route('GET', '/api/calibration', () => ({ ...store.get().calibration, last: cal.last() }));
  route('PATCH', '/api/calibration', async (req) => store.patchCalibration(await readJson(req)));
  route('POST', '/api/calibration/run', async (req) => cal.run(await readJson(req)));
  route('GET', '/api/calibration/points', (req, p, q) => cal.points({ camera: q.get('camera') || 'main' }));
  route('POST', '/api/calibration/suggest-color', async (req) => cal.suggestColor(await readJson(req)));
  route('GET', '/api/calibration/landmarks', (req, p, q) => store.cameraCalibration(q.get('camera') || 'main').landmarks);
  route('PUT', '/api/calibration/landmarks', async (req) => {
    const body = await readJson(req);
    return cal.setLandmarks(Array.isArray(body) ? { landmarks: body, replace: true } : { ...body, replace: true });
  });
  route('POST', '/api/calibration/landmarks', async (req) => cal.setLandmarks(await readJson(req)));
  route('DELETE', '/api/calibration/landmarks', (req, p, q) => cal.removeLandmarks(q.get('points') ? q.get('points').split(',') : [], q.get('camera') || 'main'));
  route('GET', '/api/calibration/debug', (req, p, q) => png(cal.debugImage(q.get('camera') || 'main')));
  route('GET', '/api/calibration/overlay', async (req, p, q) =>
    png(await cal.overlay({ grid: q.has('grid') ? parseInt(q.get('grid'), 10) || 100 : 0, maxWidth: q.has('maxWidth') ? parseInt(q.get('maxWidth'), 10) : 0, crop: parseCrop(q), snap: q.has('snap') ? (parseFloat(q.get('snap')) || true) : false, camera: q.get('camera') || 'main' }))
  );
  // Gray-code scan: which projector pixel lights each webcam pixel
  route('POST', '/api/scan', async (req) => cal.runScan(await readJson(req)));
  route('POST', '/api/scan/lookup', async (req) => cal.scanLookup(await readJson(req)));
  // 3D measurement from the scan (see docs/API.md, "Measuring shapes")
  // Projector-space surfaces (see docs/API.md, "Projector-space surfaces")
  route('GET', '/api/surfaces', () => store.get().surfaces);
  route('POST', '/api/surfaces', async (req) => {
    const b = await readJson(req);
    if (b.polygon) return cal.surfaceFromPolygon(b);
    return store.addSurfaces([].concat(b.surfaces || b), { replace: !!b.replace });
  });
  route('DELETE', '/api/surfaces', (req, p, q) => store.removeSurfaces(q.get('ids') ? q.get('ids').split(',') : []));
  route('POST', '/api/surfaces/detect', async (req) => cal.detectSurfaces(await readJson(req)));
  route('GET', '/api/surfaces/image', (req, p, q) => png(cal.surfacePicture({ maxWidth: q.has('maxWidth') ? parseInt(q.get('maxWidth'), 10) : 0 })));
  route('POST', '/api/surfaces/at', async (req) => cal.surfaceAt(await readJson(req)));
  route('POST', '/api/surfaces/merge', async (req) => cal.mergeSurfaces(await readJson(req)));
  // Draw 2D surfaces by hand (mode simple-2d): planes, polygons and curved planes in projector
  // pixels, image fractions or webcam pixels (through the last scan). See docs/API.md, "Drawing 2D surfaces".
  const GEO = require('../shared/geometry');
  const outputSize = () => services.outputSize().catch(() => ({ width: 1920, height: 1080 }));
  async function toImage(points, units, body) {
    if (units === 'uv') return points.map(([x, y]) => [x, y]);
    if (units === 'camera') {
      const r = cal.scanLookup({ points: points.map(([x, y]) => ({ x, y })), imageWidth: body.imageWidth, imageHeight: body.imageHeight });
      return r.points.map((q) => {
        if (!q.projector) throw httpError(422, `Webcam pixel ${q.x},${q.y} was not decoded in the scan: pick a point on a lit surface, or use projector pixels`);
        return [q.projector.u, q.projector.v];
      });
    }
    const { width, height } = await outputSize();
    return points.map(([x, y]) => [x / width, y / height]);
  }
  const pointArg = (p) => (Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [Number(p.x), Number(p.y)]);
  route('POST', '/api/surfaces/draw', async (req) => {
    const b = await readJson(req);
    const kind = b.kind || (b.bend ? 'curved' : (b.points || []).length === 4 ? 'quad' : 'polygon');
    if (!['quad', 'polygon', 'curved'].includes(kind)) throw httpError(400, 'kind must be quad, polygon or curved');
    const units = b.units || 'px';
    const pts = await toImage((b.points || []).map(pointArg), units, b);
    if (pts.length < 3 || ((kind === 'quad' || kind === 'curved') && pts.length !== 4)) throw httpError(400, `${kind} needs ${kind === 'polygon' ? 'at least 3' : '4'} points (top-left, top-right, bottom-right, bottom-left for a quad)`);
    const su = { outline: pts };
    if (b.id) su.id = String(b.id);
    if (b.name) su.name = String(b.name);
    if (b.face) su.face = b.face;
    if (b.mask) su.mask = true;
    if (kind !== 'polygon') su.corners = pts;
    if (kind === 'curved') su.bend = b.bend ? (await toImage([pointArg(b.bend)], units, b))[0] : GEO.quadMap(pts)(0.5, 0.5);
    if (b.id && store.get().surfaces.some((x) => x.id === b.id)) throw httpError(409, `Surface "${b.id}" already exists`);
    const list = store.addSurfaces([su]);
    return list[list.length - 1];
  });
  // Move a surface's points: [{ point: 3 | "p3" (outline) | "tl" "tr" "br" "bl" (content corners) |
  // "bend", dx, dy (projector px) | x, y (projector px, absolute) }]. A curved surface's bend point
  // follows its corners.
  route('POST', '/api/surfaces/:id/move', async (req, p) => {
    const b = await readJson(req);
    const su = store.getSurface(p.id);
    const { width, height } = await outputSize();
    const out = { outline: su.outline.map((q) => q.slice()), corners: su.corners ? su.corners.map((q) => q.slice()) : null, bend: su.bend ? su.bend.slice() : null };
    const CORNERS = { tl: 0, tr: 1, br: 2, bl: 3 };
    for (const m of [].concat(b.moves || [])) {
      const name = String(m.point ?? '');
      const target = (cur) => [m.x !== undefined ? Number(m.x) / width : cur[0] + (Number(m.dx) || 0) / width, m.y !== undefined ? Number(m.y) / height : cur[1] + (Number(m.dy) || 0) / height];
      if (name === 'bend') {
        if (!out.corners) throw httpError(400, `Surface "${p.id}" has no content corners to bend`);
        out.bend = target(out.bend || GEO.quadMap(out.corners)(0.5, 0.5));
      } else if (name in CORNERS || name === 'all') {
        if (!out.corners && name !== 'all') throw httpError(400, `Surface "${p.id}" has no content corners (use outline points p0, p1, ...)`);
        if (name === 'all') {
          // The whole surface: every point by dx, dy.
          const d = [(Number(m.dx) || 0) / width, (Number(m.dy) || 0) / height];
          const sh = (q) => [q[0] + d[0], q[1] + d[1]];
          out.outline = out.outline.map(sh);
          if (out.corners) out.corners = out.corners.map(sh);
          if (out.bend) out.bend = sh(out.bend);
          continue;
        }
        const k = CORNERS[name];
        const before = out.bend ? GEO.quadMap(out.corners)(0.5, 0.5) : null;
        const was = out.corners[k];
        out.corners[k] = target(was);
        if (out.bend) {
          const after = GEO.quadMap(out.corners)(0.5, 0.5);
          out.bend = [out.bend[0] + after[0] - before[0], out.bend[1] + after[1] - before[1]];
        } else if (!b.cornersOnly) {
          // A plane's outline is its corners: move the matching outline point with it.
          const i = out.outline.findIndex((q) => Math.abs(q[0] - was[0]) < 1e-6 && Math.abs(q[1] - was[1]) < 1e-6);
          if (i >= 0) out.outline[i] = out.corners[k];
        }
      } else {
        const i = Number(/^p?(\d+)$/.exec(name)?.[1] ?? NaN);
        if (!(i >= 0 && i < out.outline.length)) throw httpError(400, `Unknown point "${name}": use p0..p${out.outline.length - 1}, tl, tr, br, bl, bend or all`);
        if (su.bend) throw httpError(400, `Surface "${p.id}" is curved: move its corners (tl, tr, br, bl) and bend instead of outline points`);
        out.outline[i] = target(out.outline[i]);
      }
    }
    const patch = { outline: out.outline };
    if (out.corners) patch.corners = out.corners;
    if (out.bend) patch.bend = out.bend;
    return store.patchSurface(p.id, patch);
  });
  route('GET', '/api/surfaces/:id', (req, p) => store.getSurface(p.id));
  route('PATCH', '/api/surfaces/:id', async (req, p) => store.patchSurface(p.id, await readJson(req)));
  route('DELETE', '/api/surfaces/:id', (req, p) => store.removeSurfaces([p.id]));

  route('GET', '/api/anchors', () => cal.anchors());
  route('POST', '/api/anchors', async (req) => cal.anchorAdd(await readJson(req)));
  route('POST', '/api/anchors/edit', async (req) => cal.anchorEdit((await readJson(req)).id || null));
  route('POST', '/api/anchors/solve', async (req) => cal.anchorSolve(await readJson(req)));
  route('POST', '/api/anchors/camera', async (req) => cal.anchorCamera(await readJson(req)));
  route('POST', '/api/automap', async (req) => cal.automap(await readJson(req)));
  route('GET', '/api/automap', () => cal.automapProposal());
  route('GET', '/api/automap/image', (req, p, q) => png(cal.automapPicture({ maxWidth: q.has('maxWidth') ? parseInt(q.get('maxWidth'), 10) : 0 })));
  route('POST', '/api/automap/apply', async (req) => cal.automapApply(await readJson(req)));
  route('POST', '/api/reconstruct', async (req) => cal.reconstruct(await readJson(req)));
  route('GET', '/api/reconstruct/deviation', (req, p, q) => cal.deviationReport({ shapes: q.get('shapes') ? q.get('shapes').split(',') : null, tolerance: q.has('tolerance') ? parseFloat(q.get('tolerance')) : 0.03 }));
  route('GET', '/api/reconstruct/image', (req, p, q) => png(cal.deviationPicture({ maxWidth: q.has('maxWidth') ? parseInt(q.get('maxWidth'), 10) : 0, crop: parseCrop(q), tolerance: q.has('tolerance') ? parseFloat(q.get('tolerance')) : 0.03 })));
  route('GET', '/api/reconstruct/points', (req, p, q) => cal.pointCloud({ shape: q.get('shape') || null }));
  route('POST', '/api/fit', async (req) => cal.fit(await readJson(req)));
  route('POST', '/api/reconstruct/mesh', async (req) => cal.scanMesh(await readJson(req)));
  route('GET', '/api/scan/image', (req, p, q) => png(cal.scanPicture({ maxWidth: q.has('maxWidth') ? parseInt(q.get('maxWidth'), 10) : 0 })));
  // Pose from known 3D points and where they appear in the projector or webcam image
  route('POST', '/api/solve', async (req) => cal.solvePoints(await readJson(req)));

  // Drawing overlay in projector image coordinates (u, v = 0..1)
  route('GET', '/api/overlay', () => services.overlay.get());
  route('POST', '/api/overlay', async (req) => services.overlay.add(await readJson(req)));
  route('PUT', '/api/overlay', async (req) => services.overlay.add({ ...(await readJson(req)), replace: true }));
  route('DELETE', '/api/overlay', () => services.overlay.clear());

  // Cameras: "main" (the config window's webcam) plus extra ones
  route('GET', '/api/cameras', () => [
    { id: 'main', name: 'Main webcam', source: { kind: 'main' }, landmarks: store.get().calibration.landmarks.length, solved: !!store.get().calibration.camera },
    ...store.get().calibration.cameras.map((c) => ({ id: c.id, name: c.name, source: c.source, landmarks: c.landmarks.length, solved: !!c.camera })),
  ]);
  route('POST', '/api/cameras', async (req) => store.addCamera(await readJson(req)));
  route('PATCH', '/api/cameras/:id', async (req, p) => store.patchCamera(p.id, await readJson(req)));
  route('DELETE', '/api/cameras/:id', (req, p) => store.removeCamera(p.id));
  route('GET', '/api/cameras/:id/size', (req, p) => services.cameraSize(p.id));

  route('GET', '/api/sim', () => services.simTruth() || { sim: false });

  // Groups: shapes that move together
  route('GET', '/api/groups', () => store.get().groups);
  route('POST', '/api/groups', async (req) => store.addGroup(await readJson(req)));
  route('GET', '/api/groups/:id', (req, p) => store.getGroup(p.id));
  route('PATCH', '/api/groups/:id', async (req, p) => store.patchGroup(p.id, await readJson(req)));
  route('DELETE', '/api/groups/:id', (req, p, q) => store.removeGroup(p.id, { deleteShapes: q.get('deleteShapes') === '1' }));
  // Body: { shapes: [ids] } joins (keeping world positions); POST /api/groups/none/shapes ungroups.
  route('POST', '/api/groups/:id/shapes', async (req, p) => store.setShapesGroup([].concat((await readJson(req)).shapes || []), p.id === 'none' ? null : p.id));

  // Templates: build common objects as a group of shapes in one undo step
  route('POST', '/api/templates/shelf', async (req) => {
    const r = store.batch(shelfOps(await readJson(req)));
    return { created: r.results, group: r.results[0] };
  });

  // Shapes
  route('GET', '/api/shapes', () => store.get().shapes);
  route('POST', '/api/shapes', async (req) => store.addShape(await readJson(req)));
  route('GET', '/api/shapes/:id', (req, p) => store.getShape(p.id));
  route('PATCH', '/api/shapes/:id', async (req, p) => store.patchShape(p.id, await readJson(req)));
  // Reshape: drag the corners of a shape's bounding box (see docs/API.md, "Reshape")
  const RS = require('./calib/reshape');
  const cage = async (id) => RS.cage(store.get(), id, await services.outputSize().catch(() => null));
  route('GET', '/api/shapes/:id/cage', (req, p) => cage(p.id));
  route('POST', '/api/shapes/:id/reshape', async (req, p) => {
    const b = await readJson(req);
    if (b.edit !== undefined) store.patchSettings({ shapeEdit: b.edit ? p.id : null, ...(b.edit ? { warpEdit: false, surfaceEdit: null } : {}) });
    if (b.reset) store.reshapeShape(p.id, null);
    else if (b.moves) {
      // Corner moves reshape; polygon vertex ("v2") and bend point moves change the shape itself.
      const size = await services.outputSize().catch(() => null);
      const moves = [].concat(b.moves);
      const pointMoves = moves.filter(RS.isPointMove);
      const cornerMoves = moves.filter((m) => !RS.isPointMove(m));
      if (cornerMoves.length) store.reshapeShape(p.id, RS.moveCorners(store.get(), p.id, cornerMoves, size));
      if (pointMoves.length) store.patchShape(p.id, RS.movePoints(store.get(), p.id, pointMoves, size));
    }
    else if (b.deform !== undefined) store.reshapeShape(p.id, b.deform);
    return cage(p.id);
  });
  route('DELETE', '/api/shapes/:id', (req, p) => store.removeShape(p.id));
  // Body: { faces: "all" | ["front","top"], content: { kind, color, media, fit, rotation, brightness } }
  route('POST', '/api/shapes/:id/faces', async (req, p) => {
    const body = await readJson(req);
    return store.setFaces(p.id, body.faces || 'all', body.content || {});
  });

  // HTML sources: live web pages (URL, HTML file or inline markup) shown on faces.
  // See docs/API.md, "HTML on faces".
  route('GET', '/api/widgets', () => WIDGETS.WIDGETS);
  route('GET', '/api/widgets/:id', (req, p) => {
    const w = WIDGETS.get(p.id);
    if (!w) throw httpError(404, WIDGETS.check(p.id, {})[0]);
    return w;
  });
  route('GET', '/api/html', () => services.html.list());
  route('DELETE', '/api/html', () => store.removeHtml([]));
  route('GET', '/api/html/:id', (req, p) => services.html.status(p.id));
  route('PUT', '/api/html/:id', async (req, p) => (store.setHtml(p.id, await readJson(req), { replace: true }), services.html.status(p.id)));
  route('PATCH', '/api/html/:id', async (req, p) => (store.setHtml(p.id, await readJson(req)), services.html.status(p.id)));
  route('DELETE', '/api/html/:id', (req, p) => store.removeHtml([p.id]));
  // Live updates that don't touch the scene (no undo step, nothing saved):
  route('POST', '/api/html/:id/message', async (req, p) => services.html.message(p.id, await readJson(req)));
  route('POST', '/api/html/:id/content', async (req, p) => services.html.content(p.id, await readJson(req)));
  route('POST', '/api/html/:id/eval', async (req, p) => services.html.eval(p.id, (await readJson(req)).code));
  route('POST', '/api/html/:id/input', async (req, p) => services.html.input(p.id, await readJson(req)));
  route('POST', '/api/html/:id/reload', (req, p) => services.html.reload(p.id));
  route('GET', '/api/html/:id/frame', async (req, p, q) => {
    let img = await services.html.frame(p.id);
    const mw = q.has('maxWidth') ? parseInt(q.get('maxWidth'), 10) : 0;
    if (mw > 0 && img.getSize().width > mw) img = img.resize({ width: mw, quality: 'good' });
    return q.get('format') === 'jpeg' ? { type: 'image/jpeg', buffer: img.toJPEG(85) } : png(img.toPNG());
  });

  // Reference photos (src/main/photos.js): pictures from the phone, linked to a shape/face
  const photoQuery = (q) => ({ shape: q.get('shape') || null, face: q.get('face') || null, surface: q.get('surface') || null });
  const photoImageOpts = (q) => ({
    maxWidth: q.has('maxWidth') ? parseInt(q.get('maxWidth'), 10) : 0,
    crop: parseCrop(q),
    format: q.get('format') === 'png' ? 'png' : q.has('maxWidth') || q.has('crop') || q.get('format') === 'jpeg' ? 'jpeg' : 'original',
    quality: q.has('quality') ? parseInt(q.get('quality'), 10) : 88,
  });
  route('GET', '/api/photos', (req, p, q) => services.photos.list(photoQuery(q)));
  route('GET', '/api/photos/targets', () => services.photos.targets());
  route('POST', '/api/photos', async (req, p, q) => {
    const type = req.headers['content-type'] || '';
    if (type.startsWith('application/json')) {
      const body = await readJson(req);
      if (body.path) return services.photos.add(fs.readFileSync(String(body.path)), body);
      if (body.data) return services.photos.add(Buffer.from(String(body.data), 'base64'), body);
      return services.photos.take(body); // { camera: "phone:<name>" | "main" | <camera id>, ... }
    }
    const body = {};
    for (const k of ['shape', 'face', 'surface', 'note', 'camera', 'takenAt', 'target']) if (q.has(k)) body[k] = q.get(k);
    return services.photos.add(await readBody(req), body);
  });
  route('GET', '/api/photos/:id', (req, p) => services.photos.get(p.id));
  route('GET', '/api/photos/:id/image', (req, p, q) => services.photos.image(p.id, photoImageOpts(q)));
  route('PATCH', '/api/photos/:id', async (req, p) => services.photos.patch(p.id, await readJson(req)));
  route('DELETE', '/api/photos/:id', (req, p) => services.photos.remove(p.id.split(',')));

  // Media library
  route('GET', '/api/media', () => media.list());
  // 3D models (mesh shapes) and the geometry of any shape
  route('GET', '/api/models/:name', (req, p) => require('./calib/meshcast').modelInfo(p.name));
  route('GET', '/api/shapes/:id/geometry', (req, p) => require('./calib/geometryinfo').shapeGeometry(store.get(), p.id));
  route('POST', '/api/media', async (req, p, q) => {
    const type = req.headers['content-type'] || '';
    if (type.startsWith('application/json')) {
      const body = await readJson(req);
      if (body.path) return media.importFile(body.path, { overwrite: !!body.overwrite });
      if (body.data && body.name) return media.save(body.name, Buffer.from(body.data, 'base64'), { overwrite: !!body.overwrite });
      throw httpError(400, 'Send { "path": "/abs/file.gif" } or { "name": "x.png", "data": "<base64>" }, or raw bytes with ?name=');
    }
    if (!q.get('name')) throw httpError(400, 'Raw uploads need ?name=<file name>');
    return media.save(q.get('name'), await readBody(req), { overwrite: q.get('overwrite') === '1' });
  });
  route('DELETE', '/api/media/:name', (req, p) => media.remove(decodeURIComponent(p.name)));

  // Displays / output window
  route('GET', '/api/displays', () => services.displays());
  route('POST', '/api/output', async (req) => services.setOutput(await readJson(req)));

  // Images for the feedback loop
  route('GET', '/api/screenshot', async (req, p, q) => services.screenshot(imageOpts(q)));
  route('GET', '/api/webcam', async (req, p, q) => services.webcamFrame(imageOpts(q)));
  route('GET', '/api/webcam/devices', () => services.webcamDevices());
  route('POST', '/api/webcam/lock', async (req) => services.lockWebcam((await readJson(req)).lock !== false));

  // Webcam lens calibration with a printed checkerboard (see docs/API.md, "Lens calibration")
  const lens = services.lens;
  route('GET', '/api/lens', (req, p, q) => lens.status({ camera: q.get('camera') || 'main' }));
  route('POST', '/api/lens/capture', async (req) => lens.capture(await readJson(req)));
  route('POST', '/api/lens/solve', async (req) => lens.solve(await readJson(req)));
  route('POST', '/api/lens/reset', async (req) => lens.reset(await readJson(req)));
  route('DELETE', '/api/lens', (req, p, q) => lens.remove({ camera: q.get('camera') || 'main' }));
  route('GET', '/api/phone', () => services.phone());
  route('POST', '/api/webcam', async (req) => services.setWebcam(await readJson(req)));

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return send(res, 204, Buffer.alloc(0), 'text/plain');
      const url = new URL(req.url, 'http://localhost');

      // Media files are served without a token so the renderer windows can load them as textures.
      if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
        // A guest's windows load the host's media through here.
        const proxied = services.collab && (await services.collab.proxy(url.pathname, url.search));
        if (proxied) return send(res, 200, proxied.buffer, proxied.type);
        const { file, type } = media.resolve(decodeURIComponent(url.pathname.slice(7)));
        // HTML files are served as text: a page on the API's origin could otherwise drive the API.
        return send(res, 200, fs.readFileSync(file), type === 'text/html' ? 'text/plain; charset=utf-8' : type);
      }

      // Photo thumbnails for the config window (same reasoning as media): /photos/<id>?maxWidth=320
      if (req.method === 'GET' && url.pathname.startsWith('/photos/') && services.photos) {
        const proxied = services.collab && (await services.collab.proxy(url.pathname, url.search));
        if (proxied) return send(res, 200, proxied.buffer, proxied.type);
        const r = services.photos.image(decodeURIComponent(url.pathname.slice(8)), photoImageOpts(url.searchParams));
        return send(res, 200, r.buffer, r.type);
      }

      if (token) {
        const auth = req.headers.authorization || '';
        if (auth !== `Bearer ${token}` && url.searchParams.get('token') !== token) {
          throw httpError(401, 'Missing or wrong token');
        }
      }

      // A guest changes the host's scene: everything but reading the scene and /api/collab is the host's.
      const guest = services.collab && services.collab.guest();
      if (guest && !url.pathname.startsWith('/api/collab') && !(req.method === 'GET' && ['/api', '/api/health', '/api/state'].includes(url.pathname.replace(/\/$/, '')))) {
        throw httpError(409, `This app is a guest of ${guest.host.name} (${guest.url}). Use the host's API, or POST /api/collab/call here to change its scene; POST /api/collab/leave goes back to this PC's own scene.`);
      }

      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.re);
        if (!m) continue;
        const params = {};
        r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
        const result = await r.handler(req, params, url.searchParams);
        if (result && Buffer.isBuffer(result.buffer)) return send(res, 200, result.buffer, result.type);
        return send(res, 200, result === undefined ? { ok: true } : result);
      }
      throw httpError(404, `No route for ${req.method} ${url.pathname}. GET /api lists all endpoints.`);
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      send(res, status, err.details ? { error: err.message, details: err.details } : { error: err.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

module.exports = { createApiServer };
