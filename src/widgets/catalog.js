// Prebuilt widgets: small animated pages made to be projected (dark background, high contrast,
// no network). Each is drawn on a canvas that fills the page and lays itself out from the page's
// width and height, so it suits any face. The app sizes a widget page to the face it is shown on.
//
// This file is the list of widgets and their options. It is UMD without dependencies:
// `require()` in Node (state normalization, API, CLI) and a classic <script> in the config window
// and in widget pages, which find it as `globalThis.PMWidgets`.
//
// Option types: color (#rrggbb), number (min, max, step), choice (choices: [[value, label]]),
// bool, text (max 200 characters), date (YYYY-MM-DD or empty).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PMWidgets = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BG = { key: 'background', label: 'Background', type: 'color', default: '#000000' };
  const LANG = { key: 'language', label: 'Language', type: 'choice', default: 'en', choices: [['en', 'English'], ['de', 'Deutsch']] };
  const SPEED = (d = 1) => ({ key: 'speed', label: 'Speed', type: 'number', default: d, min: 0, max: 5, step: 0.1 });

  const WIDGETS = [
    // ---------------------------------------------------------------- general
    {
      id: 'clock',
      name: 'Clock',
      category: 'general',
      description: 'Analog or digital clock showing the local time.',
      options: [
        { key: 'style', label: 'Style', type: 'choice', default: 'analog', choices: [['analog', 'Analog'], ['digital', 'Digital']] },
        { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
        { key: 'accent', label: 'Second hand', type: 'color', default: '#ff4040' },
        { key: 'seconds', label: 'Seconds', type: 'bool', default: true },
        { key: 'hours24', label: '24 hours', type: 'bool', default: true },
        { key: 'date', label: 'Show date', type: 'bool', default: false },
        LANG,
        BG,
      ],
    },
    {
      id: 'starfield',
      name: 'Starfield',
      category: 'general',
      description: 'Flying through space: stars stream out from the center.',
      options: [
        { key: 'count', label: 'Stars', type: 'number', default: 400, min: 20, max: 2000, step: 10 },
        SPEED(1),
        { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
        { key: 'trails', label: 'Trails', type: 'bool', default: true },
        BG,
      ],
    },
    {
      id: 'aquarium',
      name: 'Aquarium',
      category: 'general',
      description: 'Fish swimming back and forth, rising bubbles and swaying sea grass.',
      options: [
        { key: 'fish', label: 'Fish', type: 'number', default: 9, min: 1, max: 40, step: 1 },
        SPEED(1),
        { key: 'bubbles', label: 'Bubbles', type: 'bool', default: true },
        { key: 'plants', label: 'Sea grass', type: 'bool', default: true },
        { key: 'water', label: 'Water', type: 'color', default: '#021a2e' },
      ],
    },
    {
      id: 'lavalamp',
      name: 'Lava lamp',
      category: 'general',
      description: 'Soft glowing blobs that rise, merge and sink.',
      options: [
        { key: 'blobs', label: 'Blobs', type: 'number', default: 7, min: 2, max: 16, step: 1 },
        { key: 'color', label: 'Color', type: 'color', default: '#ff5a1f' },
        { key: 'color2', label: 'Second color', type: 'color', default: '#ff1f8e' },
        SPEED(1),
        BG,
      ],
    },
    {
      id: 'ticker',
      name: 'Scrolling text',
      category: 'general',
      description: 'A line of text scrolling across, like a news ticker or marquee.',
      options: [
        { key: 'text', label: 'Text', type: 'text', default: 'Welcome!  ✦  Have a wonderful evening  ✦' },
        { key: 'color', label: 'Color', type: 'color', default: '#ffd24a' },
        { key: 'font', label: 'Font', type: 'choice', default: 'sans', choices: [['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Monospace'], ['dots', 'LED dots']] },
        { key: 'size', label: 'Text size', type: 'number', default: 0.6, min: 0.1, max: 1, step: 0.05 },
        { key: 'direction', label: 'Direction', type: 'choice', default: 'left', choices: [['left', 'Right to left'], ['right', 'Left to right'], ['up', 'Bottom to top']] },
        SPEED(1),
        BG,
      ],
    },
    {
      id: 'fireworks',
      name: 'Fireworks',
      category: 'general',
      description: 'Rockets rise and burst into sparkling showers. Good for New Year.',
      options: [
        { key: 'rate', label: 'Rockets per second', type: 'number', default: 1.2, min: 0.1, max: 6, step: 0.1 },
        { key: 'palette', label: 'Colors', type: 'choice', default: 'mixed', choices: [['mixed', 'Mixed'], ['gold', 'Gold'], ['cool', 'Blue and white'], ['warm', 'Red and gold']] },
        { key: 'trails', label: 'Trails', type: 'bool', default: true },
        BG,
      ],
    },
    // ---------------------------------------------------------------- Christmas
    {
      id: 'advent',
      name: 'Advent candles',
      category: 'christmas',
      description: 'Four candles: one more is lit each Advent Sunday, the fourth on the Sunday before Christmas.',
      options: [
        { key: 'candles', label: 'Candle color', type: 'choice', default: 'red', choices: [['red', 'Red'], ['white', 'White'], ['gold', 'Gold'], ['purple', 'Purple and pink']] },
        { key: 'wreath', label: 'Wreath', type: 'bool', default: true },
        { key: 'numbers', label: 'Numbers', type: 'bool', default: true },
        { key: 'lit', label: 'Lit candles', type: 'choice', default: 'auto', choices: [['auto', 'By date'], ['0', 'None'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', 'All 4']] },
        { key: 'date', label: 'Pretend date', type: 'date', default: '' },
        BG,
      ],
    },
    {
      id: 'snowflakes',
      name: 'Falling snowflakes',
      category: 'christmas',
      description: 'Snowflakes drifting down in the wind, optionally settling at the bottom.',
      options: [
        { key: 'count', label: 'Flakes', type: 'number', default: 140, min: 10, max: 800, step: 10 },
        { key: 'size', label: 'Flake size', type: 'number', default: 1, min: 0.3, max: 4, step: 0.1 },
        SPEED(1),
        { key: 'wind', label: 'Wind', type: 'number', default: 0.3, min: -2, max: 2, step: 0.1 },
        { key: 'shape', label: 'Flakes look', type: 'choice', default: 'crystal', choices: [['crystal', 'Crystals'], ['dots', 'Soft dots']] },
        { key: 'settle', label: 'Snow settles', type: 'bool', default: true },
        { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
        BG,
      ],
    },
    {
      id: 'countdown',
      name: 'Christmas countdown',
      category: 'christmas',
      description: 'Days (and on the last day hours) until Christmas Eve, Christmas Day or New Year.',
      options: [
        { key: 'target', label: 'Count to', type: 'choice', default: 'eve', choices: [['eve', 'Christmas Eve (24th)'], ['day', 'Christmas Day (25th)'], ['newyear', 'New Year']] },
        { key: 'color', label: 'Color', type: 'color', default: '#ffffff' },
        { key: 'accent', label: 'Number color', type: 'color', default: '#ff3344' },
        { key: 'date', label: 'Pretend date', type: 'date', default: '' },
        LANG,
        BG,
      ],
    },
    {
      id: 'fireplace',
      name: 'Fireplace',
      category: 'christmas',
      description: 'A crackling fire with glowing logs and rising sparks.',
      options: [
        { key: 'intensity', label: 'Fire size', type: 'number', default: 1, min: 0.3, max: 2, step: 0.1 },
        { key: 'logs', label: 'Logs', type: 'bool', default: true },
        { key: 'surround', label: 'Brick surround', type: 'bool', default: false },
        { key: 'sparks', label: 'Sparks', type: 'bool', default: true },
        BG,
      ],
    },
    {
      id: 'tree',
      name: 'Christmas tree',
      category: 'christmas',
      description: 'A tree with twinkling lights, baubles and a shining star.',
      options: [
        { key: 'lights', label: 'Lights', type: 'choice', default: 'multi', choices: [['multi', 'Colorful'], ['warm', 'Warm white'], ['cold', 'Cold white'], ['gold', 'Gold']] },
        { key: 'baubles', label: 'Baubles', type: 'bool', default: true },
        { key: 'star', label: 'Star', type: 'bool', default: true },
        { key: 'snow', label: 'Light snow', type: 'bool', default: false },
        { key: 'color', label: 'Tree color', type: 'color', default: '#0f6b2c' },
        SPEED(1),
        BG,
      ],
    },
    {
      id: 'fairylights',
      name: 'Fairy lights',
      category: 'christmas',
      description: 'Strings of bulbs hanging in arcs, twinkling, chasing or glowing steadily.',
      options: [
        { key: 'strands', label: 'Strings', type: 'number', default: 2, min: 1, max: 8, step: 1 },
        { key: 'bulbs', label: 'Bulbs per string', type: 'number', default: 14, min: 3, max: 60, step: 1 },
        { key: 'colors', label: 'Colors', type: 'choice', default: 'multi', choices: [['multi', 'Colorful'], ['warm', 'Warm white'], ['cold', 'Cold white'], ['redgreen', 'Red and green'], ['gold', 'Gold'], ['blue', 'Blue']] },
        { key: 'mode', label: 'Effect', type: 'choice', default: 'twinkle', choices: [['twinkle', 'Twinkle'], ['chase', 'Chase'], ['steady', 'Steady'], ['fade', 'Slow fade']] },
        { key: 'wire', label: 'Wire', type: 'bool', default: true },
        SPEED(1),
        BG,
      ],
    },
    {
      id: 'lightframe',
      name: 'Fairy light frame',
      category: 'christmas',
      description: 'A string of bulbs running all the way around the edge of the face, like lights around a window.',
      options: [
        { key: 'bulbs', label: 'Bulbs (all around)', type: 'number', default: 40, min: 8, max: 300, step: 1 },
        { key: 'colors', label: 'Colors', type: 'choice', default: 'multi', choices: [['multi', 'Colorful'], ['warm', 'Warm white'], ['cold', 'Cold white'], ['redgreen', 'Red and green'], ['gold', 'Gold'], ['blue', 'Blue']] },
        { key: 'mode', label: 'Effect', type: 'choice', default: 'twinkle', choices: [['twinkle', 'Twinkle'], ['chase', 'Chase'], ['steady', 'Steady'], ['fade', 'Slow fade']] },
        { key: 'point', label: 'Bulbs point', type: 'choice', default: 'in', choices: [['in', 'Inward'], ['out', 'Outward'], ['alternate', 'Alternating']] },
        { key: 'size', label: 'Bulb size', type: 'number', default: 1, min: 0.3, max: 2, step: 0.1 },
        { key: 'wire', label: 'Wire', type: 'bool', default: true },
        SPEED(1),
        BG,
      ],
    },
    {
      id: 'lightstrip',
      name: 'Fairy light strip',
      category: 'christmas',
      description: 'Bulbs filling a long, thin face (shelf edge, beam, door frame), along its longer side.',
      options: [
        { key: 'style', label: 'Style', type: 'choice', default: 'alternate', choices: [['alternate', 'Twisted (bulbs both ways)'], ['row', 'Row (all hanging down)'], ['hanging', 'Swags (hanging in arcs)']] },
        { key: 'density', label: 'Density', type: 'number', default: 1, min: 0.3, max: 2, step: 0.1 },
        { key: 'swag', label: 'Bulbs per swag', type: 'number', default: 5, min: 2, max: 20, step: 1 },
        { key: 'colors', label: 'Colors', type: 'choice', default: 'multi', choices: [['multi', 'Colorful'], ['warm', 'Warm white'], ['cold', 'Cold white'], ['redgreen', 'Red and green'], ['gold', 'Gold'], ['blue', 'Blue']] },
        { key: 'mode', label: 'Effect', type: 'choice', default: 'twinkle', choices: [['twinkle', 'Twinkle'], ['chase', 'Chase'], ['steady', 'Steady'], ['fade', 'Slow fade']] },
        { key: 'size', label: 'Bulb size', type: 'number', default: 1, min: 0.3, max: 1.5, step: 0.05 },
        { key: 'edge', label: 'Along edge', type: 'choice', default: 'auto', choices: [['auto', 'Automatic (longer side)'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']] },
        { key: 'wire', label: 'Wire', type: 'bool', default: true },
        SPEED(1),
        BG,
      ],
    },
    {
      id: 'icicles',
      name: 'Icicles',
      category: 'christmas',
      description: 'Icicles hanging along a long, thin face: glistening ice with dripping drops, or icicle lights.',
      options: [
        { key: 'style', label: 'Style', type: 'choice', default: 'ice', choices: [['ice', 'Ice'], ['lights', 'Icicle lights']] },
        { key: 'length', label: 'Length', type: 'number', default: 1, min: 0.3, max: 1, step: 0.05 },
        { key: 'density', label: 'Density', type: 'number', default: 1, min: 0.3, max: 3, step: 0.1 },
        { key: 'snow', label: 'Snow on top', type: 'bool', default: true },
        { key: 'drips', label: 'Drips (ice)', type: 'bool', default: true },
        { key: 'mode', label: 'Lights effect', type: 'choice', default: 'drip', choices: [['drip', 'Dripping light'], ['steady', 'Steady']] },
        { key: 'color', label: 'Color', type: 'color', default: '#bfe4ff' },
        { key: 'edge', label: 'Along edge', type: 'choice', default: 'auto', choices: [['auto', 'Automatic (longer side)'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']] },
        SPEED(1),
        BG,
      ],
    },
    {
      id: 'greeting',
      name: 'Christmas greeting',
      category: 'christmas',
      description: 'A glowing greeting with sparkles, e.g. "Merry Christmas".',
      options: [
        { key: 'text', label: 'Text', type: 'text', default: 'Merry Christmas' },
        { key: 'subtitle', label: 'Second line', type: 'text', default: '' },
        { key: 'font', label: 'Font', type: 'choice', default: 'script', choices: [['script', 'Handwriting'], ['serif', 'Serif'], ['sans', 'Sans']] },
        { key: 'color', label: 'Color', type: 'color', default: '#ffd36b' },
        { key: 'sparkles', label: 'Sparkles', type: 'bool', default: true },
        BG,
      ],
    },
  ];

  const byId = new Map(WIDGETS.map((w) => [w.id, w]));
  const DATE = /^\d{4}-\d{2}-\d{2}$/;

  function get(id) {
    return byId.get(id) || null;
  }

  /** One option value, checked and coerced; undefined when it can't be used. */
  function coerce(opt, v) {
    switch (opt.type) {
      case 'color':
        return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : undefined;
      case 'number': {
        const n = typeof v === 'string' ? parseFloat(v) : v;
        if (typeof n !== 'number' || !Number.isFinite(n)) return undefined;
        return Math.max(opt.min ?? -Infinity, Math.min(opt.max ?? Infinity, n));
      }
      case 'bool':
        if (typeof v === 'boolean') return v;
        if (v === 'true' || v === 1 || v === '1' || v === 'on' || v === 'yes') return true;
        if (v === 'false' || v === 0 || v === '0' || v === 'off' || v === 'no') return false;
        return undefined;
      case 'choice': {
        const s = String(v);
        return opt.choices.some((c) => c[0] === s) ? s : undefined;
      }
      case 'date':
        return v === '' || (typeof v === 'string' && DATE.test(v)) ? v : undefined;
      default:
        return typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 200) : undefined;
    }
  }

  /** Every option of a widget, from the given values where they are valid, else the defaults. */
  function options(id, given) {
    const w = get(id);
    const out = {};
    if (!w) return out;
    given = given && typeof given === 'object' ? given : {};
    for (const o of w.options) {
      const v = given[o.key] === undefined ? undefined : coerce(o, given[o.key]);
      out[o.key] = v === undefined ? o.default : v;
    }
    return out;
  }

  /** Problems with given option values (unknown keys, bad values) as messages. */
  function check(id, given) {
    const w = get(id);
    if (!w) return [`Unknown widget "${id}" (widgets: ${WIDGETS.map((x) => x.id).join(', ')})`];
    const errors = [];
    for (const [k, v] of Object.entries(given || {})) {
      const o = w.options.find((x) => x.key === k);
      if (!o) errors.push(`${id} has no option "${k}" (options: ${w.options.map((x) => x.key).join(', ')})`);
      else if (v !== null && coerce(o, v) === undefined) errors.push(`${k}: ${o.type === 'choice' ? `one of ${o.choices.map((c) => c[0]).join(', ')}` : o.type === 'color' ? '#rrggbb' : o.type === 'date' ? 'YYYY-MM-DD or empty' : o.type === 'number' ? `a number ${o.min}..${o.max}` : o.type} expected, got ${JSON.stringify(v)}`);
    }
    return errors;
  }

  // ------------------------------------------------------------------ calendar helpers
  // Dates are local calendar days; times of day don't matter.
  const day = (y, m, d) => new Date(y, m - 1, d);

  /** The four Advent Sundays of a year: the 4th is the last Sunday before Dec 25. */
  function adventSundays(year) {
    const xmas = day(year, 12, 25);
    const back = xmas.getDay() === 0 ? 7 : xmas.getDay();
    const fourth = day(year, 12, 25 - back);
    return [3, 2, 1, 0].map((k) => new Date(fourth.getFullYear(), fourth.getMonth(), fourth.getDate() - 7 * k));
  }

  /**
   * How many Advent candles burn on a date: none before the 1st Advent, one more each Advent
   * Sunday, all four from the 4th Advent through Epiphany (Jan 6), none after that.
   */
  function adventCandles(date) {
    const d = day(date.getFullYear(), date.getMonth() + 1, date.getDate());
    if (d.getMonth() === 0 && d.getDate() <= 6) return 4;
    return adventSundays(d.getFullYear()).filter((s) => s <= d).length;
  }

  /** A date option ("YYYY-MM-DD", or empty for today) as a Date with the current time of day. */
  function dateOption(value, now = new Date()) {
    if (!value || !DATE.test(value)) return now;
    const [y, m, d] = value.split('-').map(Number);
    return new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
  }

  return { WIDGETS, get, options, check, coerce, adventSundays, adventCandles, dateOption };
});
