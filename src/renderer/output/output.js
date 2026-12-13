// Output window: renders the scene through the projector camera, fullscreen on the projector.
import * as THREE from 'three';
import { MediaCache, buildShapes, buildSurfaces, disposeGroup, applyProjector, hexToVec3 } from '../shared/scene.js';
import * as RS from '../shared/reshape.js';

const GEO = globalThis.PMGeometry; // curved quads (surfaces with a bend point)

const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // pass colors through untouched
renderer.setPixelRatio(window.devicePixelRatio);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera();
const info = await window.pm.info();
const media = new MediaCache(info.apiBase);
let state = await window.pm.getState();
let shapes = null;
// Projector-space surfaces: drawn over the 3D scene with an orthographic camera (0..1, y down).
const surfaceScene = new THREE.Scene();
const surfaceCamera = new THREE.OrthographicCamera(0, 1, 0, 1, -1, 1);
let surfaces = null;

function rebuild() {
  if (shapes) {
    scene.remove(shapes);
    disposeGroup(shapes);
  }
  shapes = buildShapes(state, media);
  scene.add(shapes);
  if (surfaces) {
    surfaceScene.remove(surfaces);
    disposeGroup(surfaces);
  }
  surfaces = buildSurfaces(state, media, { aspect: window.innerWidth / window.innerHeight });
  surfaceScene.add(surfaces);
  const bg = hexToVec3(state.settings.background);
  renderer.setClearColor(new THREE.Color(bg.x, bg.y, bg.z), 1);
}

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  if (state.surfaces && state.surfaces.length) rebuild();
}

/** The 3D scene, then the projector-space surfaces over it. */
function drawContent() {
  renderer.render(scene, camera);
  if (!surfaces || !surfaces.children.length) return;
  renderer.autoClear = false;
  renderer.render(surfaceScene, surfaceCamera);
  renderer.autoClear = true;
}

// ---------------------------------------------------------------------------------------------
// Output warp (touch-up): the scene is rendered into a texture, which is drawn through a mesh whose
// corners / grid points are where the user dragged them. Calibration dots and scans are drawn on
// their own canvas on top, so they always measure the unwarped projector.
// ---------------------------------------------------------------------------------------------
const W = globalThis.PMWarp;
let editWarp = null; // warp being dragged (shown before it is committed)
let warpTarget = null;
const warpScene = new THREE.Scene();
const warpCamera = new THREE.OrthographicCamera(0, 1, 0, 1, -1, 1); // x right, y down, 0..1
let warpMesh = null;
let warpKey = '';
const currentWarp = () => editWarp || state.warp;

function updateWarpMesh() {
  const w = currentWarp();
  const key = W.active(w) ? JSON.stringify(w) : '';
  if (key === warpKey) return;
  warpKey = key;
  if (warpMesh) {
    warpScene.remove(warpMesh);
    warpMesh.geometry.dispose();
    warpMesh.material.dispose();
    warpMesh = null;
  }
  if (!key) return;
  const m = W.mesh(w, w.cols === 1 && w.rows === 1 ? 24 : 8);
  const geom = new THREE.BufferGeometry();
  const pos = new Float32Array((m.positions.length / 2) * 3);
  for (let i = 0; i < m.positions.length / 2; i++) {
    pos[3 * i] = m.positions[2 * i];
    pos[3 * i + 1] = m.positions[2 * i + 1];
  }
  // Render targets have v going up; the warp's image coordinates go down.
  const uv = new Float32Array(m.uvs.length);
  for (let i = 0; i < m.uvs.length; i += 2) {
    uv[i] = m.uvs[i];
    uv[i + 1] = 1 - m.uvs[i + 1];
  }
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geom.setIndex(m.indices);
  warpMesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ map: null, side: THREE.DoubleSide }));
  warpScene.add(warpMesh);
}

