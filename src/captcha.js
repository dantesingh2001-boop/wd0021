import crypto from 'node:crypto';

/**
 * Discord API captcha support.
 *
 * Discord can answer high-risk REST calls (friend requests, invite joins, profile
 * edits, messages...) with a 400 carrying captcha_service + captcha_sitekey +
 * captcha_rqdata/rqtoken/session_id. discord.js-selfbot retries the same request
 * with X-Captcha-Key / X-Captcha-Rqtoken / X-Captcha-Session-Id once the client's
 * options.captchaSolver returns a token.
 *
 * Two solve paths:
 *  - external auto-solver (2Captcha / CapSolver / Anti-Captcha / CapMonster)
 *    when a provider + API key is configured in Settings
 *  - manual panel popup (hCaptcha widget, same as the QR login) as the default
 *    and as fallback when the auto-solver fails or times out
 */

export const CAPTCHA_PROVIDERS = ['manual', '2captcha', 'capsolver', 'anticaptcha', 'capmonster'];
export const CAPTCHA_LABELS = {
  manual: 'Panel popup (manual hCaptcha)',
  '2captcha': '2Captcha',
  capsolver: 'CapSolver',
  anticaptcha: 'Anti-Captcha',
  capmonster: 'CapMonster Cloud',
};

export const CAPTCHA_DEFAULTS = {
  provider: 'manual',
  apiKey: '',
  timeoutSec: 180,
  panelFallback: true,
};

/** Clean captcha settings from settings.json / PATCH body. */
export function normalizeCaptchaSettings(input = {}, base = CAPTCHA_DEFAULTS) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const prev = base && typeof base === 'object' && !Array.isArray(base) ? base : CAPTCHA_DEFAULTS;
  const rawProvider = String(src.provider ?? prev.provider ?? 'manual').toLowerCase().trim();
  const provider = CAPTCHA_PROVIDERS.includes(rawProvider) ? rawProvider : 'manual';
  const apiKey = typeof src.apiKey === 'string'
    ? src.apiKey.trim().slice(0, 200)
    : String(prev.apiKey || '').trim().slice(0, 200);
  const rawTimeout = Number(src.timeoutSec ?? prev.timeoutSec ?? 180);
  const timeoutSec = Number.isFinite(rawTimeout)
    ? Math.min(900, Math.max(30, Math.round(rawTimeout)))
    : 180;
  const panelFallback = typeof src.panelFallback === 'boolean'
    ? src.panelFallback
    : prev.panelFallback !== false;
  return { provider, apiKey, timeoutSec, panelFallback };
}

/** True when an error object/message says Discord asked for a captcha. */
export function isCaptchaError(err) {
  if (!err) return false;
  if (err.captcha && (err.captcha.captcha_service || err.captcha.captcha_sitekey)) return true;
  const text = `${err.message || ''} ${err.code || ''} ${err.captcha_key || ''}`.toLowerCase();
  return /captcha|hcaptcha|invalid-input-response|captcha-required/.test(text);
}

/**
 * List the captcha fields Discord sent, so the log shows exactly what came back.
 * Long values are shortened but their length is kept.
 */
export function describeCaptchaFields(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const names = Object.keys(data)
    .filter(name => /captcha|invisible|sitekey|rqdata/i.test(name))
    .sort();
  if (!names.length) return 'none';
  return names.map(name => {
    const value = data[name];
    if (value === null || value === undefined) return `${name}=null`;
    if (typeof value === 'object') return `${name}=${JSON.stringify(value).slice(0, 80)}`;
    const text = String(value);
    if (!text) return `${name}=(empty)`;
    if (text.length > 24) return `${name}=${text.slice(0, 12)}… (${text.length} chars)`;
    return `${name}=${text}`;
  }).join(', ');
}

/** Readable suffix for a failed request that hit a captcha. */
export function captchaHelpText(err, context = 'This action') {
  const base = String(err?.message || err || 'Captcha required');
  if (!isCaptchaError(err)) return '';
  if (/did not accept the captcha answer/i.test(base)) {
    return `${context}: Discord did not accept the captcha answer. Wait a few seconds before trying again — repeated retries make the challenge harder.`;
  }
  const sitekey = err?.captcha?.captcha_sitekey ? ` (sitekey ${err.captcha.captcha_sitekey})` : '';
  return `${context} needs a Discord captcha${sitekey}: ${base}`;
}

