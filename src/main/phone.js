'use strict';
// Phone camera over WebRTC: an HTTPS page on the local network that a phone (iPhone Safari, Android
// Chrome) opens; it sends its camera to the config window peer to peer (H.264/VP8, up to 1080p60,
// low latency). HTTPS is needed because browsers only allow the camera on secure pages, so a
// self-signed certificate is created once and kept in the data folder (the phone shows a warning
// once; accept it). Signaling is one HTTP POST: the phone sends its offer with all ICE candidates and
// gets the answer back (no STUN/TURN; phone and PC must be on the same network).
// Several phones can be connected at once: each one sends a name (kept on the phone, editable on the
// page, or preset with ?name=...) and shows up as the camera device "phone:<name>".

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');

// ---------- self-signed certificate (EC P-256, minimal DER encoder) ----------
function derLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let x = n; x > 0; x >>= 8) bytes.unshift(x & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
};
const seq = (...p) => der(0x30, ...p);
function oid(s) {
  const n = s.split('.').map(Number);
  const out = [40 * n[0] + n[1]];
  for (const v of n.slice(2)) {
    const b = [v & 0x7f];
    for (let x = v >>> 7; x > 0; x >>>= 7) b.unshift(0x80 | (x & 0x7f));
    out.push(...b);
  }
  return der(0x06, Buffer.from(out));
}
const utf8 = (s) => der(0x0c, Buffer.from(s, 'utf8'));
function utcTime(d) {
  const p = (x) => String(x).padStart(2, '0');
  return der(0x17, Buffer.from(`${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`));
}
const ext = (id, value) => seq(oid(id), der(0x04, value));