function render() {
  applyProjector(camera, state.projector, window.innerWidth / window.innerHeight);
  if (state.settings.blackout) {
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    return;
  }
  updateWarpMesh();
  if (!warpMesh) {
    drawContent();
    return;
  }
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  if (!warpTarget || warpTarget.width !== size.x || warpTarget.height !== size.y) {
    if (warpTarget) warpTarget.dispose();
    warpTarget = new THREE.WebGLRenderTarget(size.x, size.y, { samples: 4 });
  }
  renderer.setRenderTarget(warpTarget);
  drawContent();
  renderer.setRenderTarget(null);
  warpMesh.material.map = warpTarget.texture;
  const bg = hexToVec3(state.settings.background);
  warpScene.background = new THREE.Color(bg.x, bg.y, bg.z);
  renderer.render(warpScene, warpCamera);
}

// Editing on the projector: the warp's grid (settings.warpEdit) or one projector-space surface's
// outline and content corners (settings.surfaceEdit). Drag a point with the mouse, or select one
// (click, Tab) and move it with the arrow keys (Shift = 10 px, Alt = 0.2 px). Esc ends editing.
const warpUi = document.getElementById('warpui');
let selectedPoint = 0;
let dragging = false;
let editSurface = null; // surface being dragged (before it is committed)
const shownWarp = () => currentWarp() || W.identity(1, 1);

function editTarget() {
  const sid = state.settings.surfaceEdit;
  const su = sid && (editSurface && editSurface.id === sid ? editSurface : (state.surfaces || []).find((x) => x.id === sid));
  if (su) {
    // A curved quad is edited by its content corners and bend point (its outline follows them).
    const n = su.bend ? 0 : su.outline.length;
    return {
      kind: 'surface',
      su,
      points: su.bend ? [...su.corners, su.bend] : [...su.outline, ...(su.corners || [])],
      isCorner: (k) => k >= n && !(su.bend && k === 4),
      isBend: (k) => !!su.bend && k === 4,
      // Surface points are in the image before the warp: show them where the warp puts them.
      toScreen: (p) => (W.active(state.warp) ? W.evaluate(state.warp, p[0], p[1]) : p),
      fromScreen: (p) => (W.active(state.warp) ? unwarp(state.warp, p) : p),
    };
  }
  const cage = shapeCage();
  if (cage) {
    // Reshape dots: the shape's bounding box corners, where the projector shows them (image 0..1).
    applyProjector(camera, state.projector, window.innerWidth / window.innerHeight);
    const img = cage.dots.map((d) => {
      const v = d.world.clone().project(camera);
      return v.z > 1 || v.z < -1 ? [NaN, NaN] : [(v.x + 1) / 2, (1 - v.y) / 2];
    });
    return {
      kind: 'shape',
      cage,
      points: img,
      isCorner: () => false,
      toScreen: (p) => (W.active(state.warp) ? W.evaluate(state.warp, p[0], p[1]) : p),
      fromScreen: (p) => (W.active(state.warp) ? unwarp(state.warp, p) : p),
    };
  }
  if (state.settings.warpEdit) return { kind: 'warp', points: shownWarp().points, isCorner: () => false, toScreen: (p) => p, fromScreen: (p) => p };
  return null;
}

// Reshape (settings.shapeEdit): the cage of the shape being reshaped, cached by what it depends on.
let editDeform = null; // { id, deform } being dragged (shown before it is committed)
let cageKey = '';
let cageCache = null;
let liveSent = 0;
function shapeCage() {
  const id = state.settings.shapeEdit;
  const shape = id && state.shapes.find((x) => x.id === id);
  if (!shape) return null;
  const key = JSON.stringify([id, shape, (state.groups || []).find((g) => g.id === shape.group), shape.type === 'mesh' && !!media.get(shape.model)?.data]);
  if (key !== cageKey) {
    cageKey = key;
    cageCache = RS.cageFor(state, media, id);
  }
  return cageCache;
}

