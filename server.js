import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { exec, spawn } from 'node:child_process';
import express from 'express';
import { WebSocketServer } from 'ws';
import { Manager, findSound } from './src/manager.js';
import { executeCommand, parseCommand } from './src/commands.js';
import { paths, store } from './src/store.js';
import { LOUDNESS_MODES } from './src/loudness.js';
import { applyElitePatch } from './src/elite.js';
import { parseApoConfig, summarizeApo } from './src/apo.js';
import { normalizeCaptchaSettings } from './src/captcha.js';
import { QrLogins, createMockQrAuth, setQrFactory } from './src/qrlogin.js';
import checkCodec from './src/codec.cjs';
import { warmDecoders } from './src/formats.js';
import { warmPlayer } from './src/warmup.js';

if (process.env.WD0021_SELFTEST === '1') {
  console.log(JSON.stringify(checkCodec(), null, 1));
  console.log(`packaged: ${Boolean(process.pkg)}, node ${process.versions.node}`);
  process.exit(0);
}

const PORT = Number(process.env.PORT || 8021);
const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const manager = new Manager();
for (const event of store.consumeRecovery()) {
  const where = event.kind === 'recovered' ? `restored from ${event.source}` : event.kind === 'corrupt' ? 'was corrupt' : 'was reset';
  manager.pushLog(null, event.kind === 'recovered' ? 'info' : 'error', `Save recovery: ${event.file} ${where}.`);
}
// Automatic startup snapshot: a free undo point every launch once there is data.
if (manager.accounts.size > 0) {
  try {
    store.createSnapshot('auto · startup');
  } catch {}
}
const qrLogins = new QrLogins({ manager });
// Warm the Opus encoder once at startup so the first Play from the panel starts
// in milliseconds instead of half a second. The WASM decoders are warmed right
// before the port opens (see server.listen below).
warmPlayer();

// Tests and demo mode: a QR session that finishes on its own, no phone needed.
if (process.env.WD0021_QR_MOCK === '1') {
  setQrFactory(() =>
    createMockQrAuth({
      token: `mock-qr-token-${Date.now()}`,
      scanAfter: Number(process.env.WD0021_QR_SCAN_MS || 120),
      finishAfter: Number(process.env.WD0021_QR_FINISH_MS || 400),
      captcha: process.env.WD0021_QR_MOCK_CAPTCHA === '1',
    }),
  );
}

app.use(express.json({ limit: '32mb' }));

// Small built-in gzip cache: no extra package, and text assets go out much smaller.
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const gzipCache = new Map();

app.use((req, res, next) => {
  if (req.method !== 'GET' || !String(req.headers['accept-encoding'] || '').includes('gzip')) return next();
  const clean = req.path === '/' ? 'index.html' : req.path.replace(/^\/+/, '');
  const ext = path.extname(clean).toLowerCase();
  if (!TYPES[ext]) return next();
  const file = path.join(paths.publicDir, clean);
  if (!file.startsWith(paths.publicDir)) return next();
  let body = gzipCache.get(file);
  if (!body) {
    try {
      if (!fs.statSync(file).isFile()) return next();
      body = zlib.gzipSync(fs.readFileSync(file), { level: 9 });
    } catch {
      return next();
    }
    gzipCache.set(file, body);
  }
  res.setHeader('Content-Type', TYPES[ext]);
  res.setHeader('Content-Encoding', 'gzip');
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : 'public, max-age=3600');
  res.end(body);
});

app.use(
  express.static(paths.publicDir, {
    extensions: ['html'],
    setHeaders: (res, file) => {
      if (/\.(jpg|jpeg|png|webp|woff2)$/i.test(file)) res.setHeader('Cache-Control', 'public, max-age=86400');
    },
  }),
);

const send = (socket, type, payload) => {
  if (socket.readyState === 1) socket.send(JSON.stringify({ type, payload }));
};

const broadcast = (type, payload) => {
  for (const socket of wss.clients) send(socket, type, payload);
};

manager.on('update', snapshot => broadcast('state', snapshot));
manager.on('log', entry => broadcast('log', entry));
manager.on('captcha', payload => broadcast('captcha', payload));

