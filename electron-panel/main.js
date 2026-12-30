// WD0021 panel — Electron host. Opens the local panel (http://127.0.0.1:8021)
// in a frameless window with the ELITE skin; starts the WD0021 server itself
// when the panel is not running yet.
// Packaged macOS app: the server and ffmpeg live in Contents/Resources.
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const APP_DIR = __dirname;
const ROOT = path.dirname(APP_DIR);
const PORT = Number(process.env.PORT || 8021);
const URL = `http://127.0.0.1:${PORT}/`;

let win = null;
let serverProc = null;

function panelUp() {
  return fetch(`${URL}api/state`, { signal: AbortSignal.timeout(1200) })
    .then((r) => r.ok)
    .catch(() => false);
}

function packagedServer() {
  const resources = process.resourcesPath;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const server = path.join(resources, 'server', `wd0021-server-${arch}`);
  const ffmpeg = path.join(resources, 'bin', `ffmpeg-${arch}`);
  const dataDir = path.join(app.getPath('userData'), 'data');
  const soundsDir = path.join(app.getPath('userData'), 'sounds');
  for (const dir of [dataDir, soundsDir]) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  }
  const env = {
    ...process.env,
    PORT: String(PORT),
    WD0021_HOST: '127.0.0.1',
    WD0021_OPEN: '0',
    WD0021_DATA_DIR: dataDir,
    WD0021_SOUNDS_DIR: soundsDir,
  };
  if (fs.existsSync(ffmpeg)) {
    try { fs.chmodSync(ffmpeg, 0o755); } catch {}
    env.WD0021_FFMPEG = ffmpeg;
  }
  return { cmd: server, args: [], cwd: resources, env };
}

async function ensureServer() {
  if (await panelUp()) return true;

  const candidates = [];
  if (app.isPackaged) {
    const s = packagedServer();
    if (fs.existsSync(s.cmd)) {
      try { fs.chmodSync(s.cmd, 0o755); } catch {}
      candidates.push(s);
    }
  } else {
    const nodeServer = path.join(ROOT, 'server.js');
    if (fs.existsSync(nodeServer)) {
      candidates.push({ cmd: 'node', args: [nodeServer], cwd: ROOT, env: { ...process.env, PORT: String(PORT) } });
    }
    const exe = path.join(ROOT, 'dist', process.platform === 'win32' ? 'wd0021-server.exe' : 'wd0021-server');
    if (fs.existsSync(exe)) candidates.push({ cmd: exe, args: [], cwd: ROOT, env: { ...process.env, PORT: String(PORT) } });
  }

  for (const c of candidates) {
    try {
      serverProc = spawn(c.cmd, c.args, {
        cwd: c.cwd,
        stdio: 'ignore',
        windowsHide: true,
        env: c.env || { ...process.env, PORT: String(PORT) },
      });
      serverProc.on('error', () => {});
    } catch {
      continue;
    }
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await panelUp()) return true;
      if (serverProc && serverProc.exitCode !== null) break;
    }
  }
  return false;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1100,
    minHeight: 700,
    frame: false,
    backgroundColor: '#05030a',
    title: 'WD0021',
    show: false,
    webPreferences: {
      preload: path.join(APP_DIR, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.loadURL(URL);
  win.on('closed', () => { win = null; });
}

ipcMain.on('wd:minimize', (e) => BrowserWindow.fromWebContents(e.sender)?.minimize());
ipcMain.on('wd:toggleMaximize', (e) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return;
  if (w.isMaximized()) w.unmaximize();
  else w.maximize();
});
ipcMain.on('wd:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close());

function stopServer() {
  if (serverProc && !serverProc.killed) {
    try { serverProc.kill(); } catch {}
  }
  serverProc = null;
}

app.whenReady().then(async () => {
  const ok = await ensureServer();
  if (!ok) {
    dialog.showErrorBox(
      'WD0021 could not start',
      `The panel server did not start.\nCheck that ${URL} is not used by another program and try again.`,
    );
    app.quit();
    return;
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => stopServer());
app.on('window-all-closed', () => {
  stopServer();
  app.quit();
});
