// Config window: edit shapes, faces, projector and output settings, preview the scene,
// manage media and run the webcam used for the feedback loop.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { MediaCache, buildShapes, disposeGroup, applyProjector, facesFor, faceNames } from '../shared/scene.js';
import * as RS from '../shared/reshape.js';
import { iceSnapshot, iceDiagnosis, formatCandidate } from '../shared/ice.mjs';

const pm = window.pm;
const info = await pm.info();
let state = await pm.getState();
let mediaList = await pm.listMedia();
let displayList = await pm.displays();
let selectedId = state.shapes[0]?.id || null;
let view = 'orbit';
const DEG = Math.PI / 180;

const $ = (id) => document.getElementById(id);
// Collaboration: 'off', 'host' (others edit this PC's scene) or 'guest' (this window edits another
// PC's scene; the window reloads when joining or leaving, so this is fixed for its lifetime).
let collabSt = info.collab || { role: 'off', users: [] };
const isGuest = collabSt.role === 'guest';
document.body.classList.toggle('guest', isGuest);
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

// JSON value (point lists like a lathe profile), applied when the field loses focus.
function jsonInput(get, set, attrs = {}) {
  const el = h('textarea', { rows: 3, spellcheck: false, ...attrs });
  const write = () => (el.value = JSON.stringify(get()));
  el.addEventListener('change', () => {
    try {
      set(JSON.parse(el.value));
      el.classList.remove('bad');
    } catch {
      el.classList.add('bad');
    }
  });
  write();
  bindings.push({ el, write });
  return el;
}

const isModel = (m) => m.type.startsWith('model/');
const isHtml = (m) => m.type === 'text/html';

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
        h('span', {}, `${s.visible ? '' : '(hidden) '}${s.name || s.id}`, ...othersOn(s.id).map((u) => h('span', { class: 'presence-dot', style: `background:${u.color}`, title: `${u.name} has this selected` }))),
        h('span', { class: 'type' }, `${s.id} · ${s.type}`)
      )
    )
  );
}

function renderOutputPanel() {
  const el = $('outputPanel');
  const outDisplay = displayList.find((d) => d.output);
  el.replaceChildren(
    isGuest ? h('div', { class: 'muted small' }, `The projector is connected to ${collabSt.host}; its monitor and fullscreen are set there.`) : null,
    isGuest ? null : field(
      'Display',
      select(
        displayList.map((d) => [String(d.id), `${d.number <= 3 ? `F${d.number} · ` : ''}${d.label}${d.primary ? ' · main' : ''} · ${d.pixels.width}×${d.pixels.height}`]),
        () => String(outDisplay?.id ?? ''),
        (v) => pm.setOutput({ displayId: v, fullscreen: true })
      )
    ),
    isGuest ? null : h('div', { class: 'row' },
      h('button', { onclick: () => pm.setOutput({ fullscreen: true }) }, 'Fullscreen'),
      h('button', { onclick: () => pm.setOutput({ fullscreen: false }) }, 'Windowed')),
    isGuest ? null : h('div', { class: 'muted small' }, 'Hotkeys (in either window): F1–F3 move the output to monitor 1–3, F11 toggles fullscreen.'),
    field('Test pattern', input('checkbox', () => state.settings.testPattern, (v) => pm.call('patchSettings', { testPattern: v }))),
    field('Edges', input('checkbox', () => state.settings.showEdges, (v) => pm.call('patchSettings', { showEdges: v }))),
    field('Blackout', input('checkbox', () => state.settings.blackout, (v) => pm.call('patchSettings', { blackout: v }))),
    field('Background', input('color', () => state.settings.background, (v) => pm.call('patchSettings', { background: v }))),
    h('h3', {}, 'Touch-up (warp)'),
    h('div', { class: 'muted small' }, 'Drag the corners or a grid of the image directly on the projector. Works on top of every mapping mode.'),
    field('Edit', input('checkbox', () => state.settings.warpEdit, (v) => pm.call('patchSettings', { warpEdit: v, ...(v ? { surfaceEdit: null, shapeEdit: null } : {}) }), { title: 'Show the points on the projector; drag them with the mouse, or click one and use the arrow keys' })),
    field('Grid', select([['1', 'Corner pin (4 points)'], ['2', '2×2 mesh'], ['3', '3×3 mesh'], ['4', '4×4 mesh'], ['6', '6×6 mesh'], ['8', '8×8 mesh']],
      () => String(state.warp?.cols ?? 1), (v) => pm.call('setWarp', { cols: +v, rows: +v }))),
    field('Active', input('checkbox', () => !!state.warp?.enabled, (v) => pm.call('setWarp', { enabled: v }))),
    h('div', { class: 'row' }, h('button', { onclick: () => pm.call('setWarp', { ...globalThis.PMWarp.identity(state.warp?.cols || 1, state.warp?.rows || 1) }) }, 'Reset warp'))
  );
}

// Mapping mode: how this scene is mapped. Agents read it (pm mode) and follow that mode's recipe.
const MODES = globalThis.PMModes;
const GEO = globalThis.PMGeometry; // curved 2D surfaces
function renderModePanel() {
  const m = () => state.mapping;
  const def = MODES.byId(m().mode) || MODES.MODES[0];
  const setBudget = (patch) => pm.call('patchMapping', { budget: patch });
  $('modePanel').replaceChildren(
    h('div', { class: 'row' }, select(MODES.MODES.map((x) => [x.id, x.label]), () => m().mode, (v) => pm.call('patchMapping', { mode: v }))),
    h('div', { class: 'muted small' }, def.summary),
    def.budget ? field('Budget',
      input('number', () => m().budget.minutes, (v) => setBudget({ minutes: v }), { step: 1, min: 1, title: 'Minutes' }),
      h('span', { class: 'muted small' }, 'min'),
      input('number', () => m().budget.rounds, (v) => setBudget({ rounds: v }), { step: 1, min: 1, title: 'Look-and-fix rounds' }),
      h('span', { class: 'muted small' }, 'rounds')) : '',
    h('div', { class: 'muted small' }, `Agents read this with "pm mode" and follow ${MODES.recipe(def.id)}.`)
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
    field('Model', input('text', () => p().model, (v) => set({ model: v }), { placeholder: 'e.g. Acer P1120' })),
    field('Throw ratio',
      input('number', () => p().throwRatio?.min ?? '', (v) => set({ throwRatio: { min: v, max: Math.max(v, p().throwRatio?.max ?? v) } }), { step: 0.01, title: 'Min (zoomed out)' }),
      input('number', () => p().throwRatio?.max ?? '', (v) => set({ throwRatio: { min: Math.min(v, p().throwRatio?.min ?? v), max: v } }), { step: 0.01, title: 'Max (zoomed in)' })),
    h('div', { class: 'row' },
      h('button', {
        onclick: () => {
          const s = selected();
          pm.lookAt(s ? s.position : { x: 0, y: 0, z: 0 });
        },
      }, 'Aim at selected shape')),
    projectorMoveControls()
  );
}

// Easy projector moves: a drag handle in the 3D view (move / rotate) and nudge buttons with a step.
let projGizmo = localStorage.getItem('projGizmo') || null; // 'translate' | 'rotate' | null
let nudgeStep = JSON.parse(localStorage.getItem('projNudge') || '{"m":0.01,"deg":0.5}');
function setProjGizmo(mode) {
  projGizmo = mode;
  if (mode) localStorage.setItem('projGizmo', mode);
  else localStorage.removeItem('projGizmo');
  if (mode && view !== 'orbit') showView('orbit');
  renderProjectorPanel();
}
function nudgeProjector(kind, axis, sign) {
  const p = state.projector;
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  if (kind === 'rot') return pm.call('patchProjector', { rotation: { [axis]: Math.round((p.rotation[axis] + sign * nudgeStep.deg) * 1000) / 1000 } });
  let d = { x: 0, y: 0, z: 0 };
  if (axis === 'fwd') {
    // Along the projector's view direction (it looks down its own -Z).
    const v = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(p.rotation.x * DEG, p.rotation.y * DEG, p.rotation.z * DEG, 'YXZ'));
    d = { x: v.x, y: v.y, z: v.z };
  } else d[axis] = 1;
  return pm.call('patchProjector', { position: { x: r4(p.position.x + sign * nudgeStep.m * d.x), y: r4(p.position.y + sign * nudgeStep.m * d.y), z: r4(p.position.z + sign * nudgeStep.m * d.z) } });
}
function projectorMoveControls() {
  const btn = (label, title, fn) => h('button', { class: 'small', title, onclick: fn }, label);
  const setStep = (patch) => {
    nudgeStep = { ...nudgeStep, ...patch };
    localStorage.setItem('projNudge', JSON.stringify(nudgeStep));
  };
  const stepSel = (opts, key, unit) => {
    const el = h('select', { title: 'Step per click' }, opts.map((v) => h('option', { value: v }, `${key === 'm' ? (v < 0.01 ? `${v * 1000} mm` : `${v * 100} cm`) : `${v}°`}`)));
    el.value = String(nudgeStep[key]);
    el.addEventListener('change', () => setStep({ [key]: parseFloat(el.value) }));
    return el;
  };
  return h('div', { class: 'face' },
    h('div', { class: 'face-title' }, 'Move the projector'),
    h('div', { class: 'row' },
      h('button', { class: projGizmo === 'translate' ? 'active' : '', title: 'Arrows on the projector in the 3D view: drag one to move it along that axis (W)', onclick: () => setProjGizmo(projGizmo === 'translate' ? null : 'translate') }, 'Drag to move'),
      h('button', { class: projGizmo === 'rotate' ? 'active' : '', title: 'Rings on the projector in the 3D view: drag one to turn it (E)', onclick: () => setProjGizmo(projGizmo === 'rotate' ? null : 'rotate') }, 'Drag to turn')),
    field('Move', stepSel([0.001, 0.005, 0.01, 0.05, 0.1], 'm')),
    h('div', { class: 'row' },
      btn('← X', 'Left (−X)', () => nudgeProjector('pos', 'x', -1)), btn('X →', 'Right (+X)', () => nudgeProjector('pos', 'x', 1)),
      btn('↓ Y', 'Down', () => nudgeProjector('pos', 'y', -1)), btn('Y ↑', 'Up', () => nudgeProjector('pos', 'y', 1)),
      btn('Z −', 'Away from the viewer (−Z)', () => nudgeProjector('pos', 'z', -1)), btn('Z +', 'Toward the viewer (+Z)', () => nudgeProjector('pos', 'z', 1))),
    h('div', { class: 'row' },
      btn('Closer', 'Along its view direction, toward the objects', () => nudgeProjector('pos', 'fwd', 1)), btn('Farther', 'Along its view direction, away from the objects', () => nudgeProjector('pos', 'fwd', -1))),
    field('Turn', stepSel([0.1, 0.25, 0.5, 1, 5], 'deg')),
    h('div', { class: 'row' },
      btn('Tilt ↓', 'Pitch down', () => nudgeProjector('rot', 'x', -1)), btn('Tilt ↑', 'Pitch up', () => nudgeProjector('rot', 'x', 1)),
      btn('Pan ←', 'Yaw left', () => nudgeProjector('rot', 'y', 1)), btn('Pan →', 'Yaw right', () => nudgeProjector('rot', 'y', -1)),
      btn('Roll ↺', 'Roll counter-clockwise', () => nudgeProjector('rot', 'z', 1)), btn('Roll ↻', 'Roll clockwise', () => nudgeProjector('rot', 'z', -1))),
    h('div', { class: 'muted small' }, 'Every click is one undo step (Ctrl+Z).')
  );
}

// ---------- prebuilt widgets (src/widgets/catalog.js) ----------
const WIDGETS = globalThis.PMWidgets;
const htmlSource = (id) => (state.html || []).find((x) => x.id === id);
const isWidgetFace = (f) => f && f.kind === 'html' && htmlSource(f.html)?.kind === 'widget';
const widgetChoices = () => [
  ...WIDGETS.WIDGETS.filter((w) => w.category === 'christmas').map((w) => [w.id, `🎄 ${w.name}`]),
  ...WIDGETS.WIDGETS.filter((w) => w.category !== 'christmas').map((w) => [w.id, w.name]),
];
const safeId = (x) => String(x).replace(/[^\w.-]+/g, '_');

