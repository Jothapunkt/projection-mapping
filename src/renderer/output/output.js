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

function render() {
  applyProjector(camera, state.projector, window.innerWidth / window.innerHeight);
  if (state.settings.blackout) {
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
  } else {
    renderer.render(scene, camera);
  }
}

media.onLoaded = () => rebuild();
window.pm.onState((s) => {
  state = s;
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
renderer.setAnimationLoop((t) => {
  media.update(performance.now());
  render();
});
