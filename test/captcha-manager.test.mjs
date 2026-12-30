import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.WD0021_MOCK = '1';
process.env.WD0021_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-captcha-mgr-'));
process.env.WD0021_FRIEND_MS = '999999';
process.env.WD0021_AUTOJOIN_SERVER_MS = '999999';
process.env.WD0021_CAPTCHA_POLL_MS = '2';

const { Manager } = await import('../src/manager.js');

const waitFor = async (fn, label, timeout = 4000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 15));
  }
  throw new Error(`timeout: ${label}`);
};

test('captcha in manager: friend request, invite join, profile and auto-solve', async t => {
  const manager = new Manager();
  manager.settings = {
    ...manager.settings,
    autoFriendOwner: false,
    ownerFriendId: '999000111',
    captcha: { provider: 'manual', apiKey: '', timeoutSec: 180, panelFallback: true },
  };
  const added = manager.addAccount({ name: 'bot one', token: 'mock-token-cap', autoLogin: false });
  await manager.start(added.id);
  await waitFor(() => manager.accounts.get(added.id).status === 'online', 'online');
  const account = manager.accounts.get(added.id);
  const client = account.client;

  await t.test('client options include a captcha solver and state exposes pending list', () => {
    assert.equal(typeof client.options.captchaSolver, 'function');
    assert.equal(client.options.captchaRetryLimit, 5);
    assert.deepEqual(manager.snapshot().captcha, []);
  });

  await t.test('friend request captcha opens a pending prompt, resolves and sends', async () => {
    client.__mock.captchaNext = {
      service: 'hcaptcha', sitekey: 'site-friend', rqdata: 'rq-friend', session: 'sess-friend',
    };
    const call = manager.sendOwnerFriendRequest(account, { log: false });
    await waitFor(() => manager.snapshot().captcha.length === 1, 'captcha pending');
    const pending = manager.snapshot().captcha[0];
    assert.equal(pending.sitekey, 'site-friend');
    assert.equal(pending.rqdata, 'rq-friend');
    assert.equal(pending.accountId, added.id);
    assert.equal(pending.action, 'friend request to the owner');
    assert.match(pending.service, /hcaptcha/);
    manager.captcha.resolve(pending.id, 'FRIEND-TOKEN');
    const result = await call;
    assert.equal(result.ok, true);
    assert.equal(result.status, 'sent');
    assert.deepEqual(client.__mock.captchaTokens, ['FRIEND-TOKEN']);
    assert.deepEqual(manager.snapshot().captcha, []);
    assert.equal(manager.accounts.get(added.id).friendOwner.status, 'sent');
  });

  await t.test('join server captcha opens a prompt labelled with the invite and joins', async () => {
    client.__mock.captchaNext = { service: 'hcaptcha', sitekey: 'site-join', rqdata: 'rq-join' };
    const call = manager.joinServer(account, 'discord.gg/abc123');
    await waitFor(() => manager.snapshot().captcha.length === 1, 'join captcha pending');
    const pending = manager.snapshot().captcha[0];
    assert.equal(pending.action, 'join server abc123');
    manager.captcha.resolve(pending.id, 'JOIN-TOKEN');
    const result = await call;
    assert.equal(result.ok, true);
    assert.equal(result.code, 'abc123');
    assert.equal(client.__mock.captchaTokens.at(-1), 'JOIN-TOKEN');
  });

  await t.test('cancelling the captcha rejects the action with a clear error', async () => {
    client.__mock.captchaNext = { service: 'hcaptcha', sitekey: 'site-cancel' };
    const call = manager.joinServer(account, 'discord.gg/cancelme');
    await waitFor(() => manager.snapshot().captcha.length === 1, 'cancel captcha pending');
    const pending = manager.snapshot().captcha[0];
    manager.captcha.cancel(pending.id);
    await assert.rejects(call, /cancelled|Captcha/i);
    assert.deepEqual(manager.snapshot().captcha, []);
  });

  await t.test('friend request captcha errors keep a helpful message', async () => {
    client.relationships.cache.delete('999000111');
    client.__mock.failNextRelationship = {
      message: 'captcha required',
      captcha: { captcha_service: 'hcaptcha', captcha_sitekey: 'bad-site' },
    };
    await assert.rejects(
      manager.sendOwnerFriendRequest(account),
      /friend request needs a Discord captcha.*bad-site/i,
    );
    const live = manager.accounts.get(added.id);
    assert.equal(live.friendOwner.status, 'error');
    assert.match(live.friendOwner.text, /captcha/i);
  });

  await t.test('join server captcha errors keep a helpful message', async () => {
    client.__mock.failNextInvite = {
      message: 'captcha required',
      captcha: { captcha_service: 'hcaptcha', captcha_sitekey: 'bad-invite-site' },
    };
    await assert.rejects(
      manager.joinServer(account, 'discord.gg/badcaptcha'),
      /Joining server badcaptcha needs a Discord captcha/i,
    );
  });

  await t.test('logout cancels a pending captcha for that account', async () => {
    client.__mock.captchaNext = { service: 'hcaptcha', sitekey: 'site-logout' };
    const call = manager.joinServer(account, 'discord.gg/logout');
    await waitFor(() => manager.snapshot().captcha.length === 1, 'logout captcha pending');
    await manager.stop(added.id);
    await assert.rejects(call, /logged out|Account not online|cancelled/i);
    assert.deepEqual(manager.snapshot().captcha, []);
  });

  await t.test('auto-solver setting solves friend request captcha without a popup', async () => {
    await manager.start(added.id);
    await waitFor(() => manager.accounts.get(added.id).status === 'online', 'online again');
    const live = manager.accounts.get(added.id);
    manager.settings = {
      ...manager.settings,
      captcha: { provider: 'capsolver', apiKey: 'test-key', timeoutSec: 60, panelFallback: false },
    };
    manager.captcha.fetchImpl = async (url) => {
      if (url.endsWith('/createTask')) {
        return new Response(JSON.stringify({ errorId: 0, taskId: 'auto-1' }), { status: 200 });
      }
      return new Response(JSON.stringify({
        errorId: 0, status: 'ready', solution: { gRecaptchaResponse: 'AUTO-CAP-TOKEN' },
      }), { status: 200 });
    };
    live.client.__mock.captchaNext = { service: 'hcaptcha', sitekey: 'auto-site' };
    const result = await manager.joinServer(live, 'discord.gg/autosolve');
    assert.equal(result.ok, true);
    assert.equal(live.client.__mock.captchaTokens.at(-1), 'AUTO-CAP-TOKEN');
    assert.deepEqual(manager.snapshot().captcha, []);
    assert.ok(manager.logs.some(l => /Captcha solved automatically with CapSolver/i.test(l.text)));
  });

  await t.test('profile username and avatar edits still work through the same captcha-aware path', async () => {
    const live = manager.accounts.get(added.id);
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=';
    const res = await manager.updateProfile(live, {
      username: 'cap_changed_name', password: 'pw', avatar: tinyPng,
    });
    assert.deepEqual(res.applied.sort(), ['avatar', 'username']);
    assert.equal(live.client.user.username, 'cap_changed_name');
    assert.equal(live.user.username, 'cap_changed_name');
    assert.match(live.user.avatar, /^data:image\/png;base64,/);
  });

  t.after(() => {
    fs.rmSync(process.env.WD0021_DATA_DIR, { recursive: true, force: true });
  });
});
