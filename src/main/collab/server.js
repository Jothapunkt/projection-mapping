'use strict';
// Collaboration host: other copies of the app on the local network join this one and edit the same
// scene live. This PC (the one with the projector) keeps the only scene; guests send their changes
// here and follow every change through Server-Sent Events. See docs/API.md, "Collaboration".
//
//   POST /collab/join { code, name }        -> { token, user, users, host, rev, state, media, ... }
//   GET  /collab/events                     -> SSE: full, state, presence, media, workspace, toast, ended
//   GET  /collab/state                      -> { rev, state } (after a gap in rev)
//   POST /collab/call { method, args }      -> a SceneStore method, as this user (per-user undo)
//   POST /collab/service { name, args }     -> calibration and other services that run on this PC
//   POST /collab/presence { selection, view }, POST /collab/leave
//   GET|POST /collab/media, GET|DELETE /collab/media/:name, GET /collab/photos/:id, GET /collab/webcam
// Everything but join needs "Authorization: Bearer <token>" (or ?token=).

const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { URL } = require('url');

const COLORS = ['#ff9f0a', '#30d158', '#0a84ff', '#ff375f', '#bf5af2', '#64d2ff', '#ffd60a', '#ac8e68'];
const MAX_BODY = 512 * 1024 * 1024;
const err = (status, message) => Object.assign(new Error(message), { status });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(err(413, 'Body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw err(400, 'Body is not valid JSON');
  }
}

function send(res, status, body, type) {
  const headers = { 'Cache-Control': 'no-store' };
  if (Buffer.isBuffer(body)) {
    res.writeHead(status, { ...headers, 'Content-Type': type || 'application/octet-stream', 'Content-Length': body.length });
    res.end(body);
  } else {
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body === undefined ? { ok: true } : body));
  }
}

const randomCode = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');

/**
 * opts: {
 *   store,                 the SceneStore
 *   storeMethods,          SceneStore methods guests may call
 *   services: {            what runs on this PC for a guest (all optional)
 *     media,               MediaLibrary
 *     workspace,           WorkspaceManager (status only)
 *     remote: { name: async (args...) => result },   calibration, lookAt, workspace save, ...
 *     webcamFrame(opts) -> { type, buffer },  photoImage(id, opts) -> { type, buffer },
 *     outputSize() -> { width, height },
 *   },
 *   port = 7779, host = '0.0.0.0', name (shown to guests), hostName (the host's person name),
 *   code (6 digits; random when not given)
 * }
 * Returns an EventEmitter with { port, code, users(), kick(id), setHostPresence(p), broadcast(event, data),
 * stop() }. Emits 'users' (list) whenever someone joins, leaves or changes their selection.
 */
