// The remote-auth (QR login) client against a fake Discord gateway: handshake, nonce proof,
// fingerprint, scanned user, ticket exchange and token decryption.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { createRemoteAuthClient } from '../src/qrlogin.js';

const encryptTo = (publicKey, text) =>
  crypto
    .publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(text))
    .toString('base64');

const waitForEvent = (emitter, name, timeout = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${name}`)), timeout);
    emitter.once(name, (...args) => {
      clearTimeout(timer);
      resolve(args);
    });
  });

const close = wss =>
  new Promise(resolve => {
    for (const socket of wss.clients) socket.terminate();
    wss.close(() => resolve());
  });

async function startGateway(t, onMessage) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(wss, 'listening');
  const state = { publicKey: null, messages: [] };
  wss.on('connection', socket => {
    socket.on('message', raw => {
      const message = JSON.parse(String(raw));
      state.messages.push(message);
      onMessage({ message, socket, state });
    });
  });
  const realFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = realFetch;
    delete process.env.WD0021_QR_GATEWAY;
    await close(wss);
  });
  return { wss, state, port: wss.address().port };
}

const hello = (wss, heartbeat_interval = 150) => {
  for (const socket of wss.clients) {
    socket.send(JSON.stringify({ op: 'hello', timeout_ms: 60000, heartbeat_interval }));
  }
};

test('remote auth: full QR login handshake and ticket exchange', async t => {
  const { wss, state, port } = await startGateway(t, ({ message, socket, state }) => {
    if (message.op === 'init') {
      state.publicKey = crypto.createPublicKey({
        key: Buffer.from(message.encoded_public_key, 'base64'),
        format: 'der',
        type: 'spki',
      });
      socket.send(JSON.stringify({ op: 'nonce_proof', encrypted_nonce: encryptTo(state.publicKey, 'the-nonce') }));
    } else if (message.op === 'nonce_proof') {
      state.proof = message.proof;
      state.socket = socket;
      socket.send(JSON.stringify({ op: 'pending_remote_init', fingerprint: 'FINGERPRINT123' }));
      socket.send(JSON.stringify({ op: 'pending_ticket', encrypted_user_payload: encryptTo(state.publicKey, '42:0:abc:test user') }));
    }
  });

  const seen = {};
  globalThis.fetch = async (url, options) => {
    seen.url = url;
    seen.body = JSON.parse(options.body);
    seen.headers = options.headers;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ encrypted_token: encryptTo(state.publicKey, 'the-real-token') }),
    };
  };
  process.env.WD0021_QR_GATEWAY = `ws://127.0.0.1:${port}/?v=2`;

  const auth = createRemoteAuthClient({ loginUrl: 'https://fake.local/login' });
  const finished = waitForEvent(auth, 'finish');
  const scanned = waitForEvent(auth, 'pending');
  const ready = waitForEvent(auth, 'ready');
  auth.connect();
  await once(wss, 'connection');
  hello(wss);

  const [readyAuth] = await ready;
  assert.equal(readyAuth.AuthURL, 'https://discord.com/ra/FINGERPRINT123');

  const [user] = await scanned;
  assert.equal(user.username, 'test user');
  assert.equal(user.id, '42');

  // Heartbeats keep the gateway session alive until the phone approves.
  await new Promise(r => setTimeout(r, 500));
  assert.ok(state.messages.some(m => m.op === 'heartbeat'), 'no heartbeat sent');

  state.socket.send(JSON.stringify({ op: 'pending_login', ticket: 'ticket-1' }));
  const [token] = await finished;
  assert.equal(token, 'the-real-token');

  // The nonce proof must be base64url sha256 of the plaintext nonce.
  const expected = crypto.createHash('sha256').update('the-nonce').digest('base64url');
  assert.equal(state.proof, expected);

  assert.equal(seen.url, 'https://fake.local/login');
  assert.deepEqual(seen.body, { ticket: 'ticket-1' });
  assert.equal(seen.headers.Origin, 'https://discord.com');
  auth.destroy();
});

test('remote auth: a refused ticket exchange reports the real status', async t => {
  const { wss, port } = await startGateway(t, ({ message, socket, state }) => {
    if (message.op === 'init') {
      state.publicKey = crypto.createPublicKey({
        key: Buffer.from(message.encoded_public_key, 'base64'),
        format: 'der',
        type: 'spki',
      });
      socket.send(JSON.stringify({ op: 'pending_remote_init', fingerprint: 'FP2' }));
      socket.send(JSON.stringify({ op: 'pending_login', ticket: 'bad-ticket' }));
    }
  });

  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    text: async () => JSON.stringify({ message: 'Invalid remote authentication ticket', code: 20042 }),
  });
  process.env.WD0021_QR_GATEWAY = `ws://127.0.0.1:${port}/?v=2`;

  const auth = createRemoteAuthClient({ loginUrl: 'https://fake.local/login' });
  const failed = waitForEvent(auth, 'error');
  const ready = waitForEvent(auth, 'ready');
  auth.connect();
  await once(wss, 'connection');
  hello(wss);
  await ready;
  const [err] = await failed;
  assert.match(err.message, /HTTP 403/);
  assert.match(err.message, /20042/);

  auth.destroy();
});