// patch: { deform } (corners), { outline } (polygon vertices) or { bend } (curved plane).
function showDeform(patch) {
  if (!patch) return;
  const id = state.settings.shapeEdit;
  editDeform = { id, patch };
  state = RS.withPatch(state, id, patch);
  rebuildSoon();
  const now = performance.now();
  if (now - liveSent > 60) {
    liveSent = now;
    RS.sendPatch(window.pm.call, id, patch, { live: true });
  }
}

/** Image point that the warp moves to screen point p (Newton's method on the warp). */
function unwarp(w, p) {
  let q = [p[0], p[1]];
  for (let it = 0; it < 20; it++) {
    const f = W.evaluate(w, q[0], q[1]);
    const e = [f[0] - p[0], f[1] - p[1]];
    if (Math.hypot(e[0], e[1]) < 1e-7) break;
    const h = 1e-4;
    const fx = W.evaluate(w, q[0] + h, q[1]);
    const fy = W.evaluate(w, q[0], q[1] + h);
    const a = (fx[0] - f[0]) / h;
    const b = (fy[0] - f[0]) / h;
    const c = (fx[1] - f[1]) / h;
    const d = (fy[1] - f[1]) / h;
    const det = a * d - b * c || 1e-12;
    q = [q[0] - (d * e[0] - b * e[1]) / det, q[1] - (-c * e[0] + a * e[1]) / det];
  }
  return q;
}

