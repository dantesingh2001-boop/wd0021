// "Log in with a QR code" for adding accounts without pasting a token.
//
// This is Discord's remote-auth flow, the same one the official desktop client uses:
//   wss://remote-auth-gateway.discord.gg  ->  hello  ->  init (our RSA public key)
//   -> nonce_proof  ->  pending_remote_init (fingerprint)  ->  QR shows discord.com/ra/<fingerprint>
//   -> the phone scans and approves  ->  pending_ticket (who scanned)
//   -> pending_login (ticket)  ->  POST /users/@me/remote-auth/login  ->  encrypted_token
//   -> decrypt with our private key  ->  the account token.
//
// It is written out here instead of using the copy inside discord.js-selfbot-v13 for one reason:
// when Discord refuses the ticket exchange we can show the real status and body instead of a
// silent empty token.
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import WebSocket from 'ws';
import { normalizeIdentity, identityClientOptions } from './identity.js';

const DEFAULT_GATEWAY = 'wss://remote-auth-gateway.discord.gg/?v=2';
const LOGIN_URL = 'https://discord.com/api/v9/users/@me/remote-auth/login';
const EXPERIMENTS_URL = 'https://discord.com/api/v9/experiments';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9275 Chrome/152.0.7977.169 Electron/44.13.2 Safari/537.36';
const CH_UA = '"Chromium";v="152", "Not:A-Brand";v="24"';
const randId = () => crypto.randomBytes(16).toString('hex');

// Use the Discord DESKTOP client identity for QR logins too. Tokens minted by
// the desktop identity are much less likely to be killed than browser tokens,
// and the same identity is saved on the account for REST + gateway later.
const qrIdentity = (userAgent = UA, cookie = '') => {
  const props = {
    os: 'Windows',
    browser: 'Discord Client',
    device: '',
    system_locale: 'en-US',
    has_client_mods: false,
    browser_user_agent: userAgent,
    browser_version: '152.0.7977.169',
    os_version: '10',
    referrer: '',
    referring_domain: '',
    referrer_current: '',
    referring_domain_current: '',
    release_channel: 'stable',
    client_build_number: 490000,
    native_build_number: 101989,
    client_version: '1.0.9275',
    os_arch: 'x64',
    app_arch: 'x64',
    os_sdk_version: '19045',
    client_launch_id: randId(),
    launch_signature: randId(),
    client_heartbeat_session_id: randId(),
    client_app_state: 'focused',
    client_event_source: null,
  };
  return normalizeIdentity({
    userAgent,
    acceptLanguage: 'en-US,en;q=0.9',
    secChUa: CH_UA,
    secChUaMobile: '?0',
    secChUaPlatform: '"Windows"',
    superProperties: Buffer.from(JSON.stringify(props), 'utf8').toString('base64'),
    browser: 'Discord Client',
    os: 'Windows',
    origin: 'https://discord.com',
    referer: 'https://discord.com/',
    cookie,
  });
};

/** The gateway the desktop client uses, or WD0021_QR_GATEWAY (tests). */
const gatewayUrl = () => process.env.WD0021_QR_GATEWAY || DEFAULT_GATEWAY;

/**
 * A real remote-auth client. Emits:
 *   ready (auth)        - we have a fingerprint, AuthURL is set
 *   pending (user)      - the phone scanned and we know who it is
 *   finish (token)      - the account token arrived
 *   cancel              - the phone rejected it
 *   error (Error)       - gateway or ticket-exchange failure
 *   notice (string)     - something went wrong but the login can still work
 *   debug (string)      - protocol notes
 */
