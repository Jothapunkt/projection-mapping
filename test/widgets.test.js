'use strict';
// Prebuilt widgets: catalog, option checks, Advent dates, widget sources and their page size.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const W = require('../src/widgets/catalog');
const { SceneStore, htmlUsage, htmlPageSize } = require('../src/main/state');

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const at = (s) => new Date(`${s}T12:00:00`);

test('Advent Sundays: the 4th is the last Sunday before Christmas, the 1st three weeks earlier', () => {
  assert.deepStrictEqual(W.adventSundays(2026).map(ymd), ['2026-11-29', '2026-12-06', '2026-12-13', '2026-12-20']);
  assert.deepStrictEqual(W.adventSundays(2022).map(ymd), ['2022-11-27', '2022-12-04', '2022-12-11', '2022-12-18']); // Christmas on a Sunday
  assert.deepStrictEqual(W.adventSundays(2023).map(ymd), ['2023-12-03', '2023-12-10', '2023-12-17', '2023-12-24']); // Christmas on a Monday
  for (let y = 2020; y < 2060; y++) {
    const s = W.adventSundays(y);
    assert.ok(s.every((d) => d.getDay() === 0));
    const first = ymd(s[0]);
    assert.ok(first >= `${y}-11-27` && first <= `${y}-12-03`, `${y}: ${first}`);
  }
});

test('Advent candles: one more each Sunday, all four through Epiphany', () => {
  const lit = (s) => W.adventCandles(at(s));
  assert.strictEqual(lit('2026-11-28'), 0);
  assert.strictEqual(lit('2026-11-29'), 1);
  assert.strictEqual(lit('2026-12-05'), 1);
  assert.strictEqual(lit('2026-12-06'), 2);
  assert.strictEqual(lit('2026-12-13'), 3);
  assert.strictEqual(lit('2026-12-19'), 3);
  assert.strictEqual(lit('2026-12-20'), 4);
  assert.strictEqual(lit('2026-12-31'), 4);
  assert.strictEqual(lit('2027-01-06'), 4);
  assert.strictEqual(lit('2027-01-07'), 0);
  assert.strictEqual(lit('2026-07-01'), 0);
  assert.strictEqual(W.adventCandles(W.dateOption('2023-12-24')), 4);
  assert.strictEqual(ymd(W.dateOption('')), ymd(new Date()));
});

test('every widget has a script that defines it, and valid defaults', () => {
  const dir = path.join(__dirname, '..', 'src', 'widgets');
  assert.ok(W.WIDGETS.length >= 16);
  for (const w of W.WIDGETS) {
    const js = fs.readFileSync(path.join(dir, `${w.id}.js`), 'utf8');
    assert.match(js, new RegExp(`PMWidget\\.define\\('${w.id}'`), w.id);
    const defaults = Object.fromEntries(w.options.map((o) => [o.key, o.default]));
    assert.deepStrictEqual(W.check(w.id, defaults), [], w.id);
    assert.deepStrictEqual(W.options(w.id, {}), defaults);
  }
  for (const id of ['clock', 'advent', 'snowflakes']) assert.ok(W.get(id));
  assert.strictEqual(W.WIDGETS.filter((w) => w.category === 'christmas').length, 10);
});

test('options are coerced and checked', () => {
  const o = W.options('snowflakes', { count: '5000', wind: 'x', settle: 'false', color: '#ABCDEF', shape: 'blob' });
  assert.strictEqual(o.count, 800);
  assert.strictEqual(o.wind, 0.3);
  assert.strictEqual(o.settle, false);
  assert.strictEqual(o.color, '#abcdef');
  assert.strictEqual(o.shape, 'crystal');
  assert.strictEqual(W.options('advent', { lit: 3 }).lit, '3');
  assert.match(W.check('advent', { lit: 7 })[0], /one of auto, 0, 1/);
  assert.match(W.check('advent', { colour: 'red' })[0], /no option "colour"/);
  assert.match(W.check('nope', {})[0], /Unknown widget/);
});

