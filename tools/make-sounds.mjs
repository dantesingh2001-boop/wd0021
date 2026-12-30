// Builds the default soundboard pack into /sounds using the bundled ffmpeg.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { paths } from '../src/store.js';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');

const pack = [
  { name: 'boom', filter: 'sine=frequency=70:duration=1.1', af: 'volume=3,afade=t=out:st=0.15:d=0.95,lowpass=f=220' },
  { name: 'airhorn', filter: 'sine=frequency=466:duration=0.8', af: 'vibrato=f=6:d=0.4,volume=1.4,afade=t=out:st=0.55:d=0.25' },
  { name: 'ding', filter: 'sine=frequency=1318:duration=0.6', af: 'volume=1.2,afade=t=out:st=0.05:d=0.55' },
  { name: 'whoosh', filter: 'anoisesrc=duration=0.9:color=pink:amplitude=0.6', af: 'highpass=f=500,afade=t=in:d=0.2,afade=t=out:st=0.5:d=0.4' },
  { name: 'riser', filter: 'sine=frequency=300:duration=1.6', af: 'asetrate=48000,volume=1.1,afade=t=in:d=1.4' },
  { name: 'error', filter: 'sine=frequency=190:duration=0.35', af: 'volume=1.3,afade=t=out:st=0.2:d=0.15' },
  { name: 'pluck', filter: 'sine=frequency=784:duration=0.5', af: 'volume=1.1,afade=t=out:st=0.02:d=0.45' },
  { name: 'bass', filter: 'sine=frequency=110:duration=1.4', af: 'volume=1.8,afade=t=in:d=0.2,afade=t=out:st=0.8:d=0.6' },
];

for (const sound of pack) {
  const out = path.join(paths.soundsDir, `${sound.name}.wav`);
  if (fs.existsSync(out)) continue;
  execFileSync(ffmpeg, [
    '-hide_banner',
    '-loglevel', 'error',
    '-f', 'lavfi',
    '-i', sound.filter,
    '-af', sound.af,
    '-ar', '48000',
    '-ac', '2',
    '-y', out,
  ]);
  console.log('made', path.basename(out));
}
console.log('done');