export function createRemoteAuthClient({ loginUrl = LOGIN_URL, experimentsUrl = EXPERIMENTS_URL, userAgent = UA } = {}) {
  const auth = new EventEmitter();
  auth.AuthURL = '';
  auth.exprire = null;

  let ws = null;
  let privateKey = null;
  let publicKey = null;
  let heartbeat = null;
  let settled = false;
  // Discord closes the gateway right after pending_login; a running ticket exchange must not
  // be reported as "the session closed".
  let ticketInFlight = false;
  let ticketSeen = false;
  let fingerprint = null;
  // Discord answers the ticket exchange with captcha-required on most accounts. The same
  // ticket is retried with the solved captcha key, so both are kept here.
  let loginTicket = '';
  let captchaInfo = null;
  let captchaTimer = null;
  let loginCookies = '';
  auth.identity = qrIdentity(userAgent);

  /**
   * Discord's browser-style request fingerprint. The official client sends it with the ticket
   * exchange; without it Discord can answer 403 or captcha-required.
   */
  const clientFingerprint = async () => {
    if (fingerprint !== null) return fingerprint;
    fingerprint = '';
    try {
      const base = identityClientOptions(qrIdentity(userAgent, loginCookies)).http.headers;
      const res = await fetch(experimentsUrl, {
        method: 'POST',
        headers: {
          ...base,
          'Content-Type': 'application/json',
          Accept: '*/*',
        },
        body: '{}',
      });
      try {
        const cookies = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
        const wanted = cookies
          .map(line => String(line).split(';')[0].trim())
          .filter(line => /^__(dcfduid|sdcfduid)=/.test(line));
        if (wanted.length) {
          loginCookies = wanted.join('; ');
          auth.identity = qrIdentity(userAgent, loginCookies);
        }
      } catch {}
      const data = await res.json();
      fingerprint = String(data?.fingerprint || '');
    } catch {
      fingerprint = '';
    }
    return fingerprint;
  };

  const emitDebug = text => auth.emit('debug', text);

  const send = payload => {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
    } catch (err) {
      emitDebug(`send failed: ${err.message}`);
    }
  };

  const decrypt = base64 => {
    if (!privateKey) throw new Error('The login key is not ready yet.');
    return crypto.privateDecrypt(
      { key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(base64, 'base64'),
    );
  };

  const finish = (status, value) => {
    if (settled) return;
    settled = true;
    clearInterval(heartbeat);
    clearTimeout(captchaTimer);
    auth.emit(status, value);
    try {
      ws?.close();
    } catch {}
  };

  /** The ticket exchange. `captcha` is { key, rqtoken, sessionId } after the panel solved one. */
  const exchangeTicket = async (ticket, captcha = null) => {
    ticketInFlight = true;
    emitDebug(captcha ? 'exchanging the ticket with a captcha answer' : 'exchanging the login ticket');
    const fp = await clientFingerprint();
    if (fp) emitDebug('client fingerprint loaded');

    const { origin: identityOrigin, referer: identityReferer, ...identityHeaders } =
      identityClientOptions(auth.identity || qrIdentity(userAgent, loginCookies)).http.headers;
    const headers = {
      ...identityHeaders,
      'Content-Type': 'application/json',
      Accept: '*/*',
      Origin: identityOrigin || 'https://discord.com',
      Referer: 'https://discord.com/',
      'X-Discord-Locale': 'en-US',
    };
    if (fp) headers['X-Fingerprint'] = fp;
    if (captcha?.key) {
      headers['X-Captcha-Key'] = captcha.key;
      if (captcha.rqtoken) headers['X-Captcha-Rqtoken'] = captcha.rqtoken;
      if (captcha.sessionId) headers['X-Captcha-Session-Id'] = captcha.sessionId;
    }

    let res = null;
    let text = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        res = await fetch(loginUrl, { method: 'POST', headers, body: JSON.stringify({ ticket }) });
      } catch (err) {
        finish('error', new Error(`Could not reach Discord to finish the login (${err.message}).`));
        return;
      }
      text = await res.text();
      // Discord throttles this endpoint; the same ticket still works after a short wait.
      if (res.status !== 429 && res.status < 500) break;
      if (attempt === 3) break;
      let wait = 900 * attempt;
      try {
        const body = JSON.parse(text);
        if (body && typeof body.retry_after === 'number') wait = Math.min(8000, body.retry_after * 1000 + 250);
      } catch {}
      emitDebug(`Discord is busy (HTTP ${res.status}), retry ${attempt} in ${Math.round(wait)} ms`);
      await new Promise(resolve => setTimeout(resolve, wait));
    }

    if (!res || !res.ok) {
      const status = res ? res.status : 0;
      if (status === 429) {
        finish('error', new Error('Discord is busy with this login (HTTP 429). Wait a minute and scan again.'));
        return;
      }
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {}
      if (body && (body.captcha_key || body.captcha_sitekey || body.captcha_rqdata)) {
        const service = String(body.captcha_service || 'hcaptcha');
        const sitekey = String(body.captcha_sitekey || '');
        if (!sitekey) {
          finish(
            'error',
            new Error('Discord asked for a captcha but sent no site key. Add the account with its token instead.'),
          );
          return;
        }
        // A 400 with captcha fields after a solved answer means Discord did not take the
        // answer (wrong rqdata, expired token). Say so, then wait for the new one.
        if (captcha?.key) {
          emitDebug(`captcha answer refused: ${text.slice(0, 200)}`);
          auth.emit('notice', 'Discord did not take the captcha answer. Solve the new one below.');
        }
        // Keep the ticket: the same one is used again after the captcha is solved.
        ticketInFlight = false;
        loginTicket = ticket;
        captchaInfo = {
          service,
          sitekey,
          rqdata: String(body.captcha_rqdata || ''),
          rqtoken: String(body.captcha_rqtoken || ''),
          sessionId: String(body.captcha_session_id || ''),
        };
        emitDebug(`captcha required (${service})`);
        auth.emit('captcha', { service, sitekey, rqdata: captchaInfo.rqdata });
        clearTimeout(captchaTimer);
        captchaTimer = setTimeout(
          () => finish('error', new Error('The captcha was not solved in time. Press the button for a new QR code.')),
          240000,
        );
        captchaTimer.unref?.();
        return;
      }
      finish('error', new Error(`Discord refused to finish the login (HTTP ${status}): ${text.slice(0, 160)}`));
      return;
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      finish('error', new Error(`Discord sent an unexpected answer: ${text.slice(0, 160)}`));
      return;
    }
    if (!data.encrypted_token) {
      finish('error', new Error(`Discord did not include a token: ${text.slice(0, 160)}`));
      return;
    }
    try {
      const token = decrypt(data.encrypted_token).toString('utf8');
      if (!token) throw new Error('The decrypted token is empty.');
      finish('finish', token);
    } catch (err) {
      finish('error', new Error(`Could not decrypt the token from Discord: ${err.message}`));
    }
  };

  const onMessage = raw => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    switch (message.op) {
      case 'hello': {
        const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
        privateKey = keys.privateKey;
        publicKey = keys.publicKey;
        const der = publicKey.export({ type: 'spki', format: 'der' });
        auth.exprire = new Date(Date.now() + Number(message.timeout_ms || 120000));
        const interval = Math.max(250, Number(message.heartbeat_interval || 41250));
        clearInterval(heartbeat);
        heartbeat = setInterval(() => send({ op: 'heartbeat' }), interval);
        heartbeat.unref?.();
        send({ op: 'init', encoded_public_key: der.toString('base64') });
        emitDebug(`handshake started, session ends ${auth.exprire.toISOString()}`);
        break;
      }

      case 'nonce_proof': {
        try {
          const proof = crypto.createHash('sha256').update(decrypt(message.encrypted_nonce)).digest('base64url');
          send({ op: 'nonce_proof', proof });
          emitDebug('nonce proof sent');
        } catch (err) {
          finish('error', new Error(`Discord login handshake failed: ${err.message}`));
        }
        break;
      }

      case 'pending_remote_init': {
        auth.AuthURL = `https://discord.com/ra/${message.fingerprint}`;
        emitDebug('fingerprint received, QR ready');
        auth.emit('ready', auth);
        break;
      }

      case 'pending_ticket': {
        try {
          // id:discriminator:avatar:username
          const parts = decrypt(message.encrypted_user_payload).toString('utf8').split(':');
          auth.emit('pending', { id: parts[0], discriminator: parts[1], avatar: parts[2], username: parts[3] });
          emitDebug(`scanned by ${parts[3] || 'unknown'}`);
        } catch (err) {
          // Still continue: pending_login may arrive and only that ticket matters.
          auth.emit('notice', `the phone scanned, but its user details could not be read (${err.message})`);
        }
        break;
      }

      case 'pending_login': {
        ticketSeen = true;
        exchangeTicket(message.ticket);
        break;
      }

      case 'cancel': {
        finish('cancel');
        break;
      }

      default:
        emitDebug(`unknown gateway event: ${message.op}`);
    }
  };

  auth.connect = () => {
    ws = new WebSocket(gatewayUrl(), {
      headers: { Origin: 'https://discord.com', 'User-Agent': userAgent },
    });
    ws.on('open', () => emitDebug('gateway connected'));
    ws.on('message', onMessage);
    ws.on('error', err => {
      if (!settled) finish('error', new Error(`Discord login gateway error: ${err.message}`));
    });
    ws.on('close', code => {
      emitDebug(`gateway closed (${code})`);
      if (settled) return;
      if (code === 4003) {
        finish('error', new Error('The QR code expired before the phone was used. Press the button for a new code.'));
        return;
      }
      if (code === 4002) {
        finish('error', new Error('Discord rejected the login handshake (4002). Start a new QR code.'));
        return;
      }
      // The exchange (or the captcha step) reports its own result from here on.
      if (ticketInFlight || ticketSeen) return;
      if (code === 1000) {
        finish('error', new Error('Discord closed the login before the phone approved it. Scan a new code.'));
        return;
      }
      finish('error', new Error(`Discord closed the login session (code ${code}).`));
    });
  };

  /** Retry the same ticket with a solved captcha key from the panel. */
  auth.solveCaptcha = key => {
    const value = String(key || '').trim();
    if (!value || !loginTicket || !captchaInfo || settled) return false;
    clearTimeout(captchaTimer);
    const info = captchaInfo;
    captchaInfo = null;
    auth.emit('notice', 'captcha answered, finishing the login');
    exchangeTicket(loginTicket, {
      key: value,
      rqtoken: info.rqtoken,
      sessionId: info.sessionId,
    });
    return true;
  };

  auth.destroy = () => {
    settled = true;
    clearInterval(heartbeat);
    clearTimeout(captchaTimer);
    try {
      ws?.close();
    } catch {}
  };

  return auth;
}

