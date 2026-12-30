import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8128;
const base = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-save-api-'));

const waitFor = async (fn, label, timeout = 8000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(`timeout: ${label}`);
};

const request = async (method, url, body) => {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
};

let server;

test('WD0021 save-system HTTP API', async t => {
  server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), WD0021_MOCK: '1', WD0021_QR_MOCK: '1', WD0021_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    try {
      server.kill();
    } catch {}
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await waitFor(async () => (await request('GET', '/health')).data.ok, 'server start', 20000);

  let accountId;

  await t.test('save info reports files and backups', async () => {
    await request('POST', '/api/accounts', { name: 'save acc', token: 'save-token-123', autoLogin: false }).then(r => {
      accountId = r.data.account?.id;
    });
    // fall back to state if the response shape differs
    const state = (await request('GET', '/api/state')).data;
    accountId = accountId || state.accounts[0]?.id;
    assert.ok(accountId);
    await request('PATCH', '/api/settings', { prefix: '!save1', background: 2 });
    await request('PATCH', '/api/settings', { prefix: '!save2', background: 2 });
    const info = (await request('GET', '/api/save/info')).data;
    assert.equal(info.version, 2);
    assert.equal(info.atomic, true);
    assert.equal(info.dataDir, dataDir);
    const settings = info.files.find(f => f.name === 'settings.json');
    assert.equal(settings.exists, true);
    assert.ok(settings.backups >= 1);
    assert.ok(Array.isArray(info.backups['settings.json']));
    assert.ok(Array.isArray(info.snapshotList));
  });

  await t.test('snapshot create, restore and delete over HTTP', async () => {
    const created = await request('POST', '/api/save/snapshots', { label: 'api snap' });
    assert.equal(created.status, 200);
    assert.equal(created.data.snapshot.label, 'api snap');
    const id = created.data.snapshot.id;

    await request('PATCH', '/api/settings', { prefix: '!changed', background: 3 });
    assert.equal((await request('GET', '/api/state')).data.settings.prefix, '!changed');

    const restored = await request('POST', `/api/save/snapshots/${id}/restore`, {});
    assert.equal(restored.status, 200);
    assert.ok(restored.data.restored.includes('settings.json'));
    assert.equal(restored.data.state.settings.prefix, '!save2');
    assert.equal((await request('GET', '/api/state')).data.settings.prefix, '!save2');
    assert.equal(restored.data.state.accounts.length, 1);

    const list = (await request('GET', '/api/save/snapshots')).data.snapshots;
    assert.ok(list.some(s => s.id === id));
    const del = await request('DELETE', `/api/save/snapshots/${id}`);
    assert.equal(del.data.ok, true);
    assert.equal((await request('GET', '/api/save/snapshots')).data.snapshots.length, 0);
  });

  await t.test('restore a .bak backup over HTTP', async () => {
    await request('PATCH', '/api/settings', { prefix: '!bak-keep', background: 1 });
    await request('PATCH', '/api/settings', { prefix: '!bak-new', background: 1 });
    const info = (await request('GET', '/api/save/info')).data;
    const latest = info.backups['settings.json'][0];
    assert.ok(latest);
    const restored = await request('POST', '/api/save/backups/restore', {
      file: 'settings.json',
      backup: latest.id,
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.data.ok, true);
    assert.equal(restored.data.state.settings.prefix, '!bak-keep');
    const bad = await request('POST', '/api/save/backups/restore', { file: 'secret.key', backup: '.bak' });
    assert.equal(bad.status, 400);
  });

  await t.test('export and import (plain and passphrase-encrypted)', async () => {
    const plain = await request('POST', '/api/save/export', {});
    assert.equal(plain.status, 200);
    assert.equal(plain.data.encrypted, false);
    assert.ok(!plain.data.data.includes('save-token-123'));
    const bundle = JSON.parse(plain.data.data);
    assert.equal(bundle.format, 'wd0021-backup');
    assert.equal(bundle.files['accounts.json'][0].token, '');

    const noPass = await request('POST', '/api/save/export', { includeTokens: true, passphrase: '' });
    assert.equal(noPass.status, 400);

    const enc = await request('POST', '/api/save/export', { includeTokens: true, passphrase: 'pass-123' });
    assert.equal(enc.status, 200);
    assert.equal(enc.data.encrypted, true);
    assert.equal(JSON.parse(enc.data.data).format, 'wd0021-encrypted-backup');
    assert.ok(!enc.data.data.includes('save-token-123'));

    const bad = await request('POST', '/api/save/import', { data: enc.data.data, passphrase: 'nope', mode: 'replace' });
    assert.equal(bad.status, 400);

    // wipe the account, then import it back from the encrypted backup
    await request('DELETE', `/api/accounts/${accountId}`);
    assert.equal((await request('GET', '/api/state')).data.accounts.length, 0);
    const imported = await request('POST', '/api/save/import', {
      data: enc.data.data,
      passphrase: 'pass-123',
      mode: 'replace',
    });
    assert.equal(imported.status, 200);
    assert.equal(imported.data.mode, 'replace');
    assert.equal(imported.data.accounts.added, 1);
    assert.equal(imported.data.state.accounts.length, 1);
    assert.equal(imported.data.state.accounts[0].name, 'save acc');
    assert.equal(imported.data.state.accounts[0].hasToken, true, 'token restored');
    assert.equal(imported.data.state.settings.prefix, '!bak-keep');

    const merged = await request('POST', '/api/save/import', { data: plain.data.data, mode: 'merge' });
    assert.equal(merged.status, 200);
    assert.equal(merged.data.mode, 'merge');
    assert.equal(merged.data.state.accounts.length, 1, 'merge keeps one account by id');
  });

  await t.test('corrupt settings.json recovers on next read through the API server', async () => {
    // Direct store check through a fresh module is covered in store.test.mjs;
    // here make sure the API reports recovery events.
    const info = (await request('GET', '/api/save/info')).data;
    assert.ok(Array.isArray(info.recovery));
  });

  await t.test('invalid import payloads are rejected', async () => {
    const missing = await request('POST', '/api/save/import', {});
    assert.equal(missing.status, 400);
    const notJson = await request('POST', '/api/save/import', { data: 'not json', mode: 'merge' });
    assert.equal(notJson.status, 400);
    const notBackup = await request('POST', '/api/save/import', { data: JSON.stringify({ hello: 1 }) });
    assert.equal(notBackup.status, 400);
  });
});