wss.on('connection', socket => {
  socket.micAccountId = null;
  send(socket, 'state', manager.snapshot());
  socket.on('message', (raw, isBinary) => {
    if (isBinary) {
      if (socket.micAccountId) manager.pushLiveMic(socket.micAccountId, raw);
      return;
    }
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg) return;
    if (msg.type === 'client-log') {
      const text = String(msg.message || '').slice(0, 400);
      if (text) manager.pushLog(msg.accountId || null, 'error', `Panel: ${text}`);
      return;
    }
    if (msg.type !== 'mic-start' && msg.type !== 'mic-stop') return;
    if (msg.type === 'mic-start') {
      const accountId = String(msg.accountId || '');
      if (!accountId) {
        send(socket, 'mic', { ok: false, error: 'No account selected.' });
        return;
      }
      const previous = socket.micAccountId;
      if (previous && previous !== accountId) {
        socket.micAccountId = null;
        try {
          manager.stopLiveMic(previous);
        } catch {}
      }
      socket.micAccountId = accountId;
      manager
        .startLiveMic(accountId)
        .then(() => {
          if (socket.micAccountId !== accountId) return;
          send(socket, 'mic', { ok: true, accountId });
        })
        .catch(err => {
          if (socket.micAccountId === accountId) socket.micAccountId = null;
          const message = err.message || String(err);
          try {
            manager.pushLog(accountId, 'error', `Live mic failed: ${message}`);
          } catch {}
          send(socket, 'mic', { ok: false, error: message });
        });
      return;
    }
    const accountId = socket.micAccountId || String(msg.accountId || '');
    socket.micAccountId = null;
    if (accountId) manager.stopLiveMic(accountId);
    send(socket, 'mic', { ok: true, stopped: true });
  });
  socket.on('close', () => {
    const accountId = socket.micAccountId;
    socket.micAccountId = null;
    if (accountId) manager.stopLiveMic(accountId);
  });
});

const route = handler => async (req, res) => {
  try {
    await handler(req, res);
  } catch (err) {
    if (res.headersSent) return res.end();
    res.status(400).json({ error: err.message || String(err) });
  }
};

app.get('/api/state', route((req, res) => res.json(manager.snapshot())));

app.post(
  '/api/accounts',
  route((req, res) => {
    const account = manager.addAccount(req.body || {});
    res.json({ account });
    if (account.autoLogin) manager.start(account.id).catch(() => {});
  }),
);

app.patch(
  '/api/accounts/:id',
  route((req, res) => res.json({ account: manager.updateAccount(req.params.id, req.body || {}) })),
);

app.delete(
  '/api/accounts/:id',
  route(async (req, res) => {
    await manager.removeAccount(req.params.id);
    res.json({ ok: true });
  }),
);

app.get(
  '/api/accounts/:id/meter',
  route((req, res) => {
    const account = manager.accounts.get(req.params.id);
    if (!account) throw new Error('Account not found.');
    res.json({ meter: account.meter || null, playing: account.voice?.playing || false });
  }),
);

app.get(
  '/api/accounts/:id/channels',
  route((req, res) => {
    const account = manager.accounts.get(req.params.id);
    if (!account?.client) throw new Error('Account is not online.');
    const channels = [];
    for (const guild of account.client.guilds.cache.values()) {
      for (const channel of guild.channels.cache.values()) {
        if (channel.type === 'GUILD_VOICE' || channel.type === 'GUILD_STAGE_VOICE') {
          channels.push({
            id: channel.id,
            name: channel.name,
            guild: guild.name,
            members: channel.members?.size ?? 0,
          });
        }
      }
    }
    channels.sort((a, b) => a.guild.localeCompare(b.guild) || a.name.localeCompare(b.name));
    res.json({ channels });
  }),
);

app.post(
  '/api/accounts/:id/login',
  route(async (req, res) => {
    manager.start(req.params.id).catch(() => {});
    res.json({ ok: true });
  }),
);

app.post(
  '/api/accounts/:id/logout',
  route(async (req, res) => {
    await manager.stop(req.params.id);
    res.json({ ok: true });
  }),
);

app.post(
  '/api/accounts/:id/action',
  route(async (req, res) => {
    const result = await manager.act(req.params.id, req.body || {});
    res.json(result);
  }),
);

// Edit the account's Discord profile (display name, bio, pronouns, accent, avatar, banner, username).
app.post(
  '/api/accounts/:id/profile',
  route(async (req, res) => {
    const account = manager.accounts.get(req.params.id);
    const result = await manager.updateProfile(account, req.body || {});
    res.json(result);
  }),
);

// Join a server from an invite link on every online account.
app.post(
  '/api/join/all',
  route(async (req, res) => res.json(await manager.joinServerAll((req.body || {}).invite))),
);

