// Builds desktop/app.ico: a small dark tile with three accent bars, no dependencies.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZE = 256;
const px = Buffer.alloc(SIZE * SIZE * 4);

const accents = [
  [255, 92, 160], // pink
  [86, 208, 255], // cyan
  [176, 255, 122], // lime
];

const clamp = v => Math.max(0, Math.min(255, Math.round(v)));

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const t = y / (SIZE - 1);
    let r = 20 - t * 6;
    let g = 22 - t * 6;
    let b = 34 - t * 8;
    let a = 255;

    // rounded corners, radius 56
    const rad = 56;
    const cx = Math.min(Math.max(x, rad), SIZE - 1 - rad);
    const cy = Math.min(Math.max(y, rad), SIZE - 1 - rad);
    const d = Math.hypot(x - cx, y - cy);
    if (d > rad) a = clamp((rad + 1 - d) * 255);
    if (a <= 0) {
      px.set([0, 0, 0, 0], (y * SIZE + x) * 4);
      continue;
    }

    // three rounded bars
    const bars = [
      { x0: 62, x1: 96, h: 168 },
      { x0: 118, x1: 152, h: 210 },
      { x0: 174, x1: 208, h: 132 },
    ];
    const base = 214; // bars sit on this baseline
    bars.forEach((bar, i) => {
      const top = base - bar.h;
      const rr = (bar.x1 - bar.x0) / 2;
      const inX = x >= bar.x0 - 1 && x <= bar.x1 + 1;
      const inY = y >= top && y <= base;
      if (!inX || !inY) return;
      const cornerX = x < bar.x0 + rr ? bar.x0 + rr : x > bar.x1 - rr ? bar.x1 - rr : x;
      const cornerY = y < top + rr ? top + rr : base;
      const dist = Math.hypot(x - cornerX, y - cornerY);
      const edge = Math.min(bar.x0 + 1 - x, x - (bar.x1 - 1), top + 1 - y, y - base);
      const soft = Math.min(1, Math.max(0, edge + 0.5));
      const round = dist > rr ? Math.max(0, rr + 1 - dist) : 1;
      const cov = Math.min(soft, round);
      if (cov <= 0) return;
      const [ar, ag, ab] = accents[i];
      r = r * (1 - cov) + ar * cov;
      g = g * (1 - cov) + ag * cov;
      b = b * (1 - cov) + ab * cov;
    });

    px.set([clamp(r), clamp(g), clamp(b), a], (y * SIZE + x) * 4);
  }
}

function crc32(buf) {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function downscale(size) {
  const out = Buffer.alloc(size * size * 4);
  const step = SIZE / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = Math.floor(y * step); sy < Math.floor((y + 1) * step); sy++) {
        for (let sx = Math.floor(x * step); sx < Math.floor((x + 1) * step); sx++) {
          const i = (sy * SIZE + sx) * 4;
          const alpha = px[i + 3];
          r += px[i] * alpha;
          g += px[i + 1] * alpha;
          b += px[i + 2] * alpha;
          a += alpha;
          n++;
        }
      }
      const i = (y * size + x) * 4;
      out[i] = a ? clamp(r / a) : 0;
      out[i + 1] = a ? clamp(g / a) : 0;
      out[i + 2] = a ? clamp(b / a) : 0;
      out[i + 3] = clamp(a / n);
    }
  }
  return out;
}

const sizes = [256, 128, 64, 48, 32, 16];
const images = sizes.map(size => ({ size, png: encodePng(size, size === SIZE ? px : downscale(size)) }));

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);

let offset = 6 + images.length * 16;
const entries = [];
for (const { size, png } of images) {
  const e = Buffer.alloc(16);
  e[0] = size === 256 ? 0 : size;
  e[1] = size === 256 ? 0 : size;
  e[2] = 0;
  e[3] = 0;
  e.writeUInt16LE(1, 4);
  e.writeUInt16LE(32, 6);
  e.writeUInt32LE(png.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += png.length;
  entries.push(e);
}

const ico = Buffer.concat([header, ...entries, ...images.map(i => i.png)]);
const out = path.resolve('desktop/app.ico');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, ico);
console.log(`icon: ${out} (${(ico.length / 1024).toFixed(0)} KB, ${images.length} sizes)`);
