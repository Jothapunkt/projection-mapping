'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { SceneStore, normalizeState } = require('../src/main/state');
const MODES = require('../src/shared/modes');

test('the default mapping mode is max-effort with the default budget', () => {
  const s = new SceneStore(null).get();
  assert.strictEqual(s.mapping.mode, 'max-effort');
  assert.deepStrictEqual(s.mapping.budget, MODES.DEFAULT_BUDGET);
});

test('patchMapping sets the mode and budget, rejects unknown modes and can be undone', () => {
  const store = new SceneStore(null);
  const m = store.patchMapping({ mode: 'fast-agent', budget: { minutes: 20 } });
  assert.strictEqual(m.mode, 'fast-agent');
  assert.deepStrictEqual(m.budget, { minutes: 20, rounds: MODES.DEFAULT_BUDGET.rounds });
  assert.throws(() => store.patchMapping({ mode: 'nope' }), /Unknown mapping mode/);
  store.undo();
  assert.strictEqual(store.get().mapping.mode, 'max-effort');
});

test('unknown modes in a saved scene fall back to the default, budgets are clamped', () => {
  const s = normalizeState({ mapping: { mode: 'gone', budget: { minutes: 0, rounds: 99 } } });
  assert.strictEqual(s.mapping.mode, 'max-effort');
  assert.deepStrictEqual(s.mapping.budget, { minutes: 1, rounds: 20 });
});

test('every mode has an id, label and summary', () => {
  for (const m of MODES.MODES) {
    assert.match(m.id, /^[a-z0-9-]+$/);
    assert.ok(m.label && m.summary);
    assert.strictEqual(MODES.byId(m.id), m);
  }
});

test('the mapping mode is saved in workspaces and restored on open', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { MediaLibrary } = require('../src/main/media');
  const { WorkspaceManager } = require('../src/main/workspace');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pmmode-'));
  const store = new SceneStore(null);
  const ws = new WorkspaceManager({ store, media: new MediaLibrary(path.join(root, 'media')), file: path.join(root, 'ws.json') });
  store.patchMapping({ mode: 'fast-agent', budget: { minutes: 10 } });
  const file = path.join(root, 'a.pmws');
  ws.save(file);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).scene.mapping.mode, 'fast-agent');
  store.patchMapping({ mode: 'max-effort' });
  ws.open(file);
  assert.deepStrictEqual(store.get().mapping, { mode: 'fast-agent', budget: { minutes: 10, rounds: MODES.DEFAULT_BUDGET.rounds } });
});