function drawWarpUi() {
  const t = editTarget();
  warpUi.style.display = t ? 'block' : 'none';
  document.body.classList.toggle('warp-edit', !!t);
  if (!t) return;
  const dpr = window.devicePixelRatio;
  const Wc = window.innerWidth;
  const Hc = window.innerHeight;
  warpUi.width = Wc * dpr;
  warpUi.height = Hc * dpr;
  const g = warpUi.getContext('2d');
  g.scale(dpr, dpr);
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(0, 229, 255, 0.8)';
  g.beginPath();
  if (t.kind === 'warp') {
    // Grid lines through the warp (curved for mesh warps).
    const w = shownWarp();
    const steps = 32;
    for (let j = 0; j <= w.rows; j++) {
      for (let k = 0; k <= steps; k++) {
        const p = W.evaluate(w, k / steps, j / w.rows);
        k ? g.lineTo(p[0] * Wc, p[1] * Hc) : g.moveTo(p[0] * Wc, p[1] * Hc);
      }
    }
    for (let i = 0; i <= w.cols; i++) {
      for (let k = 0; k <= steps; k++) {
        const p = W.evaluate(w, i / w.cols, k / steps);
        k ? g.lineTo(p[0] * Wc, p[1] * Hc) : g.moveTo(p[0] * Wc, p[1] * Hc);
      }
    }
    g.stroke();
  } else if (t.kind === 'shape') {
    g.strokeStyle = 'rgba(255, 196, 0, 0.8)';
    g.setLineDash([6, 4]);
    for (const [a, b] of t.cage.edges) {
      const p = t.toScreen(t.points[a]);
      const q = t.toScreen(t.points[b]);
      if (!Number.isFinite(p[0]) || !Number.isFinite(q[0])) continue;
      g.moveTo(p[0] * Wc, p[1] * Hc);
      g.lineTo(q[0] * Wc, q[1] * Hc);
    }
    g.stroke();
    g.setLineDash([]);
  } else {
    const ol = t.su.outline.map(t.toScreen);
    ol.forEach((p, k) => (k ? g.lineTo(p[0] * Wc, p[1] * Hc) : g.moveTo(p[0] * Wc, p[1] * Hc)));
    g.closePath();
    g.stroke();
    if (t.su.corners) {
      g.strokeStyle = 'rgba(255, 146, 43, 0.9)';
      g.setLineDash([6, 4]);
      g.beginPath();
      t.su.corners.map(t.toScreen).forEach((p, k) => (k ? g.lineTo(p[0] * Wc, p[1] * Hc) : g.moveTo(p[0] * Wc, p[1] * Hc)));
      g.closePath();
      g.stroke();
      g.setLineDash([]);
    }
  }
  t.points.forEach((pt, k) => {
    const [x, y] = t.toScreen(pt);
    if (!Number.isFinite(x)) return;
    const corner = t.isCorner(k);
    const bendDot = (t.isBend && t.isBend(k)) || (t.kind === 'shape' && t.cage.dots[k]?.kind === 'bend');
    g.fillStyle = k === selectedPoint ? '#ffffff' : bendDot ? '#ff4fd8' : corner ? '#ff922b' : t.kind === 'shape' ? '#ffc400' : '#00e5ff';
    g.beginPath();
    if (corner) g.rect(x * Wc - 6, y * Hc - 6, 12, 12);
    else g.arc(x * Wc, y * Hc, k === selectedPoint ? 8 : 6, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#000';
    g.stroke();
  });
  g.fillStyle = 'rgba(0,0,0,0.6)';
  g.fillRect(10, 10, 500, 46);
  g.fillStyle = '#fff';
  g.font = '13px sans-serif';
  const w = shownWarp();
  if (t.kind === 'shape') {
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillRect(10, 56, 500, 20);
    g.fillStyle = '#fff';
    g.fillText(`Reshape ${t.cage.id}: drag a ${t.cage.polygon ? 'vertex' : 'corner'} (${t.cage.dots[selectedPoint]?.name || ''} selected) or use the arrow keys`, 18, 28);
    g.fillText(`Shift = 10 px, Alt = 0.2 px, Tab = next point, ${t.cage.polygon ? 'Ins/Del = add/remove vertex' : 'R = reset point'}, Esc = done`, 18, 46);
    g.fillText(t.cage.polygon ? 'Vertices stay in the polygon\'s plane' : 'PageUp / PageDown = 5 mm away from / toward the projector', 18, 68);
    return;
  }
  g.fillText(t.kind === 'warp' ? `Touch-up ${w.cols}x${w.rows}: drag a point, or click it and use the arrow keys` : t.su.bend ? `Curved surface ${t.su.id}: corners (square), bend point (pink)` : `Surface ${t.su.id}: outline (round), content corners (square)`, 18, 28);
  g.fillText(`Shift = 10 px, Alt = 0.2 px, Tab = next point,${t.kind === 'warp' ? ' R = reset,' : t.kind === 'surface' && !t.su.bend ? ' Ins/Del = add/remove point,' : ''} Esc = done`, 18, 46);
}

function nearestPoint(x, y) {
  const t = editTarget();
  if (!t) return -1;
  let best = -1;
  let bd = 30;
  t.points.forEach((p, k) => {
    const [u, v] = t.toScreen(p);
    const d = Math.hypot(u * window.innerWidth - x, v * window.innerHeight - y);
    if (d < bd) {
      bd = d;
      best = k;
    }
  });
  return best;
}

/** Move point k: to screen position (x, y) (absolute) or by (x, y) screen fractions. */
function movePoint(k, x, y, { absolute = false } = {}) {
  const t = editTarget();
  if (!t) return;
  const scr = t.toScreen(t.points[k]);
  const target = absolute ? [x, y] : [scr[0] + x, scr[1] + y];
  const p = t.fromScreen(target);
  if (t.kind === 'shape') {
    showDeform(RS.dragDot(t.cage, k, camera, p[0] * 2 - 1, 1 - p[1] * 2));
    drawWarpUi();
    return;
  }
  if (t.kind === 'warp') {
    const w = JSON.parse(JSON.stringify(shownWarp()));
    w.points[k] = p;
    w.enabled = true;
    editWarp = w;
  } else {
    const su = JSON.parse(JSON.stringify(t.su));
    if (su.bend) {
      // Moving a corner drags the bend point along, so the curve keeps its shape.
      if (k === 4) su.bend = p;
      else {
        const before = GEO.curvedQuad(su.corners, null)(0.5, 0.5);
        su.corners[k] = p;
        const after = GEO.curvedQuad(su.corners, null)(0.5, 0.5);
        su.bend = [su.bend[0] + after[0] - before[0], su.bend[1] + after[1] - before[1]];
      }
      su.outline = GEO.curvedQuadOutline(su.corners, su.bend);
    } else {
      const n = su.outline.length;
      if (k < n) su.outline[k] = p;
      else su.corners[k - n] = p;
    }
    editSurface = su;
  }
  drawWarpUi();
  if (t.kind === 'surface') rebuildSoon();
}

let rebuildTimer = null;
function rebuildSoon() {
  if (rebuildTimer) return;
  rebuildTimer = requestAnimationFrame(() => {
    rebuildTimer = null;
    const live = editSurface;
    if (live) state = { ...state, surfaces: state.surfaces.map((x) => (x.id === live.id ? live : x)) };
    rebuild();
  });
}

async function commitEdit() {
  if (editDeform) {
    const { id, patch } = editDeform;
    await RS.sendPatch(window.pm.call, id, patch);
    editDeform = null;
  }
  if (editWarp) {
    const w = editWarp;
    await window.pm.call('setWarp', { enabled: true, cols: w.cols, rows: w.rows, points: w.points });
    editWarp = null;
  }
  if (editSurface) {
    const su = editSurface;
    await window.pm.call('patchSurface', su.id, su.bend ? { corners: su.corners, bend: su.bend } : { outline: su.outline, ...(su.corners ? { corners: su.corners } : {}) });
    editSurface = null;
  }
}

warpUi.addEventListener('mousedown', (e) => {
  const k = nearestPoint(e.clientX, e.clientY);
  if (k < 0) return;
  selectedPoint = k;
  dragging = true;
  drawWarpUi();
});
window.addEventListener('mousemove', (e) => {
  if (!dragging || !editTarget()) return;
  movePoint(selectedPoint, e.clientX / window.innerWidth, e.clientY / window.innerHeight, { absolute: true });
});
window.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  commitEdit();
});
let keyTimer = null;
window.addEventListener('keydown', (e) => {
  const t = editTarget();
  if (!t) return;
  if (e.key === 'Escape') return window.pm.call('patchSettings', { warpEdit: false, surfaceEdit: null, shapeEdit: null });
  if (e.key === 'Tab') {
    e.preventDefault();
    selectedPoint = (selectedPoint + (e.shiftKey ? -1 : 1) + t.points.length) % t.points.length;
    return drawWarpUi();
  }
  if (t.kind === 'shape' && (e.key === 'r' || e.key === 'R' || e.key === 'PageUp' || e.key === 'PageDown')) {
    e.preventDefault();
    const m = (e.shiftKey ? 0.02 : e.altKey ? 0.001 : 0.005) * (e.key === 'PageUp' ? 1 : -1);
    showDeform(e.key === 'r' || e.key === 'R' ? RS.resetDot(t.cage, selectedPoint) : RS.pushDot(t.cage, selectedPoint, camera, m));
    drawWarpUi();
    clearTimeout(keyTimer);
    keyTimer = setTimeout(() => {
      keyTimer = null;
      commitEdit();
    }, 400);
    return;
  }
  if (e.key === 'Insert' || e.key === '+' || e.key === 'Delete' || e.key === 'Backspace') {
    const add = e.key === 'Insert' || e.key === '+';
    e.preventDefault();
    if (t.kind === 'shape') {
      showDeform(add ? RS.insertVertex(t.cage, selectedPoint) : RS.removeVertex(t.cage, selectedPoint));
      commitEdit();
    } else if (t.kind === 'surface' && !t.su.bend && selectedPoint < t.su.outline.length) {
      const o = t.su.outline.map((p) => p.slice());
      if (add) {
        const a = o[selectedPoint];
        const b = o[(selectedPoint + 1) % o.length];
        o.splice(selectedPoint + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
        selectedPoint++;
      } else if (o.length > 3) o.splice(selectedPoint, 1);
      else return;
      editSurface = { ...JSON.parse(JSON.stringify(t.su)), outline: o };
      rebuildSoon();
      commitEdit();
    }
    return drawWarpUi();
  }
  if (t.kind === 'warp' && (e.key === 'r' || e.key === 'R')) {
    const w = shownWarp();
    return window.pm.call('setWarp', { ...W.identity(w.cols, w.rows) });
  }
  const step = (e.shiftKey ? 10 : e.altKey ? 0.2 : 1) * window.devicePixelRatio;
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!d) return;
  e.preventDefault();
  const px = window.innerWidth * window.devicePixelRatio;
  const py = window.innerHeight * window.devicePixelRatio;
  movePoint(selectedPoint, (d[0] * step) / px, (d[1] * step) / py);
  // One undo step per burst of key presses.
  clearTimeout(keyTimer);
  keyTimer = setTimeout(() => {
    keyTimer = null;
    commitEdit();
  }, 400);
});
window.addEventListener('resize', () => drawWarpUi());