/** Show a widget on a shape face or a surface ({ shape, face } | { surface }), one undo step. */
function showWidget(target, widget) {
  const id = target.surface ? `w-${safeId(target.surface)}` : `w-${safeId(target.shape)}-${safeId(target.face)}`;
  const src = htmlSource(id);
  const body = { on: target.surface ? { [`surface:${target.surface}`]: true } : { [target.shape]: [target.face] } };
  if (!src || src.kind !== 'widget' || widget) body.widget = widget || (src && src.kind === 'widget' ? src.widget : 'clock');
  return pm.call('setHtml', id, body);
}

// Text typed into an option field is applied when the field loses focus (each change reloads the page).
function lazyText(get, set, attrs = {}) {
  const el = h('input', { type: attrs.type || 'text', ...attrs });
  el.addEventListener('change', () => set(el.value));
  const write = () => {
    if (document.activeElement !== el) el.value = get() ?? '';
  };
  write();
  bindings.push({ el, write });
  return el;
}

/** Widget picker and option fields for the widget source `id`. */
function widgetFields(id) {
  const src = () => htmlSource(id) || { options: {} };
  const meta = WIDGETS.get(src().widget);
  const setOpt = (key, v) => pm.call('setHtml', id, { options: { [key]: v } });
  const rows = [field('Widget', select(widgetChoices(), () => src().widget, (v) => pm.call('setHtml', id, { widget: v })))];
  if (meta) {
    rows.push(h('div', { class: 'muted small' }, meta.description));
    for (const o of meta.options) {
      const get = () => src().options?.[o.key];
      let el;
      if (o.type === 'color') el = input('color', get, (v) => setOpt(o.key, v));
      else if (o.type === 'bool') el = input('checkbox', get, (v) => setOpt(o.key, v));
      else if (o.type === 'choice') el = select(o.choices, get, (v) => setOpt(o.key, v));
      else if (o.type === 'number') el = lazyText(get, (v) => setOpt(o.key, parseFloat(v)), { type: 'number', min: o.min, max: o.max, step: o.step });
      else if (o.type === 'date') el = lazyText(get, (v) => setOpt(o.key, v), { type: 'date', title: 'Empty = today' });
      else el = lazyText(get, (v) => setOpt(o.key, v), { maxlength: 200 });
      rows.push(field(o.label, el));
    }
    rows.push(field('Detail (px)', lazyText(() => src().resolution, (v) => pm.call('setHtml', id, { resolution: parseFloat(v) }), { type: 'number', min: 64, max: 4096, step: 64, title: 'Pixels on the long side of the page; it takes the face\'s aspect' })));
  }
  return rows;
}

const FACE_LABELS = { front: 'Front (+Z)', back: 'Back (−Z)', left: 'Left (−X)', right: 'Right (+X)', top: 'Top (+Y)', bottom: 'Bottom (−Y)', side: 'Side' };

function faceEditor(shape, face) {
  const f = () => selected()?.faces[face] || {};
  const set = (patch) => patchShape(shape.id, { faces: { [face]: patch } });
  const kind = shape.faces[face].kind;
  const mediaOptions = [['', '— choose —'], ...mediaList.filter((m) => !isModel(m) && !isHtml(m)).map((m) => [m.name, m.name])];
  const htmlOptions = [['', '— choose —'], ...(state.html || []).map((x) => [x.id, `${x.id} · ${x.kind === 'url' ? x.url : x.kind === 'file' ? x.file : 'markup'}`])];
  const textured = kind === 'media' || kind === 'html';
  const widget = isWidgetFace(shape.faces[face]);
  return h('div', { class: 'face' },
    h('div', { class: 'face-title' }, FACE_LABELS[face] || face,
      select([['color', 'Color'], ['media', 'Image / GIF / video'], ['widget', 'Prebuilt widget'], ['html', 'HTML (live page)'], ['off', 'Off (black)']], () => (isWidgetFace(f()) ? 'widget' : f().kind), (v) => (v === 'widget' ? showWidget({ shape: shape.id, face }) : set({ kind: v })))),
    kind !== 'off' ? field(textured ? 'Fallback' : 'Color', input('color', () => f().color, (v) => set({ color: v }))) : null,
    kind === 'media' ? field('Media', select(mediaOptions, () => f().media, (v) => set({ media: v || null }))) : null,
    widget ? widgetFields(shape.faces[face].html) : null,
    kind === 'html' && !widget ? field('Page', select(htmlOptions, () => f().html, (v) => set({ html: v || null }))) : null,
    kind === 'html' && !widget && !(state.html || []).length ? h('p', { class: 'muted small' }, 'No HTML sources yet: add one under "HTML sources" or with pm html set.') : null,
    textured ? field('Fit', select([['stretch', 'Stretch'], ['cover', 'Cover (crop)'], ['contain', 'Contain (letterbox)']], () => f().fit, (v) => set({ fit: v }))) : null,
    textured ? field('Rotate (°)', input('number', () => f().rotation, (v) => set({ rotation: v }), { step: 90 })) : null,
    kind !== 'off' ? field('Brightness', input('range', () => f().brightness, (v) => set({ brightness: parseFloat(v) }), { min: 0, max: 1, step: 0.01 })) : null,
    h('div', { class: 'row' }, h('button', { class: 'small', onclick: () => pm.call('setFaces', shape.id, 'all', f()) }, 'Copy to all faces'))
  );
}

function groupFields(gid) {
  const g = () => (state.groups || []).find((x) => x.id === gid) || { position: {}, rotation: {} };
  return h('div', { class: 'face' },
    h('div', { class: 'face-title' }, `Group ${g().name || gid} (moves all its shapes)`),
    vecField('Position (m)', () => g().position, (v) => pm.call('patchGroup', gid, { position: v }), 0.005),
    vecField('Rotation (°)', () => g().rotation, (v) => pm.call('patchGroup', gid, { rotation: v }), 0.5),
    h('div', { class: 'row' },
      h('button', { onclick: () => pm.call('patchSettings', { solo: state.settings.solo === gid ? null : gid }) }, state.settings.solo === gid ? 'Unsolo group' : 'Solo group'),
      h('button', { onclick: () => pm.call('removeGroup', gid) }, 'Ungroup')));
}

// Size / form fields for each shape type.
function geometryFields(s, get, set) {
  const num = (label, key, step = 0.005, attrs = {}) => field(label, input('number', () => (get()[key] === undefined ? '' : round(get()[key])), (v) => set({ [key]: v }), { step, ...attrs }));
  switch (s.type) {
    case 'cuboid':
      return [vecField('Size (m)', () => get().size, (v) => set({ size: v }), 0.005), num('Edge radius (m)', 'bevel', 0.001, { title: 'Rounded edges and corners, 0 = sharp', min: 0 })];
    case 'cylinder':
      return [num('Radius (m)', 'radius'), num('Top radius (m)', 'radiusTop', 0.005, { title: 'Cone / frustum. Empty = same as the radius, 0 = pointed', min: 0 }), num('Height (m)', 'height')];
    case 'sphere':
      return [num('Radius (m)', 'radius')];
    case 'wedge':
      return [vecField('Size (m)', () => get().size, (v) => set({ size: v }), 0.005), h('div', { class: 'muted small' }, 'Full height at the back (−Z), sloping down to the front.')];
    case 'lathe':
      return [
        field('Profile', jsonInput(() => get().profile, (v) => set({ profile: v }), { title: '[[radius, y], ...] from bottom to top, meters' })),
        h('div', { class: 'muted small' }, '[[radius, y], …] from bottom to top, in meters, turned around the Y axis. The position is the profile origin.'),
      ];
    case 'extrusion':
      return [
        field('Outline', jsonInput(() => get().outline, (v) => set({ outline: v }), { title: '[[x, y], ...] in meters' })),
        num('Depth (m)', 'depth'),
        h('div', { class: 'muted small' }, '[[x, y], …] in the shape\'s XY plane, meters, extruded along Z.'),
      ];
    case 'polygon':
      return [
        field('Outline', jsonInput(() => get().outline, (v) => set({ outline: v }), { title: '[[x, y], ...] in meters' })),
        h('div', { class: 'muted small' }, 'Flat, facing +Z: [[x, y], …] in meters. "Drag vertices" moves them in the views and on the projector (Insert / Delete add and remove one).'),
      ];
    case 'curved':
      return [
        field('Size (m)',
          input('number', () => round(get().size.x), (v) => set({ size: { x: v } }), { step: 0.005, title: 'Width' }),
          input('number', () => round(get().size.y), (v) => set({ size: { y: v } }), { step: 0.005, title: 'Height' })),
        vecField('Bend (m)', () => get().bend, (v) => set({ bend: v }), 0.002),
        field('Bend around', select([['y', 'Vertical axis (column)'], ['x', 'Horizontal axis (lying pipe)']], () => get().bendAxis, (v) => set({ bendAxis: v }))),
        h('div', { class: 'muted small' }, 'Where the middle of the plane moves: X bows the left and right edges, Y the top and bottom ones, Z bulges it toward the front. The pink dot in "Reshape" drags it.'),
      ];
    case 'mesh': {
      const models = mediaList.filter(isModel);
      return [
        field('Model', select([['', models.length ? '— choose —' : 'add a model file in Media'], ...models.map((m) => [m.name, m.name])], () => get().model, (v) => set({ model: v }))),
        vecField('Scale', () => get().scale, (v) => set({ scale: v }), 0.001),
        field('Anchor', select([['origin', 'Model origin'], ['center', 'Bounding box center'], ['bottom', 'Bottom center']], () => get().anchor, (v) => set({ anchor: v }))),
      ];
    }
    default:
      return [];
  }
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
    field('Mask', input('checkbox', () => get().mask, (v) => set({ mask: v || null }), { title: 'Always black, hides what is behind it' })),
    field('Solo', input('checkbox', () => state.settings.solo === s.id, (v) => pm.call('patchSettings', { solo: v ? s.id : null }), { title: 'Light only this shape (white), everything else black' })),
    field('Group', select([['', '— none —'], ...(state.groups || []).map((g) => [g.id, g.name || g.id])], () => get().group || '', (v) => pm.call('setShapesGroup', [s.id], v || null))),
    get().group ? groupFields(get().group) : null,
    s.type === 'panel'
      ? field('Size (m)',
          input('number', () => round(get().size.x), (v) => set({ size: { x: v } }), { step: 0.005, title: 'Width' }),
          input('number', () => round(get().size.y), (v) => set({ size: { y: v } }), { step: 0.005, title: 'Height' }))
      : geometryFields(s, get, set),
    h('div', { class: 'row' },
      h('button', {
        class: state.settings.shapeEdit === s.id ? 'active' : '',
        title: 'Yellow dots on the corners of the shape: drag them in the 3D view, "Through projector" or on the projector itself. Arrows / PageUp / PageDown nudge the selected dot, Tab = next, R = reset it, Esc = done.',
        onclick: () => pm.call('patchSettings', state.settings.shapeEdit === s.id ? { shapeEdit: null } : { shapeEdit: s.id, warpEdit: false, surfaceEdit: null }),
      }, state.settings.shapeEdit === s.id ? 'Done reshaping' : s.type === 'polygon' ? 'Drag vertices' : s.type === 'curved' ? 'Reshape (corners + bend)' : 'Reshape (drag corners)'),
      s.deform ? h('button', { title: 'Put every corner back', onclick: () => pm.call('reshapeShape', s.id, null) }, 'Reset shape') : null),
    h('div', { class: 'row' },
      h('button', { onclick: duplicateSelected }, 'Duplicate'),
      h('button', { class: 'danger', onclick: () => pm.call('removeShape', s.id).then(() => select_(null)) }, 'Delete')),
    h('h3', {}, 'Faces'),
    faceNames(s.type).map((face) => faceEditor(s, face)),
    h('div', { class: 'row' }, h('button', {
      onclick: async () => {
        let n = 1;
        while ((state.groups || []).some((g) => g.id === `group${n}`)) n++;
        await pm.call('addGroup', { id: `group${n}`, shapes: [s.id] });
      },
    }, 'New group with this shape')),
  ].flat(Infinity).filter((x) => x != null));
}

