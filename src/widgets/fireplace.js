// Fireplace: a particle fire over glowing logs, with sparks and an optional brick surround.
// The fire is drawn at low resolution and scaled up, which keeps it soft and cheap.
(function () {
  let fire = null; // small canvas
  let parts = [];
  let sparks = [];
  let frameImg = null;
  let box = null; // firebox rectangle

  function surround(e) {
    const c = document.createElement('canvas');
    c.width = e.W;
    c.height = e.H;
    const g = c.getContext('2d');
    const { x, y, w, h } = box;
    const bw = e.S * 0.07;
    const bh = bw * 0.45;
    for (let row = 0, yy = 0; yy < e.H; row++, yy += bh) {
      for (let xx = (row % 2) * -bw * 0.5; xx < e.W; xx += bw) {
        const shade = 70 + Math.random() * 40;
        g.fillStyle = `rgb(${shade + 30},${shade * 0.45},${shade * 0.3})`;
        g.fillRect(xx + 1, yy + 1, bw - 2, bh - 2);
      }
    }
    // Opening and mantel
    g.clearRect(x, y, w, h);
    g.fillStyle = '#3b2414';
    g.fillRect(0, y - bh * 2, e.W, bh * 1.6);
    return c;
  }

  PMWidget.define('fireplace', {
    resize(e) {
      const { W: w, H: h, o } = e;
      box = o.surround ? { x: w * 0.12, y: h * 0.25, w: w * 0.76, h: h * 0.75 } : { x: 0, y: 0, w, h };
      fire = document.createElement('canvas');
      fire.width = 160;
      fire.height = Math.max(40, Math.round((160 * box.h) / box.w));
      parts = [];
      sparks = [];
      frameImg = o.surround ? surround(e) : null;
    },
    frame(e) {
      const { ctx, W: w, H: h, o, dt, t } = e;
      e.clear();
      const g = fire.getContext('2d');
      const fw = fire.width;
      const fh = fire.height;
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = 'rgba(0,0,0,0.5)';
      g.fillRect(0, 0, fw, fh);
      g.globalCompositeOperation = 'lighter';
      const base = fh * (o.logs ? 0.84 : 0.97);
      const span = Math.min(fw * 0.5, fh * 1.1);
      // Spawn flame particles along the bed of embers.
      const n = Math.round(700 * o.intensity * dt);
      for (let i = 0; i < n; i++) {
        const u = (Math.random() + Math.random() + Math.random()) / 3; // more in the middle
        const mid = 1 - Math.abs(u - 0.5) * 2;
        parts.push({ x: fw / 2 + (u - 0.5) * span, y: base, vx: (Math.random() - 0.5) * span * 0.2, vy: -(0.25 + Math.random() * 0.45) * (0.5 + mid) * fh * Math.min(1.5, o.intensity), life: 1, r: span * (0.04 + Math.random() * 0.05), ph: Math.random() * 6 });
      }
      for (const p of parts) {
        p.life -= dt * (1.1 + Math.random() * 0.6);
        p.x += (p.vx + Math.sin(t * 7 + p.ph + p.y * 0.15) * span * 0.15 + (fw / 2 - p.x) * 0.9) * dt;
        p.y += p.vy * dt;
        if (p.life <= 0) continue;
        const k = p.life;
        const r = p.r * (0.3 + k * 0.9);
        const col = k > 0.75 ? [255, 210, 110] : k > 0.45 ? [255, 120, 30] : [190, 40, 8];
        const grad = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
        grad.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${0.22 * k})`);
        grad.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
        g.fillStyle = grad;
        g.fillRect(p.x - r, p.y - r, r * 2, r * 2);
      }
      parts = parts.filter((p) => p.life > 0);
      ctx.imageSmoothingEnabled = true;
      const prevOp = ctx.globalCompositeOperation;
      ctx.globalCompositeOperation = e.transparent ? 'source-over' : 'lighter';
      ctx.drawImage(fire, box.x, box.y, box.w, box.h);
      ctx.globalCompositeOperation = prevOp;
      const sx = box.w / fw;
      const sy = box.h / fh;
      // Logs and embers
      if (o.logs) {
        const ly = box.y + base * sy;
        const lw = span * sx * 0.62;
        const lh = box.h * 0.08;
        const glow = 0.6 + 0.4 * Math.sin(t * 2.1) * Math.sin(t * 3.3);
        for (const [dx, rot] of [[-0.22, 0.12], [0.22, -0.12], [0, 0]]) {
          ctx.save();
          ctx.translate(box.x + box.w / 2 + dx * span * sx, ly + lh * (rot ? 0.2 : 0.55));
          ctx.rotate(rot);
          const grad = ctx.createLinearGradient(0, -lh / 2, 0, lh / 2);
          grad.addColorStop(0, `rgb(${120 + glow * 100},${40 + glow * 30},10)`);
          grad.addColorStop(0.4, '#3a2010');
          grad.addColorStop(1, '#1a0c05');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.roundRect(-lw / 2, -lh / 2, lw, lh, lh / 2);
          ctx.fill();
          ctx.fillStyle = '#5a3a22';
          ctx.beginPath();
          ctx.ellipse(lw / 2 - lh * 0.15, 0, lh * 0.25, lh / 2, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        const ember = ctx.createRadialGradient(box.x + box.w / 2, ly + lh, 0, box.x + box.w / 2, ly + lh, span * sx * 0.6);
        ember.addColorStop(0, `rgba(255,100,20,${0.45 * glow})`);
        ember.addColorStop(1, 'rgba(255,60,0,0)');
        ctx.fillStyle = ember;
        ctx.fillRect(box.x, ly - lh, box.w, box.h - (ly - lh - box.y));
      }
      if (o.sparks) {
        if (Math.random() < dt * 6 * o.intensity) sparks.push({ x: box.x + box.w / 2 + (Math.random() - 0.5) * span * sx * 0.6, y: box.y + base * sy, vx: (Math.random() - 0.5) * e.S * 0.1, vy: -e.S * (0.2 + Math.random() * 0.4), life: 1 });
        ctx.fillStyle = '#ffcf6a';
        for (const s of sparks) {
          s.life -= dt * 0.6;
          s.vx += (Math.random() - 0.5) * e.S * 0.6 * dt;
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          ctx.globalAlpha = Math.max(0, s.life);
          ctx.fillRect(s.x, s.y, Math.max(1.5, e.S * 0.004), Math.max(1.5, e.S * 0.004));
        }
        ctx.globalAlpha = 1;
        sparks = sparks.filter((s) => s.life > 0 && s.y > box.y);
      }
      if (frameImg) ctx.drawImage(frameImg, 0, 0);
    },
  });
})();
