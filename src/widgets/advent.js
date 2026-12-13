// Advent candles: four candles on a fir wreath. On the 1st Advent (4th Sunday before Christmas) the
// first burns, each following Sunday one more, until all four burn from the Sunday before Christmas.
// Candles that have burned for longer are shorter. 2x2 on tall faces, a row on wide ones.
(function () {
  const W = globalThis.PMWidgets;
  const COLORS = {
    red: ['#b3122a', '#b3122a', '#b3122a', '#b3122a'],
    white: ['#efe8d8', '#efe8d8', '#efe8d8', '#efe8d8'],
    gold: ['#d4a437', '#d4a437', '#d4a437', '#d4a437'],
    purple: ['#5d2c8c', '#5d2c8c', '#e889b4', '#5d2c8c'], // 3rd Advent (Gaudete) pink
  };
  let L = null; // layout
  let wreath = null; // pre-drawn greenery
  const phase = [0, 1, 2, 3].map(() => Math.random() * 100);

  // A row of four on wide faces, 2x2 on square and tall ones: whichever makes the candles bigger.
  // Sizes are in candle widths (cw): flame ~0.9 above, wreath ~1.1 below the bases.
  function layout(e) {
    const { W: w, H: h } = e;
    const rowCw = Math.min((h * 0.9) / 4.6, (w * 0.95) / 11.4);
    const gridCw = Math.min((h * 0.92) / 6.2, (w * 0.95) / 6.6);
    const grid = gridCw > rowCw;
    const cw = grid ? gridCw : rowCw;
    const ch = cw * (grid ? 1.5 : 2.6);
    const pos = [];
    if (grid) {
      const dx = cw * 2.2;
      const dy = ch + cw * 1.2;
      const y1 = (h - 6.2 * cw) / 2 + 0.9 * cw + ch;
      // Clockwise around the wreath: back left, back right, front right, front left.
      pos.push({ x: w / 2 - dx / 2, y: y1 }, { x: w / 2 + dx / 2, y: y1 }, { x: w / 2 + dx / 2, y: y1 + dy }, { x: w / 2 - dx / 2, y: y1 + dy });
      return { grid, cw, ch, pos, dy };
    }
    const base = (h - 4.6 * cw) / 2 + 0.9 * cw + ch;
    for (let k = 0; k < 4; k++) pos.push({ x: w / 2 + (k - 1.5) * cw * 2.4, y: base });
    return { grid, cw, ch, pos };
  }

  function drawWreath(e) {
    const c = document.createElement('canvas');
    c.width = e.W;
    c.height = e.H;
    const g = c.getContext('2d');
    if (!e.o.wreath) return c;
    const { pos, cw, grid } = L;
    // Path the needles follow: ellipse through the candle bases (grid) or a garland under the row.
    const cx = e.W / 2;
    const xs = pos.map((p) => p.x);
    const ys = pos.map((p) => p.y);
    const minX = Math.min(...xs) - cw * (grid ? 1.1 : 1.4);
    const maxX = Math.max(...xs) + cw * (grid ? 1.1 : 1.4);
    const cy = grid ? (Math.min(...ys) + Math.max(...ys)) / 2 : ys[0] + cw * 0.15;
    const rx = (maxX - minX) / 2;
    const ry = grid ? L.dy / 2 + cw * 0.55 : cw * 0.75;
    const thick = cw * (grid ? 0.9 : 0.75);
    const n = Math.round(rx * ry * 0.06) + 1200;
    const greens = ['#0c3d1a', '#145a27', '#1d7334', '#0f4a22', '#2a8a43'];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const rr = 1 + (Math.random() - 0.5) * (thick / Math.min(rx, ry)) * (grid ? 1 : 1.2);
      const x = cx + Math.cos(a) * rx * rr;
      const y = cy + Math.sin(a) * ry * rr;
      const len = cw * (0.12 + Math.random() * 0.2);
      const dir = a + Math.PI / 2 + (Math.random() - 0.5) * 1.6;
      g.strokeStyle = greens[(Math.random() * greens.length) | 0];
      g.lineWidth = Math.max(1, cw * 0.025);
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(dir) * len, y + Math.sin(dir) * len);
      g.stroke();
    }
    // Berries and a few golden dots.
    for (let i = 0; i < 26; i++) {
      const a = Math.random() * Math.PI * 2;
      const x = cx + Math.cos(a) * rx * (1 + (Math.random() - 0.5) * 0.08);
      const y = cy + Math.sin(a) * ry * (1 + (Math.random() - 0.5) * 0.15);
      const r = cw * (0.05 + Math.random() * 0.04);
      const gold = i % 5 === 0;
      const grad = g.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
      grad.addColorStop(0, gold ? '#fff2b0' : '#ff6a6a');
      grad.addColorStop(1, gold ? '#a77a12' : '#8a0010');
      g.fillStyle = grad;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
    return c;
  }

  function flame(e, x, y, s, k) {
    const { ctx, t } = e;
    const p = phase[k];
    const flick = 1 + 0.08 * Math.sin(t * 13 + p) + 0.05 * Math.sin(t * 23.7 + p * 2) + 0.04 * Math.sin(t * 7.1 + p);
    const sway = (Math.sin(t * 2.3 + p) + 0.5 * Math.sin(t * 5.9 + p)) * s * 0.06;
    const h = s * 1.2 * flick;
    const w = s * 0.32;
    // Glow
    ctx.globalCompositeOperation = 'lighter';
    const glow = ctx.createRadialGradient(x, y - h * 0.4, 0, x, y - h * 0.4, s * 5);
    glow.addColorStop(0, `rgba(255,170,60,${0.28 * flick})`);
    glow.addColorStop(0.3, 'rgba(255,120,30,0.08)');
    glow.addColorStop(1, 'rgba(255,100,20,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(x - s * 5, y - h * 0.4 - s * 5, s * 10, s * 10);
    ctx.globalCompositeOperation = 'source-over';
    // Flame body
    const tipX = x + sway;
    const tipY = y - h;
    const grad = ctx.createLinearGradient(x, y, x, tipY);
    grad.addColorStop(0, 'rgba(80,120,255,0.9)');
    grad.addColorStop(0.12, '#fff6d0');
    grad.addColorStop(0.5, '#ffd24a');
    grad.addColorStop(0.85, '#ff8a1e');
    grad.addColorStop(1, 'rgba(255,90,20,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(x, y + w * 0.3);
    ctx.bezierCurveTo(x - w * 1.1, y - h * 0.05, x - w * 0.5 + sway * 0.5, y - h * 0.6, tipX, tipY);
    ctx.bezierCurveTo(x + w * 0.5 + sway * 0.5, y - h * 0.6, x + w * 1.1, y - h * 0.05, x, y + w * 0.3);
    ctx.fill();
    // Hot core
    ctx.fillStyle = 'rgba(255,255,240,0.85)';
    ctx.beginPath();
    ctx.ellipse(x + sway * 0.2, y - h * 0.22, w * 0.35, h * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  PMWidget.define('advent', {
    resize(e) {
      L = layout(e);
      wreath = drawWreath(e);
    },
    frame(e) {
      const { ctx, o } = e;
      e.clear();
      const date = W.dateOption(o.date);
      const lit = o.lit === 'auto' ? W.adventCandles(date) : Number(o.lit);
      const colors = COLORS[o.candles] || COLORS.red;
      const { cw, ch, pos, grid } = L;
      // Back candles first in the 2x2 layout so the front ones overlap them.
      const order = grid ? [0, 1, 3, 2] : [0, 1, 2, 3];
      ctx.drawImage(wreath, 0, 0);
      for (const k of order) {
        const { x, y } = pos[k];
        const on = k < lit;
        // Burned down a little for every week it has burned.
        const weeks = on ? lit - k : 0;
        const hgt = ch * (1 - 0.11 * Math.max(0, weeks - 1) - (on ? 0.03 : 0));
        const top = y - hgt;
        const col = colors[k];
        const grad = ctx.createLinearGradient(x - cw / 2, 0, x + cw / 2, 0);
        grad.addColorStop(0, e.mix(col, '#000000', 0.55));
        grad.addColorStop(0.35, col);
        grad.addColorStop(0.55, e.mix(col, '#ffffff', 0.25));
        grad.addColorStop(1, e.mix(col, '#000000', 0.6));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.rect(x - cw / 2, top, cw, hgt);
        ctx.fill();
        // Top rim: an ellipse, lit from the flame when burning.
        ctx.fillStyle = on ? e.mix(col, '#ffe0a0', 0.45) : e.mix(col, '#ffffff', 0.15);
        ctx.beginPath();
        ctx.ellipse(x, top, cw / 2, cw * 0.13, 0, 0, Math.PI * 2);
        ctx.fill();
        if (on) {
          // Melted pool and a drip
          ctx.fillStyle = e.mix(col, '#fff4c0', 0.6);
          ctx.beginPath();
          ctx.ellipse(x, top, cw * 0.3, cw * 0.07, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = e.mix(col, '#ffffff', 0.12);
          ctx.beginPath();
          ctx.ellipse(x - cw * 0.3, top + cw * 0.25, cw * 0.06, cw * 0.22, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        // Wick
        ctx.strokeStyle = on ? '#2a1a10' : '#3a2a20';
        ctx.lineWidth = Math.max(1.5, cw * 0.045);
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.quadraticCurveTo(x + cw * 0.04, top - cw * 0.12, x + cw * 0.02, top - cw * 0.2);
        ctx.stroke();
        if (o.numbers) {
          ctx.fillStyle = o.candles === 'gold' || o.candles === 'white' ? 'rgba(140,20,30,0.9)' : 'rgba(255,215,120,0.95)';
          ctx.font = `700 ${cw * 0.5}px Georgia, "Times New Roman", serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(k + 1), x, top + Math.min(hgt * 0.4, cw * 0.9));
        }
        if (on) flame(e, x + cw * 0.02, top - cw * 0.16, cw * 0.55, k);
      }
    },
  });
})();