// Fake camera on all online accounts at once.
app.post(
  '/api/camera/all',
  route(async (req, res) => res.json(await manager.cameraAll((req.body || {}).on !== false))),
);

// Discord presence (status + activity) for one account or all online accounts.
app.post(
  '/api/accounts/:id/presence',
  route(async (req, res) => {
    const account = manager.accounts.get(req.params.id);
    res.json(await manager.updatePresence(account, req.body || {}));
  }),
);

app.post(
  '/api/presence/all',
  route(async (req, res) => res.json(await manager.updatePresenceAll(req.body || {}))),
);

// Saved playlists.
app.get('/api/playlists', route((req, res) => res.json({ playlists: manager.listPlaylists() })));

app.post(
  '/api/playlists',
  route((req, res) => res.json(manager.savePlaylist(req.body || {}))),
);

app.delete(
  '/api/playlists/:id',
  route((req, res) => res.json(manager.deletePlaylist(req.params.id))),
);

app.post(
  '/api/playlists/:id/play-all',
  route(async (req, res) => res.json(await manager.playPlaylistAll(req.params.id))),
);

app.post(
  '/api/command',
  route(async (req, res) => {
    const { command, target } = req.body || {};
    const ids = target && target !== 'all' ? [target] : 'all';
    const result = await executeCommand(manager, ids, command, { source: 'panel' });
    res.json(result);
  }),
);

app.get('/api/sounds', route((req, res) => res.json({ sounds: manager.snapshot().sounds })));

const SOUND_MAX = 25 * 1024 * 1024;
const soundExt = mime => {
  const type = String(mime).toLowerCase();
  if (type.includes('wav')) return '.wav';
  if (type.includes('flac')) return '.flac';
  if (type.includes('ogg')) return '.ogg';
  if (type.includes('opus')) return '.opus';
  if (type.includes('webm')) return '.webm';
  if (type.includes('mp4') || type.includes('m4a')) return '.m4a';
  if (type.includes('aac')) return '.aac';
  return '.mp3';
};

app.post(
  '/api/sounds',
  // The panel sends the file itself, so a big sound is not blown up by base64.
  express.raw({ type: ['audio/*', 'application/octet-stream', 'video/mp4', 'video/webm'], limit: SOUND_MAX }),
  route((req, res) => {
    let name = '';
    let mime = 'audio/mpeg';
    let buffer;
    if (Buffer.isBuffer(req.body)) {
      name = String(req.query.name || `sound_${Date.now()}`);
      mime = String(req.headers['content-type'] || 'audio/mpeg');
      buffer = req.body;
    } else {
      const { name: bodyName, data } = req.body || {};
      if (!data || typeof data !== 'string') throw new Error('No audio data.');
      const match = /^data:([^;]+);base64,(.+)$/.exec(data);
      const base64 = match ? match[2] : data;
      mime = match ? match[1] : 'audio/mpeg';
      name = String(bodyName || `sound_${Date.now()}`);
      buffer = Buffer.from(base64, 'base64');
    }
    if (!buffer || !buffer.length) throw new Error('No audio data.');
    if (buffer.length > SOUND_MAX) throw new Error('File is too big (max 25 MB).');
    const ext = soundExt(mime);
    const safe = name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim() || `sound_${Date.now()}`;
    fs.writeFileSync(path.join(paths.soundsDir, `${safe}${ext}`), buffer);
    manager.pushLog(null, 'info', `Sound "${safe}" added.`);
    manager.emitUpdate();
    res.json({ ok: true, name: safe });
  }),
);

app.delete(
  '/api/sounds/:name',
  route(async (req, res) => {
    const sound = findSound(req.params.name);
    if (!sound) throw new Error('Sound not found.');
    // Windows locks a file that is still playing, so stop it on every account first.
    for (const account of manager.accounts.values()) {
      if (account.loop?.name === sound.name || account.voice?.playing === sound.name) {
        await manager.act(account.id, { type: 'stop' }).catch(() => {});
      }
    }
    const file = path.join(paths.soundsDir, sound.file);
    let lastError = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        fs.unlinkSync(file);
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }
    if (lastError) {
      throw new Error(
        `Could not delete "${sound.name}": file is still in use. Stop the sound and try again.`,
      );
    }
    manager.pushLog(null, 'info', `Sound "${sound.name}" deleted.`);
    manager.prunePlaylists(sound.name);
    // Do not keep pointing the play command at a file that is gone.
    if (manager.settings.customSound === sound.name) {
      manager.settings = { ...manager.settings, customSound: '' };
      store.saveSettings(manager.settings);
    }
    manager.emitUpdate();
    res.json({ ok: true });
  }),
);