const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));

async function postJson(fetchImpl, url, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(3000, timeoutMs));
  if (typeof timer.unref === 'function') timer.unref();
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    const msg = err?.name === 'AbortError' ? 'request timed out' : (err?.message || String(err));
    throw new Error(`captcha service request failed: ${msg}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text().catch(() => '');
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = null;
  }
  if (!res.ok) {
    const detail = data?.errorDescription || data?.errorCode || data?.message || text.slice(0, 160);
    throw new Error(`captcha service HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  if (!data || typeof data !== 'object') throw new Error('captcha service returned a non-JSON reply');
  return data;
}

const PROVIDER_ENDPOINTS = {
  '2captcha': {
    create: 'https://api.2captcha.com/createTask',
    result: 'https://api.2captcha.com/getTaskResult',
    taskType: 'HCaptchaTaskProxyless',
  },
  capsolver: {
    create: 'https://api.capsolver.com/createTask',
    result: 'https://api.capsolver.com/getTaskResult',
    taskType: 'HCaptchaTaskProxyLess',
  },
  anticaptcha: {
    create: 'https://api.anti-captcha.com/createTask',
    result: 'https://api.anti-captcha.com/getTaskResult',
    taskType: 'HCaptchaTaskProxyless',
  },
  capmonster: {
    create: 'https://api.capmonster.cloud/createTask',
    result: 'https://api.capmonster.cloud/getTaskResult',
    taskType: 'HCaptchaTaskProxyless',
  },
};

function providerError(data) {
  const id = Number(data?.errorId ?? data?.error_id ?? 0);
  if (id) return data?.errorDescription || data?.errorCode || data?.message || `error ${id}`;
  return '';
}

/** Send a captcha to the configured external service and poll for the token. */
export async function solveExternalCaptcha(provider, captcha, userAgent, options = {}) {
  const table = PROVIDER_ENDPOINTS[provider];
  if (!table) throw new Error(`Unknown captcha provider "${provider}".`);
  const apiKey = String(options.apiKey || '').trim();
  if (!apiKey) throw new Error(`No API key is saved for ${CAPTCHA_LABELS[provider] || provider}.`);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('No fetch implementation available.');
  const timeoutMs = Math.min(900, Math.max(30, Number(options.timeoutSec) || 180)) * 1000;
  const pollMs = Math.max(20, Number(options.pollMs ?? process.env.WD0021_CAPTCHA_POLL_MS) || 5000);
  const sleep = options.sleep || sleepDefault;
  const service = String(captcha.captcha_service || captcha.service || 'hcaptcha').toLowerCase();
  if (service !== 'hcaptcha') {
    throw new Error(`Automatic solving only supports hCaptcha (Discord asked for ${service}).`);
  }
  const sitekey = String(captcha.captcha_sitekey || captcha.sitekey || '');
  if (!sitekey) throw new Error('Discord sent no captcha site key.');
  const rqdata = String(captcha.captcha_rqdata || '');
  const task = {
    type: table.taskType,
    websiteURL: 'https://discord.com',
    websiteKey: sitekey,
    userAgent: String(userAgent || ''),
  };
  if (rqdata) task.enterprisePayload = { rqdata };
  if (captcha.should_serve_invisible || captcha.shouldServeInvisible) task.isInvisible = true;

  const created = await postJson(fetchImpl, table.create, { clientKey: apiKey, task }, 30000);
  const createError = providerError(created);
  if (createError) throw new Error(createError);
  const taskId = created.taskId ?? created.task_id ?? created.request;
  if (!taskId) throw new Error('the captcha service returned no task id');

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
    const remaining = Math.max(1, deadline - Date.now());
    const result = await postJson(fetchImpl, table.result, {
      clientKey: apiKey,
      taskId,
    }, Math.min(30000, remaining));
    const pollError = providerError(result);
    if (pollError) throw new Error(pollError);
    const status = String(result.status || result.state || '').toLowerCase();
    if (status === 'ready' || status === 'completed' || status === 'complete') {
      const solution = result.solution || {};
      const token = typeof solution === 'string'
        ? solution
        : (solution.gRecaptchaResponse || solution.token || solution.captcha || solution.text);
      if (typeof token === 'string' && token) return token;
      throw new Error('the captcha service returned an empty token');
    }
    if (status === 'processing' || status === 'in_queue' || status === 'not_ready' || status === '') continue;
    if (status === 'failed' || status === 'error') {
      throw new Error(result.errorDescription || result.errorCode || 'the captcha service failed the task');
    }
  }
  throw new Error('the captcha service timed out');
}

