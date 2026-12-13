// Shape geometry shared by the main process (calibration, simulation, scan fitting) and the
// renderer (projector output, 3D preview), so what is measured is exactly what is projected.
//
// buildMesh(shape, model) turns a normalized shape into a triangle mesh in the shape's own
// coordinates: { positions: Float32Array(3n), uvs: Float32Array(2n), indices: Uint32Array,
// groups: [{ face, start, count }] }. Triangles are wound counter-clockwise seen from outside.
//
// parseModel(name, bytes) reads OBJ, STL (ASCII and binary), PLY (ASCII and binary) and GLB files.
//
// Written as UMD without dependencies: `require()` in Node, and a classic <script> in the renderer,
// which then finds it as `globalThis.PMGeometry`.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PMGeometry = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Face names per shape type. The order is the order of the face editors in the UI.
  const FACES = {
    cuboid: ['front', 'back', 'left', 'right', 'top', 'bottom'],
    cylinder: ['side', 'top', 'bottom'],
    panel: ['front'],
    sphere: ['surface'],
    wedge: ['slope', 'back', 'bottom', 'left', 'right'],
    lathe: ['side', 'top', 'bottom'],
    extrusion: ['front', 'back', 'side'],
    mesh: ['surface'],
    polygon: ['front'],
    curved: ['front'],
  };
  const SHAPE_TYPES = Object.keys(FACES);

  // ---------------------------------------------------------------------------------------------
  // Mesh builder: triangles collected per face, concatenated in face order at the end.
  // ---------------------------------------------------------------------------------------------
  class Builder {
    constructor(faces) {
      this.faces = faces;
      this.pos = [];
      this.uv = [];
      this.tris = new Map(faces.map((f) => [f, []]));
    }
    v(x, y, z, u, w) {
      this.pos.push(x, y, z);
      this.uv.push(u, w);
      return this.pos.length / 3 - 1;
    }
    t(face, a, b, c) {
      if (a === b || b === c || a === c) return;
      this.tris.get(face).push(a, b, c);
    }
    q(face, a, b, c, d) {
      // a, b, c, d counter-clockwise seen from outside
      this.t(face, a, b, c);
      this.t(face, a, c, d);
    }
    done() {
      const indices = [];
      const groups = [];
      for (const f of this.faces) {
        const list = this.tris.get(f);
        if (!list.length) continue;
        groups.push({ face: f, start: indices.length, count: list.length });
        for (const i of list) indices.push(i);
      }
      return { positions: Float32Array.from(this.pos), uvs: Float32Array.from(this.uv), indices: Uint32Array.from(indices), groups };
    }
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // Cuboid faces: outward normal n, image right u, image up v (same as three.js BoxGeometry).
  const BOX_FACES = {
    front: { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
    back: { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
    right: { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
    left: { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
    top: { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
    bottom: { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  };
  const axisOf = (a) => (a[0] ? 0 : a[1] ? 1 : 2);

  /** Box with optionally rounded edges and corners (bevel = radius in meters). */
  function boxMesh(size, bevel = 0, bevelSegments = 4) {
    const h = [size.x / 2, size.y / 2, size.z / 2];
    const r = clamp(bevel || 0, 0, Math.min(...h) * 0.999);
    const k = r > 0 ? Math.max(1, Math.round(bevelSegments)) : 0;
    const B = new Builder(FACES.cuboid);
    // Coordinates along one axis of half-size hh: the flat part plus k steps in each rounded zone.
    const coords = (hh) => {
      if (!k) return [-hh, hh];
      const out = [];
      for (let i = 0; i <= k; i++) out.push(-hh + (r * i) / k);
      for (let i = 0; i <= k; i++) out.push(hh - r + (r * i) / k);
      return out.filter((x, i, a) => i === 0 || x > a[i - 1] + 1e-9);
    };
    const inner = h.map((x) => x - r);
    const round = (p) => {
      if (!k) return p;
      const q = p.map((x, i) => clamp(x, -inner[i], inner[i]));
      const d = p.map((x, i) => x - q[i]);
      const L = Math.hypot(...d) || 1;
      return q.map((x, i) => x + (d[i] / L) * r);
    };
    for (const [face, f] of Object.entries(BOX_FACES)) {
      const an = axisOf(f.n);
      const au = axisOf(f.u);
      const av = axisOf(f.v);
      const su = f.u[au];
      const sv = f.v[av];
      const cu = coords(h[au]);
      const cv = coords(h[av]);
      const idx = [];
      for (let j = 0; j < cv.length; j++) {
        for (let i = 0; i < cu.length; i++) {
          const p = [0, 0, 0];
          p[an] = f.n[an] * h[an];
          p[au] = su * cu[i];
          p[av] = sv * cv[j];
          const w = round(p);
          idx.push(B.v(w[0], w[1], w[2], (cu[i] + h[au]) / (2 * h[au]), (cv[j] + h[av]) / (2 * h[av])));
        }
      }
      const n = cu.length;
      for (let j = 0; j < cv.length - 1; j++) {
        for (let i = 0; i < n - 1; i++) B.q(face, idx[j * n + i], idx[j * n + i + 1], idx[(j + 1) * n + i + 1], idx[(j + 1) * n + i]);
      }
    }
    return B.done();
  }

  /**
   * Surface of revolution around the Y axis. profile: [[r, y], ...] from bottom to top, r >= 0.
   * Caps close the ends where the profile does not reach the axis. The texture seam is at the back
   * (-Z), like the cylinder; v runs along the profile's length.
   */
  function latheMesh(profile, segments = 64, names = { side: 'side', top: 'top', bottom: 'bottom' }, faces = FACES.lathe) {
    const B = new Builder(faces);
    const P = profile;
    const n = Math.max(3, Math.round(segments));
    const lens = [0];
    for (let i = 1; i < P.length; i++) lens.push(lens[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    const total = lens[lens.length - 1] || 1;
    const rings = P.map(([r, y], i) => {
      const ring = [];
      for (let j = 0; j <= n; j++) {
        const th = Math.PI + (2 * Math.PI * j) / n;
        ring.push(B.v(r * Math.sin(th), y, r * Math.cos(th), j / n, lens[i] / total));
      }
      return ring;
    });
    for (let i = 0; i < P.length - 1; i++) {
      for (let j = 0; j < n; j++) {
        const [a, b, c, d] = [rings[i][j], rings[i][j + 1], rings[i + 1][j + 1], rings[i + 1][j]];
        // Degenerate triangles at the axis (r = 0) are skipped by the builder via shared positions.
        if (P[i][0] < 1e-9) B.t(names.side, a, c, d);
        else if (P[i + 1][0] < 1e-9) B.t(names.side, a, b, c);
        else B.q(names.side, a, b, c, d);
      }
    }
    const cap = (end, top) => {
      const [r, y] = P[end];
      if (r < 1e-9 || !names[top ? 'top' : 'bottom']) return;
      const face = names[top ? 'top' : 'bottom'];
      const c = B.v(0, y, 0, 0.5, 0.5);
      const ring = [];
      for (let j = 0; j <= n; j++) {
        const th = Math.PI + (2 * Math.PI * j) / n;
        const x = r * Math.sin(th);
        const z = r * Math.cos(th);
        ring.push(B.v(x, y, z, 0.5 + x / (2 * r), top ? 0.5 - z / (2 * r) : 0.5 + z / (2 * r)));
      }
      // The ring runs counter-clockwise seen from above (+Y).
      for (let j = 0; j < n; j++) top ? B.t(face, c, ring[j], ring[j + 1]) : B.t(face, c, ring[j + 1], ring[j]);
    };
    // Which end is "top" depends on the profile's direction.
    const up = P[P.length - 1][1] >= P[0][1];
    cap(P.length - 1, up);
    cap(0, !up);
    return B.done();
  }

  function cylinderMesh(s) {
    const hh = s.height / 2;
    const rt = s.radiusTop ?? s.radius;
    return latheMesh([[s.radius, -hh], [rt, hh]], s.segments || 64);
  }

  function sphereMesh(s) {
    const n = Math.max(8, Math.round(s.segments || 48));
    const rings = Math.max(4, Math.round(n / 2));
    const profile = [];
    for (let i = 0; i <= rings; i++) {
      const phi = (Math.PI * i) / rings;
      profile.push([i === 0 || i === rings ? 0 : s.radius * Math.sin(phi), -s.radius * Math.cos(phi)]);
    }
    return latheMesh(profile, n, { side: 'surface' }, FACES.sphere);
  }

  /** Ramp: full height at the back (-Z), sloping down to the bottom front edge. */
  function wedgeMesh(size) {
    const [x, y, z] = [size.x / 2, size.y / 2, size.z / 2];
    const B = new Builder(FACES.wedge);
    const v = (face, pts) => pts.map(([px, py, pz, u, w]) => B.v(px, py, pz, u, w));
    let p = v('bottom', [[-x, -y, -z, 0, 0], [x, -y, -z, 1, 0], [x, -y, z, 1, 1], [-x, -y, z, 0, 1]]);
    B.q('bottom', p[0], p[1], p[2], p[3]);
    p = v('back', [[x, -y, -z, 0, 0], [-x, -y, -z, 1, 0], [-x, y, -z, 1, 1], [x, y, -z, 0, 1]]);
    B.q('back', p[0], p[1], p[2], p[3]);
    p = v('slope', [[-x, -y, z, 0, 0], [x, -y, z, 1, 0], [x, y, -z, 1, 1], [-x, y, -z, 0, 1]]);
    B.q('slope', p[0], p[1], p[2], p[3]);
    p = v('right', [[x, -y, z, 0, 0], [x, -y, -z, 1, 0], [x, y, -z, 1, 1]]);
    B.t('right', p[0], p[1], p[2]);
    p = v('left', [[-x, -y, -z, 0, 0], [-x, -y, z, 1, 0], [-x, y, -z, 0, 1]]);
    B.t('left', p[0], p[1], p[2]);
    return B.done();
  }

  // ---------- polygons ----------
  function polygonArea(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      a += x0 * y1 - x1 * y0;
    }
    return a / 2;
  }

  /** Ear clipping for a simple polygon (counter-clockwise). Returns index triples. */
  function triangulate(pts) {
    const n = pts.length;
    const idx = [...Array(n).keys()];
    const out = [];
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const inside = (p, a, b, c) => cross(a, b, p) >= -1e-12 && cross(b, c, p) >= -1e-12 && cross(c, a, p) >= -1e-12;
    let guard = 0;
    while (idx.length > 3 && guard++ < n * n) {
      let clipped = false;
      for (let i = 0; i < idx.length; i++) {
        const ia = idx[(i + idx.length - 1) % idx.length];
        const ib = idx[i];
        const ic = idx[(i + 1) % idx.length];
        const [a, b, c] = [pts[ia], pts[ib], pts[ic]];
        if (cross(a, b, c) <= 1e-14) continue; // reflex or flat
        let ok = true;
        for (const j of idx) {
          if (j === ia || j === ib || j === ic) continue;
          if (inside(pts[j], a, b, c)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        out.push([ia, ib, ic]);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
      if (!clipped) break; // self-intersecting outline: fan the rest
    }
    for (let i = 1; i < idx.length - 1; i++) out.push([idx[0], idx[i], idx[i + 1]]);
    return out;
  }

  /** A 2D outline (shape's XY plane) extruded along Z, centered on z = 0. */
  function extrusionMesh(outline, depth) {
    let pts = outline.map(([x, y]) => [x, y]);
    if (polygonArea(pts) < 0) pts = pts.reverse();
    const d = depth / 2;
    const B = new Builder(FACES.extrusion);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const U = (x) => (x - x0) / (x1 - x0 || 1);
    const V = (y) => (y - y0) / (y1 - y0 || 1);
    const tris = triangulate(pts);
    const front = pts.map(([x, y]) => B.v(x, y, d, U(x), V(y)));
    const back = pts.map(([x, y]) => B.v(x, y, -d, 1 - U(x), V(y)));
    for (const [a, b, c] of tris) {
      B.t('front', front[a], front[b], front[c]);
      B.t('back', back[a], back[c], back[b]);
    }
    let per = 0;
    const lens = [0];
    for (let i = 0; i < pts.length; i++) lens.push((per += Math.hypot(pts[(i + 1) % pts.length][0] - pts[i][0], pts[(i + 1) % pts.length][1] - pts[i][1])));
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      const u0 = lens[i] / per;
      const u1 = lens[i + 1] / per;
      const a = B.v(ax, ay, -d, u0, 0);
      const b = B.v(bx, by, -d, u1, 0);
      const c = B.v(bx, by, d, u1, 1);
      const e = B.v(ax, ay, d, u0, 1);
      B.q('side', a, b, c, e);
    }
    return B.done();
  }

  /** A flat polygon ([[x, y], ...] in the shape's XY plane, z = 0), facing +Z. UVs = its bounding box. */
  function polygonMesh(outline) {
    let pts = outline.map(([x, y]) => [x, y]);
    if (polygonArea(pts) < 0) pts = pts.reverse();
    const B = new Builder(FACES.polygon);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const ids = pts.map(([x, y]) => B.v(x, y, 0, (x - x0) / (x1 - x0 || 1), (y - y0) / (y1 - y0 || 1)));
    for (const [a, b, c] of triangulate(pts)) B.t('front', ids[a], ids[b], ids[c]);
    return B.done();
  }

  // ---------------------------------------------------------------------------------------------
  // Curved plane: a rectangle bent by one control point. bend = how far the middle of the plane
  // moved ({ x, y, z } meters in the shape's axes). Sideways (x) bows the left and right edges, up
  // or down (y) bows the top and bottom edges, depth (z) bulges the plane toward the front like the
  // front of a round column (bendAxis 'y', the default: bent around the vertical axis) or of a lying
  // pipe (bendAxis 'x'). Each is a parabola through the corners and the moved middle.
  // ---------------------------------------------------------------------------------------------
  /** Offset of plane point (u, v) (0..1 from the bottom left) by the bend. */
  function bendOffset(bend, u, v, axis = 'y') {
    const pu = 4 * u * (1 - u);
    const pv = 4 * v * (1 - v);
    return [(bend.x || 0) * pv, (bend.y || 0) * pu, (bend.z || 0) * (axis === 'x' ? pv : pu)];
  }

  function curvedMesh(s) {
    const n = Math.max(2, Math.round(s.segments || 24));
    const [w, h] = [s.size.x, s.size.y];
    const bend = s.bend || { x: 0, y: 0, z: 0 };
    const B = new Builder(FACES.curved);
    const idx = [];
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const [u, v] = [i / n, j / n];
        const o = bendOffset(bend, u, v, s.bendAxis);
        idx.push(B.v(-w / 2 + u * w + o[0], -h / 2 + v * h + o[1], o[2], u, v));
      }
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      B.q('front', idx[a], idx[a + 1], idx[a + n + 2], idx[a + n + 1]);
    }
    return B.done();
  }

  // ---------------------------------------------------------------------------------------------
  // 2D quads in the projector image (projector-space surfaces): corners TL, TR, BR, BL in image
  // coordinates (0..1, y down). The content maps perspective-correctly (homography); an optional
  // bend point (where the middle of the content goes) bows the edges like curvedMesh does in 3D.
  // ---------------------------------------------------------------------------------------------
  /** Homography of the unit square (u right, t down) onto the quad: (u, t) -> [x, y]. */
  function quadMap(q) {
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
    const dx1 = x1 - x2;
    const dx2 = x3 - x2;
    const dy1 = y1 - y2;
    const dy2 = y3 - y2;
    const sx = x0 - x1 + x2 - x3;
    const sy = y0 - y1 + y2 - y3;
    let g = 0;
    let h = 0;
    if (Math.abs(sx) > 1e-12 || Math.abs(sy) > 1e-12) {
      const den = dx1 * dy2 - dx2 * dy1 || 1e-12;
      g = (sx * dy2 - dx2 * sy) / den;
      h = (dx1 * sy - sx * dy1) / den;
    }
    const a = [x1 - x0 + g * x1, x3 - x0 + h * x3, x0];
    const b = [y1 - y0 + g * y1, y3 - y0 + h * y3, y0];
    return (u, t) => {
      const w = g * u + h * t + 1;
      return [(a[0] * u + a[1] * t + a[2]) / w, (b[0] * u + b[1] * t + b[2]) / w];
    };
  }

  /**
   * Point (u, t) of a curved quad: corners TL, TR, BR, BL and bend = where the middle goes (or null
   * for a flat quad). Returns a function (u, t) -> [x, y].
   */
  function curvedQuad(corners, bend) {
    const H = quadMap(corners);
    if (!bend) return H;
    const c = H(0.5, 0.5);
    const l = H(0, 0.5);
    const r = H(1, 0.5);
    const tp = H(0.5, 0);
    const bt = H(0.5, 1);
    const eu = [r[0] - l[0], r[1] - l[1]];
    const ev = [bt[0] - tp[0], bt[1] - tp[1]];
    const d = [bend[0] - c[0], bend[1] - c[1]];
    // d = a * eu + b * ev: a bows the left and right edges, b the top and bottom ones.
    const det = eu[0] * ev[1] - eu[1] * ev[0];
    const a = Math.abs(det) > 1e-12 ? (d[0] * ev[1] - d[1] * ev[0]) / det : 0;
    const b = Math.abs(det) > 1e-12 ? (eu[0] * d[1] - eu[1] * d[0]) / det : 0;
    return (u, t) => {
      const p = H(u, t);
      const pu = 4 * u * (1 - u);
      const pt = 4 * t * (1 - t);
      return [p[0] + a * eu[0] * pt + b * ev[0] * pu, p[1] + a * eu[1] * pt + b * ev[1] * pu];
    };
  }

  /** Outline of a curved quad: n points per edge, clockwise from the top left. */
  function curvedQuadOutline(corners, bend, n = 16) {
    const P = curvedQuad(corners, bend);
    const out = [];
    for (let i = 0; i < n; i++) out.push(P(i / n, 0));
    for (let i = 0; i < n; i++) out.push(P(1, i / n));
    for (let i = 0; i < n; i++) out.push(P(1 - i / n, 1));
    for (let i = 0; i < n; i++) out.push(P(0, 1 - i / n));
    return out;
  }

  /** An imported model (see parseModel) scaled and anchored. Missing UVs are projected from the front. */
  function modelMesh(s, model) {
    if (!model) return null;
    const sc = s.scale || { x: 1, y: 1, z: 1 };
    const src = model.positions;
    const n = src.length / 3;
    const pos = new Float32Array(src.length);
    let mn = [Infinity, Infinity, Infinity];
    let mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      const p = [src[i * 3] * sc.x, src[i * 3 + 1] * sc.y, src[i * 3 + 2] * sc.z];
      for (let k = 0; k < 3; k++) {
        pos[i * 3 + k] = p[k];
        mn[k] = Math.min(mn[k], p[k]);
        mx[k] = Math.max(mx[k], p[k]);
      }
    }
    if (!n) mn = mx = [0, 0, 0];
    const anchor = s.anchor || 'origin';
    const off = anchor === 'center' ? mn.map((v, k) => -(v + mx[k]) / 2) : anchor === 'bottom' ? [-(mn[0] + mx[0]) / 2, -mn[1], -(mn[2] + mx[2]) / 2] : [0, 0, 0];
    if (anchor !== 'origin') {
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] += off[k];
      mn = mn.map((v, k) => v + off[k]);
      mx = mx.map((v, k) => v + off[k]);
    }
    let uvs = model.uvs;
    if (!uvs || uvs.length !== n * 2) {
      uvs = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        uvs[i * 2] = (pos[i * 3] - mn[0]) / (mx[0] - mn[0] || 1);
        uvs[i * 2 + 1] = (pos[i * 3 + 1] - mn[1]) / (mx[1] - mn[1] || 1);
      }
    }
    const indices = model.indices instanceof Uint32Array ? model.indices : Uint32Array.from(model.indices);
    return { positions: pos, uvs: Float32Array.from(uvs), indices, groups: [{ face: 'surface', start: 0, count: indices.length }] };
  }

  // ---------------------------------------------------------------------------------------------
  // Reshape (shape.deform): the shape's bounding box as a cage of 8 corners that can be dragged.
  // deform = { corners: [[dx, dy, dz] x 8] }: how far each corner of the undeformed bounding box has
  // moved, in meters in the shape's own axes. Corner k = x + 2y + 4z with x 0 = left (-X) / 1 = right,
  // y 0 = bottom / 1 = top, z 0 = back (-Z) / 1 = front. Every vertex moves by the trilinear blend of
  // the corner moves, so a cuboid's faces follow its corners exactly; flat axes (a panel's Z) count
  // as the middle of the box.
  // ---------------------------------------------------------------------------------------------
  const CORNER_NAMES = [];
  for (let k = 0; k < 8; k++) CORNER_NAMES.push(`${k & 2 ? 'top' : 'bottom'}-${k & 4 ? 'front' : 'back'}-${k & 1 ? 'right' : 'left'}`);

  /** Is the shape's deform doing anything? */
  function deformActive(s) {
    const c = s && s.deform && s.deform.corners;
    return !!(c && c.length === 8 && c.some((p) => p[0] || p[1] || p[2]));
  }

  /** Bounding box { min, max } ([x, y, z]) of a mesh's positions. */
  function meshBounds(mesh) {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const P = mesh.positions;
    for (let i = 0; i < P.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (P[i + k] < lo[k]) lo[k] = P[i + k];
        if (P[i + k] > hi[k]) hi[k] = P[i + k];
      }
    }
    return { min: lo, max: hi };
  }

  /**
   * The box the reshape cage is built on: the mesh's bounds, except for curved planes, whose cage is
   * the flat rectangle (so its corners are the plane's corners, wherever the bend moves the middle).
   */
  function cageBounds(s, mesh) {
    if (s.type === 'curved') return { min: [-s.size.x / 2, -s.size.y / 2, 0], max: [s.size.x / 2, s.size.y / 2, 0] };
    return meshBounds(mesh);
  }

  /** The undeformed cage: { min, max, corners: [[x, y, z] x 8] } in shape coordinates, or null. */
  function restCage(s, model = null) {
    const mesh = buildRaw(s, model);
    if (!mesh || !mesh.positions.length) return null;
    const { min, max } = cageBounds(s, mesh);
    const corners = [];
    for (let k = 0; k < 8; k++) corners.push([k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]]);
    return { min, max, corners };
  }

  /** Where shape-local point p ([x, y, z]) goes under the deform (box = rest cage bounds). */
  function deformPoint(deform, box, p) {
    const t = [0, 1, 2].map((k) => {
      const ext = box.max[k] - box.min[k];
      return ext > 1e-9 ? (p[k] - box.min[k]) / ext : 0.5;
    });
    const out = [p[0], p[1], p[2]];
    const C = deform.corners;
    for (let k = 0; k < 8; k++) {
      const w = (k & 1 ? t[0] : 1 - t[0]) * (k & 2 ? t[1] : 1 - t[1]) * (k & 4 ? t[2] : 1 - t[2]);
      if (!w) continue;
      out[0] += w * C[k][0];
      out[1] += w * C[k][1];
      out[2] += w * C[k][2];
    }
    return out;
  }

  /** Shape-local point p that deformPoint moves to q (inverse of deformPoint, by iteration). */
  function undeformPoint(deform, box, q) {
    let p = q.slice();
    for (let it = 0; it < 30; it++) {
      const d = deformPoint(deform, box, p);
      const e = [q[0] - d[0], q[1] - d[1], q[2] - d[2]];
      p = [p[0] + e[0], p[1] + e[1], p[2] + e[2]];
      if (Math.hypot(...e) < 1e-9) break;
    }
    return p;
  }

  /**
   * Editable points of a shape besides the reshape corners: a polygon's vertices ("v0", "v1", ...)
   * and a curved plane's bend point ("bend"). rest: where the point is before the reshape (what the
   * shape stores), local: where it is shown (after the reshape), both in shape coordinates.
   */
  function editPoints(s) {
    const box = deformActive(s) ? restCage(s) : null;
    const shown = (p) => (box ? deformPoint(s.deform, box, p) : p);
    if (s.type === 'polygon') return s.outline.map(([x, y], i) => ({ name: `v${i}`, kind: 'vertex', index: i, rest: [x, y, 0], local: shown([x, y, 0]) }));
    if (s.type === 'curved') {
      const b = [s.bend.x, s.bend.y, s.bend.z];
      return [{ name: 'bend', kind: 'bend', rest: b, local: shown(b) }];
    }
    return [];
  }

  /** Shape patch that puts edit point `pt` (from editPoints) where it is shown at `local`. */
  function editPointPatch(s, pt, local) {
    const p = deformActive(s) ? undeformPoint(s.deform, restCage(s), local) : local;
    const r = (v) => Math.round(v * 1e6) / 1e6;
    if (pt.kind === 'vertex') {
      const outline = s.outline.map((q) => q.slice());
      outline[pt.index] = [r(p[0]), r(p[1])];
      return { outline };
    }
    return { bend: { x: r(p[0]), y: r(p[1]), z: r(p[2]) } };
  }

  function applyDeform(mesh, deform, box = meshBounds(mesh)) {
    const P = mesh.positions;
    for (let i = 0; i < P.length; i += 3) {
      const q = deformPoint(deform, box, [P[i], P[i + 1], P[i + 2]]);
      P[i] = q[0];
      P[i + 1] = q[1];
      P[i + 2] = q[2];
    }
    return mesh;
  }

  /**
   * Triangle mesh of a normalized shape in its own coordinates (reshaped by shape.deform). model:
   * parsed model data for mesh shapes (null until loaded: returns null).
   */
  function buildMesh(s, model = null) {
    const mesh = buildRaw(s, model);
    if (mesh && mesh.positions.length && deformActive(s)) applyDeform(mesh, s.deform, cageBounds(s, mesh));
    return mesh;
  }

  function buildRaw(s, model = null) {
    switch (s.type) {
      case 'cuboid':
        return boxMesh(s.size, s.bevel || 0, s.bevelSegments || 4);
      case 'panel': {
        const B = new Builder(FACES.panel);
        const [x, y] = [s.size.x / 2, s.size.y / 2];
        B.q('front', B.v(-x, -y, 0, 0, 0), B.v(x, -y, 0, 1, 0), B.v(x, y, 0, 1, 1), B.v(-x, y, 0, 0, 1));
        return B.done();
      }
      case 'cylinder':
        return cylinderMesh(s);
      case 'sphere':
        return sphereMesh(s);
      case 'wedge':
        return wedgeMesh(s.size);
      case 'lathe':
        return latheMesh(s.profile, s.segments || 64);
      case 'extrusion':
        return extrusionMesh(s.outline, s.depth);
      case 'mesh':
        return modelMesh(s, model);
      case 'polygon':
        return polygonMesh(s.outline);
      case 'curved':
        return curvedMesh(s);
      default:
        return null;
    }
  }

  /** Width / height of a face's texture in meters (from its UVs), for cover / contain fitting. */
  function faceAspect(mesh, face) {
    const g = mesh && mesh.groups.find((x) => x.face === face);
    if (!g) return 1;
    const P = mesh.positions;
    const T = mesh.uvs;
    const I = mesh.indices;
    let su = 0;
    let sv = 0;
    for (let k = g.start; k < g.start + g.count; k += 3) {
      const [a, b, c] = [I[k], I[k + 1], I[k + 2]];
      const e1 = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
      const e2 = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
      const [du1, dv1, du2, dv2] = [T[b * 2] - T[a * 2], T[b * 2 + 1] - T[a * 2 + 1], T[c * 2] - T[a * 2], T[c * 2 + 1] - T[a * 2 + 1]];
      const det = du1 * dv2 - du2 * dv1;
      if (Math.abs(det) < 1e-14) continue;
      // dP/du and dP/dv: meters per unit of texture coordinate.
      const pu = e1.map((x, i) => (x * dv2 - e2[i] * dv1) / det);
      const pv = e1.map((x, i) => (e2[i] * du1 - x * du2) / det);
      const area = Math.abs(det); // weight by the triangle's share of the texture
      su += Math.hypot(...pu) * area;
      sv += Math.hypot(...pv) * area;
    }
    return su > 0 && sv > 0 ? su / sv : 1;
  }

  /**
   * Width / height of a face's texture in meters: what an image or page shown on it should have
   * so it isn't stretched. Simple shapes from their size; others from their mesh.
   */
  function shapeFaceAspect(shape, face, mesh) {
    if (mesh) return faceAspect(mesh, face);
    if (shape.type === 'cylinder') return face === 'side' ? (2 * Math.PI * shape.radius) / shape.height : 1;
    if (shape.type === 'panel') return shape.size.x / shape.size.y;
    if (shape.type === 'cuboid') {
      const { x, y, z } = shape.size;
      if (face === 'front' || face === 'back') return x / y;
      if (face === 'left' || face === 'right') return z / y;
      return x / z; // top, bottom
    }
    return 1;
  }

  // ---------------------------------------------------------------------------------------------
  // Model file parsers. All return { positions: Float32Array, uvs: Float32Array|null, indices: Uint32Array }.
  // ---------------------------------------------------------------------------------------------
  const MODEL_EXTENSIONS = ['obj', 'stl', 'ply', 'glb'];

  function toBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw new Error('Model data must be bytes');
  }
  const decodeText = (bytes) => (typeof TextDecoder !== 'undefined' ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString('utf8'));

  function parseOBJ(text) {
    const v = [];
    const vt = [];
    const pos = [];
    const uv = [];
    const idx = [];
    const map = new Map();
    let anyUv = false;
    const vert = (tok) => {
      let ent = map.get(tok);
      if (ent !== undefined) return ent;
      const [a, b] = tok.split('/');
      const pi = parseInt(a, 10);
      const ti = b ? parseInt(b, 10) : NaN;
      const p = v[pi < 0 ? v.length + pi : pi - 1];
      if (!p) throw new Error(`OBJ: bad vertex index ${a}`);
      pos.push(p[0], p[1], p[2]);
      const t = Number.isFinite(ti) ? vt[ti < 0 ? vt.length + ti : ti - 1] : null;
      if (t) anyUv = true;
      uv.push(t ? t[0] : 0, t ? t[1] : 0);
      ent = pos.length / 3 - 1;
      map.set(tok, ent);
      return ent;
    };
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line[0] === '#') continue;
      const parts = line.split(/\s+/);
      if (parts[0] === 'v') v.push([+parts[1], +parts[2], +parts[3]]);
      else if (parts[0] === 'vt') vt.push([+parts[1], +parts[2]]);
      else if (parts[0] === 'f') {
        const ids = parts.slice(1).map(vert);
        for (let i = 1; i < ids.length - 1; i++) idx.push(ids[0], ids[i], ids[i + 1]);
      }
    }
    return { positions: Float32Array.from(pos), uvs: anyUv ? Float32Array.from(uv) : null, indices: Uint32Array.from(idx) };
  }

  function parseSTL(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = bytes.length >= 84 ? dv.getUint32(80, true) : 0;
    const pos = [];
    if (bytes.length >= 84 && 84 + count * 50 === bytes.length) {
      for (let i = 0; i < count; i++) {
        const o = 84 + i * 50 + 12;
        for (let k = 0; k < 9; k++) pos.push(dv.getFloat32(o + k * 4, true));
      }
    } else {
      const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
      const text = decodeText(bytes);
      let m;
      while ((m = re.exec(text))) pos.push(+m[1], +m[2], +m[3]);
    }
    return { positions: Float32Array.from(pos), uvs: null, indices: Uint32Array.from({ length: pos.length / 3 }, (_, i) => i) };
  }

  function parsePLY(bytes) {
    // Header is ASCII up to "end_header\n".
    let end = -1;
    const marker = 'end_header';
    for (let i = 0; i < Math.min(bytes.length, 65536); i++) {
      if (bytes[i] === 101 && decodeText(bytes.subarray(i, i + marker.length)) === marker) {
        end = i + marker.length;
        while (end < bytes.length && bytes[end] !== 10) end++;
        end++;
        break;
      }
    }
    if (end < 0) throw new Error('PLY: no end_header');
    const header = decodeText(bytes.subarray(0, end)).split(/\r?\n/);
    let format = 'ascii';
    const elements = [];
    for (const line of header) {
      const p = line.trim().split(/\s+/);
      if (p[0] === 'format') format = p[1];
      else if (p[0] === 'element') elements.push({ name: p[1], count: parseInt(p[2], 10), props: [] });
      else if (p[0] === 'property') {
        const el = elements[elements.length - 1];
        if (p[1] === 'list') el.props.push({ list: true, countType: p[2], type: p[3], name: p[4] });
        else el.props.push({ type: p[1], name: p[2] });
      }
    }
    const SIZES = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
    let read;
    if (format === 'ascii') {
      const tokens = decodeText(bytes.subarray(end)).split(/\s+/).filter(Boolean);
      let t = 0;
      read = () => +tokens[t++];
    } else {
      const le = format === 'binary_little_endian';
      const dv = new DataView(bytes.buffer, bytes.byteOffset + end, bytes.byteLength - end);
      let o = 0;
      const R = {
        char: (x) => dv.getInt8(x), int8: (x) => dv.getInt8(x), uchar: (x) => dv.getUint8(x), uint8: (x) => dv.getUint8(x),
        short: (x) => dv.getInt16(x, le), int16: (x) => dv.getInt16(x, le), ushort: (x) => dv.getUint16(x, le), uint16: (x) => dv.getUint16(x, le),
        int: (x) => dv.getInt32(x, le), int32: (x) => dv.getInt32(x, le), uint: (x) => dv.getUint32(x, le), uint32: (x) => dv.getUint32(x, le),
        float: (x) => dv.getFloat32(x, le), float32: (x) => dv.getFloat32(x, le), double: (x) => dv.getFloat64(x, le), float64: (x) => dv.getFloat64(x, le),
      };
      read = (type) => {
        const v = R[type](o);
        o += SIZES[type];
        return v;
      };
    }
    const pos = [];
    const uv = [];
    const idx = [];
    let hasUv = false;
    for (const el of elements) {
      for (let i = 0; i < el.count; i++) {
        const rec = {};
        for (const p of el.props) {
          if (p.list) {
            const n = read(p.countType);
            const arr = [];
            for (let k = 0; k < n; k++) arr.push(read(p.type));
            rec[p.name] = arr;
          } else rec[p.name] = read(p.type);
        }
        if (el.name === 'vertex') {
          pos.push(rec.x, rec.y, rec.z);
          const u = rec.s ?? rec.u ?? rec.texture_u;
          const w = rec.t ?? rec.v ?? rec.texture_v;
          if (u !== undefined && w !== undefined) hasUv = true;
          uv.push(u || 0, w || 0);
        } else if (el.name === 'face') {
          const f = rec.vertex_indices || rec.vertex_index || [];
          for (let k = 1; k < f.length - 1; k++) idx.push(f[0], f[k], f[k + 1]);
        }
      }
    }
    return { positions: Float32Array.from(pos), uvs: hasUv ? Float32Array.from(uv) : null, indices: Uint32Array.from(idx) };
  }

  // glTF binary: all triangle primitives of the default scene, with node transforms applied.
  function parseGLB(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('GLB: bad magic');
    let o = 12;
    let json = null;
    let bin = null;
    while (o < bytes.length) {
      const len = dv.getUint32(o, true);
      const type = dv.getUint32(o + 4, true);
      const chunk = bytes.subarray(o + 8, o + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(decodeText(chunk));
      else if (type === 0x004e4942) bin = chunk;
      o += 8 + len;
    }
    if (!json) throw new Error('GLB: no JSON chunk');
    const COMP = { 5120: [1, 'getInt8'], 5121: [1, 'getUint8'], 5122: [2, 'getInt16'], 5123: [2, 'getUint16'], 5125: [4, 'getUint32'], 5126: [4, 'getFloat32'] };
    const NUM = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
    const accessor = (i) => {
      const a = json.accessors[i];
      const bv = json.bufferViews[a.bufferView];
      if (!bv || (bv.buffer || 0) !== 0 || !bin) throw new Error('GLB: only the embedded binary buffer is supported (no Draco or external files)');
      const [size, fn] = COMP[a.componentType];
      const n = NUM[a.type];
      const stride = bv.byteStride || size * n;
      const base = (bv.byteOffset || 0) + (a.byteOffset || 0);
      const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
      const out = new Array(a.count * n);
      for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) out[k * n + c] = view[fn](base + k * stride + c * size, true);
      return out;
    };
    const mul = (A, B) => {
      const C = new Array(16).fill(0);
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) C[c * 4 + r] += A[k * 4 + r] * B[c * 4 + k];
      return C;
    };
    const local = (node) => {
      if (node.matrix) return node.matrix.slice();
      const [x, y, z, w] = node.rotation || [0, 0, 0, 1];
      const [sx, sy, sz] = node.scale || [1, 1, 1];
      const [tx, ty, tz] = node.translation || [0, 0, 0];
      return [
        (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
        2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
        2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
        tx, ty, tz, 1,
      ];
    };
    const pos = [];
    const uv = [];
    const idx = [];
    let allUv = true;
    const visit = (ni, parent) => {
      const node = json.nodes[ni];
      const M = mul(parent, local(node));
      if (node.mesh !== undefined) {
        for (const prim of json.meshes[node.mesh].primitives) {
          if ((prim.mode ?? 4) !== 4 || prim.attributes.POSITION === undefined) continue;
          if (prim.extensions && prim.extensions.KHR_draco_mesh_compression) throw new Error('GLB: Draco-compressed meshes are not supported');
          const P = accessor(prim.attributes.POSITION);
          const T = prim.attributes.TEXCOORD_0 !== undefined ? accessor(prim.attributes.TEXCOORD_0) : null;
          if (!T) allUv = false;
          const base = pos.length / 3;
          for (let k = 0; k < P.length; k += 3) {
            const [x, y, z] = [P[k], P[k + 1], P[k + 2]];
            pos.push(M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14]);
            // glTF UVs have v down; flip to the usual v up.
            uv.push(T ? T[(k / 3) * 2] : 0, T ? 1 - T[(k / 3) * 2 + 1] : 0);
          }
          const I = prim.indices !== undefined ? accessor(prim.indices) : Array.from({ length: P.length / 3 }, (_, i) => i);
          // Mirrored transforms flip the winding.
          const det = M[0] * (M[5] * M[10] - M[9] * M[6]) - M[4] * (M[1] * M[10] - M[9] * M[2]) + M[8] * (M[1] * M[6] - M[5] * M[2]);
          for (let k = 0; k + 2 < I.length; k += 3) {
            if (det < 0) idx.push(base + I[k], base + I[k + 2], base + I[k + 1]);
            else idx.push(base + I[k], base + I[k + 1], base + I[k + 2]);
          }
        }
      }
      for (const c of node.children || []) visit(c, M);
    };
    const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const scene = json.scenes ? json.scenes[json.scene || 0] : { nodes: (json.nodes || []).map((_, i) => i) };
    for (const ni of scene.nodes || []) visit(ni, I4);
    return { positions: Float32Array.from(pos), uvs: allUv && pos.length ? Float32Array.from(uv) : null, indices: Uint32Array.from(idx) };
  }

  function parseModel(name, data) {
    const ext = String(name).split('.').pop().toLowerCase();
    const bytes = toBytes(data);
    let m;
    if (ext === 'obj') m = parseOBJ(decodeText(bytes));
    else if (ext === 'stl') m = parseSTL(bytes);
    else if (ext === 'ply') m = parsePLY(bytes);
    else if (ext === 'glb') m = parseGLB(bytes);
    else throw new Error(`Unsupported model type ".${ext}" (${MODEL_EXTENSIONS.join(', ')})`);
    if (!m.indices.length) throw new Error(`${name}: no triangles found`);
    return m;
  }

  /** Write a mesh as an OBJ file (text), e.g. a reconstruction from a scan. */
  function toOBJ(mesh, comment = '') {
    const lines = [];
    if (comment) lines.push(...String(comment).split('\n').map((l) => `# ${l}`));
    const P = mesh.positions;
    for (let i = 0; i < P.length; i += 3) lines.push(`v ${+P[i].toFixed(5)} ${+P[i + 1].toFixed(5)} ${+P[i + 2].toFixed(5)}`);
    if (mesh.uvs) for (let i = 0; i < mesh.uvs.length; i += 2) lines.push(`vt ${+mesh.uvs[i].toFixed(5)} ${+mesh.uvs[i + 1].toFixed(5)}`);
    const I = mesh.indices;
    const f = (i) => (mesh.uvs ? `${i + 1}/${i + 1}` : `${i + 1}`);
    for (let i = 0; i < I.length; i += 3) lines.push(`f ${f(I[i])} ${f(I[i + 1])} ${f(I[i + 2])}`);
    return lines.join('\n') + '\n';
  }

  return { FACES, SHAPE_TYPES, MODEL_EXTENSIONS, CORNER_NAMES, buildMesh, deformActive, deformPoint, restCage, meshBounds, faceAspect, shapeFaceAspect, parseModel, toOBJ, triangulate, polygonArea, boxMesh, latheMesh, bendOffset, quadMap, curvedQuad, curvedQuadOutline, undeformPoint, editPoints, editPointPatch };
});
