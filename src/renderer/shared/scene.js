// Builds a three.js scene from the scene state. Shared by the output window (rendered
// through the projector camera) and the config window (3D preview).
import * as THREE from 'three';

// Shape meshes and model parsers shared with the main process (loaded as a classic script first).
const G = globalThis.PMGeometry;

export const CUBOID_FACES = ['right', 'left', 'top', 'bottom', 'front', 'back']; // BoxGeometry material order
export const CYLINDER_FACES = ['side', 'top', 'bottom']; // CylinderGeometry group order
export const PANEL_FACES = ['front'];
const DEG = Math.PI / 180;

export function facesFor(type) {
  return type === 'cylinder' ? CYLINDER_FACES : type === 'panel' ? PANEL_FACES : type === 'cuboid' ? CUBOID_FACES : G.FACES[type] || CUBOID_FACES;
}

// Face names in the order the UI lists them.
export function faceNames(type) {
  return G.FACES[type] || G.FACES.cuboid;
}

// Shapes drawn with three.js' own geometries (same UVs as before); everything else is meshed by
// the shared geometry module, exactly like the calibration sees it.
const threeNative = (s) => !G.deformActive(s) && ((s.type === 'cuboid' && !(s.bevel > 0)) || s.type === 'cylinder' || s.type === 'panel');

// Colors are passed straight through (no color management) so a face set to #ff0000 sends
// exactly 255,0,0 to the projector.
export function hexToVec3(hex) {
  const n = parseInt(String(hex || '#000000').slice(1), 16) || 0;
  return new THREE.Vector3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

// ---------------------------------------------------------------------------------------------
// Media: images, animated GIFs (decoded with WebCodecs ImageDecoder) and videos.
// ---------------------------------------------------------------------------------------------
class MediaEntry {
  constructor(url, name) {
    this.name = name;
    this.url = url;
    this.texture = null;
    this.aspect = 1;
    this.frames = null; // GIF frames: [{ bitmap, end }]
    this.duration = 0;
    this.error = null;
    this.ready = this._load().catch((err) => {
      this.error = err;
      console.warn(`Could not load media ${name}:`, err);
    });
  }

  async _load() {
    const ext = this.name.split('.').pop().toLowerCase();
    if (['mp4', 'webm', 'mov'].includes(ext)) return this._loadVideo();
    const res = await fetch(this.url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    if (ext === 'gif' && 'ImageDecoder' in window) return this._loadGif(blob);
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'flipY' });
    this.aspect = bitmap.width / bitmap.height;
    this.texture = this._configure(new THREE.Texture(bitmap));
    this.texture.flipY = false; // already flipped by createImageBitmap
    this.texture.needsUpdate = true;
  }

  async _loadGif(blob) {
    const decoder = new ImageDecoder({ data: blob.stream(), type: 'image/gif' });
    await decoder.tracks.ready;
    await decoder.completed;
    const count = decoder.tracks.selectedTrack.frameCount;
    const frames = [];
    let t = 0;
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      const bitmap = await createImageBitmap(image);
      // Browsers treat very short GIF delays as 100 ms.
      const ms = image.duration ? image.duration / 1000 : 100;
      t += ms < 20 ? 100 : ms;
      frames.push({ bitmap, end: t });
      image.close();
    }
    decoder.close();
    this.frames = frames;
    this.duration = t;
    const { width, height } = frames[0].bitmap;
    this.aspect = width / height;
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d');
    this.ctx.drawImage(frames[0].bitmap, 0, 0);
    this.currentFrame = 0;
    this.texture = this._configure(new THREE.CanvasTexture(this.canvas));
  }

  async _loadVideo() {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.src = this.url;
    video.loop = true;
    video.muted = true;
    video.playsInline = true;
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(new Error('video failed to load'));
    });
    await video.play().catch(() => {});
    this.video = video;
    this.aspect = video.videoWidth / video.videoHeight || 1;
    this.texture = this._configure(new THREE.VideoTexture(video));
  }

  _configure(tex) {
    tex.colorSpace = THREE.NoColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return tex;
  }

  update(nowMs) {
    if (!this.frames || this.frames.length < 2) return;
    const t = nowMs % this.duration;
    let i = 0;
    while (i < this.frames.length - 1 && this.frames[i].end <= t) i++;
    if (i !== this.currentFrame) {
      this.currentFrame = i;
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.ctx.drawImage(this.frames[i].bitmap, 0, 0);
      this.texture.needsUpdate = true;
    }
  }

  dispose() {
    if (this.texture) this.texture.dispose();
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    }
    if (this.frames) this.frames.forEach((f) => f.bitmap.close());
  }
}

