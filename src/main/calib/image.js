'use strict';
// Tiny image helpers for calibration overlays: PNG encoding and drawing on RGBA buffers, no dependencies.

const zlib = require('zlib');

const CRC_TABLE = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** Encode an RGBA image { width, height, data } as PNG. */
function encodePNG({ width, height, data }) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const tb = Buffer.concat([Buffer.from(type, 'ascii'), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(tb));
    return Buffer.concat([len, tb, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function copyImage(img) {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

function hex(c) {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function plot(img, x, y, rgb, alpha = 1) {
  x = Math.round(x);
  y = Math.round(y);
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const p = (y * img.width + x) * 4;
  for (let k = 0; k < 3; k++) img.data[p + k] = img.data[p + k] * (1 - alpha) + rgb[k] * alpha;
}

function line(img, a, b, color, width = 1, alpha = 1) {
  const rgb = hex(color);
  const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)) + 1;
  if (n > 20000) return;
  const h = Math.floor(width / 2);
  for (let i = 0; i <= n; i++) {
    const x = a.x + ((b.x - a.x) * i) / n;
    const y = a.y + ((b.y - a.y) * i) / n;
    for (let dx = -h; dx <= h; dx++) for (let dy = -h; dy <= h; dy++) plot(img, x + dx, y + dy, rgb, alpha);
  }
}

function circle(img, c, r, color, width = 1) {
  const rgb = hex(color);
  const n = Math.max(12, Math.ceil(2 * Math.PI * r));
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n;
    for (let w = 0; w < width; w++) plot(img, c.x + (r + w) * Math.cos(t), c.y + (r + w) * Math.sin(t), rgb);
  }
}

function cross(img, c, r, color, width = 1) {
  line(img, { x: c.x - r, y: c.y }, { x: c.x + r, y: c.y }, color, width);
  line(img, { x: c.x, y: c.y - r }, { x: c.x, y: c.y + r }, color, width);
}

// 3x5 pixel font for coordinate labels.
const FONT = {
  0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001',
  5: '111100111001111', 6: '111100111101111', 7: '111001001001001', 8: '111101111101111', 9: '111101111001111',
  '-': '000000111000000', '.': '000000000000010', ' ': '000000000000000',
};
function text(img, x, y, str, color, scale = 2) {
  const rgb = hex(color);
  let cx = x;
  for (const ch of String(str)) {
    const g = FONT[ch];
    if (g) {
      for (let j = 0; j < 5; j++) for (let i = 0; i < 3; i++) {
        if (g[j * 3 + i] === '1') for (let a = 0; a < scale; a++) for (let b = 0; b < scale; b++) plot(img, cx + i * scale + a, y + j * scale + b, rgb);
      }
    }
    cx += 4 * scale;
  }
}

/** Pixel grid with coordinate labels, to read positions off an image. */
function grid(img, step = 100, color = '#00e5ff') {
  const s = Math.max(1, Math.round(img.width / 900));
  for (let x = step; x < img.width; x += step) {
    line(img, { x, y: 0 }, { x, y: img.height - 1 }, color, 1, 0.35);
    text(img, x + 3, 3, x, color, 2 * s);
  }
  for (let y = step; y < img.height; y += step) {
    line(img, { x: 0, y }, { x: img.width - 1, y }, color, 1, 0.35);
    text(img, 3, y + 3, y, color, 2 * s);
  }
}

/** Downscale by an integer-free factor (box filter) so overlays can be sent small. */
function resize(img, maxWidth) {
  if (!maxWidth || img.width <= maxWidth) return img;
  const f = img.width / maxWidth;
  const W = maxWidth;
  const H = Math.max(1, Math.round(img.height / f));
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sx0 = Math.floor(x * f);
      const sy0 = Math.floor(y * f);
      const sx1 = Math.max(sx0 + 1, Math.floor((x + 1) * f));
      const sy1 = Math.max(sy0 + 1, Math.floor((y + 1) * f));
      const acc = [0, 0, 0, 0];
      let n = 0;
      for (let yy = sy0; yy < sy1 && yy < img.height; yy++) for (let xx = sx0; xx < sx1 && xx < img.width; xx++) {
        const p = (yy * img.width + xx) * 4;
        for (let k = 0; k < 4; k++) acc[k] += img.data[p + k];
        n++;
      }
      for (let k = 0; k < 4; k++) out[(y * W + x) * 4 + k] = acc[k] / n;
    }
  }
  return { width: W, height: H, data: out };
}

/** Crop to { x, y, width, height } (pixels). */
function crop(img, r) {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const W = Math.max(1, Math.min(img.width - x0, Math.floor(r.width)));
  const H = Math.max(1, Math.min(img.height - y0, Math.floor(r.height)));
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) out.set(img.data.subarray(((y0 + y) * img.width + x0) * 4, ((y0 + y) * img.width + x0 + W) * 4), y * W * 4);
  return { width: W, height: H, data: out };
}

module.exports = { encodePNG, copyImage, plot, line, circle, cross, text, grid, resize, crop };
