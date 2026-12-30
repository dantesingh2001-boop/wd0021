// Build the macOS installer (universal DMG with the Electron window host).
// Run on macOS, normally through GitHub Actions (.github/workflows/build-installers.yml).
// Steps: patch libs -> bundle -> pkg server binaries (arm64 + x64) -> ffmpeg
// binaries -> electron-builder universal DMG in dist/mac.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const run = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', ...opts });
const ver = JSON.parse(fs.readFileSync('package.json', 'utf8')).version || '1.0.0';
const serverDir = path.resolve('build', 'mac-res', 'server');
const binDir = path.resolve('build', 'mac-res', 'bin');
const ffmpegTag = 'b6.1.1';

if (process.platform !== 'darwin') {
  console.warn('warning: the DMG build needs macOS (hdiutil/electron-builder). Run it on GitHub Actions.');
}

console.log('1/6 patch libs and bundle the server ...');
run('node tools/patch-captcha.mjs');
run('node tools/patch-identity.mjs');
run('node tools/patch-video.mjs');
run('npx esbuild server.js --bundle --platform=node --format=cjs --outfile=build/app.cjs --external:@discordjs/opus --external:@snazzah/davey');

console.log('2/6 install the DAVE native modules for both Mac CPUs ...');
// pkg builds both binaries here, so the snapshot needs both native bindings
// (npm only installs the binding for the machine that runs npm ci).
run('npm install --no-save --force --no-audit --no-fund @snazzah/davey-darwin-arm64@0.1.12 @snazzah/davey-darwin-x64@0.1.12');

console.log('3/6 pack the server binaries (arm64 + x64) ...');
fs.rmSync(path.join('build', 'mac-res'), { recursive: true, force: true });
fs.mkdirSync(serverDir, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });
for (const arch of ['arm64', 'x64']) {
  // pkg compiles bytecode by running the target binary. An Intel runner cannot
  // run arm64 (and an arm64 runner needs Rosetta for x64), so the other CPU's
  // build ships plain source instead (public packages keeps all JS as source).
  const bytecode = arch === process.arch ? '' : ' --no-bytecode --public-packages "*" --public';
  run(`npx pkg . --targets node22-macos-${arch}${bytecode} --compress Brotli --output build/mac-res/server/wd0021-server-${arch}`);
}

console.log('4/6 fetch the ffmpeg binaries for both Mac CPUs ...');
for (const arch of ['arm64', 'x64']) {
  const out = path.join(binDir, `ffmpeg-${arch}`);
  const gz = `${out}.gz`;
  run(`curl -sL --max-time 240 -o "${gz}" "https://github.com/eugeneware/ffmpeg-static/releases/download/${ffmpegTag}/ffmpeg-darwin-${arch}.gz"`);
  run(`gunzip -f "${gz}"`);
  fs.chmodSync(out, 0o755);
  const size = fs.statSync(out).size;
  if (size < 1024 * 1024) throw new Error(`ffmpeg download failed for ${arch} (${size} bytes)`);
}
fs.chmodSync(path.join(serverDir, 'wd0021-server-arm64'), 0o755);
fs.chmodSync(path.join(serverDir, 'wd0021-server-x64'), 0o755);

console.log('5/6 install the Electron host dependencies ...');
run('npm install --no-audit --no-fund', { cwd: path.resolve('electron-panel') });

console.log('6/6 build the universal DMG ...');
const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false', CSC_LINK: '', CSC_KEY_PASSWORD: '' };
run('npx electron-builder --mac --universal --publish never', { cwd: path.resolve('electron-panel'), env });

const dmg = path.resolve('dist', 'mac', `WD0021-${ver}-universal.dmg`);
if (!fs.existsSync(dmg)) {
  const found = fs.existsSync(path.resolve('dist', 'mac'))
    ? fs.readdirSync(path.resolve('dist', 'mac')).filter((f) => f.endsWith('.dmg'))
    : [];
  throw new Error(`expected ${dmg}; found: ${found.join(', ') || 'none'}`);
}
const mb = (fs.statSync(dmg).size / 1048576).toFixed(1);
console.log(`done: ${dmg} (${mb} MB)`);
