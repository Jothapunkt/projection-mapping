// Config window: edit shapes, faces, projector and output settings, preview the scene,
// manage media and run the webcam used for the feedback loop.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MediaCache, buildShapes, disposeGroup, applyProjector, facesFor } from '../shared/scene.js';

const pm = window.pm;
const info = await pm.info();
let state = await pm.getState();
let mediaList = await pm.listMedia();
let displayList = await pm.displays();
let selectedId = state.shapes[0]?.id || null;
let view = 'orbit';

const $ = (id) => document.getElementById(id);
document.getElementById('apiInfo').textContent = `API: ${info.apiBase}/api`;
document.getElementById('apiInfo').title = `Project: ${info.project}\nMedia: ${info.mediaDir}`;

// ---------------------------------------------------------------------------------------------
// Tiny DOM helpers with two-way bindings. Inputs are refreshed from state on every change,
// except the one that currently has focus, so typing is never interrupted.
// ---------------------------------------------------------------------------------------------
let bindings = [];
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}

function input(type, get, set, attrs = {}) {
  const el = h('input', { type, ...attrs });
  const read = () => (type === 'checkbox' ? el.checked : type === 'number' ? parseFloat(el.value) : el.value);
  const write = () => {
    const v = get();
    if (type === 'checkbox') el.checked = !!v;
    else el.value = v ?? '';
  };
  el.addEventListener(type === 'checkbox' || type === 'color' ? 'change' : 'input', () => {
    const v = read();
    if (type === 'number' && !Number.isFinite(v)) return;
    set(v);
  });
  if (type === 'color') el.addEventListener('input', () => set(read()));
  write();
  bindings.push({ el, write });
  return el;
}

function select(options, get, set) {
  const el = h('select', {}, options.map(([value, label]) => h('option', { value }, label)));
  el.addEventListener('change', () => set(el.value));
  const write = () => (el.value = get() ?? '');
  write();
  bindings.push({ el, write });
  return el;
}

const field = (label, ...controls) => h('div', { class: 'field' }, h('label', {}, label), h('div', { class: 'vec' }, controls));

function vecField(label, get, set, step = 0.01) {
  return field(
    label,
    ['x', 'y', 'z'].map((axis) =>
      input('number', () => round(get()[axis]), (v) => set({ [axis]: v }), { step, title: axis.toUpperCase() })
    )
  );
}
const round = (v) => Math.round(v * 10000) / 10000;

function refreshBindings() {
  for (const b of bindings) if (b.el !== document.activeElement) b.write();
}

// ---------------------------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------------------------
const selected = () => state.shapes.find((s) => s.id === selectedId) || null;
const patchShape = (id, patch) => pm.call('patchShape', id, patch);

function renderShapeList() {
  const ul = $('shapeList');
  ul.replaceChildren(
    ...state.shapes.map((s) =>
      h(
        'li',
        { class: s.id === selectedId ? 'selected' : '', onclick: () => select_(s.id) },
        h('span', {}, `${s.visible ? '' : '(hidden) '}${s.name || s.id}`),
        h('span', { class: 'type' }, `${s.id} · ${s.type}`)
      )
    )
  );
}

