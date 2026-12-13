// Christmas countdown: big number of days to go, the last day as hours:minutes:seconds, and a
// greeting on the day itself. Twinkling stars around it.
(function () {
  const W = globalThis.PMWidgets;
  const TEXT = {
    en: { eve: 'Christmas Eve', day: 'Christmas', newyear: 'New Year', days: (n) => (n === 1 ? 'day until' : 'days until'), left: 'until', today: { eve: "It's Christmas Eve!", day: 'Merry Christmas!', newyear: 'Happy New Year!' } },
    de: { eve: 'Heiligabend', day: 'Weihnachten', newyear: 'Neujahr', days: (n) => (n === 1 ? 'Tag bis' : 'Tage bis'), left: 'bis', today: { eve: 'Heute ist Heiligabend!', day: 'Frohe Weihnachten!', newyear: 'Frohes neues Jahr!' } },
  };
  let stars = [];

  function target(kind, now) {
    const y = now.getFullYear();
    if (kind === 'newyear') return now.getMonth() === 0 && now.getDate() === 1 ? new Date(y, 0, 1) : new Date(y + 1, 0, 1);
    const d = kind === 'day' ? 25 : 24;
    const t = new Date(y, 11, d);
    const today = new Date(y, now.getMonth(), now.getDate());
    return today > t ? new Date(y + 1, 11, d) : t;
  }

  PMWidget.define('countdown', {
    resize(e) {
      stars = Array.from({ length: 60 }, () => ({ x: Math.random(), y: Math.random(), r: 0.5 + Math.random() * 1.5, p: Math.random() * 10, s: 0.5 + Math.random() * 2 }));
    },
    frame(e) {
      const { ctx, W: w, H: h, o, t } = e;
      e.clear();
      for (const s of stars) {
        ctx.globalAlpha = 0.25 + 0.6 * (0.5 + 0.5 * Math.sin(t * s.s + s.p));
        ctx.fillStyle = o.color;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.r * e.S * 0.004, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      const L = TEXT[o.language] || TEXT.en;
      const now = W.dateOption(o.date);
      const goal = target(o.target, now);
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const days = Math.round((goal - today) / 86400000);
      const serif = (s) => `700 ${s}px Georgia, "Times New Roman", serif`;
      const sans = (s) => `400 ${s}px "Segoe UI", Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = e.rgba(o.accent, 0.6);
      ctx.shadowBlur = e.S * 0.04;
      if (days === 0) {
        const msg = L.today[o.target];
        const size = e.fit(msg, serif, w * 0.9, h * 0.4);
        ctx.font = serif(size);
        ctx.fillStyle = o.accent;
        ctx.fillText(msg, w / 2, h / 2);
        ctx.shadowBlur = 0;
        return;
      }
      let big;
      let small;
      if (days === 1) {
        // Last day: time to midnight.
        const ms = Math.max(0, goal - now);
        const p = (n) => String(n).padStart(2, '0');
        big = `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}`;
        small = `${L.left} ${L[o.target]}`;
      } else {
        big = String(days);
        small = `${L.days(days)} ${L[o.target]}`;
      }
      const portrait = w / h < 1;
      const bigSize = e.fit(big, serif, w * 0.85, h * (portrait ? 0.45 : 0.55));
      // Narrow faces: label on two lines.
      const words = small.split(' ');
      const cut = Math.ceil(words.length / 2);
      const smallLines = portrait && words.length > 2 ? [words.slice(0, cut).join(' '), words.slice(cut).join(' ')] : [small];
      const smallSize = Math.min(...smallLines.map((l) => e.fit(l, sans, w * 0.9, h * 0.13)));
      const total = bigSize * 0.85 + smallSize * (0.2 + 1.2 * smallLines.length);
      const y0 = h / 2 - total / 2;
      ctx.font = serif(bigSize);
      ctx.fillStyle = o.accent;
      ctx.fillText(big, w / 2, y0 + bigSize * 0.42);
      ctx.shadowBlur = 0;
      ctx.font = sans(smallSize);
      ctx.fillStyle = o.color;
      smallLines.forEach((l, i) => ctx.fillText(l, w / 2, y0 + bigSize * 0.85 + smallSize * (0.8 + 1.2 * i)));
    },
  });
})();