// Projector-space surfaces: 2D regions of the projector image (mode "projector-space").
function renderSurfaces() {
  const list = state.surfaces || [];
  const media = mediaList.filter((m) => !isModel(m) && !isHtml(m));
  const set = (id, patch) => pm.call('patchSurface', id, patch);
  $('surfaceList').replaceChildren(
    ...(list.length ? list.map((su) => {
      const f = () => (state.surfaces || []).find((x) => x.id === su.id)?.face || su.face;
      const kind = su.face.kind;
      return h('div', { class: 'face' },
        h('div', { class: 'face-title' },
          h('span', {}, su.id, su.name ? h('span', { class: 'muted small' }, ` ${su.name}`) : ''),
          h('span', { class: 'row' },
            h('button', { class: state.settings.surfaceEdit === su.id ? 'active' : '', title: 'Drag its outline and content corners on the projector', onclick: () => pm.call('patchSettings', { surfaceEdit: state.settings.surfaceEdit === su.id ? null : su.id, warpEdit: false, shapeEdit: null }) }, 'Edit'),
            su.corners ? h('button', { title: su.bend ? 'Make it flat again' : 'Add a bend point (pink) that bows the edges', onclick: () => set(su.id, { bend: su.bend ? null : GEO.quadMap(su.corners)(0.5, 0.5) }) }, su.bend ? 'Flatten' : 'Curve') : null,
            h('button', { class: 'danger', title: 'Remove', onclick: () => pm.call('removeSurfaces', [su.id]) }, '×'))),
        h('div', { class: 'row' },
          select([['color', 'Color'], ['media', 'Media'], ['widget', 'Widget'], ['html', 'HTML'], ['off', 'Off']], () => (isWidgetFace(f()) ? 'widget' : f().kind), (v) => (v === 'widget' ? showWidget({ surface: su.id }) : set(su.id, { face: { kind: v } }))),
          kind === 'color' ? input('color', () => f().color, (v) => set(su.id, { face: { color: v } })) : '',
          kind === 'media' ? select([['', '—'], ...media.map((m) => [m.name, m.name])], () => f().media || '', (v) => set(su.id, { face: { media: v } })) : '',
          kind === 'html' && !isWidgetFace(su.face) ? select([['', '—'], ...(state.html || []).map((x) => [x.id, x.id])], () => f().html || '', (v) => set(su.id, { face: { html: v } })) : '',
          kind === 'media' || kind === 'html' ? select([['stretch', 'Stretch'], ['cover', 'Cover'], ['contain', 'Contain']], () => f().fit, (v) => set(su.id, { face: { fit: v } })) : '',
          h('label', { class: 'small' }, input('checkbox', () => (state.surfaces || []).find((x) => x.id === su.id)?.visible, (v) => set(su.id, { visible: v })), ' visible')),
        isWidgetFace(su.face) ? widgetFields(su.face.html) : null);
    }) : [h('p', { class: 'muted small' }, 'None. Add a plane, polygon or curved plane above and drag its points on the projector, or (projector-space mode) pm scan, then pm surfaces detect.')])
  );
}

// New 2D surfaces start in the middle of the projector image and open for dragging on the projector.
const NEW_SURFACES = {
  quad: () => {
    const q = [[0.35, 0.3], [0.65, 0.3], [0.65, 0.7], [0.35, 0.7]];
    return { outline: q, corners: q };
  },
  poly: () => ({ outline: [[0.4, 0.3], [0.6, 0.3], [0.68, 0.55], [0.5, 0.72], [0.32, 0.55]] }),
  curved: () => ({ outline: [[0.35, 0.3], [0.65, 0.3], [0.65, 0.7], [0.35, 0.7]], corners: [[0.35, 0.3], [0.65, 0.3], [0.65, 0.7], [0.35, 0.7]], bend: [0.5, 0.56] }),
};
async function addSurface(kind) {
  const prefix = { quad: 'plane', poly: 'poly', curved: 'curve' }[kind];
  let n = 1;
  while ((state.surfaces || []).some((x) => x.id === `${prefix}${n}`)) n++;
  const list = await pm.call('addSurfaces', [{ id: `${prefix}${n}`, ...NEW_SURFACES[kind]() }]);
  const su = list[list.length - 1];
  await pm.call('patchSettings', { surfaceEdit: su.id, warpEdit: false, shapeEdit: null });
}
$('addQuad').onclick = () => addSurface('quad');
$('addPoly').onclick = () => addSurface('poly');
$('addCurved').onclick = () => addSurface('curved');

function renderMedia() {
  $('mediaList').replaceChildren(
    ...mediaList.map((m) => {
      const url = `${info.apiBase}/media/${encodeURIComponent(m.name)}`;
      const thumb = isModel(m) ? h('div', { class: 'model-thumb' }, '3D') : isHtml(m) ? h('div', { class: 'model-thumb' }, 'HTML') : m.type.startsWith('video/') ? h('video', { src: url, muted: true, autoplay: true, loop: true }) : h('img', { src: url });
      return h('div', { class: 'media-item', title: `${m.name} (${Math.round(m.bytes / 1024)} KB)` },
        thumb,
        h('div', { class: 'name' }, m.name),
        h('button', { class: 'danger', title: 'Remove from library', onclick: () => pm.removeMedia(m.name) }, '×'));
    })
  );
  if (!mediaList.length) $('mediaList').replaceChildren(h('p', { class: 'muted small' }, 'No media yet.'));
}

function renderHtmlSources() {
  const list = state.html || [];
  const used = {};
  for (const sh of state.shapes) for (const [face, f] of Object.entries(sh.faces)) if (f.kind === 'html') (used[f.html] = used[f.html] || []).push(`${sh.id}.${face}`);
  for (const su of state.surfaces || []) if (su.face.kind === 'html') (used[su.face.html] = used[su.face.html] || []).push(su.id);
  $('htmlList').replaceChildren(
    ...list.map((x) => {
      const what = x.kind === 'url' ? x.url : x.kind === 'file' ? x.file : x.kind === 'widget' ? `widget: ${WIDGETS.get(x.widget)?.name || x.widget}` : `markup (${x.markup.length} chars)`;
      return h('div', { class: 'row small', title: what },
        h('b', {}, x.id),
        h('span', { class: 'muted', style: 'flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap' }, ` ${what} · ${x.width}×${x.height} @${x.fps} fps · ${used[x.id] ? used[x.id].join(', ') : 'not shown'}`),
        h('button', { class: 'small', title: 'Reload the page', onclick: () => pm.htmlReload(x.id) }, '↻'),
        h('button', { class: 'small danger', title: 'Remove (faces showing it go back to their color)', onclick: () => pm.call('removeHtml', [x.id]) }, '×'));
    })
  );
  if (!list.length) $('htmlList').replaceChildren(h('p', { class: 'muted small' }, 'No HTML sources yet.'));
}

$('addHtml').onclick = async () => {
  const id = $('htmlId').value.trim();
  const src = $('htmlSrc').value.trim();
  if (!id || !src) return;
  const body = /^(https?|file):\/\//i.test(src) ? { url: src } : /^([a-zA-Z]:[\\/]|\/)[^<]*\.html?$/i.test(src) || /^[\w .-]+\.html?$/i.test(src) ? { file: src } : { markup: src };
  try {
    await pm.call('setHtml', id, body);
    $('htmlSrc').value = '';
  } catch (err) {
    $('viewHint').textContent = err.message;
  }
};

// Reference photos (src/main/photos.js): thumbnails, what each shows, the note for the agent.
let photoKey = '';
function renderPhotos() {
  const list = state.photos || [];
  const key = JSON.stringify([list, state.shapes.map((x) => [x.id, x.name, Object.keys(x.faces)]), (state.surfaces || []).map((x) => [x.id, x.name])]);
  if (key === photoKey) return;
  photoKey = key;
  const linkKey = (p) => JSON.stringify([p.shape || '', p.face || '', p.surface || '']);
  const options = [['["","",""]', 'Not linked']];
  for (const su of (state.surfaces || []).filter((x) => x.source?.anchor)) options.push([JSON.stringify([su.source.anchor.shape, su.source.anchor.face, su.id]), /^anchor/i.test(su.name || '') ? su.name : `Anchor ${su.name || su.id}`]);
  for (const sh of state.shapes) {
    options.push([JSON.stringify([sh.id, '', '']), `${sh.name || sh.id} (whole)`]);
    for (const f of Object.keys(sh.faces)) options.push([JSON.stringify([sh.id, f, '']), `${sh.name || sh.id} · ${f}`]);
  }
  for (const su of (state.surfaces || []).filter((x) => !x.source?.anchor)) options.push([JSON.stringify(['', '', su.id]), `Surface ${su.name || su.id}`]);
  $('photoList').replaceChildren(...list.map((p) => {
    const url = `${info.apiBase}/photos/${encodeURIComponent(p.id)}`;
    const cur = linkKey(p);
    const sel = h('select', { class: 'small', style: 'width:100%', onchange: (e) => {
      const [shape, face, surface] = JSON.parse(e.target.value);
      pm.call('patchPhoto', p.id, { shape: shape || null, face: face || null, surface: surface || null }).catch((err) => ($('viewHint').textContent = err.message));
    } }, ...(options.some(([v]) => v === cur) ? options : [...options, [cur, `${p.shape || ''}${p.face ? `.${p.face}` : ''}${p.surface ? ` ${p.surface}` : ''} (missing)`]]).map(([v, l]) => h('option', { value: v }, l)));
    sel.value = cur;
    const note = h('textarea', { class: 'small', rows: 2, style: 'width:100%; box-sizing:border-box; font:inherit', placeholder: 'Note for the agent', onchange: (e) => pm.call('patchPhoto', p.id, { note: e.target.value }) });
    note.value = p.note || '';
    return h('div', { class: 'row', style: 'align-items:flex-start; gap:6px' },
      h('img', { src: `${url}?maxWidth=240`, style: 'width:90px; height:68px; object-fit:cover; border-radius:4px; cursor:zoom-in; flex:none', title: 'Show large', onclick: () => showPhoto(url) }),
      h('div', { style: 'flex:1; min-width:0; display:flex; flex-direction:column; gap:3px' },
        h('div', { class: 'small' }, h('b', {}, p.id), h('span', { class: 'muted' }, ` ${p.takenAt.replace('T', ' ').slice(0, 16)} · ${p.camera || ''}`)),
        sel, note,
        p.reading ? h('div', { class: 'small muted', title: 'What the agent read from it' }, `Agent: ${p.reading}`) : null),
      h('button', { class: 'small danger', title: 'Remove (undo brings it back)', onclick: () => pm.call('removePhotos', [p.id]) }, '×'));
  }));
  if (!list.length) $('photoList').replaceChildren(h('p', { class: 'muted small' }, 'No photos yet.'));
}

function showPhoto(url) {
  const box = h('div', { style: 'position:fixed; inset:0; background:rgba(0,0,0,.88); z-index:1000; display:flex; align-items:center; justify-content:center; cursor:zoom-out' },
    h('img', { src: `${url}?maxWidth=2400`, style: 'max-width:96vw; max-height:96vh; object-fit:contain' }));
  const close = () => (box.remove(), removeEventListener('keydown', esc));
  const esc = (e) => e.key === 'Escape' && close();
  box.onclick = close;
  addEventListener('keydown', esc);
  document.body.append(box);
}