// 3D model files for mesh shapes: fetched once and parsed with the shared parsers.
class ModelEntry {
  constructor(url, name) {
    this.name = name;
    this.data = null;
    this.error = null;
    this.ready = fetch(url, { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => {
        this.data = G.parseModel(name, buf);
      })
      .catch((err) => {
        this.error = err;
        console.warn(`Could not load model ${name}:`, err);
      });
  }
  update() {}
  dispose() {}
}

const isModelName = (name) => G.MODEL_EXTENSIONS.includes(String(name).split('.').pop().toLowerCase());

// ---------------------------------------------------------------------------------------------
// HTML sources: frames painted by the main process's offscreen pages (BGRA, top row first).
// One texture per source, shared by every face that shows it.
// ---------------------------------------------------------------------------------------------
class HtmlEntry {
  constructor(id) {
    this.id = id;
    this.texture = null;
    this.aspect = 1;
    this.html = true;
  }

  frame({ width, height, rect, data }) {
    const src = data instanceof Uint8Array ? data : new Uint8Array(data);
    let resized = false;
    if (!this.texture || this.texture.image.width !== width || this.texture.image.height !== height) {
      if (rect) return false; // a partial frame before a full one: wait for the next full frame
      if (this.texture) this.texture.dispose();
      this.texture = new THREE.DataTexture(new Uint8Array(width * height * 4), width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
      this.texture.colorSpace = THREE.NoColorSpace;
      this.texture.generateMipmaps = false;
      this.texture.minFilter = THREE.LinearFilter;
      this.texture.magFilter = THREE.LinearFilter;
      this.aspect = width / height;
      resized = true;
    }
    const dst = this.texture.image.data;
    if (!rect) dst.set(src.subarray(0, dst.length));
    else {
      // Copy the changed rectangle row by row.
      const rowBytes = rect.width * 4;
      for (let r = 0; r < rect.height; r++) dst.set(src.subarray(r * rowBytes, (r + 1) * rowBytes), ((rect.y + r) * width + rect.x) * 4);
    }
    this.texture.needsUpdate = true;
    return resized;
  }

  dispose() {
    if (this.texture) this.texture.dispose();
  }
}

export class HtmlCache {
  constructor() {
    this.entries = new Map();
    this.onLoaded = null; // called when a source gets its first frame or changes size
    if (window.pm && window.pm.onHtmlFrame) {
      window.pm.onHtmlFrame((f) => {
        const e = this.get(f.id);
        const changed = e.frame(f);
        window.pm.htmlAck(f.id);
        if (changed && this.onLoaded) this.onLoaded(f.id);
      });
    }
  }

  get(id) {
    if (!id) return null;
    let e = this.entries.get(id);
    if (!e) this.entries.set(id, (e = new HtmlEntry(id)));
    return e;
  }

  /** Drop sources that are no longer in the scene. */
  sync(ids) {
    for (const [id, e] of this.entries) {
      if (!ids.includes(id)) {
        e.dispose();
        this.entries.delete(id);
      }
    }
  }
}

export class MediaCache {
  constructor(apiBase) {
    this.apiBase = apiBase;
    this.entries = new Map();
    // Live HTML sources travel with the media (buildShapes gets both through this object).
    this.html = new HtmlCache();
    this.html.onLoaded = (id) => this.onLoaded && this.onLoaded(id);
    this.version = 0; // bumps when something finishes loading, so the scene can rebuild
    this.onLoaded = null;
  }

