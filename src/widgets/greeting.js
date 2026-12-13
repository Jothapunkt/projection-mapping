// Christmas greeting: one or two lines of glowing text with sparkles drifting around it.
(function () {
  const FONTS = {
    script: (s) => `${s}px "Segoe Script", "Brush Script MT", "Lucida Handwriting", "URW Chancery L", cursive`,
    serif: (s) => `700 ${s}px Georgia, "Times New Roman", serif`,
    sans: (s) => `600 ${s}px "Segoe UI", "Helvetica Neue", Arial, sans-serif`,
  };
  let sparks = [];
  let lines = [];

  function spark(e, any) {
    return { x: Math.random() * e.W, y: any ? Math.random() * e.H : e.H * (0.2 + Math.random() * 0.6), life: Math.random(), speed: 0.3 + Math.random() * 0.7, size: 0.5 + Math.random() };
  }

  PMWidget.define('greeting', {
    resize(e) {
      const { o, W: w, H: h } = e;
      const font = FONTS[o.font] || FONTS.script;
      lines = [];
      const main = o.text || ' ';
      const sub = o.subtitle;
      // On narrow faces break the main text into up to three lines if that makes it bigger.
      const words = main.split(/\s+/);
      let best = { size: 0, parts: [main] };
      for (let n = 1; n <= Math.min(3, words.length); n++) {
        const per = Math.ceil(words.length / n);
        const parts = Array.from({ length: n }, (_, i) => words.slice(i * per, (i + 1) * per).join(' ')).filter(Boolean);
        const size = Math.min(...parts.map((p) => e.fit(p, font, w * 0.88, (h * (sub ? 0.6 : 0.75)) / parts.length / 1.15)));
        if (size > best.size * 1.15) best = { size, parts };
      }
      const mainSize = best.size;
      for (const p of best.parts) lines.push({ text: p, size: mainSize, font, main: true });
      if (sub) lines.push({ text: sub, size: Math.min(mainSize * 0.5, e.fit(sub, FONTS.serif, w * 0.85, h * 0.2)), font: FONTS.serif });
      sparks = Array.from({ length: Math.round(40 + (w * h) / 15000) }, () => spark(e, true));
    },
    frame(e) {
      const { ctx, W: w, H: h, o, t, dt } = e;
      e.clear();
      const total = lines.reduce((a, l) => a + l.size * 1.15, 0);
      let y = h / 2 - total / 2;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const pulse = 0.75 + 0.25 * Math.sin(t * 1.5);
      for (const l of lines) {
        y += l.size * 0.575;
        ctx.font = l.font(l.size);
        ctx.shadowColor = e.rgba(o.color, 0.8 * pulse);
        ctx.shadowBlur = l.size * 0.25;
        // Shimmer: a soft highlight sweeping across the text.
        const tw = ctx.measureText(l.text).width;
        const sx = w / 2 - tw / 2 + ((t * 0.25) % 1.6 - 0.3) * tw;
        const grad = ctx.createLinearGradient(sx - tw * 0.15, 0, sx + tw * 0.15, 0);
        grad.addColorStop(0, o.color);
        grad.addColorStop(0.5, e.mix(o.color, '#ffffff', 0.7));
        grad.addColorStop(1, o.color);
        ctx.fillStyle = l.main ? grad : e.mix(o.color, '#ffffff', 0.3);
        ctx.fillText(l.text, w / 2, y);
        y += l.size * 0.575;
      }
      ctx.shadowBlur = 0;
      if (!o.sparkles) return;
      ctx.globalCompositeOperation = 'lighter';
      for (const s of sparks) {
        s.life += dt * s.speed * 0.4;
        s.y -= dt * e.S * 0.02 * s.speed;
        if (s.life > 1) Object.assign(s, spark(e, false), { life: 0 });
        const a = Math.sin(s.life * Math.PI);
        const r = e.S * 0.018 * s.size * a;
        ctx.strokeStyle = e.rgba(o.color, a);
        ctx.lineWidth = Math.max(1, r * 0.12);
        ctx.beginPath();
        ctx.moveTo(s.x - r, s.y);
        ctx.lineTo(s.x + r, s.y);
        ctx.moveTo(s.x, s.y - r);
        ctx.lineTo(s.x, s.y + r);
        ctx.stroke();
        ctx.fillStyle = e.rgba('#ffffff', a * 0.9);
        ctx.beginPath();
        ctx.arc(s.x, s.y, r * 0.15, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    },
  });
})();