/* ---------------------------------------------------------- QR code login */

app.post(
  '/api/qr/start',
  route(async (req, res) => res.json(await qrLogins.start(req.body || {}))),
);

app.get(
  '/api/qr/:id',
  route((req, res) => {
    const session = qrLogins.get(req.params.id);
    if (!session) throw new Error('That QR login is not running any more.');
    qrLogins.sweep();
    res.json(session.view());
  }),
);

app.post(
  '/api/qr/:id/captcha',
  route((req, res) => {
    const session = qrLogins.get(req.params.id);
    if (!session) throw new Error('That QR login is not running any more.');
    const key = String((req.body || {}).key || '').trim();
    if (!key) throw new Error('No captcha answer was sent.');
    session.solveCaptcha(key);
    res.json(session.view());
  }),
);

app.get('/api/qr/:id/qr.svg', (req, res) => {
  const session = qrLogins.get(req.params.id);
  if (!session?.svg) return res.status(404).end();
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'no-store');
  res.end(session.svg);
});

app.delete(
  '/api/qr/:id',
  route((req, res) => res.json({ ok: qrLogins.cancel(req.params.id) })),
);

app.get('/api/settings', route((req, res) => res.json(manager.settings)));

app.patch(
  '/api/settings',
  route((req, res) => {
    const body = req.body || {};
    const next = { ...manager.settings };
    if (typeof body.prefix === 'string' && body.prefix.trim()) next.prefix = body.prefix.trim();
    if (Array.isArray(body.owners)) next.owners = body.owners.map(String).map(s => s.trim()).filter(Boolean);
    if (typeof body.controlChannelId === 'string') next.controlChannelId = body.controlChannelId.trim();
    if (typeof body.background === 'number') next.background = body.background;
    if (typeof body.volume === 'number') next.volume = Math.min(2, Math.max(0, body.volume));
    if (typeof body.loudness === 'string' && LOUDNESS_MODES.includes(body.loudness.toLowerCase())) {
      next.loudness = body.loudness.toLowerCase();
    }
    // The sound the "play" command uses. Empty means: no custom sound set.
    if (typeof body.customSound === 'string') {
      const wanted = body.customSound.trim();
      next.customSound = wanted && findSound(wanted) ? findSound(wanted).name : '';
    }
    if (typeof body.autoFriendOwner === 'boolean') next.autoFriendOwner = body.autoFriendOwner;
    if (typeof body.ownerFriendId === 'string') {
      next.ownerFriendId = body.ownerFriendId.trim().replace(/[^0-9]/g, '');
    }
    if (Array.isArray(body.autoJoinInvites)) {
      next.autoJoinInvites = body.autoJoinInvites
        .map(value => String(value || '').trim())
        .filter(Boolean)
        .slice(0, 30);
    }
    // Elite DSP settings: validate before saving anything, so a bad preset leaves the
    // rest of the settings untouched.
    const elitePatch = body.elite && typeof body.elite === 'object' && !Array.isArray(body.elite) ? body.elite : null;
    if (elitePatch) applyElitePatch(next.elite, elitePatch);
    if (body.captcha && typeof body.captcha === 'object' && !Array.isArray(body.captcha)) {
      next.captcha = normalizeCaptchaSettings(body.captcha, next.captcha);
    }
    manager.settings = next;
    store.saveSettings(next);
    if (elitePatch) manager.setElite(elitePatch, { log: false });
    else manager.emitUpdate();
    res.json(manager.settings);
  }),
);

/* ---------------------------------------------------------- captcha solver */

app.post(
  '/api/captcha/:id',
  route((req, res) => {
    const key = String((req.body || {}).key || '').trim();
    if (!key) throw new Error('The captcha answer is empty.');
    res.json(manager.captcha.resolve(req.params.id, key));
  }),
);

app.post(
  '/api/captcha/:id/cancel',
  route((req, res) => res.json(manager.captcha.cancel(req.params.id, 'Captcha was cancelled in the panel.', { allForAccount: true }))),
);

app.get(
  '/api/captcha/pending',
  route((req, res) => res.json({ pending: manager.captcha.publicPending() })),
);

