// Fairy light frame: a string of bulbs running around the edge of the face, like lights hung around
// a window or a picture. Bulbs point into the face (or out, or alternating).
(function () {
  let bulbs = [];
  let wire = [];
  let r = 4;

  PMWidget.define('lightframe', {
    resize(e) {
      const { W: w, H: h, o } = e;
      const pal = e.lights.palette(o.colors);
      const n = Math.max(8, Math.round(o.bulbs));
      // Bulb size from the spacing, and never so big that opposite sides meet.
      const perim0 = 2 * (w + h);
      r = Math.max(2, Math.min((perim0 / n) / 4.2, e.S * 0.06) * o.size);
      const m = r * 1.8; // wire inset from the edge
      const x0 = m;
      const y0 = m;
      const x1 = w - m;
      const y1 = h - m;
      const sides = [
        [[x0, y0], [x1, y0], 0], // top: bulbs point down
        [[x1, y0], [x1, y1], Math.PI / 2], // right: point left
        [[x1, y1], [x0, y1], Math.PI], // bottom: point up
        [[x0, y1], [x0, y0], -Math.PI / 2], // left: point right
      ];
      const perim = 2 * (x1 - x0 + y1 - y0);
      const step = perim / n;
      bulbs = [];
      wire = [];
      let i = 0;
      let carry = step / 2; // no bulb right in a corner
      for (const [[ax, ay], [bx, by], ang] of sides) {
        const len = Math.hypot(bx - ax, by - ay);
        for (let d = carry; d < len; d += step) {
          const k = d / len;
          const out = o.point === 'out' || (o.point === 'alternate' && i % 2);
          bulbs.push({ x: ax + (bx - ax) * k, y: ay + (by - ay) * k, ang: out ? ang + Math.PI : ang, col: pal[i % pal.length], i, p: Math.random() * 10, s: 0.5 + Math.random() * 1.5 });
          i++;
          carry = d + step - len;
        }
        if (carry < 0) carry = 0;
      }
      // Wire: sags a little between bulbs, toward the middle of the face.
      for (let k = 0; k < bulbs.length; k++) {
        const a = bulbs[k];
        const b = bulbs[(k + 1) % bulbs.length];
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const sag = r * 0.6;
        const toC = Math.atan2(h / 2 - my, w / 2 - mx);
        wire.push([a.x, a.y, mx + Math.cos(toC) * sag, my + Math.sin(toC) * sag, b.x, b.y]);
      }
    },
    frame(e) {
      const { ctx, o, t } = e;
      e.clear();
      if (o.wire) {
        ctx.strokeStyle = '#2a3a2a';
        ctx.lineWidth = Math.max(1, r * 0.18);
        ctx.beginPath();
        for (const [ax, ay, cx, cy, bx, by] of wire) {
          ctx.moveTo(ax, ay);
          ctx.quadraticCurveTo(cx, cy, bx, by);
        }
        ctx.stroke();
      }
      const n = bulbs.length;
      for (const b of bulbs) e.lights.bulb(b.x, b.y, r, b.ang, b.col, e.lights.level(o.mode, b.i, n, b, t, o.speed));
    },
  });
})();
