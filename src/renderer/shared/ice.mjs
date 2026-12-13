// WebRTC connection diagnostics for the phone camera, shared by the config window and the phone page
// (served by src/main/phone.js). No STUN/TURN is used, so a phone only connects if the two sides can
// reach each other's local addresses directly over UDP; these helpers show which addresses each side
// offered, which address pairs were tried, and guess why it failed.

// Candidates from an SDP (offer or answer): [{ protocol, address, port, type }], RTP component only.
export function parseCandidates(sdp) {
  const out = [];
  const seen = new Set();
  for (const line of String(sdp || '').split(/\r?\n/)) {
    const m = /^a=candidate:\S+ (\d+) (\S+) \d+ (\S+) (\d+) typ (\S+)/i.exec(line);
    if (!m || m[1] !== '1') continue;
    const c = { protocol: m[2].toLowerCase(), address: m[3], port: Number(m[4]), type: m[5] };
    const key = `${c.protocol} ${c.address}:${c.port} ${c.type}`;
    if (!seen.has(key)) seen.add(key), out.push(c);
  }
  return out;
}

export const formatCandidate = (c) => (c ? `${c.protocol} ${c.address}:${c.port} ${c.type}` : '?');

// Address pairs being tried, from pc.getStats(): [{ local, remote, state, nominated, requestsSent,
// responsesReceived }] (local/remote as from parseCandidates).
export async function candidatePairs(pc) {
  if (!pc || pc.connectionState === 'closed') return [];
  const r = await pc.getStats();
  const cand = (id) => {
    const x = id && r.get(id);
    if (!x) return null;
    return { protocol: String(x.protocol || '').toLowerCase(), address: x.address || x.ip || '', port: x.port, type: x.candidateType };
  };
  const pairs = [];
  r.forEach((x) => {
    if (x.type !== 'candidate-pair') return;
    pairs.push({
      local: cand(x.localCandidateId),
      remote: cand(x.remoteCandidateId),
      state: x.state,
      nominated: !!x.nominated,
      requestsSent: x.requestsSent ?? null,
      responsesReceived: x.responsesReceived ?? null,
    });
  });
  return pairs;
}

// A snapshot of one connection attempt: what both sides offered and how the checks went.
export async function iceSnapshot(pc, { localSdp, remoteSdp } = {}) {
  return {
    connectionState: pc?.connectionState || 'none',
    iceConnectionState: pc?.iceConnectionState || 'none',
    iceGatheringState: pc?.iceGatheringState || 'none',
    local: parseCandidates(localSdp ?? pc?.localDescription?.sdp),
    remote: parseCandidates(remoteSdp ?? pc?.remoteDescription?.sdp),
    pairs: await candidatePairs(pc).catch(() => []),
  };
}

const isV4 = (a) => /^\d+\.\d+\.\d+\.\d+$/.test(a);
const net24 = (a) => a.split('.').slice(0, 3).join('.');

// Likely reasons why a snapshot did not connect, as short sentences (empty if nothing stands out).
// names: what to call the two sides, e.g. { local: 'PC', remote: 'phone' }.
export function iceDiagnosis(snap, { local = 'this side', remote = 'the other side' } = {}) {
  if (!snap) return [];
  const hints = [];
  const hostV4 = (list) => list.filter((c) => c.type === 'host' && isV4(c.address)).map((c) => c.address);
  if (!snap.local.length) hints.push(`The ${local} offered no network addresses (no usable network adapter?).`);
  if (!snap.remote.length) hints.push(`The ${remote} offered no network addresses.`);
  for (const [who, list] of [[local, snap.local], [remote, snap.remote]]) {
    if (list.length && list.every((c) => /\.local$/i.test(c.address))) {
      hints.push(`The ${who} only offered hidden .local (mDNS) names instead of IP addresses; the other side may not resolve them.`);
    }
  }
  const a = hostV4(snap.local);
  const b = hostV4(snap.remote);
  if (a.length && b.length && !a.some((x) => b.some((y) => net24(x) === net24(y)))) {
    hints.push(`No common subnet: ${local} ${a.join(', ')} vs ${remote} ${b.join(', ')}. Guest Wi-Fi, another SSID/band, a VPN or mobile data on the ${remote}?`);
  }
  const pairs = snap.pairs || [];
  const ok = pairs.some((p) => p.state === 'succeeded');
  const sent = pairs.reduce((n, p) => n + (p.requestsSent || 0), 0);
  const answered = pairs.reduce((n, p) => n + (p.responsesReceived || 0), 0);
  if (!ok && sent > 0 && answered === 0) {
    hints.push(`Connectivity checks were sent (${sent}) but none was answered: UDP between the devices is blocked. Usually on the PC: macOS "Local Network" permission (System Settings → Privacy & Security → Local Network; for the terminal/editor the app was started from) or its firewall blocking "Electron Helper"; Windows firewall with the network set to "Public"; or Wi-Fi client/AP isolation.`);
  } else if (!ok && snap.local.length && snap.remote.length && pairs.length === 0 && /failed|disconnected/.test(snap.iceConnectionState)) {
    hints.push('No address pair could even be tried.');
  }
  if (ok && /failed/.test(snap.connectionState)) {
    hints.push('An address pair worked, but the encrypted session (DTLS) failed afterwards.');
  }
  return hints;
}

// Multi-line text for a snapshot (phone page, CLI).
export function formatIce(snap, names = {}) {
  if (!snap) return '';
  const { local = 'local', remote = 'remote' } = names;
  const lines = [`state ${snap.connectionState} (ICE ${snap.iceConnectionState}, gathering ${snap.iceGatheringState})`];
  lines.push(`${local}: ${snap.local.map(formatCandidate).join(', ') || 'none'}`);
  lines.push(`${remote}: ${snap.remote.map(formatCandidate).join(', ') || 'none'}`);
  for (const p of snap.pairs || []) {
    lines.push(`  ${formatCandidate(p.local)} -> ${formatCandidate(p.remote)}: ${p.state}${p.nominated ? ' (nominated)' : ''}` +
      (p.requestsSent != null ? `, ${p.requestsSent} sent / ${p.responsesReceived ?? 0} answered` : ''));
  }
  for (const h of iceDiagnosis(snap, names)) lines.push(`! ${h}`);
  return lines.join('\n');
}
