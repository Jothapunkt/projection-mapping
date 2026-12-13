// Fairy lights: strings of bulbs hanging in arcs across the face.
(function () {
  let bulbs = [];
  let strands = [];

  PMWidget.define('fairylights', {
    resize(e) {
      const { W: w, H: h, o } = e;
      bulbs = [];
      strands = [];
      const pal = e.lights.palette(o.colors);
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
      for (const b of bulbs) e.lights.bulb(b.x, b.y, r, b.ang, b.col, e.lights.level(o.mode, b.i, per, b, t, o.speed));
    },
  });
})();
