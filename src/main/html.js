'use strict';
// HTML sources: web pages (a URL, an HTML file or inline markup) rendered live in hidden offscreen
// browser windows. Every painted frame is sent to the output and config windows, where it becomes
// the texture of the faces that show the source. One page per source, however many faces use it.
//
// Pages run sandboxed in their own session: no Node, no preload, no permissions (camera,
// microphone, notifications ...), no popups, and no access to the app's HTTP API (/media/ files
// are allowed). Sources that are not on screen stop painting; their scripts keep running.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { BrowserWindow, session } = require('electron');
const { htmlUsage, htmlPageSize, httpError } = require('./state');
const WIDGETS = require('../widgets/catalog');

// Prebuilt widgets (src/widgets): one page runs any of them, chosen by its address.
const WIDGET_PAGE = path.join(__dirname, '..', 'widgets', 'widget.html');

const CONSOLE_KEEP = 30;
// The config window's 3D preview gets fewer frames than the projector.
const PREVIEW_FPS = 10;
// Frames with a small changed area are sent as just that rectangle.
const PARTIAL_MAX = 0.5;

/**
 * host = createHtmlHost({ store, mediaDir, cacheDir, apiPort, windows: () => ({ output, config }) })
 */
function createHtmlHost({ store, mediaDir, cacheDir, apiPort, windows }) {
  const entries = new Map(); // id -> entry
  let used = {};

  // Width / height of the projector output, for the aspect of projector-space surfaces.
  function outputAspect() {
    const w = windows().output;
    if (!w || w.isDestroyed()) return 16 / 9;
    const [width, height] = w.getContentSize();
    return width > 0 && height > 0 ? width / height : 16 / 9;
  }

  /** The source as the page is run: widgets get the size of the face they are shown on. */
  function effective(spec, state = store.get()) {
    const size = htmlPageSize(state, spec, used[spec.id], outputAspect());
    return size ? { ...spec, ...size } : spec;
  }

  // ---------- session: sandbox for all HTML sources ----------
  const ses = session.fromPartition('persist:pm-html');
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  const LOCAL = new Set(['127.0.0.1', 'localhost', '[::1]', '0.0.0.0']);
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, cb) => {
    try {
      const u = new URL(details.url);
      const port = u.port || (u.protocol === 'https:' || u.protocol === 'wss:' ? '443' : '80');
      // Pages may load media files from the app, but never drive it.
      if (LOCAL.has(u.hostname) && port === String(apiPort) && !u.pathname.startsWith('/media/')) return cb({ cancel: true });
    } catch {}
    cb({});
  });

  // ---------- loading ----------
  function contentKey(spec) {
    return JSON.stringify([spec.kind, spec[spec.kind], spec.options, spec.transparent]);
  }

  function resolveFile(file) {
    if (!file) throw new Error('No file given');
    if (!/[\\/:]/.test(file)) {
      const p = path.join(mediaDir, file);
      if (fs.existsSync(p)) return p;
      throw new Error(`"${file}" is not in the media folder`);
    }
    if (!path.isAbsolute(file)) throw new Error(`File path must be absolute: ${file}`);
    if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
    return file;
  }

  // Inline markup is written to a file so pages of any size load, and so relative links
  // (e.g. <img src="logo.png">) resolve against the media folder through a <base> tag.
  function markupFile(spec) {
    fs.mkdirSync(cacheDir, { recursive: true });
    let html = spec.markup || '';
    if (!/<base\s/i.test(html)) {
      const base = `<base href="${pathToFileURL(mediaDir + path.sep).href}">`;
      html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + base) : /<html[^>]*>/i.test(html) ? html.replace(/<html[^>]*>/i, (m) => `${m}<head>${base}</head>`) : base + html;
    }
    if (!/<meta\s+charset/i.test(html)) html = `<meta charset="utf-8">${html}`;
    const file = path.join(cacheDir, `${spec.id}.html`);
    fs.writeFileSync(file, html);
    return file;
  }

  function load(e) {
    const s = e.spec;
    e.error = null;
    e.loaded = false;
    const wc = e.win.webContents;
    let p;
    try {
      if (s.kind === 'url') p = wc.loadURL(s.url);
      else if (s.kind === 'file') p = wc.loadFile(resolveFile(s.file));
      else if (s.kind === 'widget') {
        if (!WIDGETS.get(s.widget)) throw new Error(`Unknown widget "${s.widget}"`);
        p = wc.loadFile(WIDGET_PAGE, { query: { w: s.widget, o: JSON.stringify(s.options || {}), t: s.transparent ? '1' : '0' } });
      }
      else p = wc.loadFile(markupFile(s));
    } catch (err) {
      e.error = err.message;
      return;
    }
    p.catch((err) => {
      // ERR_ABORTED happens when a newer load replaced this one.
      if (!/ERR_ABORTED/.test(err.message)) e.error = err.message;
    });
  }

  function createWindow(e) {
    const s = e.spec;
    const win = new BrowserWindow({
      show: false,
      width: s.width,
      height: s.height,
      useContentSize: true,
      enableLargerThanScreen: true,
      frame: false,
      transparent: s.transparent,
      backgroundColor: s.transparent ? '#00000000' : '#ffffff',
      webPreferences: {
        offscreen: { deviceScaleFactor: 1 },
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        session: ses,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        spellcheck: false,
      },
    });
    e.win = win;
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-attach-webview', (ev) => ev.preventDefault());
    wc.setFrameRate(s.fps);
    wc.setAudioMuted(!s.audio);
    wc.on('paint', (_ev, dirty, image) => onPaint(e, dirty, image));
    wc.on('did-finish-load', () => {
      e.loaded = true;
      e.title = wc.getTitle();
      wc.setZoomFactor(e.spec.zoom);
      // Re-deliver what was pushed before the (re)load.
      for (const [selector, html] of e.contents) setContent(e, selector, html).catch(() => {});
      if (e.lastMessage !== undefined) postMessage(e, e.lastMessage).catch(() => {});
    });
    wc.on('did-fail-load', (_ev, code, desc, url, isMainFrame) => {
      if (isMainFrame && code !== -3) e.error = `${desc} (${code}) loading ${url}`;
    });
    wc.on('render-process-gone', (_ev, d) => {
      e.error = `Page crashed (${d.reason}); reload with pm html reload ${e.id}`;
    });
    wc.on('console-message', (ev) => {
      const level = ev.level ?? 'info';
      e.console.push({ level, message: String(ev.message).slice(0, 500), source: ev.sourceId ? `${path.basename(ev.sourceId)}:${ev.lineNumber}` : '' });
      if (e.console.length > CONSOLE_KEEP) e.console.shift();
    });
    load(e);
  }

  function destroy(e) {
    if (e.win && !e.win.isDestroyed()) e.win.destroy();
    e.win = null;
  }

  // ---------- frames to the renderer windows ----------
  // Each window acknowledges a frame once it has taken it; until then only the newest frame
  // waits (frames are never queued up).
  const targets = () => {
    const w = windows();
    return [
      { key: 'output', win: w.output, minMs: 0 },
      { key: 'config', win: w.config, minMs: 1000 / PREVIEW_FPS },
    ].filter((t) => t.win && !t.win.isDestroyed());
  };

  function onPaint(e, dirty, image) {
    if (image.isEmpty()) return;
    const now = Date.now();
    e.frames++;
    e.fpsTimes.push(now);
    while (e.fpsTimes.length && now - e.fpsTimes[0] > 2000) e.fpsTimes.shift();
    e.image = image;
    e.version++;
    const size = image.getSize();
    // Union of the areas changed since each window last got a frame.
    for (const t of targets()) {
      const st = e.sent[t.key] || (e.sent[t.key] = { inflight: false, version: 0, dirty: null, last: 0, timer: null });
      st.dirty = st.dirty ? union(st.dirty, dirty) : dirty;
      if (st.version === 0) st.full = true;
      if (size.width !== e.size.width || size.height !== e.size.height) st.full = true;
      pump(e, t);
    }
    e.size = size;
  }

  function union(a, b) {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
  }

  function pump(e, t) {
    const st = e.sent[t.key];
    if (!st || st.inflight || !e.image || st.version === e.version) return;
    const wait = st.last + t.minMs - Date.now();
    if (wait > 0) {
      if (!st.timer) st.timer = setTimeout(() => ((st.timer = null), pump(e, t)), wait);
      return;
    }
    const { width, height } = e.image.getSize();
    let rect = { x: 0, y: 0, width, height };
    const d = st.dirty;
    if (!st.full && d && d.width * d.height < width * height * PARTIAL_MAX) {
      const x = Math.max(0, Math.floor(d.x));
      const y = Math.max(0, Math.floor(d.y));
      rect = { x, y, width: Math.min(width - x, Math.ceil(d.width)), height: Math.min(height - y, Math.ceil(d.height)) };
      if (rect.width <= 0 || rect.height <= 0) rect = { x: 0, y: 0, width, height };
    }
    const full = rect.width === width && rect.height === height;
    const data = full ? e.image.toBitmap() : e.image.crop(rect).toBitmap();
    st.inflight = true;
    st.version = e.version;
    st.dirty = null;
    st.full = false;
    st.last = Date.now();
    clearTimeout(st.ackTimer);
    st.ackTimer = setTimeout(() => ((st.inflight = false), pump(e, t)), 1000); // window busy or reloading
    t.win.webContents.send('pm:html:frame', { id: e.id, width, height, rect: full ? null : rect, data });
  }

  function ack(sender, id) {
    const e = entries.get(id);
    if (!e) return;
    for (const t of targets()) {
      if (t.win.webContents !== sender) continue;
      const st = e.sent[t.key];
      if (!st) continue;
      st.inflight = false;
      clearTimeout(st.ackTimer);
      pump(e, t);
    }
  }

  /** A renderer window (re)loaded: it has no frames, so send full ones again. */
  function resetWindow(key) {
    for (const e of entries.values()) {
      const st = e.sent[key];
      if (st) {
        clearTimeout(st.ackTimer);
        clearTimeout(st.timer);
      }
      delete e.sent[key];
      if (e.painting && e.win && !e.win.isDestroyed()) e.win.webContents.invalidate();
    }
  }

  // ---------- keep windows in step with the scene ----------
  function setPainting(e, on) {
    if (!e.win || e.win.isDestroyed() || e.painting === on) return;
    e.painting = on;
    if (on) {
      e.win.webContents.startPainting();
      e.win.webContents.invalidate();
    } else e.win.webContents.stopPainting();
  }

  function sync(state) {
    used = htmlUsage(state);
    const ids = new Set(state.html.map((s) => s.id));
    for (const [id, e] of entries) {
      if (!ids.has(id)) {
        destroy(e);
        entries.delete(id);
      }
    }
    for (const stored of state.html) {
      const spec = effective(stored, state);
      let e = entries.get(spec.id);
      const isUsed = !!used[spec.id];
      if (!e) {
        // Pages start when they are first shown, then keep running.
        if (!isUsed) continue;
        e = { id: spec.id, spec, win: null, painting: true, image: null, size: { width: 0, height: 0 }, version: 0, sent: {}, frames: 0, fpsTimes: [], console: [], contents: new Map(), lastMessage: undefined, error: null, loaded: false, created: Date.now() };
        entries.set(spec.id, e);
        createWindow(e);
        continue;
      }
      const old = e.spec;
      e.spec = spec;
      if (!e.win || e.win.isDestroyed() || old.transparent !== spec.transparent) {
        destroy(e);
        e.painting = true;
        createWindow(e);
      } else {
        const wc = e.win.webContents;
        if (old.width !== spec.width || old.height !== spec.height) e.win.setContentSize(spec.width, spec.height);
        if (old.fps !== spec.fps) wc.setFrameRate(spec.fps);
        if (old.zoom !== spec.zoom) wc.setZoomFactor(spec.zoom);
        if (old.audio !== spec.audio) wc.setAudioMuted(!spec.audio);
        if (contentKey(old) !== contentKey(spec)) {
          e.contents.clear();
          e.lastMessage = undefined;
          load(e);
        }
      }
      setPainting(e, isUsed);
    }
  }

  // ---------- API helpers ----------
  function entry(id, { start = true } = {}) {
    const spec = effective(store.getHtml(id)); // 404 if unknown
    let e = entries.get(id);
    if (!e && start) {
      e = { id, spec, win: null, painting: false, image: null, size: { width: 0, height: 0 }, version: 0, sent: {}, frames: 0, fpsTimes: [], console: [], contents: new Map(), lastMessage: undefined, error: null, loaded: false, created: Date.now() };
      entries.set(id, e);
      createWindow(e);
      e.painting = true;
      setPainting(e, false);
    }
    return e;
  }

  function whenLoaded(e, ms = 10000) {
    if (e.loaded) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const wc = e.win.webContents;
      const done = () => {
        clearTimeout(timer);
        wc.removeListener('did-finish-load', done);
        resolve();
      };
      const timer = setTimeout(() => {
        wc.removeListener('did-finish-load', done);
        reject(httpError(504, `Page "${e.id}" did not finish loading${e.error ? `: ${e.error}` : ''}`));
      }, ms);
      wc.on('did-finish-load', done);
    });
  }

  async function run(e, code, ms = 5000) {
    await whenLoaded(e);
    let timer;
    const timeout = new Promise((_, reject) => (timer = setTimeout(() => reject(httpError(504, 'Script did not finish within 5 s')), ms)));
    try {
      return await Promise.race([e.win.webContents.executeJavaScript(code, true), timeout]);
    } catch (err) {
      throw err.status ? err : httpError(400, `Script error: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  function postMessage(e, data) {
    return run(e, `window.dispatchEvent(new MessageEvent('message', { data: ${JSON.stringify(data)}, origin: 'projection-mapping' })); true`);
  }

  function setContent(e, selector, html) {
    return run(
      e,
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.innerHTML = ${JSON.stringify(html)}; return true; })()`
    );
  }

  function status(id) {
    const spec = effective(store.getHtml(id));
    const e = entries.get(id);
    const content = spec[spec.kind];
    const { [spec.kind]: _c, ...rest } = spec;
    return {
      ...rest,
      [spec.kind]: spec.kind === 'markup' && content.length > 200 ? `${content.slice(0, 200)}… (${content.length} chars)` : content,
      on: used[id] || [],
      running: !!(e && e.win && !e.win.isDestroyed()),
      painting: !!(e && e.painting),
      loaded: !!(e && e.loaded),
      title: e && e.win && !e.win.isDestroyed() ? e.win.webContents.getTitle() : '',
      pageUrl: e && e.win && !e.win.isDestroyed() ? e.win.webContents.getURL() : '',
      paintFps: e ? Math.round((e.fpsTimes.length / 2) * 10) / 10 : 0, // frames painted per second (static pages paint only on change)
      frames: e ? e.frames : 0,
      frameSize: e && e.image ? e.image.getSize() : null,
      error: e ? e.error : null,
      console: e ? e.console.slice(-10) : [],
    };
  }

  /** Current frame as a NativeImage. Paints once if the page is paused. */
  async function frame(id) {
    const e = entry(id);
    await whenLoaded(e).catch(() => {});
    if (e.painting && e.image) return e.image;
    const wc = e.win.webContents;
    const wasPainting = e.painting;
    const got = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(e.image), 3000);
      wc.once('paint', (_ev, _d, image) => {
        clearTimeout(timer);
        resolve(image);
      });
    });
    if (!wasPainting) wc.startPainting();
    wc.invalidate();
    const img = await got;
    if (!wasPainting) wc.stopPainting();
    if (!img) throw httpError(503, `Page "${id}" has not painted yet${e.error ? `: ${e.error}` : ''}`);
    return img;
  }

  // Input in page pixels (x, y) or as fractions of the page (u, v from the top left).
  function point(e, b) {
    const s = e.spec;
    const x = b.u !== undefined ? Number(b.u) * s.width : Number(b.x);
    const y = b.v !== undefined ? Number(b.v) * s.height : Number(b.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw httpError(400, 'Give x and y (page pixels) or u and v (0..1)');
    return { x: Math.round(x), y: Math.round(y) };
  }

  async function input(id, b = {}) {
    const e = entry(id);
    await whenLoaded(e);
    const wc = e.win.webContents;
    const button = ['left', 'middle', 'right'].includes(b.button) ? b.button : 'left';
    switch (b.type) {
      case 'move':
        wc.sendInputEvent({ type: 'mouseMove', ...point(e, b) });
        break;
      case 'click':
      case 'down':
      case 'up': {
        const p = point(e, b);
        wc.sendInputEvent({ type: 'mouseMove', ...p });
        if (b.type !== 'up') wc.sendInputEvent({ type: 'mouseDown', ...p, button, clickCount: 1 });
        if (b.type !== 'down') wc.sendInputEvent({ type: 'mouseUp', ...p, button, clickCount: 1 });
        break;
      }
      case 'scroll': {
        const p = b.x !== undefined || b.u !== undefined ? point(e, b) : { x: Math.round(e.spec.width / 2), y: Math.round(e.spec.height / 2) };
        wc.sendInputEvent({ type: 'mouseWheel', ...p, deltaX: -(Number(b.dx) || 0), deltaY: -(Number(b.dy) || 0), canScroll: true });
        break;
      }
      case 'key': {
        const key = String(b.key || '');
        if (!key) throw httpError(400, 'key needs { "key": "Enter" } (Electron accelerator key names)');
        wc.sendInputEvent({ type: 'keyDown', keyCode: key });
        if (key.length === 1) wc.sendInputEvent({ type: 'char', keyCode: key });
        wc.sendInputEvent({ type: 'keyUp', keyCode: key });
        break;
      }
      case 'type':
        await wc.insertText(String(b.text ?? ''));
        break;
      default:
        throw httpError(400, 'type must be move, click, down, up, scroll, key or type');
    }
    return { ok: true };
  }

  return {
    sync,
    ack,
    resetWindow,
    status,
    list: () => store.get().html.map((s) => status(s.id)),
    frame,
    input,
    async message(id, data) {
      const e = entry(id);
      e.lastMessage = data;
      await postMessage(e, data);
      return { ok: true, delivered: true };
    },
    async eval(id, code) {
      if (typeof code !== 'string' || !code) throw httpError(400, 'Send { "code": "<JavaScript>" }');
      const result = await run(entry(id), code);
      return { result: result === undefined ? null : result };
    },
    async content(id, { html, selector = 'body' } = {}) {
      if (typeof html !== 'string') throw httpError(400, 'Send { "html": "<markup>", "selector": "body" }');
      const e = entry(id);
      e.contents.set(selector, html);
      const found = await setContent(e, selector, html);
      if (!found) throw httpError(404, `No element matches "${selector}" in page "${id}"`);
      return { ok: true };
    },
    reload(id) {
      const e = entry(id);
      e.contents.clear();
      e.lastMessage = undefined;
      load(e);
      return { ok: true };
    },
    dispose() {
      for (const e of entries.values()) destroy(e);
      entries.clear();
    },
  };
}

module.exports = { createHtmlHost };