test('remote auth: the ticket exchange sends the client fingerprint', async t => {
  const { wss, state, port } = await startGateway(t, ({ message, socket, state }) => {
    if (message.op === 'init') {
      state.publicKey = crypto.createPublicKey({
        key: Buffer.from(message.encoded_public_key, 'base64'),
        format: 'der',
        type: 'spki',
      });
      socket.send(JSON.stringify({ op: 'pending_remote_init', fingerprint: 'FP4' }));
      socket.send(JSON.stringify({ op: 'pending_login', ticket: 'ticket-4' }));
    }
  });

  const seen = [];
  globalThis.fetch = async (url, options) => {
    seen.push({ url, headers: options.headers, body: options.body });
    if (String(url).includes('/experiments')) {
      return { ok: true, status: 200, json: async () => ({ fingerprint: 'FP-Z' }), text: async () => '{}' };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ encrypted_token: encryptTo(state.publicKey, 'token-4') }),
    };
  };
  process.env.WD0021_QR_GATEWAY = `ws://127.0.0.1:${port}/?v=2`;

  const auth = createRemoteAuthClient({ loginUrl: 'https://fake.local/login' });
  const finished = waitForEvent(auth, 'finish');
  auth.connect();
  await once(wss, 'connection');
  hello(wss);
  const [token] = await finished;
  assert.equal(token, 'token-4');
  const login = seen.find(call => call.url === 'https://fake.local/login');
  assert.equal(login.headers['X-Fingerprint'], 'FP-Z');
  auth.destroy();
});

test('remote auth: a captcha answer finishes the same ticket', async t => {
  const { wss, state, port } = await startGateway(t, ({ message, socket, state }) => {
    if (message.op === 'init') {
      state.publicKey = crypto.createPublicKey({
        key: Buffer.from(message.encoded_public_key, 'base64'),
        format: 'der',
        type: 'spki',
      });
      socket.send(JSON.stringify({ op: 'pending_remote_init', fingerprint: 'FP6' }));
      socket.send(JSON.stringify({ op: 'pending_login', ticket: 'cap-ticket' }));
    }
  });

  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const headers = options.headers || {};
    calls.push({ url, headers, body: options.body });
    if (String(url).includes('/experiments')) {
      return { ok: true, status: 200, json: async () => ({ fingerprint: 'FP-C' }), text: async () => '{}' };
    }
    if (!headers['X-Captcha-Key']) {
      return {
        ok: false,
        status: 400,
        text: async () =>
          JSON.stringify({
            captcha_key: ['captcha-required'],
            captcha_service: 'hcaptcha',
            captcha_sitekey: 'site-key-123',
            captcha_rqdata: 'rq-data',
            captcha_rqtoken: 'rq-token',
          }),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ encrypted_token: encryptTo(state.publicKey, 'captcha-token') }),
    };
  };
  process.env.WD0021_QR_GATEWAY = `ws://127.0.0.1:${port}/?v=2`;

  const auth = createRemoteAuthClient({ loginUrl: 'https://fake.local/login' });
  const captcha = waitForEvent(auth, 'captcha');
  const finished = waitForEvent(auth, 'finish');
  auth.connect();
  await once(wss, 'connection');
  hello(wss);

  const [info] = await captcha;
  assert.equal(info.sitekey, 'site-key-123');
  assert.equal(info.service, 'hcaptcha');

  assert.equal(auth.solveCaptcha('solved-key'), true);
  const [token] = await finished;
  assert.equal(token, 'captcha-token');

  const retry = calls.filter(call => call.url === 'https://fake.local/login').at(-1);
  assert.equal(retry.headers['X-Captcha-Key'], 'solved-key');
  assert.equal(retry.headers['X-Captcha-Rqtoken'], 'rq-token');
  assert.deepEqual(JSON.parse(retry.body), { ticket: 'cap-ticket' });
  auth.destroy();
});

test('remote auth: a gateway close before the phone approves is reported', async t => {
  const { wss, port } = await startGateway(t, ({ message, socket }) => {
    if (message.op === 'init') {
      socket.send(JSON.stringify({ op: 'pending_remote_init', fingerprint: 'FP5' }));
      setTimeout(() => socket.close(1000), 60);
    }
  });
  process.env.WD0021_QR_GATEWAY = `ws://127.0.0.1:${port}/?v=2`;

  const auth = createRemoteAuthClient({ loginUrl: 'https://fake.local/login' });
  const failed = waitForEvent(auth, 'error');
  auth.connect();
  await once(wss, 'connection');
  hello(wss);
  const [err] = await failed;
  assert.match(err.message, /closed the login before/i);
  auth.destroy();
});

test('remote auth: a cancel from the phone ends the session quietly', async t => {
  const { wss, port } = await startGateway(t, ({ message, socket }) => {
    if (message.op === 'init') {
      socket.send(JSON.stringify({ op: 'pending_remote_init', fingerprint: 'FP3' }));
      socket.send(JSON.stringify({ op: 'cancel' }));
    }
  });
  process.env.WD0021_QR_GATEWAY = `ws://127.0.0.1:${port}/?v=2`;

  const auth = createRemoteAuthClient({ loginUrl: 'https://fake.local/login' });
  const cancelled = waitForEvent(auth, 'cancel');
  auth.connect();
  await once(wss, 'connection');
  hello(wss);
  await cancelled;
  auth.destroy();
});
