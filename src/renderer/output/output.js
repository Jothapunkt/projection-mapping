// Output window: renders the scene through the projector camera, fullscreen on the projector.
import * as THREE from 'three';
import { MediaCache, buildShapes, disposeGroup, applyProjector, hexToVec3 } from '../shared/scene.js';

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

function rebuild() {
  if (shapes) {
    scene.remove(shapes);
    disposeGroup(shapes);
  }
  shapes = buildShapes(state, media);
  scene.add(shapes);
  const bg = hexToVec3(state.settings.background);
  renderer.setClearColor(new THREE.Color(bg.x, bg.y, bg.z), 1);
}

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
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
    renderer.render(scene, camera);
    return;
  }
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  if (!warpTarget || warpTarget.width !== size.x || warpTarget.height !== size.y) {
    if (warpTarget) warpTarget.dispose();
    warpTarget = new THREE.WebGLRenderTarget(size.x, size.y, { samples: 4 });
  }
  renderer.setRenderTarget(warpTarget);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  warpMesh.material.map = warpTarget.texture;
  const bg = hexToVec3(state.settings.background);
  warpScene.background = new THREE.Color(bg.x, bg.y, bg.z);
  renderer.render(warpScene, warpCamera);
}

// Editing on the projector (settings.warpEdit): drag a point with the mouse, or select one (click,
// Tab) and move it with the arrow keys (Shift = 10 px, Alt = 0.2 px). Esc ends editing.
const warpUi = document.getElementById('warpui');
let selectedPoint = 0;
let dragging = false;
const editing = () => !!state.settings.warpEdit;
const shownWarp = () => currentWarp() || W.identity(1, 1);

function drawWarpUi() {
  const on = editing();
  warpUi.style.display = on ? 'block' : 'none';
  document.body.classList.toggle('warp-edit', on);
  if (!on) return;
  const dpr = window.devicePixelRatio;
  const Wc = window.innerWidth;
  const Hc = window.innerHeight;
  warpUi.width = Wc * dpr;
  warpUi.height = Hc * dpr;
  const g = warpUi.getContext('2d');
  g.scale(dpr, dpr);
  const w = shownWarp();
  const pt = (i, j) => w.points[j * (w.cols + 1) + i];
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(0, 229, 255, 0.8)';
  // Grid lines through the warp (curved for mesh warps).
  const steps = 32;
  g.beginPath();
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
  for (let j = 0; j <= w.rows; j++) {
    for (let i = 0; i <= w.cols; i++) {
      const k = j * (w.cols + 1) + i;
      const [x, y] = pt(i, j);
      g.fillStyle = k === selectedPoint ? '#ff922b' : '#00e5ff';
      g.beginPath();
      g.arc(x * Wc, y * Hc, k === selectedPoint ? 9 : 7, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#000';
      g.stroke();
    }
  }
  g.fillStyle = 'rgba(0,0,0,0.6)';
  g.fillRect(10, 10, 470, 46);
  g.fillStyle = '#fff';
  g.font = '13px sans-serif';
  g.fillText(`Touch-up ${w.cols}x${w.rows}: drag a point, or click it and use the arrow keys`, 18, 28);
  g.fillText('Shift = 10 px, Alt = 0.2 px, Tab = next point, R = reset, Esc = done', 18, 46);
}

function nearestPoint(x, y) {
  const w = shownWarp();
  let best = -1;
  let bd = 30;
  w.points.forEach(([u, v], k) => {
    const d = Math.hypot(u * window.innerWidth - x, v * window.innerHeight - y);
    if (d < bd) {
      bd = d;
      best = k;
    }
  });
  return best;
}

function movePoint(k, x, y, { absolute = false } = {}) {
  const w = JSON.parse(JSON.stringify(shownWarp()));
  const p = w.points[k];
  if (absolute) {
    p[0] = x;
    p[1] = y;
  } else {
    p[0] += x;
    p[1] += y;
  }
  w.enabled = true;
  editWarp = w;
  drawWarpUi();
}

async function commitWarp() {
  if (!editWarp) return;
  const w = editWarp;
  await window.pm.call('setWarp', { enabled: true, cols: w.cols, rows: w.rows, points: w.points });
  editWarp = null;
}

warpUi.addEventListener('mousedown', (e) => {
  const k = nearestPoint(e.clientX, e.clientY);
  if (k < 0) return;
  selectedPoint = k;
  dragging = true;
  drawWarpUi();
});
window.addEventListener('mousemove', (e) => {
  if (!dragging || !editing()) return;
  movePoint(selectedPoint, e.clientX / window.innerWidth, e.clientY / window.innerHeight, { absolute: true });
});
window.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  commitWarp();
});
let keyTimer = null;
window.addEventListener('keydown', (e) => {
  if (!editing()) return;
  const w = shownWarp();
  if (e.key === 'Escape') return window.pm.call('patchSettings', { warpEdit: false });
  if (e.key === 'Tab') {
    e.preventDefault();
    selectedPoint = (selectedPoint + (e.shiftKey ? -1 : 1) + w.points.length) % w.points.length;
    return drawWarpUi();
  }
  if (e.key === 'r' || e.key === 'R') return window.pm.call('setWarp', { ...W.identity(w.cols, w.rows) });
  const step = (e.shiftKey ? 10 : e.altKey ? 0.2 : 1) * window.devicePixelRatio;
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!d) return;
  e.preventDefault();
  const px = (window.innerWidth * window.devicePixelRatio);
  const py = (window.innerHeight * window.devicePixelRatio);
  movePoint(selectedPoint, (d[0] * step) / px, (d[1] * step) / py);
  // One undo step per burst of key presses.
  clearTimeout(keyTimer);
  keyTimer = setTimeout(() => {
    keyTimer = null;
    commitWarp();
  }, 400);
});
window.addEventListener('resize', () => drawWarpUi());

media.onLoaded = () => rebuild();
window.pm.onState((s) => {
  state = s;
  if (!dragging && !keyTimer) editWarp = null;
  const w = shownWarp();
  if (selectedPoint >= w.points.length) selectedPoint = 0;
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
