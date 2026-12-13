// Christmas tree: tiers of fir with a garland of twinkling lights, baubles and a shining star.
(function () {
  const LIGHTS = {
    multi: ['#ff3b3b', '#ffd23b', '#3bb0ff', '#53ff7a', '#ff6af0', '#ff9a3b'],
    warm: ['#ffd9a0', '#ffc878'],
    cold: ['#e8f4ff', '#cfe6ff'],
    gold: ['#ffcc4d', '#ffb52e'],
  };
  let T = null; // geometry
  let body = null; // pre-drawn tree
  let lights = [];
  let flakes = [];

  // Half width of the tree at height fraction v (0 = top, 1 = bottom of the branches).
  const halfAt = (v) => T.w / 2 * (0.12 + 0.88 * v) * (0.82 + 0.18 * Math.abs(Math.sin(v * Math.PI * 2.0 + 0.3)));

  function drawBody(e) {
    const c = document.createElement('canvas');
    c.width = e.W;
    c.height = e.H;
    const g = c.getContext('2d');
    const { cx, top, h, trunkH } = T;
    // Trunk and pot
    g.fillStyle = '#4a2a14';
    g.fillRect(cx - T.w * 0.06, top + h - trunkH * 0.2, T.w * 0.12, trunkH);
    g.fillStyle = '#7a1420';
    g.beginPath();
    g.moveTo(cx - T.w * 0.16, top + h + trunkH * 0.55);
    g.lineTo(cx + T.w * 0.16, top + h + trunkH * 0.55);
    g.lineTo(cx + T.w * 0.12, top + h + trunkH * 1.25);
    g.lineTo(cx - T.w * 0.12, top + h + trunkH * 1.25);
    g.fill();
    // Tiers: overlapping triangles with a wavy lower edge, darker at the back.
    const tiers = 4;
    for (let i = 0; i < tiers; i++) {
      const v0 = (i / tiers) * 0.8;
      const v1 = (i + 1) / tiers;
      const y0 = top + v0 * h;
      const y1 = top + v1 * h;
      const hw = (T.w / 2) * (0.35 + 0.65 * v1);
      const grad = g.createLinearGradient(cx - hw, 0, cx + hw, 0);
      grad.addColorStop(0, e.mix(e.o.color, '#000000', 0.45));
      grad.addColorStop(0.5, e.o.color);
      grad.addColorStop(1, e.mix(e.o.color, '#000000', 0.55));
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(cx, y0);
      g.quadraticCurveTo(cx + hw * 0.5, y0 + (y1 - y0) * 0.55, cx + hw, y1);
      const bumps = 5 + i;
      for (let k = bumps; k >= 0; k--) {
        const x = cx - hw + (2 * hw * k) / bumps;
        g.quadraticCurveTo(x + hw / bumps, y1 + (y1 - y0) * 0.08, x, y1);
      }
      g.quadraticCurveTo(cx - hw * 0.5, y0 + (y1 - y0) * 0.55, cx, y0);
      g.fill();
      // Needle texture
      g.strokeStyle = e.mix(e.o.color, '#ffffff', 0.15);
      g.globalAlpha = 0.25;
      g.lineWidth = Math.max(1, e.S * 0.002);
      for (let k = 0; k < 80 + i * 30; k++) {
        const v = Math.random();
        const y = y0 + v * (y1 - y0);
        const x = cx + (Math.random() - 0.5) * 2 * hw * (y - y0) / (y1 - y0) * 0.95;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + (x > cx ? 1 : -1) * e.S * 0.015, y + e.S * 0.01);
        g.stroke();
      }
      g.globalAlpha = 1;
    }
    if (e.o.baubles) {
      const cols = ['#d61f2c', '#e8b730', '#2f6fd6', '#c0c0c8', '#a02cc0'];
      for (let k = 0; k < 16; k++) {
        const v = 0.2 + Math.random() * 0.75;
        const y = top + v * h;
        const x = cx + (Math.random() - 0.5) * 1.5 * (T.w / 2) * (0.35 + 0.65 * v);
        const r = T.w * 0.035;
        const col = cols[k % cols.length];
        const grad = g.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
        grad.addColorStop(0, '#ffffff');
        grad.addColorStop(0.25, col);
        grad.addColorStop(1, e.mix(col, '#000000', 0.6));
        g.fillStyle = grad;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      }
    }
    return c;
  }

  function star(e, x, y, r, t) {
    const { ctx } = e;
    ctx.globalCompositeOperation = 'lighter';
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 4);
    glow.addColorStop(0, `rgba(255,220,120,${0.45 + 0.15 * Math.sin(t * 2)})`);
    glow.addColorStop(1, 'rgba(255,200,80,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(x - r * 4, y - r * 4, r * 8, r * 8);
    // Rays
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(t * 0.2);
    ctx.strokeStyle = 'rgba(255,230,150,0.35)';
    ctx.lineWidth = Math.max(1, r * 0.06);
    for (let i = 0; i < 12; i++) {
      ctx.rotate(Math.PI / 6);
      ctx.beginPath();
      ctx.moveTo(0, r * 1.2);
      ctx.lineTo(0, r * (2.2 + (i % 2) * 1.2));
      ctx.stroke();
    }
    ctx.restore();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#ffd84a';
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rr = i % 2 ? r * 0.45 : r;
      ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.fill();
  }

  PMWidget.define('tree', {
    resize(e) {
      const { W: w, H: h } = e;
      const total = Math.min(h * 0.92, (w * 0.92) / 0.68);
      const treeH = total * 0.8;
      T = { cx: w / 2, top: (h - total) / 2 + total * 0.1, h: treeH, w: treeH * 0.75, trunkH: total * 0.08 };
      body = drawBody(e);
      // Lights along a garland that winds down the tree.
      lights = [];
      const palette = LIGHTS[e.o.lights] || LIGHTS.multi;
      const turns = 5;
      const n = 70;
      for (let i = 0; i < n; i++) {
        const v = 0.08 + (i / n) * 0.9;
        const a = v * turns * Math.PI * 2;
        const front = Math.cos(a);
        if (front < -0.3) continue; // behind the tree
        const hw = (T.w / 2) * (0.25 + 0.75 * v) * 0.92;
        lights.push({ x: T.cx + Math.sin(a) * hw, y: T.top + v * T.h + front * T.h * 0.015, col: palette[i % palette.length], p: Math.random() * 10, s: 0.6 + Math.random() * 1.6 });
      }
      flakes = Array.from({ length: 50 }, () => ({ x: Math.random() * w, y: Math.random() * h, r: 0.5 + Math.random() }));
    },
    frame(e) {
      const { ctx, o, t, dt } = e;
      e.clear();
      ctx.drawImage(body, 0, 0);
      const r = T.w * 0.018;
      ctx.globalCompositeOperation = 'lighter';
      for (const l of lights) {
        const b = 0.35 + 0.65 * Math.max(0, Math.sin(t * l.s * o.speed * 2 + l.p));
        const grad = ctx.createRadialGradient(l.x, l.y, 0, l.x, l.y, r * 4);
        grad.addColorStop(0, e.rgba(l.col, b));
        grad.addColorStop(0.25, e.rgba(l.col, b * 0.5));
        grad.addColorStop(1, e.rgba(l.col, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(l.x - r * 4, l.y - r * 4, r * 8, r * 8);
        ctx.fillStyle = e.rgba('#ffffff', b * 0.9);
        ctx.beginPath();
        ctx.arc(l.x, l.y, r * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      if (o.star) star(e, T.cx, T.top - T.w * 0.02, T.w * 0.09, t);
      if (o.snow) {
        ctx.fillStyle = 'rgba(255,255,255,0.8)';
        for (const f of flakes) {
          f.y += dt * e.S * 0.04 * f.r;
          f.x += Math.sin(t + f.r * 10) * dt * e.S * 0.01;
          if (f.y > e.H) (f.y = -5), (f.x = Math.random() * e.W);
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r * e.S * 0.004, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    },
  });
})();