function renderOutputPanel() {
  const el = $('outputPanel');
  const outDisplay = displayList.find((d) => d.output);
  el.replaceChildren(
    field(
      'Display',
      select(
        displayList.map((d) => [String(d.id), `${d.number <= 3 ? `F${d.number} · ` : ''}${d.label}${d.primary ? ' · main' : ''} · ${d.pixels.width}×${d.pixels.height}`]),
        () => String(outDisplay?.id ?? ''),
        (v) => pm.setOutput({ displayId: v, fullscreen: true })
      )
    ),
    h('div', { class: 'row' },
      h('button', { onclick: () => pm.setOutput({ fullscreen: true }) }, 'Fullscreen'),
      h('button', { onclick: () => pm.setOutput({ fullscreen: false }) }, 'Windowed')),
    h('div', { class: 'muted small' }, 'Hotkeys (in either window): F1–F3 move the output to monitor 1–3, F11 toggles fullscreen.'),
    field('Test pattern', input('checkbox', () => state.settings.testPattern, (v) => pm.call('patchSettings', { testPattern: v }))),
    field('Edges', input('checkbox', () => state.settings.showEdges, (v) => pm.call('patchSettings', { showEdges: v }))),
    field('Blackout', input('checkbox', () => state.settings.blackout, (v) => pm.call('patchSettings', { blackout: v }))),
    field('Background', input('color', () => state.settings.background, (v) => pm.call('patchSettings', { background: v })))
  );
}

function renderProjectorPanel() {
  const p = () => state.projector;
  const set = (patch) => pm.call('patchProjector', patch);
  $('projectorPanel').replaceChildren(
    vecField('Position (m)', () => p().position, (v) => set({ position: v }), 0.01),
    vecField('Rotation (°)', () => p().rotation, (v) => set({ rotation: v }), 0.1),
    field('V. FOV (°)', input('number', () => round(p().fov), (v) => set({ fov: v }), { step: 0.1 })),
    field('Lens shift',
      input('number', () => round(p().lensShift.x), (v) => set({ lensShift: { x: v } }), { step: 0.01, title: 'X' }),
      input('number', () => round(p().lensShift.y), (v) => set({ lensShift: { y: v } }), { step: 0.01, title: 'Y' })),
    h('div', { class: 'row' },
      h('button', {
        onclick: () => {
          const s = selected();
          pm.lookAt(s ? s.position : { x: 0, y: 0, z: 0 });
        },
      }, 'Aim at selected shape'))
  );
}

const FACE_LABELS = { front: 'Front (+Z)', back: 'Back (−Z)', left: 'Left (−X)', right: 'Right (+X)', top: 'Top (+Y)', bottom: 'Bottom (−Y)', side: 'Side' };

function faceEditor(shape, face) {
  const f = () => selected()?.faces[face] || {};
  const set = (patch) => patchShape(shape.id, { faces: { [face]: patch } });
  const kind = shape.faces[face].kind;
  const mediaOptions = [['', '— choose —'], ...mediaList.map((m) => [m.name, m.name])];
  return h('div', { class: 'face' },
    h('div', { class: 'face-title' }, FACE_LABELS[face] || face,
      select([['color', 'Color'], ['media', 'Image / GIF / video'], ['off', 'Off (black)']], () => f().kind, (v) => set({ kind: v }))),
    kind !== 'off' ? field(kind === 'media' ? 'Fallback' : 'Color', input('color', () => f().color, (v) => set({ color: v }))) : null,
    kind === 'media' ? field('Media', select(mediaOptions, () => f().media, (v) => set({ media: v || null }))) : null,
    kind === 'media' ? field('Fit', select([['stretch', 'Stretch'], ['cover', 'Cover (crop)'], ['contain', 'Contain (letterbox)']], () => f().fit, (v) => set({ fit: v }))) : null,
    kind === 'media' ? field('Rotate (°)', input('number', () => f().rotation, (v) => set({ rotation: v }), { step: 90 })) : null,
    kind !== 'off' ? field('Brightness', input('range', () => f().brightness, (v) => set({ brightness: parseFloat(v) }), { min: 0, max: 1, step: 0.01 })) : null,
    h('div', { class: 'row' }, h('button', { class: 'small', onclick: () => pm.call('setFaces', shape.id, 'all', f()) }, 'Copy to all faces'))
  );
}

