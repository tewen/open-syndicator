// SPDX-License-Identifier: AGPL-3.0-only
// Generates the PWA PNG icons in public/icons with no dependencies (node:zlib only).
// Run: node scripts/generate-icons.mjs
/* global console */
import { Buffer } from "node:buffer";
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "icons");
const BRAND = [0x1d, 0x5b, 0x85];
const WHITE = [255, 255, 255];

function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) {
    let c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Geometry in a 32-unit design space (matches the ProductMark SVG).
const SEGMENTS = [
  [9, 21.5, 9, 12],
  [9, 12, 16, 8],
  [16, 8, 23, 12],
  [23, 12, 23, 21.5],
  [13, 21.5, 13, 16.5],
  [13, 16.5, 19, 16.5],
  [19, 16.5, 19, 21.5],
];
function distToSeg(px, py, [x1, y1, x2, y2]) {
  const dx = x2 - x1,
    dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
function inRoundedRect(x, y, r) {
  const cx = Math.min(Math.max(x, r), 32 - r);
  const cy = Math.min(Math.max(y, r), 32 - r);
  return Math.hypot(x - cx, y - cy) <= r;
}

function render(size, { maskable }) {
  const rgba = Buffer.alloc(size * size * 4);
  const SS = 4;
  // Maskable icons keep the mark inside the 80% safe zone and fill the whole square.
  const markScale = maskable ? 0.72 : 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cover = 0,
        mark = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = ((x + (sx + 0.5) / SS) / size) * 32;
          const v = ((y + (sy + 0.5) / SS) / size) * 32;
          const inside = maskable || inRoundedRect(u, v, 7);
          if (!inside) continue;
          cover++;
          const mu = (u - 16) / markScale + 16,
            mv = (v - 15) / markScale + 15;
          if (SEGMENTS.some((s) => distToSeg(mu, mv, s) <= 1.15)) mark++;
        }
      }
      const n = SS * SS;
      const a = cover / n,
        m = cover ? mark / cover : 0;
      const i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) rgba[i + c] = Math.round(BRAND[c] * (1 - m) + WHITE[c] * m);
      rgba[i + 3] = Math.round(a * 255);
    }
  }
  return png(size, rgba);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "icon-192.png"), render(192, { maskable: false }));
writeFileSync(join(OUT, "icon-512.png"), render(512, { maskable: false }));
writeFileSync(join(OUT, "icon-maskable-512.png"), render(512, { maskable: true }));
writeFileSync(join(OUT, "apple-touch-icon.png"), render(180, { maskable: true }));
console.log("Icons written to", OUT);
