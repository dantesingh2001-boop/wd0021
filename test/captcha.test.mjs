import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.WD0021_CAPTCHA_POLL_MS = '2';
const {
  CAPTCHA_DEFAULTS,
  CAPTCHA_PROVIDERS,
  CaptchaService,
  captchaHelpText,
  isCaptchaError,
  normalizeCaptchaSettings,
  solveExternalCaptcha,
} = await import('../src/captcha.js');

const mockCaptcha = {
  captcha_service: 'hcaptcha',
  captcha_sitekey: 'discord-sitekey-123',
  captcha_rqdata: 'rq-data-xyz',
  captcha_rqtoken: 'rq-token-abc',
  captcha_session_id: 'session-999',
  should_serve_invisible: false,
};

test('captcha solver core', async t => {
  await t.test('settings normalize, clamp and keep defaults', () => {
    const def = normalizeCaptchaSettings({});
    assert.equal(def.provider, 'manual');
    assert.equal(def.timeoutSec, 180);
    assert.equal(def.panelFallback, true);
    assert.equal(def.apiKey, '');
    const custom = normalizeCaptchaSettings({
      provider: 'CAPSOLVER', apiKey: '  key-1  ', timeoutSec: 5, panelFallback: false,
    });
    assert.equal(custom.provider, 'capsolver');
    assert.equal(custom.apiKey, 'key-1');
    assert.equal(custom.timeoutSec, 30);
    assert.equal(custom.panelFallback, false);
    const high = normalizeCaptchaSettings({ timeoutSec: 99999, provider: 'nonsense' });
    assert.equal(high.timeoutSec, 900);
    assert.equal(high.provider, 'manual');
    assert.deepEqual([...CAPTCHA_PROVIDERS].sort(), ['2captcha', 'anticaptcha', 'capmonster', 'capsolver', 'manual']);
    assert.equal(CAPTCHA_DEFAULTS.provider, 'manual');
  });

  await t.test('captcha errors are detected and explained', () => {
    const plain = new Error('500 oops');
    assert.equal(isCaptchaError(plain), false);
    assert.equal(captchaHelpText(plain), '');
    const withFields = new Error('Bad Request');
    withFields.captcha = { captcha_service: 'hcaptcha', captcha_sitekey: 'site-1' };
    assert.equal(isCaptchaError(withFields), true);
    const help = captchaHelpText(withFields, 'Sending the friend request');
    assert.match(help, /needs a Discord captcha/);
    assert.match(help, /site-1/);
    assert.equal(isCaptchaError(new Error('captcha required')), true);
    const rejected = captchaHelpText(
      new Error('Discord did not accept the captcha answer. Wait a few seconds and try the action again.'),
      'Joining server abc',
    );
    assert.match(rejected, /Discord did not accept the captcha answer/i);
    assert.doesNotMatch(rejected, /needs a Discord captcha/i);
    assert.equal(isCaptchaError({ message: 'invalid-input-response' }), true);
  });

  await t.test('manual panel captcha waits for an answer and resolves', async () => {
    const events = [];
    const service = new CaptchaService({
      getSettings: () => ({ provider: 'manual', apiKey: '', timeoutSec: 180, panelFallback: true }),
      onChange: (event, pending) => events.push({ event, pending }),
      onNote: () => {},
    });
    const promise = service.solve({
      accountId: 'acc-1',
      accountName: 'main',
      action: 'friend request to the owner',
      captcha: mockCaptcha,
      userAgent: 'UA',
    });
    const pending = service.publicPending();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].sitekey, 'discord-sitekey-123');
    assert.equal(pending[0].rqdata, 'rq-data-xyz');
    assert.equal(pending[0].action, 'friend request to the owner');
    assert.equal(pending[0].accountName, 'main');
    assert.equal(pending[0].rqtoken, undefined, 'server-only token fields stay private');
    assert.equal(events[0].event, 'request');
    assert.throws(() => service.resolve(pending[0].id, '   '), /empty/i);
    assert.equal(service.publicPending().length, 1, 'empty answer keeps the request waiting');
    service.resolve(pending[0].id, 'ANSWER-TOKEN-1');
    assert.equal(await promise, 'ANSWER-TOKEN-1');
    assert.equal(service.publicPending().length, 0);
    assert.equal(events.at(-1).event, 'solved');
    assert.throws(() => service.resolve(pending[0].id, 'x'), /no longer waiting/i);
  });

  await t.test('manual captcha cancel, account cancel and unsupported service', async () => {
    const service = new CaptchaService({
      getSettings: () => ({ provider: 'manual', apiKey: '', timeoutSec: 180, panelFallback: true }),
    });
    const p1 = service.solve({ accountId: 'a1', accountName: 'one', action: 'x', captcha: mockCaptcha });
    const id1 = service.publicPending()[0].id;
    service.cancel(id1);
    await assert.rejects(p1, /cancelled/i);
    assert.equal(service.publicPending().length, 0);

    const p2 = service.solve({ accountId: 'a2', accountName: 'two', action: 'y', captcha: mockCaptcha });
    assert.equal(service.cancelForAccount('a2'), 1);
    await assert.rejects(p2, /Account logged out|logged out/i);

    await assert.rejects(
      service.solve({ captcha: { ...mockCaptcha, captcha_service: 'recaptcha' } }),
      /cannot show|captcha/i,
    );
  });

  await t.test('pending prompt carries invisible + fallback note, and cancel can clear all for the account', async () => {
    const service = new CaptchaService({
      getSettings: () => ({ provider: '2captcha', apiKey: 'bad', timeoutSec: 180, panelFallback: true }),
      fetchImpl: async () => new Response(JSON.stringify({ errorId: 1, errorDescription: 'invalid key' }), { status: 200 }),
    });
    const p1 = service.solve({
      accountId: 'acc', accountName: 'bot', action: 'first',
      captcha: { ...mockCaptcha, should_serve_invisible: true },
    });
    const p2 = service.solve({ accountId: 'acc', accountName: 'bot', action: 'second', captcha: mockCaptcha });
    const p3 = service.solve({ accountId: 'other', accountName: 'other bot', action: 'third', captcha: mockCaptcha });
    await new Promise(r => setTimeout(r, 30));
    const pending = service.publicPending();
    assert.equal(pending.length, 3);
    assert.equal(pending[0].invisible, true);
    assert.match(pending[0].fallbackNote, /invalid key/i);
    assert.equal(pending[1].invisible, false);
    const res = service.cancel(pending[0].id, 'stop', { allForAccount: true });
    assert.equal(res.cancelled, 2);
    await assert.rejects(p1, /stop/);
    await assert.rejects(p2, /stop/);
    assert.equal(service.publicPending().length, 1);
    assert.equal(service.publicPending()[0].accountId, 'other');
    service.cancel(service.publicPending()[0].id);
    await assert.rejects(p3, /cancelled/i);
  });

  await t.test('external Capsolver auto-solves and polls until ready', async () => {
    const calls = [];
    let polls = 0;
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (url.endsWith('/createTask')) {
        assert.equal(body.clientKey, 'cap-key');
        assert.equal(body.task.type, 'HCaptchaTaskProxyLess');
        assert.equal(body.task.websiteKey, 'discord-sitekey-123');
        assert.equal(body.task.websiteURL, 'https://discord.com');
        assert.equal(body.task.userAgent, 'UA-1');
        assert.equal(body.task.enterprisePayload.rqdata, 'rq-data-xyz');
        return new Response(JSON.stringify({ errorId: 0, taskId: 'task-1' }), { status: 200 });
      }
      polls += 1;
      if (polls < 3) {
        return new Response(JSON.stringify({ errorId: 0, status: 'processing' }), { status: 200 });
      }
      return new Response(JSON.stringify({
        errorId: 0, status: 'ready', solution: { gRecaptchaResponse: 'SOLVED-TOKEN' },
      }), { status: 200 });
    };
    const token = await solveExternalCaptcha('capsolver', mockCaptcha, 'UA-1', {
      apiKey: 'cap-key', timeoutSec: 30, pollMs: 1, fetchImpl,
    });
    assert.equal(token, 'SOLVED-TOKEN');
    assert.equal(polls, 3);
    assert.equal(calls.length, 4);
  });

  await t.test('2Captcha API errors are reported clearly', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({
      errorId: 12, errorCode: 'ERROR_CAPTCHA_UNSOLVABLE', errorDescription: 'Captcha could not be solved',
    }), { status: 200 });
    await assert.rejects(
      solveExternalCaptcha('2captcha', mockCaptcha, 'UA', { apiKey: 'k', timeoutSec: 30, pollMs: 1, fetchImpl }),
      /could not be solved/i,
    );
  });

  await t.test('auto-solver failure falls back to the panel captcha', async () => {
    const notes = [];
    const settings = { provider: '2captcha', apiKey: 'bad-key', timeoutSec: 180, panelFallback: true };
    const service = new CaptchaService({
      getSettings: () => settings,
      onNote: (_id, kind, text) => notes.push({ kind, text }),
      fetchImpl: async () => new Response(JSON.stringify({
        errorId: 1, errorDescription: 'invalid key',
      }), { status: 200 }),
    });
    const promise = service.solve({ accountId: 'a1', action: 'join server abc', captcha: mockCaptcha });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(service.publicPending().length, 1, 'panel popup opened as fallback');
    assert.ok(notes.some(n => /failed.*invalid key/i.test(n.text)), JSON.stringify(notes));
    const id = service.publicPending()[0].id;
    assert.match(service.publicPending()[0].fallbackNote, /invalid key/i);
    service.resolve(id, 'FALLBACK-TOKEN');
    assert.equal(await promise, 'FALLBACK-TOKEN');
  });

  await t.test('auto-solver failure without fallback rejects, and auto-solve succeeds through the service', async () => {
    const noFallback = new CaptchaService({
      getSettings: () => ({ provider: 'anticaptcha', apiKey: 'k', timeoutSec: 180, panelFallback: false }),
      fetchImpl: async () => new Response('nope', { status: 500 }),
    });
    await assert.rejects(
      noFallback.solve({ action: 'x', captcha: mockCaptcha }),
      /auto-solver \(anticaptcha\) failed/i,
    );
    assert.equal(noFallback.publicPending().length, 0);

    const okNotes = [];
    const auto = new CaptchaService({
      getSettings: () => ({ provider: 'capsolver', apiKey: 'k', timeoutSec: 180, panelFallback: false }),
      onNote: (_id, kind, text) => okNotes.push({ kind, text }),
      fetchImpl: async (url) => {
        if (url.endsWith('/createTask')) {
          return new Response(JSON.stringify({ errorId: 0, taskId: 't' }), { status: 200 });
        }
        return new Response(JSON.stringify({
          errorId: 0, status: 'ready', solution: { gRecaptchaResponse: 'AUTO-TOKEN' },
        }), { status: 200 });
      },
    });
    const token = await auto.solve({ accountId: 'a1', action: 'x', captcha: mockCaptcha });
    assert.equal(token, 'AUTO-TOKEN');
    assert.equal(auto.publicPending().length, 0, 'no popup needed for auto-solve');
    assert.ok(okNotes.some(n => n.kind === 'ok' && /solved automatically/i.test(n.text)));
  });

  await t.test('library captcha retry forwards key, rqtoken and session id headers', async () => {
    const APIRequest = require('discord.js-selfbot-youtsuho-v13/src/rest/APIRequest.js');
    let seen = null;
    const rest = {
      client: {
        options: {
          http: { api: 'https://discord.com/api', version: '10', headers: { 'User-Agent': 'UA' } },
          ws: { properties: {} },
          restRequestTimeout: 5000,
        },
      },
      getAuth: () => 'token',
      fetch: async (url, init) => {
        seen = { url, init };
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      },
    };
    const req = new APIRequest(rest, 'PUT', '/users/@me/relationships/1', { route: '/users/@me/relationships/1', data: { a: 1 } });
    await req.make('CAPTCHA-KEY', 'RQ-TOKEN', 'SESSION-ID');
    assert.ok(seen);
    assert.equal(seen.init.headers['X-Captcha-Key'], 'CAPTCHA-KEY');
    assert.equal(seen.init.headers['X-Captcha-Rqtoken'], 'RQ-TOKEN');
    assert.equal(seen.init.headers['X-Captcha-Session-Id'], 'SESSION-ID');
    const handlerSource = fs.readFileSync(
      path.join(process.cwd(), 'node_modules', 'discord.js-selfbot-youtsuho-v13', 'src', 'rest', 'RequestHandler.js'),
      'utf8',
    );
    assert.match(handlerSource, /execute\(request, solvedCaptchaKey, data\.captcha_rqtoken, data\.captcha_session_id\)/);
    assert.match(handlerSource, /Array\.isArray\(data\.captcha_key\)/);
    assert.match(handlerSource, /Discord did not accept the captcha answer/);
    assert.match(handlerSource, /if \(typeof captchaKey === 'string' && captchaKey\)/);
    assert.doesNotMatch(handlerSource, /const captchaKey =/);
    assert.match(handlerSource, /const solvedCaptchaKey =/);
  });

  await t.test('RequestHandler solves once then refuses to loop on a rejected answer (no TDZ bug)', async () => {
    const RequestHandler = require('discord.js-selfbot-youtsuho-v13/src/rest/RequestHandler.js');
    const solverCalls = [];
    const made = [];
    const client = {
      token: 'test-token',
      listenerCount: () => 0,
      emit: () => {},
      options: {
        captchaRetryLimit: 5,
        retryLimit: 1,
        restRequestTimeout: 5000,
        restTimeOffset: 0,
        restGlobalRateLimit: 50,
        invalidRequestWarningInterval: 0,
        captchaSolver: async (captcha) => {
          solverCalls.push(captcha);
          return 'SOLVED-ONCE';
        },
      },
    };
    const manager = {
      client,
      globalRemaining: 50,
      globalReset: 0,
      globalLimit: 50,
      globalDelay: null,
    };
    const handler = new RequestHandler(manager);
    const request = {
      method: 'PATCH',
      path: '/users/@me',
      route: '/users/@me',
      options: {},
      retries: 0,
      fullUserAgent: 'UA',
      make: async (captchaKey, captchaToken, captchaSessionId) => {
        made.push({ captchaKey, captchaToken, captchaSessionId });
        return new Response(JSON.stringify({
          captcha_service: 'hcaptcha',
          captcha_sitekey: 'site-loop',
          captcha_key: ['captcha-required'],
          captcha_rqtoken: 'rq-loop',
          captcha_session_id: 'sess-loop',
        }), { status: 400, headers: { 'content-type': 'application/json' } });
      },
    };
    await assert.rejects(
      () => handler.execute(request),
      /Discord did not accept the captcha answer/,
    );
    assert.equal(solverCalls.length, 1, 'solver is asked only once');
    assert.equal(made.length, 2, 'request is attempted once, then retried once with the answer');
    assert.equal(made[0].captchaKey, undefined);
    assert.equal(made[1].captchaKey, 'SOLVED-ONCE');
    assert.equal(made[1].captchaToken, 'rq-loop');
    assert.equal(made[1].captchaSessionId, 'sess-loop');
  });

  await t.test('missing key falls back or errors depending on panelFallback', async () => {
    const notes = [];
    const withFallback = new CaptchaService({
      getSettings: () => ({ provider: 'capmonster', apiKey: '', timeoutSec: 180, panelFallback: true }),
      onNote: (_id, kind, text) => notes.push({ kind, text }),
    });
    const p = withFallback.solve({ accountId: 'a', action: 'x', captcha: mockCaptcha });
    assert.equal(withFallback.publicPending().length, 1);
    assert.ok(notes.some(n => /No API key/i.test(n.text)));
    withFallback.cancel(withFallback.publicPending()[0].id);
    await assert.rejects(p, /cancelled/i);

    const noFallback = new CaptchaService({
      getSettings: () => ({ provider: 'capmonster', apiKey: '', timeoutSec: 180, panelFallback: false }),
    });
    await assert.rejects(noFallback.solve({ captcha: mockCaptcha }), /No API key/i);
  });
});
