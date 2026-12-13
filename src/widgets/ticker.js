// Scrolling text: a line moving across (or credits moving up). "LED dots" draws the text as a
// matrix of round lamps, like a station display.
(function () {
  const FONTS = {
    sans: (s) => `600 ${s}px "Segoe UI", "Helvetica Neue", Arial, sans-serif`,
    serif: (s) => `700 ${s}px Georgia, "Times New Roman", serif`,
    mono: (s) => `700 ${s}px Consolas, "DejaVu Sans Mono", "Courier New", monospace`,
    dots: (s) => `700 ${s}px Arial, sans-serif`,
  };
  let strip = null; // pre-rendered text (dots mode: 1 px per lamp)
  let lines = [];
  let pos = 0;
  const ROWS = 11;

  PMWidget.define('ticker', {
    resize(e) {
      const { o, W: w, H: h, ctx } = e;
      const font = FONTS[o.font] || FONTS.sans;
      const text = `${o.text}`.trim() || ' ';
      pos = 0;
      strip = null;
      lines = [];
      if (o.direction === 'up') {
        // Wrap into lines that fit the width.
        const size = Math.max(8, Math.min(w, h) * 0.12 * (o.size / 0.6));
        ctx.font = font(size);
        let cur = '';
        for (const word of text.split(/\s+/)) {
          const next = cur ? `${cur} ${word}` : word;
          if (ctx.measureText(next).width > w * 0.9 && cur) {
            lines.push(cur);
            cur = word;
          } else cur = next;
        }
        if (cur) lines.push(cur);
        this.size = size;
        return;
      }
      if (o.font === 'dots') {
        const c = document.createElement('canvas');
        const g = c.getContext('2d');
        g.font = font(ROWS);
        c.width = Math.ceil(g.measureText(text).width) + 2;
        c.height = ROWS;
        g.font = font(ROWS);
        g.fillStyle = '#ffffff';
        g.textBaseline = 'middle';
        g.fillText(text, 0, ROWS / 2 + 1);
        const px = g.getImageData(0, 0, c.width, c.height).data;
        strip = { w: c.width, on: Array.from({ length: c.width * ROWS }, (_, i) => px[i * 4 + 3] > 110) };
        this.pitch = (h * o.size) / ROWS;
        return;
      }
      this.size = h * o.size * 0.85;
      ctx.font = font(this.size);
      this.textW = ctx.measureText(text).width;
      this.text = text;
      this.font = font;
    },
    frame(e) {
      const { ctx, W: w, H: h, o, dt } = e;
      e.clear();
      ctx.fillStyle = o.color;
      ctx.textBaseline = 'middle';
      const v = e.S * 0.35 * o.speed; // px per second
      pos += v * dt;
      if (o.direction === 'up') {
        const font = FONTS[o.font === 'dots' ? 'sans' : o.font] || FONTS.sans;
        ctx.font = font(this.size);
        ctx.textAlign = 'center';
        const lh = this.size * 1.3;
        const total = lines.length * lh + h;
        const off = h - (pos % total);
        lines.forEach((l, i) => ctx.fillText(l, w / 2, off + i * lh + lh / 2));
        return;
      }
      const sign = o.direction === 'right' ? -1 : 1;
      if (strip) {
        const p = this.pitch;
        const cols = Math.ceil(w / p) + 1;
        const total = strip.w + cols;
        const shift = Math.floor(pos / p) % total;
        const y0 = (h - ROWS * p) / 2;
        for (let c = 0; c < cols; c++) {
          let sx = sign > 0 ? c + shift - cols : strip.w - (c + shift - cols) - 1;
          sx = ((sx % total) + total) % total;
          for (let r = 0; r < ROWS; r++) {
            const on = sx < strip.w && strip.on[r * strip.w + sx];
            ctx.fillStyle = on ? o.color : e.rgba(o.color, 0.08);
            ctx.beginPath();
            ctx.arc(c * p + p / 2, y0 + r * p + p / 2, p * 0.38, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        return;
      }
      ctx.font = this.font(this.size);
      ctx.textAlign = 'left';
      ctx.shadowColor = e.rgba(o.color, 0.5);
      ctx.shadowBlur = this.size * 0.1;
      const gap = Math.max(w * 0.3, this.size);
      const period = this.textW + gap;
      const off = pos % period;
      for (let x = sign > 0 ? w - off : off - period; sign > 0 ? x > -period : x < w + period; x -= sign * period) {
        if (x < w && x + this.textW > 0) ctx.fillText(this.text, x, h / 2);
        if (sign > 0 && x - period < -period - w) break;
      }
      ctx.shadowBlur = 0;
    },
  });
})();