/**
 * A fake remote-auth client: URL at once, scanned after `scanAfter`, token after `finishAfter`.
 * With `captcha: true` the token only arrives after `solveCaptcha(key)`, like real Discord.
 */
export function createMockQrAuth({ scanAfter = 120, finishAfter = 400, token = 'mock-qr-token', captcha = false } = {}) {
  const auth = new EventEmitter();
  auth.AuthURL = 'https://discord.com/ra/MOCKFINGERPRINT';
  auth.exprire = new Date(Date.now() + 120_000);
  let live = true;
  const later = (ms, fn) =>
    setTimeout(() => {
      if (live) fn();
    }, ms).unref?.();
  auth.connect = () => {
    later(10, () => auth.emit('ready', auth));
    later(scanAfter, () => auth.emit('pending', { id: '1000', username: 'qr user', discriminator: '0' }));
    if (captcha) {
      later(finishAfter, () =>
        auth.emit('captcha', { service: 'hcaptcha', sitekey: 'mock-sitekey', rqdata: 'mock-rqdata' }),
      );
    } else {
      later(finishAfter, () => auth.emit('finish', token));
    }
  };
  auth.solveCaptcha = key => {
    if (!captcha) return false;
    if (!String(key || '').trim()) return false;
    later(20, () => auth.emit('finish', token));
    return true;
  };
  auth.destroy = () => {
    live = false;
    auth.emit('closed');
  };
  return auth;
}

