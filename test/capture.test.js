'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/main/calib/math');
const G = require('../src/main/calib/graycode');
const CAP = require('../src/main/calib/capture');
const { createSimulation } = require('../src/main/calib/sim');
const { createCalibrator } = require('../src/main/calib/runner');
const { defaultState, SceneStore } = require('../src/main/state');

const lookAt = (pos, target) => {
  const d = M.norm(M.sub(target, pos));
  return { x: Math.asin(d.y) / M.DEG, y: Math.atan2(-d.x, -d.z) / M.DEG, z: 0 };
};

const PW = 400;
const PH = 300;
const truth = defaultState();
const proj = { ...truth.projector, width: PW, height: PH, lensShift: { x: 0, y: 0 } };
const camPos = { x: 0.5, y: 0.8, z: 1.7 };
const camera = { position: camPos, rotation: lookAt(camPos, { x: 0, y: 0.15, z: 0 }), fov: 45, lensShift: { x: 0, y: 0 }, width: 320, height: 180 };
const sim = createSimulation({ state: truth, projector: proj, camera, supersample: 1 });
const renders = new Map();
const render = (spec) => {
  const key = JSON.stringify(spec);
  if (!renders.has(key)) renders.set(key, sim.render(spec));
  return renders.get(key);
};

/** A webcam that shows the projector `lagMs` late; `freezeAfter` grabs, it returns the same frame forever. */
function laggyIo({ lagMs = 0, freezeAfter = Infinity } = {}) {
  const shown = [{ t: 0, spec: null }];
  let grabs = 0;
  let frozen = null;
  return {
    outputSize: async () => ({ width: PW, height: PH }),
    showPattern: async (spec) => {
      shown.push({ t: Date.now(), spec });
    },
    grabFrame: async () => {
      if (frozen) return frozen;
      const now = Date.now() - lagMs;
      let spec = null;
      for (const s of shown) if (s.t <= now) spec = s.spec;
      const f = render(spec);
      if (++grabs >= freezeAfter) frozen = f;
      return f;
    },
  };
}

const newCal = (io) => createCalibrator(new SceneStore(null), io);

test('expected change between scan patterns', () => {
  const plan = G.scanFrames(PW, PH);
  const spec = (name) => G.scanSpec(PW, PH, plan.frames.find((f) => f.name === name));
  assert.strictEqual(CAP.expectedChange(spec('black'), spec('white'), PW, PH), 1);
  assert.ok(Math.abs(CAP.expectedChange(spec('x0'), spec('x0i'), PW, PH) - 1) < 1e-9);
  const c = CAP.expectedChange(spec('white'), spec('x8'), PW, PH);
  assert.ok(c > 0.3 && c < 0.7, `${c}`);
});

test('the flash test measures the webcam latency', async () => {
  const r = await CAP.measureLatency(laggyIo({ lagMs: 200 }), { width: PW, height: PH, settleMs: 50 });
  assert.ok(r.latencyMs >= 180 && r.latencyMs < 400, `latency ${r.latencyMs}`);
});

test('a frozen webcam fails the scan with a reason', async () => {
  const cal = newCal(laggyIo({ freezeAfter: 1 }));
  await assert.rejects(cal.runScan({ settleMs: 20 }), /did not change/);
});

test('a laggy webcam: the scan waits long enough by itself', async () => {
  const ref = await newCal(laggyIo()).runScan({ settleMs: 10 });
  const r = await newCal(laggyIo({ lagMs: 150 })).runScan({});
  assert.ok(r.latencyMs >= 130, `latency ${r.latencyMs}`);
  assert.ok(r.settleMs >= 150, `settle ${r.settleMs}`);
  assert.ok(Math.abs(r.decodedFraction - ref.decodedFraction) < 0.01, `${r.decodedFraction} vs ${ref.decodedFraction}`);
});

test('too short a settle: late frames are grabbed again instead of decoded wrong', async () => {
  const ref = await newCal(laggyIo()).runScan({ settleMs: 10 });
  const r = await newCal(laggyIo({ lagMs: 120 })).runScan({ settleMs: 20, report: true });
  assert.ok(r.lateFrames.length > 10, `late: ${r.lateFrames.length}`);
  assert.ok(r.warnings.some((w) => /shorter than the webcam needs/.test(w)));
  assert.ok(Math.abs(r.decodedFraction - ref.decodedFraction) < 0.01, `${r.decodedFraction} vs ${ref.decodedFraction}`);
});

test('a webcam that freezes mid-scan fails instead of returning a bad decode', async () => {
  const cal = newCal(laggyIo({ freezeAfter: 40 }));
  await assert.rejects(cal.runScan({ settleMs: 10 }), /still looks like the previous pattern/);
});
