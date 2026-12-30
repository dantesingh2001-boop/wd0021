import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ELITE_DEFAULTS, normalizeElite } from './elite.js';
import { CAPTCHA_DEFAULTS, normalizeCaptchaSettings } from './captcha.js';
import { normalizeIdentity } from './identity.js';

// Works as ES modules (src/...) and as the bundled CommonJS file (build/app.cjs).
let moduleDir;
try {
  moduleDir = __dirname;
} catch {
  moduleDir = path.dirname(fileURLToPath(import.meta.url));
}
const bundledRoot = ['src', 'build'].includes(path.basename(moduleDir)) ? path.dirname(moduleDir) : moduleDir;
// In the packaged .exe the app reads from a snapshot, so data and sounds go next to the exe.
const packaged = Boolean(process.pkg);
const root = packaged ? path.dirname(process.execPath) : bundledRoot;

function folderWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

const resolvedDirs = new Map();
function resolveWritableDir(name) {
  if (resolvedDirs.has(name)) return resolvedDirs.get(name);
  const nextToApp = path.join(root, name);
  let chosen = nextToApp;
  if (!folderWritable(nextToApp)) {
    // Same fallback the desktop window uses: a read-only folder (Program Files,
    // a locked USB stick, a shared PC) still gets working data instead of failing.
    const local = process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
    const appData = path.join(local, 'WD0021', name);
    if (folderWritable(appData)) chosen = appData;
    else {
      const temp = path.join(os.tmpdir(), 'WD0021', name);
      folderWritable(temp);
      chosen = temp;
    }
  }
  resolvedDirs.set(name, chosen);
  return chosen;
}

export const paths = {
  root,
  packaged,
  get dataDir() { return process.env.WD0021_DATA_DIR || resolveWritableDir('data'); },
  get soundsDir() { return process.env.WD0021_SOUNDS_DIR || resolveWritableDir('sounds'); },
  get publicDir() { return path.join(bundledRoot, 'public'); },
};

for (const dir of [paths.dataDir, paths.soundsDir]) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
}

// First run of the .exe: copy the built-in sounds out of the snapshot.
if (packaged) {
  try {
    const builtIn = path.join(bundledRoot, 'sounds');
    for (const file of fs.readdirSync(builtIn)) {
      const target = path.join(paths.soundsDir, file);
      if (!fs.existsSync(target)) fs.copyFileSync(path.join(builtIn, file), target);
    }
  } catch {}
}

/* ------------------------------------------------------------ save engine */

// The save system keeps the same simple JSON files (accounts.json, settings.json,
// playlists.json) so older builds and hand edits still work, and adds:
//  - atomic writes (temp file + fsync + rename, with Windows rename retries)
//  - a .bak of the last good version plus timestamped rolling backups
//  - automatic corruption recovery from .bak / newest backup
//  - manual snapshots (all files in one bundle), list + restore + delete
//  - portable export/import, optionally passphrase-encrypted with account tokens
//  - a protected, self-backing-up secret.key

export const SAVE_VERSION = 2;
const MAX_BACKUPS = 25;
const MAX_SNAPSHOTS = 30;
const MIN_BACKUP_GAP_MS = 800;
const KNOWN_FILES = ['accounts.json', 'settings.json', 'playlists.json'];

const backupDir = () => path.join(paths.dataDir, 'backups');
const snapshotDir = () => path.join(backupDir(), 'snapshots');
const lastBackupAt = new Map();
const lastSavedAt = new Map();
const recoveryEvents = [];

function ensureDirs() {
  fs.mkdirSync(paths.dataDir, { recursive: true });
  fs.mkdirSync(backupDir(), { recursive: true });
  fs.mkdirSync(snapshotDir(), { recursive: true });
}

const stamp = (date = Date.now()) => new Date(date).toISOString().replace(/[:.]/g, '-');

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {}
}

