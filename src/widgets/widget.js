// Runtime for prebuilt widgets (see catalog.js). Reads the widget and its options from the page
// address, loads <widget>.js, keeps the canvas at the page's size and runs the animation.
//
// A widget script calls PMWidget.define(id, { resize(env), frame(env) }):
//   env.ctx   2D context of the canvas    env.W, env.H  canvas size in pixels
//   env.S     min(W, H), the unit to size things by so they suit any face
//   env.o     options (catalog defaults + given values)
//   env.t     seconds since start         env.dt  seconds since the last frame (max 0.1)
//   env.clear()  fills the background (or clears it on a transparent page)
//   env.fade(a)  fades earlier frames toward the background by a (0..1), for trails
//   env.fit(text, size => font, maxW, maxH)  largest font size that fits
// resize runs first and whenever the page size or the options change.
//
// Options can also change live: window.postMessage({ options: { color: '#ff0000' } }).
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  const id = q.get('w') || 'clock';
  let given = {};
  try {
    given = JSON.parse(q.get('o') || '{}') || {};
  } catch {}
  const transparent = q.get('t') === '1';
  const W = globalThis.PMWidgets;
  const meta = W.get(id);

  const env = { ctx: null, W: 0, H: 0, S: 0, o: W.options(id, given), t: 0, dt: 0, transparent };
  env.clear = () => {
    const { ctx } = env;
    if (env.transparent) ctx.clearRect(0, 0, env.W, env.H);
    else {
      ctx.fillStyle = env.o.background || '#000000';
      ctx.fillRect(0, 0, env.W, env.H);
    }
  };
  // Fade what was drawn before toward the background (motion trails); 1 = clear.
  env.fade = (amount) => {
    const { ctx } = env;
    ctx.save();
    if (env.transparent) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = `rgba(0,0,0,${amount})`;
    } else ctx.fillStyle = env.rgba(env.o.background || '#000000', amount);
    ctx.fillRect(0, 0, env.W, env.H);
    ctx.restore();
  };
  // Small helpers shared by widgets.
  env.rand = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
  env.rgba = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };
  env.mix = (h1, h2, k) => {
    const a = parseInt(h1.slice(1), 16);
    const b = parseInt(h2.slice(1), 16);
    const c = [16, 8, 0].map((s) => Math.round(((a >> s) & 255) * (1 - k) + ((b >> s) & 255) * k));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  };

  // Largest font size (px) at which text fits in maxW x maxH; font(size) gives the CSS font.
  env.fit = (text, font, maxW, maxH) => {
    const ctx = env.ctx;
    ctx.font = font(100);
    const w = ctx.measureText(text).width || 1;
    return Math.max(1, Math.min(maxH, (100 * maxW) / w));
  };

  let def = null;
  let needResize = true;

  const api = {
    define(name, d) {
      if (name === id) def = d;
    },
    env,
  };
  globalThis.PMWidget = api;

  function size() {
    const c = document.getElementById('c');
    const w = Math.max(1, Math.round(window.innerWidth));
    const h = Math.max(1, Math.round(window.innerHeight));
    if (c.width !== w || c.height !== h || needResize) {
      c.width = w;
      c.height = h;
      env.W = w;
      env.H = h;
      env.S = Math.min(w, h);
      needResize = false;
      if (def && def.resize) def.resize(env);
    }
  }

  let start = 0;
  let last = 0;
  function loop(ms) {
    if (!start) start = last = ms;
    env.dt = Math.min(0.1, Math.max(0, (ms - last) / 1000));
    env.t = (ms - start) / 1000;
    last = ms;
    size();
    try {
      def.frame(env);
    } catch (err) {
      console.error(err);
    }
    requestAnimationFrame(loop);
  }

  window.addEventListener('resize', () => (needResize = true));
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (d && typeof d === 'object' && d.options && typeof d.options === 'object') {
      given = { ...given, ...d.options };
      env.o = W.options(id, given);
      needResize = true;
    }
  });

  function boot() {
    if (!meta) {
      document.body.style.cssText = 'color:#f66;font:24px sans-serif;padding:1em';
      document.body.textContent = `Unknown widget "${id}"`;
      return;
    }
    document.title = meta.name;
    env.ctx = document.getElementById('c').getContext('2d');
    const s = document.createElement('script');
    s.src = `${id}.js`;
    s.onload = () => {
      if (!def) return console.error(`${id}.js did not call PMWidget.define("${id}", ...)`);
      requestAnimationFrame(loop);
    };
    s.onerror = () => console.error(`Could not load ${id}.js`);
    document.head.appendChild(s);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