let factory = options => createRemoteAuthClient(options);

/** Swap the remote-auth client (tests and demo mode). */
export function setQrFactory(fn) {
  factory = fn;
}

const TERMINAL = new Set(['done', 'cancelled', 'expired', 'error']);

class QrSession {
  constructor(owner) {
    this.id = randomUUID();
    this.owner = owner;
    this.status = 'waiting';
    this.url = '';
    this.user = null;
    this.token = '';
    this.error = '';
    this.captcha = null;
    this.captchaCount = 0;
    this.accountId = null;
    this.expiresAt = 0;
    this.createdAt = Date.now();
    this.svg = '';
    this.auth = factory();
    this.ready = new Promise(resolve => (this._ready = resolve));

    const note = text => this.owner.log('info', `QR login: ${text}`);

    this.auth.on('ready', () => {
      this.url = this.auth.AuthURL;
      this.expiresAt = this.auth.exprire ? new Date(this.auth.exprire).getTime() : Date.now() + 120_000;
      this._ready(true);
      QRCode.toString(this.url, { type: 'svg', margin: 1, width: 264, errorCorrectionLevel: 'M' })
        .then(svg => {
          this.svg = svg;
        })
        .catch(err => {
          this.error = err.message;
        });
      note('code ready, waiting for a phone to scan it');
    });

    this.auth.on('debug', text => {
      if (process.env.WD0021_QR_DEBUG === '1') this.owner.log('info', `QR login: ${text}`);
    });

    this.auth.on('notice', text => note(text));

    // Discord makes a captcha mandatory before it gives the token: the panel shows it.
    this.auth.on('captcha', info => {
      this.status = 'captcha';
      this.captcha = info;
      // A new challenge means the panel must draw a new widget, even with the same site key.
      this.captchaCount += 1;
      note(`Discord asks for a captcha (${info.service || 'hcaptcha'}). Solve it in the panel to finish.`);
    });

    this.auth.on('pending', user => {
      this.status = 'scanned';
      this.user = user || null;
      note(`scanned by ${user?.username || 'a phone'}`);
    });

    this.auth.on('finish', token => {
      if (!token) {
        this.fail('Discord did not return a token for this login.');
        return;
      }
      this.status = 'done';
      this.token = token;
      note('token received');
      this.close();
      this.owner.onDone(this);
    });

    this.auth.on('cancel', () => {
      this.status = 'cancelled';
      note('cancelled on the phone');
      this._ready(false);
      this.close();
    });

    this.auth.on('error', err => this.fail(err?.message || 'Remote auth failed.'));

    try {
      this.auth.connect();
    } catch (err) {
      this.fail(err.message);
    }
  }

