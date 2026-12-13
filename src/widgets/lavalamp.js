// Lava lamp: metaballs drawn on a small grid and scaled up smoothly; color shifts from bottom to top.
(function () {
  let blobs = [];
  let small = null;
  let img = null;
  let cols = [];

  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

  PMWidget.define('lavalamp', {
    resize(e) {
      const gw = 120;
      const gh = Math.max(24, Math.round((gw * e.H) / e.W));
      small = document.createElement('canvas');
      small.width = gw;
      small.height = gh;
      img = small.getContext('2d').createImageData(gw, gh);
      const n = Math.round(e.o.blobs);
      blobs = Array.from({ length: n }, (_, i) => ({ x: (i + 0.5) / n, p: Math.random() * 10, s: 0.5 + Math.random() * 0.8, r: 0.08 + Math.random() * 0.08 }));
      cols = [hex(e.o.color), hex(e.o.color2), hex(e.transparent ? '#000000' : e.o.background)];
    },
    frame(e) {
      const { ctx, W: w, H: h, o, t } = e;
      const gw = small.width;
      const gh = small.height;
      // Blob centers in grid units: slow rise and fall, slight sideways drift.
      const cs = blobs.map((b) => {
        const y = 0.5 + 0.45 * Math.sin(t * 0.18 * b.s * o.speed + b.p);
        const x = b.x + 0.06 * Math.sin(t * 0.13 * o.speed + b.p * 2);
        return [x * gw, y * gh, (b.r * Math.sqrt(gw * gh) * 0.75) ** 2 * (0.8 + 0.2 * Math.sin(t * 0.5 + b.p))];
      });
      const d = img.data;
      const [c1, c2, bg] = cols;
      for (let y = 0; y < gh; y++) {
        const ky = y / gh;
        for (let x = 0; x < gw; x++) {
          let f = 0;
          for (const [bx, by, r2] of cs) {
            const dx = x - bx;
            const dy = y - by;
            f += r2 / (dx * dx + dy * dy + 1);
          }
          // Hot (bottom) color to cool (top) color, soft edge around the threshold.
          const a = Math.min(1, Math.max(0, (f - 0.85) * 5));
          const glow = Math.min(0.35, Math.max(0, (f - 0.3) * 0.4));
          const i = (y * gw + x) * 4;
          for (let c = 0; c < 3; c++) {
            const col = c1[c] * ky + c2[c] * (1 - ky);
            d[i + c] = bg[c] * (1 - a - glow) + col * (a + glow);
          }
          d[i + 3] = e.transparent ? Math.round(255 * Math.min(1, a + glow)) : 255;
        }
      }
      small.getContext('2d').putImageData(img, 0, 0);
      e.clear();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(small, 0, 0, w, h);
    },
  });
})();