async function createCollabServer({ store, storeMethods, services = {}, port = 7779, host = '0.0.0.0', name = 'Projection Mapping', hostName = 'Host', code = null } = {}) {
  const self = new EventEmitter();
  self.code = code ? String(code) : randomCode();
  self.name = name;
  const users = new Map(); // token -> user
  const hostUser = { id: 'host', name: hostName, color: COLORS[0], host: true, selection: null, view: null };
  const streams = new Set(); // { res, user }
  const failures = new Map(); // ip -> [times]
  let userSeq = 0;
  let stopped = false;

  const publicUser = (u) => ({ id: u.id, name: u.name, color: u.color, host: !!u.host, selection: u.selection || null, view: u.view || null });
  self.users = () => [publicUser(hostUser), ...[...users.values()].map(publicUser)];
  const nameOf = (id) => (id === 'host' ? hostUser.name : [...users.values()].find((u) => u.id === id)?.name || id);
  const prevAuthorName = store.authorName;
  store.authorName = (id) => nameOf(id);

  function emitTo(stream, event, data) {
    try {
      stream.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  }
  self.broadcast = (event, data, { except = null } = {}) => {
    for (const s of streams) if (s.user !== except) emitTo(s, event, data);
  };
  const usersChanged = () => {
    const list = self.users();
    self.broadcast('presence', list);
    self.emit('users', list);
  };

  const onChange = (_state, info) => {
    if (info) self.broadcast('state', { rev: info.rev, changes: info.changes, author: info.author });
  };
  store.on('change', onChange);

  self.setHostPresence = (p = {}) => {
    hostUser.selection = p.selection === undefined ? hostUser.selection : p.selection;
    hostUser.view = p.view === undefined ? hostUser.view : p.view;
    usersChanged();
  };
  self.setHostName = (n) => {
    hostUser.name = String(n || 'Host').slice(0, 40);
    usersChanged();
  };

  function dropUser(token, event, data) {
    const u = users.get(token);
    if (!u) return null;
    users.delete(token);
    for (const s of [...streams]) {
      if (s.user !== u) continue;
      if (event) emitTo(s, event, data);
      streams.delete(s);
      try {
        s.res.end();
      } catch {}
    }
    usersChanged();
    return u;
  }

  self.kick = (id) => {
    const entry = [...users.entries()].find(([, u]) => u.id === id || u.name === id);
    if (!entry) throw err(404, `Nobody called "${id}" is connected (${[...users.values()].map((u) => u.id).join(', ') || 'no guests'})`);
    const u = dropUser(entry[0], 'ended', { reason: 'kicked', message: 'The host removed you from the session.' });
    return { removed: u.id, name: u.name };
  };

  function checkCode(ip, given) {
    const now = Date.now();
    const recent = (failures.get(ip) || []).filter((t) => now - t < 60e3);
    if (recent.length >= 5) throw err(429, 'Too many wrong codes. Wait a minute and try again.');
    if (String(given || '').trim() !== self.code) {
      recent.push(now);
      failures.set(ip, recent);
      throw err(401, 'Wrong session code');
    }
    failures.delete(ip);
  }

  const auth = (req, url) => {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : url.searchParams.get('token');
    const u = token && users.get(token);
    if (!u) throw err(401, 'Not joined (or removed from the session). Join again with the code.');
    u.seen = Date.now();
    return { token, user: u };
  };

  const imageQuery = (q) => ({
    format: 'jpeg',
    quality: q.has('quality') ? parseInt(q.get('quality'), 10) || 80 : 80,
    maxWidth: q.has('maxWidth') ? parseInt(q.get('maxWidth'), 10) || 0 : 960,
    camera: q.get('camera') || 'main',
  });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname.replace(/\/+$/, '');
    const m = req.method;

    if (m === 'GET' && (p === '/collab' || p === '/collab/info')) {
      return send(res, 200, { app: 'projection-mapping', name: self.name, users: self.users().length, workspace: services.workspace ? services.workspace.status().name : null });
    }

    if (m === 'POST' && p === '/collab/join') {
      const body = await readJson(req);
      checkCode(req.socket.remoteAddress || '', body.code);
      const token = crypto.randomBytes(24).toString('hex');
      const n = ++userSeq;
      const user = {
        id: `u${n}`,
        name: String(body.name || `Guest ${n}`).trim().slice(0, 40) || `Guest ${n}`,
        color: COLORS[n % COLORS.length],
        selection: null,
        view: null,
        seen: Date.now(),
        ip: req.socket.remoteAddress,
      };
      users.set(token, user);
      usersChanged();
      self.emit('joined', publicUser(user));
      self.broadcast('toast', `${user.name} joined`, { except: user });
      let outputSize = null;
      try {
        outputSize = services.outputSize ? await Promise.race([services.outputSize(), new Promise((r) => setTimeout(() => r(null), 1500))]) : null;
      } catch {}
      return send(res, 200, {
        token,
        user: publicUser(user),
        users: self.users(),
        host: { name: self.name },
        rev: store.rev,
        state: store.get(),
        media: services.media ? services.media.list() : [],
        workspace: services.workspace ? services.workspace.status() : null,
        outputSize,
      });
    }

    const { token, user } = auth(req, url);

    if (m === 'GET' && p === '/collab/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.flushHeaders?.();
      const stream = { res, user };
      streams.add(stream);
      emitTo(stream, 'full', { rev: store.rev, state: store.get() });
      emitTo(stream, 'presence', self.users());
      req.on('close', () => streams.delete(stream));
      return;
    }
    if (m === 'GET' && p === '/collab/state') return send(res, 200, { rev: store.rev, state: store.get() });

    if (m === 'POST' && p === '/collab/call') {
      const { method, args = [] } = await readJson(req);
      if (!storeMethods.includes(method)) throw err(400, `Unknown method ${method}`);
      if (!Array.isArray(args)) throw err(400, 'args must be an array');
      // Guests undo their own changes (src/main/state.js, undoMine).
      const fn = method === 'undo' ? 'undoMine' : method === 'redo' ? 'redoMine' : method;
      const result = store.as(user.id, () => (fn === 'undoMine' || fn === 'redoMine' ? store[fn](user.id) : store[fn](...args)));
      return send(res, 200, { result: result === undefined ? null : result });
    }

    if (m === 'POST' && p === '/collab/service') {
      const { name: svc, args = [] } = await readJson(req);
      const remote = services.remote || {};
      if (!Object.prototype.hasOwnProperty.call(remote, svc)) throw err(400, `Unknown service ${svc} (${Object.keys(remote).join(', ')})`);
      const result = await store.as(user.id, () => remote[svc](...(Array.isArray(args) ? args : [args])));
      return send(res, 200, { result: result === undefined ? null : result });
    }

    if (m === 'POST' && p === '/collab/presence') {
      const body = await readJson(req);
      if (body.selection !== undefined) user.selection = typeof body.selection === 'string' || body.selection === null ? body.selection : null;
      if (body.view !== undefined) user.view = typeof body.view === 'string' || body.view === null ? body.view : null;
      usersChanged();
      return send(res, 200, { ok: true });
    }

    if (m === 'POST' && p === '/collab/leave') {
      dropUser(token);
      self.broadcast('toast', `${user.name} left`);
      self.emit('left', publicUser(user));
      return send(res, 200, { ok: true });
    }

    // Media library on this PC
    const media = services.media;
    if (media && p === '/collab/media') {
      if (m === 'GET') return send(res, 200, media.list());
      if (m === 'POST') {
        const nm = url.searchParams.get('name');
        if (!nm) throw err(400, 'Upload with ?name=<file name>');
        const r = media.save(nm, await readBody(req), { overwrite: url.searchParams.get('overwrite') === '1' });
        self.broadcast('toast', `${user.name} added ${r.name || nm}`, { except: user });
        return send(res, 200, r);
      }
    }
    if (media && p.startsWith('/collab/media/')) {
      const nm = decodeURIComponent(p.slice('/collab/media/'.length));
      if (m === 'GET') {
        const { file, type } = media.resolve(nm);
        return send(res, 200, fs.readFileSync(file), type);
      }
      if (m === 'DELETE') return send(res, 200, media.remove(nm));
    }
    if (m === 'GET' && p.startsWith('/collab/photos/') && services.photoImage) {
      const id = decodeURIComponent(p.slice('/collab/photos/'.length));
      const r = services.photoImage(id, { maxWidth: url.searchParams.has('maxWidth') ? parseInt(url.searchParams.get('maxWidth'), 10) : 0 });
      return send(res, 200, r.buffer, r.type);
    }
    if (m === 'GET' && p === '/collab/webcam' && services.webcamFrame) {
      const r = await services.webcamFrame(imageQuery(url.searchParams));
      return send(res, 200, r.buffer, r.type);
    }
    throw err(404, `No route for ${m} ${p}`);
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (stopped) throw err(503, 'The session has ended');
      await handle(req, res);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error('[collab]', e);
      if (!res.headersSent) send(res, status, { error: e.message });
      else res.end();
    }
  });
  server.keepAliveTimeout = 65e3;

  // Comments keep the event streams open through idle routers and proxies.
  const heartbeat = setInterval(() => {
    for (const s of streams) {
      try {
        s.res.write(': ping\n\n');
      } catch {}
    }
  }, 15e3);

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  self.port = server.address().port;

  self.stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(heartbeat);
    for (const s of streams) {
      emitTo(s, 'ended', { reason: 'stopped', message: 'The host ended the session.' });
      try {
        s.res.end();
      } catch {}
    }
    streams.clear();
    users.clear();
    store.removeListener('change', onChange);
    store.authorName = prevAuthorName;
    server.close();
    server.closeAllConnections?.();
    self.emit('users', []);
  };
  return self;
}

module.exports = { createCollabServer, COLORS };
