// Fireworks: rockets climb from the bottom and burst into showers of sparks that fall and fade.
(function () {
  const PALETTES = {
    mixed: ['#ff4040', '#ffd040', '#40a0ff', '#60ff80', '#ff60e0', '#ffffff', '#ff9a30'],
    gold: ['#ffd36b', '#ffb52e', '#fff0c0'],
    cool: ['#7ab8ff', '#ffffff', '#b0e0ff', '#5a7aff'],
    warm: ['#ff3030', '#ffcf40', '#ff7a20'],
  };
  let rockets = [];
  let sparks = [];
  let wait = 0;

  function launch(e) {
    const pal = PALETTES[e.o.palette] || PALETTES.mixed;
    // Climbs to 35..70% of the height (gravity 0.5 H/s^2) and bursts near the top of its arc.
    const vy = e.H * (0.6 + Math.random() * 0.24);
    rockets.push({ x: e.W * (0.15 + Math.random() * 0.7), y: e.H, vx: (Math.random() - 0.5) * e.W * 0.08, vy: -vy, col: pal[(Math.random() * pal.length) | 0], col2: pal[(Math.random() * pal.length) | 0], fuse: (vy / (e.H * 0.5)) * (0.85 + Math.random() * 0.15) });
  }

  function burst(e, r) {
    const n = 70 + ((Math.random() * 60) | 0);
    const speed = e.S * (0.25 + Math.random() * 0.2);
    const ring = Math.random() < 0.3;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (ring ? 1 : Math.sqrt(Math.random()));
      sparks.push({ x: r.x, y: r.y, px: r.x, py: r.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, decay: 0.45 + Math.random() * 0.35, col: i % 3 ? r.col : r.col2 });
    }
  }

  PMWidget.define('fireworks', {
    resize(e) {
      rockets = [];
      sparks = [];
      e.clear();
    },
    frame(e) {
      const { ctx, o, dt } = e;
      if (o.trails) e.fade(Math.min(1, dt * 9));
      else e.clear();
      wait -= dt;
      if (wait <= 0) {
        launch(e);
        wait = (0.4 + Math.random() * 1.2) / o.rate;
      }
      const g = e.H * 0.5; // gravity, px/s^2
      ctx.lineCap = 'round';
      for (const r of rockets) {
        r.fuse -= dt;
        r.vy += g * dt;
        const px = r.x;
        const py = r.y;
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        ctx.strokeStyle = 'rgba(255,220,160,0.9)';
        ctx.lineWidth = Math.max(1.5, e.S * 0.005);
        ctx.beginPath();
        ctx.moveTo(px, py + e.S * 0.02);
        ctx.lineTo(r.x, r.y);
        ctx.stroke();
        if (r.fuse <= 0 || r.vy > 0) burst(e, r);
      }
      rockets = rockets.filter((r) => r.fuse > 0 && r.vy <= 0);
      ctx.globalCompositeOperation = e.transparent ? 'source-over' : 'lighter';
      for (const s of sparks) {
        s.px = s.x;
        s.py = s.y;
        s.vx *= 1 - 1.2 * dt;
        s.vy = s.vy * (1 - 1.2 * dt) + g * 0.25 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.life -= s.decay * dt;
        const flicker = s.life < 0.35 ? (Math.random() < 0.5 ? 0.2 : 1) : 1;
        ctx.strokeStyle = e.rgba(s.col, Math.max(0, s.life) * flicker);
        ctx.lineWidth = Math.max(1, e.S * 0.006 * s.life + 0.5);
        ctx.beginPath();
        ctx.moveTo(s.px, s.py);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'source-over';
      sparks = sparks.filter((s) => s.life > 0);
    },
  });
})();