function createCertificate({ name = 'Projection Mapping phone camera', ips = [], dns = [] } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sigAlg = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const subject = seq(der(0x31, seq(oid('2.5.4.3'), utf8(name))));
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const now = Date.now();
  const san = [
    ...dns.map((d) => der(0x82, Buffer.from(d))),
    ...ips.filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)).map((ip) => der(0x87, Buffer.from(ip.split('.').map(Number)))),
  ];
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))), // v3
    der(0x02, serial),
    sigAlg,
    subject,
    seq(utcTime(new Date(now - 86400e3)), utcTime(new Date(now + 800 * 86400e3))), // Apple: at most 825 days
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(
      ext('2.5.29.17', seq(...san)), // subjectAltName
      ext('2.5.29.37', seq(oid('1.3.6.1.5.5.7.3.1'))), // extKeyUsage: serverAuth
    )),
  );
  const sig = crypto.sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
  const cert = seq(tbs, sigAlg, der(0x03, Buffer.from([0]), sig));
  const pem = (label, buf) => `-----BEGIN ${label}-----\n${buf.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;
  return { cert: pem('CERTIFICATE', cert), key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

// ---------- network addresses ----------
const VIRTUAL = /vethernet|wsl|docker|virtualbox|vmware|vbox|hyper-v|loopback|tailscale|zerotier|utun|br-|veth|virbr/i;
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      const priv = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      out.push({ address: a.address, iface: name, score: (VIRTUAL.test(name) ? 0 : 2) + (priv ? 1 : 0) + (a.address.startsWith('192.168.') ? 1 : 0) });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

// ---------- the page the phone opens ----------
function phonePage() {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>Phone camera</title>
<style>
  html,body{margin:0;height:100%;background:#000;color:#eee;font:15px -apple-system,system-ui,sans-serif}
  video{position:fixed;inset:0;width:100%;height:100%;object-fit:contain;background:#000}
  #ui{position:fixed;left:0;right:0;bottom:0;padding:10px 12px calc(10px + env(safe-area-inset-bottom));background:rgba(0,0,0,.65);display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  select,button,input{font:inherit;padding:8px 10px;border-radius:8px;border:1px solid #555;background:#222;color:#eee}
  button.go{background:#2f7d32;border-color:#2f7d32;font-weight:600}
  #name{width:7.5em}
  #status{flex-basis:100%;font-size:13px;color:#bbb}
  #diag{flex-basis:100%;margin:0;white-space:pre-wrap;word-break:break-all;font:11px ui-monospace,Menlo,monospace;color:#ccc;max-height:45vh;overflow:auto}
  .hide{display:none!important}
  #shot{position:fixed;inset:0;background:rgba(0,0,0,.92);display:flex;flex-direction:column;gap:10px;padding:12px 12px calc(12px + env(safe-area-inset-bottom));box-sizing:border-box;overflow:auto}
  #shot img{flex:1;min-height:0;width:100%;object-fit:contain}
  #shot .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  #shot select,#shot textarea{flex:1;min-width:0}
  #shot textarea{font:inherit;padding:8px 10px;border-radius:8px;border:1px solid #555;background:#222;color:#eee;height:3.2em}
  #flash{position:fixed;inset:0;background:#fff;opacity:0;pointer-events:none;transition:opacity .25s}
</style></head><body>
<video id="v" autoplay muted playsinline></video>
<div id="ui">
  <input id="name" maxlength="32" autocapitalize="off" autocorrect="off" spellcheck="false" title="Camera name: each phone needs its own (letters, digits, -)">
  <select id="cam"><option value="">Back camera</option></select>
  <select id="res">
    <option value="1280x720">720p</option>
    <option value="1920x1080" selected>1080p</option>
    <option value="3840x2160">4K</option>
  </select>
  <select id="fps"><option>30</option><option selected>60</option></select>
  <select id="pref" title="When the network or encoder can't keep up">
    <option value="maintain-framerate" selected>Keep fps</option>
    <option value="maintain-resolution">Keep sharpness</option>
    <option value="balanced">Balanced</option>
  </select>
  <button id="go" class="go">Start</button>
  <button id="snap" title="Take a reference photo for the agent, e.g. a measuring tape held against a face">Photo</button>
  <button id="pick" title="Use a photo from the camera app or the gallery">…</button>
  <input id="file" type="file" accept="image/*" class="hide">
  <button id="ui-hide" title="Hide the controls; tap the screen to show them">Hide</button>
  <button id="diag-btn" title="Connection details: addresses offered by both sides and the checks between them">Details</button>
  <div id="status">Hold the phone in landscape and keep it still. Tap Start.</div>
  <pre id="diag" class="hide"></pre>
</div>
<div id="flash"></div>
<div id="shot" class="hide">
  <img id="shot-img" alt="">
  <div class="row"><span>Shows</span><select id="shot-target"></select></div>
  <div class="row"><textarea id="shot-note" placeholder="Note for the agent, e.g. tape along the top edge, left corner at 0"></textarea></div>
  <div class="row"><button id="shot-save" class="go">Save to workspace</button><button id="shot-retake">Retake</button><button id="shot-cancel">Cancel</button><span id="shot-status" style="font-size:13px;color:#bbb"></span></div>
</div>
<script>
const $ = (id) => document.getElementById(id);
const OFFER_URL = location.pathname.replace(/\\/$/, '') + '/offer';
let stream = null, pc = null, running = false, wake = null, statsTimer = null, retryTimer = null;
const status = (t) => ($('status').textContent = t);
// Connection diagnostics (src/renderer/shared/ice.mjs). lastIce: the previous attempt that did not
// connect; it is also sent to the app with the next offer, so the app shows what the phone saw.
const ICE = import(location.pathname.replace(/\\/$/, '') + '/ice.mjs');
const NAMES = { local: 'phone', remote: 'PC' };
let lastIce = null;
async function snapshot(p) {
  return (await ICE).iceSnapshot(p);
}
async function renderDiag() {
  if ($('diag').classList.contains('hide')) return;
  const ice = await ICE;
  const parts = [];
  if (pc) parts.push('Current attempt:\\n' + ice.formatIce(await ice.iceSnapshot(pc), NAMES));
  if (lastIce) parts.push('Previous attempt:\\n' + ice.formatIce(lastIce, NAMES));
  $('diag').textContent = parts.join('\\n\\n') || 'Not connected yet. Tap Start.';
}
$('diag-btn').onclick = (e) => { e.stopPropagation(); $('diag').classList.toggle('hide'); renderDiag().catch((err) => ($('diag').textContent = String(err))); };
setInterval(() => renderDiag().catch(() => {}), 1000);

// Camera name: tells several phones apart (device "phone:<name>" in the app). Kept on this phone.
const cleanName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
function defaultName() {
  const ua = navigator.userAgent;
  const kind = /iPhone/.test(ua) ? 'iphone' : /iPad/.test(ua) ? 'ipad' : /Android/.test(ua) ? 'android' : 'phone';
  return kind + '-' + Math.random().toString(36).slice(2, 5);
}
let phoneName = cleanName(new URLSearchParams(location.search).get('name')) || cleanName(localStorage.getItem('pmPhoneName')) || defaultName();
localStorage.setItem('pmPhoneName', phoneName);
$('name').value = phoneName;
$('name').onchange = () => {
  phoneName = cleanName($('name').value) || defaultName();
  $('name').value = phoneName;
  localStorage.setItem('pmPhoneName', phoneName);
  if (running) start();
};

async function listCameras() {
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const cur = $('cam').value;
  $('cam').replaceChildren(...[['', 'Back camera'], ...devs.map((d, i) => [d.deviceId, d.label || 'Camera ' + (i + 1)])].map(([v, l]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = l; return o;
  }));
  $('cam').value = cur;
}

async function openCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  const [w, h] = $('res').value.split('x').map(Number);
  const fps = Number($('fps').value);
  const video = { width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: fps, max: fps } };
  if ($('cam').value) video.deviceId = { exact: $('cam').value }; else video.facingMode = { ideal: 'environment' };
  stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
  $('v').srcObject = stream;
  await listCameras().catch(() => {});
}

function iceDone(pc, ms) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); r(); } });
  });
}

async function connect() {
  clearTimeout(retryTimer);
  if (pc) {
    if (pc.connectionState !== 'connected') lastIce = await snapshot(pc).catch(() => lastIce);
    pc.close();
  }
  const track = stream.getVideoTracks()[0];
  const my = pc = new RTCPeerConnection({ iceServers: [] });
  const fps = Number($('fps').value);
  const tr = pc.addTransceiver(track, { direction: 'sendonly', streams: [stream], sendEncodings: [{ maxBitrate: 25e6, maxFramerate: fps }] });
  try {
    const p = tr.sender.getParameters();
    p.degradationPreference = $('pref').value;
    p.encodings = (p.encodings && p.encodings.length ? p.encodings : [{}]).map((e) => ({ ...e, maxBitrate: 25e6, maxFramerate: fps }));
    await tr.sender.setParameters(p);
  } catch {}
  pc.onconnectionstatechange = () => {
    if (my !== pc) return;
    const s = pc.connectionState;
    if (s === 'connected') status('Streaming as "' + phoneName + '"…');
    if (s === 'failed' || s === 'disconnected' || s === 'closed') {
      status('Connection ' + s + ', reconnecting…');
      retry();
      if (s === 'failed') {
        // Say why, if it is clear (details: the Details button).
        Promise.all([ICE, snapshot(my)]).then(([ice, snap]) => {
          const h = ice.iceDiagnosis(snap, NAMES);
          if (h.length && my === pc) status('Connection failed, reconnecting… ' + h[0]);
        }).catch(() => {});
      }
    }
  };
  await pc.setLocalDescription(await pc.createOffer());
  await iceDone(pc, 3000);
  const s = track.getSettings();
  const res = await fetch(OFFER_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sdp: pc.localDescription.sdp, info: { id: phoneName, label: track.label, width: s.width, height: s.height, frameRate: s.frameRate, userAgent: navigator.userAgent, lastIce } }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'HTTP ' + res.status);
  if (my !== pc) return;
  await pc.setRemoteDescription({ type: 'answer', sdp: body.sdp });
  status('Connecting…');
}

function retry(ms = 2000) {
  clearTimeout(retryTimer);
  if (!running) return;
  retryTimer = setTimeout(() => connect().catch((e) => { status('Waiting for the app: ' + e.message); retry(3000); }), ms);
}

async function stats() {
  if (!pc || pc.connectionState !== 'connected') return;
  const r = await pc.getStats();
  r.forEach((x) => {
    if (x.type !== 'outbound-rtp' || x.kind !== 'video') return;
    const now = x.timestamp, bytes = x.bytesSent;
    const kbps = stats.last ? Math.round(((bytes - stats.last.bytes) * 8) / (now - stats.last.t)) : 0;
    stats.last = { bytes, t: now };
    let codec = '';
    if (x.codecId && r.get(x.codecId)) codec = r.get(x.codecId).mimeType.replace('video/', '');
    const lim = x.qualityLimitationReason && x.qualityLimitationReason !== 'none' ? ' · limited by ' + x.qualityLimitationReason : '';
    status('"' + phoneName + '": ' + (x.frameWidth || '?') + '×' + (x.frameHeight || '?') + ' @ ' + Math.round(x.framesPerSecond || 0) + ' fps · ' + (kbps / 1000).toFixed(1) + ' Mbit/s ' + codec + lim);
  });
}

async function start() {
  try {
    running = true;
    $('go').textContent = 'Restart';
    status('Opening camera…');
    await openCamera();
    if ('wakeLock' in navigator) wake = await navigator.wakeLock.request('screen').catch(() => null);
    status('Connecting to the app…');
    await connect();
    clearInterval(statsTimer);
    statsTimer = setInterval(() => stats().catch(() => {}), 1000);
  } catch (e) {
    status('Error: ' + e.message + (location.protocol !== 'https:' ? ' (needs https)' : ''));
    retry(3000);
  }
}
$('go').onclick = start;

// ---------- reference photos: a still picture saved with the workspace for the agent ----------
const BASE = OFFER_URL.slice(0, -'/offer'.length);
let shotBlob = null, shotTaken = null, shotFrom = 'camera';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Full-resolution still where the browser can (Chrome on Android), else the current video frame.
async function grabStill() {
  if (!stream || stream.getVideoTracks()[0].readyState === 'ended') {
    status('Opening camera…');
    await openCamera();
    await sleep(800); // let exposure and focus settle
  }
  const track = stream.getVideoTracks()[0];
  if (typeof ImageCapture === 'function') {
    try {
      const blob = await new ImageCapture(track).takePhoto();
      if (blob && blob.size) return blob;
    } catch {}
  }
  const v = $('v');
  if (!v.videoWidth) await new Promise((r) => v.addEventListener('loadeddata', r, { once: true }));
  return toJpeg(v, v.videoWidth, v.videoHeight);
}

function toJpeg(source, w, h, max = 4096) {
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return new Promise((r, j) => c.toBlob((b) => (b ? r(b) : j(new Error('Could not encode the photo'))), 'image/jpeg', 0.92));
}

async function loadTargets() {
  const sel = $('shot-target');
  const opt = (value, label) => { const o = document.createElement('option'); o.value = value; o.textContent = label; return o; };
  const opts = [opt('', 'Nothing in particular')];
  let def = '';
  try {
    const t = await (await fetch(BASE + '/targets')).json();
    const key = (x) => JSON.stringify({ shape: x.shape || '', face: x.face || '', surface: x.surface || '' });
    for (const a of t.anchors || []) opts.push(opt(key(a), /^anchor/i.test(a.name) ? a.name : 'Anchor: ' + a.name));
    for (const sh of t.shapes || []) {
      opts.push(opt(key({ shape: sh.id }), sh.name + ' (whole ' + sh.type + ')'));
      for (const f of sh.faces) opts.push(opt(key({ shape: sh.id, face: f }), sh.name + ' · ' + f));
    }
    for (const su of t.surfaces || []) opts.push(opt(key({ surface: su.id }), 'Surface: ' + su.name));
    if (t.default && (t.default.shape || t.default.surface)) def = key(t.default);
  } catch {}
  const keep = sel.value;
  sel.replaceChildren(...opts);
  // The app's pick (the anchor face being dragged, ...) first; else what was chosen last time.
  sel.value = def && opts.some((o) => o.value === def) ? def : opts.some((o) => o.value === keep) ? keep : '';
}

function showShot(blob, from) {
  shotBlob = blob;
  shotFrom = from;
  shotTaken = new Date().toISOString();
  const img = $('shot-img');
  if (img.src) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(blob);
  $('shot-status').textContent = Math.round(blob.size / 1024) + ' KB';
  $('shot').classList.remove('hide');
  loadTargets();
}

$('snap').onclick = async (e) => {
  e.stopPropagation();
  try {
    $('flash').style.opacity = 1;
    setTimeout(() => ($('flash').style.opacity = 0), 120);
    showShot(await grabStill(), 'camera');
  } catch (err) { status('Photo failed: ' + err.message); }
};
$('pick').onclick = (e) => { e.stopPropagation(); $('file').click(); };
$('file').onchange = async () => {
  const f = $('file').files[0];
  $('file').value = '';
  if (!f) return;
  try {
    // Re-encode (HEIC from iPhones, huge originals) as a JPEG of at most 4096 px.
    const bmp = await createImageBitmap(f);
    showShot(await toJpeg(bmp, bmp.width, bmp.height), 'file');
  } catch (err) { status('Could not read that picture: ' + err.message); }
};
$('shot-retake').onclick = () => { $('shot').classList.add('hide'); if (shotFrom === 'file') $('file').click(); else $('snap').click(); };
$('shot-cancel').onclick = () => $('shot').classList.add('hide');
$('shot-save').onclick = async () => {
  if (!shotBlob) return;
  const q = new URLSearchParams({ camera: phoneName, note: $('shot-note').value.trim(), takenAt: shotTaken });
  const t = $('shot-target').value ? JSON.parse($('shot-target').value) : {};
  q.set('shape', t.shape || '');
  if (t.face) q.set('face', t.face);
  if (t.surface) q.set('surface', t.surface);
  $('shot-save').disabled = true;
  $('shot-status').textContent = 'Saving…';
  try {
    const res = await fetch(BASE + '/photo?' + q, { method: 'POST', headers: { 'Content-Type': shotBlob.type || 'image/jpeg' }, body: shotBlob });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'HTTP ' + res.status);
    $('shot').classList.add('hide');
    $('shot-note').value = '';
    status('Saved photo ' + body.id + (body.linkedTo ? ' (' + body.linkedTo + ')' : '') + '. Save the workspace in the app to keep it.');
  } catch (err) {
    $('shot-status').textContent = 'Not saved: ' + err.message;
  } finally {
    $('shot-save').disabled = false;
  }
};
for (const id of ['cam', 'res', 'fps', 'pref']) $(id).onchange = () => { if (running) start(); };
$('ui-hide').onclick = (e) => { e.stopPropagation(); $('ui').classList.add('hide'); };
$('v').onclick = () => $('ui').classList.remove('hide');
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && running) {
    if ('wakeLock' in navigator) wake = await navigator.wakeLock.request('screen').catch(() => null);
    if (!stream || stream.getVideoTracks()[0].readyState === 'ended') start();
  }
});
if (!navigator.mediaDevices) status('The camera is not available here. Open the https:// address and accept the certificate warning.');
</script></body></html>`;
}

