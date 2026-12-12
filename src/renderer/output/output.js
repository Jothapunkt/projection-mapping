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
window.pm.onRequest(async (channel) => {
  if (channel === 'screenshot') {
    render(); // draw a fresh frame so the drawing buffer is valid for toDataURL
    return canvas.toDataURL('image/png');
  }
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
