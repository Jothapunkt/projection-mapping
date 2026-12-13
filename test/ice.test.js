'use strict';
// Phone camera connection diagnostics (src/renderer/shared/ice.mjs).
const test = require('node:test');
const assert = require('node:assert');

const load = () => import('../src/renderer/shared/ice.mjs');
const sdp = (...cands) => ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 96', ...cands, ''].join('\r\n');

test('parseCandidates reads RTP host candidates and skips duplicates and RTCP', async () => {
  const { parseCandidates } = await load();
  const c = parseCandidates(sdp(
    'a=candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host generation 0',
    'a=candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host generation 0',
    'a=candidate:1 2 udp 2122260222 192.168.1.20 54322 typ host',
    'a=candidate:2 1 TCP 1518280447 192.168.1.20 9 typ host tcptype active',
  ));
  assert.deepStrictEqual(c, [
    { protocol: 'udp', address: '192.168.1.20', port: 54321, type: 'host' },
    { protocol: 'tcp', address: '192.168.1.20', port: 9, type: 'host' },
  ]);
});

const snap = (local, remote, pairs = [], state = 'failed') => ({
  connectionState: state, iceConnectionState: state, iceGatheringState: 'complete',
  local: local.map((address) => ({ protocol: 'udp', address, port: 5000, type: 'host' })),
  remote: remote.map((address) => ({ protocol: 'udp', address, port: 6000, type: 'host' })),
  pairs,
});

test('iceDiagnosis: unanswered checks point at blocked UDP (firewall / macOS Local Network)', async () => {
  const { iceDiagnosis } = await load();
  const s = snap(['192.168.1.20'], ['192.168.1.33'], [{ local: null, remote: null, state: 'failed', requestsSent: 12, responsesReceived: 0 }]);
  const h = iceDiagnosis(s, { local: 'PC', remote: 'phone' });
  assert.strictEqual(h.length, 1);
  assert.match(h[0], /12.*none was answered/);
  assert.match(h[0], /Local Network/);
});

test('iceDiagnosis: different subnets, mDNS-only and missing candidates', async () => {
  const { iceDiagnosis } = await load();
  assert.match(iceDiagnosis(snap(['192.168.1.20'], ['10.0.0.5']), { remote: 'phone' }).join(), /No common subnet.*phone/);
  assert.match(iceDiagnosis(snap(['192.168.1.20'], ['3f2a1b.local'])).join(), /\.local/);
  assert.match(iceDiagnosis(snap(['192.168.1.20'], []), { remote: 'phone' }).join(), /phone offered no network addresses/);
  assert.deepStrictEqual(iceDiagnosis(snap(['192.168.1.20'], ['192.168.1.33'], [], 'checking')), []);
});

test('formatIce lists both sides, pairs and hints', async () => {
  const { formatIce } = await load();
  const t = formatIce(snap(['192.168.1.20'], ['192.168.1.33'], [{
    local: { protocol: 'udp', address: '192.168.1.20', port: 5000, type: 'host' },
    remote: { protocol: 'udp', address: '192.168.1.33', port: 6000, type: 'host' },
    state: 'failed', nominated: false, requestsSent: 3, responsesReceived: 0,
  }]), { local: 'PC', remote: 'phone' });
  assert.match(t, /^state failed/);
  assert.match(t, /PC: udp 192\.168\.1\.20:5000 host/);
  assert.match(t, /udp 192\.168\.1\.20:5000 host -> udp 192\.168\.1\.33:6000 host: failed, 3 sent \/ 0 answered/);
  assert.match(t, /^! Connectivity checks/m);
});