  get(name) {
    if (!name) return null;
    let e = this.entries.get(name);
    if (!e) {
      const url = `${this.apiBase}/media/${encodeURIComponent(name)}`;
      e = isModelName(name) ? new ModelEntry(url, name) : new MediaEntry(url, name);
      this.entries.set(name, e);
      e.ready.then(() => {
        this.version++;
        if (this.onLoaded) this.onLoaded(name);
      });
    }
    return e;
  }

  // Drop entries for files that no longer exist or were replaced (same name, new content).
  // list: media list entries ({ name, bytes, mtime }) or plain names.
  sync(list) {
    const stamp = new Map(list.map((m) => (typeof m === 'string' ? [m, null] : [m.name, `${m.bytes}:${m.mtime}`])));
    for (const [name, e] of this.entries) {
      const s = stamp.get(name);
      if (s === undefined || (s && e.stamp && s !== e.stamp)) {
        e.dispose();
        this.entries.delete(name);
      } else if (s) e.stamp = s;
    }
  }

  reload(name) {
    const e = this.entries.get(name);
    if (e) {
      e.dispose();
      this.entries.delete(name);
    }
  }

  update(nowMs) {
    for (const e of this.entries.values()) e.update(nowMs);
  }
}

// ---------------------------------------------------------------------------------------------
// Calibration pattern textures: distinct color per face, a 10x10 grid, a border, a label
// naming the shape and face, and an arrow showing which way is "up" in the face's image.
// ---------------------------------------------------------------------------------------------
const patternCache = new Map();
const PATTERN_COLORS = ['#d62828', '#2a9d8f', '#1d4ed8', '#e9c46a', '#8338ec', '#f77f00'];

function patternTexture(shapeId, face, faceIndex, aspect) {
  const key = `${shapeId}:${face}:${aspect.toFixed(2)}`;
  if (patternCache.has(key)) return patternCache.get(key);
  const w = aspect >= 1 ? 1024 : Math.max(128, Math.round(1024 * aspect));
  const h = aspect >= 1 ? Math.max(128, Math.round(1024 / aspect)) : 1024;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = PATTERN_COLORS[faceIndex % PATTERN_COLORS.length];
  g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(255,255,255,0.55)';
  g.lineWidth = Math.max(2, Math.min(w, h) / 200);
  for (let i = 1; i < 10; i++) {
    g.beginPath();
    g.moveTo((w * i) / 10, 0);
    g.lineTo((w * i) / 10, h);
    g.moveTo(0, (h * i) / 10);
    g.lineTo(w, (h * i) / 10);
    g.stroke();
  }
  g.strokeStyle = '#ffffff';
  g.lineWidth = Math.max(6, Math.min(w, h) / 40);
  g.strokeRect(g.lineWidth / 2, g.lineWidth / 2, w - g.lineWidth, h - g.lineWidth);
  // Center cross
  g.lineWidth = Math.max(3, Math.min(w, h) / 120);
  g.beginPath();
  g.moveTo(w / 2 - w / 12, h / 2);
  g.lineTo(w / 2 + w / 12, h / 2);
  g.moveTo(w / 2, h / 2 - h / 12);
  g.lineTo(w / 2, h / 2 + h / 12);
  g.stroke();
  // Labels
  const fs = Math.min(w, h) / 9;
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `bold ${fs}px sans-serif`;
  g.fillText(face.toUpperCase(), w / 2, h / 2 + fs * 1.4);
  g.font = `${fs * 0.7}px sans-serif`;
  g.fillText(shapeId, w / 2, h / 2 - fs * 1.4);
  g.font = `bold ${fs}px sans-serif`;
  g.fillText('▲', w / 2, fs * 0.9);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  patternCache.set(key, tex);
  return tex;
}

// ---------------------------------------------------------------------------------------------
// Face material: unlit, exact colors, with stretch / cover / contain image fitting.
// ---------------------------------------------------------------------------------------------
// Projector-space surfaces (uProjective) take their texture coordinates from a homography of the
// output position instead of the mesh's uvs; the division happens per fragment so it stays exact.
const VERT = /* glsl */ `
  uniform mat3 uUvTransform;
  uniform bool uProjective;
  uniform mat3 uHomography;
  varying vec3 vUvH;
  void main() {
    vec3 base = uProjective ? uHomography * vec3(position.xy, 1.0) : vec3(uv, 1.0);
    vUvH = uUvTransform * base;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform sampler2D uMap;
  uniform bool uHasMap;
  uniform bool uContain;
  uniform float uBrightness;
  uniform vec4 uRegion; // part of the image on this face: x, y (from the bottom left), width, height
  uniform bool uHtml;   // HTML frame: BGRA, top row first, premultiplied alpha over the face color
  uniform bool uProjective;
  varying vec3 vUvH;
  void main() {
    vec2 vUv = vUvH.xy / vUvH.z;
    vec3 c = uColor;
    if (uHasMap) {
      bool outside = vUv.x < 0.0 || vUv.x > 1.0 || vUv.y < 0.0 || vUv.y > 1.0;
      // Surfaces: parts of the outline beyond the content corners repeat the content, dimmed.
      vec2 inUv = uProjective && outside ? fract(vUv) : clamp(vUv, 0.0, 1.0);
      vec2 st = uRegion.xy + inUv * uRegion.zw;
      if (uHtml) {
        vec4 t = texture2D(uMap, vec2(st.x, 1.0 - st.y)).bgra;
        c = t.rgb + uColor * (1.0 - t.a);
      } else {
        c = texture2D(uMap, st).rgb;
      }
      if (uContain && outside) c = vec3(0.0);
      else if (uProjective && outside) c *= 0.5;
    }
    gl_FragColor = vec4(c * uBrightness, 1.0);
  }`;

function faceAspect(shape, face, mesh) {
  return G.shapeFaceAspect(shape, face, mesh);
}

function makeFaceMaterial(shape, face, faceIndex, settings, media, mesh = null) {
  const f = shape.faces[face] || { kind: 'color', color: '#ffffff' };
  const fa = faceAspect(shape, face, mesh);
  const uniforms = {
    uColor: { value: new THREE.Vector3(0, 0, 0) },
    uMap: { value: null },
    uHasMap: { value: false },
    uContain: { value: false },
    uBrightness: { value: 1 },
    uUvTransform: { value: new THREE.Matrix3() },
    uRegion: { value: new THREE.Vector4(0, 0, 1, 1) },
    uHtml: { value: false },
    uProjective: { value: false },
    uHomography: { value: new THREE.Matrix3() },
  };
  const solo = settings.solo;
  if (shape.mask) {
    // Mask / occluder: always black.
    uniforms.uBrightness.value = 0;
  } else if (solo) {
    // Solo: the chosen shape (or group) white, everything else black.
    const on = shape.id === solo || shape.group === solo;
    uniforms.uColor.value = new THREE.Vector3(1, 1, 1);
    uniforms.uBrightness.value = on ? 1 : 0;
  } else if (settings.testPattern) {
    uniforms.uMap.value = patternTexture(shape.id, face, faceIndex, fa);
    uniforms.uHasMap.value = true;
  } else if (f.kind === 'off') {
    uniforms.uBrightness.value = 0;
  } else {
    uniforms.uColor.value = hexToVec3(f.color);
    uniforms.uBrightness.value = f.brightness ?? 1;
    const entry = f.kind === 'media' ? media.get(f.media) : f.kind === 'html' && media.html ? media.html.get(f.html) : null;
    if (entry && entry.texture) {
      uniforms.uMap.value = entry.texture;
      uniforms.uHasMap.value = true;
      uniforms.uHtml.value = !!entry.html;
      const rg = f.region;
      if (rg) uniforms.uRegion.value.set(rg.x, 1 - rg.y - rg.height, rg.width, rg.height);
      let ia = (entry.aspect || 1) * (rg ? rg.width / rg.height : 1);
      const rot = ((f.rotation || 0) % 360 + 360) % 360;
      if (Math.abs(rot - 90) < 45 || Math.abs(rot - 270) < 45) ia = 1 / ia;
      let rx = 1;
      let ry = 1;
      const k = fa / ia;
      if (f.fit === 'cover') k < 1 ? (rx = k) : (ry = 1 / k);
      if (f.fit === 'contain') k > 1 ? (rx = k) : (ry = 1 / k);
      uniforms.uContain.value = f.fit === 'contain';
      uniforms.uUvTransform.value.setUvTransform((1 - rx) / 2, (1 - ry) / 2, rx, ry, (f.rotation || 0) * DEG, 0.5, 0.5);
    }
  }
  // Open surfaces (panels, lathe profiles, imported and scanned meshes) are visible from both sides.
  const doubleSide = ['panel', 'lathe', 'mesh', 'polygon', 'curved'].includes(shape.type);
  return new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: FRAG, side: doubleSide ? THREE.DoubleSide : THREE.FrontSide });
}

