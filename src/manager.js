import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import pkg from 'discord.js-selfbot-youtsuho-v13';
import { paths, store, maskToken, readDataJson, writeDataJson } from './store.js';
import { createMockClient } from './mockClient.js';
import { wavPcmStream } from './wav.js';
import { mp3PcmStream } from './mp3.js';
import { wasmPcmStream } from './formats.js';
import { LOUDNESS_MODES, loudnessActive, loudnessTransform } from './loudness.js';
import { applyElitePatch, describeElite, normalizeElite } from './elite.js';
import { eliteTransform } from './elite-dsp.js';
import { CaptchaService, captchaHelpText, describeCaptchaFields, isCaptchaError, normalizeCaptchaSettings } from './captcha.js';
import { normalizeIdentity, identityClientOptions, describeIdentity } from './identity.js';

/* ---------------------------------------------------------- loudness stage */

export const defaultLoudness = 'studio';

export const PRESENCE_STATUSES = ['online', 'idle', 'dnd', 'invisible'];
export const PRESENCE_ACTIVITY_TYPES = {
  playing: 0,
  streaming: 1,
  listening: 2,
  watching: 3,
  competing: 5,
};

/** Clean a persisted presence object: { status, activityType, activityText }. */
export function normalizePresence(input = {}, base = {}) {
  const status = PRESENCE_STATUSES.includes(input.status)
    ? input.status
    : (PRESENCE_STATUSES.includes(base.status) ? base.status : 'online');
  let activityType = String(input.activityType ?? base.activityType ?? '').toLowerCase().trim();
  if (activityType && !(activityType in PRESENCE_ACTIVITY_TYPES)) activityType = '';
  const activityText = String(input.activityText ?? base.activityText ?? '').trim().slice(0, 128);
  return { status, activityType, activityText };
}

/**
 * Turn a raw Discord auth failure into clear, actionable text. Discord answers
 * 401 / "Invalid token" when a token was revoked, or when it was used with a
 * different client identity than the one that created it (browser/desktop).
 */
export function authErrorText(err, context = 'This action') {
  const raw = String(err?.message || err || '');
  if (/invalid token|401|unauthorized/i.test(raw)) {
    const prefix = context ? `${context}: ` : '';
    return `${prefix}Discord rejected this account's token (${raw}). Log in again with the Discord window or the QR code; a pasted token can be tied to a different client.`;
  }
  return '';
}

/** Build the Discord presence payload for a normalised presence object. */
export function presencePayload(presence) {
  const p = normalizePresence(presence || {});
  const activities = [];
  if (p.activityType && p.activityText) {
    const activity = { name: p.activityText, type: PRESENCE_ACTIVITY_TYPES[p.activityType] };
    if (p.activityType === 'streaming') activity.url = 'https://www.twitch.tv/directory';
    activities.push(activity);
  }
  return { status: p.status, activities, afk: false };
}

/** Extract a Discord invite code from a link or a raw code. */
export function inviteCode(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const url = raw.match(/(?:discord\.gg|discord\.com\/invite|discordapp\.com\/invite)\/([A-Za-z0-9-]{2,64})/i);
  if (url) return url[1];
  const plain = raw.match(/^[A-Za-z0-9-]{2,64}$/);
  return plain ? raw : '';
}

/** Validate and normalise an image data URL for avatar/banner changes. */
export function cleanProfileImage(value, field = 'Image') {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(`${field} must be a PNG, JPG, WebP or GIF image.`);
  const match = /^data:image\/(png|jpe?g|webp|gif);base64,([\s\S]+)$/i.exec(value.trim());
  if (!match) throw new Error(`${field} must be a PNG, JPG, WebP or GIF image.`);
  const b64 = match[2].replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error(`${field} is not a valid image file.`);
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length) throw new Error(`${field} image is empty.`);
  if (bytes.length > 8 * 1024 * 1024) throw new Error(`${field} image is too large (max 8 MB).`);
  const mime = match[1].toLowerCase() === 'jpg' ? 'jpeg' : match[1].toLowerCase();
  return `data:image/${mime};base64,${b64}`;
}

/** Current profile fields exposed by the logged-in client, for the public panel state. */
export function profileUserSnapshot(client) {
  const user = client?.user;
  let banner = null;
  try {
    banner = user?.bannerURL ? user.bannerURL({ size: 600 }) : null;
  } catch {}
  const accent = user?.hexAccentColor
    || (typeof user?.accentColor === 'number'
      ? `#${user.accentColor.toString(16).padStart(6, '0')}`
      : user?.accentColor || '');
  return {
    username: user?.username || '',
    displayName: user?.globalName || '',
    bio: user?.bio || '',
    pronouns: user?.pronouns || '',
    accentColor: accent || '',
    banner: banner || null,
  };
}

/** Pick the loudness mode for a play request: action, then settings, then the default. */
export function loudnessMode(settings = {}, requested) {
  const want = String(requested || settings.loudness || defaultLoudness).toLowerCase();
  return LOUDNESS_MODES.includes(want) ? want : defaultLoudness;
}

/** True when a voice connection can take audio. VoiceStatus.CONNECTED is 0; mocks have no status. */
export function connectionReady(connection) {
  if (!connection) return false;
  return connection.status === undefined || connection.status === 0;
}

/**
 * A connection can still claim CONNECTED while its voice websocket is closed
 * or reconnecting (for example after Discord drops the socket while idle).
 * Audio written to it is then silently lost until the bot leaves and rejoins.
 * Treat that as unhealthy so playback re-joins before starting.
 */
export function connectionHealthy(connection) {
  if (!connectionReady(connection)) return false;
  const socket = connection.sockets?.ws;
  const raw = socket?.ws;
  if (raw && typeof raw.readyState === 'number' && raw.readyState !== 1) return false;
  // When Discord requires DAVE/E2EE, a live session must exist too.
  if (socket && typeof socket.serverDaveVersion === 'number' && socket.serverDaveVersion >= 1 && !socket.daveSession) {
    return false;
  }
  return true;
}

let ffmpegCache;
let ffmpegEnvFile = '';

/**
 * Make a resolved ffmpeg visible to prism-media (fake camera video) and child processes.
 * Prism checks `require('ffmpeg-static')` first, which honours FFMPEG_BIN, then PATH.
 */
export function ensureFfmpegEnv(ffmpeg) {
  if (!ffmpeg) return null;
  process.env.FFMPEG_PATH = ffmpeg;
  process.env.FFMPEG_BIN = ffmpeg;
  if (ffmpegEnvFile === ffmpeg) return ffmpeg;
  const dir = path.dirname(ffmpeg);
  const norm = value => String(value || '').toLowerCase().replace(/[\\/]+$/, '');
  const parts = String(process.env.PATH || process.env.Path || '')
    .split(path.delimiter)
    .filter(Boolean);
  if (!parts.some(part => norm(part) === norm(dir))) {
    process.env.PATH = [dir, ...parts].join(path.delimiter);
  }
  ffmpegEnvFile = ffmpeg;
  return ffmpeg;
}

function ffmpegCandidates() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const list = [];
  const explicit = String(process.env.WD0021_FFMPEG || '').trim().replace(/^"(.*)"$/, '$1');
  if (explicit) list.push(explicit);
  // Project root in dev, and the folder next to the packed server exe.
  list.push(path.join(paths.root, 'node_modules', 'ffmpeg-static', exe));
  list.push(path.join(paths.root, exe));
  // Packaged desktop app: data/ and sounds/ sit next to WD0021.exe, which has ffmpeg.exe beside it.
  try { list.push(path.join(path.dirname(paths.dataDir), exe)); } catch {}
  try { list.push(path.join(path.dirname(paths.soundsDir), exe)); } catch {}
  // Desktop.cs starts the server with cwd = exe folder.
  list.push(path.join(process.cwd(), exe));
  if (process.env.LOCALAPPDATA) list.push(path.join(process.env.LOCALAPPDATA, 'WD0021', 'bin', exe));
  // macOS: the app copies its bundled ffmpeg into Application Support, and
  // Finder-launched apps have a minimal PATH that does not include Homebrew.
  if (process.platform === 'darwin') {
    list.push(path.join(os.homedir(), 'Library', 'Application Support', 'WD0021', 'bin', exe));
    list.push('/opt/homebrew/bin/ffmpeg');
    list.push('/usr/local/bin/ffmpeg');
  }
  return [...new Set(list.filter(Boolean))];
}

function ffmpegWorks(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size < 100 * 1024) return false;
  } catch {
    return false;
  }
  try {
    const probe = spawnSync(file, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 8000 });
    return probe.status === 0;
  } catch {
    return false;
  }
}

/** ffmpeg path for non-WAV sounds and fake camera video, or null. Checked once. */
export function findFfmpeg() {
  if (ffmpegCache !== undefined) return ffmpegCache;
  for (const file of ffmpegCandidates()) {
    if (ffmpegWorks(file)) {
      ffmpegCache = file;
      return ensureFfmpegEnv(file);
    }
  }
  const fallback = process.env.FFMPEG_PATH || 'ffmpeg';
  const probe = spawnSync(fallback, ['-version'], { stdio: 'ignore', windowsHide: true });
  ffmpegCache = probe.status === 0 ? ensureFfmpegEnv(fallback) : null;
  return ffmpegCache;
}

/**
 * Raw 48 kHz stereo PCM for a sound file, already through the loudness stage.
 * Returns null when the file needs a decoder that is not available.
 */
export function pcmSource(file, mode) {
  const wav = wavPcmStream(file);
  if (wav) return loudnessActive(mode) ? wav.pipe(loudnessTransform(mode)) : wav;
  // MP3 needs no ffmpeg: the WASM decoder in src/mp3.js reads it.
  const mp3 = mp3PcmStream(file);
  if (mp3) return loudnessActive(mode) ? mp3.pipe(loudnessTransform(mode)) : mp3;
  // Ogg Vorbis/Opus, FLAC, M4A/AAC, WebM and WAV files in other formats have WASM decoders too.
  const other = wasmPcmStream(file);
  if (other) return loudnessActive(mode) ? other.pipe(loudnessTransform(mode)) : other;
  if (!loudnessActive(mode)) return null;
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) return null;
  const child = spawn(
    ffmpeg,
    ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 's16le', '-ar', '48000', '-ac', '2', '-'],
    { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
  );
  child.on('error', () => {});
  child.stdout.on('error', () => {});
  return child.stdout.pipe(loudnessTransform(mode));
}

const { Client } = pkg;

// Demo/test mode: a fake Discord client, so the panel can be tried without a real account.
let clientFactory = options => new Client(options);

export function setClientFactory(factory) {
  clientFactory = factory;
}

if (process.env.WD0021_MOCK === '1') {
  clientFactory = options => createMockClient(options);
}

const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.opus', '.webm', '.aac']);