// Rebuild panels only when their structure changes; otherwise just refresh values.
let structureKey = '';
function render() {
  const s = selected();
  const key = JSON.stringify([
    selectedId, s?.type, s && Object.values(s.faces).map((f) => f.kind),
    mediaList.map((m) => m.name), displayList.map((d) => [d.id, d.output]),
    state.calibration.landmarks.map((l) => l.point), state.shapes.map((x) => [x.id, x.type, x.visible, x.group, x.mask]),
    (state.groups || []).map((g) => g.id), state.settings.solo, state.html,
    calibCamera, state.calibration.cameras.map((c) => [c.id, c.landmarks.map((l) => l.point)]), cameraDeviceOptions.length,
    state.mapping.mode, (state.surfaces || []).map((x) => [x.id, x.face.kind]), state.settings.surfaceEdit, state.settings.shapeEdit, !!s?.deform, !!state.calibration.lens, state.calibration.cameras.map((c) => !!c.lens),
  ]);
  renderShapeList();
  renderPhotos();
  if (key !== structureKey) {
    structureKey = key;
    bindings = [];
    renderModePanel();
    renderOutputPanel();
    renderProjectorPanel();
    renderCalibPanel();
    renderInspector();
    renderMedia();
    renderHtmlSources();
    renderSurfaces();
  } else {
    refreshBindings();
  }
  rebuildScene();
}

function select_(id) {
  if (selectedId !== id) sendPresence({ selection: id });
  selectedId = id;
  // Reshaping follows the selection.
  if (id && state.settings.shapeEdit && state.settings.shapeEdit !== id) pm.call('patchSettings', { shapeEdit: id });
  render();
}

const NEW_SHAPES = {
  sphere: { type: 'sphere', radius: 0.12, position: { x: 0, y: 0.12, z: 0 } },
  cone: { type: 'cylinder', radius: 0.12, radiusTop: 0, height: 0.3, position: { x: 0, y: 0.15, z: 0 } },
  rounded: { type: 'cuboid', size: { x: 0.3, y: 0.3, z: 0.3 }, bevel: 0.03, position: { x: 0, y: 0.15, z: 0 } },
  wedge: { type: 'wedge', size: { x: 0.3, y: 0.2, z: 0.3 }, position: { x: 0, y: 0.1, z: 0 } },
  lathe: { type: 'lathe', profile: [[0, 0], [0.06, 0], [0.08, 0.05], [0.05, 0.18], [0.035, 0.22], [0.04, 0.25]] },
  extrusion: { type: 'extrusion', outline: [[-0.15, 0], [0.15, 0], [0.15, 0.2], [0, 0.3], [-0.15, 0.2]], depth: 0.03 },
  mesh: { type: 'mesh', anchor: 'bottom' },
  polygon: { type: 'polygon', outline: [[-0.15, -0.1], [0.15, -0.1], [0.15, 0.1], [0, 0.18], [-0.15, 0.1]], position: { x: 0, y: 0.2, z: 0 } },
  curved: { type: 'curved', size: { x: 0.4, y: 0.3 }, bend: { x: 0, y: 0, z: 0.04 }, position: { x: 0, y: 0.2, z: 0 } },
};

async function addShape(type) {
  const body = NEW_SHAPES[type] ? JSON.parse(JSON.stringify(NEW_SHAPES[type])) : { type, position: { x: 0, y: type === 'cylinder' ? 0.2 : 0.15, z: 0 } };
  if (type === 'mesh') body.model = (mediaList.find(isModel) || {}).name || '';
  const s = await pm.call('addShape', body);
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
$('addPanel').onclick = () => addShape('panel');
$('addMore').onchange = (e) => {
  const v = e.target.value;
  e.target.value = '';
  if (v) addShape(v);
};
$('addMedia').onclick = () => pm.importMedia();
// While collaborating, undo / redo take back your own changes only; when someone changed the same
// thing since, it says so instead.
async function undoRedo(which) {
  const r = await pm.call(which).catch((err) => ({ conflict: String(err.message || err) }));
  if (r && r.conflict) toast(r.conflict);
}
$('undo').onclick = () => undoRedo('undo');
$('redo').onclick = () => undoRedo('redo');
function toast(text) {
  $('viewHint').textContent = text;
}
// Workspace: the File menu has the same commands with keyboard shortcuts.
function renderWorkspace(ws) {
  $('wsName').textContent = ws.name;
  $('wsName').title = ws.path ? `${ws.path}${ws.dirty ? '\nUnsaved changes' : ''}` : 'Not saved to a file yet';
  $('wsName').classList.toggle('dirty', ws.dirty);
  $('wsRecent').replaceChildren(
    h('option', { value: '' }, ws.recent.length ? 'Open recent…' : 'No recent workspaces'),
    ...ws.recent.map((r) => h('option', { value: r.path, title: r.path, disabled: !r.exists }, `${r.name}${r.exists ? '' : ' (missing)'}`)),
    ws.recent.length ? h('option', { value: '__clear' }, 'Clear recent list') : null
  );
  $('wsRecent').value = '';
}
$('wsNew').onclick = () => pm.workspaceCommand('new');
$('wsOpen').onclick = () => pm.workspaceCommand('open');
$('wsSave').onclick = () => pm.workspaceCommand('save');
$('wsSaveAs').onclick = () => pm.workspaceCommand('saveAs');
$('wsRecent').onchange = async (e) => {
  const v = e.target.value;
  e.target.value = '';
  if (v === '__clear') await pm.workspaceCommand('clearRecent');
  else if (v) await pm.workspaceCommand('open', v);
};
pm.onWorkspace(renderWorkspace);
renderWorkspace(await pm.workspace());

window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
  if (document.activeElement?.tagName === 'INPUT' && document.activeElement.type === 'text') return;
  e.preventDefault();
  undoRedo(e.shiftKey ? 'redo' : 'undo');
});

// ---------------------------------------------------------------------------------------------
// Collaboration panel: host a session or join one on another PC in the same network
// ---------------------------------------------------------------------------------------------
let joinOpen = false;
let foundHosts = [];
let hostsTimer = null;
let collabError = '';
let presenceTimer = null;
let presenceNext = {};
const myId = () => (collabSt.role === 'host' ? 'host' : collabSt.me?.id);
const othersOn = (shapeId) => (collabSt.users || []).filter((u) => u.id !== myId() && u.selection === shapeId);

/** Tell the others what is selected / which view is open (at most 10 times a second). */
function sendPresence(p) {
  Object.assign(presenceNext, p);
  if (collabSt.role === 'off' || presenceTimer) return;
  presenceTimer = setTimeout(() => {
    presenceTimer = null;
    pm.collabPresence(presenceNext);
    presenceNext = {};
  }, 100);
}

const personName = () => localStorage.getItem('collabName') || '';
function chips(users) {
  return h('div', { class: 'presence' }, ...users.map((u) =>
    h('span', { class: 'chip', style: `border-color:${u.color}`, title: u.selection ? `${u.name} · selected ${u.selection}` : u.name },
      h('span', { class: 'presence-dot', style: `background:${u.color}` }),
      `${u.name}${u.id === myId() ? ' (you)' : ''}${u.host ? ' · host' : ''}`,
      collabSt.role === 'host' && !u.host ? h('button', { class: 'small danger', title: `Remove ${u.name} from the session`, onclick: () => collabAction(() => pm.collabKick(u.id)) }, '×') : null)));
}

async function collabAction(fn) {
  collabError = '';
  try {
    await fn();
  } catch (err) {
    collabError = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }
  renderCollab();
}

function renderCollab() {
  const el = $('collabPanel');
  const st = collabSt;
  const nameField = h('input', { type: 'text', placeholder: 'Your name', value: personName(), style: 'width:8em', onchange: (e) => localStorage.setItem('collabName', e.target.value.trim()) });
  const err = collabError ? h('div', { class: 'small error' }, collabError) : null;
  if (st.role === 'host') {
    el.replaceChildren(
      h('div', { class: 'row' }, h('strong', {}, 'Hosting'), h('span', { class: 'code', title: 'Others type this code to join' }, st.code)),
      h('div', { class: 'muted small', style: 'user-select:text' }, `Others join "${st.name}" from the list, or with the address ${st.addresses.join(' or ') || `of this PC, port ${st.port}`}`),
      chips(st.users),
      h('div', { class: 'row' }, h('button', { onclick: () => collabAction(() => pm.collabStop()) }, 'Stop hosting')),
      err);
    return;
  }
  if (st.role === 'guest') {
    el.replaceChildren(
      h('div', { class: 'row' }, h('strong', {}, `Guest of ${st.host}`), st.connected ? null : h('span', { class: 'small error' }, 'reconnecting…')),
      h('div', { class: 'muted small' }, 'You edit the scene on the host\'s PC. Undo takes back your own changes. This PC\'s own scene comes back when you leave.'),
      chips(st.users),
      h('div', { class: 'row' }, h('button', { onclick: () => collabAction(() => pm.collabLeave()) }, 'Leave')),
      err);
    return;
  }
  const address = h('input', { type: 'text', placeholder: '192.168.1.20', style: 'width:9em', value: localStorage.getItem('collabAddress') || '' });
  const code = h('input', { type: 'text', placeholder: 'Code', inputmode: 'numeric', style: 'width:5em' });
  const join = (addr) => collabAction(async () => {
    if (!code.value.trim()) throw new Error('Type the code the host shows');
    localStorage.setItem('collabName', nameField.value.trim());
    if (!addr.startsWith('http')) localStorage.setItem('collabAddress', addr);
    await pm.collabJoin({ address: addr, code: code.value.trim(), name: nameField.value.trim() || undefined });
  });
  el.replaceChildren(
    h('div', { class: 'row' },
      h('button', { title: 'Let others on this network join and edit this scene', onclick: () => collabAction(() => pm.collabHost({ person: nameField.value.trim() || undefined })) }, 'Host session'),
      h('button', { class: joinOpen ? 'active' : '', onclick: () => { joinOpen = !joinOpen; renderCollab(); } }, 'Join…'),
      nameField),
    joinOpen ? h('div', { class: 'join' },
      h('div', { class: 'muted small' }, foundHosts.length ? 'Hosts on this network:' : 'Looking for hosts on this network…'),
      ...foundHosts.map((x) => h('div', { class: 'row' },
        h('span', { style: 'flex:1' }, `${x.name}`, h('span', { class: 'muted small' }, ` ${x.address}${x.workspace ? ` · ${x.workspace}` : ''} · ${x.users} in it`)),
        h('button', { onclick: () => join(x.url) }, 'Join'))),
      h('div', { class: 'row' }, address, code, h('button', { onclick: () => join(address.value.trim()) }, 'Join address')),
      h('div', { class: 'muted small' }, 'The host sees the code under "Host session". Both PCs need the same network; a firewall must allow the app.')) : null,
    err);
  clearInterval(hostsTimer);
  hostsTimer = null;
  if (joinOpen) {
    hostsTimer = setInterval(async () => {
      const list = await pm.collabHosts().catch(() => []);
      if (JSON.stringify(list.map((x) => [x.id, x.name, x.users, x.workspace])) !== JSON.stringify(foundHosts.map((x) => [x.id, x.name, x.users, x.workspace]))) {
        foundHosts = list;
        if (!el.contains(document.activeElement) || document.activeElement.tagName === 'BUTTON') renderCollab();
      }
    }, 1500);
    pm.collabHosts().catch(() => {});
  }
}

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