// ---------- server ----------
// The phone's name as used in the device id "phone:<name>": lowercase letters, digits and dashes.
function phoneId(v) {
  const id = String(v ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return id || 'phone1';
}

/**
 * opts: { dataDir, port, host, onOffer({ sdp, info }) -> Promise<{ sdp }>,
 *   onPhoto(buffer, { camera, shape, face, surface, note, takenAt }) -> photo (reference photos),
 *   photoTargets() -> { default, anchors, shapes, surfaces } (what a photo can be linked to) }
 * Returns { urls, port, token, close() }.
 */
async function startPhoneServer({ dataDir, port = 7778, host = '0.0.0.0', publicHost = null, onOffer, onPhoto = null, photoTargets = null }) {
  const file = path.join(dataDir, 'phone-camera.json');
  let saved = null;
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  const addrs = lanAddresses();
  if (!saved || !saved.cert || !saved.key || !saved.token) {
    const ips = [...new Set(addrs.map((a) => a.address).concat(publicHost && /^\d/.test(publicHost) ? [publicHost] : []))];
    saved = { token: crypto.randomBytes(9).toString('base64url'), ...createCertificate({ ips, dns: ['localhost', os.hostname()] }) };
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
  }
  const base = `/cam/${saved.token}`;
  const page = Buffer.from(phonePage());
  const iceJs = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'shared', 'ice.mjs'));

  const server = https.createServer({ cert: saved.cert, key: saved.key }, async (req, res) => {
    const reply = (status, body, type = 'application/json; charset=utf-8') => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
      res.end(buf);
    };
    const url = new URL(req.url, 'https://x');
    const p = url.pathname.replace(/\/$/, '');
    try {
      if (req.method === 'GET' && p === base) return reply(200, page, 'text/html; charset=utf-8');
      if (req.method === 'GET' && p === `${base}/targets`) {
        if (!photoTargets) return reply(404, { error: 'Photos are not available' });
        return reply(200, photoTargets());
      }
      if (req.method === 'POST' && p === `${base}/photo`) {
        // Raw image bytes; what it shows comes in the query (camera, shape, face, surface, note).
        if (!onPhoto) return reply(404, { error: 'Photos are not available' });
        const chunks = [];
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > 40 * 1024 * 1024) return reply(413, { error: 'Photo too large (max 40 MB)' });
          chunks.push(c);
        }
        const q = url.searchParams;
        const body = { camera: `phone:${phoneId(q.get('camera'))}` };
        for (const k of ['shape', 'face', 'surface', 'note', 'takenAt']) if (q.has(k)) body[k] = q.get(k);
        return reply(200, await onPhoto(Buffer.concat(chunks), body));
      }
      if (req.method === 'GET' && p === `${base}/ice.mjs`) return reply(200, iceJs, 'text/javascript; charset=utf-8');
      if (req.method === 'POST' && p === `${base}/offer`) {
        const chunks = [];
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > 256 * 1024) return reply(413, { error: 'Body too large' });
          chunks.push(c);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (typeof body.sdp !== 'string') return reply(400, { error: 'sdp missing' });
        const info = body.info && typeof body.info === 'object' ? body.info : {};
        info.id = phoneId(info.id);
        info.address = req.socket.remoteAddress;
        return reply(200, await onOffer({ sdp: body.sdp, info }));
      }
      reply(404, { error: 'Not found (use the address shown in the app)' });
    } catch (err) {
      reply(err.status || 500, { error: err.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const hosts = publicHost ? [publicHost] : addrs.map((a) => a.address);
  return {
    port,
    token: saved.token,
    urls: hosts.map((h) => `https://${h}:${port}${base}`),
    close: () => server.close(),
  };
}

module.exports = { startPhoneServer, createCertificate, lanAddresses, phonePage, phoneId };
