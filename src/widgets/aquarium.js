// Aquarium: fish swimming back and forth, bubbles and swaying sea grass over a sandy floor.
(function () {
  const FISH = [
    ['#ff7a1a', '#ffffff'],
    ['#ffd21a', '#2a6cff'],
    ['#2ad0ff', '#ffe14a'],
    ['#ff3d6e', '#ffd0dc'],
    ['#7cff6b', '#1a7a3a'],
    ['#b07bff', '#ffffff'],
  ];
  let fish = [];
  let bubbles = [];
  let grass = [];
  let bg = null;

  function back(e) {
    const c = document.createElement('canvas');
    c.width = e.W;
    c.height = e.H;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, e.H);
    grad.addColorStop(0, e.mix(e.o.water, '#3aa0d0', 0.35));
    grad.addColorStop(1, e.o.water);
    g.fillStyle = grad;
    g.fillRect(0, 0, e.W, e.H);
    // Sand with pebbles
    const sy = e.H * 0.9;
    g.fillStyle = '#6b5a3a';
    g.beginPath();
    g.moveTo(0, e.H);
    for (let x = 0; x <= e.W; x += e.W / 20) g.lineTo(x, sy + Math.sin(x * 0.02) * e.H * 0.015);
    g.lineTo(e.W, e.H);
    g.fill();
    for (let i = 0; i < 40; i++) {
      g.fillStyle = ['#8a7a5a', '#5a4a30', '#9a8a70'][i % 3];
      g.beginPath();
      g.ellipse(Math.random() * e.W, sy + Math.random() * e.H * 0.1 + e.H * 0.01, e.S * 0.012, e.S * 0.007, 0, 0, Math.PI * 2);
      g.fill();
    }
    return c;
  }

  function newFish(e, k) {
    const size = e.S * (0.05 + Math.random() * 0.06);
    const dir = Math.random() < 0.5 ? -1 : 1;
    return { x: Math.random() * e.W, y: e.H * (0.12 + Math.random() * 0.68), size, dir, v: (0.5 + Math.random() * 0.7), p: Math.random() * 10, col: FISH[k % FISH.length], turn: 0 };
  }

  function drawFish(e, f, t) {
    const { ctx } = e;
    const s = f.size;
    const wag = Math.sin(t * 8 * f.v + f.p) * 0.35;
    ctx.save();
    ctx.translate(f.x, f.y + Math.sin(t * 1.3 + f.p) * s * 0.3);
    ctx.scale(f.dir * Math.cos(f.turn * Math.PI), 1);
    // Tail
    ctx.fillStyle = f.col[0];
    ctx.beginPath();
    ctx.moveTo(-s * 0.7, 0);
    ctx.lineTo(-s * 1.25, -s * 0.45 + wag * s * 0.3);
    ctx.lineTo(-s * 1.15, wag * s * 0.2);
    ctx.lineTo(-s * 1.25, s * 0.45 + wag * s * 0.3);
    ctx.closePath();
    ctx.fill();
    // Body
    const grad = ctx.createLinearGradient(0, -s * 0.45, 0, s * 0.45);
    grad.addColorStop(0, e.mix(f.col[0], '#000000', 0.2));
    grad.addColorStop(0.6, f.col[0]);
    grad.addColorStop(1, e.mix(f.col[0], '#ffffff', 0.4));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(0, 0, s * 0.8, s * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();
    // Stripe and fin
    ctx.fillStyle = f.col[1];
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.ellipse(-s * 0.1, 0, s * 0.1, s * 0.38, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = e.mix(f.col[0], '#000000', 0.25);
    ctx.beginPath();
    ctx.moveTo(-s * 0.1, -s * 0.38);
    ctx.quadraticCurveTo(s * 0.1, -s * 0.75, s * 0.35, -s * 0.35);
    ctx.fill();
    // Eye
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(s * 0.48, -s * 0.08, s * 0.11, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.arc(s * 0.51, -s * 0.08, s * 0.06, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  PMWidget.define('aquarium', {
    resize(e) {
      bg = back(e);
      const n = Math.round(e.o.fish);
      fish = Array.from({ length: n }, (_, k) => newFish(e, k));
      grass = Array.from({ length: Math.max(4, Math.round(e.W / (e.S * 0.08))) }, () => ({ x: Math.random() * e.W, h: e.H * (0.2 + Math.random() * 0.35), p: Math.random() * 10, c: ['#1f7a3a', '#2a9a48', '#17602c'][(Math.random() * 3) | 0] }));
      bubbles = [];
    },
    frame(e) {
      const { ctx, W: w, H: h, o, t, dt } = e;
      ctx.drawImage(bg, 0, 0);
      // Light rays from the surface
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 4; i++) {
        const x = w * (0.15 + i * 0.25) + Math.sin(t * 0.3 + i) * w * 0.05;
        const grad = ctx.createLinearGradient(0, 0, 0, h * 0.9);
        grad.addColorStop(0, 'rgba(150,220,255,0.10)');
        grad.addColorStop(1, 'rgba(150,220,255,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(x - w * 0.04, 0);
        ctx.lineTo(x + w * 0.04, 0);
        ctx.lineTo(x + w * 0.12, h * 0.9);
        ctx.lineTo(x - w * 0.0, h * 0.9);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      if (o.plants) {
        ctx.lineCap = 'round';
        for (const g of grass) {
          const sway = Math.sin(t * 0.8 + g.p) * g.h * 0.25;
          ctx.strokeStyle = g.c;
          ctx.lineWidth = e.S * 0.018;
          ctx.beginPath();
          ctx.moveTo(g.x, h * 0.93);
          ctx.quadraticCurveTo(g.x - sway * 0.3, h * 0.93 - g.h * 0.5, g.x + sway, h * 0.93 - g.h);
          ctx.stroke();
        }
      }
      for (const f of fish) {
        f.x += f.dir * f.v * e.S * 0.12 * o.speed * dt * (f.turn > 0 ? 0.2 : 1);
        if (f.turn > 0) {
          f.turn += dt * 1.5;
          if (f.turn >= 0.5 && !f.flipped) {
            f.dir = -f.dir;
            f.flipped = true;
          }
          if (f.turn >= 1) (f.turn = 0), (f.flipped = false);
        } else if ((f.dir > 0 && f.x > w - f.size) || (f.dir < 0 && f.x < f.size) || Math.random() < dt * 0.03) f.turn = 0.001;
        drawFish(e, f, t);
      }
      if (o.bubbles) {
        if (Math.random() < dt * 4) bubbles.push({ x: w * (0.2 + 0.6 * Math.random()), y: h * 0.92, r: e.S * (0.006 + Math.random() * 0.012), p: Math.random() * 10 });
        ctx.strokeStyle = 'rgba(220,245,255,0.7)';
        ctx.lineWidth = Math.max(1, e.S * 0.002);
        for (const b of bubbles) {
          b.y -= dt * e.S * 0.15;
          ctx.beginPath();
          ctx.arc(b.x + Math.sin(t * 3 + b.p) * b.r, b.y, b.r, 0, Math.PI * 2);
          ctx.stroke();
        }
        bubbles = bubbles.filter((b) => b.y > -10);
      }
    },
  });
})();