/** Write a file atomically: temp file in the same folder, fsync, rename. */
function atomicWrite(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w', mode ?? 0o644);
  try {
    fs.writeSync(fd, text);
    try {
      fs.fsyncSync(fd);
    } catch {}
  } finally {
    fs.closeSync(fd);
  }
  let lastError = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      lastError = err;
      // Windows can briefly lock the target (antivirus, indexer, open reader).
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code) || attempt === 7) break;
      try {
        fs.chmodSync(file, 0o666);
      } catch {}
      sleepSync(25 * (attempt + 1));
      try {
        fs.copyFileSync(tmp, file);
        fs.unlinkSync(tmp);
        return;
      } catch {}
    }
  }
  try {
    fs.unlinkSync(tmp);
  } catch {}
  throw lastError || new Error(`Could not write ${file}`);
}

/** Decode a text file, accepting UTF-8, UTF-8 with BOM and UTF-16 (Notepad saves). */
function decodeText(buffer) {
  if (!buffer || typeof buffer === 'string') return String(buffer ?? '');
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buffer.toString('utf8');
}

function tryParse(text) {
  if (typeof text !== 'string') return { ok: false, error: new Error('Not text') };
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!clean) return { ok: false, error: new Error('Empty file') };
  try {
    return { ok: true, value: JSON.parse(clean) };
  } catch (err) {
    // Some editors leave trailing commas in hand-edited files.
    try {
      const relaxed = clean.replace(/,\s*([}\]])/g, '$1');
      return { ok: true, value: JSON.parse(relaxed) };
    } catch {
      return { ok: false, error: err };
    }
  }
}

function readText(file) {
  try {
    return decodeText(fs.readFileSync(file));
  } catch {
    return null;
  }
}

function recordRecovery(event) {
  recoveryEvents.push({ at: Date.now(), ...event });
  if (recoveryEvents.length > 50) recoveryEvents.shift();
}

function backupFileName(file) {
  const base = path.basename(file).replace(/\.json$/i, '');
  return `${base}-`;
}

function listBackupFiles(file) {
  const prefix = backupFileName(file);
  let names = [];
  try {
    names = fs.readdirSync(backupDir()).filter(name => name.startsWith(prefix) && name.endsWith('.json'));
  } catch {
    return [];
  }
  return names.sort().reverse();
}

function pruneBackups(file) {
  const names = listBackupFiles(file);
  for (const name of names.slice(MAX_BACKUPS)) {
    try {
      fs.unlinkSync(path.join(backupDir(), name));
    } catch {}
  }
}

/** Save the current good file as .bak and (throttled) as a timestamped backup. */
function backupCurrent(file, previousText, options = {}) {
  if (options.backup === false) return;
  try {
    backupCurrentUnsafe(file, previousText, options);
  } catch {
    // Backups must never block a normal save (disk full, read-only backup folder).
  }
}

function backupCurrentUnsafe(file, previousText, options = {}) {
  ensureDirs();
  const base = path.basename(file);
  const parsed = tryParse(previousText);
  if (!parsed.ok) return;
  // Always refresh the quick last-good copy.
  try {
    atomicWrite(`${file}.bak`, previousText);
  } catch {}
  const now = Date.now();
  const last = lastBackupAt.get(file) || 0;
  const newest = listBackupFiles(file)[0];
  let newestText = null;
  if (newest) {
    try {
      newestText = readText(path.join(backupDir(), newest));
    } catch {}
  }
  const duplicate = newestText === previousText;
  if (!duplicate && (options.forceBackup || now - last >= MIN_BACKUP_GAP_MS || !newest)) {
    let name = `${backupFileName(file)}${stamp(now)}.json`;
    let n = 1;
    while (fs.existsSync(path.join(backupDir(), name))) name = `${backupFileName(file)}${stamp(now)}-${n++}.json`;
    try {
      atomicWrite(path.join(backupDir(), name), previousText);
      lastBackupAt.set(file, now);
    } catch {}
  }
  pruneBackups(file);
}

