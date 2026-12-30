import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-store-'));
process.env.WD0021_DATA_DIR = path.join(baseDir, 'boot');
const storeMod = await import('../src/store.js');
const { store, paths, dataFile, readDataJson, writeDataJson, encryptSecret, decryptSecret } = storeMod;

let dirCounter = 0;
const freshDir = name => {
  const dir = path.join(baseDir, `${name}-${++dirCounter}`);
  fs.mkdirSync(dir, { recursive: true });
  process.env.WD0021_DATA_DIR = dir;
  return dir;
};

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

test('save system', async t => {
  t.after(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  await t.test('atomic writes, last-good copy and rolling backups', () => {
    const dir = freshDir('backups');
    store.saveSettings({ prefix: '!one', background: 1 });
    store.saveSettings({ prefix: '!two', background: 2 });
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).prefix, '!two');
    const bak = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json.bak'), 'utf8'));
    assert.equal(bak.prefix, '!one');
    const backups = store.listBackups('settings.json');
    assert.ok(backups.length >= 1, 'rolling backup created');
    assert.ok(fs.existsSync(path.join(dir, 'backups', backups[0].id)), 'backup file exists');
    assert.equal(readDataJson('settings.json', null).prefix, '!two');
    // no temp files left behind
    const leftovers = fs.readdirSync(dir).filter(name => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  });

  await t.test('corrupt file recovers from the last-good backup', () => {
    const dir = freshDir('recover');
    store.saveSettings({ prefix: '!good', background: 2 });
    store.saveSettings({ prefix: '!newer', background: 3 });
    fs.writeFileSync(path.join(dir, 'settings.json'), '{ this is not json');
    storeMod.consumeRecovery();
    const loaded = store.loadSettings();
    assert.equal(loaded.prefix, '!good', 'recovered the previous good version');
    // main file was repaired, broken copy kept
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).prefix, '!good');
    assert.ok(fs.readdirSync(dir).some(name => name.startsWith('settings.json.corrupt-')));
    const events = storeMod.consumeRecovery();
    assert.ok(events.some(e => e.kind === 'corrupt' && e.file === 'settings.json'));
    assert.ok(events.some(e => e.kind === 'recovered' && e.file === 'settings.json'));
  });

  await t.test('corrupt file with bad .bak recovers from a timestamped backup', () => {
    const dir = freshDir('recover-rolled');
    store.saveSettings({ prefix: '!rolled', background: 1 });
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'backups', 'settings-2026-01-02T03-04-05-678Z.json'),
      JSON.stringify({ prefix: '!from-backup', background: 1 }),
    );
    fs.writeFileSync(path.join(dir, 'settings.json'), 'nope');
    fs.writeFileSync(path.join(dir, 'settings.json.bak'), 'also nope');
    const loaded = store.loadSettings();
    assert.equal(loaded.prefix, '!from-backup');
    assert.equal(store.listBackups('settings.json').length >= 1, true);
  });

  await t.test('unrecoverable corrupt file falls back safely and keeps the broken copy', () => {
    const dir = freshDir('unrecoverable');
    fs.writeFileSync(path.join(dir, 'settings.json'), 'not json at all');
    const loaded = store.loadSettings();
    assert.equal(loaded.prefix, '!wd');
    assert.ok(fs.readdirSync(dir).some(name => name.startsWith('settings.json.corrupt-')));
  });

  await t.test('accounts stay encrypted, legacy tokens migrate without a plaintext backup', () => {
    const dir = freshDir('legacy');
    fs.writeFileSync(
      path.join(dir, 'accounts.json'),
      JSON.stringify([{ id: 'old', name: 'legacy', token: 'legacy-token-123', autoLogin: false, addedAt: 1 }]),
    );
    const rows = store.loadAccounts();
    assert.equal(rows[0].token, 'legacy-token-123');
    const raw = fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8');
    assert.ok(!raw.includes('legacy-token-123'));
    assert.match(raw, /v1:/);
    // No file under the data dir may hold the plaintext token.
    const walk = folder =>
      fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(folder, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
      });
    for (const file of walk(dir)) {
      assert.ok(!fs.readFileSync(file, 'utf8').includes('legacy-token-123'), `plaintext token leaked to ${file}`);
    }
    store.saveAccounts(rows);
    const bak = fs.readFileSync(path.join(dir, 'accounts.json.bak'), 'utf8');
    assert.ok(!bak.includes('legacy-token-123'));
  });

  await t.test('secret.key recovers from its backup copy', async () => {
    const dir = freshDir('key');
    const first = await import(`../src/store.js?keytest=${Date.now()}`);
    first.store.saveAccounts([{ id: 'a1', name: 'acc', token: 'super-secret-token', autoLogin: false }]);
    const cipher = JSON.parse(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8'))[0].token;
    assert.match(cipher, /^v1:/);
    assert.ok(fs.existsSync(path.join(dir, 'secret.key.bak')));
    assert.ok(fs.existsSync(path.join(dir, 'backups', 'secret.key.bak')));
    fs.writeFileSync(path.join(dir, 'secret.key'), 'garbage-not-a-key');
    const second = await import(`../src/store.js?keytest=${Date.now()}b`);
    const rows = second.store.loadAccounts();
    assert.equal(rows[0].token, 'super-secret-token', 'token decrypted after key recovery');
    const recovered = second.store.consumeRecovery();
    assert.ok(recovered.some(e => e.file === 'secret.key' && e.kind === 'recovered'));
    assert.equal(second.decryptSecret(cipher), 'super-secret-token');
  });

  await t.test('snapshots capture, list, restore and delete', () => {
    freshDir('snapshots');
    store.saveSettings({ prefix: '!snap', background: 2 });
    store.saveAccounts([{ id: 's1', name: 'snap acc', token: 'tok-snap', autoLogin: true, volume: 0.5 }]);
    writeDataJson('playlists.json', [{ id: 'p1', name: 'Set', items: ['ding'] }]);
    const snap = store.createSnapshot('before change');
    assert.equal(snap.label, 'before change');
    assert.equal(snap.accounts, 1);
    assert.equal(snap.playlists, 1);
    assert.equal(snap.hasSettings, true);
    assert.equal(fs.readFileSync(path.join(paths.dataDir, 'accounts.json'), 'utf8').includes('tok-snap'), false);

    store.saveSettings({ prefix: '!changed', background: 3 });
    store.saveAccounts([{ id: 's2', name: 'other', token: 'tok-other', autoLogin: false }]);
    writeDataJson('playlists.json', []);

    const list = store.listSnapshots();
    assert.equal(list.length, 1);
    const restored = store.restoreSnapshot(snap.id);
    assert.deepEqual(restored.restored.sort(), ['accounts.json', 'playlists.json', 'settings.json']);
    assert.equal(store.loadSettings().prefix, '!snap');
    const rows = store.loadAccounts();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'snap acc');
    assert.equal(rows[0].token, 'tok-snap');
    assert.equal(readDataJson('playlists.json', []).length, 1);
    // restoring created a safety backup of the replaced state
    assert.ok(store.listBackups('accounts.json').length >= 1);

    store.deleteSnapshot(snap.id);
    assert.equal(store.listSnapshots().length, 0);
    assert.throws(() => store.restoreSnapshot(snap.id), /not found/i);
  });

  await t.test('plain export leaves tokens out and merge import applies it', () => {
    const dirA = freshDir('export-plain');
    store.saveSettings({ prefix: '!fromA', background: 2 });
    store.saveAccounts([
      { id: 'acc-1', name: 'alpha', token: 'token-alpha', autoLogin: true, volume: 0.7, tag: 'main', note: 'hi' },
    ]);
    writeDataJson('playlists.json', [{ id: 'pl1', name: 'Mix', items: ['ding'] }]);
    assert.throws(() => store.exportBackup({ includeTokens: true, passphrase: '' }), /passphrase/i);
    const text = store.exportBackup({});
    const bundle = JSON.parse(text);
    assert.equal(bundle.format, 'wd0021-backup');
    assert.equal(bundle.includesTokens, false);
    assert.equal(bundle.files['accounts.json'][0].token, '');
    assert.ok(!text.includes('token-alpha'), 'plain export has no token');

    freshDir('import-plain');
    store.saveSettings({ prefix: '!keep', background: 1, owners: ['999'] });
    store.saveAccounts([{ id: 'acc-1', name: 'existing', token: 'existing-token', autoLogin: false }]);
    const summary = store.importBackup(text, { mode: 'merge' });
    assert.equal(summary.mode, 'merge');
    assert.equal(summary.accounts.updated, 1);
    const rows = store.loadAccounts();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'alpha');
    assert.equal(rows[0].token, 'existing-token', 'empty token in backup keeps the existing token');
    assert.equal(rows[0].tag, 'main');
    assert.equal(store.loadSettings().prefix, '!fromA');
    assert.equal(readDataJson('playlists.json', []).length, 1);
    assert.ok(dirA);
  });

  await t.test('passphrase export encrypts tokens and import round-trips them', () => {
    freshDir('export-enc');
    store.saveAccounts([{ id: 'e1', name: 'secret acc', token: 'token-enc-123', autoLogin: true }]);
    store.saveSettings({ prefix: '!enc', background: 3 });
    const text = store.exportBackup({ includeTokens: true, passphrase: 'hunter2' });
    const envelope = JSON.parse(text);
    assert.equal(envelope.format, 'wd0021-encrypted-backup');
    assert.ok(!text.includes('token-enc-123'));
    assert.ok(!text.includes('secret acc'));
    assert.equal(envelope.kdf, 'scrypt');

    freshDir('import-enc');
    assert.throws(() => store.importBackup(text, { passphrase: '' }), /encrypted/i);
    assert.throws(() => store.importBackup(text, { passphrase: 'wrong' }), /Wrong passphrase/i);
    const summary = store.importBackup(text, { passphrase: 'hunter2', mode: 'replace' });
    assert.equal(summary.mode, 'replace');
    const rows = store.loadAccounts();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'secret acc');
    assert.equal(rows[0].token, 'token-enc-123');
    assert.equal(store.loadSettings().prefix, '!enc');
    const rawDisk = fs.readFileSync(path.join(paths.dataDir, 'accounts.json'), 'utf8');
    assert.ok(!rawDisk.includes('token-enc-123'));
  });

  await t.test('restoreBackup validates and restores a specific file', () => {
    const dir = freshDir('restore-file');
    store.saveSettings({ prefix: '!first', background: 1 });
    store.saveSettings({ prefix: '!second', background: 2 });
    assert.throws(() => store.restoreBackup('unknown.json', '.bak'), /Unknown save file/);
    assert.throws(() => store.restoreBackup('settings.json', '../secret.key'), /Invalid backup/);
    const result = store.restoreBackup('settings.json', '.bak');
    assert.equal(result.ok, true);
    assert.equal(store.loadSettings().prefix, '!first');
    assert.ok(fs.existsSync(path.join(dir, 'settings.json')));
  });

  await t.test('saveInfo reports files, backups and recovery events', () => {
    freshDir('info');
    store.saveSettings({ prefix: '!info', background: 1 });
    store.saveSettings({ prefix: '!info2', background: 1 });
    const info = store.info();
    assert.equal(info.version, 2);
    assert.equal(info.atomic, true);
    assert.equal(info.dataDir, paths.dataDir);
    const settings = info.files.find(f => f.name === 'settings.json');
    assert.equal(settings.exists, true);
    assert.ok(settings.backups >= 1);
    assert.ok(settings.updatedAt > 0);
    assert.ok(Array.isArray(info.recovery));
  });

  await t.test('encrypt/decrypt helpers round-trip and fail closed', () => {
    freshDir('crypto');
    const enc = encryptSecret('abc-123');
    assert.match(enc, /^v1:/);
    assert.equal(decryptSecret(enc), 'abc-123');
    const parts = enc.split(':');
    parts[2] = Buffer.from('0'.repeat(22), 'base64').toString('base64');
    assert.equal(decryptSecret(parts.join(':')), '');
    assert.equal(decryptSecret('plain'), 'plain');
  });

  await t.test('hand-edited files with BOM, UTF-16 or trailing commas still load', () => {
    const dir = freshDir('editor-compat');
    const json = JSON.stringify({ prefix: '!bom', background: 2, owners: ['1'] });
    fs.writeFileSync(path.join(dir, 'settings.json'), '﻿' + json);
    assert.equal(store.loadSettings().prefix, '!bom');
    fs.writeFileSync(path.join(dir, 'settings.json'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, 'utf16le')]));
    assert.equal(store.loadSettings().prefix, '!bom');
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"prefix":"!comma","owners":["1",],}');
    const loaded = store.loadSettings();
    assert.equal(loaded.prefix, '!comma');
    assert.deepEqual(loaded.owners, ['1']);
  });

  await t.test('import accepts older backup shapes (single files and full dumps)', () => {
    freshDir('legacy-import');
    // Bare accounts.json with plaintext tokens
    const accountsRaw = JSON.stringify([{ id: 'l1', name: 'legacy friend', token: 'legacy-tok', autoLogin: false }]);
    const summary1 = store.importBackup(accountsRaw, { mode: 'replace' });
    assert.equal(summary1.accounts.added, 1);
    assert.equal(store.loadAccounts()[0].token, 'legacy-tok');
    assert.equal(store.loadAccounts()[0].name, 'legacy friend');

    // Bare settings.json
    const settingsRaw = JSON.stringify({ prefix: '!old', owners: ['42'], background: 3 });
    store.importBackup(settingsRaw, { mode: 'merge' });
    assert.equal(store.loadSettings().prefix, '!old');
    assert.equal(store.loadSettings().background, 3);

    // Bare playlists.json
    const playlistsRaw = JSON.stringify([{ id: 'oldp', name: 'Old Set', items: ['ding'] }]);
    store.importBackup(playlistsRaw, { mode: 'merge' });
    assert.equal(readDataJson('playlists.json', [])[0].name, 'Old Set');

    // Full dump shape { accounts, settings, playlists }
    const dump = JSON.stringify({
      accounts: [{ id: 'l2', name: 'dump acc', token: '', autoLogin: false }],
      settings: { prefix: '!dump' },
      playlists: [{ id: 'p2', name: 'Dump Set', items: ['ding'] }],
    });
    const merged = store.importBackup(dump, { mode: 'merge' });
    assert.equal(merged.accounts.added, 1);
    assert.equal(store.loadAccounts().length, 2);
    assert.equal(store.loadSettings().prefix, '!dump');
    assert.ok(readDataJson('playlists.json', []).some(p => p.name === 'Dump Set'));
  });

  await t.test('dataFile stays inside the data folder', () => {
    freshDir('paths');
    assert.equal(dataFile('../evil.json'), path.join(paths.dataDir, 'evil.json'));
  });
});
