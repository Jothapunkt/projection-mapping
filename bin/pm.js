#!/usr/bin/env node
'use strict';
// Command line client for the projection mapping app's HTTP API.
// Run `node bin/pm.js help` (or `npm run cli -- help`) for usage.

const fs = require('fs');
const path = require('path');

const HELP = `Usage: pm <command> [args] [--url http://127.0.0.1:7777] [--token TOKEN]

Scene
  state                              Print the whole scene as JSON
  shapes                             List shapes (one line each)
  shape <id>                         Print one shape as JSON
  add <cuboid|cylinder> [k=v ...]    Add a shape, e.g. add cuboid id=box2 size.x=0.4 position.y=0.2
  set <id|projector|settings> k=v .. Set values by dotted path, e.g. set box1 position.x=0.12 rotation.y=30
  nudge <id|projector> k=delta ..    Add to numeric values, e.g. nudge projector rotation.x=-0.5 position.z=0.01
  rm <id>                            Remove a shape
  face <id> <face|all|a,b> <color #rrggbb | media FILE [fit=cover] | off> [k=v ...]
                                     Set face content, e.g. face cyl1 side media cat.gif fit=cover
  undo | redo                        Step through change history
  save <file.json>                   Write the scene to a file
  load <file.json>                   Replace the scene with a file

Projector and output
  projector                          Print projector pose and lens
  look-at <x> <y> <z>                Point the projector at a world position (keeps roll)
  pattern on|off                     Calibration test pattern (labelled faces, grid, outlines)
  edges on|off                       White outlines over the normal content
  blackout on|off                    Output pure black
  displays                           List monitors
  output <monitor|displayId> [--windowed]
                                     Move the output window to monitor 1, 2, 3 ... (or a display id), fullscreen by default

Media
  media                              List media files
  media add <file> [file ...]        Upload images, GIFs or videos
  media rm <name>                    Delete a media file

Feedback loop images (default folder: ./captures)
  screenshot [file] [--max-width N] [--jpeg]   Save what the projector output shows
  webcam [file] [--max-width N] [--png]        Save the current webcam frame
  webcam devices                               List cameras
  webcam use <deviceId|index>                  Switch camera
  capture [dir] [--max-width N]                Save a webcam frame and an output screenshot together

Other
  raw <METHOD> <path> [json]         Call any API endpoint, e.g. raw GET /api
  help

Paths use the shape's own fields: position.x, rotation.y, size.z, radius, height, visible, name,
faces.front.color, faces.side.media, faces.top.kind, ... Projector: position.*, rotation.*, fov,
lensShift.x, lensShift.y. Settings: testPattern, showEdges, blackout, background.
`;

// ---------- args ----------
const argv = process.argv.slice(2);
const opts = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=');
    if (v !== undefined) opts[k] = v;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') && ['url', 'token', 'max-width', 'quality'].includes(k)) opts[k] = argv[++i];
    else opts[k] = true;
  } else pos.push(a);
}
const BASE = (opts.url || process.env.PM_URL || 'http://127.0.0.1:7777').replace(/\/$/, '');
const TOKEN = opts.token || process.env.PM_TOKEN || null;

// ---------- http ----------
async function api(method, p, body, { raw = false, contentType } = {}) {
  const headers = {};
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  let payload;
  if (Buffer.isBuffer(body)) {
    payload = body;
    headers['Content-Type'] = contentType || 'application/octet-stream';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(BASE + p, { method, headers, body: payload });
  } catch (err) {
    throw new Error(`Cannot reach the app at ${BASE} (${err.cause?.code || err.message}). Is it running? Start it with "npm start".`);
  }
  if (!res.ok) {
    let msg = await res.text();
    try {
      msg = JSON.parse(msg).error || msg;
    } catch {}
    throw new Error(`${res.status}: ${msg}`);
  }
  if (raw) return Buffer.from(await res.arrayBuffer());
  return res.json();
}