function readJson(file, fallback, options = {}) {
  const mainText = readText(file);
  if (mainText === null) return fallback;
  const parsed = tryParse(mainText);
  if (parsed.ok) return parsed.value;

  // Corrupt main file: keep the broken copy, then recover from backups.
  const base = path.basename(file);
  const corruptCopy = `${file}.corrupt-${stamp()}`;
  try {
    atomicWrite(corruptCopy, mainText);
  } catch {}
  recordRecovery({ file: base, kind: 'corrupt', copy: path.basename(corruptCopy) });

  const candidates = [];
  const bak = readText(`${file}.bak`);
  if (bak !== null) candidates.push({ source: `${base}.bak`, text: bak });
  for (const name of listBackupFiles(file)) {
    const text = readText(path.join(backupDir(), name));
    if (text !== null) candidates.push({ source: `backups/${name}`, text });
  }
  for (const candidate of candidates) {
    const check = tryParse(candidate.text);
    if (!check.ok) continue;
    try {
      atomicWrite(file, candidate.text);
    } catch {}
    recordRecovery({ file: base, kind: 'recovered', source: candidate.source });
    return check.value;
  }
  recordRecovery({ file: base, kind: 'reset', reason: 'no valid backup' });
  if (options.onUnrecoverable) {
    try {
      options.onUnrecoverable();
    } catch {}
  }
  return fallback;
}

function writeJson(file, value, options = {}) {
  const text = JSON.stringify(value, null, 2);
  const previous = readText(file);
  if (previous === text) {
    lastSavedAt.set(file, Date.now());
    return false;
  }
  if (previous !== null) backupCurrent(file, previous, options);
  atomicWrite(file, text, options.mode);
  lastSavedAt.set(file, Date.now());
  return true;
}

const accountsFile = () => path.join(paths.dataDir, 'accounts.json');
const settingsFile = () => path.join(paths.dataDir, 'settings.json');

/** Generic JSON data file inside the active data folder (used for playlists etc.). */
export function dataFile(name) {
  return path.join(paths.dataDir, path.basename(String(name)));
}
export function readDataJson(name, fallback) {
  return readJson(dataFile(name), fallback);
}
export function writeDataJson(name, value) {
  return writeJson(dataFile(name), value);
}

/* ------------------------------------------------------- token encryption */

const keyCache = new Map();
const keyFile = () => path.join(paths.dataDir, 'secret.key');
const keyBackupFile = () => path.join(backupDir(), 'secret.key.bak');

function validKey(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(trimmed)) return null;
  return Buffer.from(trimmed, 'hex');
}

function secretKey() {
  const dir = paths.dataDir;
  const cacheKey = `${dir}:${keyFile()}`;
  if (keyCache.has(cacheKey)) return keyCache.get(cacheKey);
  ensureDirs();
  const file = keyFile();
  const existing = readText(file);
  let key = validKey(existing);
  if (!key) {
    // Try the key backups before giving up: a lost key means lost tokens.
    const fallbacks = [readText(`${file}.bak`), readText(path.join(backupDir(), 'secret.key.bak'))];
    for (const text of fallbacks) {
      const candidate = validKey(text);
      if (candidate) {
        key = candidate;
        atomicWrite(file, candidate.toString('hex'), 0o600);
        recordRecovery({ file: 'secret.key', kind: 'recovered', source: 'key backup' });
        break;
      }
    }
  }
  if (!key) {
    const hadFile = existing !== null;
    key = crypto.randomBytes(32);
    atomicWrite(file, key.toString('hex'), 0o600);
    if (hadFile) recordRecovery({ file: 'secret.key', kind: 'reset', reason: 'invalid key file' });
  }
  // Keep a backup copy of the key so corruption of secret.key is recoverable.
  try {
    const hex = key.toString('hex');
    if (readText(`${file}.bak`) !== hex) atomicWrite(`${file}.bak`, hex, 0o600);
    if (readText(keyBackupFile()) !== hex) atomicWrite(keyBackupFile(), hex, 0o600);
  } catch {}
  keyCache.set(cacheKey, key);
  return key;
}

export function encryptSecret(plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}