test('widget sources: create on faces, patch options, switch widget, reject bad input', () => {
  const s = new SceneStore(null);
  let src = s.setHtml('w', { widget: 'clock', options: { style: 'digital' }, on: { box1: ['front'] } });
  assert.strictEqual(src.kind, 'widget');
  assert.strictEqual(src.options.style, 'digital');
  assert.strictEqual(src.options.color, '#ffffff');
  assert.strictEqual(src.autosize, true);
  assert.strictEqual(src.resolution, 1024);
  assert.strictEqual(s.get().shapes[0].faces.front.html, 'w');
  src = s.setHtml('w', { options: { seconds: false } });
  assert.strictEqual(src.options.style, 'digital');
  assert.strictEqual(src.options.seconds, false);
  src = s.setHtml('w', { widget: 'advent' });
  assert.deepStrictEqual(src.options, W.options('advent', {}));
  src = s.setHtml('w', { widget: 'clock', options: { color: '#ff0000' } });
  assert.strictEqual(src.options.style, 'analog');
  assert.strictEqual(src.options.color, '#ff0000');
  assert.throws(() => s.setHtml('w', { options: { color: 'red' } }), /#rrggbb/);
  assert.throws(() => s.setHtml('x', { widget: 'nope' }), /Unknown widget/);
  assert.throws(() => s.setHtml('y', { url: 'https://example.com', options: {} }), /only for widgets/);
  src = s.setHtml('w', { url: 'https://example.com' });
  assert.strictEqual(src.options, undefined);
  assert.strictEqual(src.widget, undefined);
});

test('widget page takes the aspect of its face', () => {
  const s = new SceneStore(null);
  s.patchShape('box1', { size: { x: 0.8, y: 0.2, z: 0.4 } });
  s.setHtml('a', { widget: 'clock', on: { box1: ['front'] } });
  s.setHtml('b', { widget: 'clock', resolution: 600, on: { box1: ['left'] } });
  s.setHtml('c', { widget: 'snowflakes', on: { cyl1: ['side'] } });
  s.setHtml('d', { widget: 'clock', autosize: false, width: 300, height: 200, on: { box1: ['top'] } });
  const st = s.get();
  const used = htmlUsage(st);
  const size = (id) => htmlPageSize(st, st.html.find((x) => x.id === id), used[id]);
  assert.deepStrictEqual(size('a'), { width: 1024, height: 256 }); // 0.8 x 0.2
  assert.deepStrictEqual(size('b'), { width: 600, height: 300 }); // 0.4 x 0.2
  const cyl = st.shapes.find((x) => x.id === 'cyl1');
  const ca = (2 * Math.PI * cyl.radius) / cyl.height;
  assert.deepStrictEqual(size('c'), { width: 1024, height: Math.round(1024 / ca) });
  assert.strictEqual(size('d'), null);
  // Rotated a quarter turn: the page is tall. A region of half the width: the page is twice as wide.
  s.setFaces('box1', ['front'], { rotation: 90 });
  let st2 = s.get();
  assert.deepStrictEqual(htmlPageSize(st2, st2.html[0], htmlUsage(st2).a), { width: 256, height: 1024 });
  s.setFaces('box1', ['front'], { rotation: 0, region: { x: 0, y: 0, width: 0.5, height: 1 } });
  st2 = s.get();
  assert.deepStrictEqual(htmlPageSize(st2, st2.html[0], htmlUsage(st2).a), { width: 1024, height: 128 });
  // Not shown anywhere: keeps its own size.
  assert.strictEqual(htmlPageSize(st2, st2.html[0], undefined), null);
});

test('widgets on projector-space surfaces: aspect from the corners; removing clears them', () => {
  const s = new SceneStore(null);
  s.addSurfaces([{ id: 's1', outline: [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]] }]);
  s.setHtml('w-s1', { widget: 'fairylights', on: { 'surface:s1': true } });
  let st = s.get();
  assert.strictEqual(st.surfaces[0].face.html, 'w-s1');
  const size = htmlPageSize(st, st.html[0], htmlUsage(st)['w-s1'], 16 / 9);
  assert.deepStrictEqual(size, { width: 1024, height: 576 });
  s.removeHtml(['w-s1']);
  st = s.get();
  assert.strictEqual(st.surfaces[0].face.kind, 'color');
  assert.strictEqual(st.surfaces[0].face.html, undefined);
});
