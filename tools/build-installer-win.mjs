// Build dist/installers/WD0021-Setup-<ver>.exe with portable NSIS.
// It packages the already-built dist/WD0021.exe + dist/ffmpeg.exe + default sounds.
// NSIS is downloaded once into build/tools/nsis when makensis is not on PATH.
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ver = JSON.parse(fs.readFileSync('package.json', 'utf8')).version || '1.0.0';
const payload = path.resolve('build', 'win-installer', 'payload');
const outDir = path.resolve('dist', 'installers');
const outFile = path.join(outDir, `WD0021-Setup-${ver}.exe`);
const nsScript = path.resolve('installer', 'windows', 'WD0021.nsi');
const nsisUrl = 'https://sourceforge.net/projects/nsis/files/NSIS%203/3.11/nsis-3.11.zip/download';
const nsisDir = path.resolve('build', 'tools', 'nsis');

function findMakensis() {
  for (const p of [
    path.join(nsisDir, 'nsis-3.11', 'makensis.exe'),
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
  ]) {
    if (fs.existsSync(p)) return p;
  }
  const which = execSync('where makensis', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split(/\r?\n/)[0];
  return which;
}

function ensureNsis() {
  try {
    return findMakensis();
  } catch {}
  console.log('Downloading portable NSIS ...');
  fs.mkdirSync(path.dirname(nsisDir), { recursive: true });
  const zip = path.join(path.resolve('build', 'tools'), 'nsis.zip');
  execSync(`curl -sL --max-time 180 -o "${zip}" "${nsisUrl}"`, { stdio: 'inherit' });
  fs.rmSync(nsisDir, { recursive: true, force: true });
  fs.mkdirSync(nsisDir, { recursive: true });
  if (process.platform === 'win32') {
    // Windows 10/11 ships bsdtar, which reads zip files.
    execSync(`"C:\\Windows\\System32\\tar.exe" -xf "${zip}" -C "${nsisDir}"`, { stdio: 'inherit' });
  } else {
    execSync(`unzip -q "${zip}" -d "${nsisDir}"`, { stdio: 'inherit' });
  }
  return findMakensis();
}

const appExe = path.resolve('dist', 'WD0021.exe');
if (!fs.existsSync(appExe)) throw new Error(`missing ${appExe}; run "npm run exe" first`);
const ffmpeg = path.resolve('dist', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
if (!fs.existsSync(ffmpeg)) throw new Error(`missing ${ffmpeg}`);
if (!fs.existsSync(path.resolve('sounds'))) throw new Error('missing sounds/ folder');

fs.rmSync(payload, { recursive: true, force: true });
fs.mkdirSync(path.join(payload, 'sounds'), { recursive: true });
fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(appExe, path.join(payload, 'WD0021.exe'));
fs.copyFileSync(ffmpeg, path.join(payload, 'ffmpeg.exe'));
let soundCount = 0;
for (const name of fs.readdirSync('sounds')) {
  const src = path.resolve('sounds', name);
  if (!fs.statSync(src).isFile()) continue;
  fs.copyFileSync(src, path.join(payload, 'sounds', name));
  soundCount += 1;
}
console.log(`payload: WD0021.exe, ffmpeg.exe, ${soundCount} sound(s)`);

const makensis = ensureNsis();
console.log(`using ${makensis}`);
try { fs.rmSync(outFile, { force: true }); } catch {}
execFileSync(makensis, [
  '/V2',
  `/DPAYLOAD=${payload}`,
  `/DOUTFILE=${outFile}`,
  `/DAPPVER=${ver}`,
  `/DICON=${path.resolve('desktop', 'app.ico')}`,
  nsScript,
], { stdio: 'inherit', cwd: path.dirname(nsScript) });

if (!fs.existsSync(outFile)) throw new Error(`installer was not created: ${outFile}`);
const mb = (fs.statSync(outFile).size / 1048576).toFixed(1);
console.log(`done: ${outFile} (${mb} MB)`);