/** BufferGeometry from a shared-geometry mesh, one group per face in `faces` order. */
function meshGeometry(mesh, faces) {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  for (const g of mesh.groups) geom.addGroup(g.start, g.count, Math.max(0, faces.indexOf(g.face)));
  geom.computeBoundingSphere();
  return geom;
}

function makeGeometry(shape) {
  if (shape.type === 'cylinder') {
    // thetaStart = PI puts the texture seam at the back (-z), away from a projector in front.
    return new THREE.CylinderGeometry(shape.radiusTop ?? shape.radius, shape.radius, shape.height, shape.segments, 1, false, Math.PI, Math.PI * 2);
  }
  if (shape.type === 'panel') return new THREE.PlaneGeometry(shape.size.x, shape.size.y);
  return new THREE.BoxGeometry(shape.size.x, shape.size.y, shape.size.z);
}

/** Build a group with one mesh per visible shape. */
export function buildShapes(state, media, { edges = false, edgeColor = 0xffffff } = {}) {
  const group = new THREE.Group();
  // Groups move their shapes together: one Object3D per group with the group's transform.
  const groupNodes = new Map();
  for (const g of state.groups || []) {
    const node = new THREE.Group();
    node.name = `group:${g.id}`;
    node.position.set(g.position.x, g.position.y, g.position.z);
    node.rotation.set(g.rotation.x * DEG, g.rotation.y * DEG, g.rotation.z * DEG, 'YXZ');
    groupNodes.set(g.id, node);
    group.add(node);
  }
  for (const shape of state.shapes) {
    if (!shape.visible) continue;
    const faces = facesFor(shape.type);
    let geom;
    let shared = null;
    if (threeNative(shape)) geom = makeGeometry(shape);
    else {
      const model = shape.type === 'mesh' ? media.get(shape.model) : null;
      if (shape.type === 'mesh' && !(model && model.data)) continue; // not loaded (yet): rebuilt when it is
      shared = G.buildMesh(shape, model && model.data);
      if (!shared || !shared.indices.length) continue;
      geom = meshGeometry(shared, faces);
    }
    const mats = faces.map((face, i) => makeFaceMaterial(shape, face, i, state.settings, media, shared));
    const mesh = new THREE.Mesh(geom, shape.type === 'panel' ? mats[0] : mats);
    mesh.name = shape.id;
    mesh.userData.shapeId = shape.id;
    mesh.position.set(shape.position.x, shape.position.y, shape.position.z);
    mesh.rotation.set(shape.rotation.x * DEG, shape.rotation.y * DEG, shape.rotation.z * DEG, 'YXZ');
    // Solo shows only the chosen shape: no outlines on the others.
    if (edges || ((state.settings.showEdges || state.settings.testPattern) && !state.settings.solo)) {
      const lines = new THREE.LineSegments(new THREE.EdgesGeometry(geom, 25), new THREE.LineBasicMaterial({ color: edgeColor }));
      lines.raycast = () => {};
      mesh.add(lines);
    }
    (groupNodes.get(shape.group) || group).add(mesh);
  }
  return group;
}

