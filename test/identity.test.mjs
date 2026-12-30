import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.WD0021_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-identity-'));
process.env.WD0021_SOUNDS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-identity-sounds-'));

const { normalizeIdentity, identityClientOptions, describeIdentity, parseSuperProperties } = await import('../src/identity.js');
const { Manager, setClientFactory } = await import('../src/manager.js');
const { createMockClient } = await import('../src/mockClient.js');
const { store } = await import('../src/store.js');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
const properties = {
  os: 'Windows',
  browser: 'Edge',
  device: '',
  system_locale: 'en-US',
  browser_user_agent: UA,
  browser_version: '143.0.0.0',
  os_version: '10',
  referrer: '',
  referring_domain: '',
  referrer_current: '',
  referring_domain_current: '',
  release_channel: 'stable',
  client_build_number: 490123,
  client_event_source: null,
};
const xsp = Buffer.from(JSON.stringify(properties), 'utf8').toString('base64');
const captured = normalizeIdentity({
  userAgent: UA,
  acceptLanguage: 'en-US',
  secChUa: '"Microsoft Edge";v="143", "Chromium";v="143", "Not A(Brand";v="24"',
  secChUaMobile: '?0',
  secChUaPlatform: '"Windows"',
  superProperties: xsp,
  cookie: '__dcfduid=abc; __sdcfduid=def',
  origin: 'https://discord.com',
  referer: 'https://discord.com/channels/@me',
  browser: 'Edge',
  os: 'Windows',
});

test('browser identity for Discord token matching', async t => {
  await t.test('keeps the exact captured X-Super-Properties and headers', () => {
    assert.ok(captured);
    assert.equal(parseSuperProperties(captured.superProperties).browser, 'Edge');
    const options = identityClientOptions(captured);
    assert.equal(options.label, 'Edge 143.0.0.0');
    assert.equal(options.http.headers['User-Agent'], UA);
    assert.equal(options.http.headers['x-super-properties'], xsp);
    assert.equal(options.http.headers['sec-ch-ua'], captured.secChUa);
    assert.equal(options.http.headers.cookie, '__dcfduid=abc; __sdcfduid=def');
    assert.equal(options.ws.headers['User-Agent'], UA);
    assert.equal(options.ws.headers.origin, undefined, 'gateway rejects Origin with 403');
    assert.equal(options.ws.headers['sec-fetch-dest'], 'websocket');
    assert.deepEqual(options.ws.properties, properties);
  });

  await t.test('drops junk super properties and falls back to a web identity', () => {
    assert.equal(normalizeIdentity({ superProperties: 'not base64 json' }), null);
    assert.equal(normalizeIdentity({ userAgent: 'x', superProperties: 'emh4eA==' }), null); // "zxx"
    const fallback = identityClientOptions(null);
    const parsed = parseSuperProperties(fallback.http.headers['x-super-properties']);
    assert.equal(parsed.browser, 'Edge');
    assert.equal(parsed.os, 'Windows');
    assert.ok(parsed.browser_user_agent.includes('Edg/'));
    assert.equal(fallback.ws.headers.origin, undefined);
  });

  await t.test('prune removes library desktop-only IDENTIFY properties', () => {
    const options = identityClientOptions(captured);
    const target = { ...options.ws.properties, client_version: '1.0.9210', native_build_number: 1, launch_signature: 'x' };
    options.prune({ options: { ws: { properties: target } } });
    assert.deepEqual(target, properties);
  });

  await t.test('identity is saved, loaded and sent when the client starts', async () => {
    const saved = store.loadAccounts();
    assert.equal(saved.length, 0);
    let seen = null;
    setClientFactory(options => {
      seen = options;
      return createMockClient(options);
    });
    const manager = new Manager();
    const account = manager.addAccount({ name: 'tester', token: 'mock-token-abc', identity: captured });
    const reloaded = new Manager();
    assert.deepEqual(reloaded.accounts.get(account.id).identity, captured);
    assert.equal(describeIdentity(reloaded.accounts.get(account.id).identity), 'Edge 143.0.0.0');

    await manager.start(account.id);
    const start = Date.now();
    while (!seen && Date.now() - start < 2000) await new Promise(r => setTimeout(r, 20));
    assert.ok(seen, 'client factory called');
    assert.equal(seen.http.headers['x-super-properties'], xsp);
    assert.equal(seen.http.headers['User-Agent'], UA);
    assert.equal(seen.ws.headers['User-Agent'], UA);
    assert.equal(seen.ws.properties.browser, 'Edge');
    assert.equal(seen.ws.properties.client_version, undefined);
    await manager.stop(account.id);
  });
});
