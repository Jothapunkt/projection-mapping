// Starfield: stars in 3D flying toward the viewer from a vanishing point in the middle.
(function () {
  let stars = [];
  const spawn = (far) => ({ x: (Math.random() - 0.5) * 2, y: (Math.random() - 0.5) * 2, z: far ? 1 : 0.05 + Math.random() * 0.95, pz: 0 });

  PMWidget.define('starfield', {
    resize(e) {
      const n = Math.round(e.o.count);
      while (stars.length < n) stars.push(spawn(false));
      stars.length = n;
    },
    frame(e) {
      const { ctx, W: w, H: h, o, dt } = e;
      e.clear();
      const cx = w / 2;
      const cy = h / 2;
      const f = Math.max(w, h) * 0.5;
      ctx.strokeStyle = o.color;
      ctx.fillStyle = o.color;
      ctx.lineCap = 'round';
      for (const s of stars) {
        s.pz = s.z;
        s.z -= dt * 0.25 * o.speed;
        if (s.z <= 0.01) {
          Object.assign(s, spawn(true));
          s.pz = s.z;
          continue;
        }
        const x = cx + (s.x / s.z) * f;
        const y = cy + (s.y / s.z) * f;
        if (x < -50 || x > w + 50 || y < -50 || y > h + 50) {
          Object.assign(s, spawn(true));
          s.pz = s.z;
          continue;
        }
        const k = 1 - s.z;
        const size = Math.max(1, k * k * e.S * 0.014);
        ctx.globalAlpha = Math.min(1, 0.35 + k * 1.2);
        if (o.trails && s.pz > s.z) {
          // Trail from where the star was a moment ago, longer when faster.
          const pz = Math.min(1, s.z + (s.pz - s.z) * 4);
          ctx.lineWidth = size;
          ctx.beginPath();
          ctx.moveTo(cx + (s.x / pz) * f, cy + (s.y / pz) * f);
          ctx.lineTo(x, y);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(x, y, size / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    },
  });
})();
