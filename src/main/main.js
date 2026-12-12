'use strict';
// Electron main process: owns the scene state, the two windows and the HTTP API.

const path = require('path');
const { app, BrowserWindow, ipcMain, screen, session, dialog, nativeImage } = require('electron');
const { SceneStore } = require('./state');
const { MediaLibrary } = require('./media');
const { createApiServer } = require('./api');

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
};
OPTS.project = path.resolve(arg('project', path.join(OPTS.dataDir, 'project.json')));
OPTS.mediaDir = path.resolve(arg('media', path.join(OPTS.dataDir, 'media')));

// For testing without a camera: a synthetic Chromium test video instead of a real webcam.
if (flag('fake-webcam')) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

const store = new SceneStore(OPTS.project);
const media = new MediaLibrary(OPTS.mediaDir);
let configWin = null;
let outputWin = null;
let outputDisplayId = null;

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

// ---------- windows ----------
const webPreferences = {
  preload: path.join(__dirname, '..', 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  backgroundThrottling: false,
};

function createConfigWindow() {
  const wa = screen.getPrimaryDisplay().workArea;
  configWin = new BrowserWindow({
    x: wa.x + 40,
    y: wa.y + 40,
    width: Math.min(1500, wa.width - 80),
    height: Math.min(950, wa.height - 80),
    title: 'Projection Mapping — Config',
    backgroundColor: '#1b1d22',
    webPreferences,
  });
  configWin.loadFile(path.join(__dirname, '..', 'renderer', 'config', 'index.html'));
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

// ---------- services shared by IPC and the HTTP API ----------
function resizeImage(img, maxWidth) {
  const size = img.getSize();
  if (maxWidth > 0 && size.width > maxWidth) return img.resize({ width: maxWidth, quality: 'good' });
  return img;
}

const services = {
  store,
  media,
  displays,
  setOutput,
  async screenshot({ format = 'png', quality = 85, maxWidth = 0 } = {}) {
    if (!outputWin || outputWin.isDestroyed()) throw Object.assign(new Error('Output window is not open'), { status: 503 });
    // Ask the output renderer to draw a fresh frame from its canvas; this works even if the window is covered.
    let img;
    try {
      const dataUrl = await requestRenderer(outputWin, 'screenshot', {}, 5000);
      img = nativeImage.createFromDataURL(dataUrl);
    } catch {
      img = await outputWin.webContents.capturePage();
    }
    img = resizeImage(img, maxWidth);
    return format === 'jpeg' ? { type: 'image/jpeg', buffer: img.toJPEG(quality) } : { type: 'image/png', buffer: img.toPNG() };
  },
  async webcamFrame({ format = 'jpeg', quality = 85, maxWidth = 0 } = {}) {
    const dataUrl = await requestRenderer(configWin, 'webcam:frame', { format, quality, maxWidth });
    return dataUrlToResult(dataUrl);
  },
  webcamDevices: () => requestRenderer(configWin, 'webcam:devices', {}),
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

// Methods the config window may call over IPC.
const STORE_METHODS = ['replace', 'patch', 'patchProjector', 'patchSettings', 'addShape', 'patchShape', 'setFaces', 'removeShape', 'undo', 'redo'];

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
ipcMain.handle('pm:media:list', () => media.list());
ipcMain.handle('pm:media:import', async () => {
  const res = await dialog.showOpenDialog(configWin, {
    title: 'Add images, GIFs or videos',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Media', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'mp4', 'webm', 'mov'] }],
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
ipcMain.handle('pm:output', (_e, opts) => setOutput(opts));

store.on('change', (state) => broadcast('pm:state', state));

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

  try {
    await createApiServer(services, { host: OPTS.host, port: OPTS.port, token: OPTS.token });
    console.log(`API listening on http://${OPTS.host}:${OPTS.port}/api`);
  } catch (err) {
    dialog.showErrorBox('Projection Mapping', `Could not start the API on port ${OPTS.port}: ${err.message}\nStart with --port <other port>.`);
  }
  console.log(`Project file: ${OPTS.project}`);
  console.log(`Media folder: ${OPTS.mediaDir}`);

  createConfigWindow();
  createOutputWindow();

  const onDisplays = () => broadcast('pm:displays', displays());
  screen.on('display-added', onDisplays);
  screen.on('display-removed', onDisplays);
  screen.on('display-metrics-changed', onDisplays);
});

app.on('before-quit', () => store.saveNow());
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.saveNow();
    app.quit();
  });
}
app.on('window-all-closed', () => app.quit());
