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
//   env.lights   palette(name), level(mode, i, n, bulb, t, speed), bulb(x, y, r, angle, color, k)
//   env.edgeFrame(edge)  { L, T, apply() } coordinates along an edge, for strips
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

  // Light bulbs shared by the fairy light widgets.
  const PALETTES = {
    multi: ['#ff3030', '#ffd030', '#30a0ff', '#40ff70', '#ff50e0'],
    warm: ['#ffd9a0'],
    cold: ['#dff0ff'],
    redgreen: ['#ff2a2a', '#2aff5a'],
    gold: ['#ffc040', '#ffdf80'],
    blue: ['#4a8cff', '#bcd8ff'],
  };
  env.lights = {
    palette: (name) => PALETTES[name] || PALETTES.multi,
    /** Brightness 0..1 of bulb i of n. b: { p, s } random phase and rate of the bulb. */
    level(mode, i, n, b, t, speed) {
      if (mode === 'steady') return 1;
      if (mode === 'chase') return 0.15 + 0.85 * Math.pow(Math.max(0, Math.sin((i / Math.max(1, n)) * Math.PI * 2 * Math.max(1, n / 8) - t * 4 * speed)), 2);
      if (mode === 'fade') return 0.2 + 0.8 * (0.5 + 0.5 * Math.sin(t * 1.2 * speed + (i % 2) * Math.PI));
      return 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(t * b.s * 2 * speed + b.p), 3); // twinkle
    },
    /** A bulb hanging from its socket at (x, y) on the wire, pointing along angle ang (0 = down). */
    bulb(x, y, r, ang, col, k) {
      const { ctx } = env;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      ctx.fillStyle = '#1e2a1e';
      ctx.fillRect(-r * 0.35, -r * 1.1, r * 0.7, r * 0.7);
      ctx.globalCompositeOperation = 'lighter';
      const grad = ctx.createRadialGradient(0, r * 0.3, 0, 0, r * 0.3, r * 5);
      grad.addColorStop(0, env.rgba(col, 0.55 * k));
      grad.addColorStop(1, env.rgba(col, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(-r * 5, -r * 4.7, r * 10, r * 10);
      ctx.globalCompositeOperation = 'source-over';
      const g2 = ctx.createRadialGradient(-r * 0.2, r * 0.1, r * 0.05, 0, r * 0.3, r * 0.9);
      g2.addColorStop(0, env.mix(col, '#ffffff', 0.3 + 0.6 * k));
      g2.addColorStop(1, env.mix(col, '#000000', 0.75 - 0.45 * k));
      ctx.fillStyle = g2;
      ctx.beginPath();
      ctx.ellipse(0, r * 0.25, r * 0.55, r * 0.85, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    },
  };

  /**
   * Coordinates along one edge of the page, for strips: x runs along the edge (0..L), y away from
   * it into the page (0..T). edge: top, bottom, left, right, or auto (top on wide pages, left on
   * tall ones). env.ctx.save(); f.apply(); ... draw in edge coordinates ...; env.ctx.restore().
   */
  env.edgeFrame = (edge) => {
    const { W: w, H: h, ctx } = env;
    if (edge === 'auto' || !edge) edge = w >= h ? 'top' : 'left';
    const along = edge === 'top' || edge === 'bottom';
    const apply = {
      top: () => {},
      bottom: () => (ctx.translate(w, h), ctx.rotate(Math.PI)),
      left: () => (ctx.translate(0, h), ctx.rotate(-Math.PI / 2)),
      right: () => (ctx.translate(w, 0), ctx.rotate(Math.PI / 2)),
    }[edge] || (() => {});
    return { edge, L: along ? w : h, T: along ? h : w, apply };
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