export function listSounds() {
  return fs
    .readdirSync(paths.soundsDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && AUDIO_EXT.has(path.extname(entry.name).toLowerCase()))
    .map(entry => {
      try {
        const stat = fs.statSync(path.join(paths.soundsDir, entry.name));
        return {
          name: path.basename(entry.name, path.extname(entry.name)),
          file: entry.name,
          bytes: stat.size,
        };
      } catch {
        return null; // file was deleted while we listed the folder
      }
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function findSound(query) {
  const wanted = String(query || '').trim().toLowerCase();
  if (!wanted) return null;
  const sounds = listSounds();
  return (
    sounds.find(sound => sound.name.toLowerCase() === wanted) ||
    sounds.find(sound => sound.name.toLowerCase().replace(/[^a-z0-9]/g, '') === wanted.replace(/[^a-z0-9]/g, '')) ||
    sounds.find(sound => sound.name.toLowerCase().includes(wanted)) ||
    null
  );
}

/** Runtime-only fields every account starts with (never persisted). */
function freshRuntimeState() {
  return {
    client: null,
    status: 'offline',
    error: '',
    user: null,
    guilds: 0,
    voice: null,
    connection: null,
    playback: null, // active sound/live-mic session
    playIntent: 0, // bumped by every play/stop attempt to cancel stale async starts
    dispatcher: null, // audio dispatcher of the active session
    eliteChain: null,
    pcmStream: null,
    liveMic: null,
    loop: null,
    queue: null,
    meter: null,
    videoDispatcher: null,
    cameraTimer: null,
    cameraIntent: 0,
  };
}

export class Manager extends EventEmitter {
  constructor() {
    super();
    // Voice joins are serialized: ten accounts sending a voice state update
    // at the same moment makes Discord drop the voice-server reply (15 s timeout).
    this.voiceJoinChain = Promise.resolve();
    this.lastVoiceJoinAt = 0;
    // Chat commands like playall/stopall affect every account, so only one
    // account may react to a given command message instead of all of them at once.
    this.globalCommandLocks = new Map();
    this.accounts = new Map();
    this.logs = [];
    this.playbackSeq = 0;
    this.settings = store.loadSettings();
    this.settings.elite = normalizeElite(this.settings.elite);
    this.settings.captcha = normalizeCaptchaSettings(this.settings.captcha);
    this.captcha = new CaptchaService({
      getSettings: () => this.settings.captcha,
      onNote: (accountId, kind, text) => {
        try {
          this.pushLog(accountId, kind, text);
        } catch {}
      },
      onChange: (event, pending, meta) => {
        try {
          this.emit('captcha', { event, pending, meta });
          this.emitUpdate();
        } catch {}
      },
    });
    this.eliteUndo = [];
    this.playlists = this.loadPlaylists();

    for (const row of store.loadAccounts()) {
      this.accounts.set(row.id, {
        ...row,
        identity: normalizeIdentity(row.identity),
        tag: String(row.tag || '').slice(0, 24),
        note: String(row.note || '').slice(0, 500),
        presence: normalizePresence(row.presence || {}),
        ...freshRuntimeState(),
      });
    }
    // Resolve ffmpeg at startup so prism-media (fake camera video) finds the
    // bundled binary inside the packaged app before anything caches a path.
    try {
      findFfmpeg();
    } catch {}
  }

  loadPlaylists() {
    const raw = readDataJson('playlists.json', []);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(p => p && typeof p.name === 'string')
      .map(p => ({
        id: String(p.id || crypto.randomUUID()),
        name: String(p.name).trim().slice(0, 60),
        items: Array.isArray(p.items)
          ? p.items.map(n => findSound(String(n))?.name).filter(Boolean).slice(0, 100)
          : [],
        createdAt: Number(p.createdAt) || Date.now(),
      }))
      .filter(p => p.name && p.items.length)
      .slice(0, 60);
  }

  savePlaylists() {
    writeDataJson('playlists.json', this.playlists);
  }

  /** Reload settings, playlists and accounts from disk (after a restore/import). */
  reloadFromDisk() {
    this.settings = store.loadSettings();
    this.settings.elite = normalizeElite(this.settings.elite);
    this.eliteUndo = [];
    this.playlists = this.loadPlaylists();
    const rows = store.loadAccounts();
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const [id, account] of [...this.accounts]) {
      if (byId.has(id)) continue;
      try {
        this.stop(id).catch(() => {});
      } catch {}
      this.accounts.delete(id);
    }
    for (const row of rows) {
      const existing = this.accounts.get(row.id);
      const base = {
        ...row,
        identity: normalizeIdentity(row.identity),
        tag: String(row.tag || '').slice(0, 24),
        note: String(row.note || '').slice(0, 500),
        presence: normalizePresence(row.presence || {}),
      };
      if (existing) {
        Object.assign(existing, {
          name: base.name,
          token: base.token,
          identity: base.identity,
          autoLogin: base.autoLogin,
          volume: base.volume,
          autoJoin: base.autoJoin,
          lastVoice: base.lastVoice,
          tag: base.tag,
          note: base.note,
          presence: base.presence,
          addedAt: base.addedAt,
        });
      } else {
        this.accounts.set(row.id, {
          ...base,
          ...freshRuntimeState(),
        });
      }
    }
    this.applyEliteToPlaying(this.settings.elite);
    this.pushLog(null, 'info', 'Save data reloaded from disk.');
    this.emitUpdate();
    return this.snapshot();
  }

  /* ---------------------------------------------------------------- state */

  save() {
    store.saveAccounts(
      [...this.accounts.values()].map(({ id, name, token, identity, autoLogin, volume, autoJoin, lastVoice, tag, note, presence, addedAt }) => ({
        id,
        name,
        token,
        identity,
        autoLogin,
        volume,
        autoJoin,
        lastVoice,
        tag,
        note,
        presence,
        addedAt,
      })),
    );
  }

  publicAccount(account) {
    return {
      id: account.id,
      name: account.name,
      autoLogin: account.autoLogin,
      token: maskToken(account.token),
      hasToken: Boolean(account.token),
      status: account.status,
      error: account.error,
      user: account.user,
      guilds: account.guilds,
      voice: account.voice,
      volume: account.volume ?? 1,
      autoJoin: Boolean(account.autoJoin),
      lastVoice: account.lastVoice || null,
      tag: account.tag || '',
      note: account.note || '',
      presence: normalizePresence(account.presence || {}),
      meter: account.meter || null,
      liveMic: Boolean(account.liveMic?.active),
      friendOwner: account.friendOwner || null,
      lastAction: account.lastAction || null,
      queue: this.publicQueue(account.queue),
    };
  }

  publicQueue(queue) {
    if (!queue) return null;
    return {
      items: [...(queue.items || [])],
      index: queue.index ?? -1,
      shuffle: Boolean(queue.shuffle),
      active: Boolean(queue.active),
    };
  }

  /** Change the Elite DSP settings (panel slider or chat command). Returns the new settings. */
  setElite(patch, options = {}) {
    const before = normalizeElite(this.settings.elite);
    const next = applyElitePatch(before, patch);
    if (JSON.stringify(before) === JSON.stringify(next)) return next;
    this.eliteUndo.push(before);
    if (this.eliteUndo.length > 12) this.eliteUndo.shift();
    this.settings = { ...this.settings, elite: next };
    store.saveSettings(this.settings);
    this.applyEliteToPlaying(next);
    if (options.log !== false) {
      const summary = options.label || describeElite(next);
      this.pushLog(null, 'info', `Elite DSP: ${summary}`);
    }
    this.emitUpdate();
    return next;
  }

  /** Undo the last Elite DSP change. */
  undoElite() {
    if (!this.eliteUndo.length) throw new Error('Nothing to undo.');
    const prev = this.eliteUndo.pop();
    this.settings = { ...this.settings, elite: prev };
    store.saveSettings(this.settings);
    this.applyEliteToPlaying(prev);
    this.pushLog(null, 'info', `Elite DSP undone: ${describeElite(prev)}`);
    this.emitUpdate();
    return prev;
  }

  applyEliteToPlaying(config) {
    for (const account of this.accounts.values()) {
      try {
        account.eliteChain?.updateConfig?.(config);
      } catch {}
    }
  }

  snapshot() {
    const memory = process.memoryUsage();
    return {
      accounts: [...this.accounts.values()].map(account => this.publicAccount(account)),
      settings: this.settings,
      sounds: listSounds(),
      playlists: this.playlists,
      captcha: this.captcha.publicPending(),
      logs: this.logs.slice(-150),
      runtime: {
        uptimeSec: Math.round(process.uptime()),
        memoryMB: Math.round(memory.rss / 1048576),
        node: process.versions.node,
      },
    };
  }

  pushLog(accountId, kind, text) {
    const account = accountId ? this.accounts.get(accountId) : null;
    const entry = {
      id: crypto.randomUUID(),
      at: Date.now(),
      accountId: accountId || null,
      account: account ? account.name : 'panel',
      kind,
      text,
    };
    this.logs.push(entry);
    if (this.logs.length > 400) this.logs.shift();
    try {
      const file = path.join(paths.dataDir, 'app.log');
      try {
        if (fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, `${file}.1`);
      } catch {}
      fs.appendFileSync(file, `${new Date(entry.at).toISOString()} [${entry.kind}] ${entry.account}: ${entry.text}\n`);
    } catch {}
    this.emit('log', entry);
  }

  emitUpdate() {
    this.emit('update', this.snapshot());
  }

  /* ------------------------------------------------------------- accounts */

  addAccount({ name, token, identity, autoLogin = true, tag = '', note = '' }) {
    token = String(token || '').trim();
    if (!token) throw new Error('Token is required.');
    const entry = {
      id: crypto.randomUUID(),
      name: String(name || '').trim() || `account ${this.accounts.size + 1}`,
      token,
      identity: normalizeIdentity(identity),
      autoLogin,
      tag: String(tag || '').trim().slice(0, 24),
      note: String(note || '').trim().slice(0, 500),
      presence: normalizePresence({}),
      addedAt: Date.now(),
      ...freshRuntimeState(),
    };
    this.accounts.set(entry.id, entry);
    this.save();
    this.pushLog(entry.id, 'info', 'Account added.');
    this.emitUpdate();
    return this.publicAccount(entry);
  }

  updateAccount(id, patch) {
    const account = this.accounts.get(id);
    if (!account) throw new Error('Account not found.');
    if (typeof patch.name === 'string' && patch.name.trim()) account.name = patch.name.trim();
    if (typeof patch.token === 'string' && patch.token.trim()) account.token = patch.token.trim();
    if (patch.identity !== undefined) account.identity = normalizeIdentity(patch.identity);
    if (typeof patch.autoLogin === 'boolean') account.autoLogin = patch.autoLogin;
    if (typeof patch.autoJoin === 'boolean') account.autoJoin = patch.autoJoin;
    if (typeof patch.volume === 'number' && Number.isFinite(patch.volume)) {
      account.volume = Math.min(2, Math.max(0, patch.volume));
    }
    if (typeof patch.tag === 'string') account.tag = patch.tag.trim().slice(0, 24);
    if (typeof patch.note === 'string') account.note = patch.note.slice(0, 500);
    if (patch.presence && typeof patch.presence === 'object') {
      account.presence = normalizePresence(patch.presence, account.presence || {});
    }
    this.save();
    this.emitUpdate();
    return this.publicAccount(account);
  }

  /** Set the loudness stage used for every panel sound (off | studio | clean | loud | elite). */
  setLoudness(mode) {
    const want = String(mode || '').toLowerCase();
    if (!LOUDNESS_MODES.includes(want)) throw new Error(`Use: loudness ${LOUDNESS_MODES.join(' | ')}`);
    this.settings = { ...this.settings, loudness: want };
    store.saveSettings(this.settings);
    this.pushLog(null, 'info', `Loudness stage set to ${want}.`);
    this.emitUpdate();
    return want;
  }

  async removeAccount(id) {
    const account = this.accounts.get(id);
    if (!account) throw new Error('Account not found.');
    await this.stop(id).catch(() => {});
    this.accounts.delete(id);
    this.save();
    this.pushLog(null, 'info', `Account "${account.name}" removed.`);
    this.emitUpdate();
  }

  /* ---------------------------------------------------------------- login */

  async start(id) {
    const account = this.accounts.get(id);
    if (!account) throw new Error('Account not found.');
    if (account.status === 'online' || account.status === 'connecting') return;
    if (!account.token) throw new Error('This account has no token.');

    account.manualStop = false;
    account.status = 'connecting';
    account.error = '';
    this.emitUpdate();

    // Discord kills a token whose client identity does not match the browser
    // that created it, so REST, the gateway upgrade and IDENTIFY all use the
    // identity captured by the login window for this account.
    const identityOptions = identityClientOptions(account.identity);
    const client = clientFactory({
      checkUpdate: false,
      patchVoice: true,
      autoRedeemNitro: false,
      sync: false,
      messageCaching: 'cached',
      captchaRetryLimit: 5,
      http: identityOptions.http,
      ws: identityOptions.ws,
      captchaSolver: (captcha, userAgent) => this.captcha.solve({
        accountId: id,
        accountName: account.name,
        action: account.captchaAction || 'Discord action',
        captcha,
        userAgent,
      }),
    });
    identityOptions.prune(client);
    account.client = client;
    // The fork's Client constructor spawns a worker pool from a file path; worker
    // threads cannot load scripts from pkg's snapshot, so they exit with code 1.
    // We never use those workers (voice/chat work is on the main thread): stop the
    // pool quietly instead of logging "Worker stopped" on every login.
    try {
      const pool = client._workerManager?.defaultPool;
      for (const w of pool?.workers || []) {
        try {
          w.worker.removeAllListeners('exit');
        } catch {}
      }
      client._workerManager?.destroy?.().catch(() => {});
    } catch {}
    // Ring buffer of voice debug lines (tokens redacted) so a timed-out join can
    // report what Discord actually sent back instead of only "15 seconds".
    client.__accountId = id;
    client.__voiceDebug = [];
    client.on('debug', msg => {
      const text = String(msg || '');
      if (!text.includes('[VOICE')) return;
      client.__voiceDebug.push(text.replace(/Token "[^"]*"/g, 'Token "[redacted]"'));
      if (client.__voiceDebug.length > 40) client.__voiceDebug.shift();
    });

    client.on('ready', () => {
      account.attempt = 0;
      account.status = 'online';
      account.error = '';
      account.user = {
        id: client.user.id,
        username: client.user.username,
        tag: client.user.discriminator && client.user.discriminator !== '0'
          ? `${client.user.username}#${client.user.discriminator}`
          : client.user.username,
        avatar: client.user.displayAvatarURL ? client.user.displayAvatarURL({ size: 128, dynamic: false }) : null,
        ...profileUserSnapshot(client),
      };
      account.guilds = client.guilds.cache.size;
      this.pushLog(id, 'ok', `Logged in as ${account.user.tag} (${describeIdentity(account.identity)}).`);
      this.emitUpdate();
      this.applyStoredPresence(account);
      this.attachVoiceTracking(account);
      if (account.autoJoin && account.lastVoice?.channelId) {
        setTimeout(() => {
          if (account.client !== client || account.voice) return;
          this.act(id, { type: 'join', channelId: account.lastVoice.channelId })
            .then(() => this.pushLog(id, 'voice', 'Auto-joined the last voice channel.'))
            .catch(err => this.pushLog(id, 'error', `Auto-join failed: ${err.message}`));
        }, Number(process.env.WD0021_AUTOJOIN_MS) || 1500);
      }
      this.scheduleOwnerFriend(account, client);
      this.scheduleAutoJoinInvites(account, client);
    });


    // Show which REST call Discord rejected with 401, so a stale token or a
    // mismatched client identity is easy to spot instead of a bare "401".
    let lastAuthLog = 0;
    client.on('apiResponse', (request, response) => {
      try {
        if (response?.status !== 401) return;
        const now = Date.now();
        if (now - lastAuthLog < 15000) return;
        lastAuthLog = now;
        this.pushLog(
          id,
          'error',
          authErrorText(
            `401: Unauthorized on ${request?.method || 'REST'} ${request?.path || ''}`,
            `Discord rejected ${request?.method || 'REST'} ${request?.path || ''}`,
          ),
        );
      } catch {}
    });

    client.on('error', err => {
      this.pushLog(id, 'error', authErrorText(err, 'Discord error') || err.message || String(err));
    });

    // Chat commands never send text. The bot only reacts to the command message:
    // ✅ when it worked, ❌ when it failed (missing sound, missing channel, etc.).
    client.on('messageCreate', message => {
      this.handleChatCommand(account, message).catch(() => {});
    });

    client.on('disconnect', () => {
      if (account.client !== client) return;
      try {
        this.captcha.cancelForAccount(id);
      } catch {}
      clearInterval(account.voiceTimer);
      this.stopCamera(account, client);
      this.stopAudio(account, client);
      account.client = null;
      account.status = 'offline';
      account.voice = null;
      account.connection = null;
      account.queue = null;
      account.user = null;
      this.emitUpdate();
      this.scheduleReconnect(account);
    });

    let loginTimer = null;
    try {
      // Never let one stuck gateway/login block the other accounts.
      const timeoutMs = Math.max(5000, Number(process.env.WD0021_LOGIN_TIMEOUT_MS ?? 30000));
      const timeout = new Promise((_, reject) => {
        loginTimer = setTimeout(() => reject(new Error(`Login timed out after ${Math.round(timeoutMs / 1000)} s.`)), timeoutMs);
        loginTimer.unref?.();
      });
      await Promise.race([client.login(account.token), timeout]);
      clearTimeout(loginTimer);
    } catch (err) {
      clearTimeout(loginTimer);
      account.status = 'error';
      account.error = authErrorText(err, 'Login failed') || String(err.message || err).slice(0, 300);
      account.client = null;
      this.pushLog(id, 'error', `Login failed: ${account.error}`);
      this.emitUpdate();
      Promise.resolve(client.destroy()).catch(() => {});
    }
  }

  attachVoiceTracking(account) {
    const client = account.client;
    if (!client) return;
    const refresh = () => {
      const connection = client.voice?.connection;
      const connected = Boolean(connection && connection.channel && connectionReady(connection));
      // Even when our own voice connection is not ready yet (or the account joined voice from
      // the Discord app), the guild member state tells us which channel the account is in.
      const memberChannel = this.voiceChannelOfMember(client);
      const channel = connected ? connection.channel : memberChannel;
      if (!channel) {
        if (account.voice) {
          if (account.voice.camera) this.stopCamera(account, client);
          account.voice = null;
          this.emitUpdate();
        }
        return;
      }
      if (connected) account.connection = connection;
      // Playing state comes from the live playback session, not connection.dispatcher:
      // the library nulls the dispatcher just before our finish handlers run.
      const session = account.playback;
      const playing = session?.kind === 'live'
        ? 'Live mic'
        : session?.kind === 'sound'
          ? session.sound?.name || false
          : false;
      const next = {
        channelId: channel.id,
        channelName: channel.name,
        guildId: channel.guild?.id || null,
        guildName: channel.guild?.name || null,
        playing: connected ? playing : false,
        selfMuted: account.voice?.selfMuted ?? false,
      };
      if (connected && account.voice?.camera) next.camera = true;
      if (JSON.stringify(next) !== JSON.stringify(account.voice)) {
        account.voice = next;
        this.emitUpdate();
      }
    };
    client.on('voiceStateUpdate', refresh);
    clearInterval(account.voiceTimer);
    account.voiceTimer = setInterval(refresh, 4000);
    account.voiceTimer.unref?.();
  }

  /** The voice channel the account's own member is in, even if this process did not join it. */
  voiceChannelOfMember(client) {
    try {
      const meId = client.user?.id;
      if (!meId) return null;
      for (const guild of client.guilds.cache.values()) {
        const me = guild.members?.cache?.get?.(meId);
        if (me?.voice?.channel) return me.voice.channel;
      }
    } catch {}
    return null;
  }

  waitForVoiceReady(connection, timeoutMs = 17000) {
    if (connectionHealthy(connection)) return Promise.resolve(connection);
    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      const waitMs = Math.max(2000, Number(timeoutMs) || 0);
      const seconds = Math.round(waitMs / 100) / 10;
      const onReady = () => finish(null);
      const onFailed = reason => finish(new Error(reason?.message || String(reason || 'voice failed')));
      const onError = err => finish(new Error(err?.message || String(err)));
      const onDisconnect = () => finish(new Error('Voice connection closed before it was ready.'));
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        connection.removeListener?.('ready', onReady);
        connection.removeListener?.('failed', onFailed);
        connection.removeListener?.('error', onError);
        connection.removeListener?.('disconnect', onDisconnect);
      };
      const finish = err => {
        if (done) return;
        done = true;
        cleanup();
        if (err) reject(err);
        else resolve(connection);
      };
      timer = setTimeout(
        () => finish(new Error(`Voice connection not established within ${seconds} seconds.`)),
        waitMs,
      );
      connection.once?.('ready', onReady);
      connection.once?.('failed', onFailed);
      connection.on?.('error', onError);
      connection.once?.('disconnect', onDisconnect);
    });
  }

  /** Voice channel an account is in right now (or was last known to be in). */
  currentVoiceChannelId(account) {
    if (!account) return null;
    const client = account.client;
    const connection = client?.voice?.connection || account.connection;
    const memberChannel = client ? this.voiceChannelOfMember(client) : null;
    return (
      memberChannel?.id ||
      (connectionHealthy(connection) ? connection?.channel?.id : null) ||
      account.voice?.channelId ||
      connection?.channel?.id ||
      null
    );
  }

  /** True when the connection is attached to the given voice channel. */
  connectionInChannel(connection, channelId) {
    return Boolean(connection && channelId && connection.channel?.id && String(connection.channel.id) === String(channelId));
  }

  /**
   * Pick the voice channel a multi-account action should use: the channel most
   * online accounts are currently in (with an optional explicit override).
   */
  pickTargetChannel(accounts, explicitChannelId) {
    if (explicitChannelId) return String(explicitChannelId);
    const counts = new Map();
    for (const account of accounts || []) {
      const channelId = this.currentVoiceChannelId(account);
      if (!channelId) continue;
      counts.set(channelId, (counts.get(channelId) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  }

  /**
   * Move/join a list of online accounts to one voice channel. Accounts that are
   * already in the channel with a healthy connection are left alone.
   */
  async ensureAccountsInChannel(accounts, channelId) {
    const ready = [];
    const skipped = [];
    await Promise.all((accounts || []).map(async account => {
      const client = account?.client;
      if (!account || !client || account.status !== 'online') {
        if (account) skipped.push({ id: account.id, name: account.name, error: 'Account is offline.' });
        return;
      }
      try {
        const connection = client.voice?.connection;
        const memberChannel = this.voiceChannelOfMember(client);
        const wrongChannel = Boolean(memberChannel && String(memberChannel.id) !== String(channelId));
        const inTarget = this.connectionInChannel(connection, channelId)
          && (!memberChannel || String(memberChannel.id) === String(channelId));
        if (!connectionHealthy(connection) || wrongChannel || !inTarget) {
          await this.act(account.id, { type: 'join', channelId });
        }
        if (account.client !== client || account.status !== 'online') throw new Error('Account went offline.');
        const joined = client.voice?.connection;
        if (!connectionHealthy(joined) || !this.connectionInChannel(joined, channelId)) {
          throw new Error('Not connected to voice.');
        }
        ready.push({ account, client });
      } catch (err) {
        skipped.push({ id: account.id, name: account.name, error: err.message || String(err) });
      }
    }));
    return { ready, skipped };
  }

  /** Destroy a dispatcher safely: it can never emit an unhandled 'error' after this. */
  destroyDispatcher(dispatcher) {
    if (!dispatcher) return;
    try { dispatcher.removeAllListeners?.(); } catch {}
    try { dispatcher.on?.('error', () => {}); } catch {}
    try { dispatcher.destroy?.(); } catch {}
  }

  destroyStream(stream) {
    if (!stream) return;
    try { stream.unpipe?.(); } catch {}
    try { stream.destroy?.(); } catch {}
  }

  /** Clear the active playback session (if it is still the owner) and its resources. */
  finishSession(account, session, options = {}) {
    if (!account || !session) return false;
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    this.destroyStream(session.pcm);
    this.destroyStream(session.chain);
    session.pcm = null;
    session.chain = null;
    session.dispatcher = null;
    if (account.playback !== session) return false;
    session.stopped = true;
    account.playback = null;
    account.loop = null;
    account.dispatcher = null;
    account.meter = null;
    account.liveMic = null;
    account.pcmStream = null;
    account.eliteChain = null;
    if (options.clearQueue && account.queue) account.queue.active = false;
    if (account.voice && options.resetPlaying !== false) account.voice.playing = false;
    return true;
  }

  /** Stop the fake camera (video dispatcher + restart timer) without touching voice audio. */
  stopCamera(account, client = account.client) {
    if (!account) return false;
    account.cameraIntent = (account.cameraIntent || 0) + 1;
    if (account.cameraTimer) {
      clearTimeout(account.cameraTimer);
      account.cameraTimer = null;
    }
    let stopped = false;
    const seen = new Set();
    const connections = [];
    const primary = client?.voice?.connection;
    if (primary) connections.push(primary);
    if (account.connection && !connections.includes(account.connection)) connections.push(account.connection);
    for (const connection of connections) {
      const dispatcher = connection?.videoDispatcher;
      if (dispatcher && !seen.has(dispatcher)) {
        seen.add(dispatcher);
        this.destroyDispatcher(dispatcher);
        stopped = true;
      }
    }
    if (account.videoDispatcher) {
      if (!seen.has(account.videoDispatcher)) {
        this.destroyDispatcher(account.videoDispatcher);
        stopped = true;
      }
    }
    account.videoDispatcher = null;
    if (stopped || account.voice?.camera) {
      // Turn the camera off on the voice socket and the main gateway (op 4
      // self_video: false) so the camera stays off for other members.
      for (const connection of connections) {
        try {
          connection?.setVideoStatus?.(false);
        } catch {}
      }
    }
    if (account.voice) account.voice.camera = false;
    return stopped;
  }

  async waitForMemberLeave(client, previousChannelId, timeoutMs = 1600) {
    const limit = Date.now() + timeoutMs;
    while (Date.now() < limit) {
      const now = this.voiceChannelOfMember(client);
      if (!now || String(now.id) !== String(previousChannelId)) return true;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
  }

  disposeVoiceConnection(client, connection) {
    if (!connection) return;
    try {
      connection.removeAllListeners?.('error');
    } catch {}
    try {
      connection.disconnect();
    } catch {}
    try {
      connection.player?.destroy?.();
    } catch {}
    if (client.voice?.connection === connection) client.voice.connection = null;
  }

  /** Queue voice joins with a gap so accounts are not all joining at the exact same moment. */
  enqueueVoiceJoin(task) {
    // Reserve a start slot (first at once, then one every ~1.1 s) and run the
    // join right away. Slots are spaced from the previous START, not from the
    // previous finish, so a slow connection does not hold all the others up.
    const slot = this.voiceJoinChain.then(async () => {
      const base = Math.max(0, Number(process.env.WD0021_VOICE_JOIN_GAP_MS ?? 1100));
      const gap = base * (0.85 + Math.random() * 0.3);
      const wait = this.lastVoiceJoinAt + gap - Date.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      this.lastVoiceJoinAt = Date.now();
    });
    this.voiceJoinChain = slot.catch(() => {});
    return slot.then(() => task());
  }

  /** Join a voice channel and wait until the connection is really ready. Retries a timed-out join. */
  async joinVoice(client, channel, options = {}) {
    return this.enqueueVoiceJoin(() => this.joinVoiceNow(client, channel, options));
  }

  async joinVoiceNow(client, channel, options = {}) {
    // Verify we are actually a member of the channel's guild. If the guild is
    // gone (kicked/left) Discord never answers a voice state update and it
    // looks like a 15 s timeout.
    if (channel.guild && !client.guilds.cache.has(channel.guild.id)) {
      throw new Error(`This account is not in the server of "${channel.name}".`);
    }
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        let connection = client.voice?.connection || null;
        if (connection && connection.channel?.id === channel.id) {
          if (connectionHealthy(connection)) return connection;
          // An earlier join is still in flight: wait for it instead of treating it as dead.
          if ([1, 2, 3].includes(connection.status)) {
            try {
              connection = await this.waitForVoiceReady(connection, 17000);
              if (connectionHealthy(connection) && this.connectionInChannel(connection, channel.id)) return connection;
            } catch (err) {
              lastError = err;
            }
          }
          // CONNECTED-but-unhealthy or DISCONNECTED: dispose and join fresh below.
        }
        if (connection) {
          this.disposeVoiceConnection(client, connection);
          connection = null;
        }
        // If this account is shown in a voice channel but we have no usable connection,
        // it may be sitting there from another Discord client session. Discord can
        // then ignore our join or skip the voice server update, ending in the
        // "15 seconds" timeout. Leave that session first, then join cleanly.
        const memberChannel = this.voiceChannelOfMember(client);
        if (memberChannel) {
          try {
            const guildId = memberChannel.guild?.id || channel.guild?.id;
            if (typeof client.ws?.broadcast === 'function') {
              await client.ws.broadcast({
                op: 4,
                d: { guild_id: guildId, channel_id: null, self_mute: false, self_deaf: false },
              });
            }
            await this.waitForMemberLeave(client, memberChannel.id);
          } catch {}
        }
        const joined = await client.voice.joinChannel(channel, {
          selfMute: Boolean(options.selfMute),
          selfDeaf: Boolean(options.selfDeaf),
        });
        if (!joined) throw new Error('Voice join returned no connection.');
        const ready = await this.waitForVoiceReady(joined, 12000);
        if (!connectionHealthy(ready)) throw new Error('Voice connection was not ready.');
        if (!this.connectionInChannel(ready, channel.id)) {
          throw new Error('Voice connection joined the wrong channel.');
        }
        return ready;
      } catch (err) {
        lastError = err;
        const bad = client.voice?.connection;
        if (bad) this.disposeVoiceConnection(client, bad);
        const tail = (client.__voiceDebug || []).slice(-5).join(' | ').slice(0, 420);
        try {
          this.pushLog(
            client.__accountId || null,
            'voice',
            `Join attempt ${attempt} failed: ${err?.message || err}${tail ? ` [${tail}]` : ''}`,
          );
        } catch {}
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 400 + Math.random() * 300));
      }
    }
    throw new Error(`Could not connect to voice after 2 tries: ${lastError?.message || lastError || 'unknown error'}`);
  }

  scheduleReconnect(account) {
    if (account.manualStop || !account.autoLogin || !account.token) return;
    account.attempt = (account.attempt || 0) + 1;
    const base = Number(process.env.WD0021_RECONNECT_MS) || 5000;
    const delay = Math.min(base * 6, base * account.attempt);
    account.status = 'reconnecting';
    this.pushLog(account.id, 'info', `Disconnected. Retry ${account.attempt} in ${Math.round(delay / 1000)} s.`);
    this.emitUpdate();
    clearTimeout(account.reconnectTimer);
    account.reconnectTimer = setTimeout(() => {
      if (account.manualStop) return;
      this.start(account.id).catch(err => this.pushLog(account.id, 'error', err.message));
    }, delay);
    account.reconnectTimer.unref?.();
  }

  async stop(id) {
    const account = this.accounts.get(id);
    if (!account) throw new Error('Account not found.');
    clearInterval(account.voiceTimer);
    clearTimeout(account.reconnectTimer);
    account.manualStop = true;
    const client = account.client;
    // Tear down media while account.client / account.connection still point at the live connection.
    this.stopCamera(account, client);
    this.stopAudio(account, client);
    account.loop = null;
    account.client = null;
    account.status = 'offline';
    account.error = '';
    account.voice = null;
    account.connection = null;
    account.queue = null;
    account.meter = null;
    account.user = null;
    account.guilds = 0;
    account.liveMic = null;
    try {
      this.captcha.cancelForAccount(id);
    } catch {}
    if (client) {
      try {
        client.voice?.connection?.disconnect();
      } catch {}
      try {
        await client.destroy();
      } catch {}
    }
    this.pushLog(id, 'info', `"${account.name}" logged out.`);
    this.emitUpdate();
  }

  /**
   * Stop every audio source of an account: the active session, the dispatcher we
   * started, one the connection still holds, and its PCM/effect streams.
   * Returns true when something was found and stopped.
   */
  stopAudio(account, client = account.client, options = {}) {
    if (!account) return false;
    // Bump the intent unless this stop belongs to the start that is joining right now
    // (a join triggered inside startSound must not cancel startSound's own token).
    if (!options.preserveIntent) account.playIntent = (account.playIntent || 0) + 1;
    const session = account.playback;
    if (session) {
      session.stopped = true;
      if (session.timer) {
        clearTimeout(session.timer);
        session.timer = null;
      }
    }
    account.playback = null;
    account.loop = null;
    account.liveMic = null;
    account.meter = null;
    if (account.queue && !options.preserveQueue) account.queue.active = false;

    let found = Boolean(session);
    const dispatchers = new Set();
    const streams = new Set();
    const addDispatcher = dispatcher => {
      if (!dispatcher || dispatchers.has(dispatcher)) return;
      dispatchers.add(dispatcher);
      found = true;
    };
    const addStream = stream => {
      if (!stream || streams.has(stream)) return;
      streams.add(stream);
      found = true;
    };
    addDispatcher(session?.dispatcher);
    addDispatcher(account.dispatcher);
    addStream(session?.pcm);
    addStream(session?.chain);
    addStream(account.pcmStream);
    addStream(account.eliteChain);
    const connections = [];
    const primary = client?.voice?.connection;
    if (primary) connections.push(primary);
    if (account.connection && !connections.includes(account.connection)) connections.push(account.connection);
    for (const connection of connections) addDispatcher(connection?.dispatcher);

    account.dispatcher = null;
    account.pcmStream = null;
    account.eliteChain = null;
    if (session) session.dispatcher = null;
    for (const dispatcher of dispatchers) this.destroyDispatcher(dispatcher);
    for (const stream of streams) this.destroyStream(stream);
    for (const connection of connections) {
      try { connection?.setSpeaking?.(false); } catch {}
    }
    return found;
  }

  /**
   * Play one sound on one account. Builds a fresh session every time, so
   * Stop -> Play works without leaving/rejoining or restarting the launcher.
   */
  async startSound(account, action = {}) {
    if (!account) throw new Error('Account not found.');
    const client = account.client;
    if (!client || account.status !== 'online') throw new Error('Account is not online.');
    const id = account.id;
    const token = ++account.playIntent;
    const sound = findSound(action.name || action.file);
    if (!sound) throw new Error(`Sound "${action.name || ''}" not found.`);
    let connection = client.voice?.connection;
    const memberChannel = this.voiceChannelOfMember(client);
    const targetChannelId =
      action.channelId || memberChannel?.id || account.voice?.channelId || connection?.channel?.id || null;
    const wrongChannel = Boolean(
      memberChannel && connection?.channel?.id && String(connection.channel.id) !== String(memberChannel.id),
    );
    if ((!connectionHealthy(connection) || wrongChannel) && targetChannelId) {
      await this.act(id, { type: 'join', channelId: targetChannelId, intentToken: token });
      if (account.client !== client || account.status !== 'online') throw new Error('Account went offline.');
      if (account.playIntent !== token) return { ok: false, cancelled: true };
      connection = client.voice?.connection;
    }
    if (!connectionHealthy(connection)) throw new Error('Join a voice channel first.');
    const file = path.join(paths.soundsDir, sound.file);
    const volume = Number(action.volume ?? account.volume ?? this.settings.volume) || 1;
    const loop = Boolean(action.loop);
    const keepQueue = Boolean(action.keepQueue);
    // Stop any previous sound but keep the same voice connection alive.
    this.stopAudio(account, client, { preserveQueue: keepQueue });
    const session = {
      id: ++this.playbackSeq,
      kind: 'sound',
      sound,
      loop,
      stopped: false,
      dispatcher: null,
      chain: null,
      pcm: null,
      timer: null,
    };
    account.playback = session;
    account.connection = connection;
    account.loop = loop ? { name: sound.name, file, volume, connection, session } : null;

    const finishLoopFailure = err => {
      if (account.playback !== session) return;
      this.pushLog(id, 'error', `Sound "${sound.name}" failed: ${err?.message || String(err)}`);
      this.finishSession(account, session);
      this.emitUpdate();
    };

    const hookDispatcher = dispatcher => {
      let ended = false;
      const onEnd = () => {
        if (ended) return;
        ended = true;
        if (account.playback !== session || session.stopped) return;
        if (session.dispatcher !== dispatcher) return;
        session.dispatcher = null;
        account.dispatcher = null;
        session.pcm = null;
        session.chain = null;
        account.pcmStream = null;
        account.eliteChain = null;
        if (session.timer) {
          clearTimeout(session.timer);
          session.timer = null;
        }
        if (loop) {
          session.timer = setTimeout(() => {
            session.timer = null;
            if (account.playback !== session || session.stopped) return;
            if (account.loop?.session !== session) return;
            try {
              playOnce();
            } catch (err) {
              finishLoopFailure(err);
            }
          }, 100);
          session.timer.unref?.();
          return;
        }
        if (account.queue?.active) {
          session.timer = setTimeout(() => {
            session.timer = null;
            if (account.playback !== session || session.stopped) return;
            if (!account.queue?.active) return;
            this.queueNext(account, true).then(result => {
              if (!result?.done) return;
              if (account.playback === session) {
                this.finishSession(account, session);
                this.emitUpdate();
              }
            }).catch(err => {
              if (account.queue) account.queue.active = false;
              this.finishSession(account, session);
              this.pushLog(id, 'error', `Queue stopped: ${err.message || String(err)}`);
              this.emitUpdate();
            });
          }, 120);
          session.timer.unref?.();
          return;
        }
        this.finishSession(account, session);
        this.emitUpdate();
      };
      const onError = err => {
        if (ended) return;
        ended = true;
        this.destroyDispatcher(dispatcher);
        if (account.playback !== session || session.stopped) return;
        if (session.dispatcher !== dispatcher) return;
        if (account.queue) account.queue.active = false;
        this.pushLog(id, 'error', `Sound "${sound.name}" failed: ${err?.message || String(err || 'unknown error')}`);
        this.finishSession(account, session);
        this.emitUpdate();
      };
      dispatcher?.once?.('finish', onEnd);
      dispatcher?.once?.('close', onEnd);
      dispatcher?.on?.('error', onError);
    };

    const playOnce = () => {
      if (account.playback !== session || session.stopped) return;
      const mode = loudnessMode(this.settings, action.loudness);
      const eliteConfig = normalizeElite(this.settings.elite);
      const songLevel = eliteConfig.song.level;
      // Clean only this session's previous streams (needed for loop restarts).
      this.destroyStream(session.chain);
      this.destroyStream(session.pcm);
      session.chain = null;
      session.pcm = null;
      account.eliteChain = null;
      account.pcmStream = null;
      let dispatcher = null;
      try {
        const pcm = pcmSource(file, mode);
        if (pcm) {
          const chain = eliteTransform(eliteConfig, {
            onMeter: meter => {
              if (account.playback === session) account.meter = meter;
            },
          });
          session.chain = chain;
          session.pcm = pcm;
          account.eliteChain = chain;
          account.pcmStream = pcm;
          pcm.on('error', () => {});
          chain.on('error', () => {});
          pcm.pipe(chain);
          const options = { type: 'converted', volume: volume * songLevel };
          if (eliteConfig.stereo.enabled) {
            options.bitrate = eliteConfig.stereo.bitrate;
            options.fec = Boolean(eliteConfig.stereo.fec);
          }
          dispatcher = connection.playAudio(chain, options);
        } else {
          dispatcher = connection.playAudio(file, { volume });
        }
        if (!dispatcher) throw new Error('Voice connection did not accept audio.');
        session.dispatcher = dispatcher;
        account.dispatcher = dispatcher;
        hookDispatcher(dispatcher);
      } catch (err) {
        // Clean up whatever this attempt created so the next Play starts fresh.
        if (session.dispatcher === dispatcher) session.dispatcher = null;
        if (account.dispatcher === dispatcher) account.dispatcher = null;
        this.destroyStream(session.chain);
        this.destroyStream(session.pcm);
        session.chain = null;
        session.pcm = null;
        account.eliteChain = null;
        account.pcmStream = null;
        if (dispatcher) this.destroyDispatcher(dispatcher);
        throw err;
      }
    };

    try {
      playOnce();
    } catch (err) {
      finishLoopFailure(err);
      throw err;
    }
    if (account.voice) account.voice.playing = sound.name;
    this.pushLog(id, 'voice', `Playing sound "${sound.name}"${loop ? ' (loop)' : ''} in ${account.voice?.channelName || 'voice'}.`);
    this.emitUpdate();
    return { ok: true, sound: sound.name, loop };
  }

  markAction(account, kind, ok, text, extra = {}) {
    if (!account) return;
    account.lastAction = { kind, ok: Boolean(ok), text: String(text || '').slice(0, 240), at: Date.now(), ...extra };
    this.emitUpdate();
  }

  async startAll() {
    const list = [...this.accounts.values()].filter(account => account.token && account.autoLogin);
    const gap = Math.max(300, Number(process.env.WD0021_START_GAP_MS ?? 1500));
    // Stagger the starts, but do not wait for one account to finish logging in
    // before starting the next: a single slow gateway used to leave every later
    // account offline.
    await Promise.all(list.map(async (account, index) => {
      if (index) await new Promise(resolve => setTimeout(resolve, index * gap));
      await this.start(account.id).catch(() => {});
    }));
  }

  async stopAll() {
    for (const account of this.accounts.values()) await this.stop(account.id).catch(() => {});
  }

  /* --------------------------------------------------------------- actions */

  requireOnline(id) {
    const account = this.accounts.get(id);
    if (!account) throw new Error('Account not found.');
    if (!account.client || account.status !== 'online') throw new Error(`"${account.name}" is not online.`);
    return account;
  }

  resolveChannel(client, query) {
    const raw = String(query || '').trim().replace(/^#/, '').replace(/^<#(\d+)>$/, '$1');
    const byId = raw ? client.channels.cache.get(raw) : null;
    if (byId) return byId;

    if (raw) {
      const target = raw.toLowerCase();
      const matches = [...client.channels.cache.values()].filter(
        channel =>
          (channel.type === 'GUILD_TEXT' || channel.type === 'GUILD_VOICE' || channel.type === 'GUILD_STAGE_VOICE') &&
          channel.name &&
          channel.name.toLowerCase() === target,
      );
      if (!matches.length) return null;
      // Prefer a channel this account can actually see and connect to. A name
      // shared by several servers used to pick a channel with no permission,
      // which makes Discord ignore the join until it times out.
      const allowed = matches.filter(channel => {
        try {
          const permissions = channel.permissionsFor?.(client.user);
          if (!permissions) return true;
          return permissions.has('VIEW_CHANNEL') && permissions.has('CONNECT');
        } catch {
          return true;
        }
      });
      return allowed[0] || matches[0];
    }

    for (const guild of client.guilds.cache.values()) {
      const me = guild.members.cache.get(client.user.id);
      if (me?.voice?.channel) return me.voice.channel;
    }
    return null;
  }

  voiceChannelFor(client, query) {
    const channel = this.resolveChannel(client, query);
    if (!channel) throw new Error(`Voice channel "${query || ''}" not found.`);
    if (channel.type !== 'GUILD_VOICE' && channel.type !== 'GUILD_STAGE_VOICE') {
      throw new Error(`"${channel.name}" is not a voice channel.`);
    }
    // Stop a join that Discord will silently ignore (which ends in the 15 s
    // voice timeout) with a clear reason instead.
    try {
      const permissions = channel.permissionsFor?.(client.user);
      if (permissions && !permissions.has('VIEW_CHANNEL')) {
        throw new Error(`No permission to see "${channel.name}".`);
      }
      if (permissions && !permissions.has('CONNECT')) {
        throw new Error(`No permission to join "${channel.name}".`);
      }
    } catch (err) {
      if (/No permission to/.test(err.message)) throw err;
    }
    return channel;
  }

  queueOf(account) {
    if (!account.queue) account.queue = { items: [], index: -1, shuffle: false, history: [], active: false };
    if (!Array.isArray(account.queue.history)) account.queue.history = [];
    return account.queue;
  }

  /** Add a sound to this account's song queue. */
  queueAdd(account, name) {
    const sound = findSound(name);
    if (!sound) throw new Error(`Sound "${name || ''}" not found.`);
    const q = this.queueOf(account);
    q.items.push(sound.name);
    this.pushLog(account.id, 'voice', `Queued "${sound.name}" (${q.items.length} in queue).`);
    this.emitUpdate();
    return { ok: true, added: sound.name, queue: this.publicQueue(q) };
  }

  async queuePlayIndex(account, index) {
    if (!account?.client || account.status !== 'online') throw new Error('Account is not online.');
    const q = this.queueOf(account);
    if (!q.items.length) throw new Error('The queue is empty. Add a sound first.');
    if (!Number.isInteger(index) || index < 0 || index >= q.items.length) {
      throw new Error('No more sounds in the queue.');
    }
    q.index = index;
    q.active = true;
    try {
      return await this.startSound(account, { name: q.items[index], loop: false, keepQueue: true });
    } catch (err) {
      q.active = false;
      throw err;
    }
  }

  /** Advance the queue. auto=true is the end-of-track advance: stop at the end instead of wrapping. */
  async queueNext(account, auto = false) {
    const q = this.queueOf(account);
    if (!q.items.length) throw new Error('The queue is empty. Add a sound first.');
    let next;
    if (q.shuffle) {
      if (q.items.length === 1) next = 0;
      else {
        next = Math.floor(Math.random() * q.items.length);
        let guard = 0;
        while (next === q.index && guard++ < 20) next = Math.floor(Math.random() * q.items.length);
      }
      if (q.index >= 0) q.history.push(q.index);
    } else {
      next = q.index + 1;
      if (next >= q.items.length) {
        if (auto) {
          q.active = false;
          q.index = q.items.length - 1;
          this.pushLog(account.id, 'voice', 'Queue finished.');
          this.emitUpdate();
          return { ok: true, done: true };
        }
        next = 0;
      }
    }
    return this.queuePlayIndex(account, next);
  }

  async queuePrev(account) {
    const q = this.queueOf(account);
    if (!q.items.length) throw new Error('The queue is empty. Add a sound first.');
    let prev;
    if (q.shuffle && q.history.length) prev = q.history.pop();
    else prev = q.index > 0 ? q.index - 1 : q.items.length - 1;
    return this.queuePlayIndex(account, prev);
  }

  /* -------------------------------------------------------------- live mic
   * The panel captures the microphone with getUserMedia and streams s16le 48 kHz
   * stereo PCM over the control WebSocket. It runs through the same EliteChain as
   * the soundboard and goes straight into the account's voice connection, so the
   * processed mic reaches Discord without any virtual cable or native hook.
   */
  async startLiveMic(id) {
    const account = this.requireOnline(id);
    const client = account.client;
    const token = ++account.playIntent;
    let connection = client.voice?.connection;
    const memberChannel = this.voiceChannelOfMember(client);
    const targetChannelId =
      memberChannel?.id || account.voice?.channelId || connection?.channel?.id || null;
    const wrongChannel = Boolean(
      memberChannel && connection?.channel?.id && String(connection.channel.id) !== String(memberChannel.id),
    );
    if ((!connectionHealthy(connection) || wrongChannel) && targetChannelId) {
      await this.act(id, { type: 'join', channelId: targetChannelId, intentToken: token });
      if (account.client !== client || account.status !== 'online') throw new Error('Account went offline.');
      if (account.playIntent !== token) return { ok: false, cancelled: true };
      connection = client.voice?.connection;
    }
    if (!connectionHealthy(connection)) throw new Error('Join a voice channel first.');
    this.stopAudio(account, client);
    const session = {
      id: ++this.playbackSeq,
      kind: 'live',
      stopped: false,
      dispatcher: null,
      chain: null,
      pcm: null,
      timer: null,
    };
    account.playback = session;
    account.connection = connection;
    const eliteConfig = normalizeElite(this.settings.elite);
    const chain = eliteTransform(eliteConfig, {
      onMeter: meter => {
        if (account.playback === session) account.meter = meter;
      },
    });
    session.chain = chain;
    account.eliteChain = chain;
    account.pcmStream = null;
    account.loop = null;
    if (account.queue) account.queue.active = false;
    account.liveMic = { active: true, startedAt: Date.now(), frames: 0, dropped: 0, session };
    let dispatcher = null;
    try {
      const options = { type: 'converted', volume: 1 };
      if (eliteConfig.stereo.enabled) {
        options.bitrate = eliteConfig.stereo.bitrate;
        options.fec = Boolean(eliteConfig.stereo.fec);
      }
      dispatcher = connection.playAudio(chain, options);
      if (!dispatcher) throw new Error('Voice connection did not accept audio.');
    } catch (err) {
      session.stopped = true;
      this.destroyStream(chain);
      if (account.playback === session) this.finishSession(account, session);
      throw err;
    }
    session.dispatcher = dispatcher;
    account.dispatcher = dispatcher;
    let ended = false;
    const endLive = () => {
      const wasActive = Boolean(account.liveMic?.active);
      this.finishSession(account, session);
      if (account.voice) account.voice.playing = false;
      if (wasActive) {
        this.pushLog(id, 'voice', 'Live mic stopped.');
        this.emitUpdate();
      }
    };
    const onEnd = () => {
      if (ended) return;
      ended = true;
      if (account.playback !== session || session.stopped) return;
      if (session.dispatcher !== dispatcher) return;
      endLive();
    };
    const onError = () => {
      if (ended) return;
      ended = true;
      this.destroyDispatcher(dispatcher);
      if (account.playback !== session || session.stopped) return;
      if (session.dispatcher !== dispatcher) return;
      endLive();
    };
    dispatcher?.once?.('finish', onEnd);
    dispatcher?.once?.('close', onEnd);
    dispatcher?.on?.('error', onError);
    if (account.voice) account.voice.playing = 'Live mic';
    this.pushLog(id, 'voice', 'Live mic started: microphone -> Elite DSP -> voice (no virtual cable).');
    this.emitUpdate();
    return { ok: true, liveMic: true };
  }

  /** Feed one PCM chunk from the panel into the live microphone chain. */
  pushLiveMic(id, chunk) {
    const account = this.accounts.get(id);
    if (!account || !account.liveMic?.active) return false;
    const chain = account.eliteChain;
    if (!chain || chain.destroyed || !chain.writable) return false;
    let buf = chunk;
    if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
    if (buf.length < 4) return false;
    // Real-time audio should never queue up: if the chain is more than ~2 s behind,
    // drop this chunk instead of adding latency.
    if (chain.writableLength > 384000) {
      account.liveMic.dropped++;
      return false;
    }
    account.liveMic.frames += Math.floor(buf.length / 4);
    try {
      return chain.write(buf);
    } catch {
      return false;
    }
  }

  stopLiveMic(id) {
    const account = this.accounts.get(id);
    if (!account) return { ok: true, stopped: false };
    const wasActive = Boolean(account.liveMic?.active);
    this.stopAudio(account, account.client);
    if (account.voice) account.voice.playing = false;
    if (wasActive) {
      this.pushLog(id, 'voice', 'Live mic stopped.');
      this.emitUpdate();
    }
    return { ok: true, stopped: wasActive };
  }

  /* ------------------------------------------------------------ play on all
   * Play one sound on every online account at the same time. Each account
   * uses its own current voice channel unless a channelId is given; accounts
   * that are not in voice are skipped (and listed in the result).
   */
  async playOnAll(name, options = {}) {
    const wanted = name || options.file;
    const sound = findSound(wanted);
    if (!sound) throw new Error(`Sound "${wanted || ''}" not found.`);
    const online = [...this.accounts.values()].filter(a => a.status === 'online' && a.client);
    if (!online.length) throw new Error('No online accounts.');
    const channelId = this.pickTargetChannel(online, options.channelId);
    if (!channelId) throw new Error('No voice channel found. Join one account to a voice channel first.');
    // Put every online account in that channel first, then start playback on all
    // prepared accounts in the same tick so they play together.
    const { ready, skipped } = await this.ensureAccountsInChannel(online, channelId);
    if (!ready.length) {
      throw new Error(skipped.find(item => item.error)?.error || 'Could not join voice on any account.');
    }
    const results = await Promise.all(
      ready.map(async ({ account }) => {
        try {
          const res = await this.startSound(account, {
            name: sound.name,
            loop: Boolean(options.loop),
            channelId,
            volume: options.volume,
          });
          if (res?.cancelled) return { id: account.id, name: account.name, ok: false, error: 'Playback was cancelled.' };
          return { id: account.id, name: account.name, ok: true };
        } catch (err) {
          return { id: account.id, name: account.name, ok: false, error: err.message || String(err) };
        }
      }),
    );
    const started = results.filter(r => r.ok).length;
    if (!started) throw new Error(results.find(r => r.error)?.error || 'Could not start playback.');
    this.pushLog(null, 'voice', `Playing "${sound.name}" on ${started} account${started > 1 ? 's' : ''} at once.`);
    this.emitUpdate();
    return { ok: true, sound: sound.name, started, results, skipped };
  }

  /** Build a small looping fake-camera video once (used by startCamera). */
  ensureFakeCameraFile() {
    const file = path.join(paths.dataDir, 'fake-camera.mp4');
    // Resolve ffmpeg before prism-media ever runs so ffmpeg-static/FFMPEG_BIN points at a real binary.
    const ffmpeg = findFfmpeg();
    if (!ffmpeg) throw new Error('ffmpeg is needed for the fake camera.');
    if (fs.existsSync(file) && fs.statSync(file).size > 1000) return file;
    const args = [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '12',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file,
    ];
    const out = spawnSync(ffmpeg, args, { encoding: 'utf8', windowsHide: true });
    if (out.status !== 0 || !fs.existsSync(file)) throw new Error(`Could not build fake camera video: ${out.stderr || 'ffmpeg failed'}`);
    return file;
  }

  /** Start/stop the fake camera on every online account at once. */
  async cameraAll(on = true) {
    const online = [...this.accounts.values()].filter(a => a.status === 'online' && a.client);
    if (!online.length) throw new Error('No online accounts.');
    if (!on) {
      let stopped = 0;
      for (const account of online) {
        const connection = account.client?.voice?.connection || account.connection;
        const active = Boolean(account.voice?.camera || account.videoDispatcher || connection?.videoDispatcher);
        this.stopCamera(account, account.client);
        if (active) stopped += 1;
      }
      this.pushLog(null, 'voice', `Fake camera stopped on ${stopped} account${stopped === 1 ? '' : 's'}.`);
      this.emitUpdate();
      return { ok: true, started: 0, stopped };
    }
    const file = this.ensureFakeCameraFile();
    const channelId = this.pickTargetChannel(online);
    if (!channelId) throw new Error('Join a voice channel first.');
    const { ready, skipped } = await this.ensureAccountsInChannel(online, channelId);
    const results = skipped.map(item => ({ ...item, ok: false }));
    if (!ready.length) {
      const error = results.find(item => item.error)?.error || 'Join a voice channel first.';
      this.pushLog(null, 'error', `Fake camera failed: ${error}`);
      this.emitUpdate();
      return { ok: false, started: 0, results, skipped };
    }
    await Promise.all(ready.map(async ({ account, client }) => {
      try {
        if (account.client !== client || account.status !== 'online') throw new Error('Account went offline.');
        const connection = client.voice?.connection;
        if (!connectionHealthy(connection) || !this.connectionInChannel(connection, channelId)) {
          throw new Error('Not connected to voice.');
        }
        if (typeof connection.playVideo !== 'function') throw new Error('This client cannot stream video.');
        if (account.voice) account.voice.playing = false;
        this.stopAudio(account, client);
        const intent = ++account.cameraIntent;
        const voiceState = account.voice || {};
        account.voice = voiceState;
        voiceState.camera = true;
        let ended = false;
        const startWithErrorLog = () => {
          try {
            start();
          } catch (err) {
            ended = true;
            this.stopCamera(account, client);
            this.pushLog(account.id, 'error', `Fake camera stopped: ${err.message || String(err)}`);
            this.emitUpdate();
          }
        };
        // Do not call setVideoCodec after connect: VoiceConnection.videoCodec
        // is defined read-only by the voice UDP setup. Use its default codec.
        const start = () => {
          if (ended || account.cameraIntent !== intent || !account.voice?.camera) return;
          if (account.client !== client || account.status !== 'online') return;
          const live = client.voice?.connection;
          if (!connectionHealthy(live) || !this.connectionInChannel(live, channelId)) return;
          // Loop the video inside ffmpeg so the camera stream runs without gaps
          // (no camera off/on flicker every 12 s). A keyframe every 2 s lets
          // viewers join at any time.
          const dispatcher = live.playVideo(file, {
            fps: 30,
            inputFFmpegArgs: ['-stream_loop', '-1'],
            outputFFmpegArgs: ['-g', '60'],
          });
          if (!dispatcher) throw new Error('Voice connection did not accept video.');
          account.videoDispatcher = dispatcher;
          let finished = false;
          const onEnd = () => {
            if (finished) return;
            finished = true;
            if (account.videoDispatcher === dispatcher) account.videoDispatcher = null;
            if (ended || account.cameraIntent !== intent) return;
            if (account.client !== client || account.status !== 'online') return;
            if (!account.voice?.camera) return;
            if (account.cameraTimer) clearTimeout(account.cameraTimer);
            account.cameraTimer = setTimeout(() => {
              account.cameraTimer = null;
              if (ended || account.cameraIntent !== intent) return;
              if (!account.voice?.camera) return;
              startWithErrorLog();
            }, 100);
            account.cameraTimer.unref?.();
          };
          const onError = () => {
            if (finished) return;
            finished = true;
            this.destroyDispatcher(dispatcher);
            if (account.videoDispatcher === dispatcher) account.videoDispatcher = null;
            if (ended || account.cameraIntent !== intent) return;
            if (account.voice?.camera) account.voice.camera = false;
            this.emitUpdate();
          };
          dispatcher?.once?.('finish', onEnd);
          dispatcher?.once?.('close', onEnd);
          dispatcher?.on?.('error', onError);
        };
        start(); // throws on initial failure; restart failures log via startWithErrorLog
        results.push({ id: account.id, name: account.name, ok: true });
      } catch (err) {
        this.stopCamera(account, client);
        results.push({ id: account.id, name: account.name, ok: false, error: err.message || String(err) });
      }
    }));
    const started = results.filter(r => r.ok).length;
    const failed = results.filter(r => !r.ok);
    if (failed.length) {
      this.pushLog(null, 'error', `Fake camera failed on ${failed.length}: ${failed.slice(0, 3).map(r => `${r.name} (${r.error})`).join('; ')}`);
    }
    this.pushLog(null, 'voice', `Fake camera started on ${started} account${started === 1 ? '' : 's'}.`);
    this.emitUpdate();
    return { ok: started > 0, started, results, skipped };
  }

  /** Stop audio on every online account (song or live mic). */
  stopAllAudio() {
    let stopped = 0;
    for (const account of this.accounts.values()) {
      if (account.status !== 'online' || !account.client) continue;
      try {
        if (this.stopAudio(account, account.client)) {
          stopped += 1;
        }
      } catch {}
      if (account.voice) account.voice.playing = false;
      account.liveMic = null;
    }
    this.pushLog(null, 'voice', stopped ? `Stopped audio on ${stopped} account${stopped > 1 ? 's' : ''}.` : 'Nothing was playing.');
    this.emitUpdate();
    return { ok: true, stopped };
  }

  /* ------------------------------------------------------- presence + playlists */

  async applyPresenceToClient(account, presence) {
    const client = account?.client;
    const user = client?.user;
    if (!user) throw new Error('Account user is not loaded yet.');
    const payload = presencePayload(presence);
    if (typeof user.setPresence === 'function') {
      await user.setPresence(payload);
    } else if (typeof user.setStatus === 'function' && typeof user.setActivity === 'function') {
      await user.setStatus(payload.status);
      const activity = payload.activities[0];
      if (activity) await user.setActivity(activity.name, { type: activity.type, url: activity.url });
      else await user.setActivity('');
    } else {
      throw new Error('This client cannot change presence.');
    }
  }

  applyStoredPresence(account) {
    const p = normalizePresence(account.presence || {});
    if (p.status === 'online' && !p.activityType && !p.activityText) return;
    Promise.resolve()
      .then(() => this.applyPresenceToClient(account, p))
      .catch(err => this.pushLog(account.id, 'error', `Presence not applied: ${err.message}`));
  }

  /** Set Discord status and activity for one account. */
  async updatePresence(account, patch = {}) {
    if (!account) throw new Error('Account not found.');
    if (!account.client || account.status !== 'online') throw new Error('Account is not online.');
    const input = patch && typeof patch === 'object' ? patch : {};
    if (input.status !== undefined && !PRESENCE_STATUSES.includes(input.status)) {
      throw new Error('Status must be online, idle, dnd or invisible.');
    }
    const rawType = input.activityType === undefined ? undefined : String(input.activityType).toLowerCase().trim();
    if (rawType !== undefined && rawType !== '' && !(rawType in PRESENCE_ACTIVITY_TYPES)) {
      throw new Error('Activity type must be playing, streaming, listening, watching or competing.');
    }
    const rawText = input.activityText === undefined ? undefined : String(input.activityText);
    if (rawText !== undefined && rawText.trim().length > 128) {
      throw new Error('Activity text must be 128 characters or less.');
    }
    const next = normalizePresence(input, account.presence || {});
    if (next.activityType && !next.activityText) throw new Error('Activity text is required when an activity type is chosen.');
    if (!next.activityType) next.activityText = '';
    await this.applyPresenceToClient(account, next);
    account.presence = next;
    this.save();
    const label = next.activityType ? `${next.status} · ${next.activityType} ${next.activityText}` : next.status;
    this.pushLog(account.id, 'info', `Presence set to ${label}.`);
    this.emitUpdate();
    return { ok: true, presence: next };
  }

  /** Apply the same status/activity to every online account. */
  async updatePresenceAll(patch = {}) {
    const online = [...this.accounts.values()].filter(a => a.status === 'online' && a.client);
    if (!online.length) throw new Error('No online accounts.');
    const results = [];
    for (const account of online) {
      try {
        const res = await this.updatePresence(account, patch);
        results.push({ id: account.id, name: account.name, ok: true, presence: res.presence });
      } catch (err) {
        results.push({ id: account.id, name: account.name, ok: false, error: err.message || String(err) });
      }
    }
    const applied = results.filter(r => r.ok).length;
    if (!applied) throw new Error(results.find(r => r.error)?.error || 'Could not update presence.');
    this.pushLog(null, 'info', `Presence updated on ${applied} account${applied === 1 ? '' : 's'}.`);
    return { ok: true, applied, results };
  }

  listPlaylists() {
    return this.playlists.map(p => ({ ...p, items: [...p.items] }));
  }

  findPlaylist(id) {
    const playlist = this.playlists.find(p => p.id === String(id || ''));
    if (!playlist) throw new Error('Playlist not found.');
    return playlist;
  }

  savePlaylist({ id, name, items }) {
    const cleanName = String(name || '').trim().slice(0, 60);
    if (!cleanName) throw new Error('Playlist name is required.');
    if (!Array.isArray(items)) throw new Error('Choose at least one sound for the playlist.');
    const cleanItems = [...new Set(items.map(item => findSound(String(item))?.name).filter(Boolean))];
    if (!cleanItems.length) throw new Error('Choose at least one sound for the playlist.');
    let playlist = id ? this.playlists.find(p => p.id === String(id)) : null;
    if (playlist) {
      playlist.name = cleanName;
      playlist.items = cleanItems;
    } else {
      playlist = { id: crypto.randomUUID(), name: cleanName, items: cleanItems, createdAt: Date.now() };
      this.playlists.push(playlist);
    }
    this.playlists = this.playlists.slice(-60);
    this.savePlaylists();
    this.pushLog(null, 'info', `Playlist "${playlist.name}" saved (${playlist.items.length} sound${playlist.items.length === 1 ? '' : 's'}).`);
    this.emitUpdate();
    return { ok: true, playlist: { ...playlist, items: [...playlist.items] } };
  }

  deletePlaylist(id) {
    const playlist = this.findPlaylist(id);
    this.playlists = this.playlists.filter(p => p.id !== playlist.id);
    this.savePlaylists();
    this.pushLog(null, 'info', `Playlist "${playlist.name}" deleted.`);
    this.emitUpdate();
    return { ok: true };
  }

  prunePlaylists(soundName) {
    let changed = false;
    for (const playlist of this.playlists) {
      if (!playlist.items.includes(soundName)) continue;
      playlist.items = playlist.items.filter(item => item !== soundName && findSound(item));
      changed = true;
    }
    this.playlists = this.playlists.filter(p => p.items.length);
    if (changed) this.savePlaylists();
  }

  /** Load a saved playlist into this account's queue and start playing it. */
  async playPlaylist(account, id) {
    if (!account) throw new Error('Account not found.');
    if (!account.client || account.status !== 'online') throw new Error('Account is not online.');
    const playlist = this.findPlaylist(id);
    const q = this.queueOf(account);
    q.items = [...playlist.items];
    q.index = 0;
    q.history = [];
    q.shuffle = false;
    q.active = true;
    this.pushLog(account.id, 'voice', `Loaded playlist "${playlist.name}" (${q.items.length} sounds).`);
    this.emitUpdate();
    await this.queuePlayIndex(account, 0);
    return { ok: true, playlist: playlist.name, playing: q.items[0], queue: this.publicQueue(q) };
  }

  /** Load and start a playlist on every online account (moving them to one channel first). */
  async playPlaylistAll(id) {
    const playlist = this.findPlaylist(id);
    const online = [...this.accounts.values()].filter(a => a.status === 'online' && a.client);
    if (!online.length) throw new Error('No online accounts.');
    const channelId = this.pickTargetChannel(online);
    if (!channelId) throw new Error('No voice channel found. Join one account to a voice channel first.');
    const { ready, skipped } = await this.ensureAccountsInChannel(online, channelId);
    if (!ready.length) {
      throw new Error(skipped.find(item => item.error)?.error || 'No account is in a voice channel.');
    }
    const results = await Promise.all(
      ready.map(async ({ account }) => {
        try {
          const q = this.queueOf(account);
          q.items = [...playlist.items];
          q.index = 0;
          q.history = [];
          q.shuffle = false;
          q.active = true;
          this.pushLog(account.id, 'voice', `Loaded playlist "${playlist.name}" (${q.items.length} sounds).`);
          const res = await this.queuePlayIndex(account, 0);
          if (res?.cancelled) return { id: account.id, name: account.name, ok: false, error: 'Playback was cancelled.' };
          return { id: account.id, name: account.name, ok: true, playing: q.items[0] };
        } catch (err) {
          return { id: account.id, name: account.name, ok: false, error: err.message || String(err) };
        }
      }),
    );
    const started = results.filter(r => r.ok).length;
    if (!started) throw new Error(results.find(r => r.error)?.error || 'No account is in a voice channel.');
    this.pushLog(null, 'voice', `Playing playlist "${playlist.name}" on ${started} account${started === 1 ? '' : 's'}.`);
    this.emitUpdate();
    return { ok: true, playlist: playlist.name, started, results, skipped };
  }

  /* ------------------------------------------------------- profile editing */

  /**
   * Edit the logged-in account's Discord profile (display name, bio, pronouns,
   * accent colour, avatar, banner, or username). Only the supplied fields are
   * changed. Returns which fields were applied and any per-field Discord errors.
   */
  async updateProfile(account, patch = {}) {
    if (!account) throw new Error('Account not found.');
    if (!account.client || account.status !== 'online') throw new Error('Account is not online.');
    const user = account.client.user;
    if (!user) throw new Error('Account user is not loaded yet.');
    const input = patch && typeof patch === 'object' ? patch : {};
    const has = key => Object.prototype.hasOwnProperty.call(input, key);
    const plan = {};

    if (has('displayName')) {
      if (typeof input.displayName !== 'string') throw new Error('Display name must be text.');
      const value = input.displayName.trim();
      if (value.length > 32) throw new Error('Display name must be 32 characters or less.');
      plan.displayName = value;
    }
    if (has('bio')) {
      if (typeof input.bio !== 'string') throw new Error('Bio must be text.');
      const value = input.bio.trim();
      if (value.length > 190) throw new Error('Bio must be 190 characters or less.');
      plan.bio = value;
    }
    if (has('pronouns')) {
      if (typeof input.pronouns !== 'string') throw new Error('Pronouns must be text.');
      const value = input.pronouns.trim();
      if (value.length > 40) throw new Error('Pronouns must be 40 characters or less.');
      plan.pronouns = value;
    }
    if (has('accentColor')) {
      const raw = input.accentColor;
      if (raw === null || raw === '') {
        plan.accentColor = null;
      } else {
        if (typeof raw !== 'string' || !/^#?[0-9a-fA-F]{6}$/.test(raw.trim())) {
          throw new Error('Accent colour must be a hex colour like #FF3B30.');
        }
        plan.accentColor = `#${raw.trim().replace('#', '').toLowerCase()}`;
      }
    }
    if (has('avatar')) plan.avatar = cleanProfileImage(input.avatar, 'Avatar');
    if (has('banner')) plan.banner = cleanProfileImage(input.banner, 'Banner');
    if (has('username')) {
      if (typeof input.username !== 'string') throw new Error('Username must be text.');
      const value = input.username.trim();
      if (value) {
        if (!/^[a-z0-9._]{2,32}$/.test(value)) {
          throw new Error('Username must be 2–32 characters: lowercase letters, numbers, dot or underscore.');
        }
        if (value !== String(user.username || account.user?.username || '')) {
          const password = has('password') ? String(input.password || '') : '';
          if (!password) throw new Error('Current Discord password is required to change the username.');
          plan.username = value;
          plan.password = password;
        }
      }
    }

    if (!Object.keys(plan).length) throw new Error('Nothing to update. Change at least one profile field.');

    const applied = [];
    const errors = {};
    const labels = {
      displayName: 'display name',
      bio: 'bio',
      pronouns: 'pronouns',
      accentColor: 'accent colour',
      avatar: 'avatar',
      banner: 'banner',
      username: 'username',
    };
    const run = async (field, fn) => {
      try {
        await this.withCaptchaAction(account, `change the ${labels[field] || field}`, fn);
        applied.push(field);
      } catch (err) {
        errors[field] = captchaHelpText(err, `Changing the ${labels[field] || field}`)
          || err.message || String(err);
      }
    };

    if (plan.username !== undefined) {
      await run('username', () => (typeof user.setUsername === 'function'
        ? user.setUsername(plan.username, plan.password)
        : Promise.reject(new Error('This client cannot change the username.'))));
    }
    if (plan.displayName !== undefined) {
      await run('displayName', () => (typeof user.setGlobalName === 'function'
        ? user.setGlobalName(plan.displayName)
        : Promise.reject(new Error('This client cannot change the display name.'))));
    }
    if (plan.bio !== undefined) {
      await run('bio', () => (typeof user.setAboutMe === 'function'
        ? user.setAboutMe(plan.bio)
        : Promise.reject(new Error('This client cannot change the bio.'))));
    }
    if (plan.pronouns !== undefined) {
      await run('pronouns', () => (typeof user.setPronouns === 'function'
        ? user.setPronouns(plan.pronouns)
        : Promise.reject(new Error('This client cannot change the pronouns.'))));
    }
    if (plan.accentColor !== undefined) {
      const color = plan.accentColor === null ? null : parseInt(plan.accentColor.slice(1), 16);
      await run('accentColor', () => (typeof user.setAccentColor === 'function'
        ? user.setAccentColor(color)
        : Promise.reject(new Error('This client cannot change the accent colour.'))));
    }
    if (plan.avatar !== undefined) {
      await run('avatar', () => (typeof user.setAvatar === 'function'
        ? user.setAvatar(plan.avatar)
        : Promise.reject(new Error('This client cannot change the avatar.'))));
    }
    if (plan.banner !== undefined) {
      await run('banner', () => (typeof user.setBanner === 'function'
        ? user.setBanner(plan.banner)
        : Promise.reject(new Error('This client cannot change the banner.'))));
    }

    const base = account.user || { id: user.id, username: user.username, tag: user.username };
    if (applied.includes('username')) {
      base.username = plan.username;
      base.tag = user.discriminator && user.discriminator !== '0'
        ? `${plan.username}#${user.discriminator}`
        : plan.username;
    }
    if (applied.includes('displayName')) base.displayName = plan.displayName;
    if (applied.includes('bio')) base.bio = plan.bio;
    if (applied.includes('pronouns')) base.pronouns = plan.pronouns;
    if (applied.includes('accentColor')) base.accentColor = plan.accentColor || '';
    if (applied.includes('avatar')) {
      try {
        base.avatar = user.displayAvatarURL ? user.displayAvatarURL({ size: 128, dynamic: false }) : null;
      } catch { base.avatar = null; }
    }
    if (applied.includes('banner')) {
      try {
        base.banner = user.bannerURL ? user.bannerURL({ size: 600 }) : null;
      } catch { if (plan.banner === null) base.banner = null; }
    }
    account.user = base;

    const ok = Object.keys(errors).length === 0;
    if (applied.length) {
      this.pushLog(account.id, ok ? 'ok' : 'info', `Updated Discord profile: ${applied.join(', ')}.`);
    }
    if (!ok) {
      this.pushLog(account.id, 'error', `Profile not changed: ${Object.entries(errors)
        .map(([field, message]) => `${labels[field] || field} (${message})`).join('; ')}`);
    }
    this.emitUpdate();
    return {
      ok,
      applied,
      errors,
      profile: {
        username: base.username || '',
        displayName: base.displayName || '',
        bio: base.bio || '',
        pronouns: base.pronouns || '',
        accentColor: base.accentColor || '',
        banner: base.banner || null,
        avatar: base.avatar || null,
      },
    };
  }

  /** Name the Discord action shown in the captcha popup while a request runs. */
  async withCaptchaAction(account, label, fn) {
    const previous = account.captchaAction;
    account.captchaAction = label;
    try {
      return await fn();
    } finally {
      if (previous === undefined) delete account.captchaAction;
      else account.captchaAction = previous;
    }
  }

  /* --------------------------------------------------- owner + invite actions */

  ownerFriendTarget() {
    const explicit = String(this.settings.ownerFriendId || '').trim()
      .replace(/[^0-9]/g, '');
    if (explicit) return explicit;
    const first = (Array.isArray(this.settings.owners) ? this.settings.owners : [])
      .map(v => String(v || '').trim().replace(/[^0-9]/g, ''))
      .find(Boolean);
    return first || '';
  }

  scheduleOwnerFriend(account, client) {
    if (!this.settings.autoFriendOwner) return;
    const delay = Number(process.env.WD0021_FRIEND_MS) || 1400;
    const timer = setTimeout(() => {
      if (account.client !== client || account.status !== 'online') return;
      this.sendOwnerFriendRequest(account).catch(() => {});
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
  }

  /** Send a friend request from this account to the configured owner. */
  async sendOwnerFriendRequest(account, options = {}) {
    if (!account) throw new Error('Account not found.');
    if (!account.client || account.status !== 'online') throw new Error('Account is not online.');
    const client = account.client;
    const target = this.ownerFriendTarget();
    if (!target) throw new Error('Set an Owner user ID or Owner friend ID in Settings first.');
    const selfId = String(account.user?.id || client.user?.id || '');
    let state = null;
    if (selfId && selfId === target) {
      state = { status: 'self', target, at: Date.now(), text: 'This account is the owner.' };
    } else {
      let relation = null;
      try {
        if (typeof client.relationships?.fetch === 'function') await client.relationships.fetch();
        relation = client.relationships?.cache?.get?.(target) ?? null;
      } catch {}
      if (relation === 1) {
        state = { status: 'already-friend', target, at: Date.now(), text: 'Already friends with owner.' };
      } else if (relation === 4) {
        state = { status: 'pending-outgoing', target, at: Date.now(), text: 'Friend request to owner is already pending.' };
      } else if (relation === 3) {
        try {
          await this.withCaptchaAction(account, 'friend request to the owner', () =>
            client.api.users['@me'].relationships[target].put({
              data: { confirm_stranger_request: true },
              DiscordContext: { location: 'Friends' },
            }));
        } catch (err) {
          const message = captchaHelpText(err, 'Accepting the friend request')
            || authErrorText(err, 'Accepting the friend request')
            || err.message || String(err);
          account.friendOwner = { status: 'error', target, at: Date.now(), text: message };
          this.pushLog(account.id, 'error', message);
          this.emitUpdate();
          throw new Error(message);
        }
        try { client.relationships?.cache?.set?.(target, 1); } catch {}
        state = { status: 'accepted', target, at: Date.now(), text: 'Accepted the owner\'s friend request.' };
      } else {
        try {
          await this.withCaptchaAction(account, 'friend request to the owner', () =>
            client.api.users['@me'].relationships[target].put({
              data: {},
              DiscordContext: { location: 'ContextMenu' },
            }));
        } catch (err) {
          const message = captchaHelpText(err, 'Sending the friend request')
            || authErrorText(err, 'Sending the friend request')
            || err.message || String(err);
          account.friendOwner = { status: 'error', target, at: Date.now(), text: message };
          this.pushLog(account.id, 'error', message);
          this.emitUpdate();
          throw new Error(message);
        }
        try { client.relationships?.cache?.set?.(target, 4); } catch {}
        state = { status: 'sent', target, at: Date.now(), text: 'Sent friend request to owner.' };
      }
    }
    account.friendOwner = state;
    if (options.log !== false) {
      const kind = state.status === 'sent' || state.status === 'accepted' ? 'ok' : 'info';
      this.pushLog(account.id, kind, `${state.text} (${state.target})`);
    }
    this.emitUpdate();
    return { ok: true, ...state };
  }

  scheduleAutoJoinInvites(account, client) {
    const invites = Array.isArray(this.settings.autoJoinInvites)
      ? this.settings.autoJoinInvites.map(inviteCode).filter(Boolean)
      : [];
    if (!invites.length) return;
    const delay = Number(process.env.WD0021_AUTOJOIN_SERVER_MS)
      || Number(process.env.WD0021_AUTOJOIN_MS) || 2600;
    const timer = setTimeout(async () => {
      if (account.client !== client || account.status !== 'online') return;
      for (const code of invites) {
        if (account.client !== client || account.status !== 'online') break;
        try {
          await this.joinServer(account, code, { auto: true });
        } catch (err) {
          this.markAction(account, 'join-server', false, err.message || String(err), { invite: code, auto: true });
          this.pushLog(account.id, 'error', `Auto-join server ${code} failed: ${err.message}`);
        }
      }
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
  }

  /** Join a server from an invite link/code on one online account. */
  async joinServer(account, invite, options = {}) {
    if (!account) throw new Error('Account not found.');
    if (!account.client || account.status !== 'online') throw new Error('Account is not online.');
    const code = inviteCode(invite);
    if (!code) throw new Error('Paste a Discord invite link (discord.gg/...) or invite code.');
    const client = account.client;
    if (typeof client.acceptInvite !== 'function') throw new Error('This client cannot join servers.');
    const attempt = () => this.withCaptchaAction(account, `join server ${code}`, () =>
      client.acceptInvite(code, { bypassOnboarding: true, bypassVerify: true }));
    let guild;
    try {
      // One attempt only. Retrying a rejected captcha/join makes Discord treat the
      // account as automated and can invalidate its token. A failure is marked ❌
      // in the panel instead of hammering Discord again.
      guild = await attempt();
    } catch (err) {
      const message = captchaHelpText(err, `Joining server ${code}`)
        || authErrorText(err, `Joining server ${code}`)
        || err.message || String(err);
      if (isCaptchaError(err)) this.pushLog(account.id, 'error', message);
      this.markAction(account, 'join-server', false, message, { invite: code, auto: Boolean(options.auto) });
      throw new Error(message);
    }
    account.guilds = client.guilds?.cache?.size ?? account.guilds;
    const name = guild?.name || code;
    const id = guild?.id || null;
    this.markAction(account, 'join-server', true, `Joined ${name}`, { invite: code, auto: Boolean(options.auto) });
    this.pushLog(account.id, 'ok', `${options.auto ? 'Auto-joined' : 'Joined'} server ${name} (${code}).`);
    this.emitUpdate();
    return { ok: true, code, guild: name, id };
  }

  /** Join a server from an invite link on every online account. */
  async joinServerAll(invite) {
    const code = inviteCode(invite);
    if (!code) throw new Error('Paste a Discord invite link (discord.gg/...) or invite code.');
    const online = [...this.accounts.values()].filter(a => a.status === 'online' && a.client);
    if (!online.length) throw new Error('No online accounts.');
    const results = [];
    const skipped = [];
    const gap = Number(process.env.WD0021_JOIN_GAP_MS ?? 1800);
    for (const account of online) {
      try {
        const res = await this.joinServer(account, code);
        results.push({ id: account.id, name: account.name, icon: '✅', ...res });
      } catch (err) {
        results.push({ id: account.id, name: account.name, ok: false, icon: '❌', error: err.message || String(err) });
        skipped.push(account.name);
      }
      if (gap > 0) await new Promise(r => setTimeout(r, gap));
    }
    const joined = results.filter(r => r.ok).length;
    this.pushLog(null, joined ? 'ok' : 'error',
      joined ? `Joined invite ${code} on ${joined} account${joined === 1 ? '' : 's'}.`
        : `No account joined invite ${code}.`);
    this.emitUpdate();
    return { ok: joined > 0, code, joined, results, skipped };
  }

  async act(id, action = {}) {
    const account = this.requireOnline(id);
    const client = account.client;

    switch (action.type) {
      case 'join': {
        // "join" with no channel re-joins the last voice channel this account used.
        let channelQuery = action.channelId;
        if (!String(channelQuery || '').trim() && account.lastVoice?.channelId) {
          channelQuery = account.lastVoice.channelId;
        }
        if (!String(channelQuery || '').trim()) {
          throw new Error('Type a voice channel name or ID, for example: join General');
        }
        const channel = this.voiceChannelFor(client, channelQuery);
        const previousConnection = client.voice?.connection || null;
        const previousChannelId = this.currentVoiceChannelId(account);
        const connection = await this.joinVoice(client, channel, {
          selfMute: false,
          selfDeaf: false,
        });
        if (account.client !== client || account.status !== 'online') {
          try { connection?.disconnect?.(); } catch {}
          try { client.voice?.connection?.disconnect?.(); } catch {}
          throw new Error(`"${account.name}" is not online anymore.`);
        }
        const moved = Boolean(previousChannelId && String(previousChannelId) !== String(channel.id));
        const connectionChanged = previousConnection !== connection;
        const changed = moved || connectionChanged;
        if (changed) {
          // A join started by startSound carries that call's intent token: do not
          // cancel its token here, or its own join would make it look stale.
          const ownIntent = action.intentToken !== undefined && action.intentToken === account.playIntent;
          this.stopCamera(account, client);
          this.stopAudio(account, client, ownIntent ? { preserveIntent: true } : {});
        }
        const previousVoice = account.voice;
        account.connection = connection;
        const nextVoice = {
          channelId: channel.id,
          channelName: channel.name,
          guildId: channel.guild?.id || null,
          guildName: channel.guild?.name || null,
          playing: !changed && previousVoice?.playing ? previousVoice.playing : false,
          selfMuted: changed ? false : (previousVoice?.selfMuted ?? false),
        };
        if (!changed && previousVoice?.camera) nextVoice.camera = true;
        account.voice = nextVoice;
        account.lastVoice = {
          channelId: channel.id,
          channelName: channel.name,
          guildId: channel.guild?.id || null,
          guildName: channel.guild?.name || null,
        };
        this.save();
        this.pushLog(id, 'voice', `${moved ? 'Moved to' : 'Joined'} ${channel.guild?.name || ''} / ${channel.name}.`);
        this.emitUpdate();
        return { ok: true, channel: channel.name, moved };
      }

      case 'mute':
      case 'unmute': {
        const connection = client.voice?.connection;
        if (!connection) throw new Error('Not in a voice channel.');
        const muted = action.type === 'mute';
        if (typeof connection.sendVoiceStateUpdate !== 'function') throw new Error('Mute is not supported by this client.');
        connection.sendVoiceStateUpdate({ self_mute: muted });
        if (account.voice) account.voice.selfMuted = muted;
        this.pushLog(id, 'voice', muted ? 'Microphone muted.' : 'Microphone unmuted.');
        this.emitUpdate();
        return { ok: true, muted };
      }

      case 'leave': {
        const connection = client.voice?.connection || account.connection;
        this.stopCamera(account, client);
        this.stopAudio(account, client);
        if (connection) {
          try {
            connection.disconnect();
          } catch {}
          // Drop the old connection so nothing plays into it later.
          if (client.voice && client.voice.connection === connection) client.voice.connection = null;
        }
        account.connection = null;
        account.voice = null;
        account.loop = null;
        this.pushLog(id, 'voice', 'Left voice.');
        this.emitUpdate();
        return { ok: true };
      }

      // "play" is the user's own sound: the one picked in Settings, or a name given here.
      case 'play': {
        const custom = action.name || this.settings.customSound;
        try {
          return await this.act(id, {
            type: 'sound',
            name: custom,
            loop: action.loop,
            channelId: action.channelId,
            volume: action.volume,
          });
        } catch (err) {
          if (!custom) throw new Error('No custom sound set. Add one in Settings, then run play.');
          throw err;
        }
      }

      case 'sound':
        return this.startSound(account, action);

      case 'stop': {
        const stopped = this.stopAudio(account, client);
        if (account.voice) account.voice.playing = false;
        this.pushLog(id, 'voice', stopped ? 'Stopped audio.' : 'Nothing was playing.');
        this.emitUpdate();
        return { ok: true, stopped };
      }

      case 'queue-add':
        return this.queueAdd(account, action.name || action.sound);

      case 'queue-next':
        return this.queueNext(account, false);

      case 'queue-prev':
        return this.queuePrev(account);

      case 'queue-play': {
        const q = this.queueOf(account);
        const index = Number.isInteger(action.index) ? action.index : q.index;
        return this.queuePlayIndex(account, index);
      }

      case 'queue-shuffle': {
        const q = this.queueOf(account);
        q.shuffle = action.on === undefined ? !q.shuffle : Boolean(action.on);
        this.pushLog(id, 'voice', `Queue shuffle ${q.shuffle ? 'on' : 'off'}.`);
        this.emitUpdate();
        return { ok: true, shuffle: q.shuffle };
      }

      case 'queue-clear': {
        account.queue = { items: [], index: -1, shuffle: false, history: [], active: false };
        this.pushLog(id, 'voice', 'Queue cleared.');
        this.emitUpdate();
        return { ok: true };
      }

      case 'queue':
        return { ok: true, queue: this.publicQueue(account.queue) };

      case 'profile': {
        const { type, ...rest } = action;
        return this.updateProfile(account, action.patch || action.profile || rest);
      }

      case 'presence': {
        const { type, ...rest } = action;
        return this.updatePresence(account, action.patch || action.presence || rest);
      }

      case 'playlist-play':
        return this.playPlaylist(account, action.playlistId || action.id);

      case 'friend-owner':
        return this.sendOwnerFriendRequest(account);

      case 'join-server':
        return this.joinServer(account, action.invite);

      case 'status':
        return {
          ok: true,
          data: {
            name: account.name,
            status: account.status,
            tag: account.user?.tag || null,
            guilds: account.guilds,
            voice: account.voice,
          },
        };

      default:
        throw new Error(`Unknown action "${action.type}".`);
    }
  }

  /* -------------------------------------------------------- chat commands */

  async handleChatCommand(account, message) {
    if (!message || !message.author || !message.guild) return;
    if (message.author.bot) return;
    if (message.author.id !== account.client.user.id) {
      const owners = this.settings.owners || [];
      const inControl = this.settings.controlChannelId && message.channelId === this.settings.controlChannelId;
      if (!owners.includes(message.author.id) && !inControl) return;
    }

    const prefix = this.settings.prefix || '!wd';
    if (!message.content.toLowerCase().startsWith(prefix.toLowerCase())) return;

    const raw = message.content.slice(prefix.length).trim();
    if (!raw) return;

    const cmdWord = raw.split(/\s+/)[0].toLowerCase();
    if (cmdWord === 'playall' || cmdWord === 'stopall' || cmdWord === 'camera') {
      const now = Date.now();
      for (const [key, at] of this.globalCommandLocks) {
        if (now - at > 30_000) this.globalCommandLocks.delete(key);
      }
      if (this.globalCommandLocks.has(message.id)) return;
      this.globalCommandLocks.set(message.id, now);
    }

    const { executeCommand } = await import('./commands.js');
    const result = await executeCommand(this, [account.id], raw, {
      source: 'chat',
      channelId: message.channelId,
      authorId: message.author.id,
    });

    // Never write in chat: only react so no account can be flagged for messaging.
    try {
      if (typeof message.react === 'function') {
        await message.react(result.ok ? '✅' : '❌');
      }
    } catch {}
  }
}
