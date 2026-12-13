'use strict';
// Collaboration guest: joins a host (src/main/collab/server.js), keeps a mirror of its scene and
// forwards every change to it. Pure Node (global fetch), so it is unit tested without Electron.

const { EventEmitter } = require('events');
const DIFF = require('./diff');

const err = (status, message) => Object.assign(new Error(message), { status });

/** "192.168.1.20", "192.168.1.20:7779" or "http://..." -> "http://192.168.1.20:7779" */
function hostUrl(address, defaultPort = 7779) {
  let a = String(address || '').trim();
  if (!a) throw err(400, 'Give the host address, e.g. 192.168.1.20 or 192.168.1.20:7779');
  if (!/^https?:\/\//i.test(a)) a = `http://${a}`;
  const u = new URL(a);
  if (!u.port) u.port = String(defaultPort);
  return `${u.protocol}//${u.host}`;
}

class Guest extends EventEmitter {
  constructor(url, joined) {
    super();
    this.url = url;
    this.token = joined.token;
    this.user = joined.user;
    this.users = joined.users;
    this.host = joined.host;
    this.state = joined.state;
    this.rev = joined.rev;
    this.media = joined.media || [];
    this.workspace = joined.workspace || null;
    this.outputSize = joined.outputSize || null;
    this.connected = false;
    this.ended = null;
    this._ctrl = null;
    this._retry = 0;
    this._listen();
  }

  get() {
    return DIFF.clone(this.state);
  }

  getHtml(id) {
    const src = (this.state.html || []).find((x) => x.id === id);
    if (!src) throw err(404, `No HTML source "${id}"`);
    return DIFF.clone(src);
  }

  async request(method, path, body, { raw = false, headers = {} } = {}) {
    if (this.ended) throw err(409, 'Not connected to a host any more');
    const isBuf = Buffer.isBuffer(body);
    let res;
    try {
      res = await fetch(this.url + path, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'Content-Type': isBuf ? 'application/octet-stream' : 'application/json' }), ...headers },
        body: body === undefined ? undefined : isBuf ? body : JSON.stringify(body),
      });
    } catch (e) {
      throw err(502, `Host ${this.url} is not reachable: ${e.cause?.code || e.message}`);
    }
    if (raw && res.ok) return res;
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {}
    if (!res.ok) {
      if (res.status === 401) this._end('removed', (data && data.error) || 'Not part of the session any more.');
      throw err(res.status, (data && data.error) || `Host answered ${res.status}`);
    }
    return data;
  }

  /** A SceneStore method on the host, as this guest. */
  async call(method, args = []) {
    return (await this.request('POST', '/collab/call', { method, args })).result;
  }

  /** A service that runs on the host (calibration, lookAt, workspace save, ...). */
  async service(name, args = []) {
    return (await this.request('POST', '/collab/service', { name, args })).result;
  }

  presence(p) {
    return this.request('POST', '/collab/presence', p).catch(() => {});
  }

  /** A binary resource from the host: { type, buffer }. */
  async fetchBinary(path) {
    const res = await this.request('GET', path, undefined, { raw: true });
    return { type: res.headers.get('content-type') || 'application/octet-stream', buffer: Buffer.from(await res.arrayBuffer()) };
  }

  async resync() {
    const r = await this.request('GET', '/collab/state');
    this._setFull(r.rev, r.state);
  }

  _setFull(rev, state) {
    this.rev = rev;
    this.state = state;
    this.emit('change', this.get());
  }

  _onEvent(event, data) {
    switch (event) {
      case 'full':
        this._setFull(data.rev, data.state);
        break;
      case 'state':
        if (data.rev <= this.rev) break; // already have it (from a full state)
        if (data.rev !== this.rev + 1) {
          this.resync().catch(() => {});
          break;
        }
        this.state = DIFF.apply(this.state, data.changes, 'after');
        this.rev = data.rev;
        this.emit('change', this.get(), data);
        break;
      case 'presence':
        this.users = data;
        this.emit('presence', data);
        break;
      case 'media':
        this.media = data;
        this.emit('media', data);
        break;
      case 'workspace':
        this.workspace = data;
        this.emit('workspace', data);
        break;
      case 'toast':
        this.emit('toast', data);
        break;
      case 'ended':
        this._end(data.reason || 'stopped', data.message || 'The session has ended.');
        break;
    }
  }

  async _listen() {
    while (!this.ended) {
      this._ctrl = new AbortController();
      try {
        const res = await fetch(`${this.url}/collab/events`, { headers: { Authorization: `Bearer ${this.token}`, Accept: 'text/event-stream' }, signal: this._ctrl.signal });
        if (res.status === 401) {
          this._end('removed', 'The host does not know this session any more (it was restarted or you were removed).');
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        this._setConnected(true);
        this._retry = 0;
        const decoder = new TextDecoder();
        let buf = '';
        for await (const chunk of res.body) {
          buf += decoder.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            let event = 'message';
            const data = [];
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
            }
            if (!data.length) continue;
            try {
              this._onEvent(event, JSON.parse(data.join('\n')));
            } catch (e) {
              console.error('[collab] bad event', event, e.message);
            }
          }
        }
      } catch (e) {
        if (this.ended) return;
      }
      if (this.ended) return;
      this._setConnected(false);
      // Reconnect: 0.5 s, 1 s, 2 s ... up to 5 s between tries; give up after about 2 minutes.
      this._retry++;
      if (this._retry > 30) {
        this._end('lost', `Lost the connection to ${this.host?.name || this.url}.`);
        return;
      }
      await new Promise((r) => setTimeout(r, Math.min(5000, 250 * 2 ** this._retry)));
    }
  }

  _setConnected(v) {
    if (this.connected === v) return;
    this.connected = v;
    this.emit('connection', v);
  }

  _end(reason, message) {
    if (this.ended) return;
    this.ended = { reason, message };
    this.connected = false;
    if (this._ctrl) this._ctrl.abort();
    this.emit('ended', this.ended);
  }

  /** Leave the session (tells the host, then stops listening). */
  async leave() {
    if (this.ended) return;
    try {
      await this.request('POST', '/collab/leave', {});
    } catch {}
    this._end('left', 'You left the session.');
  }
}

/** Join a host: resolves to a Guest once the code was accepted. */
async function joinHost({ address, code, name }) {
  const url = hostUrl(address);
  let res;
  try {
    res = await fetch(`${url}/collab/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name }) });
  } catch (e) {
    throw err(502, `Could not reach ${url}: ${e.cause?.code || e.message}. Is the other PC hosting, on the same network, and does its firewall allow port ${new URL(url).port}?`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw err(res.status, data.error || `Host answered ${res.status}`);
  return new Guest(url, data);
}

module.exports = { joinHost, hostUrl, Guest };