// Projector drag handle: a stand-in object at the projector's pose, moved by TransformControls.
const projProxy = new THREE.Object3D();
projProxy.rotation.order = 'YXZ';
scene.add(projProxy);
const projGizmoCtl = new TransformControls(orbitCam, canvas);
projGizmoCtl.setSize(0.8);
helpers.add(projGizmoCtl.getHelper());
let projDragSent = 0;
let projDragPatch = null;
projGizmoCtl.addEventListener('dragging-changed', (e) => {
  controls.enabled = !e.value && view === 'orbit';
  if (e.value) downAt = null;
  if (!e.value && projDragPatch) {
    const patch = projDragPatch;
    projDragPatch = null;
    pm.call('patchProjector', patch);
  }
});
projGizmoCtl.addEventListener('objectChange', () => {
  const r = (v, k) => Math.round(v * k) / k;
  const e = projProxy.rotation;
  const patch = {
    position: { x: r(projProxy.position.x, 1e4), y: r(projProxy.position.y, 1e4), z: r(projProxy.position.z, 1e4) },
    rotation: { x: r(e.x / DEG, 1e3), y: r(e.y / DEG, 1e3), z: r(e.z / DEG, 1e3) },
  };
  projDragPatch = patch;
  state = { ...state, projector: { ...state.projector, ...patch } };
  const now = performance.now();
  if (now - projDragSent > 60) {
    projDragSent = now;
    pm.call('patchProjector', patch, { live: true });
  }
});
function syncProjGizmo() {
  const on = projGizmo && view === 'orbit';
  if (on && !projGizmoCtl.object) projGizmoCtl.attach(projProxy);
  if (!on && projGizmoCtl.object) projGizmoCtl.detach();
  if (on) projGizmoCtl.setMode(projGizmo);
  if (!projGizmoCtl.dragging) {
    const p = state.projector;
    projProxy.position.set(p.position.x, p.position.y, p.position.z);
    projProxy.rotation.set(p.rotation.x * DEG, p.rotation.y * DEG, p.rotation.z * DEG, 'YXZ');
  }
}
window.addEventListener('keydown', (e) => {
  if (!projGizmo || view !== 'orbit' || ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  if (e.key === 'w' || e.key === 'W') setProjGizmo('translate');
  if (e.key === 'e' || e.key === 'E') setProjGizmo('rotate');
});

// Estimated webcam poses (from calibration): a small frustum and a label per camera.
const cameraMarks = new THREE.Group();
helpers.add(cameraMarks);
let cameraMarksKey = '';
let cameraLabels = [];
function cameraPoses() {
  const c = state.calibration;
  const out = [];
  if (c.camera) out.push({ id: 'main', name: 'Webcam', pose: c.camera, lens: c.lens });
  for (const cam of c.cameras || []) if (cam.camera) out.push({ id: cam.id, name: cam.name || cam.id, pose: cam.camera, lens: cam.lens });
  return out;
}
function syncCameraMarks() {
  const poses = cameraPoses();
  const key = JSON.stringify(poses.map((p) => [p.id, p.name, p.pose, p.lens && [p.lens.width, p.lens.height]]));
  if (key === cameraMarksKey) return;
  cameraMarksKey = key;
  cameraMarks.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) o.material.dispose();
  });
  cameraMarks.clear();
  cameraLabels = [];
  for (const c of poses) {
    const cam = new THREE.PerspectiveCamera();
    applyProjector(cam, { ...c.pose, near: 0.01, far: 0.25 }, c.lens ? c.lens.width / c.lens.height : 16 / 9);
    const helper = new THREE.CameraHelper(cam);
    helper.setColors(new THREE.Color(0x40c057), new THREE.Color(0x40c057), new THREE.Color(0x8ce99a), new THREE.Color(0x40c057), new THREE.Color(0x2f9e44));
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.04, 0.04), new THREE.MeshBasicMaterial({ color: 0x40c057, wireframe: true }));
    body.position.copy(cam.position);
    body.quaternion.copy(cam.quaternion);
    cameraMarks.add(cam, helper, body);
    cameraLabels.push({ text: `${c.name} (estimated)`, at: cam.position.clone() });
  }
}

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
  syncPresenceBoxes();
}

// What the other people in the session have selected: a box in their color.
let presenceBoxes = [];
function syncPresenceBoxes() {
  for (const b of presenceBoxes) {
    helpers.remove(b);
    b.dispose();
  }
  presenceBoxes = [];
  if (!shapes) return;
  for (const u of collabSt.users || []) {
    if (u.id === myId() || !u.selection) continue;
    const mesh = shapes.getObjectByName(u.selection);
    if (!mesh) continue;
    const box = new THREE.BoxHelper(mesh, new THREE.Color(u.color));
    box.scale.setScalar(1.02);
    helpers.add(box);
    presenceBoxes.push(box);
  }
}
media.onLoaded = () => rebuildScene();

function outputAspect() {
  const d = displayList.find((x) => x.output);
  return d ? d.bounds.width / d.bounds.height : 16 / 9;
}

// ---------------------------------------------------------------------------------------------
// Reshape dots (settings.shapeEdit): drag the corners of the shape's bounding box in the 3D view or
// the "Through projector" view; the projector shows the same dots (output window). A drag keeps the
// dot's distance from the view's camera. Keys: arrows = 1 px (Shift 10, Alt 0.2), PageUp / PageDown
// = 5 mm away from / toward the camera (Shift 2 cm, Alt 1 mm), Tab = next dot, R = reset the dot,
// Esc = done. Every window follows a drag live; one drag (or burst of keys) is one undo step.
// ---------------------------------------------------------------------------------------------
let viewRect = null; // where the current view is drawn in the canvas (CSS px) and its camera
const reshapeUi = $('reshapeUi');
let reshapeCage = null;
let reshapeKey = '';
let reshapeDot = 0;
let reshapeDrag = null; // { id, deform } while dragging / nudging (not committed yet)
let reshapeHidden = [];
let reshapeHiddenAt = 0;
let reshapePts = [];
let reshapeSent = 0;
let reshapeKeyTimer = null;

const editingShape = () => (view === 'orbit' || view === 'projector') && state.settings.shapeEdit && state.shapes.some((x) => x.id === state.settings.shapeEdit) ? state.settings.shapeEdit : null;

function currentCage() {
  const id = editingShape();
  if (!id) return null;
  const shape = state.shapes.find((x) => x.id === id);
  const key = JSON.stringify([id, shape, (state.groups || []).find((g) => g.id === shape.group), shape.type === 'mesh' && !!media.get(shape.model)?.data]);
  if (key !== reshapeKey) {
    reshapeKey = key;
    reshapeCage = RS.cageFor(state, media, id);
    reshapeHiddenAt = 0;
    if (reshapeCage && reshapeDot >= reshapeCage.dots.length) reshapeDot = 0;
  }
  return reshapeCage;
}

function drawReshape() {
  const cage = currentCage();
  const w = reshapeUi.clientWidth;
  const h = reshapeUi.clientHeight;
  const dpr = window.devicePixelRatio;
  if (reshapeUi.width !== Math.round(w * dpr) || reshapeUi.height !== Math.round(h * dpr)) {
    reshapeUi.width = Math.round(w * dpr);
    reshapeUi.height = Math.round(h * dpr);
  }
  const g = reshapeUi.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  reshapePts = [];
  if (viewRect && view === 'orbit') drawViewLabels(g, viewRect);
  if (!cage || !viewRect) return;
  const r = viewRect;
  const now = performance.now();
  if (now - reshapeHiddenAt > 150 && shapes) {
    shapes.updateMatrixWorld(true);
    reshapeHidden = RS.hiddenDots(cage, r.camera, shapes.children);
    reshapeHiddenAt = now;
  }
  const at = (p) => {
    const v = p.clone().project(r.camera);
    if (v.z > 1 || v.z < -1) return null;
    return [r.x + ((v.x + 1) / 2) * r.w, r.y + ((1 - v.y) / 2) * r.h];
  };
  reshapePts = RS.drawCage(g, cage, at, { selected: reshapeDot, hidden: reshapeHidden, label: `${cage.id} · ` });
}

/** Names next to the projector and the estimated webcams in the 3D view. */
function drawViewLabels(g, r) {
  const items = [{ text: 'Projector', at: projCam.position, color: '#dddddd' }, ...cameraLabels.map((l) => ({ ...l, color: '#8ce99a' }))];
  g.save();
  g.font = '12px sans-serif';
  g.lineWidth = 3;
  g.strokeStyle = 'rgba(0,0,0,0.8)';
  for (const it of items) {
    const v = it.at.clone().project(r.camera);
    if (v.z > 1 || v.z < -1) continue;
    const x = r.x + ((v.x + 1) / 2) * r.w + 10;
    const y = r.y + ((1 - v.y) / 2) * r.h - 10;
    g.fillStyle = it.color;
    g.strokeText(it.text, x, y);
    g.fillText(it.text, x, y);
  }
  g.restore();
}

// patch: { deform } (corners), { outline } (polygon vertices) or { bend } (curved plane).
function showReshape(patch) {
  const id = editingShape();
  reshapeDrag = { id, patch };
  state = RS.withPatch(state, id, patch);
  rebuildScene();
  // Live to the other windows, a few times a second; the final commit makes the undo step.
  const now = performance.now();
  if (now - reshapeSent > 60) {
    reshapeSent = now;
    RS.sendPatch(pm.call, id, patch, { live: true });
  }
}

async function commitReshape() {
  if (!reshapeDrag) return;
  const { id, patch } = reshapeDrag;
  await RS.sendPatch(pm.call, id, patch);
  reshapeDrag = null;
}

$('viewport').addEventListener('pointerdown', (e) => {
  const cage = currentCage();
  if (!cage || e.button !== 0) return;
  const b = reshapeUi.getBoundingClientRect();
  const i = RS.nearestDot(reshapePts, e.clientX - b.left, e.clientY - b.top, reshapeHidden);
  if (i < 0) return;
  // A dot under the mouse: drag it instead of orbiting.
  e.stopPropagation();
  e.preventDefault();
  downAt = null;
  reshapeDot = i;
  const move = (ev) => {
    const c = currentCage();
    if (!c || !viewRect) return;
    const x = ((ev.clientX - b.left - viewRect.x) / viewRect.w) * 2 - 1;
    const y = 1 - ((ev.clientY - b.top - viewRect.y) / viewRect.h) * 2;
    showReshape(RS.dragDot(c, reshapeDot, viewRect.camera, x, y));
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    commitReshape();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}, true);

window.addEventListener('keydown', (e) => {
  const cage = currentCage();
  if (!cage || !viewRect) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (e.key === 'Escape') return pm.call('patchSettings', { shapeEdit: null });
  if (e.key === 'Tab') {
    e.preventDefault();
    reshapeDot = (reshapeDot + (e.shiftKey ? -1 : 1) + cage.dots.length) % cage.dots.length;
    return;
  }
  let deform = null;
  if (e.key === 'r' || e.key === 'R') deform = RS.resetDot(cage, reshapeDot);
  const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
  if (arrow) {
    const px = e.shiftKey ? 10 : e.altKey ? 0.2 : 1;
    const v = cage.dots[reshapeDot].world.clone().project(viewRect.camera);
    deform = RS.dragDot(cage, reshapeDot, viewRect.camera, v.x + (arrow[0] * px * 2) / viewRect.w, v.y + (arrow[1] * px * 2) / viewRect.h);
  }
  if (e.key === 'PageUp' || e.key === 'PageDown') {
    const m = (e.shiftKey ? 0.02 : e.altKey ? 0.001 : 0.005) * (e.key === 'PageUp' ? 1 : -1);
    deform = RS.pushDot(cage, reshapeDot, viewRect.camera, m);
  }
  // Polygons: Insert / + adds a vertex after the selected one, Delete removes it.
  if (e.key === 'Insert' || e.key === '+') deform = RS.insertVertex(cage, reshapeDot);
  if (e.key === 'Delete' || e.key === 'Backspace') deform = RS.removeVertex(cage, reshapeDot);
  if (!deform) return;
  e.preventDefault();
  showReshape(deform);
  clearTimeout(reshapeKeyTimer);
  reshapeKeyTimer = setTimeout(() => {
    reshapeKeyTimer = null;
    commitReshape();
  }, 400);
});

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
  syncProjGizmo();
  syncCameraMarks();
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
    viewRect = { x: 0, y: 0, w, h, camera: orbitCam };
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
    viewRect = { x, y, w: vw, h: vh, camera: projCam };
  } else viewRect = null;
  drawReshape();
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
  const hit = raycaster.intersectObjects(shapes.children, true).find((x) => x.object.userData.shapeId);
  if (hit) select_(hit.object.userData.shapeId);
});