// Open the panel in a normal Chrome window so the hCaptcha runs in a real browser.
// The pending captcha is kept on the server, so the new tab shows the same popup.
app.post(
  '/api/captcha/:id/browser',
  route((req, res) => {
    const item = manager.captcha.publicPending().find(p => p.id === req.params.id);
    if (!item) throw new Error('This captcha is no longer waiting for an answer.');
    const url = `http://localhost:${PORT}/?captcha=${encodeURIComponent(item.id)}`;
    const browser = openInChrome(url);
    manager.pushLog(item.accountId, 'info', `Opened ${url} in ${browser} to solve the captcha.`);
    res.json({ ok: true, url, browser });
  }),
);

/* ------------------------------------------------------------ save system */

app.get(
  '/api/save/info',
  route((req, res) => {
    res.json({
      ...store.info(),
      backups: {
        'accounts.json': store.listBackups('accounts.json'),
        'settings.json': store.listBackups('settings.json'),
        'playlists.json': store.listBackups('playlists.json'),
      },
      snapshotList: store.listSnapshots(),
    });
  }),
);

app.post(
  '/api/save/backups/restore',
  route((req, res) => {
    const body = req.body || {};
    const result = store.restoreBackup(body.file, body.backup);
    manager.reloadFromDisk();
    manager.pushLog(null, 'info', `Save backup restored for ${result.file} (${result.restoredFrom}).`);
    res.json({ ...result, state: manager.snapshot() });
  }),
);

app.get('/api/save/snapshots', route((req, res) => res.json({ snapshots: store.listSnapshots() })));

app.post(
  '/api/save/snapshots',
  route((req, res) => {
    const snapshot = store.createSnapshot((req.body || {}).label);
    manager.pushLog(null, 'info', `Save snapshot created${snapshot.label ? ` "${snapshot.label}"` : ''}.`);
    res.json({ snapshot, snapshots: store.listSnapshots() });
  }),
);

app.post(
  '/api/save/snapshots/:id/restore',
  route((req, res) => {
    const result = store.restoreSnapshot(req.params.id);
    manager.reloadFromDisk();
    manager.pushLog(null, 'info', `Save snapshot restored (${result.restored.join(', ')}).`);
    res.json({ ...result, state: manager.snapshot() });
  }),
);

app.delete(
  '/api/save/snapshots/:id',
  route((req, res) => res.json(store.deleteSnapshot(req.params.id))),
);

app.post(
  '/api/save/export',
  route((req, res) => {
    const body = req.body || {};
    const data = store.exportBackup({
      includeTokens: Boolean(body.includeTokens),
      passphrase: body.passphrase || '',
      label: body.label || '',
    });
    const fileName = `wd0021-backup-${new Date().toISOString().slice(0, 10)}.json`;
    res.json({ ok: true, fileName, encrypted: Boolean(body.passphrase), includesTokens: Boolean(body.includeTokens), data });
  }),
);

app.post(
  '/api/save/import',
  route((req, res) => {
    const body = req.body || {};
    if (!body.data) throw new Error('No backup data was sent.');
    const summary = store.importBackup(body.data, { passphrase: body.passphrase || '', mode: body.mode || 'merge' });
    manager.reloadFromDisk();
    manager.pushLog(
      null,
      'info',
      `Save backup imported (${summary.mode}): ${summary.accounts.added} account(s) added, ${summary.accounts.updated} updated.`,
    );
    res.json({ ...summary, state: manager.snapshot() });
  }),
);

app.post(
  '/api/elite/undo',
  route((req, res) => res.json({ elite: manager.undoElite(), settings: manager.settings })),
);

// Equalizer APO / Peace config import. Text comes from the panel's file picker, or
// `auto` reads the standard Equalizer APO config path when it exists. The bands
// run in our own DSP chain, so nothing is installed or registered on the system.
const APO_AUTO_PATHS = [
  'C:/Program Files/EqualizerAPO/config/config.txt',
  'C:/Program Files (x86)/EqualizerAPO/config/config.txt',
];

function readApoInclude(dir) {
  return inc => {
    const target = path.resolve(dir, inc);
    const rel = path.relative(dir, target);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    if (!/\.(txt|apo|peace|eq)$/i.test(target)) return null;
    try {
      const st = fs.statSync(target);
      if (!st.isFile() || st.size > 1024 * 1024) return null;
      return fs.readFileSync(target, 'utf8');
    } catch {
      return null;
    }
  };
}