export function decryptSecret(value) {
  if (!value) return '';
  if (!String(value).startsWith('v1:')) return String(value);
  const [, ivB64, tagB64, dataB64] = String(value).split(':');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

const defaultSettings = {
  prefix: '!wd',
  owners: [],
  controlChannelId: '',
  background: 1,
  volume: 1,
  // off | studio | clean | loud | elite: how hard panel audio is pushed before it goes to Discord.
  loudness: 'studio',
  // The sound the "play" command uses: any file name from sounds/ without its extension.
  customSound: '',
  // Automatically send a friend request from each account to the owner on login.
  // The target is ownerFriendId, or the first ID in owners when that is empty.
  autoFriendOwner: true,
  ownerFriendId: '',
  // Invite links/codes joined automatically when an account logs in.
  autoJoinInvites: [],
  // Elite DSP chain (gain, pan, voice changer, bleed, EQ, stereo send, song level).
  elite: normalizeElite(ELITE_DEFAULTS),
  // Discord API captcha solving (manual panel popup or an external auto-solver).
  captcha: normalizeCaptchaSettings(CAPTCHA_DEFAULTS),
};

function normalizeAccountRow(row) {
  const stored = String(row.token || '');
  return {
    migrated: Boolean(stored && !stored.startsWith('v1:')),
    account: {
      id: row.id || crypto.randomUUID(),
      name: String(row.name || 'account'),
      token: decryptSecret(stored),
      identity: normalizeIdentity(row.identity),
      autoLogin: Boolean(row.autoLogin),
      volume: typeof row.volume === 'number' ? Math.min(2, Math.max(0, row.volume)) : 1,
      autoJoin: Boolean(row.autoJoin),
      lastVoice: row.lastVoice || null,
      tag: String(row.tag || '').slice(0, 24),
      note: String(row.note || '').slice(0, 500),
      presence: row.presence && typeof row.presence === 'object' ? row.presence : null,
      addedAt: row.addedAt || Date.now(),
    },
  };
}

function serializeAccounts(rows) {
  return rows.map(row => {
    const out = {
      id: row.id,
      name: row.name,
      token: encryptSecret(row.token),
      autoLogin: Boolean(row.autoLogin),
      volume: typeof row.volume === 'number' ? row.volume : 1,
      autoJoin: Boolean(row.autoJoin),
      lastVoice: row.lastVoice || null,
      tag: String(row.tag || '').slice(0, 24),
      note: String(row.note || '').slice(0, 500),
      presence: row.presence && typeof row.presence === 'object' ? row.presence : null,
      addedAt: row.addedAt || Date.now(),
    };
    const identity = normalizeIdentity(row.identity);
    if (identity) out.identity = identity;
    return out;
  });
}

function normalizeSettings(raw) {
  const loaded = { ...defaultSettings, ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) };
  loaded.elite = normalizeElite(loaded.elite);
  loaded.captcha = normalizeCaptchaSettings(loaded.captcha);
  if (!Array.isArray(loaded.owners)) loaded.owners = [];
  if (!Array.isArray(loaded.autoJoinInvites)) loaded.autoJoinInvites = [];
  return loaded;
}

/* ------------------------------------------------------------ snapshots */

function snapshotFiles() {
  const out = {};
  for (const name of KNOWN_FILES) {
    const file = path.join(paths.dataDir, name);
    const text = readText(file);
    if (text === null) continue;
    const parsed = tryParse(text);
    if (parsed.ok) out[name] = parsed.value;
  }
  return out;
}

function snapshotMeta(snapshot, fileName, size) {
  return {
    id: snapshot.id,
    label: snapshot.label || '',
    createdAt: snapshot.createdAt || 0,
    file: fileName,
    size: size || 0,
    accounts: Array.isArray(snapshot.files?.['accounts.json']) ? snapshot.files['accounts.json'].length : 0,
    hasSettings: Boolean(snapshot.files?.['settings.json']),
    playlists: Array.isArray(snapshot.files?.['playlists.json']) ? snapshot.files['playlists.json'].length : 0,
  };
}