media.onLoaded = () => rebuild();
window.pm.onState((s) => {
  state = s;
  if (!dragging && !keyTimer) {
    editWarp = null;
    editSurface = null;
    editDeform = null;
  } else if (editDeform && s.settings.shapeEdit === editDeform.id) state = RS.withPatch(s, editDeform.id, editDeform.patch);
  const t = editTarget();
  if (t && selectedPoint >= t.points.length) selectedPoint = 0;
  drawWarpUi();
  media.html.sync((state.html || []).map((x) => x.id));
  rebuild();
});
window.pm.onMedia((list) => {
  media.sync(list);
  rebuild();
});
// Calibration dot frames are drawn on a 2D canvas over the scene, in device pixels.
const overlay = document.getElementById('calib');
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
function outputPixels() {
  return { width: Math.round(window.innerWidth * window.devicePixelRatio), height: Math.round(window.innerHeight * window.devicePixelRatio) };
}
async function showPattern(spec) {
  if (!spec) {
    overlay.style.display = 'none';
    return outputPixels();
  }
  const { width, height } = outputPixels();
  overlay.width = width;
  overlay.height = height;
  const g = overlay.getContext('2d');
  g.fillStyle = spec.background;
  g.fillRect(0, 0, width, height);
  // Dots are laid out for spec.width x spec.height; scale if the window size changed meanwhile.
  const sx = spec.width > 1 ? width / spec.width : 1;
  const sy = spec.height > 1 ? height / spec.height : 1;
  g.fillStyle = spec.color;
  if (spec.stripes) {
    // Gray-code stripes, computed in the spec's resolution and scaled to the window.
    const st = spec.stripes;
    const size = st.axis === 'x' ? spec.width : spec.height;
    const gray = (n) => n ^ (n >> 1);
    let start = -1;
    for (let i = 0; i <= size; i++) {
      let on = false;
      if (i < size) {
        const b = (gray(i) >> st.bit) & 1;
        on = st.inverse ? !b : !!b;
      }
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        if (st.axis === 'x') g.fillRect(start * sx, 0, (i - start) * sx, height);
        else g.fillRect(0, start * sy, width, (i - start) * sy);
        start = -1;
      }
    }
  }
  for (let i = 0; i < spec.points.length; i += 2) {
    g.beginPath();
    g.arc(spec.points[i] * sx, spec.points[i + 1] * sy, spec.radius * Math.min(sx, sy), 0, Math.PI * 2);
    g.fill();
  }
  overlay.style.display = 'block';
  // Wait until the frame has actually been presented.
  await nextFrame();
  await nextFrame();
  return { width, height };
}

