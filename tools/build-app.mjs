// Build dist/WD0021.exe: one desktop app with the panel inside a native window.
// Steps: icon -> node server exe -> embed it in the C# window host -> dist.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const run = (cmd, cwd = process.cwd()) => execSync(cmd, { stdio: 'inherit', cwd });

const payloadDir = path.join('desktop', 'payload');
const payload = path.join(payloadDir, 'wd0021-server.exe');
const publishDir = path.join('build', 'desktop');
const output = path.join('dist', 'WD0021.exe');

fs.mkdirSync(payloadDir, { recursive: true });
fs.mkdirSync('dist', { recursive: true });
fs.rmSync(publishDir, { recursive: true, force: true });

// Fake camera (connection.playVideo) shells out through prism-media -> ffmpeg-static,
// which looks for ffmpeg.exe next to the process. Ship it beside dist/WD0021.exe.
const ffmpegExe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
const ffmpegSource = path.join('node_modules', 'ffmpeg-static', ffmpegExe);
const ffmpegOutput = path.join('dist', ffmpegExe);
if (fs.existsSync(ffmpegSource)) {
  fs.copyFileSync(ffmpegSource, ffmpegOutput);
  console.log(`ffmpeg sidecar copied -> ${ffmpegOutput}`);
} else {
  console.warn(`warning: ${ffmpegSource} not found; the fake camera needs ffmpeg beside WD0021.exe`);
}

console.log('\n1/5 icon ...');
run(fs.existsSync('desktop/icon-source.jpg') ? 'node tools/icon-from-png.mjs' : 'node tools/make-icon.mjs');

console.log('\n2/5 node server .exe ...');
run('node tools/build-exe.mjs');

console.log('\n3/5 copy the server into the desktop project ...');
fs.copyFileSync(path.join('dist', 'wd0021-server.exe'), payload);

console.log('\n4/5 publish the window host (this takes a few minutes) ...');
run(
  `dotnet publish ${path.join('desktop', 'Wd0021.Desktop.csproj')} -c Release -r win-x64 ` +
    `--self-contained true -o ${publishDir} -p:DebugType=none`,
);

console.log('\n5/5 copy the app to dist ...');
const built = path.join(publishDir, 'WD0021.exe');
if (!fs.existsSync(built)) throw new Error(`missing ${built}`);
try {
  fs.copyFileSync(built, output);
} catch (err) {
  if (err?.code !== 'EBUSY' && err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
  // The app is open: Windows lets us rename the running exe, then put the new one in place.
  const prev = `${output}.prev.exe`;
  try { fs.rmSync(prev, { force: true }); } catch {}
  fs.renameSync(output, prev);
  fs.copyFileSync(built, output);
  try { fs.rmSync(prev, { force: true }); } catch {}
  console.log('The previous WD0021.exe was still open; it was moved aside and the new exe is in place (restart the app to use it).');
}

const size = fs.statSync(output).size;
console.log(`\ndone: ${path.resolve(output)} (${(size / 1048576).toFixed(1)} MB)`);
console.log('Double-click it. It keeps data/ and sounds/ next to the exe.');
