import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8129;
const base = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-cap-api-'));

const waitFor = async (fn, label, timeout = 8000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise(r => setTimeout(r, 40));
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

test('WD0021 captcha HTTP API', async t => {
  server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(PORT),
      WD0021_MOCK: '1',
      WD0021_QR_MOCK: '1',
      WD0021_MOCK_CAPTCHA_FRIEND: '1',
      WD0021_MOCK_CAPTCHA_INVITE: '1',
      WD0021_FRIEND_MS: '999999',
      WD0021_AUTOJOIN_SERVER_MS: '999999',
      WD0021_DATA_DIR: dataDir,
    },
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

  await t.test('captcha settings save, normalize and load', async () => {
    const created = await request('POST', '/api/accounts', { name: 'cap acc', token: 'mock-token-cap-api', autoLogin: true });
    accountId = created.data.account.id;
    await waitFor(async () => (await request('GET', '/api/state')).data.accounts[0]?.status === 'online', 'online');
    const patch = await request('PATCH', '/api/settings', {
      ownerFriendId: '777000111',
      autoFriendOwner: false,
      captcha: { provider: 'CAPSOLVER', apiKey: '  my-key  ', timeoutSec: 5, panelFallback: false },
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.data.captcha.provider, 'capsolver');
    assert.equal(patch.data.captcha.apiKey, 'my-key');
    assert.equal(patch.data.captcha.timeoutSec, 30);
    assert.equal(patch.data.captcha.panelFallback, false);
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.settings.captcha.provider, 'capsolver');
    // back to the panel popup for the captcha flow tests
    const manual = await request('PATCH', '/api/settings', {
      captcha: { provider: 'manual', apiKey: '', timeoutSec: 120, panelFallback: true },
    });
    assert.equal(manual.data.captcha.provider, 'manual');
    assert.equal(manual.data.captcha.apiKey, '');
    assert.equal(manual.data.captcha.timeoutSec, 120);
  });

  await t.test('friend request captcha is exposed, solved and retried over HTTP', async () => {
    const actionPromise = request('POST', `/api/accounts/${accountId}/action`, { type: 'friend-owner' });
    await waitFor(async () => (await request('GET', '/api/captcha/pending')).data.pending.length === 1, 'friend captcha pending');
    const pending = (await request('GET', '/api/captcha/pending')).data.pending;
    assert.equal(pending[0].sitekey, 'api-friend-site');
    assert.equal(pending[0].rqdata, 'api-friend-rq');
    assert.equal(pending[0].action, 'friend request to the owner');
    assert.equal(pending[0].accountId, accountId);
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.captcha.length, 1);
    assert.equal(state.captcha[0].id, pending[0].id);
    assert.equal(state.captcha[0].sitekey, 'api-friend-site');
    assert.equal(state.captcha[0].rqtoken, undefined);

    const empty = await request('POST', `/api/captcha/${pending[0].id}`, { key: '   ' });
    assert.equal(empty.status, 400);

    const answered = await request('POST', `/api/captcha/${pending[0].id}`, { key: 'HTTP-FRIEND-TOKEN' });
    assert.equal(answered.status, 200);
    assert.equal(answered.data.ok, true);
    const action = await actionPromise;
    assert.equal(action.status, 200);
    assert.equal(action.data.status, 'sent');
    assert.deepEqual((await request('GET', '/api/captcha/pending')).data.pending, []);
  });

  await t.test('join server captcha is solved and the invite is accepted', async () => {
    const actionPromise = request('POST', `/api/accounts/${accountId}/action`, {
      type: 'join-server', invite: 'discord.gg/apiinvite',
    });
    await waitFor(async () => (await request('GET', '/api/captcha/pending')).data.pending.length === 1, 'invite captcha pending');
    const pending = (await request('GET', '/api/captcha/pending')).data.pending[0];
    assert.equal(pending.sitekey, 'api-invite-site');
    assert.equal(pending.action, 'join server apiinvite');
    const answered = await request('POST', `/api/captcha/${pending.id}`, { key: 'HTTP-INVITE-TOKEN' });
    assert.equal(answered.status, 200);
    const action = await actionPromise;
    assert.equal(action.status, 200);
    assert.equal(action.data.ok, true);
    assert.equal(action.data.code, 'apiinvite');
    assert.match(action.data.guild, /Joined apiinvite/);
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].guilds, 2);
  });

  await t.test('cancelling a captcha fails the pending action cleanly', async () => {
    const actionPromise = request('POST', `/api/accounts/${accountId}/action`, {
      type: 'join-server', invite: 'discord.gg/nope',
    });
    await waitFor(async () => (await request('GET', '/api/captcha/pending')).data.pending.length === 1, 'cancel captcha pending');
    const pending = (await request('GET', '/api/captcha/pending')).data.pending[0];
    const cancelled = await request('POST', `/api/captcha/${pending.id}/cancel`, {});
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.ok, true);
    const action = await actionPromise;
    assert.equal(action.status, 400);
    assert.match(action.data.error, /cancelled|captcha/i);
    assert.deepEqual((await request('GET', '/api/captcha/pending')).data.pending, []);
  });

  await t.test('unknown captcha ids answer 400 and the log records captcha events', async () => {
    assert.equal((await request('POST', '/api/captcha/no-such-id', { key: 'x' })).status, 400);
    assert.equal((await request('POST', '/api/captcha/no-such-id/cancel', {})).status, 400);
    const state = (await request('GET', '/api/state')).data;
    const text = state.logs.map(l => l.text).join('\n');
    assert.match(text, /Captcha required for cap acc: friend request to the owner/i);
    assert.match(text, /Captcha solved for cap acc: friend request to the owner/i);
    assert.match(text, /Captcha cancelled for cap acc: join server nope/i);
  });

  await t.test('avatar and username edits work through the profile endpoint with the captcha layer active', async () => {
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=';
    const res = await request('POST', `/api/accounts/${accountId}/profile`, {
      username: 'cap_api_name', password: 'secret-password', avatar: tinyPng,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.applied.sort(), ['avatar', 'username']);
    assert.equal(res.data.profile.username, 'cap_api_name');
    assert.match(res.data.profile.avatar, /^data:image\/png;base64,/);
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].user.username, 'cap_api_name');
    assert.match(state.accounts[0].user.avatar, /^data:image\/png;base64,/);
  });
});