function showView(v) {
  if (view !== v) sendPresence({ view: v });
  view = v;
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x.dataset.view === v));
  $('webcamLarge').style.display = view === 'webcam' && !stillView() ? 'block' : 'none';
  $('cameraImg').style.display = view === 'webcam' && stillView() ? 'block' : 'none';
  $('webcamMarks').style.display = view === 'webcam' ? 'block' : 'none';
  canvas.style.display = view === 'webcam' ? 'none' : 'block';
  controls.enabled = view === 'orbit';
  $('viewHint').textContent =
    view === 'orbit' ? `Drag to orbit, right-drag to pan, scroll to zoom, click a shape to select it${state.settings.shapeEdit ? ' · drag a yellow dot to reshape' : ''}`
    : view === 'projector' ? `What the projector output shows${state.settings.shapeEdit ? ' · drag a yellow dot to reshape' : ''}` : 'Live webcam image · click to place the selected landmark';
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

// ---------------------------------------------------------------------------------------------
// Webcam
// ---------------------------------------------------------------------------------------------
const video = $('webcam');
let stream = null;
let webcamOpts = JSON.parse(localStorage.getItem('webcam') || '{}');

async function startWebcam(opts = webcamOpts) {
  webcamOpts = { ...webcamOpts, ...opts };
  localStorage.setItem('webcam', JSON.stringify(webcamOpts));
  if (stream && !isPhoneStream(stream)) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  if (isPhoneId(webcamOpts.deviceId)) {
    // A phone camera (WebRTC) as the main webcam; attached when that phone connects.
    const deviceId = webcamOpts.deviceId;
    const p = resolvePhone(deviceId);
    stream = p?.stream || null;
    video.srcObject = stream;
    $('webcamLarge').srcObject = stream;
    // A stream of a phone that just dropped may never deliver metadata; don't wait forever.
    if (stream) await new Promise((r) => (video.readyState >= 1 ? r() : ((video.onloadedmetadata = r), setTimeout(r, 3000))));
    $('webcamInfo').textContent = stream ? `Phone ${p.id} ${video.videoWidth}×${video.videoHeight}` : 'Waiting for the phone to connect…';
    await refreshWebcamDevices();
    return stream ? { deviceId, phone: p.id, width: video.videoWidth, height: video.videoHeight } : { deviceId, waiting: true };
  }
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

// ---------------------------------------------------------------------------------------------
// Phone cameras over WebRTC: each phone opens the app's https page (src/main/phone.js) and sends an
// offer with its name (`info.id`); we answer here and receive its camera. Several phones can be
// connected at once. Device id "phone:<name>" picks one phone wherever a webcam is chosen; plain
// "phone" means the first connected phone (kept for single-phone setups and older projects).
// ---------------------------------------------------------------------------------------------
const PHONE_ID = 'phone';
const MAX_PHONES = 16;
const phones = new Map(); // id -> { id, pc, stream, video, info, stats, since, seen }

const isPhoneId = (d) => typeof d === 'string' && (d === PHONE_ID || d.startsWith(`${PHONE_ID}:`));
const isPhoneStream = (s) => [...phones.values()].some((p) => p.stream === s);
const phoneConnected = (p) => !!p.stream && p.pc?.connectionState === 'connected';
// Phones in a stable order: first connected first, then the rest by name.
const phoneList = () => [...phones.values()].sort((a, b) => (a.since || Infinity) - (b.since || Infinity) || a.id.localeCompare(b.id));
function resolvePhone(deviceId) {
  if (deviceId === PHONE_ID) return phoneList().find(phoneConnected) || phoneList().find((p) => p.stream) || null;
  return phones.get(deviceId.slice(PHONE_ID.length + 1)) || null;
}

function phoneSlot(id) {
  let p = phones.get(id);
  if (p) return p;
  if (phones.size >= MAX_PHONES) {
    // Drop the phone that has been gone longest to make room.
    const stale = phoneList().filter((x) => !phoneConnected(x)).sort((a, b) => a.seen - b.seen)[0];
    if (!stale) throw Object.assign(new Error(`Too many phones (max ${MAX_PHONES})`), { status: 429 });
    stale.pc?.close();
    phones.delete(stale.id);
  }
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  p = { id, pc: null, stream: null, video, info: null, stats: null, since: 0, seen: Date.now() };
  phones.set(id, p);
  return p;
}

function iceDone(pc, ms) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t);
        r();
      }
    });
  });
}

async function phoneOffer({ sdp, info = {} }) {
  const id = String(info.id || 'phone1');
  const existing = phones.get(id);
  // Two phones with the same name would keep replacing each other; refuse the second one.
  if (existing && phoneConnected(existing) && existing.info?.address && existing.info.address !== info.address) {
    throw Object.assign(new Error(`The name "${id}" is already used by the phone at ${existing.info.address}. Pick another name.`), { status: 409 });
  }
  const phone = phoneSlot(id);
  // What the phone saw on its previous attempt (it sends that along); kept apart from the device info.
  const phoneView = info.lastIce && typeof info.lastIce === 'object' ? info.lastIce : null;
  delete info.lastIce;
  if (phone.pc) {
    if (phone.pc.connectionState !== 'connected') phone.lastIce = await iceSnapshot(phone.pc).catch(() => phone.lastIce);
    phone.pc.close();
  }
  phone.phoneIce = phoneView;
  phone.attempts = (phone.attempts || 0) + 1;
  const pc = new RTCPeerConnection({ iceServers: [] });
  phone.pc = pc;
  phone.info = info;
  phone.ice = null;
  phone.stats = null;
  phone.seen = Date.now();
  pc.ontrack = (e) => {
    if (pc !== phone.pc) return;
    try {
      e.receiver.jitterBufferTarget = 0; // lowest latency
    } catch {}
    phoneAttach(phone, e.streams[0] || new MediaStream([e.track]));
  };
  pc.onconnectionstatechange = () => {
    if (pc !== phone.pc) return;
    if (['failed', 'closed'].includes(pc.connectionState)) phoneAttach(phone, null);
    if (pc.connectionState === 'connected') phone.attempts = 0;
    renderPhonePanel();
  };
  await pc.setRemoteDescription({ type: 'offer', sdp });
  await pc.setLocalDescription(await pc.createAnswer());
  await iceDone(pc, 3000);
  renderPhonePanel();
  return { sdp: lanBitrates(pc.localDescription.sdp) };
}

// The phone's encoder (libwebrtc, also in Safari) reads these from our answer: start high instead of
// ramping up from 300 kbit/s, and don't drop below a few Mbit/s on the local network.
function lanBitrates(sdp, { start = 8000, min = 2000, max = 30000 } = {}) {
  const params = `x-google-start-bitrate=${start};x-google-min-bitrate=${min};x-google-max-bitrate=${max}`;
  const lines = sdp.split('\r\n');
  const out = [];
  const videoPts = new Set(); // video payload types seen in rtpmap lines but not yet in an fmtp line
  for (const line of lines) {
    const fm = /^a=fmtp:(\d+) (.*)$/.exec(line);
    if (fm && videoPts.has(fm[1])) {
      out.push(`${line};${params}`);
      videoPts.delete(fm[1]);
      continue;
    }
    out.push(line);
    const rm = /^a=rtpmap:(\d+) (H264|VP8|VP9|AV1|H265)\/90000/i.exec(line);
    if (rm) videoPts.add(rm[1]);
  }
  // Codecs without an fmtp line get one right after their rtpmap.
  for (const pt of videoPts) {
    const i = out.findIndex((l) => l.startsWith(`a=rtpmap:${pt} `));
    if (i >= 0) out.splice(i + 1, 0, `a=fmtp:${pt} ${params}`);
  }
  return out.join('\r\n');
}

async function phoneAttach(phone, s) {
  phone.stream = s;
  phone.since = s ? Date.now() : 0;
  phone.seen = Date.now();
  phone.video.srcObject = s;
  if (s) await phone.video.play().catch(() => {});
  // Re-attach the main webcam if it is a phone and that phone (or "the first phone") changed.
  if (isPhoneId(webcamOpts.deviceId) && (resolvePhone(webcamOpts.deviceId)?.stream || null) !== stream) await startWebcam({});
  else await refreshWebcamDevices();
  renderPhonePanel();
}

function forgetPhone(id) {
  const p = phones.get(id);
  if (!p) return;
  phones.delete(id);
  p.pc?.close();
  phoneAttach(p, null);
}

async function phoneStats(phone) {
  const pc = phone.pc;
  // Not connected (yet): keep a snapshot of the address checks for the diagnostics instead.
  phone.ice = pc && pc.connectionState !== 'connected' && pc.connectionState !== 'closed' ? await iceSnapshot(pc) : null;
  if (!pc || pc.connectionState !== 'connected') return (phone.stats = null);
  phone.seen = Date.now();
  const r = await pc.getStats();
  r.forEach((x) => {
    if (x.type !== 'inbound-rtp' || x.kind !== 'video') return;
    const prev = phone.stats;
    const dt = prev ? (x.timestamp - prev.t) / 1000 : 0;
    phone.stats = {
      t: x.timestamp,
      bytes: x.bytesReceived,
      frames: x.framesDecoded,
      width: x.frameWidth,
      height: x.frameHeight,
      fps: dt > 0 ? Math.round((x.framesDecoded - prev.frames) / dt) : Math.round(x.framesPerSecond || 0),
      mbps: dt > 0 ? Math.round(((x.bytesReceived - prev.bytes) * 8) / dt / 1e5) / 10 : 0,
      codec: x.codecId && r.get(x.codecId) ? r.get(x.codecId).mimeType.replace('video/', '') : '',
      jitterBufferMs: x.jitterBufferEmittedCount ? Math.round((x.jitterBufferDelay / x.jitterBufferEmittedCount) * 1000) : null,
      dropped: x.framesDropped || 0,
    };
  });
  return phone.stats;
}

function phoneStatus() {
  const main = isPhoneId(webcamOpts.deviceId) ? resolvePhone(webcamOpts.deviceId) : null;
  const list = phoneList().map((p) => {
    const st = p.stats;
    return {
      id: p.id,
      deviceId: `${PHONE_ID}:${p.id}`,
      connected: phoneConnected(p),
      state: p.pc ? p.pc.connectionState : 'none',
      mainWebcam: main === p,
      device: p.info?.label || null,
      address: p.info?.address || null,
      width: p.video.videoWidth || null,
      height: p.video.videoHeight || null,
      fps: st?.fps ?? null,
      mbps: st?.mbps ?? null,
      codec: st?.codec || null,
      jitterBufferMs: st?.jitterBufferMs ?? null,
      connectedSeconds: p.since ? Math.round((Date.now() - p.since) / 1000) : 0,
      ...(phoneConnected(p) ? {} : phoneIceStatus(p)),
    };
  });
  return { connected: list.filter((p) => p.connected).length, phones: list };
}

// Why a phone does not connect: the current attempt (or the last one that failed), as seen by this
// app and by the phone. Both sides only use their local addresses (no STUN/TURN).
const PC_NAMES = { local: 'PC', remote: 'phone' };
const PHONE_NAMES = { local: 'phone', remote: 'PC' };
function phoneIceStatus(p) {
  const pcView = p.ice || p.lastIce || null;
  const hints = [...new Set([...iceDiagnosis(pcView, PC_NAMES), ...iceDiagnosis(p.phoneIce, PHONE_NAMES)])];
  return { attempts: p.attempts || 0, ice: pcView, phoneIce: p.phoneIce || null, hints };
}