export function disposeGroup(group) {
  group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) [].concat(o.material).forEach((m) => m.dispose());
  });
}

// ---------------------------------------------------------------------------------------------
// Projector-space surfaces: 2D regions of the output image (0..1, y down), drawn with an
// orthographic camera over the 3D scene. Content is mapped by the homography from the surface's
// corners (TL, TR, BR, BL) to the image, or stretched over the outline's bounding box.
// ---------------------------------------------------------------------------------------------
/** Homography that maps the unit square (0,0),(1,0),(1,1),(0,1) to the quad q (TL, TR, BR, BL). */
function squareToQuad(q) {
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
    const den = dx1 * dy2 - dx2 * dy1;
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
  }
  return new THREE.Matrix3().set(x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1);
}

/** Grid mesh of a curved quad (corners TL, TR, BR, BL + bend point), with the content's UVs. */
function curvedQuadGeometry(corners, bend, n = 32) {
  const P = G.curvedQuad(corners, bend);
  const pos = [];
  const uv = [];
  const idx = [];
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const [x, y] = P(i / n, j / n);
      pos.push(x, y, 0);
      uv.push(i / n, 1 - j / n);
    }
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * (n + 1) + i;
    idx.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geom.setIndex(idx);
  return geom;
}

/** Group of surface meshes for an orthographic camera over 0..1 (x right, y down). */
export function buildSurfaces(state, media, { outlines = false, aspect = 16 / 9 } = {}) {
  const group = new THREE.Group();
  (state.surfaces || []).forEach((su, index) => {
    if (!su.visible || su.outline.length < 3) return;
    let corners = su.corners;
    const geom = su.bend && corners ? curvedQuadGeometry(corners, su.bend) : new THREE.ShapeGeometry(new THREE.Shape(su.outline.map(([x, y]) => new THREE.Vector2(x, y))));
    if (!corners) {
      const xs = su.outline.map((p) => p[0]);
      const ys = su.outline.map((p) => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    }
    // Content aspect from the corners (output pixels), for cover / contain.
    const W = aspect;
    const len = (a, b) => Math.hypot((b[0] - a[0]) * W, b[1] - a[1]);
    const aw = (len(corners[0], corners[1]) + len(corners[3], corners[2])) / 2;
    const ah = (len(corners[0], corners[3]) + len(corners[1], corners[2])) / 2;
    const fake = { id: su.id, type: 'panel', size: { x: aw || 1, y: ah || 1 }, faces: { front: su.face }, mask: su.mask, group: undefined };
    const mat = makeFaceMaterial(fake, 'front', index, state.settings, media);
    mat.side = THREE.DoubleSide;
    if (!su.bend) {
      // position (output, y down) -> square (u right, t down) -> texture uv (v up).
      const toSquare = squareToQuad(corners).invert();
      const flip = new THREE.Matrix3().set(1, 0, 0, 0, -1, 1, 0, 0, 1);
      mat.uniforms.uProjective.value = true;
      mat.uniforms.uHomography.value = flip.multiply(toSquare);
    }
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = `surface:${su.id}`;
    mesh.renderOrder = index;
    if (outlines || ((state.settings.showEdges || state.settings.testPattern) && !state.settings.solo)) {
      const pts = su.outline.map(([x, y]) => new THREE.Vector3(x, y, 0));
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffffff }));
      mesh.add(line);
    }
    group.add(mesh);
  });
  return group;
}

/** Apply the projector pose and lens to a PerspectiveCamera. */
export function applyProjector(camera, p, aspect) {
  camera.position.set(p.position.x, p.position.y, p.position.z);
  camera.rotation.set(p.rotation.x * DEG, p.rotation.y * DEG, p.rotation.z * DEG, 'YXZ');
  camera.fov = p.fov;
  camera.aspect = aspect;
  camera.near = p.near;
  camera.far = p.far;
  camera.updateProjectionMatrix();
  // Lens shift: move the image by a fraction of its size (projector-style offset).
  const e = camera.projectionMatrix.elements;
  e[8] = 2 * (p.lensShift?.x || 0);
  e[9] = 2 * (p.lensShift?.y || 0);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  camera.updateMatrixWorld(true);
}