// ---------- helpers ----------
function parseValue(v) {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null') return null;
  if (/^-?\d*\.?\d+(e-?\d+)?$/i.test(v)) return parseFloat(v);
  if (/^[[{"]/.test(v)) {
    try {
      return JSON.parse(v);
    } catch {}
  }
  return v;
}

function setPath(obj, dotted, value) {
  const keys = dotted.split('.');
  let o = obj;
  keys.slice(0, -1).forEach((k) => (o = o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {}));
  o[keys[keys.length - 1]] = value;
  return obj;
}

function getPath(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function kvPatch(pairs) {
  const patch = {};
  for (const pair of pairs) {
    const i = pair.indexOf('=');
    if (i < 1) throw new Error(`Expected key=value, got "${pair}"`);
    setPath(patch, pair.slice(0, i), parseValue(pair.slice(i + 1)));
  }
  return patch;
}

const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const onOff = (v) => {
  if (!['on', 'off', 'true', 'false', '1', '0'].includes(v)) throw new Error('Expected on or off');
  return ['on', 'true', '1'].includes(v);
};
const fmt = (v) => `(${[v.x, v.y, v.z].map((n) => +n.toFixed(4)).join(', ')})`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function imgQuery(extra = {}) {
  const q = new URLSearchParams(extra);
  if (opts['max-width']) q.set('maxWidth', opts['max-width']);
  if (opts.quality) q.set('quality', opts.quality);
  return q.toString() ? `?${q}` : '';
}

async function saveImage(endpoint, file, ext, query) {
  const buf = await api('GET', endpoint + query, undefined, { raw: true });
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, buf);
  return path.resolve(file);
}

async function target(id) {
  if (id === 'projector') return { kind: 'projector', get: () => api('GET', '/api/projector'), patch: (b) => api('PATCH', '/api/projector', b) };
  if (id === 'settings') return { kind: 'settings', get: () => api('GET', '/api/settings'), patch: (b) => api('PATCH', '/api/settings', b) };
  const enc = encodeURIComponent(id);
  return { kind: 'shape', get: () => api('GET', `/api/shapes/${enc}`), patch: (b) => api('PATCH', `/api/shapes/${enc}`, b) };
}

// ---------- commands ----------
const commands = {
  help: () => out(HELP),
  state: async () => out(await api('GET', '/api/state')),
  shapes: async () => {
    const shapes = await api('GET', '/api/shapes');
    if (!shapes.length) return out('No shapes.');
    for (const s of shapes) {
      const dims = s.type === 'cuboid' ? `size ${fmt(s.size)}` : `r ${s.radius} h ${s.height}`;
      const faces = Object.entries(s.faces).map(([f, c]) => `${f}:${c.kind === 'media' ? c.media : c.kind === 'off' ? 'off' : c.color}`).join(' ');
      out(`${s.id.padEnd(8)} ${s.type.padEnd(8)} pos ${fmt(s.position)} rot ${fmt(s.rotation)} ${dims}${s.visible ? '' : ' [hidden]'}\n         ${faces}`);
    }
  },
  shape: async ([id]) => out(await api('GET', `/api/shapes/${encodeURIComponent(id)}`)),
  add: async ([type, ...kv]) => out(await api('POST', '/api/shapes', { ...kvPatch(kv), type })),
  set: async ([id, ...kv]) => {
    if (!id || !kv.length) throw new Error('Usage: set <id|projector|settings> key=value ...');
    out(await (await target(id)).patch(kvPatch(kv)));
  },
  nudge: async ([id, ...kv]) => {
    if (!id || !kv.length) throw new Error('Usage: nudge <id|projector> key=delta ...');
    const t = await target(id);
    const cur = await t.get();
    const patch = {};
    for (const pair of kv) {
      const [k, d] = pair.split('=');
      const base = getPath(cur, k);
      if (typeof base !== 'number') throw new Error(`"${k}" is not a number on ${id}`);
      setPath(patch, k, Math.round((base + parseFloat(d)) * 1e6) / 1e6);
    }
    out(await t.patch(patch));
  },
  rm: async ([id]) => out(await api('DELETE', `/api/shapes/${encodeURIComponent(id)}`)),
  face: async ([id, faces, kind, value, ...kv]) => {
    if (!id || !faces || !kind) throw new Error('Usage: face <id> <face|all|a,b> <color #rrggbb | media FILE | off> [k=v ...]');
    const content = { kind };
    if (kind === 'color') content.color = value;
    else if (kind === 'media') content.media = value;
    else if (kind !== 'off') throw new Error('Face kind must be color, media or off');
    else if (value) kv.unshift(value);
    Object.assign(content, kvPatch(kv));
    out(await api('POST', `/api/shapes/${encodeURIComponent(id)}/faces`, { faces: faces === 'all' ? 'all' : faces.split(','), content }));
  },
  undo: async () => out((await api('POST', '/api/undo')).ok ? 'Undone.' : 'Nothing to undo.'),
  redo: async () => out((await api('POST', '/api/redo')).ok ? 'Redone.' : 'Nothing to redo.'),
  save: async ([file]) => {
    fs.writeFileSync(file, JSON.stringify(await api('GET', '/api/state'), null, 2));
    out(`Saved ${path.resolve(file)}`);
  },
  load: async ([file]) => {
    await api('PUT', '/api/state', JSON.parse(fs.readFileSync(file, 'utf8')));
    out(`Loaded ${path.resolve(file)}`);
  },
  projector: async () => out(await api('GET', '/api/projector')),
  'look-at': async ([x, y, z]) => out(await api('POST', '/api/projector/look-at', { x: +x, y: +y, z: +z })),
  pattern: async ([v]) => out(await api('PATCH', '/api/settings', { testPattern: onOff(v) })),
  edges: async ([v]) => out(await api('PATCH', '/api/settings', { showEdges: onOff(v) })),
  blackout: async ([v]) => out(await api('PATCH', '/api/settings', { blackout: onOff(v) })),
  displays: async () => {
    for (const d of await api('GET', '/api/displays')) {
      out(`${d.label.padEnd(24)} id ${String(d.id).padEnd(12)} ${d.pixels.width}x${d.pixels.height} at (${d.bounds.x},${d.bounds.y})${d.primary ? ' [main]' : ''}${d.output ? ' [output]' : ''}`);
    }
  },
  output: async ([id]) => {
    const which = /^[1-9]$/.test(id) ? { number: +id } : { displayId: id };
    out(await api('POST', '/api/output', { ...which, fullscreen: !opts.windowed }));
  },
  media: async ([sub, ...files]) => {
    if (!sub) {
      const list = await api('GET', '/api/media');
      return out(list.length ? list.map((m) => `${m.name}  (${m.type}, ${Math.round(m.bytes / 1024)} KB)`).join('\n') : 'No media.');
    }
    if (sub === 'add') {
      for (const f of files) {
        const r = await api('POST', `/api/media?name=${encodeURIComponent(path.basename(f))}`, fs.readFileSync(f));
        out(`Added ${r.name}`);
      }
      return;
    }
    if (sub === 'rm') return out(await api('DELETE', `/api/media/${encodeURIComponent(files[0])}`));
    throw new Error('Usage: media [add <file...> | rm <name>]');
  },
  screenshot: async ([file]) => {
    const ext = opts.jpeg ? 'jpg' : 'png';
    file = file || path.join('captures', `output-${stamp()}.${ext}`);
    out(await saveImage('/api/screenshot', file, ext, imgQuery(opts.jpeg ? { format: 'jpeg' } : {})));
  },
  webcam: async ([sub, arg]) => {
    if (sub === 'devices') {
      const { current, devices } = await api('GET', '/api/webcam/devices');
      return out(devices.map((d, i) => `${i}: ${d.label}${d.deviceId === current ? ' [active]' : ''}\n   ${d.deviceId}`).join('\n') || 'No cameras.');
    }
    if (sub === 'use') {
      let deviceId = arg;
      if (/^\d+$/.test(arg)) deviceId = (await api('GET', '/api/webcam/devices')).devices[+arg]?.deviceId;
      return out(await api('POST', '/api/webcam', { deviceId }));
    }
    const ext = opts.png ? 'png' : 'jpg';
    const file = sub || path.join('captures', `webcam-${stamp()}.${ext}`);
    out(await saveImage('/api/webcam', file, ext, imgQuery(opts.png ? { format: 'png' } : {})));
  },
  capture: async ([dir = 'captures']) => {
    const s = stamp();
    const webcam = await saveImage('/api/webcam', path.join(dir, `webcam-${s}.jpg`), 'jpg', imgQuery());
    const output = await saveImage('/api/screenshot', path.join(dir, `output-${s}.png`), 'png', imgQuery());
    out({ webcam, output });
  },
  raw: async ([method, p, body]) => out(await api(method.toUpperCase(), p, body ? JSON.parse(body) : undefined)),
};

const [cmd, ...rest] = pos;
const fn = commands[cmd || 'help'];
if (!fn) {
  console.error(`Unknown command "${cmd}". Run "pm help".`);
  process.exit(2);
}
Promise.resolve(fn(rest)).catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