let phoneInfo = null;
let phoneShowQr = false;
const phoneDetails = new Set(); // ids of phones whose connection details are open
async function renderPhonePanel() {
  const el = $('phonePanel');
  if (!el) return;
  phoneInfo ||= await pm.phoneInfo().catch(() => ({ enabled: false, urls: [] }));
  if (!phoneInfo.enabled) {
    el.replaceChildren(h('div', { class: 'muted small' }, `Phone camera off${phoneInfo.error ? `: ${phoneInfo.error}` : ''}`));
    return;
  }
  const s = phoneStatus();
  const rows = s.phones.map((p) =>
    h('div', { class: 'row', style: 'align-items:center;gap:6px' },
      h('div', { class: 'small', style: `flex:1;${p.connected ? 'color:#8ce99a' : ''}`, title: `Device id ${p.deviceId}${p.address ? ` · ${p.address}` : ''}` },
        p.connected
          ? `● ${p.id} ${p.width}×${p.height} @ ${p.fps ?? '…'} fps · ${p.mbps ?? '…'} Mbit/s ${p.codec || ''}${p.mainWebcam ? ' · main' : ''}`
          : `○ ${p.id}: ${p.state}`),
      p.connected && !p.mainWebcam ? h('button', { onclick: () => startWebcam({ deviceId: p.deviceId }) }, 'Main webcam') : null,
      !p.connected ? h('button', {
        onclick: () => { phoneDetails.has(p.id) ? phoneDetails.delete(p.id) : phoneDetails.add(p.id); renderPhonePanel(); },
        title: 'Addresses offered by both sides and the checks between them',
      }, phoneDetails.has(p.id) ? 'Hide details' : 'Why?') : null,
      !p.connected ? h('button', { onclick: () => forgetPhone(p.id), title: 'Remove from the list' }, 'Forget') : null));
  const details = (p) => {
    if (p.connected) return null;
    const lines = [];
    if (p.attempts > 1) lines.push(`${p.attempts} attempts so far`);
    lines.push(...p.hints.map((x) => `⚠ ${x}`));
    if (phoneDetails.has(p.id)) {
      if (p.ice) {
        lines.push(`PC: ${p.ice.connectionState} (ICE ${p.ice.iceConnectionState})`);
        lines.push(`PC offered: ${p.ice.local.map(formatCandidate).join(', ') || 'none'}`);
        lines.push(`Phone offered: ${p.ice.remote.map(formatCandidate).join(', ') || 'none'}`);
        for (const x of p.ice.pairs) lines.push(`  ${formatCandidate(x.local)} → ${formatCandidate(x.remote)}: ${x.state}${x.requestsSent != null ? `, ${x.requestsSent} sent / ${x.responsesReceived ?? 0} answered` : ''}`);
      }
      if (p.phoneIce) {
        lines.push(`Phone's last attempt: ${p.phoneIce.connectionState} (ICE ${p.phoneIce.iceConnectionState})`);
        for (const x of p.phoneIce.pairs || []) lines.push(`  ${formatCandidate(x.local)} → ${formatCandidate(x.remote)}: ${x.state}${x.requestsSent != null ? `, ${x.requestsSent} sent / ${x.responsesReceived ?? 0} answered` : ''}`);
      }
    }
    return lines.length ? h('div', { class: 'muted small', style: 'white-space:pre-wrap;user-select:text;margin:0 0 6px 14px' }, lines.join('\n')) : null;
  };
  const rowsWithDetails = s.phones.flatMap((p, i) => [rows[i], details(p)]);
  const showQr = !s.connected || phoneShowQr;
  el.replaceChildren(
    ...(rows.length ? rowsWithDetails : [h('div', { class: 'small' }, 'Phone: not connected')]),
    s.connected ? h('button', { onclick: () => { phoneShowQr = !phoneShowQr; renderPhonePanel(); } }, phoneShowQr ? 'Hide QR code' : 'Add another phone') : null,
    showQr && phoneInfo.qr ? h('img', { src: phoneInfo.qr, style: 'width:160px;height:160px;display:block;margin:6px 0;image-rendering:pixelated' }) : null,
    showQr ? h('div', { class: 'muted small' }, 'Scan with the phone camera, or open in Safari / Chrome on the phone (same Wi-Fi), accept the certificate warning, tap Start. Several phones can use the same address; give each a different name on its page:') : null,
    showQr ? h('div', { class: 'small', style: 'user-select:text;word-break:break-all' }, ...phoneInfo.urls.map((u) => h('div', {}, u))) : null,
  );
}
setInterval(async () => {
  await Promise.all([...phones.values()].map((p) => phoneStats(p).catch(() => {})));
  if (phones.size) renderPhonePanel();
}, 1000);
renderPhonePanel();

async function webcamDevices() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const phoneDevs = phoneList().map((p) => ({ deviceId: `${PHONE_ID}:${p.id}`, label: `Phone ${p.id} (WebRTC)`, connected: phoneConnected(p) }));
  // Keep a chosen phone selectable while it is not connected yet (e.g. right after an app restart).
  const cur = webcamOpts.deviceId;
  if (isPhoneId(cur) && cur !== PHONE_ID && !phoneDevs.some((d) => d.deviceId === cur)) {
    phoneDevs.push({ deviceId: cur, label: `Phone ${cur.slice(PHONE_ID.length + 1)} (WebRTC, not connected)`, connected: false });
  }
  return [
    ...devices.filter((d) => d.kind === 'videoinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` })),
    ...phoneDevs,
    { deviceId: PHONE_ID, label: 'Phone camera (WebRTC, first connected)', connected: phoneList().some(phoneConnected) },
  ];
}

async function refreshWebcamDevices() {
  const devs = await webcamDevices();
  cameraDeviceOptions = devs;
  const sel = $('webcamSelect');
  sel.replaceChildren(...devs.map((d) => h('option', { value: d.deviceId }, d.label)));
  if (!devs.length) sel.replaceChildren(h('option', {}, 'No camera found'));
  sel.value = webcamOpts.deviceId || '';
}
$('webcamSelect').addEventListener('change', (e) => startWebcam({ deviceId: e.target.value }));
navigator.mediaDevices.addEventListener('devicechange', refreshWebcamDevices);

function grabWebcam({ format = 'jpeg', quality = 85, maxWidth = 0, crop = null } = {}) {
  if (!stream || !video.videoWidth) throw new Error('Webcam is not running');
  const src = crop
    ? { x: Math.max(0, crop.x), y: Math.max(0, crop.y), w: Math.min(crop.width, video.videoWidth - crop.x), h: Math.min(crop.height, video.videoHeight - crop.y) }
    : { x: 0, y: 0, w: video.videoWidth, h: video.videoHeight };
  let w = src.w;
  let hgt = src.h;
  if (maxWidth > 0 && w > maxWidth) {
    hgt = Math.round((hgt * maxWidth) / w);
    w = maxWidth;
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hgt;
  c.getContext('2d').drawImage(video, src.x, src.y, src.w, src.h, 0, 0, w, hgt);
  return format === 'png' ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', Math.max(0.1, Math.min(1, quality / 100)));
}

// Extra cameras that are webcams (incl. virtual webcams for phones, e.g. DroidCam or Iris):
// each gets its own hidden video element, opened on first use and kept running.
const extraStreams = new Map(); // deviceId -> { video, stream }
async function extraVideo(deviceId) {
  if (deviceId === webcamOpts.deviceId) return video;
  if (isPhoneId(deviceId)) {
    const p = resolvePhone(deviceId);
    if (!p || !phoneConnected(p) || !p.video.videoWidth) throw new Error(`The phone camera ${deviceId === PHONE_ID ? '' : `"${deviceId.slice(PHONE_ID.length + 1)}" `}is not connected`);
    return p.video;
  }
  let e = extraStreams.get(deviceId);
  if (!e) {
    const s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.srcObject = s;
    await v.play();
    await new Promise((r) => (v.videoWidth ? r() : (v.onloadeddata = r)));
    e = { video: v, stream: s };
    extraStreams.set(deviceId, e);
  }
  return e.video;
}

function rawFrom(source, srcW, srcH, maxWidth) {
  let w = srcW;
  let hgt = srcH;
  if (maxWidth > 0 && w > maxWidth) {
    hgt = Math.round((hgt * maxWidth) / w);
    w = maxWidth;
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = hgt;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, 0, 0, w, hgt);
  return { width: w, height: hgt, data: new Uint8Array(g.getImageData(0, 0, w, hgt).data.buffer) };
}

// Raw RGBA pixels for the calibration (no compression artifacts).
let rawCanvas = null;
async function grabWebcamRaw({ maxWidth = 0, deviceId } = {}) {
  if (deviceId) {
    const v = await extraVideo(deviceId);
    return rawFrom(v, v.videoWidth, v.videoHeight, maxWidth);
  }
  if (!stream || !video.videoWidth) throw new Error('Webcam is not running');
  let w = video.videoWidth;
  let hgt = video.videoHeight;
  if (maxWidth > 0 && w > maxWidth) {
    hgt = Math.round((hgt * maxWidth) / w);
    w = maxWidth;
  }
  rawCanvas ||= document.createElement('canvas');
  rawCanvas.width = w;
  rawCanvas.height = hgt;
  const g = rawCanvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, 0, 0, w, hgt);
  return { width: w, height: hgt, data: new Uint8Array(g.getImageData(0, 0, w, hgt).data.buffer) };
}

// Lock exposure and white balance during a calibration (best effort; not every camera supports it).
let savedConstraints = null;
// A lock the user asked for (pm webcam lock on) stays until they release it; calibration runs
// lock and unlock around themselves without releasing it.
let stickyLock = false;
async function lockWebcam({ lock, sticky = false }) {
  const track = stream && stream.getVideoTracks()[0];
  if (sticky) stickyLock = !!lock;
  else if (!lock && stickyLock) return { locked: true, sticky: true };
  if (!track || !track.getCapabilities) return { locked: false, reason: track ? 'this camera reports no controls' : 'the webcam is not running' };
  const caps = track.getCapabilities();
  if (lock) {
    if (savedConstraints) return { locked: true, sticky: stickyLock };
    savedConstraints = track.getConstraints();
    const adv = {};
    if (caps.exposureMode?.includes('manual')) adv.exposureMode = 'manual';
    if (caps.whiteBalanceMode?.includes('manual')) adv.whiteBalanceMode = 'manual';
    if (caps.focusMode?.includes('manual')) adv.focusMode = 'manual';
    if (!Object.keys(adv).length) {
      savedConstraints = null;
      return { locked: false, reason: 'This camera does not offer manual exposure, white balance or focus here. Lock them in the camera\'s own software.' };
    }
    await track.applyConstraints({ ...savedConstraints, advanced: [adv] }).catch(() => {});
    return { locked: true, sticky: stickyLock, locks: Object.keys(adv) };
  }
  if (savedConstraints) {
    const adv = {};
    if (caps.exposureMode?.includes('continuous')) adv.exposureMode = 'continuous';
    if (caps.whiteBalanceMode?.includes('continuous')) adv.whiteBalanceMode = 'continuous';
    if (caps.focusMode?.includes('continuous')) adv.focusMode = 'continuous';
    await track.applyConstraints({ ...savedConstraints, advanced: [adv] }).catch(() => {});
    savedConstraints = null;
  }
  return { locked: false };
}

// Raise the exposure for a second pass over dark surfaces (factor > 1), or restore it (factor 1).
// Uses exposure time where the camera allows manual exposure, else exposure compensation or gain.
let savedExposure = null;
async function setExposure({ factor = 1 }) {
  const track = stream && stream.getVideoTracks()[0];
  if (!track || !track.getCapabilities) return { factor: 1, reason: 'no camera controls' };
  const caps = track.getCapabilities();
  const set = track.getSettings();
  if (factor <= 1) {
    if (savedExposure) await track.applyConstraints({ advanced: [savedExposure] }).catch(() => {});
    savedExposure = null;
    return { factor: 1 };
  }
  const tryKey = async (key, extra = {}) => {
    const range = caps[key];
    if (!range || set[key] === undefined) return null;
    const base = set[key];
    let next;
    if (key === 'exposureCompensation') next = range.max; // in EV steps
    else next = Math.min(range.max, Math.max(base, range.min || 0) * factor);
    if (!(next > base)) return null;
    savedExposure ||= { [key]: base, ...(extra.exposureMode ? { exposureMode: set.exposureMode } : {}) };
    try {
      await track.applyConstraints({ advanced: [{ ...extra, [key]: next }] });
    } catch {
      savedExposure = null;
      return null;
    }
    return { factor: key === 'exposureCompensation' ? 2 ** (next - base) : next / Math.max(1e-6, base), method: key };
  };
  const manual = caps.exposureMode?.includes('manual');
  return (manual && (await tryKey('exposureTime', { exposureMode: 'manual' })))
    || (await tryKey('gain'))
    || (await tryKey('exposureCompensation'))
    || { factor: 1, reason: 'this camera offers no exposure or gain control here' };
}

