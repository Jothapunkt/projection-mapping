// Fairy light strip: a string of bulbs filling a long, thin face (a shelf edge, a beam, a door
// frame). Lays itself along the longer side; bulbs are sized to the strip's thickness.
(function () {
  let F = null;
  let bulbs = [];
  let wire = [];
  let r = 4;

  PMWidget.define('lightstrip', {
    resize(e) {
      const { o } = e;
      F = e.edgeFrame(o.edge);
      const { L, T } = F;
      const pal = e.lights.palette(o.colors);
      bulbs = [];
      wire = [];
      const style = o.style;
      // A bulb reaches about 1.9 r from its socket (plus glow).
      r = (style === 'alternate' ? T * 0.21 : style === 'hanging' ? T * 0.2 : T * 0.3) * o.size;
      const step = Math.max(r * 1.6, (r * 3.2) / o.density);
      const n = Math.max(2, Math.floor(L / step));
      const gap = L / n;
      if (style === 'hanging') {
        // Swags between anchor points along the top edge, bulbs hanging from the swags.
        const per = Math.max(2, Math.round(o.swag));
        const top = r * 0.9;
        const sag = Math.max(0, T - top - r * 2.1);
        const swags = Math.max(1, Math.round(n / per));
        const sw = L / swags;
        const y = (x) => {
          const u = (x % sw) / sw;
          return top + sag * 4 * u * (1 - u);
        };
        for (let k = 0; k <= 200; k++) wire.push([(k / 200) * L, y(Math.min(L - 0.01, (k / 200) * L))]);
        for (let i = 0; i < n; i++) {
          const x = (i + 0.5) * gap;
          bulbs.push({ x, y: y(x), ang: 0, col: pal[i % pal.length], i, p: Math.random() * 10, s: 0.5 + Math.random() * 1.5 });
        }
      } else {
        // Wire along the middle (alternate) or near the top edge (row).
        const y0 = style === 'alternate' ? T / 2 : r * 1.0;
        for (let k = 0; k <= 200; k++) {
          const x = (k / 200) * L;
          wire.push([x, y0 + Math.sin((x / gap) * Math.PI) * r * 0.12]);
        }
        for (let i = 0; i < n; i++) {
          const x = (i + 0.5) * gap;
          const up = style === 'alternate' && i % 2 === 1;
          bulbs.push({ x, y: y0 + (up ? -r * 0.15 : r * 0.15), ang: up ? Math.PI : 0, tilt: (Math.random() - 0.5) * 0.3, col: pal[i % pal.length], i, p: Math.random() * 10, s: 0.5 + Math.random() * 1.5 });
        }
      }
    },
    frame(e) {
      const { ctx, o, t } = e;
      e.clear();
      ctx.save();
      F.apply();
      if (o.wire) {
        ctx.strokeStyle = '#2a3a2a';
        ctx.lineWidth = Math.max(1, r * 0.18);
        ctx.beginPath();
        for (const [x, y] of wire) ctx.lineTo(x, y);
        ctx.stroke();
      }
      const n = bulbs.length;
      for (const b of bulbs) e.lights.bulb(b.x, b.y, r, b.ang + (b.tilt || 0), b.col, e.lights.level(o.mode, b.i, n, b, t, o.speed));
      ctx.restore();
    },
  });
})();
