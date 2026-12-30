// Discord now ties a user token to the client identity that created it. A token
// minted by the Discord web page in the app's login window (WebView2 / Edge) is
// killed within seconds if the selfbot library presents its hardcoded Discord
// Desktop identity (a different X-Super-Properties `browser`). So the login
// window captures the browser's own headers and the same identity is sent on
// REST requests, the gateway WebSocket upgrade and the gateway IDENTIFY.

const DEFAULT_BROWSER_VERSION = '143.0.0.0';
const DEFAULT_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${DEFAULT_BROWSER_VERSION} Safari/537.36 Edg/${DEFAULT_BROWSER_VERSION}`;
const DEFAULT_BUILD_NUMBER = 490000;

// Defaults the library puts in ws.properties for the Discord Desktop client.
// The gateway IDENTIFY must look like the browser that made the token, so
// anything that was not in the captured X-Super-Properties is removed.
const DESKTOP_ONLY_PROPERTIES = [
  'client_version',
  'native_build_number',
  'os_arch',
  'app_arch',
  'os_sdk_version',
  'has_client_mods',
  'client_launch_id',
  'launch_signature',
  'client_heartbeat_session_id',
  'client_app_state',
];

const clean = (value, max) => {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\r\n]+/g, ' ').trim();
  return text ? text.slice(0, max) : '';
};

const cleanHeaderValue = (value, max) => {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\r\n]+/g, ' ').trim();
  return text ? text.slice(0, max) : '';
};

// A real browser user agent always names a browser + engine. Junk captured by
// mistake (hand-typed text, a single letter, a cookie value) must never be
// saved as the identity we send to Discord.
const looksLikeUserAgent = (value) =>
  typeof value === 'string' &&
  value.length >= 30 &&
  /Mozilla\/|Chrome\/|Chromium\/|Edg\/|Firefox\/|Safari\//i.test(value);

/** Validate a base64 X-Super-Properties value and keep the exact header string. */
function cleanSuperProperties(value) {
  const text = clean(value, 8000);
  if (!text) return '';
  try {
    const decoded = Buffer.from(text, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    return text;
  } catch {
    return '';
  }
}

/** Parse the stored base64 X-Super-Properties into an object (or null). */
export function parseSuperProperties(value) {
  const text = clean(value, 8000);
  if (!text) return null;
  try {
    const parsed = JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Keep only the identity fields we send back to Discord, with safe lengths. */
export function normalizeIdentity(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const identity = {
    userAgent: cleanHeaderValue(input.userAgent, 400),
    acceptLanguage: cleanHeaderValue(input.acceptLanguage, 200),
    secChUa: cleanHeaderValue(input.secChUa, 400),
    secChUaMobile: cleanHeaderValue(input.secChUaMobile, 20),
    secChUaPlatform: cleanHeaderValue(input.secChUaPlatform, 60),
    superProperties: cleanSuperProperties(input.superProperties),
    cookie: cleanHeaderValue(input.cookie ?? input.cookies, 4000),
    origin: cleanHeaderValue(input.origin, 200),
    referer: cleanHeaderValue(input.referer, 400),
    secFetchDest: cleanHeaderValue(input.secFetchDest, 40),
    secFetchMode: cleanHeaderValue(input.secFetchMode, 40),
    secFetchSite: cleanHeaderValue(input.secFetchSite, 40),
    browser: cleanHeaderValue(input.browser, 40),
    os: cleanHeaderValue(input.os, 40),
  };
  if (identity.userAgent && !looksLikeUserAgent(identity.userAgent)) identity.userAgent = '';
  if (!identity.userAgent && !identity.superProperties) return null;
  return identity;
}

export function browserVersionFromUa(ua) {
  const match = /(?:Edg|Chrome|Firefox|Version)\/([\d.]+)/.exec(String(ua || ''));
  return match ? match[1] : '';
}

function detectBrowser(ua, secChUa = '') {
  const text = `${ua} ${secChUa}`;
  if (/Edg\//i.test(ua) || /Microsoft Edge|Edg\//i.test(secChUa)) return 'Edge';
  if (/OPR\//i.test(ua) || /Opera/i.test(secChUa)) return 'Opera';
  if (/Brave/i.test(text)) return 'Brave';
  if (/Firefox\//i.test(ua)) return 'Firefox';
  if (/Chrome\//i.test(ua) || /Chromium/i.test(secChUa)) return 'Chrome';
  return 'Chrome';
}

function detectOs(ua) {
  const text = String(ua || '');
  if (/Windows/i.test(text)) return 'Windows';
  if (/Mac OS X|Macintosh/i.test(text)) return 'Mac OS X';
  if (/Android/i.test(text)) return 'Android';
  if (/Linux/i.test(text)) return 'Linux';
  return 'Windows';
}

function synthesizeSecChUa(browser, version) {
  const major = String(version || DEFAULT_BROWSER_VERSION).split('.')[0] || '143';
  if (browser === 'Edge') {
    return `"Microsoft Edge";v="${major}", "Chromium";v="${major}", "Not A(Brand";v="24"`;
  }
  if (browser === 'Opera') {
    return `"Opera";v="${major}", "Chromium";v="${major}", "Not A(Brand";v="24"`;
  }
  return `"Chromium";v="${major}", "Not A(Brand";v="24"`;
}

function synthesizeSuperProperties(identity) {
  const userAgent = identity.userAgent || DEFAULT_UA;
  const browser = identity.browser || detectBrowser(userAgent, identity.secChUa);
  const version = browserVersionFromUa(userAgent) || DEFAULT_BROWSER_VERSION;
  const locale = String(identity.acceptLanguage || 'en-US').split(',')[0].trim() || 'en-US';
  return {
    os: identity.os || detectOs(userAgent),
    browser,
    device: '',
    system_locale: locale,
    browser_user_agent: userAgent,
    browser_version: version,
    os_version: '10',
    referrer: '',
    referring_domain: '',
    referrer_current: '',
    referring_domain_current: '',
    release_channel: 'stable',
    client_build_number: DEFAULT_BUILD_NUMBER,
    client_event_source: null,
  };
}

/** The web identity to fall back to for accounts saved before identities existed. */
export function defaultWebIdentity(partial = {}) {
  return normalizeIdentity({
    userAgent: partial.userAgent || DEFAULT_UA,
    acceptLanguage: partial.acceptLanguage || 'en-US',
    secChUa: partial.secChUa || '',
    secChUaMobile: partial.secChUaMobile || '?0',
    secChUaPlatform: partial.secChUaPlatform || '"Windows"',
    browser: partial.browser || '',
    os: partial.os || '',
  });
}

/**
 * Build the REST + gateway options for one account. Returns the client option
 * fragments plus a prune() step that removes desktop-only IDENTIFY properties
 * the library merges into ws.properties by default.
 */
export function identityClientOptions(identity) {
  const source = normalizeIdentity(identity) || defaultWebIdentity();
  const userAgent = source.userAgent || DEFAULT_UA;
  const browser = source.browser || detectBrowser(userAgent, source.secChUa);
  const version = browserVersionFromUa(userAgent) || DEFAULT_BROWSER_VERSION;
  const parsed = parseSuperProperties(source.superProperties) || synthesizeSuperProperties({ ...source, browser });
  // Keep the exact captured X-Super-Properties string when we have one, so
  // Discord sees byte-for-byte what the login window sent.
  const superProperties = source.superProperties
    || Buffer.from(JSON.stringify(parsed), 'utf8').toString('base64');

  const acceptLanguage = source.acceptLanguage || 'en-US,en;q=0.9';
  const secChUa = source.secChUa || synthesizeSecChUa(browser, version);
  const secChUaMobile = source.secChUaMobile || '?0';
  const secChUaPlatform = source.secChUaPlatform || '"Windows"';

  const httpHeaders = {
    'User-Agent': userAgent,
    'accept-language': acceptLanguage,
    'sec-ch-ua': secChUa,
    'sec-ch-ua-mobile': secChUaMobile,
    'sec-ch-ua-platform': secChUaPlatform,
    'x-super-properties': superProperties,
    origin: source.origin || 'https://discord.com',
    referer: source.referer || 'https://discord.com/channels/@me',
  };
  if (source.cookie) httpHeaders.cookie = source.cookie;

  // Do NOT send an Origin header on the gateway WebSocket upgrade: Discord's
  // gateway answers 403 to a browser Origin, which makes login hang/retry.
  // The browser sends UA, client hints and Accept-Language; it must match those.
  const wsHeaders = {
    'User-Agent': userAgent,
    'accept-language': acceptLanguage,
    'sec-ch-ua': secChUa,
    'sec-ch-ua-mobile': secChUaMobile,
    'sec-ch-ua-platform': secChUaPlatform,
    'sec-fetch-dest': source.secFetchDest || 'websocket',
    'sec-fetch-mode': source.secFetchMode || 'websocket',
    'sec-fetch-site': source.secFetchSite || 'cross-site',
  };

  const properties = { ...parsed };
  const capturedKeys = new Set(Object.keys(properties));

  return {
    label: `${browser} ${version}`,
    http: { headers: httpHeaders },
    ws: { headers: wsHeaders, properties },
    /** Strip default Discord Desktop fields that were not part of the capture. */
    prune(client) {
      try {
        const target = client?.options?.ws?.properties;
        if (!target) return;
        for (const key of Object.keys(target)) {
          if (!capturedKeys.has(key)) delete target[key];
        }
        for (const key of DESKTOP_ONLY_PROPERTIES) {
          if (!capturedKeys.has(key)) delete target[key];
        }
      } catch {}
    },
  };
}

export function describeIdentity(identity) {
  const source = normalizeIdentity(identity) || defaultWebIdentity();
  const userAgent = source.userAgent || DEFAULT_UA;
  const browser = source.browser || detectBrowser(userAgent, source.secChUa);
  const version = browserVersionFromUa(userAgent) || DEFAULT_BROWSER_VERSION;
  return `${browser} ${version}`;
}
