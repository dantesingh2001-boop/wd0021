// Build dist/wd0021-server.exe: the node panel as one file (no window of its own).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const run = cmd => execSync(cmd, { stdio: 'inherit', cwd: process.cwd() });

fs.mkdirSync('build', { recursive: true });
fs.mkdirSync('dist', { recursive: true });

console.log('0/2 patch captcha headers + gateway identity + video DAVE ...');
run('node tools/patch-captcha.mjs');
run('node tools/patch-identity.mjs');
run('node tools/patch-video.mjs');

console.log('1/2 bundle the app ...');
run('npx esbuild server.js --bundle --platform=node --format=cjs --outfile=build/app.cjs --external:@discordjs/opus --external:@snazzah/davey');

console.log('2/2 pack the server .exe ...');
run('npx pkg . --targets node22-win-x64 --compress Brotli --output dist/wd0021-server.exe');

const size = fs.statSync('dist/wd0021-server.exe').size;
console.log(`done: ${path.resolve('dist/wd0021-server.exe')} (${(size / 1048576).toFixed(1)} MB)`);