function readSnapshotFile(name) {
  const file = path.join(snapshotDir(), name);
  const text = readText(file);
  if (text === null) return null;
  const parsed = tryParse(text);
  if (!parsed.ok || parsed.value?.format !== 'wd0021-snapshot') return null;
  return { snapshot: parsed.value, file, size: Buffer.byteLength(text) };
}

function allSnapshots() {
  let names = [];
  try {
    names = fs.readdirSync(snapshotDir()).filter(name => name.endsWith('.json'));
  } catch {
    return [];
  }
  const rows = [];
  for (const name of names) {
    const read = readSnapshotFile(name);
    if (!read) continue;
    rows.push({ ...snapshotMeta(read.snapshot, name, read.size), name });
  }
  rows.sort((a, b) => b.createdAt - a.createdAt);
  return rows;
}

export function createSnapshot(label = '') {
  ensureDirs();
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  const snapshot = {
    format: 'wd0021-snapshot',
    version: SAVE_VERSION,
    id,
    label: String(label || '').trim().slice(0, 80),
    createdAt,
    files: snapshotFiles(),
  };
  let fileName = `${stamp(createdAt)}-${id.slice(0, 8)}.json`;
  const file = path.join(snapshotDir(), fileName);
  const text = JSON.stringify(snapshot, null, 2);
  atomicWrite(file, text);
  for (const old of allSnapshots().slice(MAX_SNAPSHOTS)) {
    if (old.name === fileName) continue;
    try {
      fs.unlinkSync(path.join(snapshotDir(), old.name));
    } catch {}
  }
  return { ...snapshotMeta(snapshot, fileName, Buffer.byteLength(text)), name: fileName };
}

export function listSnapshots() {
  return allSnapshots().map(({ name, ...meta }) => meta);
}

export function restoreSnapshot(id) {
  const wanted = String(id || '').trim();
  if (!wanted) throw new Error('Snapshot id is required.');
  const rows = allSnapshots();
  const row = rows.find(item => item.id === wanted || item.name === wanted || item.name.includes(wanted));
  if (!row) throw new Error('Snapshot not found.');
  const read = readSnapshotFile(row.name);
  if (!read) throw new Error('Snapshot is damaged and cannot be restored.');
  const files = read.snapshot.files || {};
  const restored = [];
  if (Array.isArray(files['accounts.json'])) {
    const rowsIn = files['accounts.json'];
    writeJson(accountsFile(), rowsIn, { forceBackup: true, mode: 0o600 });
    restored.push('accounts.json');
  }
  if (files['settings.json'] && typeof files['settings.json'] === 'object') {
    writeJson(settingsFile(), normalizeSettings(files['settings.json']), { forceBackup: true });
    restored.push('settings.json');
  }
  if (Array.isArray(files['playlists.json'])) {
    writeJson(dataFile('playlists.json'), files['playlists.json'], { forceBackup: true });
    restored.push('playlists.json');
  }
  if (!restored.length) throw new Error('Snapshot has no saved data files.');
  return { ok: true, id: row.id, label: row.label, createdAt: row.createdAt, restored };
}

export function deleteSnapshot(id) {
  const wanted = String(id || '').trim();
  const row = allSnapshots().find(item => item.id === wanted || item.name === wanted);
  if (!row) throw new Error('Snapshot not found.');
  try {
    fs.unlinkSync(path.join(snapshotDir(), row.name));
  } catch {
    throw new Error('Snapshot could not be deleted.');
  }
  return { ok: true, id: row.id };
}

/* ----------------------------------------------------- backups & restore */

function resolveTargetFile(fileName) {
  const clean = path.basename(String(fileName || ''));
  if (!KNOWN_FILES.includes(clean)) throw new Error('Unknown save file.');
  return { name: clean, file: path.join(paths.dataDir, clean) };
}

