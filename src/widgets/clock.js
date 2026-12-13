// Clock: analog face with hour marks, or large digital digits; optional date line.
PMWidget.define('clock', {
  resize() {},
  frame(e) {
    const { ctx, W, H, o } = e;
    e.clear();
    const now = new Date();
    const lang = o.language === 'de' ? 'de-DE' : 'en-GB';
    const dateText = o.date ? now.toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' }) : '';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (o.style === 'digital') {
      const h = now.getHours();
      const hh = o.hours24 ? String(h).padStart(2, '0') : String(h % 12 || 12);
      const mm = String(now.getMinutes()).padStart(2, '0');
      const ss = String(now.getSeconds()).padStart(2, '0');
      const blink = now.getMilliseconds() < 500 || !o.seconds ? 1 : 0.35;
      const main = `${hh}:${mm}`;
      // Fit the text to the width and height of the page.
      const lines = dateText ? 1.45 : 1;
      let size = H / lines;
      ctx.font = `600 ${size}px "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
      const wMain = ctx.measureText(o.seconds ? `${main}:${ss}` : main).width;
      size = Math.min(size * 0.8, (size * W * 0.92) / wMain);
      ctx.font = `600 ${size}px "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
      const y = dateText ? H / 2 - size * 0.25 : H / 2;
      const full = o.seconds ? `${main}:${ss}` : main;
      const x0 = W / 2 - ctx.measureText(full).width / 2;
      ctx.textAlign = 'left';
      ctx.fillStyle = o.color;
      ctx.shadowColor = e.rgba(o.color, 0.5);
      ctx.shadowBlur = size * 0.08;
      // Draw piece by piece so the colons can blink without the digits moving.
      let x = x0;
      const part = (txt, alpha, color = o.color) => {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.fillText(txt, x, y);
        x += ctx.measureText(txt).width;
      };
      part(hh, 1);
      part(':', blink);
      part(mm, 1);
      if (o.seconds) {
        part(':', blink);
        part(ss, 1, o.accent);
      }
      ctx.globalAlpha = 1;
      ctx.shadowBlur = 0;
      if (!o.hours24) {
        ctx.font = `500 ${size * 0.22}px "Segoe UI", Arial, sans-serif`;
        ctx.fillStyle = e.rgba(o.color, 0.7);
        ctx.fillText(h < 12 ? 'AM' : 'PM', x + size * 0.05, y - size * 0.25);
      }
      if (dateText) {
        ctx.textAlign = 'center';
        ctx.font = `400 ${size * 0.26}px "Segoe UI", Arial, sans-serif`;
        ctx.fillStyle = e.rgba(o.color, 0.8);
        ctx.fillText(dateText, W / 2, y + size * 0.72);
      }
      return;
    }
    // Analog
    const dateH = dateText ? Math.min(H * 0.14, W * 0.08) : 0;
    const R = Math.min(W, H - dateH * 1.4) * 0.46;
    const cx = W / 2;
    const cy = (H - dateH * 1.4) / 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = o.color;
    ctx.lineCap = 'round';
    ctx.lineWidth = R * 0.03;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.98, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2;
      const big = i % 5 === 0;
      ctx.lineWidth = big ? R * 0.035 : R * 0.012;
      ctx.beginPath();
      ctx.moveTo(Math.sin(a) * R * (big ? 0.76 : 0.85), -Math.cos(a) * R * (big ? 0.76 : 0.85));
      ctx.lineTo(Math.sin(a) * R * 0.9, -Math.cos(a) * R * 0.9);
      ctx.stroke();
    }
    const s = now.getSeconds() + now.getMilliseconds() / 1000;
    const m = now.getMinutes() + s / 60;
    const hr = (now.getHours() % 12) + m / 60;
    const hand = (turns, len, width, color, tail = 0.12) => {
      const a = turns * Math.PI * 2;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(-Math.sin(a) * R * tail, Math.cos(a) * R * tail);
      ctx.lineTo(Math.sin(a) * R * len, -Math.cos(a) * R * len);
      ctx.stroke();
    };
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = R * 0.03;
    hand(hr / 12, 0.5, R * 0.07, o.color);
    hand(m / 60, 0.75, R * 0.045, o.color);
    if (o.seconds) hand(s / 60, 0.82, R * 0.015, o.accent, 0.2);
    ctx.shadowBlur = 0;
    ctx.fillStyle = o.seconds ? o.accent : o.color;
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.045, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (dateText) {
      ctx.font = `400 ${dateH}px "Segoe UI", Arial, sans-serif`;
      const tw = ctx.measureText(dateText).width;
      if (tw > W * 0.95) ctx.font = `400 ${(dateH * W * 0.95) / tw}px "Segoe UI", Arial, sans-serif`;
      ctx.fillStyle = e.rgba(o.color, 0.85);
      ctx.fillText(dateText, W / 2, H - dateH * 0.75);
    }
  },
});
