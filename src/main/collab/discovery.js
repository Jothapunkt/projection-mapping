'use strict';
// Finding hosts on the local network: a host sends a small UDP broadcast every 2 seconds; a guest
// that opens the Join dialog listens and lists who it heard in the last few seconds.

const dgram = require('dgram');
const os = require('os');
const crypto = require('crypto');

const DISCOVERY_PORT = 7780;
const APP = 'projection-mapping';
const instanceId = crypto.randomBytes(6).toString('hex'); // to ignore our own announcements

/** Broadcast addresses of this PC's IPv4 networks (plus the general one and loopback). */
function broadcastAddresses() {
  const out = new Set(['255.255.255.255', '127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || !a.netmask) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      out.add(ip.map((b, i) => (b | (~mask[i] & 255)) & 255).join('.'));
    }
  }
  return [...out];
}

/** Announce a host. info() -> { name, port, workspace, users }. Returns { stop() }. */
function announce(info, { port = DISCOVERY_PORT, intervalMs = 2000 } = {}) {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let timer = null;
  const send = () => {
    let msg;
    try {
      msg = Buffer.from(JSON.stringify({ app: APP, v: 1, id: instanceId, ...info() }));
    } catch {
      return;
    }
    for (const addr of broadcastAddresses()) sock.send(msg, port, addr, () => {});
  };
  sock.on('error', () => {});
  sock.bind(0, () => {
    try {
      sock.setBroadcast(true);
    } catch {}
    send();
    timer = setInterval(send, intervalMs);
  });
  return {
    stop() {
      clearInterval(timer);
      try {
        sock.close();
      } catch {}
    },
  };
}

/** Listen for hosts. Returns { hosts() -> [{ name, address, port, url, workspace, users, seen }], stop() }. */
function listen({ port = DISCOVERY_PORT, maxAgeMs = 6000, includeSelf = false } = {}) {
  const seen = new Map();
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let error = null;
  sock.on('error', (e) => {
    error = e.message;
  });
  sock.on('message', (buf, rinfo) => {
    let m;
    try {
      m = JSON.parse(buf.toString('utf8'));
    } catch {
      return;
    }
    if (!m || m.app !== APP || !Number.isInteger(m.port)) return;
    if (m.id === instanceId && !includeSelf) return;
    const key = `${m.id}`;
    const prev = seen.get(key);
    // The same host heard over loopback and the LAN: prefer the LAN address.
    const address = prev && rinfo.address.startsWith('127.') && !prev.address.startsWith('127.') ? prev.address : rinfo.address;
    seen.set(key, {
      id: m.id,
      name: String(m.name || address).slice(0, 80),
      address,
      port: m.port,
      url: `http://${address}:${m.port}`,
      workspace: typeof m.workspace === 'string' ? m.workspace : null,
      users: Number(m.users) || 0,
      seen: Date.now(),
    });
  });
  sock.bind(port);
  return {
    hosts() {
      const now = Date.now();
      return [...seen.values()].filter((h) => now - h.seen < maxAgeMs).sort((a, b) => a.name.localeCompare(b.name));
    },
    get error() {
      return error;
    },
    stop() {
      try {
        sock.close();
      } catch {}
    },
  };
}

module.exports = { announce, listen, broadcastAddresses, DISCOVERY_PORT };
