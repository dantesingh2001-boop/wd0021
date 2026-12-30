// Build desktop/app.ico from the icon artwork (desktop/icon-source.jpg) at every Windows size.
// Uses the ffmpeg that already ships with the dev dependencies, so there is nothing to install.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const source = path.resolve('desktop/icon-source.jpg');
const out = path.resolve('desktop/app.ico');
const tmp = path.resolve('build', 'icon');
const ffmpeg = path.resolve('node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const SIZES = [256, 128, 64, 48, 32, 16];

if (!fs.existsSync(source)) {
  console.error(`no artwork at ${source}`);
  process.exit(1);
}
if (!fs.existsSync(ffmpeg)) {
  console.error('ffmpeg-static is missing; run npm install');
  process.exit(1);
}

fs.mkdirSync(tmp, { recursive: true });
const images = SIZES.map(size => {
  const file = path.join(tmp, `${size}.png`);
  execFileSync(
    ffmpeg,
    ['-y', '-loglevel', 'error', '-i', source, '-vf', `scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size},format=rgba`, file],
    { stdio: 'inherit' },
  );
  return { size, png: fs.readFileSync(file) };
});

// ICO container with PNG payloads (supported by Windows Vista and later).
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);

let offset = 6 + images.length * 16;
const entries = [];
for (const { size, png } of images) {
  const entry = Buffer.alloc(16);
  entry[0] = size === 256 ? 0 : size;
  entry[1] = size === 256 ? 0 : size;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += png.length;
  entries.push(entry);
}

const ico = Buffer.concat([header, ...entries, ...images.map(image => image.png)]);
fs.writeFileSync(out, ico);
console.log(`icon: ${out} (${(ico.length / 1024).toFixed(0)} KB, ${images.length} sizes)`);