function renderInspector() {
  const el = $('inspector');
  const s = selected();
  if (!s) return el.replaceChildren(h('p', { class: 'muted' }, 'Select or add a shape.'));
  const get = () => selected() || s;
  const set = (patch) => patchShape(s.id, patch);
  el.replaceChildren(...[
    field('Name', input('text', () => get().name, (v) => set({ name: v }), { placeholder: s.id })),
    field('Visible', input('checkbox', () => get().visible, (v) => set({ visible: v }))),
    vecField('Position (m)', () => get().position, (v) => set({ position: v }), 0.005),
    vecField('Rotation (°)', () => get().rotation, (v) => set({ rotation: v }), 0.5),
    s.type === 'cuboid'
      ? vecField('Size (m)', () => get().size, (v) => set({ size: v }), 0.005)
      : [
          field('Radius (m)', input('number', () => round(get().radius), (v) => set({ radius: v }), { step: 0.005 })),
          field('Height (m)', input('number', () => round(get().height), (v) => set({ height: v }), { step: 0.005 })),
        ],
    h('div', { class: 'row' },
      h('button', { onclick: duplicateSelected }, 'Duplicate'),
      h('button', { class: 'danger', onclick: () => pm.call('removeShape', s.id).then(() => select_(null)) }, 'Delete')),
    h('h3', {}, 'Faces'),
    (s.type === 'cuboid' ? ['front', 'back', 'left', 'right', 'top', 'bottom'] : facesFor(s.type)).map((face) => faceEditor(s, face)),
  ].flat(Infinity));
}

function renderMedia() {
  $('mediaList').replaceChildren(
    ...mediaList.map((m) => {
      const url = `${info.apiBase}/media/${encodeURIComponent(m.name)}`;
      const thumb = m.type.startsWith('video/') ? h('video', { src: url, muted: true, autoplay: true, loop: true }) : h('img', { src: url });
      return h('div', { class: 'media-item', title: `${m.name} (${Math.round(m.bytes / 1024)} KB)` },
        thumb,
        h('div', { class: 'name' }, m.name),
        h('button', { class: 'danger', title: 'Remove from library', onclick: () => pm.removeMedia(m.name) }, '×'));
    })
  );
  if (!mediaList.length) $('mediaList').replaceChildren(h('p', { class: 'muted small' }, 'No media yet.'));
}

// Rebuild panels only when their structure changes; otherwise just refresh values.
let structureKey = '';
function render() {
  const s = selected();
  const key = JSON.stringify([
    selectedId, s?.type, s && Object.values(s.faces).map((f) => f.kind),
    mediaList.map((m) => m.name), displayList.map((d) => [d.id, d.output]),
  ]);
  renderShapeList();
  if (key !== structureKey) {
    structureKey = key;
    bindings = [];
    renderOutputPanel();
    renderProjectorPanel();
    renderInspector();
    renderMedia();
  } else {
    refreshBindings();
  }
  rebuildScene();
}

function select_(id) {
  selectedId = id;
  render();
}

async function addShape(type) {
  const s = await pm.call('addShape', { type, position: { x: 0, y: type === 'cylinder' ? 0.2 : 0.15, z: 0 } });
  select_(s.id);
}

async function duplicateSelected() {
  const s = selected();
  if (!s) return;
  const { id, ...copy } = JSON.parse(JSON.stringify(s));
  copy.position.x += 0.1;
  copy.name = s.name ? `${s.name} copy` : '';
  const added = await pm.call('addShape', copy);
  select_(added.id);
}

$('addCuboid').onclick = () => addShape('cuboid');
$('addCylinder').onclick = () => addShape('cylinder');
$('addMedia').onclick = () => pm.importMedia();
$('undo').onclick = () => pm.call('undo');
$('redo').onclick = () => pm.call('redo');
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
  if (document.activeElement?.tagName === 'INPUT' && document.activeElement.type === 'text') return;
  e.preventDefault();
  pm.call(e.shiftKey ? 'redo' : 'undo');
});

// ---------------------------------------------------------------------------------------------
// 3D preview
// ---------------------------------------------------------------------------------------------
const canvas = $('preview');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setScissorTest(true);

