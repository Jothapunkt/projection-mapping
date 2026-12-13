'use strict';
// Collaboration end to end in plain Node: a host server with a SceneStore, guests that join it,
// edit at the same time, see each other, undo their own changes and can be removed.

const test = require('node:test');
const assert = require('node:assert');
const { SceneStore } = require('../src/main/state');
const { createCollabServer } = require('../src/main/collab/server');
const { joinHost, hostUrl } = require('../src/main/collab/client');
const discovery = require('../src/main/collab/discovery');

const METHODS = ['patchShape', 'addShape', 'removeShape', 'patchProjector', 'setFaces', 'undo', 'redo'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await wait(10);
  }
}

async function setup() {
  const store = new SceneStore(null);
  const remote = { echo: async (x) => ({ echoed: x }) };
  const server = await createCollabServer({ store, storeMethods: METHODS, services: { remote }, port: 0, host: '127.0.0.1', name: 'Test host', hostName: 'Hosty', code: '123456' });
  const address = `127.0.0.1:${server.port}`;
  return { store, server, address };
}

test('hostUrl adds the scheme and default port', () => {
  assert.strictEqual(hostUrl('192.168.1.20'), 'http://192.168.1.20:7779');
  assert.strictEqual(hostUrl('10.0.0.2:8000'), 'http://10.0.0.2:8000');
  assert.strictEqual(hostUrl('http://pc.local:7779/'), 'http://pc.local:7779');
});

test('a wrong code is refused, and too many wrong codes are rate limited', async () => {
  const { server, address } = await setup();
  try {
    await assert.rejects(joinHost({ address, code: '000000', name: 'x' }), { status: 401 });
    for (let i = 0; i < 4; i++) await joinHost({ address, code: '1', name: 'x' }).catch(() => {});
    await assert.rejects(joinHost({ address, code: '123456', name: 'x' }), { status: 429 });
  } finally {
    server.stop();
  }
});

test('two guests and the host edit at once and all end up with the same scene', async () => {
  const { store, server, address } = await setup();
  const anna = await joinHost({ address, code: '123456', name: 'Anna' });
  const ben = await joinHost({ address, code: '123456', name: 'Ben' });
  try {
    await until(() => anna.connected && ben.connected);
    await Promise.all([
      anna.call('patchShape', ['box1', { position: { x: 0.1 } }]),
      ben.call('patchShape', ['cyl1', { position: { x: 0.2 } }]),
      ben.call('addShape', [{ id: 'p1', type: 'panel' }]),
      Promise.resolve(store.as('host', () => store.patchProjector({ fov: 33 }))),
    ]);
    for (let i = 0; i < 20; i++) anna.call('patchShape', ['box1', { position: { y: i / 100 } }, { live: i < 19 }]);
    await anna.call('patchShape', ['box1', { name: 'Anna box' }]);
    await until(() => JSON.stringify(anna.get()) === JSON.stringify(store.get()) && JSON.stringify(ben.get()) === JSON.stringify(store.get()));
    const st = store.get();
    assert.strictEqual(st.shapes.find((s) => s.id === 'cyl1').position.x, 0.2);
    assert.strictEqual(st.projector.fov, 33);
    assert.strictEqual(anna.rev, store.rev);

    // Per-user undo: Ben's undo takes back his panel, not Anna's edits or the host's.
    await ben.call('undo');
    await until(() => !anna.get().shapes.some((s) => s.id === 'p1'));
    assert.strictEqual(store.get().shapes.find((s) => s.id === 'box1').name, 'Anna box');
    // Anna edits cyl1 after Ben: his next undo (his cyl1 move) is refused, with her name.
    await anna.call('patchShape', ['cyl1', { position: { x: 0.25 } }]);
    const r = await ben.call('undo');
    assert.strictEqual(r.ok, false);
    assert.match(r.conflict, /^Anna changed cyl1\.position\.x after you$/);

    // Services run on the host.
    assert.deepStrictEqual(await anna.service('echo', [5]), { echoed: 5 });
    await assert.rejects(anna.service('rm -rf'), /Unknown service/);
    await assert.rejects(anna.call('saveNow'), /Unknown method/);
  } finally {
    server.stop();
  }
});

test('presence: everyone sees who is there and what they selected', async () => {
  const { server, address } = await setup();
  const anna = await joinHost({ address, code: '123456', name: 'Anna' });
  const ben = await joinHost({ address, code: '123456', name: 'Ben' });
  try {
    await until(() => anna.connected && ben.connected);
    await anna.presence({ selection: 'box1', view: '3d' });
    server.setHostPresence({ selection: 'cyl1' });
    await until(() => ben.users.some((u) => u.name === 'Anna' && u.selection === 'box1') && ben.users.some((u) => u.host && u.selection === 'cyl1'));
    assert.deepStrictEqual(ben.users.map((u) => u.name), ['Hosty', 'Anna', 'Ben']);
    assert.notStrictEqual(ben.users[1].color, ben.users[2].color);
    await ben.leave();
    await until(() => anna.users.length === 2);
  } finally {
    server.stop();
  }
});