export class CaptchaService {
  constructor({ getSettings, onNote, onChange, fetchImpl } = {}) {
    this.getSettings = typeof getSettings === 'function' ? getSettings : () => CAPTCHA_DEFAULTS;
    this.onNote = typeof onNote === 'function' ? onNote : () => {};
    this.onChange = typeof onChange === 'function' ? onChange : () => {};
    this.fetchImpl = fetchImpl || null;
    this.pending = new Map();
  }

  publicPending() {
    return [...this.pending.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(p => ({
        id: p.id,
        accountId: p.accountId,
        accountName: p.accountName,
        action: p.action,
        service: p.service,
        sitekey: p.sitekey,
        rqdata: p.rqdata,
        invisible: Boolean(p.invisible),
        fallbackNote: p.fallbackNote || '',
        createdAt: p.createdAt,
        expiresAt: p.expiresAt,
      }));
  }

  _emitChange(event, item) {
    try {
      this.onChange(event, this.publicPending(), item ? { accountId: item.accountId, action: item.action } : null);
    } catch {}
  }

  async solve({ accountId = null, accountName = '', action = 'Discord action', captcha = {}, userAgent = '' } = {}) {
    const settings = normalizeCaptchaSettings(this.getSettings() || {});
    const raw = captcha && typeof captcha === 'object' ? captcha : {};
    const service = String(raw.captcha_service || raw.service || 'hcaptcha').toLowerCase();
    const sitekey = String(raw.captcha_sitekey || raw.sitekey || '');
    const rqdata = String(raw.captcha_rqdata || '');
    const normalized = { ...raw, captcha_service: service, captcha_sitekey: sitekey, captcha_rqdata: rqdata };
    const invisible = Boolean(raw.should_serve_invisible || raw.shouldServeInvisible || raw.invisible);
    this.onNote(accountId, 'info',
      `Discord captcha fields for ${action}: ${describeCaptchaFields(raw)}.`);
    let fallbackNote = '';
    if (settings.provider !== 'manual') {
      if (!settings.apiKey) {
        const msg = `No API key is set for ${CAPTCHA_LABELS[settings.provider] || settings.provider}.`;
        if (!settings.panelFallback) {
          this.onNote(accountId, 'error', `Captcha auto-solver: ${msg}`);
          throw new Error(`Captcha auto-solver: ${msg}`);
        }
        fallbackNote = `Auto-solver unavailable: ${msg}`;
        this.onNote(accountId, 'error', `Captcha auto-solver: ${msg} Using the panel captcha.`);
      } else {
        try {
          const token = await solveExternalCaptcha(settings.provider, normalized, userAgent, {
            apiKey: settings.apiKey,
            timeoutSec: settings.timeoutSec,
            fetchImpl: this.fetchImpl || globalThis.fetch,
          });
          if (typeof token === 'string' && token) {
            this.onNote(accountId, 'ok', `Captcha solved automatically with ${CAPTCHA_LABELS[settings.provider]}.`);
            return token;
          }
          throw new Error('empty token');
        } catch (err) {
          const message = err?.message || String(err);
          if (!settings.panelFallback) {
            this.onNote(accountId, 'error', `Captcha auto-solver (${settings.provider}) failed: ${message}`);
            throw new Error(`Captcha auto-solver (${settings.provider}) failed: ${message}`);
          }
          fallbackNote = `${CAPTCHA_LABELS[settings.provider] || settings.provider} failed: ${message}`;
          this.onNote(accountId, 'error', `Captcha auto-solver (${settings.provider}) failed: ${message}. Falling back to the panel captcha.`);
        }
      }
    }
    return this._manual({ accountId, accountName, action, service, sitekey, rqdata, invisible, fallbackNote, timeoutSec: settings.timeoutSec });
  }

  _manual({ accountId, accountName, action, service, sitekey, rqdata, invisible = false, fallbackNote = '', timeoutSec }) {
    if (service !== 'hcaptcha') {
      return Promise.reject(new Error(`Discord asked for a ${service} captcha, which the panel cannot show. Set up an auto-solver in Settings.`));
    }
    if (!sitekey) {
      return Promise.reject(new Error('Discord asked for a captcha but sent no site key.'));
    }
    const id = crypto.randomUUID();
    const createdAt = Date.now();
    const expiresAt = createdAt + timeoutSec * 1000;
    return new Promise((resolve, reject) => {
      const item = {
        id,
        accountId,
        accountName,
        action,
        service,
        sitekey,
        rqdata,
        invisible,
        fallbackNote,
        createdAt,
        expiresAt,
        resolve,
        reject,
        timer: null,
      };
      item.timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        const err = new Error(`Captcha timed out after ${timeoutSec} s. Try again or set up an auto-solver in Settings.`);
        this.onNote(accountId, 'error', err.message);
        this._emitChange('timeout', item);
        reject(err);
      }, timeoutSec * 1000);
      if (typeof item.timer.unref === 'function') item.timer.unref();
      this.pending.set(id, item);
      this.onNote(accountId, 'info', `Captcha required for ${accountName || 'account'}: ${action}. Solve it in the panel.`);
      this._emitChange('request', item);
    });
  }

  resolve(id, key) {
    const token = String(key || '').trim();
    if (!token) throw new Error('The captcha answer is empty.');
    const item = this.pending.get(String(id || ''));
    if (!item) throw new Error('This captcha is no longer waiting for an answer.');
    clearTimeout(item.timer);
    this.pending.delete(item.id);
    this.onNote(item.accountId, 'ok', `Captcha solved for ${item.accountName || 'account'}: ${item.action}.`);
    this._emitChange('solved', item);
    item.resolve(token);
    return { ok: true };
  }

  cancel(id, reason = 'Captcha was cancelled.', options = {}) {
    const item = this.pending.get(String(id || ''));
    if (!item) throw new Error('This captcha is no longer waiting.');
    const targets = [item];
    if (options && options.allForAccount === true && item.accountId != null) {
      for (const other of [...this.pending.values()]) {
        if (other.id !== item.id && other.accountId === item.accountId) targets.push(other);
      }
    }
    for (const target of targets) {
      clearTimeout(target.timer);
      this.pending.delete(target.id);
    }
    this.onNote(item.accountId, 'info', `Captcha cancelled for ${item.accountName || 'account'}: ${item.action}.`);
    if (targets.length > 1) {
      this.onNote(item.accountId, 'info', `Cancelled ${targets.length} pending captchas for ${item.accountName || 'account'}.`);
    }
    this._emitChange('cancelled', item);
    for (const target of targets) target.reject(new Error(reason));
    return { ok: true, cancelled: targets.length };
  }

  cancelForAccount(accountId, reason = 'Account logged out before the captcha was solved.') {
    let count = 0;
    for (const item of [...this.pending.values()]) {
      if (item.accountId !== accountId) continue;
      try {
        clearTimeout(item.timer);
      } catch {}
      this.pending.delete(item.id);
      this._emitChange('cancelled', item);
      item.reject(new Error(reason));
      count += 1;
    }
    return count;
  }

  cancelAll(reason = 'The panel is shutting down.') {
    let count = 0;
    for (const item of [...this.pending.values()]) {
      try {
        clearTimeout(item.timer);
      } catch {}
      this.pending.delete(item.id);
      item.reject(new Error(reason));
      count += 1;
    }
    if (count) this._emitChange('cancelled', { accountId: null, action: '' });
    return count;
  }
}