const media = new MediaCache(info.apiBase);
const scene = new THREE.Scene();
const helpers = new THREE.Group();
scene.add(helpers);
const grid = new THREE.GridHelper(4, 40, 0x555a66, 0x2c2f36);
helpers.add(grid, new THREE.AxesHelper(0.3));

const orbitCam = new THREE.PerspectiveCamera(45, 1, 0.01, 100);
orbitCam.position.set(1.6, 1.3, 2.4);
const controls = new OrbitControls(orbitCam, canvas);
controls.target.set(0, 0.2, 0);
controls.update();

const projCam = new THREE.PerspectiveCamera();
const frustumCam = new THREE.PerspectiveCamera(); // same as projCam but with a short far plane for drawing
const projHelper = new THREE.CameraHelper(frustumCam);
const projBody = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.1), new THREE.MeshBasicMaterial({ color: 0xdddddd, wireframe: true }));
helpers.add(projHelper, projBody);

let shapes = null;
let selectionBox = null;
function rebuildScene() {
  if (shapes) {
    scene.remove(shapes);
    disposeGroup(shapes);
  }
  shapes = buildShapes(state, media, { edges: true, edgeColor: 0x222222 });
  scene.add(shapes);
  if (selectionBox) {
    helpers.remove(selectionBox);
    selectionBox.dispose();
    selectionBox = null;
  }
  const mesh = shapes.getObjectByName(selectedId);
  if (mesh) {
    selectionBox = new THREE.BoxHelper(mesh, 0x4dabf7);
    helpers.add(selectionBox);
  }
}
media.onLoaded = () => rebuildScene();

function outputAspect() {
  const d = displayList.find((x) => x.output);
  return d ? d.bounds.width / d.bounds.height : 16 / 9;
}

function renderPreview() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.floor(w * renderer.getPixelRatio()) || canvas.height !== Math.floor(h * renderer.getPixelRatio())) {
    renderer.setSize(w, h, false);
  }
  const aspect = outputAspect();
  applyProjector(projCam, state.projector, aspect);
  applyProjector(frustumCam, { ...state.projector, far: Math.min(state.projector.far, 3) }, aspect);
  projHelper.update();
  projBody.position.copy(projCam.position);
  projBody.quaternion.copy(projCam.quaternion);
  media.update(performance.now());

  renderer.setViewport(0, 0, w, h);
  renderer.setScissor(0, 0, w, h);
  renderer.setClearColor(0x101114, 1);
  renderer.clear();
  if (view === 'orbit') {
    orbitCam.aspect = w / h;
    orbitCam.updateProjectionMatrix();
    helpers.visible = true;
    renderer.render(scene, orbitCam);
  } else if (view === 'projector') {
    // Letterbox to the projector's aspect ratio, black like the real output.
    let vw = w;
    let vh = w / aspect;
    if (vh > h) {
      vh = h;
      vw = h * aspect;
    }
    const x = (w - vw) / 2;
    const y = (h - vh) / 2;
    renderer.setViewport(x, y, vw, vh);
    renderer.setScissor(x, y, vw, vh);
    renderer.setClearColor(state.settings.blackout ? '#000000' : state.settings.background, 1);
    renderer.clear();
    helpers.visible = false;
    if (!state.settings.blackout) renderer.render(scene, projCam);
  }
}
renderer.setAnimationLoop(renderPreview);

// Click to select in the 3D view.
const raycaster = new THREE.Raycaster();
let downAt = null;
canvas.addEventListener('pointerdown', (e) => (downAt = [e.clientX, e.clientY]));
canvas.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4 || view !== 'orbit') return;
  const r = canvas.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), orbitCam);
  const hit = raycaster.intersectObjects(shapes.children, false)[0];
  if (hit) select_(hit.object.userData.shapeId);
});