// Drawing overlay: rectangles, lines, grids, points and text in projector image coordinates
// (u = 0..1 left to right, v = 0..1 top to bottom), over the scene or instead of it.
const draw = document.getElementById('draw');
let drawing = { mode: 'over', items: [] };
function renderDrawing() {
  const { width: W, height: H } = outputPixels();
  if (!drawing.items.length && drawing.mode !== 'replace') {
    draw.style.display = 'none';
    return;
  }
  draw.width = W;
  draw.height = H;
  const g = draw.getContext('2d');
  g.clearRect(0, 0, W, H);
  if (drawing.mode === 'replace') {
    g.fillStyle = drawing.background || '#000000';
    g.fillRect(0, 0, W, H);
  }
  const px = (u) => u * W;
  const py = (v) => v * H;
  for (const it of drawing.items) {
    const color = it.color || '#ffffff';
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = it.width || 2;
    if (it.type === 'rect') {
      const x = px(Math.min(it.u0, it.u1));
      const y = py(Math.min(it.v0, it.v1));
      const w = Math.abs(px(it.u1) - px(it.u0));
      const h = Math.abs(py(it.v1) - py(it.v0));
      if (it.fill) g.fillRect(x, y, w, h);
      else g.strokeRect(x, y, w, h);
    } else if (it.type === 'line') {
      g.beginPath();
      g.moveTo(px(it.u0), py(it.v0));
      g.lineTo(px(it.u1), py(it.v1));
      g.stroke();
    } else if (it.type === 'grid') {
      const [u0, u1, v0, v1] = [it.u0 ?? 0, it.u1 ?? 1, it.v0 ?? 0, it.v1 ?? 1];
      g.beginPath();
      for (let i = 0; i <= it.cols; i++) {
        const x = px(u0 + ((u1 - u0) * i) / it.cols);
        g.moveTo(x, py(v0));
        g.lineTo(x, py(v1));
      }
      for (let j = 0; j <= it.rows; j++) {
        const y = py(v0 + ((v1 - v0) * j) / it.rows);
        g.moveTo(px(u0), y);
        g.lineTo(px(u1), y);
      }
      g.stroke();
    } else if (it.type === 'point') {
      g.beginPath();
      g.arc(px(it.u), py(it.v), it.radius || 6, 0, Math.PI * 2);
      g.fill();
    } else if (it.type === 'text') {
      g.font = `${it.size || 24}px sans-serif`;
      g.textBaseline = 'top';
      g.fillText(String(it.text ?? ''), px(it.u), py(it.v));
    }
  }
  draw.style.display = 'block';
}
window.addEventListener('resize', () => renderDrawing());

