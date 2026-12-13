// Fairy lights: strings of bulbs hanging in arcs across the face.
(function () {
  const COLORS = {
    multi: ['#ff3030', '#ffd030', '#30a0ff', '#40ff70', '#ff50e0'],
    warm: ['#ffd9a0'],
    cold: ['#dff0ff'],
    redgreen: ['#ff2a2a', '#2aff5a'],
  };
  let bulbs = [];
  let strands = [];

  PMWidget.define('fairylights', {
    resize(e) {
      const { W: w, H: h, o } = e;
      bulbs = [];
      strands = [];
      const pal = COLORS[o.colors] || COLORS.multi;
      const n = Math.round(o.strands);
      const per = Math.round(o.bulbs);
      const band = h / n;
      for (let s = 0; s < n; s++) {
        const y0 = band * s + band * 0.12;
        const sag = band * 0.55;
        // Arc: anchors at both edges, lowest point in the middle (a shallow catenary).
        const curve = (u) => y0 + sag * (1 - Math.pow(2 * u - 1, 2));
        strands.push({ curve });
        for (let i = 0; i < per; i++) {
          const u = (i + 0.5) / per;
          const x = u * w;
          const y = curve(u);
          const slope = (sag * -4 * (2 * u - 1)) / w; // dy/dx
          bulbs.push({ x, y, ang: Math.atan(slope), col: pal[(i + s) % pal.length], p: Math.random() * 10, s: 0.5 + Math.random() * 1.5, i, strand: s });
        }
      }
      // Bulb size from the spacing along the string, and from the band height.
      this.r = Math.min(w / per / 4.5, band * 0.09);
    },
    frame(e) {
      const { ctx, W: w, o, t } = e;
      e.clear();
      const r = this.r;
      if (o.wire) {
        ctx.strokeStyle = '#2a3a2a';
        ctx.lineWidth = Math.max(1, r * 0.18);
        for (const st of strands) {
          ctx.beginPath();
          for (let k = 0; k <= 60; k++) ctx.lineTo((k / 60) * w, st.curve(k / 60) - r * 0.6);
          ctx.stroke();
        }
      }
      const per = Math.round(o.bulbs);
      for (const b of bulbs) {
        let k;
        if (o.mode === 'steady') k = 1;
        else if (o.mode === 'chase') k = 0.15 + 0.85 * Math.pow(Math.max(0, Math.sin((b.i / per) * Math.PI * 6 - t * 4 * o.speed)), 2);
        else if (o.mode === 'fade') k = 0.2 + 0.8 * (0.5 + 0.5 * Math.sin(t * 1.2 * o.speed + (b.i % 2) * Math.PI));
        else k = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(t * b.s * 2 * o.speed + b.p), 3);
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.ang);
        // Socket
        ctx.fillStyle = '#1e2a1e';
        ctx.fillRect(-r * 0.35, -r * 1.1, r * 0.7, r * 0.7);
        // Glow
        ctx.globalCompositeOperation = 'lighter';
        const grad = ctx.createRadialGradient(0, r * 0.3, 0, 0, r * 0.3, r * 5);
        grad.addColorStop(0, e.rgba(b.col, 0.55 * k));
        grad.addColorStop(1, e.rgba(b.col, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(-r * 5, -r * 4.7, r * 10, r * 10);
        ctx.globalCompositeOperation = 'source-over';
        // Glass
        const g2 = ctx.createRadialGradient(-r * 0.2, r * 0.1, r * 0.05, 0, r * 0.3, r * 0.9);
        g2.addColorStop(0, e.mix(b.col, '#ffffff', 0.3 + 0.6 * k));
        g2.addColorStop(1, e.mix(b.col, '#000000', 0.75 - 0.45 * k));
        ctx.fillStyle = g2;
        ctx.beginPath();
        ctx.ellipse(0, r * 0.25, r * 0.55, r * 0.85, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    },
  });
})();