document.querySelectorAll('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    view = b.dataset.view;
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    $('webcamLarge').style.display = view === 'webcam' ? 'block' : 'none';
    canvas.style.display = view === 'webcam' ? 'none' : 'block';
    controls.enabled = view === 'orbit';
    $('viewHint').textContent =
      view === 'orbit' ? 'Drag to orbit, right-drag to pan, scroll to zoom, click a shape to select it'
      : view === 'projector' ? 'What the projector output shows' : 'Live webcam image';
  })
);

// ---------------------------------------------------------------------------------------------
// Webcam
// ---------------------------------------------------------------------------------------------
const video = $('webcam');
let stream = null;
let webcamOpts = JSON.parse(localStorage.getItem('webcam') || '{}');

async function startWebcam(opts = webcamOpts) {
  webcamOpts = { ...webcamOpts, ...opts };
  localStorage.setItem('webcam', JSON.stringify(webcamOpts));
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: webcamOpts.deviceId ? { exact: webcamOpts.deviceId } : undefined,
        width: { ideal: webcamOpts.width || 1920 },
        height: { ideal: webcamOpts.height || 1080 },
      },
      audio: false,
    });
  } catch (err) {
    $('webcamInfo').textContent = `No webcam: ${err.message}`;
    if (webcamOpts.deviceId) {
      delete webcamOpts.deviceId;
      return startWebcam({});
    }
    return null;
  }
  video.srcObject = stream;
  $('webcamLarge').srcObject = stream;
  await new Promise((r) => (video.readyState >= 1 ? r() : (video.onloadedmetadata = r)));
  const settings = stream.getVideoTracks()[0].getSettings();
  webcamOpts.deviceId = settings.deviceId;
  $('webcamInfo').textContent = `${settings.width}×${settings.height}`;
  await refreshWebcamDevices();
  return settings;
}

async function webcamDevices() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'videoinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
}

async function refreshWebcamDevices() {
  const devs = await webcamDevices();
  const sel = $('webcamSelect');
  sel.replaceChildren(...devs.map((d) => h('option', { value: d.deviceId }, d.label)));
  if (!devs.length) sel.replaceChildren(h('option', {}, 'No camera found'));
  sel.value = webcamOpts.deviceId || '';
}
$('webcamSelect').addEventListener('change', (e) => startWebcam({ deviceId: e.target.value }));
navigator.mediaDevices.addEventListener('devicechange', refreshWebcamDevices);

function grabWebcam({ format = 'jpeg', quality = 85, maxWidth = 0 } = {}) {
  if (!stream || !video.videoWidth) throw new Error('Webcam is not running');
  let w = video.videoWidth;
  let hgt = video.videoHeight;
  if (maxWidth > 0 && w > maxWidth) {
    hgt = Math.round((hgt * maxWidth) / w);
    w = maxWidth;
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hgt;
  c.getContext('2d').drawImage(video, 0, 0, w, hgt);
  return format === 'png' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', Math.max(0.1, Math.min(1, quality / 100)));
}

pm.onRequest(async (channel, payload) => {
  if (channel === 'webcam:frame') return grabWebcam(payload);
  if (channel === 'webcam:devices') return { current: webcamOpts.deviceId || null, devices: await webcamDevices() };
  if (channel === 'webcam:set') return startWebcam(payload);
  throw new Error(`Unknown request ${channel}`);
});

// ---------------------------------------------------------------------------------------------
// State sync
// ---------------------------------------------------------------------------------------------
pm.onState((s) => {
  state = s;
  if (selectedId && !state.shapes.some((x) => x.id === selectedId)) selectedId = state.shapes[0]?.id || null;
  render();
});
pm.onMedia((list) => {
  mediaList = list;
  media.sync(list.map((m) => m.name));
  render();
});
pm.onToast((text) => {
  $('viewHint').textContent = text;
});
pm.onDisplays((list) => {
  displayList = list;
  render();
});

render();
startWebcam();