window.pm.onRequest(async (channel, payload) => {
  if (channel === 'screenshot') {
    if (overlay.style.display === 'block') return overlay.toDataURL('image/png');
    render(); // draw a fresh frame so the drawing buffer is valid for toDataURL
    if (draw.style.display !== 'block') return canvas.toDataURL('image/png');
    const c = document.createElement('canvas');
    c.width = canvas.width;
    c.height = canvas.height;
    const g = c.getContext('2d');
    g.drawImage(canvas, 0, 0);
    g.drawImage(draw, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }
  if (channel === 'overlay:set') {
    drawing = payload || { mode: 'over', items: [] };
    renderDrawing();
    await nextFrame();
    await nextFrame();
    return true;
  }
  if (channel === 'calib:size') return outputPixels();
  if (channel === 'calib:show') return showPattern(payload);
  throw new Error(`Unknown request ${channel}`);
});
window.addEventListener('resize', resize);
// Short on-screen message, e.g. after a hotkey moved the window. Not included in screenshots (DOM, not canvas).
let toastTimer = null;
window.pm.onToast((text) => {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.style.opacity = 1;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.style.opacity = 0), 1500);
});
setTimeout(() => (document.getElementById('hint').style.opacity = 0), 3000);

resize();
rebuild();
drawWarpUi();
renderer.setAnimationLoop((t) => {
  media.update(performance.now());
  render();
});