export function listBackups(fileName) {
  const { name, file } = resolveTargetFile(fileName);
  const rows = [];
  const bak = `${file}.bak`;
  try {
    const st = fs.statSync(bak);
    if (st.isFile()) rows.push({ id: '.bak', file: name, size: st.size, at: Math.round(st.mtimeMs) });
  } catch {}
  for (const backupName of listBackupFiles(file)) {
    const full = path.join(backupDir(), backupName);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      const match = backupName.match(/-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-\d+)?\.json$/);
      const at = match
        ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]), Number(match[7]))
        : st.mtimeMs;
      rows.push({ id: backupName, file: name, size: st.size, at: Math.round(at) });
    } catch {}
  }
  rows.sort((a, b) => b.at - a.at);
  return rows;
}

export function restoreBackup(fileName, backupId) {
  const { name, file } = resolveTargetFile(fileName);
  const wanted = String(backupId || '.bak');
  let sourceFile;
  if (wanted === '.bak' || wanted === 'last') sourceFile = `${file}.bak`;
  else {
    if (wanted !== path.basename(wanted)) throw new Error('Invalid backup name.');
    sourceFile = path.join(backupDir(), wanted);
  }
  const text = readText(sourceFile);
  if (text === null) throw new Error('Backup not found.');
  const parsed = tryParse(text);
  if (!parsed.ok) throw new Error('That backup is damaged and cannot be restored.');
  // Validate before touching the live file.
  if (name === 'accounts.json' && !Array.isArray(parsed.value)) throw new Error('That backup is not an accounts file.');
  if (name === 'settings.json' && (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value))) {
    throw new Error('That backup is not a settings file.');
  }
  if (name === 'playlists.json' && !Array.isArray(parsed.value)) throw new Error('That backup is not a playlists file.');
  const value = name === 'settings.json' ? normalizeSettings(parsed.value) : parsed.value;
  writeJson(file, value, { forceBackup: true, mode: name === 'accounts.json' ? 0o600 : undefined });
  return { ok: true, file: name, restoredFrom: wanted, accounts: Array.isArray(value) ? value.length : undefined };
}

/* ---------------------------------------------------- export and import */

function deriveExportKey(passphrase, salt) {
  return crypto.scryptSync(String(passphrase), salt, 32, { N: 16384, r: 8, p: 1 });
}

/** Turn old-style single files or full data dumps into the current bundle shape. */
function normalizeBackupPayload(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.format === 'wd0021-snapshot' && obj.files && typeof obj.files === 'object') {
    return { format: 'wd0021-backup', version: obj.version || 1, files: obj.files };
  }
  if (obj.format === 'wd0021-backup') return obj;
  // Old export / full dump: { accounts, settings, playlists }
  if (Array.isArray(obj.accounts) || obj.settings || Array.isArray(obj.playlists)) {
    const files = {};
    if (Array.isArray(obj.accounts)) files['accounts.json'] = obj.accounts;
    if (obj.settings && typeof obj.settings === 'object') files['settings.json'] = obj.settings;
    if (Array.isArray(obj.playlists)) files['playlists.json'] = obj.playlists;
    return { format: 'wd0021-backup', version: 1, files };
  }
  if (obj.files && typeof obj.files === 'object') {
    return { format: 'wd0021-backup', version: obj.version || 1, files: obj.files };
  }
  // A single exported file: accounts.json, playlists.json or settings.json.
  if (Array.isArray(obj)) {
    const looksLikePlaylists = obj.some(row => row && typeof row === 'object' && Array.isArray(row.items));
    return looksLikePlaylists
      ? { format: 'wd0021-backup', version: 1, files: { 'playlists.json': obj } }
      : { format: 'wd0021-backup', version: 1, files: { 'accounts.json': obj } };
  }
  const settingsKeys = ['prefix', 'owners', 'controlChannelId', 'background', 'volume', 'loudness', 'elite', 'customSound'];
  if (settingsKeys.some(key => key in obj)) {
    return { format: 'wd0021-backup', version: 1, files: { 'settings.json': obj } };
  }
  return null;
}

