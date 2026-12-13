// Falling snowflakes: crystals or soft dots in three depth layers, swaying in the wind. With
// "settle", snow piles up along the bottom edge and melts away slowly.
(function () {
  let flakes = [];
  let ground = null; // snow height per column, pixels
  let sprites = [];
  const COLS = 160;

  function sprite(e, r, crystal) {
    const c = document.createElement('canvas');
    const s = Math.ceil(r * 2 + 4);
    c.width = c.height = s;
    const g = c.getContext('2d');
    g.translate(s / 2, s / 2);
    if (!crystal) {
      const grad = g.createRadialGradient(0, 0, 0, 0, 0, r);
      grad.addColorStop(0, e.rgba(e.o.color, 1));
      grad.addColorStop(0.5, e.rgba(e.o.color, 0.6));
      grad.addColorStop(1, e.rgba(e.o.color, 0));
      g.fillStyle = grad;
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.fill();
      return c;
    }
    g.strokeStyle = e.o.color;
    g.lineCap = 'round';
    g.lineWidth = Math.max(1, r * 0.12);
    for (let i = 0; i < 6; i++) {
      g.save();
      g.rotate((i * Math.PI) / 3);
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(0, -r);
      for (const k of [0.45, 0.7]) {
        const b = r * (k === 0.45 ? 0.32 : 0.22);
        g.moveTo(0, -r * k);
        g.lineTo(-b, -r * k - b);
        g.moveTo(0, -r * k);
        g.lineTo(b, -r * k - b);
      }
      g.stroke();
      g.restore();
    }
    g.fillStyle = e.o.color;
    g.beginPath();
    g.arc(0, 0, r * 0.14, 0, Math.PI * 2);
    g.fill();
    return c;
  }

  function spawn(e, top) {
    const layer = Math.random() < 0.5 ? 0 : Math.random() < 0.6 ? 1 : 2; // far, middle, near
    return {
      x: Math.random() * e.W,
      y: top ? -Math.random() * e.H * 0.2 - 20 : Math.random() * e.H,
      layer,
      spin: Math.random() * Math.PI * 2,
      vspin: (Math.random() - 0.5) * 1.2,
      phase: Math.random() * 100,
      sway: 0.5 + Math.random(),
      kind: (Math.random() * 3) | 0,
    };
  }

  PMWidget.define('snowflakes', {
    resize(e) {
      const base = e.S * 0.012 * e.o.size;
      const crystal = e.o.shape === 'crystal';
      sprites = [0, 1, 2].map((layer) => [0, 1, 2].map((k) => sprite(e, base * (0.6 + layer * 0.75) * (0.85 + k * 0.15) * (crystal ? 1.6 : 1), crystal)));
      // Scale the count with the area so small faces aren't crowded.
      const n = Math.round(e.o.count * Math.max(0.3, Math.min(2.5, (e.W * e.H) / (1280 * 720))));
      while (flakes.length < n) flakes.push(spawn(e, false));
      flakes.length = n;
      for (const f of flakes) if (f.x > e.W) f.x = Math.random() * e.W;
      if (!ground || ground.length !== COLS) ground = new Float32Array(COLS);
    },
    frame(e) {
      const { ctx, W, H, o, dt, t } = e;
      e.clear();
      const fall = e.S * 0.09 * o.speed;
      const maxPile = H * 0.12;
      for (const f of flakes) {
        const depth = 0.45 + f.layer * 0.4;
        f.y += fall * depth * dt;
        f.x += (o.wind * e.S * 0.08 * depth + Math.sin(t * f.sway + f.phase) * e.S * 0.02 * depth) * dt;
        f.spin += f.vspin * dt;
        if (f.x < -30) f.x += W + 60;
        else if (f.x > W + 30) f.x -= W + 60;
        const col = Math.max(0, Math.min(COLS - 1, Math.floor((f.x / W) * COLS)));
        const floor = o.settle ? H - ground[col] : H + 30;
        if (f.y > floor) {
          if (o.settle && f.layer === 2 && f.x >= 0 && f.x < W) {
            // Spread a little into the neighbours so the pile stays smooth.
            const add = e.S * 0.004 * o.size;
            for (let d = -2; d <= 2; d++) {
              const k = col + d;
              if (k >= 0 && k < COLS) ground[k] = Math.min(maxPile, ground[k] + add * (1 - Math.abs(d) / 3));
            }
          }
          Object.assign(f, spawn(e, true));
          continue;
        }
        const img = sprites[f.layer][f.kind];
        ctx.globalAlpha = 0.45 + f.layer * 0.27;
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(f.spin);
        ctx.drawImage(img, -img.width / 2, -img.height / 2);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      if (o.settle) {
        // Melt slowly so the pile never fills the face.
        for (let k = 0; k < COLS; k++) ground[k] = Math.max(0, ground[k] - ground[k] * 0.004 * dt - e.S * 0.0004 * dt);
        const grad = ctx.createLinearGradient(0, H - maxPile, 0, H);
        grad.addColorStop(0, e.rgba(o.color, 0.95));
        grad.addColorStop(1, e.rgba(o.color, 0.75));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(0, H);
        for (let k = 0; k <= COLS; k++) {
          const a = ground[Math.max(0, k - 1)];
          const b = ground[Math.min(COLS - 1, k)];
          ctx.lineTo((k / COLS) * W, H - (a + b) / 2);
        }
        ctx.lineTo(W, H);
        ctx.closePath();
        ctx.fill();
      }
    },
  });
})();
