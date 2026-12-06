#!/usr/bin/env node
// Draw the panel's app icons (public/look/icons/) for the home screen: node tools/pwa-icons.mjs
// A lens mark (blue ring, amber centre) on the panel's dark background, drawn inside the middle 80% so the same
// picture works as a maskable icon (Android crops to a circle or squircle). No dependencies: a small PNG writer.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/look/icons');
const BG = [0x0b, 0x0d, 0x10], RING = [0x2d, 0x8c, 0xff], DOT = [0xf0, 0xb4, 0x29];

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(size, rgbAt) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) { const [r, g, b] = rgbAt(x, y); const o = y * (size * 3 + 1) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
// The mark, in units of the icon's width (0..1), sampled 4x4 per pixel.
function mark(size) {
  const S = 4;
  return (px, py) => {
    const acc = [0, 0, 0];
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const x = (px + (sx + 0.5) / S) / size - 0.5, y = (py + (sy + 0.5) / S) / size - 0.5, r = Math.hypot(x, y);
      const c = r < 0.105 ? DOT : r > 0.215 && r < 0.29 ? RING : BG;
      for (let k = 0; k < 3; k++) acc[k] += c[k];
    }
    return acc.map(v => Math.round(v / (S * S)));
  };
}
fs.mkdirSync(OUT, { recursive: true });
for (const [name, size] of [['qlx-192.png', 192], ['qlx-512.png', 512], ['apple-touch-icon.png', 180]]) {
  fs.writeFileSync(path.join(OUT, name), png(size, mark(size)));
  console.log(`${name} ${size}x${size}`);
}