pm.onRequest(async (channel, payload) => {
  if (channel === 'webcam:exposure') return setExposure(payload);
  if (channel === 'webcam:frame') return grabWebcam(payload);
  if (channel === 'webcam:raw') return grabWebcamRaw(payload);
  if (channel === 'image:decode') {
    const bmp = await createImageBitmap(new Blob([payload.bytes], { type: 'image/jpeg' }));
    const r = rawFrom(bmp, bmp.width, bmp.height, payload.maxWidth || 0);
    bmp.close();
    return r;
  }
  if (channel === 'webcam:size') {
    if (!stream || !video.videoWidth) throw new Error('Webcam is not running');
    return { width: video.videoWidth, height: video.videoHeight };
  }
  if (channel === 'webcam:lock') return lockWebcam(payload);
  if (channel === 'webcam:devices') return { current: webcamOpts.deviceId || null, devices: await webcamDevices() };
  if (channel === 'webcam:set') return startWebcam(payload);
  if (channel === 'phone:offer') return phoneOffer(payload);
  if (channel === 'phone:status') return phoneStatus();
  throw new Error(`Unknown request ${channel}`);
});

// ---------------------------------------------------------------------------------------------
// Calibration panel: dot grid settings, run, and landmarks picked by clicking in the webcam view.
// ---------------------------------------------------------------------------------------------
let calibPoints = [];
let pickPoint = '';
let calibCamera = 'main'; // which camera's landmarks are edited and shown in the Webcam view
let newCamUrl = '';
// Extra cameras, and any camera with a calibrated lens (shown undistorted, as the calibration sees
// it), are shown as refreshed still frames instead of the live video.
// A guest sees the host's webcam the same way.
const stillView = () => isGuest || calibCamera !== 'main' || !!camCal().lens;
const camCal = () => (calibCamera === 'main' ? state.calibration : state.calibration.cameras.find((c) => c.id === calibCamera) || state.calibration);
let lastCalib = null;
let calibBusy = false;

async function refreshCalibPoints() {
  try {
    if (calibCamera !== 'main' && !state.calibration.cameras.some((c) => c.id === calibCamera)) calibCamera = 'main';
    calibPoints = await pm.calibrationPoints({ camera: calibCamera });
  } catch {
    calibPoints = [];
  }
  if (!pickPoint || !calibPoints.some((p) => p.name === pickPoint)) pickPoint = (calibPoints.find((p) => !p.set) || calibPoints[0])?.name || '';
}

function renderCalibPanel() {
  const c = () => state.calibration;
  const setDots = (patch) => pm.call('patchCalibration', { dots: patch });
  const result = lastCalib
    ? lastCalib.ok
      ? h('div', { class: 'small' },
          `${lastCalib.quality.toUpperCase()} · error ${lastCalib.error.rms} px rms (${lastCalib.error.inliers}/${lastCalib.error.matched} dots) · webcam ${lastCalib.camera.error.rms} px · ${lastCalib.seconds.total}s${lastCalib.applied ? '' : ' · not applied'}`,
          ...(lastCalib.warnings || []).map((w) => h('div', { class: 'muted' }, '⚠ ' + w)))
      : h('div', { class: 'small', style: 'color:#ff8787' }, lastCalib.error)
    : null;
  const lms = camCal().landmarks;
  const cams = state.calibration.cameras;
  $('calibPanel').replaceChildren(
    field('Dots', input('number', () => c().dots.cols, (v) => setDots({ cols: v }), { step: 1, min: 2, title: 'Columns' }),
      input('number', () => c().dots.rows, (v) => setDots({ rows: v }), { step: 1, min: 2, title: 'Rows' })),
    field('Dot size', input('number', () => c().dots.size, (v) => setDots({ size: v }), { step: 0.01, min: 0.05, max: 0.45, title: 'Radius as a fraction of the spacing' })),
    field('Colors', input('color', () => c().dots.color, (v) => setDots({ color: v }), { title: 'Dot color' }),
      input('color', () => c().dots.background, (v) => setDots({ background: v }), { title: 'Background' })),
    field('Settle (ms)', input('number', () => c().settleMs, (v) => pm.call('patchCalibration', { settleMs: v }), { step: 50, min: 0 })),
    field('Show dots', input('checkbox', () => state.settings.dots, (v) => pm.call('patchSettings', { dots: v }))),
    h('h3', {}, 'Cameras'),
    h('div', { class: 'muted small' }, 'Extra cameras (a second webcam, a phone as a virtual webcam, or a phone stream URL) are measured together with the main webcam.'),
    h('ul', { class: 'list small' },
      [['main', 'Main webcam (right panel)'], ...cams.map((x) => [x.id, `${x.name || x.id} · ${x.source.kind === 'url' ? x.source.url : x.source.label || 'webcam'}`])].map(([id, label]) =>
        h('li', { class: id === calibCamera ? 'selected' : '', onclick: async () => {
          calibCamera = id;
          await refreshCalibPoints();
          structureKey = '';
          render();
          showView('webcam');
        } }, h('span', {}, label), id !== 'main' ? h('button', { onclick: (e) => { e.stopPropagation(); pm.call('removeCamera', id); } }, '×') : null))),
    (() => {
      const l = camCal().lens;
      return h('div', { class: 'muted small' }, l
        ? `Lens (${calibCamera}): calibrated, ${l.rms} px rms over ${l.views || '?'} views, ${Math.round((l.coverage || 0) * 100)}% of the image covered. Frames are undistorted.`
        : `Lens (${calibCamera}): not calibrated. Print a checkerboard and run "pm lens capture --count 15" (see AGENTS.md), then "pm lens solve".`);
    })(),
    h('div', { class: 'row' },
      h('select', { id: 'newCamDevice' }, h('option', { value: '' }, '+ Add webcam…'), ...cameraDeviceOptions.map((d) => h('option', { value: d.deviceId }, d.label))),
    ),
    h('div', { class: 'row' },
      h('input', { type: 'text', id: 'newCamUrl', placeholder: 'or stream URL, e.g. http://phone:8080/video', value: newCamUrl, oninput: (e) => (newCamUrl = e.target.value) }),
      h('button', { onclick: () => addCamera({ kind: 'url', url: newCamUrl }) }, 'Add URL')),
    h('h3', {}, `Landmarks for ${calibCamera === 'main' ? 'the main webcam' : calibCamera} (${lms.length}, need 6+)`),
    h('div', { class: 'muted small' }, 'Pick a model corner, then click exactly on it in the Webcam view.'),
    h('div', { class: 'row' },
      select(calibPoints.map((p) => [p.name, `${p.set ? '✓ ' : ''}${p.name}`]), () => pickPoint, (v) => {
        pickPoint = v;
        showView('webcam');
      })),
    h('ul', { class: 'list small' },
      lms.map((l) => h('li', {}, h('span', {}, l.point), h('button', { onclick: () => pm.removeLandmarks([l.point], calibCamera) }, '×')))),
    h('div', { class: 'row' },
      h('button', { disabled: calibBusy, onclick: () => runCalibration(true) }, calibBusy ? 'Measuring…' : 'Calibrate'),
      h('button', { disabled: calibBusy, onclick: () => runCalibration(false), title: 'Measure without changing the projector' }, 'Measure only'),
      lms.length ? h('button', { onclick: () => pm.removeLandmarks([], calibCamera) }, 'Clear landmarks') : null),
    result
  );
}

let cameraDeviceOptions = [];
async function addCamera(source) {
  if (source.kind === 'url' && !/^https?:\/\//.test(source.url || '')) return;
  let n = 2;
  while (state.calibration.cameras.some((c) => c.id === `cam${n}`)) n++;
  await pm.call('addCamera', { id: `cam${n}`, source });
  newCamUrl = '';
}
document.addEventListener('change', (e) => {
  if (e.target.id !== 'newCamDevice' || !e.target.value) return;
  const d = cameraDeviceOptions.find((x) => x.deviceId === e.target.value);
  addCamera({ kind: 'device', deviceId: d.deviceId, label: d.label });
});

async function runCalibration(apply) {
  calibBusy = true;
  structureKey = '';
  render();
  lastCalib = await pm.calibrate({ apply });
  calibBusy = false;
  structureKey = '';
  render();
}

// Landmark markers over the large webcam view, and click to place one.
const markCanvas = $('webcamMarks');
function videoRect() {
  const extra = stillView();
  const big = extra ? $('cameraImg') : $('webcamLarge');
  const r = $('viewport').getBoundingClientRect();
  const vw = (extra ? big.naturalWidth : big.videoWidth) || 16;
  const vh = (extra ? big.naturalHeight : big.videoHeight) || 9;
  const s = Math.min(r.width / vw, r.height / vh);
  return { x: (r.width - vw * s) / 2, y: (r.height - vh * s) / 2, w: vw * s, h: vh * s, r };
}
function drawMarks() {
  if (view !== 'webcam') return;
  const vr = videoRect();
  const dpr = window.devicePixelRatio;
  markCanvas.width = vr.r.width * dpr;
  markCanvas.height = vr.r.height * dpr;
  const g = markCanvas.getContext('2d');
  g.scale(dpr, dpr);
  g.font = '11px sans-serif';
  for (const l of camCal().landmarks) {
    const x = vr.x + l.u * vr.w;
    const y = vr.y + l.v * vr.h;
    g.strokeStyle = l.point === pickPoint ? '#ff922b' : '#ffd43b';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x - 9, y);
    g.lineTo(x + 9, y);
    g.moveTo(x, y - 9);
    g.lineTo(x, y + 9);
    g.stroke();
    g.fillStyle = '#ffd43b';
    g.fillText(l.point, x + 6, y - 6);
  }
}
markCanvas.addEventListener('click', async (e) => {
  if (!pickPoint) return;
  const vr = videoRect();
  const u = (e.clientX - vr.r.left - vr.x) / vr.w;
  const v = (e.clientY - vr.r.top - vr.y) / vr.h;
  if (u < 0 || v < 0 || u > 1 || v > 1) return;
  await pm.setLandmarks({ camera: calibCamera, landmarks: [{ point: pickPoint, u, v }] });
  await refreshCalibPoints();
  const next = calibPoints.find((p) => !p.set);
  if (next) pickPoint = next.name;
  structureKey = '';
  render();
});
setInterval(drawMarks, 250);
// Extra cameras are shown as frequently refreshed still frames.
let camBusy = false;
setInterval(async () => {
  if (view !== 'webcam' || !stillView() || camBusy) return;
  camBusy = true;
  try {
    $('cameraImg').src = await pm.cameraFrame(calibCamera);
  } catch (err) {
    $('viewHint').textContent = String(err.message || err);
  }
  camBusy = false;
}, 700);

// ---------------------------------------------------------------------------------------------
// State sync
// ---------------------------------------------------------------------------------------------
pm.onState(async (s) => {
  state = reshapeDrag && s.settings.shapeEdit === reshapeDrag.id ? RS.withPatch(s, reshapeDrag.id, reshapeDrag.patch) : s;
  media.html.sync((state.html || []).map((x) => x.id));
  await refreshCalibPoints();
  if (selectedId && !state.shapes.some((x) => x.id === selectedId)) selectedId = state.shapes[0]?.id || null;
  render();
});
pm.onMedia((list) => {
  mediaList = list;
  media.sync(list);
  render();
});
pm.onToast((text) => {
  $('viewHint').textContent = text;
});
pm.onDisplays((list) => {
  displayList = list;
  render();
});

await refreshCalibPoints();
render();
if (isGuest) $('webcamInfo').textContent = `The webcam is on ${collabSt.host}: see the Webcam view.`;
else startWebcam();
if (collabSt.role !== 'off') sendPresence({ selection: selectedId, view });
pm.onCollab((st) => {
  const roleChanged = st.role !== collabSt.role;
  collabSt = st;
  if (roleChanged && st.role === 'host') sendPresence({ selection: selectedId, view });
  if (!$('collabPanel').contains(document.activeElement) || roleChanged) renderCollab();
  renderShapeList();
  syncPresenceBoxes();
});
renderCollab();
