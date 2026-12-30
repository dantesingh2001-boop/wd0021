// Make the panel lighter: turn the two JPG backgrounds into small WebP files.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
const dir = path.join(process.cwd(), 'public', 'assets');

for (const name of ['bg1', 'bg2']) {
  const from = path.join(dir, `${name}.jpg`);
  const to = path.join(dir, `${name}.webp`);
  if (!fs.existsSync(from)) {
    console.log(`skip ${name}: no jpg`);
    continue;
  }
  execFileSync(ffmpeg, ['-y', '-i', from, '-vf', 'scale=1280:-2', '-q:v', '52', to], { stdio: 'ignore' });
  const before = fs.statSync(from).size;
  const after = fs.statSync(to).size;
  console.log(`${name}: ${(before / 1024).toFixed(0)} KB -> ${(after / 1024).toFixed(0)} KB`);
}
