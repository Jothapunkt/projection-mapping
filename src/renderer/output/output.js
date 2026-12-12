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
  rebuild();
});
window.pm.onMedia((list) => {
  media.sync(list.map((m) => m.name));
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

window.pm.onRequest(async (channel, payload) => {
  if (channel === 'screenshot') {
    if (overlay.style.display === 'block') return overlay.toDataURL('image/png');
    render(); // draw a fresh frame so the drawing buffer is valid for toDataURL
    return canvas.toDataURL('image/png');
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