/**
 * Build a portable backup bundle.
 * Plain bundles never include account tokens. To include tokens the bundle is
 * encrypted with a passphrase (AES-256-GCM, scrypt key).
 */
export function exportBackup({ includeTokens = false, passphrase = '', label = '' } = {}) {
  const pass = String(passphrase || '');
  if (includeTokens && !pass) throw new Error('Set a passphrase to include account tokens in an export.');
  const accounts = store.loadAccounts();
  const files = {
    'accounts.json': accounts.map(row => ({ ...row, token: includeTokens ? row.token : '' })),
    'settings.json': store.loadSettings(),
    'playlists.json': readDataJson('playlists.json', []),
  };
  const payload = {
    format: 'wd0021-backup',
    app: 'WD0021',
    version: SAVE_VERSION,
    createdAt: new Date().toISOString(),
    label: String(label || '').trim().slice(0, 80),
    includesTokens: Boolean(includeTokens),
    files,
  };
  if (pass) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', deriveExportKey(pass, salt), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    return JSON.stringify({
      format: 'wd0021-encrypted-backup',
      version: SAVE_VERSION,
      kdf: 'scrypt',
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    }, null, 2);
  }
  return JSON.stringify(payload, null, 2);
}

function decryptExport(obj, passphrase) {
  if (obj.format !== 'wd0021-encrypted-backup') return obj;
  if (obj.kdf !== 'scrypt' || !obj.salt || !obj.iv || !obj.tag || !obj.data) {
    throw new Error('This backup file is not valid.');
  }
  if (!passphrase) throw new Error('This backup is encrypted. Enter its passphrase to import it.');
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveExportKey(passphrase, Buffer.from(obj.salt, 'base64')),
      Buffer.from(obj.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(obj.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(obj.data, 'base64')), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch {
    throw new Error('Wrong passphrase or damaged backup file.');
  }
}

/**
 * Import a backup bundle (plain or encrypted).
 * mode 'replace' overwrites all data; mode 'merge' keeps current data and adds/updates.
 */
export function importBackup(input, { passphrase = '', mode = 'merge' } = {}) {
  let obj = input;
  if (typeof input === 'string') {
    const parsed = tryParse(input);
    if (!parsed.ok) throw new Error('That file is not valid JSON.');
    obj = parsed.value;
  }
  if (!obj || typeof obj !== 'object') throw new Error('That file is not a WD0021 backup.');
  obj = decryptExport(obj, String(passphrase || ''));
  obj = normalizeBackupPayload(obj);
  if (!obj) throw new Error('That file is not a WD0021 backup.');
  if (!obj.files || typeof obj.files !== 'object') throw new Error('The backup has no saved data.');
  const incomingAccounts = Array.isArray(obj.files['accounts.json'])
    ? obj.files['accounts.json'].filter(row => row && typeof row === 'object').map(row => normalizeAccountRow(row).account)
    : [];
  const incomingSettings = obj.files['settings.json'] && typeof obj.files['settings.json'] === 'object'
    ? normalizeSettings(obj.files['settings.json'])
    : null;
  const incomingPlaylists = Array.isArray(obj.files['playlists.json'])
    ? obj.files['playlists.json'].filter(row => row && typeof row === 'object' && typeof row.name === 'string')
    : null;
  const useMode = mode === 'replace' ? 'replace' : 'merge';
  const summary = {
    ok: true,
    mode: useMode,
    accounts: { added: 0, updated: 0, skipped: 0 },
    settings: Boolean(incomingSettings),
    playlists: { added: 0, updated: 0 },
  };

  if (useMode === 'replace') {
    if (Array.isArray(obj.files['accounts.json'])) {
      const rows = incomingAccounts;
      summary.accounts.added = rows.length;
      store.saveAccounts(rows);
    }
    if (incomingSettings) store.saveSettings(incomingSettings);
    if (incomingPlaylists) writeDataJson('playlists.json', incomingPlaylists);
    return summary;
  }

  // merge: accounts
  const currentAccounts = store.loadAccounts();
  const byId = new Map(currentAccounts.map(row => [row.id, row]));
  for (const row of incomingAccounts) {
    const existing = byId.get(row.id);
    if (existing) {
      const merged = { ...existing };
      for (const key of ['name', 'autoLogin', 'volume', 'autoJoin', 'lastVoice', 'tag', 'note', 'presence', 'addedAt', 'identity']) {
        if (row[key] !== undefined && row[key] !== null) merged[key] = row[key];
      }
      if (row.token) merged.token = row.token;
      Object.assign(existing, merged);
      summary.accounts.updated += 1;
    } else {
      byId.set(row.id, row);
      currentAccounts.push(row);
      summary.accounts.added += 1;
    }
  }
  if (summary.accounts.added || summary.accounts.updated) store.saveAccounts(currentAccounts);

  // merge: settings (top-level keys from the backup win)
  if (incomingSettings) {
    const current = store.loadSettings();
    store.saveSettings({ ...current, ...incomingSettings, elite: incomingSettings.elite });
  }

  // merge: playlists by id, then by name
  if (incomingPlaylists) {
    const current = readDataJson('playlists.json', []);
    const list = Array.isArray(current) ? current.slice() : [];
    for (const row of incomingPlaylists) {
      const index = list.findIndex(p => p.id === row.id) >= 0
        ? list.findIndex(p => p.id === row.id)
        : list.findIndex(p => p.name === row.name);
      if (index >= 0) {
        list[index] = { ...list[index], ...row };
        summary.playlists.updated += 1;
      } else {
        list.push(row);
        summary.playlists.added += 1;
      }
    }
    writeDataJson('playlists.json', list);
  }
  return summary;
}

/* --------------------------------------------------------------- info */

export function saveInfo() {
  const files = KNOWN_FILES.map(name => {
    const file = path.join(paths.dataDir, name);
    let exists = false;
    let size = 0;
    let updatedAt = 0;
    try {
      const st = fs.statSync(file);
      exists = st.isFile();
      size = st.size;
      updatedAt = Math.round(lastSavedAt.get(file) || st.mtimeMs);
    } catch {}
    return { name, exists, size, updatedAt, backups: listBackups(name).length };
  });
  return {
    version: SAVE_VERSION,
    dataDir: paths.dataDir,
    backupsDir: backupDir(),
    atomic: true,
    files,
    snapshots: allSnapshots().length,
    keyBackedUp: Boolean(readText(`${keyFile()}.bak`) && readText(keyBackupFile())),
    recovery: recoveryEvents.slice(),
  };
}

export function consumeRecovery() {
  return recoveryEvents.splice(0, recoveryEvents.length);
}

export const store = {
  loadAccounts() {
    const rows = readJson(accountsFile(), [], { onUnrecoverable: () => {} });
    if (!Array.isArray(rows)) return [];
    let migrated = false;
    const accounts = rows.map(row => {
      const { migrated: rowMigrated, account } = normalizeAccountRow(row || {});
      if (rowMigrated) migrated = true;
      return account;
    });
    // First-load legacy migration: never keep a plaintext-token backup around.
    if (migrated) writeJson(accountsFile(), serializeAccounts(accounts), { backup: false, mode: 0o600 });
    return accounts;
  },
  saveAccounts(rows) {
    writeJson(accountsFile(), serializeAccounts(rows), { mode: 0o600 });
  },
  loadSettings() {
    return normalizeSettings(readJson(settingsFile(), {}));
  },
  saveSettings(settings) {
    writeJson(settingsFile(), normalizeSettings(settings));
  },
  info: saveInfo,
  consumeRecovery,
  listBackups,
  restoreBackup,
  createSnapshot,
  listSnapshots,
  restoreSnapshot,
  deleteSnapshot,
  exportBackup,
  importBackup,
};

export function maskToken(token) {
  if (!token) return '';
  if (token.length <= 12) return '••••';
  return `${token.slice(0, 4)}••••••${token.slice(-4)}`;
}
