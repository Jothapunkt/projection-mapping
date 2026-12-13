'use strict';
// Electron main process: owns the scene state, the two windows and the HTTP API.

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, screen, session, dialog, nativeImage, Menu } = require('electron');
const { SceneStore } = require('./state');
const { MediaLibrary } = require('./media');
const { createApiServer } = require('./api');
const { createCalibrator } = require('./calib/runner');
const { createLensCalibrator, createUndistorter } = require('./calib/lenscal');
const { WorkspaceManager, EXTENSION } = require('./workspace');
const { createHtmlHost } = require('./html');
const { startPhoneServer } = require('./phone');
const { PhotoLibrary, createPhotoService } = require('./photos');

// ---------- options ----------
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  const env = process.env[`PM_${name.toUpperCase().replace(/-/g, '_')}`];
  return env !== undefined ? env : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`) || process.env[`PM_${name.toUpperCase()}`] === '1';

const OPTS = {
  host: arg('host', '127.0.0.1'),
  port: parseInt(arg('port', '7777'), 10),
  token: arg('token', null),
  dataDir: path.resolve(arg('data', path.join(app.getPath('userData'), 'data'))),
  display: arg('display', null),
  windowed: flag('windowed'),
  // Simulated webcam for testing calibration without hardware: renders the modeled scene lit by the
  // projector from a hidden "true" projector pose (current pose + PM_SIM_OFFSET).
  simCamera: flag('sim-camera'),
  // Phone camera over WebRTC (src/main/phone.js): HTTPS page on the LAN. 0 turns it off.
  phonePort: parseInt(arg('phone-port', '7778'), 10),
  phoneHost: arg('phone-host', null), // address shown to the phone, if the automatic choice is wrong
};
OPTS.project = path.resolve(arg('project', path.join(OPTS.dataDir, 'project.json')));
OPTS.mediaDir = path.resolve(arg('media', path.join(OPTS.dataDir, 'media')));

// WebRTC: offer real LAN addresses instead of mDNS names, so the phone can reach the app directly.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

// For testing without a camera: a synthetic Chromium test video instead of a real webcam.
if (flag('fake-webcam')) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

const store = new SceneStore(OPTS.project);
const media = new MediaLibrary(OPTS.mediaDir);
// 3D models (OBJ/STL/PLY/GLB) for mesh shapes live in the media folder too.
require('./calib/meshcast').setModelDir(OPTS.mediaDir);
// Reference photos (src/main/photos.js), e.g. a measuring tape held against a face.
const photoLibrary = new PhotoLibrary(path.join(OPTS.dataDir, 'photos'));
const workspace = new WorkspaceManager({ store, media, photos: photoLibrary, file: path.join(OPTS.dataDir, 'workspaces.json') });
let configWin = null;
let outputWin = null;
let html = null; // HTML source host (src/main/html.js)
let outputDisplayId = null;
let phoneServer = null;
let phoneError = null;

// ---------- renderer request/response ----------
let reqSeq = 0;
const pending = new Map();
function requestRenderer(win, channel, payload, timeoutMs = 10000) {
  if (!win || win.isDestroyed()) return Promise.reject(Object.assign(new Error('Window is not open'), { status: 503 }));
  const id = ++reqSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Object.assign(new Error(`Timed out waiting for ${channel}`), { status: 504 }));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    win.webContents.send('pm:request', { id, channel, payload });
  });
}
ipcMain.on('pm:response', (_e, { id, ok, result, error }) => {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  if (ok) p.resolve(result);
  else p.reject(Object.assign(new Error(error || 'Renderer error'), { status: 503 }));
});

function dataUrlToResult(dataUrl) {
  const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl || '');
  if (!m) throw Object.assign(new Error('Renderer returned no image'), { status: 503 });
  return { type: m[1], buffer: Buffer.from(m[2], 'base64') };
}

// ---------- displays ----------
// Monitors numbered 1, 2, 3 ... from left to right (then top to bottom). The F1-F3 hotkeys and the
// "Monitor N" labels use this order.
function orderedDisplays() {
  return screen.getAllDisplays().slice().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
}

function displays() {
  const primary = screen.getPrimaryDisplay().id;
  return orderedDisplays().map((d, i) => ({
    id: d.id,
    number: i + 1,
    label: `Monitor ${i + 1}${d.label ? ` (${d.label})` : ''}`,
    primary: d.id === primary,
    output: d.id === outputDisplayId,
    bounds: d.bounds,
    scaleFactor: d.scaleFactor,
    pixels: { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) },
  }));
}

function pickOutputDisplay() {
  const all = orderedDisplays();
  if (OPTS.display) {
    // --display accepts a monitor number (1, 2, 3 ...) or a display id from `pm displays`.
    const want = all.find((d) => String(d.id) === String(OPTS.display)) || all[parseInt(OPTS.display, 10) - 1];
    if (want) return want;
  }
  const primary = screen.getPrimaryDisplay();
  return all.find((d) => d.id !== primary.id) || null;
}

function waitFor(emitter, event, ms) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      emitter.removeListener(event, done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    emitter.once(event, done);
  });
}

function showOutputToast(text) {
  if (outputWin && !outputWin.isDestroyed()) outputWin.webContents.send('pm:toast', text);
}

// Serialize moves so quickly pressed hotkeys don't interleave fullscreen transitions.
let outputQueue = Promise.resolve();

/** Move the output window to a display and/or change fullscreen. displayId may be an id or { number }. */
function setOutput({ displayId, number, fullscreen } = {}) {
  if (!outputWin || outputWin.isDestroyed()) createOutputWindow();
  const all = orderedDisplays();
  let target = null;
  if (number !== undefined && number !== null) {
    target = all[parseInt(number, 10) - 1];
    if (!target) throw Object.assign(new Error(`There is no monitor ${number} (found ${all.length})`), { status: 404 });
  } else if (displayId !== undefined && displayId !== null && displayId !== '') {
    target = all.find((d) => String(d.id) === String(displayId));
    if (!target) throw Object.assign(new Error(`No display with id ${displayId}`), { status: 404 });
  }
  const wantFullscreen = fullscreen === undefined ? outputWin.isFullScreen() : !!fullscreen;
  const win = outputWin;

  outputQueue = outputQueue.then(async () => {
    if (win.isDestroyed()) return;
    if (target) {
      // Leave fullscreen first; moving a fullscreen window between monitors is unreliable on Windows.
      if (win.isFullScreen()) {
        const left = waitFor(win, 'leave-full-screen', 1000);
        win.setFullScreen(false);
        await left;
      }
      const b = target.bounds;
      if (wantFullscreen) win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
      else {
        const wa = target.workArea;
        win.setBounds({ x: wa.x + 40, y: wa.y + 40, width: Math.min(1280, wa.width - 80), height: Math.min(720, wa.height - 80) });
      }
      outputDisplayId = target.id;
    }
    if (win.isFullScreen() !== wantFullscreen) {
      const changed = waitFor(win, wantFullscreen ? 'enter-full-screen' : 'leave-full-screen', 1000);
      win.setFullScreen(wantFullscreen);
      await changed;
    }
    const n = orderedDisplays().findIndex((d) => d.id === outputDisplayId) + 1;
    showOutputToast(`Monitor ${n}${wantFullscreen ? ' · fullscreen' : ' · windowed'}`);
    broadcast('pm:displays', displays());
  });
  return { displayId: target ? target.id : outputDisplayId, fullscreen: wantFullscreen };
}

// Hotkeys work in both windows, so the projector can be moved without focusing it:
// F1/F2/F3 = move the output to monitor 1/2/3 (fullscreen), F11 = toggle fullscreen.
function handleHotkeys(win) {
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || input.control || input.alt || input.meta || input.shift) return;
    const m = /^F([1-3])$/.exec(input.key);
    try {
      if (m) {
        e.preventDefault();
        setOutput({ number: parseInt(m[1], 10), fullscreen: true });
      } else if (input.key === 'F11') {
        e.preventDefault();
        setOutput({ fullscreen: !(outputWin && !outputWin.isDestroyed() && outputWin.isFullScreen()) });
      }
    } catch (err) {
      showOutputToast(err.message);
      if (configWin && !configWin.isDestroyed()) configWin.webContents.send('pm:toast', err.message);
    }
  });
}

// ---------- workspaces (File menu) ----------
const WS_FILTERS = [
  { name: 'Projection mapping workspace', extensions: [EXTENSION] },
  { name: 'JSON (older pm save files)', extensions: ['json'] },
  { name: 'All files', extensions: ['*'] },
];

function windowTitle() {
  const st = workspace.status();
  return `${st.name}${st.dirty ? ' •' : ''} — Projection Mapping`;
}

function wsDefaultPath(name) {
  const dir = workspace.current ? path.dirname(workspace.current) : app.getPath('documents');
  return name ? path.join(dir, name) : dir;
}

function wsError(err) {
  if (configWin && !configWin.isDestroyed()) dialog.showMessageBox(configWin, { type: 'error', title: 'Workspace', message: err.message });
  else console.error(err);
  return { ok: false, error: err.message };
}

// Before replacing the scene: offer to save unsaved changes. Returns false if the user cancels.
async function confirmDiscard() {
  if (!workspace.dirty || !configWin || configWin.isDestroyed()) return true;
  const { response } = await dialog.showMessageBox(configWin, {
    type: 'question',
    title: 'Unsaved changes',
    message: `Save changes to "${workspace.status().name}"?`,
    detail: 'Your changes are kept in the app either way, but are not in the workspace file yet.',
    buttons: ['Save', "Don't save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
  });
  if (response === 2) return false;
  if (response === 0) return (await wsSave()).ok !== false;
  return true;
}

async function wsSaveAs() {
  const res = await dialog.showSaveDialog(configWin, {
    title: 'Save workspace as',
    defaultPath: wsDefaultPath(`${workspace.status().name}.${EXTENSION}`),
    filters: WS_FILTERS.slice(0, 1),
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  try {
    return { ok: true, ...workspace.save(res.filePath) };
  } catch (err) {
    return wsError(err);
  }
}

async function wsSave() {
  if (!workspace.current) return wsSaveAs();
  try {
    return { ok: true, ...workspace.save() };
  } catch (err) {
    return wsError(err);
  }
}

function reportOpen(r) {
  const notes = [...r.warnings];
  if (r.imported.length) notes.push(`Added to the media library: ${r.imported.join(', ')}`);
  if (notes.length && configWin && !configWin.isDestroyed()) {
    dialog.showMessageBox(configWin, { type: r.warnings.length ? 'warning' : 'info', title: 'Workspace opened', message: `Opened "${r.name}"`, detail: notes.join('\n') });
  }
}

async function wsOpen(file) {
  if (!(await confirmDiscard())) return { ok: false, canceled: true };
  if (!file) {
    const res = await dialog.showOpenDialog(configWin, { title: 'Open workspace', defaultPath: wsDefaultPath(), properties: ['openFile'], filters: WS_FILTERS });
    if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
    file = res.filePaths[0];
  }
  try {
    const { state, ...r } = workspace.open(file);
    reportOpen(r);
    return { ok: true, ...r };
  } catch (err) {
    return wsError(err);
  }
}

async function wsNew() {
  if (!(await confirmDiscard())) return { ok: false, canceled: true };
  const { state, ...r } = workspace.newWorkspace();
  return { ok: true, ...r };
}

const WS_COMMANDS = {
  new: () => wsNew(),
  open: (file) => wsOpen(file),
  save: () => wsSave(),
  saveAs: () => wsSaveAs(),
  clearRecent: () => ({ ok: true, ...workspace.clearRecent() }),
};

function buildMenu() {
  const recent = workspace.recent();
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '&File',
      submenu: [
        { label: 'New Workspace', accelerator: 'CmdOrCtrl+N', click: () => wsNew() },
        { label: 'Open Workspace…', accelerator: 'CmdOrCtrl+O', click: () => wsOpen() },
        {
          label: 'Open Recent',
          submenu: [
            ...(recent.length
              ? recent.map((r, i) => ({
                label: `${i < 9 ? `&${i + 1}  ` : ''}${r.name}`,
                sublabel: r.path,
                toolTip: r.path,
                enabled: r.exists,
                accelerator: i < 9 ? `CmdOrCtrl+Shift+${i + 1}` : undefined,
                click: () => wsOpen(r.path),
              }))
              : [{ label: 'No recent workspaces', enabled: false }]),
            { type: 'separator' },
            { label: 'Clear Recent', enabled: recent.length > 0, click: () => workspace.clearRecent() },
          ],
        },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => wsSave() },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => wsSaveAs() },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    // Undo/redo stay with the config window (Ctrl+Z / Ctrl+Shift+Z undo scene changes).
    { label: '&Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: '&View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

workspace.on('change', (st) => {
  buildMenu();
  if (configWin && !configWin.isDestroyed()) configWin.setTitle(windowTitle());
  broadcast('pm:workspace', st);
});

// ---------- windows ----------
const webPreferences = {
  preload: path.join(__dirname, '..', 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  backgroundThrottling: false,
};

/** Script errors of a window go to the terminal too, so they show up when testing headless. */
function logRendererErrors(win, name) {
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') console.error(`[${name}] ${e.message}${e.sourceId ? ` (${e.sourceId}:${e.lineNumber})` : ''}`);
  });
}

function createConfigWindow() {
  const wa = screen.getPrimaryDisplay().workArea;
  configWin = new BrowserWindow({
    x: wa.x + 40,
    y: wa.y + 40,
    width: Math.min(1500, wa.width - 80),
    height: Math.min(950, wa.height - 80),
    title: windowTitle(),
    backgroundColor: '#1b1d22',
    webPreferences,
  });
  configWin.loadFile(path.join(__dirname, '..', 'renderer', 'config', 'index.html'));
  logRendererErrors(configWin, 'config');
  configWin.webContents.on('did-finish-load', () => html && html.resetWindow('config'));
  // Keep our title (workspace name) instead of the page's <title>.
  configWin.on('page-title-updated', (e) => e.preventDefault());
  handleHotkeys(configWin);
  configWin.on('closed', () => {
    configWin = null;
    app.quit();
  });
}

function createOutputWindow() {
  const target = pickOutputDisplay();
  const onProjector = !!target && !OPTS.windowed;
  const b = (target || screen.getPrimaryDisplay()).bounds;
  outputDisplayId = (target || screen.getPrimaryDisplay()).id;
  outputWin = new BrowserWindow({
    x: onProjector ? b.x : b.x + 80,
    y: onProjector ? b.y : b.y + 80,
    width: onProjector ? b.width : 960,
    height: onProjector ? b.height : 540,
    title: 'Projection Mapping — Output',
    backgroundColor: '#000000',
    frame: !onProjector,
    fullscreen: onProjector,
    autoHideMenuBar: true,
    webPreferences,
  });
  outputWin.setMenuBarVisibility(false);
  outputWin.loadFile(path.join(__dirname, '..', 'renderer', 'output', 'index.html'));
  logRendererErrors(outputWin, 'output');
  // Restore the hand-toggled dot grid after the window (re)loads.
  outputWin.webContents.on('did-finish-load', () => {
    if (html) html.resetWindow('output');
    setTimeout(() => {
      if (store.get().settings.dots && !calibrator.running) showPattern(null).catch(() => { });
      if (drawing.items.length || drawing.mode === 'replace') setDrawing(drawing).catch(() => { });
    }, 800);
  });
  handleHotkeys(outputWin);
  // Keep track of the monitor if the window is dragged by hand.
  outputWin.on('moved', () => {
    if (outputWin) outputDisplayId = screen.getDisplayMatching(outputWin.getBounds()).id;
    broadcast('pm:displays', displays());
  });
  outputWin.on('closed', () => {
    outputWin = null;
  });
}

function broadcast(channel, payload) {
  for (const w of [configWin, outputWin]) if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
}

// ---------- calibration ----------
let patternSpec = null; // dot frame currently drawn over the output (null = the scene)
const sims = new Map(); // camera id -> simulation
const simExposure = new Map(); // camera id -> exposure factor (setExposure)
let simTruthProjector = null;

function simulation(id = 'main') {
  if (sims.has(id)) return sims.get(id);
  const { createSimulation } = require('./calib/sim');
  const { deepMerge } = require('./state');
  const st = store.get();
  if (!simTruthProjector) {
    const offset = JSON.parse(process.env.PM_SIM_OFFSET || '{"position":{"x":0.04,"y":0.05,"z":-0.05},"rotation":{"x":-2,"y":1.5,"z":0.8},"fov":-3,"lensShift":{"y":0.1}}');
    const add = (a, b) => (typeof a === 'number' ? a + (Number(b) || 0) : deepMerge(a, Object.fromEntries(Object.entries(b || {}).map(([k, v]) => [k, add(a[k], v)]))));
    const out = outputWin && !outputWin.isDestroyed() ? outputWin.getContentBounds() : { width: 1280, height: 720 };
    const sf = screen.getDisplayMatching(out).scaleFactor || 1;
    simTruthProjector = { ...add(st.projector, offset), width: Math.round(out.width * sf), height: Math.round(out.height * sf) };
    console.log('Simulated cameras. True projector:', JSON.stringify(simTruthProjector));
  }
  // Cameras look at the middle of the shapes: "main" up and to the right of the projector,
  // extra cameras higher and to the left (then further around).
  const c = st.shapes.length ? st.shapes.reduce((a, x) => ({ x: a.x + x.position.x / st.shapes.length, y: a.y + x.position.y / st.shapes.length, z: a.z + x.position.z / st.shapes.length }), { x: 0, y: 0, z: 0 }) : { x: 0, y: 0, z: 0 };
  const k = id === 'main' ? 0 : 1 + st.calibration.cameras.findIndex((x) => x.id === id);
  const presets = [{ x: 0.6, y: 0.75, z: 1.6 }, { x: -0.9, y: 1.2, z: 1.2 }, { x: 1.2, y: 1.3, z: 0.6 }, { x: -0.3, y: 1.6, z: 1.0 }];
  const off = presets[k % presets.length];
  const pos = (id === 'main' && JSON.parse(process.env.PM_SIM_CAMERA || 'null')) || { x: c.x + off.x, y: c.y + off.y, z: c.z + off.z };
  const d = { x: c.x - pos.x, y: c.y - pos.y, z: c.z - pos.z };
  const L = Math.hypot(d.x, d.y, d.z);
  const camera = { position: pos, rotation: { x: (Math.asin(d.y / L) * 180) / Math.PI, y: (Math.atan2(-d.x, -d.z) * 180) / Math.PI, z: 0 }, fov: 45, lensShift: { x: 0, y: 0 }, width: 960, height: 540 };
  // PM_SIM_SCENE: a JSON file with the "real" shapes the simulated camera sees (default: the model),
  // to test measuring and fitting shapes that are modeled wrong.
  const real = process.env.PM_SIM_SCENE ? { ...st, shapes: require('./state').normalizeState({ shapes: JSON.parse(fs.readFileSync(process.env.PM_SIM_SCENE, 'utf8')).shapes }).shapes } : st;
  // PM_SIM_ALBEDO: {"board": 0.04} makes shapes darker (default 0.8), to test dark surfaces.
  const albedo = JSON.parse(process.env.PM_SIM_ALBEDO || 'null') || undefined;
  const sim = { ...createSimulation({ state: real, projector: simTruthProjector, camera, albedo }), truth: { projector: simTruthProjector, camera } };
  sims.set(id, sim);
  return sim;
}

const WHITE = { width: 1, height: 1, background: '#ffffff', color: '#ffffff', radius: 0, points: [] };
function simFrame(id = 'main') {
  const s = simulation(id);
  const st = store.get();
  return s.render(patternSpec || (st.settings.blackout ? null : WHITE), { exposure: simExposure.get(id) || 1 });
}

// ---------- extra cameras: other webcams (incl. virtual ones like DroidCam / Iris) and URL streams ----------
function cameraSource(id) {
  if (!id || id === 'main') return { kind: 'main' };
  const cam = store.get().calibration.cameras.find((c) => c.id === id);
  if (!cam) throw Object.assign(new Error(`No camera "${id}"`), { status: 404 });
  return cam.source;
}

/** One JPEG from a URL: a snapshot URL (image/jpeg) or an MJPEG stream (multipart). */
async function fetchJpeg(url, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get('content-type') || '';
    if (!type.includes('multipart')) return Buffer.from(await res.arrayBuffer());
    // MJPEG: read until one complete JPEG (FFD8 ... FFD9). Skip the first one, which may be stale.
    const reader = res.body.getReader();
    let buf = Buffer.alloc(0);
    let skipped = false;
    for (; ;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('stream ended');
      buf = Buffer.concat([buf, Buffer.from(value)]);
      const start = buf.indexOf(Buffer.from([0xff, 0xd8]));
      const end = start >= 0 ? buf.indexOf(Buffer.from([0xff, 0xd9]), start + 2) : -1;
      if (end > 0) {
        if (!skipped) {
          skipped = true;
          buf = buf.subarray(end + 2);
          continue;
        }
        const jpeg = Buffer.from(buf.subarray(start, end + 2));
        ctrl.abort();
        return jpeg;
      }
      if (buf.length > 20e6) throw new Error('no JPEG found in stream');
    }
  } catch (err) {
    throw Object.assign(new Error(`Camera URL ${url}: ${err.name === 'AbortError' ? 'timed out' : err.message}`), { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

async function showPattern(spec) {
  patternSpec = spec;
  if (!spec && store.get().settings.dots) spec = patternSpec = await calibrator.dotsSpec();
  await requestRenderer(outputWin, 'calib:show', spec);
}

async function grabRaw({ maxWidth = 0, camera = 'main' } = {}) {
  if (OPTS.simCamera) return simFrame(camera);
  const src = cameraSource(camera);
  let f;
  if (src.kind === 'url') {
    // Decoded in the config window (reliable RGBA from any JPEG).
    f = await requestRenderer(configWin, 'image:decode', { bytes: await fetchJpeg(src.url), maxWidth });
  } else {
    f = await requestRenderer(configWin, 'webcam:raw', { maxWidth, deviceId: src.kind === 'device' ? src.deviceId : undefined });
  }
  return { width: f.width, height: f.height, data: new Uint8ClampedArray(f.data.buffer || f.data, f.data.byteOffset || 0, f.width * f.height * 4) };
}

// Frames of a camera with a calibrated lens (pm lens) are undistorted before anything measures them.
const undistort = createUndistorter((camera) => {
  try {
    return store.cameraCalibration(camera).lens || null;
  } catch {
    return null;
  }
});
const hasLens = (camera = 'main') => {
  try {
    return !!store.cameraCalibration(camera).lens;
  } catch {
    return false;
  }
};
async function grabFrame(opts = {}) {
  return undistort(await grabRaw(opts), opts.camera || 'main');
}

async function cameraSize(camera = 'main') {
  if (OPTS.simCamera) return { width: simulation(camera).width, height: simulation(camera).height };
  const src = cameraSource(camera);
  if (src.kind === 'main') return requestRenderer(configWin, 'webcam:size', {});
  const f = await grabRaw({ camera });
  return { width: f.width, height: f.height };
}

const calibrator = createCalibrator(store, {
  outputSize: () => requestRenderer(outputWin, 'calib:size', {}),
  showPattern,
  grabFrame,
  webcamSize: (camera) => cameraSize(camera),
  lockExposure: (lock) => (OPTS.simCamera ? Promise.resolve() : requestRenderer(configWin, 'webcam:lock', { lock })),
  // Raise the exposure (or gain) for dark surfaces; 1 = back to what it was. Main webcam only.
  setExposure: async (factor, camera = 'main') => {
    if (OPTS.simCamera) {
      simExposure.set(camera, factor);
      return { factor };
    }
    if (cameraSource(camera).kind !== 'main') return { factor: 1, reason: 'only the main webcam' };
    return requestRenderer(configWin, 'webcam:exposure', { factor });
  },
  // Meshes measured from a scan are saved as models in the media folder.
  saveModel: (name, buffer) => media.save(name, buffer, { overwrite: true }),
});

const lensCalibrator = createLensCalibrator(store, { grabRaw });

// Drawing overlay in projector image coordinates (pm overlay): { mode: 'over'|'replace', background, items }
let drawing = { mode: 'over', background: '#000000', items: [] };
const DRAW_TYPES = ['rect', 'line', 'grid', 'point', 'text'];
async function setDrawing(next) {
  drawing = next;
  await requestRenderer(outputWin, 'overlay:set', drawing);
  return drawing;
}
const overlayService = {
  get: () => drawing,
  /** body: { items: [...], mode, background, replace } (replace = drop existing items first) */
  async add(body = {}) {
    const items = [].concat(body.items || (body.type ? [body] : []));
    for (const it of items) {
      if (!DRAW_TYPES.includes(it.type)) throw Object.assign(new Error(`Item type must be one of ${DRAW_TYPES.join(', ')}`), { status: 400 });
    }
    return setDrawing({
      mode: body.mode === 'replace' || body.mode === 'over' ? body.mode : drawing.mode,
      background: body.background || drawing.background,
      items: [...(body.replace ? [] : drawing.items), ...items],
    });
  },
  clear: () => setDrawing({ mode: 'over', background: '#000000', items: [] }),
};

// Keep the hand-toggled dot grid (settings.dots) in sync with the scene.
let lastDotsKey = 'null';
store.on('change', (st) => {
  if (calibrator.running) return;
  const key = st.settings.dots ? JSON.stringify(st.calibration.dots) : 'null';
  if (key === lastDotsKey) return;
  lastDotsKey = key;
  showPattern(null).catch(() => { });
});

// ---------- services shared by IPC and the HTTP API ----------
function resizeImage(img, maxWidth) {
  const size = img.getSize();
  if (maxWidth > 0 && size.width > maxWidth) return img.resize({ width: maxWidth, quality: 'good' });
  return img;
}

const services = {
  store,
  media,
  workspace,
  displays,
  setOutput,
  async screenshot({ format = 'png', quality = 85, maxWidth = 0, crop = null } = {}) {
    if (!outputWin || outputWin.isDestroyed()) throw Object.assign(new Error('Output window is not open'), { status: 503 });
    // Ask the output renderer to draw a fresh frame from its canvas; this works even if the window is covered.
    let img;
    try {
      const dataUrl = await requestRenderer(outputWin, 'screenshot', {}, 5000);
      img = nativeImage.createFromDataURL(dataUrl);
    } catch {
      img = await outputWin.webContents.capturePage();
    }
    if (crop) img = img.crop({ x: Math.round(crop.x), y: Math.round(crop.y), width: Math.round(crop.width), height: Math.round(crop.height) });
    img = resizeImage(img, maxWidth);
    return format === 'jpeg' ? { type: 'image/jpeg', buffer: img.toJPEG(quality) } : { type: 'image/png', buffer: img.toPNG() };
  },
  async webcamFrame({ format = 'jpeg', quality = 85, maxWidth = 0, crop = null, diff = false, gain = 1, settle = 0, camera = 'main', raw = false } = {}) {
    if (settle > 0) await new Promise((r) => setTimeout(r, Math.min(5000, settle)));
    if (diff) {
      // Projection on minus projection off: only the projected light remains.
      if (calibrator.running) throw Object.assign(new Error('A calibration is running'), { status: 409 });
      const image = require('./calib/image');
      const wait = () => new Promise((r) => setTimeout(r, store.get().calibration.settleMs));
      const prev = patternSpec;
      await requestRenderer(outputWin, 'calib:show', { width: 1, height: 1, background: '#000000', color: '#000000', radius: 0, points: [] });
      patternSpec = { width: 1, height: 1, background: '#000000', color: '#000000', radius: 0, points: [] };
      await wait();
      const off = await grabFrame({ camera });
      patternSpec = prev;
      await requestRenderer(outputWin, 'calib:show', prev);
      await wait();
      const on = await grabFrame({ camera });
      const data = new Uint8ClampedArray(on.data.length);
      for (let i = 0; i < data.length; i += 4) {
        for (let k = 0; k < 3; k++) data[i + k] = (on.data[i + k] - off.data[i + k]) * gain;
        data[i + 3] = 255;
      }
      let f = { width: on.width, height: on.height, data };
      if (crop) f = image.crop(f, crop);
      f = image.resize(f, maxWidth);
      const png = image.encodePNG(f);
      return format === 'png' ? { type: 'image/png', buffer: png } : { type: 'image/jpeg', buffer: nativeImage.createFromBuffer(png).toJPEG(quality) };
    }
    if (OPTS.simCamera || (camera && camera !== 'main') || (hasLens(camera) && !raw)) {
      const image = require('./calib/image');
      let f = raw ? await grabRaw({ camera }) : await grabFrame({ camera });
      if (crop) f = image.crop(f, crop);
      f = image.resize(f, maxWidth);
      const png = image.encodePNG(f);
      return format === 'png' ? { type: 'image/png', buffer: png } : { type: 'image/jpeg', buffer: nativeImage.createFromBuffer(png).toJPEG(quality) };
    }
    const dataUrl = await requestRenderer(configWin, 'webcam:frame', { format, quality, maxWidth, crop });
    return dataUrlToResult(dataUrl);
  },
  calibrator,
  lens: lensCalibrator,
  outputSize: () => requestRenderer(outputWin, 'calib:size', {}),
  // Lock (or release) the main webcam's exposure, white balance and focus until changed again.
  lockWebcam: (lock) => requestRenderer(configWin, 'webcam:lock', { lock: !!lock, sticky: true }),
  overlay: overlayService,
  // HTML sources (live web pages on faces); created when the app is ready.
  get html() {
    if (!html) throw Object.assign(new Error('Not ready yet'), { status: 503 });
    return html;
  },
  simTruth: () => (OPTS.simCamera ? { ...simulation('main').truth, cameras: Object.fromEntries(['main', ...store.get().calibration.cameras.map((c) => c.id)].map((id) => [id, simulation(id).truth.camera])) } : null),
  cameraSize,
  async webcamDevicesAll() {
    return requestRenderer(configWin, 'webcam:devices', {});
  },
  webcamDevices: () => requestRenderer(configWin, 'webcam:devices', {}),
  async phone() {
    const status = await requestRenderer(configWin, 'phone:status', {}).catch(() => ({ connected: false }));
    return { enabled: !!phoneServer, urls: phoneServer ? phoneServer.urls : [], error: phoneError, ...status };
  },
  setWebcam: (opts) => requestRenderer(configWin, 'webcam:set', opts || {}),
  // Point the projector at a world position. Camera looks down -Z; rotation order YXZ.
  lookAt(target = {}) {
    const p = store.get().projector;
    const dx = (Number(target.x) || 0) - p.position.x;
    const dy = (Number(target.y) || 0) - p.position.y;
    const dz = (Number(target.z) || 0) - p.position.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-9) return p;
    const deg = (r) => Math.round(((r * 180) / Math.PI) * 1000) / 1000;
    const pitch = Math.asin(dy / len);
    const yaw = Math.atan2(-dx, -dz);
    return store.patchProjector({ rotation: { x: deg(pitch), y: deg(yaw), z: p.rotation.z } });
  },
};

services.photos = createPhotoService({
  store,
  library: photoLibrary,
  grab: async ({ camera }) => (await services.webcamFrame({ camera, format: 'jpeg', quality: 92 })).buffer,
  transform(buffer, { maxWidth = 0, crop = null, format = 'jpeg', quality = 88 } = {}) {
    let img = nativeImage.createFromBuffer(buffer);
    if (img.isEmpty()) throw Object.assign(new Error('Could not decode the photo'), { status: 500 });
    if (crop) img = img.crop({ x: Math.round(crop.x), y: Math.round(crop.y), width: Math.round(crop.width), height: Math.round(crop.height) });
    img = resizeImage(img, maxWidth);
    return format === 'png' ? { type: 'image/png', buffer: img.toPNG() } : { type: 'image/jpeg', buffer: img.toJPEG(quality) };
  },
});

// Methods the config window may call over IPC.
const STORE_METHODS = ['replace', 'patch', 'patchProjector', 'patchSettings', 'patchMapping', 'setWarp', 'addSurfaces', 'patchSurface', 'removeSurfaces', 'patchCalibration', 'batch', 'addGroup', 'patchGroup', 'removeGroup', 'setShapesGroup', 'addCamera', 'patchCamera', 'removeCamera', 'setHtml', 'removeHtml', 'patchPhoto', 'removePhotos', 'addShape', 'patchShape', 'reshapeShape', 'setFaces', 'removeShape', 'undo', 'redo'];

ipcMain.handle('pm:info', () => ({
  apiBase: `http://${OPTS.host === '0.0.0.0' ? '127.0.0.1' : OPTS.host}:${OPTS.port}`,
  project: OPTS.project,
  mediaDir: OPTS.mediaDir,
}));
ipcMain.handle('pm:state', () => store.get());
ipcMain.handle('pm:store', (_e, method, args) => {
  if (!STORE_METHODS.includes(method)) throw new Error(`Unknown method ${method}`);
  return store[method](...(args || []));
});
ipcMain.handle('pm:lookAt', (_e, target) => services.lookAt(target));
ipcMain.handle('pm:calibrate', async (_e, opts) => {
  try {
    return await calibrator.run(opts || {});
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('pm:calibration:points', (_e, opts) => calibrator.points(opts || {}));
ipcMain.handle('pm:calibration:landmarks', (_e, body) => calibrator.setLandmarks(body));
ipcMain.handle('pm:calibration:removeLandmarks', (_e, names, camera) => calibrator.removeLandmarks(names, camera));
// Frame of any camera as a JPEG data URL (for the config window's view of extra cameras).
ipcMain.handle('pm:camera:frame', async (_e, camera) => {
  const r = await services.webcamFrame({ camera, format: 'jpeg', quality: 80, maxWidth: 1280 });
  return `data:${r.type};base64,${r.buffer.toString('base64')}`;
});
ipcMain.handle('pm:phone:info', async () => {
  if (!phoneServer) return { enabled: false, urls: [], error: phoneError };
  let qr = null;
  try {
    qr = await require('qrcode').toDataURL(phoneServer.urls[0], { margin: 1, width: 240 });
  } catch { }
  return { enabled: true, urls: phoneServer.urls, qr };
});
ipcMain.handle('pm:media:list', () => media.list());
ipcMain.handle('pm:media:import', async () => {
  const res = await dialog.showOpenDialog(configWin, {
    title: 'Add images, GIFs or videos',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Media and 3D models', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'mp4', 'webm', 'mov', 'obj', 'stl', 'ply', 'glb'] }],
  });
  if (res.canceled) return [];
  const added = res.filePaths.map((f) => media.importFile(f));
  broadcast('pm:media', media.list());
  return added;
});
ipcMain.handle('pm:media:remove', (_e, name) => {
  const r = media.remove(name);
  broadcast('pm:media', media.list());
  return r;
});
ipcMain.handle('pm:displays', () => displays());
ipcMain.handle('pm:workspace', () => workspace.status());
ipcMain.handle('pm:workspace:command', (_e, cmd, arg) => {
  if (!WS_COMMANDS[cmd]) throw new Error(`Unknown workspace command ${cmd}`);
  return WS_COMMANDS[cmd](arg);
});
ipcMain.handle('pm:output', (_e, opts) => setOutput(opts));

store.on('change', (state) => {
  broadcast('pm:state', state);
  if (html) html.sync(state);
});
ipcMain.handle('pm:html:reload', (_e, id) => html && html.reload(id));
ipcMain.on('pm:html:ack', (e, id) => html && html.ack(e.sender, id));

// Keep the media list in the config window fresh when files are added through the API.
const origSave = media.save.bind(media);
media.save = (...a) => {
  const r = origSave(...a);
  setImmediate(() => broadcast('pm:media', media.list()));
  return r;
};

// ---------- app lifecycle ----------
app.whenReady().then(async () => {
  // Allow the webcam (getUserMedia) without a prompt.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');

  html = createHtmlHost({
    store,
    mediaDir: OPTS.mediaDir,
    cacheDir: path.join(OPTS.dataDir, 'html-cache'),
    apiPort: OPTS.port,
    windows: () => ({ output: outputWin, config: configWin }),
  });

  try {
    await createApiServer(services, { host: OPTS.host, port: OPTS.port, token: OPTS.token });
    console.log(`API listening on http://${OPTS.host}:${OPTS.port}/api`);
  } catch (err) {
    dialog.showErrorBox('Projection Mapping', `Could not start the API on port ${OPTS.port}: ${err.message}\nStart with --port <other port>.`);
  }
  if (OPTS.phonePort > 0) {
    try {
      phoneServer = await startPhoneServer({
        dataDir: OPTS.dataDir,
        port: OPTS.phonePort,
        publicHost: OPTS.phoneHost,
        onOffer: (offer) => requestRenderer(configWin, 'phone:offer', offer, 15000),
        onPhoto: (buffer, body) => {
          const p = services.photos.add(buffer, body);
          if (configWin && !configWin.isDestroyed()) configWin.webContents.send('pm:toast', `Photo ${p.id} from ${p.camera || 'the phone'}${p.linkedTo ? ` linked to ${p.linkedTo}` : ''}`);
          return p;
        },
        photoTargets: () => services.photos.targets(),
      });
      console.log(`Phone camera: open ${phoneServer.urls.join(' or ')} on the phone`);
    } catch (err) {
      phoneError = err.message;
      console.warn(`Phone camera server not started on port ${OPTS.phonePort}: ${err.message}`);
    }
  }
  console.log(`Project file: ${OPTS.project}`);
  console.log(`Media folder: ${OPTS.mediaDir}`);

  buildMenu();
  createConfigWindow();
  createOutputWindow();
  html.sync(store.get());

  const onDisplays = () => broadcast('pm:displays', displays());
  screen.on('display-added', onDisplays);
  screen.on('display-removed', onDisplays);
  screen.on('display-metrics-changed', onDisplays);
});

app.on('before-quit', () => {
  store.saveNow();
  if (html) html.dispose();
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.saveNow();
    app.quit();
  });
}
// Hidden HTML source windows don't keep the app alive.
app.on('window-all-closed', () => app.quit());