app.post(
  '/api/elite/apo',
  route((req, res) => {
    const body = req.body || {};
    let text = typeof body.text === 'string' ? body.text : '';
    let name = typeof body.name === 'string' && body.name.trim() ? path.basename(body.name.trim()) : 'APO config';
    let dir = null;
    if (body.auto === true) {
      const found = APO_AUTO_PATHS.find(p => {
        try {
          return fs.existsSync(p) && fs.statSync(p).isFile();
        } catch {
          return false;
        }
      });
      if (!found) {
        res.status(404).json({ error: 'No Equalizer APO config found in the standard install path. Use Import APO config and pick your config.txt.' });
        return;
      }
      const st = fs.statSync(found);
      if (st.size > 1024 * 1024) {
        res.status(400).json({ error: 'APO config is larger than 1 MB.' });
        return;
      }
      text = fs.readFileSync(found, 'utf8');
      name = path.basename(found);
      dir = path.dirname(found);
    } else if (!text.trim()) {
      res.status(400).json({ error: 'Choose an APO config file (or use Auto-detect APO).' });
      return;
    } else if (text.length > 1024 * 1024) {
      res.status(400).json({ error: 'APO config is larger than 1 MB.' });
      return;
    }
    const parsed = parseApoConfig(text, { name, readInclude: dir ? readApoInclude(dir) : undefined });
    const summary = summarizeApo(parsed, name);
    const patch = {
      eqOn: summary.bands.length > 0,
      eqBands: summary.bands,
      preampDb: summary.preampDb,
      eqPreset: `APO · ${name}`,
    };
    const elite = manager.setElite(patch);
    res.json({
      ok: true,
      name,
      preampDb: summary.preampDb,
      bands: summary.bands.length,
      warnings: summary.warnings,
      stats: summary.stats,
      elite,
    });
  }),
);

app.post(
  '/api/play-all',
  route(async (req, res) => {
    const body = req.body || {};
    res.json(await manager.playOnAll(body.name, { loop: Boolean(body.loop), channelId: body.channelId }));
  }),
);

app.post(
  '/api/stop-all',
  route((req, res) => res.json(manager.stopAllAudio())),
);

app.post(
  '/api/command/preview',
  route((req, res) => res.json(parseCommand((req.body || {}).command))),
);

// A body that is too big must still answer as JSON, or the panel only says "Failed to fetch".
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const tooBig = err?.type === 'entity.too.large' || err?.status === 413;
  res
    .status(tooBig ? 413 : 400)
    .json({ error: tooBig ? 'The sound is too big (max 25 MB).' : err?.message || 'The request failed.' });
});

/** Open a URL in the platform's default browser (or Chrome when present). */
function openUrl(url) {
  if (process.platform === 'win32') {
    exec(`start "" "${url}"`, () => {});
    return;
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref?.();
}

/** Open a URL in Chrome. Falls back to the default browser when Chrome is not found. */
function openInChrome(url) {
  const candidates = process.platform === 'win32'
    ? [
      process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const chrome = candidates.filter(Boolean).find(file => {
    try {
      return fs.existsSync(file);
    } catch {
      return false;
    }
  });
  if (chrome) {
    const child = spawn(chrome, [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref?.();
    return 'Chrome';
  }
  openUrl(url);
  return 'the default browser';
}

app.get('/health', (req, res) =>
  res.json({
    ok: true,
    accounts: manager.accounts.size,
    uptimeSec: Math.round(process.uptime()),
    memoryMB: Math.round(process.memoryUsage().rss / 1048576),
    node: process.versions.node,
    packaged: paths.packaged,
  }),
);

// Loopback by default: the panel can add accounts and play audio, so it must not be reachable
// from the rest of the network. Set WD0021_HOST=0.0.0.0 to open it to your LAN on purpose.
const HOST = process.env.WD0021_HOST || '127.0.0.1';

// Wait for the decoder warm-up (about 0.2 s) before opening the port so the
// panel cannot send a Play before the WASM decoders are ready.
Promise.resolve(warmDecoders())
  .catch(() => {})
  .finally(() => {
    server.listen(PORT, HOST, () => {
      manager.pushLog(null, 'info', `WD0021 panel running at http://localhost:${PORT}`);
      console.log(`WD0021 panel: http://localhost:${PORT} (bound to ${HOST})`);
      manager.startAll().catch(() => {});
      if (process.env.WD0021_OPEN === '1' || (paths.packaged && process.env.WD0021_OPEN !== '0')) {
        openUrl(`http://localhost:${PORT}`);
      }
    });
  });

const shutdown = async () => {
  console.log('Shutting down...');
  qrLogins.closeAll();
  try {
    manager.captcha.cancelAll();
  } catch {}
  await manager.stopAll().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