  fail(message) {
    if (this.status === 'done') return;
    this.status = 'error';
    this.error = message;
    this.owner.log('error', `QR login failed: ${message}`);
    this._ready(false);
    this.close();
  }

  close() {
    try {
      this.auth.destroy();
    } catch {}
  }

  get finished() {
    return TERMINAL.has(this.status);
  }

  /** The panel solved the captcha: retry the ticket with the key. */
  solveCaptcha(key) {
    if (!this.captcha) throw new Error('This login is not waiting for a captcha.');
    const ok = this.auth.solveCaptcha(key);
    if (!ok) throw new Error('The captcha answer could not be used. Start a new QR code.');
    this.status = 'checking';
    return ok;
  }

  /** What the panel is allowed to see (never the token). */
  view() {
    return {
      id: this.id,
      status: this.status,
      url: this.url,
      hasQr: Boolean(this.svg),
      user: this.user,
      accountId: this.accountId,
      error: this.error,
      // Only what the browser needs to draw the captcha; the rq token stays here.
      captcha: this.captcha
        ? {
            service: this.captcha.service,
            sitekey: this.captcha.sitekey,
            rqdata: this.captcha.rqdata,
            attempt: this.captchaCount,
          }
        : null,
      expiresAt: this.expiresAt,
    };
  }
}

export class QrLogins {
  constructor({ manager, keepMs = 120_000 } = {}) {
    this.manager = manager;
    this.keepMs = keepMs;
    this.sessions = new Map();
  }

  owner(extra = {}) {
    return {
      ...extra,
      log: (level, text) => {
        try {
          this.manager.pushLog(null, level, text);
        } catch {}
      },
      onDone: session => this.finish(session),
    };
  }

  async start({ name } = {}) {
    this.sweep();
    const session = new QrSession(this.owner({ name: String(name || '').trim() }));
    this.sessions.set(session.id, session);
    // Give the gateway a moment to hand back the fingerprint so the panel gets the URL at once.
    await Promise.race([session.ready, new Promise(resolve => setTimeout(resolve, 6000))]);
    return session.view();
  }

  get(id) {
    return this.sessions.get(id) || null;
  }

  cancel(id) {
    const session = this.sessions.get(id);
    if (!session) return false;
    session.status = 'cancelled';
    session.close();
    return true;
  }

  /** The phone approved: add the account and log it in. */
  finish(session) {
    try {
      const label = session.owner.name || session.user?.username || 'qr account';
      // Scanning the same phone twice must not make a second copy of the account list.
      const existing = [...this.manager.accounts.values()].find(row => row.token === session.token);
      if (existing) {
        session.accountId = existing.id;
        this.manager.pushLog(existing.id, 'info', 'QR login: this account was already in the list, so it was not added again.');
        return;
      }
      const account = this.manager.addAccount({
        name: label,
        token: session.token,
        identity: session.auth?.identity || undefined,
        autoLogin: true,
      });
      session.accountId = account.id;
      this.manager.pushLog(account.id, 'ok', `Account "${account.name}" added with a QR code login.`);
      this.manager.start(account.id).catch(() => {});
    } catch (err) {
      session.status = 'error';
      session.error = err.message;
      session.owner.log('error', `QR login: could not add the account: ${err.message}`);
    }
  }

  sweep() {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (
        (session.status === 'waiting' || session.status === 'scanned') &&
        session.expiresAt &&
        now > session.expiresAt + 5000
      ) {
        session.status = 'expired';
        session.close();
      }
      if (session.finished && now - session.createdAt > this.keepMs) this.sessions.delete(id);
    }
  }

  closeAll() {
    for (const session of this.sessions.values()) session.close();
    this.sessions.clear();
  }
}