test('the host can remove a guest, and stopping ends every session', async () => {
  const { server, address } = await setup();
  const anna = await joinHost({ address, code: '123456', name: 'Anna' });
  const ben = await joinHost({ address, code: '123456', name: 'Ben' });
  await until(() => anna.connected && ben.connected);
  const ended = new Promise((r) => anna.once('ended', r));
  assert.deepStrictEqual(server.kick('Anna'), { removed: anna.user.id, name: 'Anna' });
  assert.strictEqual((await ended).reason, 'kicked');
  await assert.rejects(anna.call('undo'), { status: 409 });
  assert.throws(() => server.kick('nobody'), /Nobody called/);
  const benEnded = new Promise((r) => ben.once('ended', r));
  server.stop();
  assert.strictEqual((await benEnded).reason, 'stopped');
});

test('a gap in revisions makes the guest fetch the whole scene again', async () => {
  const { store, server, address } = await setup();
  const anna = await joinHost({ address, code: '123456', name: 'Anna' });
  try {
    await until(() => anna.connected);
    anna.rev -= 1; // pretend one update got lost
    anna.state.shapes = [];
    store.patchShape('box1', { name: 'after gap' });
    await until(() => anna.get().shapes.length === 2 && anna.rev === store.rev);
    assert.strictEqual(anna.get().shapes[0].name, 'after gap');
  } finally {
    server.stop();
  }
});

test('discovery: a host announcement is heard by a listener', async () => {
  const port = 17000 + Math.floor(Math.random() * 2000);
  const l = discovery.listen({ port, includeSelf: true });
  const a = discovery.announce(() => ({ name: 'Studio PC', port: 7779, workspace: 'Show', users: 2 }), { port, intervalMs: 100 });
  try {
    await until(() => l.hosts().length > 0, 3000);
    const h = l.hosts()[0];
    assert.strictEqual(h.name, 'Studio PC');
    assert.strictEqual(h.port, 7779);
    assert.strictEqual(h.users, 2);
    assert.match(h.url, /^http:\/\/[\d.]+:7779$/);
  } finally {
    a.stop();
    l.stop();
  }
});

test('local API of a guest: reads the host scene, refuses direct edits, forwards collab calls and media', async () => {
  const { createApiServer } = require('../src/main/api');
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const store = new SceneStore(null);
  // The host's media library: one picture.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-collab-'));
  fs.writeFileSync(path.join(dir, 'cat.png'), 'PNGDATA');
  const media = { list: () => [{ name: 'cat.png', bytes: 7, mtime: 1 }], resolve: (n) => ({ file: path.join(dir, n), type: 'image/png' }) };
  const host = await createCollabServer({ store, storeMethods: METHODS, services: { media }, port: 0, host: '127.0.0.1', code: '4242' });
  const guest = await joinHost({ address: `127.0.0.1:${host.port}`, code: '4242', name: 'Anna' });
  const local = new SceneStore(null);
  local.patchShape('box1', { name: 'my own scene' });
  const services = {
    store: local,
    media: { list: () => [] },
    collab: {
      status: () => ({ role: 'guest' }),
      guest: () => guest,
      proxy: async (p) => (p.startsWith('/media/') ? guest.fetchBinary(`/collab/media/${p.slice(7)}`) : null),
    },
  };
  const api = await createApiServer(services, { port: 0 });
  const base = `http://127.0.0.1:${api.address().port}`;
  try {
    await until(() => guest.connected);
    const st = await (await fetch(`${base}/api/state`)).json();
    assert.strictEqual(st.shapes[0].name, 'Box', "the host's scene, not this PC's");
    const refused = await fetch(`${base}/api/shapes/box1`, { method: 'PATCH', body: '{"name":"x"}' });
    assert.strictEqual(refused.status, 409);
    assert.match((await refused.json()).error, /guest of Projection Mapping/);
    const r = await fetch(`${base}/api/collab/call`, { method: 'POST', body: JSON.stringify({ method: 'patchShape', args: ['box1', { name: 'from guest' }] }) });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(store.getShape('box1').name, 'from guest');
    assert.strictEqual(local.getShape('box1').name, 'my own scene', "this PC's scene is untouched");
    const img = await fetch(`${base}/media/cat.png`);
    assert.strictEqual(img.headers.get('content-type'), 'image/png');
    assert.strictEqual(Buffer.from(await img.arrayBuffer()).toString(), 'PNGDATA');
  } finally {
    api.close();
    host.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
