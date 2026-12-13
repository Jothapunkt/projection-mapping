'use strict';
// Structural diff (src/main/collab/diff.js) and the change history built on it: global undo,
// per-user undo with conflicts, and two people dragging at once.

const test = require('node:test');
const assert = require('node:assert');
const DIFF = require('../src/main/collab/diff');
const { SceneStore, normalizeState, defaultState } = require('../src/main/state');

function richState() {
  const s = new SceneStore(null);
  s.addGroup({ id: 'g1', shapes: ['box1'] });
  s.addSurfaces([{ id: 'a', outline: [[0.1, 0.1], [0.3, 0.1], [0.3, 0.3]] }]);
  s.setWarp({ cols: 2, rows: 2 });
  return s.get();
}

test('diff / apply round trip: keyed arrays, adds, removes, reorders and atomic arrays', () => {
  const a = richState();
  const b = DIFF.clone(a);
  b.shapes[0].position.x = 0.5;
  b.shapes.reverse();
  b.shapes.push(normalizeState({ shapes: [{ id: 'p9', type: 'panel' }] }).shapes[0]);
  b.surfaces[0].outline.push([0.1, 0.3]);
  b.groups = [];
  delete b.shapes.find((x) => x.id === 'box1').group;
  b.projector.fov = 41;
  const changes = DIFF.diff(a, b);
  assert.deepStrictEqual(DIFF.apply(a, changes, 'after'), b);
  assert.deepStrictEqual(DIFF.apply(b, changes, 'before'), a);
  // An outline is one value, a shape field is its own path.
  assert.ok(changes.some((c) => DIFF.formatPath(c.path) === 'a.outline'));
  assert.ok(changes.some((c) => DIFF.formatPath(c.path) === 'box1.position.x'));
  assert.ok(changes.some((c) => DIFF.formatPath(c.path) === 'p9' && c.before === undefined));
  // JSON (what guests receive) loses undefined, and still applies.
  assert.deepStrictEqual(DIFF.apply(a, JSON.parse(JSON.stringify(changes)), 'after'), b);
  assert.deepStrictEqual(DIFF.diff(a, DIFF.clone(a)), []);
});

test('global undo / redo still step through every change in order', () => {
  const s = new SceneStore(null);
  const start = s.get();
  s.as('anna', () => s.patchShape('box1', { position: { x: 0.2 } }));
  s.as('ben', () => s.removeShape('cyl1'));
  s.undo();
  assert.deepStrictEqual(s.get().shapes.map((x) => x.id), ['box1', 'cyl1']);
  s.undo();
  assert.deepStrictEqual(s.get(), start);
  assert.strictEqual(s.undo().ok, false);
  s.redo();
  s.redo();
  assert.strictEqual(s.get().shapes.length, 1);
  assert.strictEqual(s.get().shapes[0].position.x, 0.2);
});

test('per-user undo only reverts your own change and refuses when someone changed it since', () => {
  const s = new SceneStore(null);
  s.authorName = (id) => ({ anna: 'Anna', ben: 'Ben' })[id] || id;
  s.as('anna', () => s.patchShape('box1', { position: { x: 0.11 } }));
  s.as('ben', () => s.patchShape('cyl1', { position: { x: 0.22 } }));
  assert.strictEqual(s.undoMine('anna').ok, true);
  assert.strictEqual(s.getShape('box1').position.x, -0.3);
  assert.strictEqual(s.getShape('cyl1').position.x, 0.22, "Ben's change stays");
  // Redo, then Ben moves the same box: Anna's undo would throw his work away.
  assert.strictEqual(s.redoMine('anna').ok, true);
  assert.strictEqual(s.getShape('box1').position.x, 0.11);
  s.as('ben', () => s.patchShape('box1', { position: { x: 0.33 } }));
  const r = s.undoMine('anna');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.conflict, 'Ben changed box1.position.x after you');
  assert.strictEqual(s.getShape('box1').position.x, 0.33);
  // Ben's own undo is fine, then Anna's goes through.
  assert.ok(s.undoMine('ben').ok);
  assert.ok(s.undoMine('anna').ok);
  assert.strictEqual(s.getShape('box1').position.x, -0.3);
  assert.strictEqual(s.getShape('cyl1').position.x, 0.22);
  assert.strictEqual(s.undoMine('nobody').ok, false);
});

test('per-user undo of an added shape, while someone else added one too, keeps the order', () => {
  const s = new SceneStore(null);
  s.as('anna', () => s.addShape({ id: 'a1' }));
  s.as('ben', () => s.addShape({ id: 'b1' }));
  assert.ok(s.undoMine('anna').ok);
  assert.deepStrictEqual(s.get().shapes.map((x) => x.id), ['box1', 'cyl1', 'b1']);
  assert.ok(s.redoMine('anna').ok);
  assert.deepStrictEqual(s.get().shapes.map((x) => x.id).sort(), ['a1', 'b1', 'box1', 'cyl1']);
  // Editing the shape Anna added blocks undoing the add.
  s.as('ben', () => s.patchShape('a1', { name: 'mine now' }));
  assert.match(s.undoMine('anna').conflict, /ben changed a1\.name/);
});

test('a new own change clears your redo, not anyone else\'s', () => {
  const s = new SceneStore(null);
  s.as('anna', () => s.patchProjector({ fov: 40 }));
  s.as('ben', () => s.patchShape('cyl1', { name: 'c' }));
  s.undoMine('anna');
  s.undoMine('ben');
  s.as('anna', () => s.patchShape('box1', { name: 'b' }));
  assert.strictEqual(s.redoMine('anna').ok, false);
  assert.strictEqual(s.redoMine('ben').ok, true);
  assert.strictEqual(s.getShape('cyl1').name, 'c');
});

test('two people dragging at once: each drag is one undo step with only its own paths', () => {
  const s = new SceneStore(null);
  const n = s.history.length;
  s.as('anna', () => s.patchShape('box1', { position: { x: 0.1 } }, { live: true }));
  s.as('ben', () => s.patchProjector({ fov: 35 }, { live: true }));
  s.as('anna', () => s.patchShape('box1', { position: { x: 0.2 } }, { live: true }));
  s.as('ben', () => s.patchProjector({ fov: 36 }));
  s.as('anna', () => s.patchShape('box1', { position: { x: 0.3 } }));
  assert.strictEqual(s.history.length, n + 2);
  const [eb, ea] = s.history.slice(-2);
  assert.deepStrictEqual(ea.changes.map((c) => DIFF.formatPath(c.path)), ['box1.position.x']);
  assert.strictEqual(ea.changes[0].before, -0.3);
  assert.deepStrictEqual(eb.changes.map((c) => DIFF.formatPath(c.path)), ['projector.fov']);
  assert.strictEqual(eb.changes[0].before, 30);
  assert.ok(s.undoMine('ben').ok);
  assert.strictEqual(s.get().projector.fov, 30);
  assert.strictEqual(s.getShape('box1').position.x, 0.3);
});

test('change events carry rev, changes and author', () => {
  const s = new SceneStore(null);
  const seen = [];
  s.on('change', (st, info) => seen.push(info));
  s.as('anna', () => s.patchShape('box1', { name: 'x' }));
  s.undo();
  assert.deepStrictEqual(seen.map((x) => x.rev), [1, 2]);
  assert.strictEqual(seen[0].author, 'anna');
  const st = defaultState();
  assert.deepStrictEqual(DIFF.apply(DIFF.apply(st, seen[0].changes, 'after'), seen[1].changes, 'after'), s.get());
});
