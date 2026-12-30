// Idempotently patch discord.js-selfbot-youtsuho-v13 so captcha retries send the
// full unofficial captcha header set (key + rqtoken + session id) and tolerate
// non-array captcha_key values. Safe to run repeatedly (postinstall / before build).
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const base = path.join(root, 'node_modules', 'discord.js-selfbot-youtsuho-v13', 'src', 'rest');
const handler = path.join(base, 'RequestHandler.js');
const api = path.join(base, 'APIRequest.js');

function patch(file, steps) {
  if (!fs.existsSync(file)) {
    console.warn(`[patch-captcha] missing ${file} (skipped)`);
    return;
  }
  let text = fs.readFileSync(file, 'utf8');
  let changed = false;
  for (const [marker, fn] of steps) {
    if (text.includes(marker)) continue;
    const next = fn(text);
    if (next !== text) {
      text = next;
      changed = true;
    }
  }
  if (changed) {
    fs.writeFileSync(file, text);
    console.log(`[patch-captcha] patched ${path.basename(file)}`);
  } else {
    console.log(`[patch-captcha] ${path.basename(file)} already up to date`);
  }
}

patch(handler, [
  ['captchaSessionId', text =>
    text
      .replace('  async execute(request, captchaKey, captchaToken) {',
        '  async execute(request, captchaKey, captchaToken, captchaSessionId) {')
      .replace('      res = await request.make(captchaKey, captchaToken);',
        '      res = await request.make(captchaKey, captchaToken, captchaSessionId);')
      .replace(
        "          data?.captcha_service &&\n          typeof this.manager.client.options.captchaSolver == 'function' &&\n          request.retries < this.manager.client.options.captchaRetryLimit &&\n          captchaMessage.some(s => data.captcha_key[0].includes(s))",
        "          data?.captcha_service &&\n          typeof this.manager.client.options.captchaSolver == 'function' &&\n          request.retries < this.manager.client.options.captchaRetryLimit &&\n          Array.isArray(data.captcha_key) &&\n          data.captcha_key.some(k => captchaMessage.some(s => String(k).includes(s)))",
      )
      .replace('          return this.execute(request, captchaKey, data.captcha_rqtoken);',
        '          return this.execute(request, captchaKey, data.captcha_rqtoken, data.captcha_session_id);'),
  ],
  ['Discord did not accept the captcha answer', text =>
    text.replace(
      '          const captchaResult = await this.manager.client.options.captchaSolver(data, request.fullUserAgent);',
      [
        "          if (typeof captchaKey === 'string' && captchaKey) {",
        "            this.manager.client.emit(",
        "              DEBUG,",
        "              `[Request Handler] Discord did not accept the captcha answer for ${request.method} ${request.path}; not looping.`,",
        "            );",
        "            throw new Error('Discord did not accept the captcha answer. Wait a few seconds and try the action again.');",
        "          }",
        "          const captchaResult = await this.manager.client.options.captchaSolver(data, request.fullUserAgent);",
      ].join('\n'),
    )],
  ['solvedCaptchaKey', text =>
    text
      .replace(
        "          const captchaKey =\n            typeof captchaResult === 'string'",
        "          const solvedCaptchaKey =\n            typeof captchaResult === 'string'",
      )
      .replace(
        "          if (typeof captchaKey !== 'string') {",
        "          if (typeof solvedCaptchaKey !== 'string') {",
      )
      .replace(
        "    Key     : ${captchaKey ? `${captchaKey.slice(0, 120)}...` : '[Captcha not solved]'}",
        "    Key     : ${solvedCaptchaKey ? `${solvedCaptchaKey.slice(0, 120)}...` : '[Captcha not solved]'}",
      )
      .replace(
        '          return this.execute(request, captchaKey, data.captcha_rqtoken, data.captcha_session_id);',
        '          return this.execute(request, solvedCaptchaKey, data.captcha_rqtoken, data.captcha_session_id);',
      )],
]);

patch(api, [
  ['X-Captcha-Session-Id', text =>
    text
      .replace('  make(captchaKey, captchaRqToken) {',
        '  make(captchaKey, captchaRqToken, captchaSessionId) {')
      .replace(
        "    if (captchaKey && typeof captchaKey == 'string') headers['X-Captcha-Key'] = captchaKey;\n    if (captchaRqToken && typeof captchaRqToken == 'string') headers['X-Captcha-Rqtoken'] = captchaRqToken;",
        "    if (captchaKey && typeof captchaKey == 'string') headers['X-Captcha-Key'] = captchaKey;\n    if (captchaRqToken && typeof captchaRqToken == 'string') headers['X-Captcha-Rqtoken'] = captchaRqToken;\n    if (captchaSessionId && typeof captchaSessionId == 'string') headers['X-Captcha-Session-Id'] = captchaSessionId;",
      ),
  ],
]);

