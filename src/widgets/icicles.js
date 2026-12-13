// Icicles along a long, thin face: frozen icicles with a snow ridge, glints and dripping drops, or
// icicle lights (strands of LEDs with drops of light running down). They hang from one long edge
// (the top on wide faces, the left on tall ones; choose another with "edge").
(function () {
  let F = null;
  let ice = []; // { x, w, len, shade }
  let ridge = []; // snow bumps
  let drops = [];
  let strands = []; // lights: { x, len, n, p, s }
  let glints = [];

  PMWidget.define('icicles', {
    resize(e) {
      const { o } = e;
      F = e.edgeFrame(o.edge);
      const { L, T } = F;
      ice = [];
      ridge = [];
      drops = [];
      strands = [];
      glints = [];
      const top = o.snow ? T * 0.12 : T * 0.03;
      if (o.style === 'lights') {
        const gap = Math.max(4, (T * 0.22) / o.density);
        for (let x = gap / 2; x < L; x += gap * (0.8 + Math.random() * 0.4)) {
          const len = (T - top) * (0.35 + Math.random() * 0.6) * o.length;
          strands.push({ x, len, n: Math.max(3, Math.round(len / (T * 0.07))), p: Math.random() * 10, s: 0.6 + Math.random() * 0.8 });
        }
      } else {
        // Many thin icicles and some big ones, overlapping like real ones.
        let x = 0;
        while (x < L) {
          const big = Math.random() < 0.25;
          const w = T * (big ? 0.12 + Math.random() * 0.1 : 0.04 + Math.random() * 0.06) * o.density ** -0.5;
          const len = (T - top) * (big ? 0.65 + Math.random() * 0.33 : 0.15 + Math.random() * 0.5) * o.length;
          ice.push({ x: x + w / 2, w, len: Math.min(T - top, len), shade: Math.random(), bend: (Math.random() - 0.5) * 0.15 });
          x += w * (0.55 + Math.random() * 0.5);
        }
        ice.sort((a, b) => a.len - b.len); // long ones in front
      }
      // Outline of every icicle, for drawing and for keeping the glint on the ice.
      this.paths = ice.map((c) => {
        const x = c.x;
        const tipX = x + c.bend * c.len;
        const p = new Path2D();
        p.moveTo(x - c.w / 2, top * 0.7);
        p.bezierCurveTo(x - c.w * 0.45, top + c.len * 0.3, x - c.w * 0.15 + c.bend * c.len * 0.5, top + c.len * 0.7, tipX, top + c.len);
        p.bezierCurveTo(x + c.w * 0.15 + c.bend * c.len * 0.5, top + c.len * 0.7, x + c.w * 0.45, top + c.len * 0.3, x + c.w / 2, top * 0.7);
        p.closePath();
        return p;
      });
      this.all = new Path2D();
      for (const p of this.paths) this.all.addPath(p);
      if (o.snow) {
        for (let x = 0; x < L + T * 0.1; x += T * (0.05 + Math.random() * 0.06)) ridge.push([x, top * (0.75 + Math.random() * 0.45)]);
      }
      this.top = top;
    },
    frame(e) {
      const { ctx, o, t, dt } = e;
      const { L, T } = F;
      const top = this.top;
      e.clear();
      ctx.save();
      F.apply();
      if (o.style === 'lights') {
        // Wire along the edge, strands with LEDs; a drop of light runs down each strand now and then.
        ctx.strokeStyle = '#2a3a3a';
        ctx.lineWidth = Math.max(1, T * 0.008);
        ctx.beginPath();
        ctx.moveTo(0, top * 0.6);
        ctx.lineTo(L, top * 0.6);
        for (const s of strands) {
          ctx.moveTo(s.x, top * 0.6);
          ctx.lineTo(s.x, top + s.len);
        }
        ctx.stroke();
        const r = Math.max(1.5, T * 0.026);
        ctx.globalCompositeOperation = 'lighter';
        for (const s of strands) {
          const period = 2.5 / (s.s * o.speed + 0.01);
          const head = (((t + s.p) % period) / period) * 1.6; // 0..1.6, > 1: dark pause
          for (let k = 0; k < s.n; k++) {
            const u = k / (s.n - 1);
            const y = top + u * s.len;
            const behind = head - u;
            const k2 = o.mode === 'steady' ? 1 : behind >= 0 && behind < 0.45 ? 1 - behind / 0.45 : 0.22;
            const grad = ctx.createRadialGradient(s.x, y, 0, s.x, y, r * 4);
            grad.addColorStop(0, e.rgba(o.color, 0.9 * k2));
            grad.addColorStop(0.3, e.rgba(o.color, 0.35 * k2));
            grad.addColorStop(1, e.rgba(o.color, 0));
            ctx.fillStyle = grad;
            ctx.fillRect(s.x - r * 4, y - r * 4, r * 8, r * 8);
          }
        }
        ctx.globalCompositeOperation = 'source-over';
      } else {
        const tint = o.color;
        ice.forEach((c, idx) => {
          const x = c.x;
          const grad = ctx.createLinearGradient(x - c.w / 2, 0, x + c.w / 2, 0);
          grad.addColorStop(0, e.rgba(e.mix(tint, '#000000', 0.25), 0.75));
          grad.addColorStop(0.3, e.rgba(e.mix(tint, '#ffffff', 0.7), 0.95));
          grad.addColorStop(0.55, e.rgba(tint, 0.7));
          grad.addColorStop(1, e.rgba(e.mix(tint, '#000000', 0.4), 0.8));
          ctx.fillStyle = grad;
          ctx.fill(this.paths[idx]);
          // Rings of frozen drips
          ctx.strokeStyle = e.rgba('#ffffff', 0.25);
          ctx.lineWidth = Math.max(1, c.w * 0.06);
          for (let k = 1; k <= 3; k++) {
            const v = k / 4.5;
            const hw = (c.w / 2) * (1 - v) * 0.9;
            const cx = x + c.bend * c.len * v * v;
            ctx.beginPath();
            ctx.ellipse(cx, top + c.len * v, hw, hw * 0.25, 0, 0, Math.PI);
            ctx.stroke();
          }
        });
        // Glints: a sparkle travelling along, catching the icicles.
        ctx.globalCompositeOperation = 'lighter';
        const sweep = ((t * 0.12 * o.speed) % 1.4 - 0.2) * L;
        const sg = ctx.createLinearGradient(sweep - T, 0, sweep + T, 0);
        sg.addColorStop(0, 'rgba(255,255,255,0)');
        sg.addColorStop(0.5, 'rgba(220,240,255,0.35)');
        sg.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = sg;
        ctx.save();
        ctx.clip(this.all);
        ctx.fillRect(sweep - T, 0, T * 2, T);
        ctx.restore();
        if (Math.random() < dt * 3 * o.speed && ice.length) {
          const c = ice[(Math.random() * ice.length) | 0];
          glints.push({ x: c.x + c.bend * c.len * 0.5, y: top + c.len * (0.2 + Math.random() * 0.6), life: 1 });
        }
        for (const g of glints) {
          g.life -= dt * 1.5;
          const s = T * 0.05 * Math.sin(Math.max(0, g.life) * Math.PI);
          ctx.strokeStyle = `rgba(255,255,255,${Math.max(0, g.life)})`;
          ctx.lineWidth = Math.max(1, s * 0.12);
          ctx.beginPath();
          ctx.moveTo(g.x - s, g.y);
          ctx.lineTo(g.x + s, g.y);
          ctx.moveTo(g.x, g.y - s);
          ctx.lineTo(g.x, g.y + s);
          ctx.stroke();
        }
        glints = glints.filter((g) => g.life > 0);
        ctx.globalCompositeOperation = 'source-over';
        // Drops form at long tips and fall.
        if (o.drips && Math.random() < dt * 1.2 * o.speed && ice.length) {
          const c = ice[ice.length - 1 - ((Math.random() * Math.min(ice.length, 12)) | 0)];
          drops.push({ x: c.x + c.bend * c.len, y: top + c.len, v: 0, grow: 0 });
        }
        ctx.fillStyle = e.rgba(e.mix(tint, '#ffffff', 0.6), 0.9);
        for (const d of drops) {
          if (d.grow < 1) d.grow += dt * 0.8;
          else {
            d.v += T * 3 * dt;
            d.y += d.v * dt;
          }
          const rr = T * 0.012 * Math.min(1, d.grow);
          ctx.beginPath();
          ctx.ellipse(d.x, d.y + rr, rr, rr * (d.grow >= 1 ? 1.5 : 1.1), 0, 0, Math.PI * 2);
          ctx.fill();
        }
        drops = drops.filter((d) => d.y < T + 20);
      }
      if (o.snow) {
        // Snow ridge along the edge.
        ctx.fillStyle = '#f4f8ff';
        ctx.beginPath();
        ctx.moveTo(0, 0);
        for (const [x, y] of ridge) ctx.lineTo(x, y);
        ctx.lineTo(L, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(180,200,230,0.5)';
        ctx.fillRect(0, 0, L, top * 0.2);
      }
      ctx.restore();
    },
  });
})();
