const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];

const state = {
  accounts: [],
  sounds: [],
  settings: { prefix: '!wd', owners: [], controlChannelId: '', background: 1, volume: 1, loudness: 'studio', customSound: '', autoFriendOwner: true, ownerFriendId: '', autoJoinInvites: [], captcha: { provider: 'manual', apiKey: '', timeoutSec: 180, panelFallback: true }, elite: null },
  logs: [],
  selected: null,
  editing: null,
  voiceAccount: null,
  runtime: null,
  loop: false,
  uploadAsCustom: false,
  eliteTab: 'gain',
  elitePlayAll: true,
  themeCycle: false,
  lastMeter: null,
  socket: null,
  hudAnim: 'WAVE',
  hudSpeed: 'NORMAL',
  hudStyle: 'NEON',
  profileAccount: null,
  profileImages: { avatar: null, banner: null },
  profileRemoves: { avatar: false, banner: false },
  profileOriginal: null,
  playlists: [],
  playlistAccount: null,
  editingPlaylist: null,
  accQuery: '',
  accFilter: 'all',
  captchaPending: [],
};

try {
  state.loop = localStorage.getItem('wd0021-loop') === '1';
  const tab = localStorage.getItem('wd0021-elite-tab');
  if (['gain', 'voice', 'pan', 'bleed', 'eq', 'song'].includes(tab)) state.eliteTab = tab;
  state.themeCycle = localStorage.getItem('wd0021-theme-cycle') === '1';
  const anim = localStorage.getItem('wd0021-hud-anim');
  if (['FADE', 'PULSE', 'WAVE'].includes(anim)) state.hudAnim = anim;
  const speed = localStorage.getItem('wd0021-hud-speed');
  if (['CHILL', 'NORMAL', 'FAST', 'HYPER'].includes(speed)) state.hudSpeed = speed;
  const style = localStorage.getItem('wd0021-hud-style');
  if (['NEON', 'GLASS', 'MINIMAL'].includes(style)) state.hudStyle = style;
} catch {}

const ELITE_FALLBACK = {
  enabled: true,
  gain: 1,
  gainPreset: 'STOCK',
  safetyLock: false,
  eqOn: false,
  eqPreset: '',
  preampDb: 0,
  eqBands: [
    { type: 'highpass', freq: 85, q: 0.7, gain: 0 },
    { type: 'peaking', freq: 180, q: 1.0, gain: 2.5 },
    { type: 'peaking', freq: 420, q: 1.2, gain: -2.5 },
    { type: 'peaking', freq: 3000, q: 1.0, gain: 4.5 },
    { type: 'peaking', freq: 6500, q: 2.0, gain: -1.5 },
    { type: 'highshelf', freq: 9500, q: 0.7, gain: 1.5 },
  ],
  gateOn: false,
  gateThreshold: -45,
  voicePreset: 'CLEAN',
  bleedPreset: 'CUSTOM',
  voice: {
    pitch: 0,
    formant: 0,
    robot: false,
    echo: { on: false, time: 220, feedback: 0.35, mix: 45 },
    verb: { on: false, type: 'room', decay: 1.2, damp: 35, predelay: 12, mix: 30, lowcut: 120 },
  },
  pan: { mode: 'normal', cues: true },
  bleed: { on: false, mode: 'soft', drive: 40, tone: 60, bits: 8, mix: 100, feedback: 45 },
  stereo: { enabled: true, bitrate: 256, fec: false },
  song: { level: 1 },
};
const eliteCfg = () => state.settings.elite || ELITE_FALLBACK;

const GAIN_PRESETS = {
  STOCK: 1, LOUD: 4, MENACE: 8, ABYSS: 20, APOCALYPSE: 60, INSANE: 1000,
  NUKE: 5000, DEAFEN: 10000, MELTDOWN: 20000, BLACKOUT: 30000, OBLIVION: 40000, EXTINCTION: 50000,
  SUBZERO: 100000, SINGULARITY: 250000, OMEGA: 500000, TOTALITY: 1000000, ANNIHILATION: 5000000,
};
const GAIN_PRESET_ORDER = Object.keys(GAIN_PRESETS);
const PAN_MODES = [
  { id: 'normal', label: 'NORMAL', hint: 'stock stereo, centre · mono 0 dB' },
  { id: 'left', label: 'LEFT', hint: 'left channel only · mono −6 dB, +2.5 dB brighter with a 5 ms slap' },
  { id: 'right', label: 'RIGHT', hint: 'right channel only · mono −6 dB, −2.5 dB darker with a 10 ms slap' },
  { id: 'both', label: 'BOTH', hint: 'dual mono at −3 dB per side · mono 0 dB' },
  { id: 'front', label: 'FRONT', hint: '4 ms Haas cue on the right · mono: +3 dB crisper, never cancels' },
  { id: 'back', label: 'BACK', hint: 'partial inversion + 14 ms tail · mono: −4 dB darker, never silent' },
];
const PAN_MONO_DB = { normal: 0, left: -6, right: -6, both: 0, front: -1, back: -5 };
const VOICE_PRESET_ORDER = ['CLEAN', 'DEEP', 'DEMON', 'ANIME', 'CHIPMUNK', 'ROBOT', 'MONSTER', 'ALIEN', 'DOUBLER', 'CAVE', 'CATHEDRAL', 'GHOST'];
const BLEED_PRESET_ORDER = ['WHISPER', 'ELECTRIC', 'LEAK', 'HOSTILE', 'MELT'];
const DIST_ORDER = ['soft', 'hard', 'fold', 'crush', 'bleed'];
const EQ_PRESET_ORDER = ['Loud + Clear', 'Broadcast', 'Deep Radio', 'Clarity Max', 'Warm Bass Voice', 'Flat (modules only)'];
const EQ_TYPES = ['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass', 'bandpass', 'notch', 'allpass'];
const VERB_ORDER = ['room', 'hall', 'plate', 'shower', 'church', 'stadium'];
const ELITE_TABS = [
  ['gain', 'GAIN'],
  ['voice', 'VOICE'],
  ['pan', 'PAN'],
  ['bleed', 'BLEED'],
  ['eq', 'EQ'],
  ['song', 'SONG'],
];
const MAX_GAIN = 5000000;

// 16 ELITE HUD colour variants (same table as the Module Elite panel)
const ELITE_THEMES = [
  { id: 'reaper', name: 'NEON REAPER', a: '255,45,149', b: '0,229,255', c: '179,136,255', d: '255,23,68' },
  { id: 'ice', name: 'CYBER ICE', a: '0,180,255', b: '140,255,255', c: '90,120,255', d: '0,90,255' },
  { id: 'blood', name: 'BLOOD MOON', a: '255,20,40', b: '255,120,80', c: '255,60,120', d: '200,0,0' },
  { id: 'toxic', name: 'TOXIC SLIME', a: '120,255,60', b: '0,255,180', c: '180,255,90', d: '50,200,0' },
  { id: 'solar', name: 'SOLAR FLARE', a: '255,170,0', b: '255,230,90', c: '255,110,0', d: '255,60,0' },
  { id: 'void', name: 'VOID AMETHYST', a: '150,80,255', b: '80,200,255', c: '220,120,255', d: '90,0,200' },
  { id: 'emerald', name: 'EMERALD WRAITH', a: '0,230,140', b: '120,255,200', c: '0,180,90', d: '0,255,120' },
  { id: 'rose', name: 'OBSIDIAN ROSE', a: '255,120,160', b: '210,180,255', c: '255,190,210', d: '200,60,110' },
  { id: 'gold', name: 'GOLDEN ELITE', a: '255,215,0', b: '255,245,180', c: '220,160,0', d: '255,140,0' },
  { id: 'matrix', name: 'MATRIX GREEN', a: '0,255,90', b: '130,255,130', c: '0,200,60', d: '0,255,0' },
  { id: 'arctic', name: 'ARCTIC GHOST', a: '190,220,255', b: '255,255,255', c: '140,180,230', d: '90,150,255' },
  { id: 'magma', name: 'MAGMA CORE', a: '255,80,0', b: '255,200,0', c: '255,40,0', d: '200,0,0' },
  { id: 'pixel', name: 'PIXEL POP', a: '255,60,200', b: '60,220,255', c: '255,220,60', d: '255,0,120' },
  { id: 'sapphire', name: 'MIDNIGHT SAPPHIRE', a: '60,100,255', b: '0,220,255', c: '120,80,255', d: '40,60,200' },
  { id: 'chrome', name: 'CHROME MONO', a: '220,225,235', b: '255,255,255', c: '160,170,185', d: '255,255,255' },
  { id: 'sakura', name: 'SAKURA STORM', a: '255,150,190', b: '255,220,240', c: '190,120,255', d: '255,80,140' },
];

const api = async (path, options = {}) => {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
};

const toast = (text, kind = '') => {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  $('#toasts').append(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .3s';
    setTimeout(() => el.remove(), 300);
  }, 3200);
};

const esc = text =>
  String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function reportClientError(message, accountId = null) {
  try {
    if (!state.socket || state.socket.readyState !== WebSocket.OPEN) return;
    state.socket.send(
      JSON.stringify({
        type: 'client-log',
        accountId: accountId || state.selected || undefined,
        message: String(message || '').slice(0, 400),
      }),
    );
  } catch {}
}

const THEMES = ['violet', 'cyan', 'pink'];
const HUD_SKINS = {
  ember: { name: 'EMBER', colors: ['#FF3B30', '#FF8A3D', '#33D6F2'] },
  cyber: { name: 'CYBER', colors: ['#00D9FF', '#FF2BD6', '#7B61FF'] },
  toxic: { name: 'TOXIC', colors: ['#8CFF00', '#00FFA3', '#F2FF5C'] },
  royal: { name: 'ROYAL', colors: ['#9B5CFF', '#FF4FD8', '#5CE1FF'] },
  ice: { name: 'ICE', colors: ['#7FD8FF', '#B8C7FF', '#E8FBFF'] },
  gold: { name: 'GOLD', colors: ['#FFC24B', '#FF8A3D', '#FFF2C2'] },
  sunset: { name: 'SUNSET', colors: ['#FF4F8B', '#FFB45B', '#7CE8FF'] },
  neon: { name: 'NEON', colors: ['#FF2BD6', '#33D6F2', '#8CFF00'] },
  'rgb-fade': { name: 'RGB FADE', rgb: 'fade', colors: ['#FF2BD6', '#FFD23B', '#33D6F2'] },
  'rgb-pulse': { name: 'RGB PULSE', rgb: 'pulse', colors: ['#FF2BD6', '#FFD23B', '#33D6F2'] },
  'rgb-wave': { name: 'RGB WAVE', rgb: 'wave', colors: ['#FF2BD6', '#FFD23B', '#33D6F2'] },
};
const HUD_SKIN_ORDER = Object.keys(HUD_SKINS);
const THEME_IDS = [...THEMES, ...ELITE_THEMES.map(t => t.id), ...HUD_SKIN_ORDER];
let hudRgbTimer = null;

function stopHudRgb() {
  if (hudRgbTimer) clearInterval(hudRgbTimer);
  hudRgbTimer = null;
}

function setAccentVars(c1, c2, c3) {
  const root = document.documentElement;
  root.style.setProperty('--accent-1', c1);
  root.style.setProperty('--accent-2', c2);
  root.style.setProperty('--accent-3', c3);
  root.style.setProperty('--violet', c2);
  root.style.setProperty('--blob-a', c1);
  root.style.setProperty('--blob-b', c2);
  root.style.setProperty('--blob-c', c3);
}

function startHudRgb(kind) {
  stopHudRgb();
  const speeds = { CHILL: 0.000045, NORMAL: 0.00011, FAST: 0.00022, HYPER: 0.00042 };
  const tick = () => {
    const t = performance.now();
    const sp = speeds[state.hudSpeed] || speeds.NORMAL;
    let hue;
    if (kind === 'pulse') hue = (0.5 + 0.5 * Math.sin(t * sp * 7.5)) % 1;
    else hue = (t * sp) % 1;
    const spread = kind === 'wave' ? 0.21 : 0.17;
    const c1 = `hsl(${Math.round(hue * 360)}, 88%, 62%)`;
    const c2 = `hsl(${Math.round(((hue + 0.33) % 1) * 360)}, 88%, 62%)`;
    const c3 = `hsl(${Math.round(((hue + 0.33 + spread) % 1) * 360)}, 88%, 65%)`;
    setAccentVars(c1, c2, c3);
    document.documentElement.style.setProperty('--hud-hue', String((hue * 360).toFixed(1)));
  };
  tick();
  hudRgbTimer = setInterval(tick, 70);
}

function updateHudThemeMeta() {
  const theme = document.documentElement.dataset.theme || 'violet';
  const label = HUD_SKINS[theme]?.name
    || ELITE_THEMES.find(t => t.id === theme)?.name
    || theme.toUpperCase();
  const mode = `${state.hudAnim} · ${state.hudSpeed} · ${state.hudStyle}`;
  const set = (sel, text) => { const el = $(sel); if (el) el.textContent = text; };
  set('#hudThemeName', label);
  set('#hudThemeMode', mode);
  set('#hudPreviewName', label);
  set('#hudPreviewMode', mode);
  const bar = $('#hudBar');
  if (bar) bar.dataset.hudStyle = state.hudStyle.toLowerCase();
  document.documentElement.dataset.hudAnim = state.hudAnim.toLowerCase();
  document.documentElement.dataset.hudSpeed = state.hudSpeed.toLowerCase();
  document.documentElement.dataset.hudStyle = state.hudStyle.toLowerCase();
  const anim = $('#hudAnim'); if (anim) anim.value = state.hudAnim;
  const speed = $('#hudSpeed'); if (speed) speed.value = state.hudSpeed;
  const style = $('#hudStyle'); if (style) style.value = state.hudStyle;
}

function syncHudSkinButtons(theme) {
  const active = theme || document.documentElement.dataset.theme;
  $$('.hud-skin').forEach(el => el.classList.toggle('active', el.dataset.hudSkin === active));
}

function applyTheme(name) {
  const theme = THEME_IDS.includes(name) ? name : 'violet';
  const root = document.documentElement;
  stopHudRgb();
  if (THEMES.includes(theme)) {
    for (const prop of ['--violet', '--accent-1', '--accent-2', '--accent-3', '--blob-a', '--blob-b', '--blob-c']) {
      root.style.removeProperty(prop);
    }
  } else if (HUD_SKINS[theme]) {
    const skin = HUD_SKINS[theme];
    if (skin.rgb) {
      setAccentVars(skin.colors[0], skin.colors[1], skin.colors[2]);
      startHudRgb(skin.rgb);
    } else {
      setAccentVars(skin.colors[1], skin.colors[0], skin.colors[2]);
    }
  } else {
    const t = ELITE_THEMES.find(x => x.id === theme);
    setAccentVars(`rgb(${t.c})`, `rgb(${t.a})`, `rgb(${t.b})`);
  }
  root.dataset.theme = theme;
  if (HUD_SKINS[theme]) root.dataset.hudSkin = theme;
  try {
    localStorage.setItem('wd0021-theme', theme);
  } catch {}
  $$('.theme-dot').forEach(el => el.classList.toggle('active', el.dataset.theme === theme));
  $$('#eliteThemes .theme-dot').forEach(el => el.classList.toggle('active', el.dataset.theme === theme));
  syncHudSkinButtons(theme);
  updateHudThemeMeta();
}

function cycleHudSkin() {
  const currentTheme = document.documentElement.dataset.theme;
  const idx = HUD_SKIN_ORDER.indexOf(currentTheme);
  applyTheme(HUD_SKIN_ORDER[(idx + 1) % HUD_SKIN_ORDER.length]);
  if (state.themeCycle) setThemeCycle(false);
}

let themeCycleTimer = null;
function setThemeCycle(on) {
  state.themeCycle = Boolean(on);
  try {
    localStorage.setItem('wd0021-theme-cycle', state.themeCycle ? '1' : '0');
  } catch {}
  clearInterval(themeCycleTimer);
  themeCycleTimer = null;
  const btn = $('#themeCycleBtn');
  if (btn) btn.classList.toggle('active', state.themeCycle);
  if (!state.themeCycle) return;
  let i = Math.floor(Math.random() * HUD_SKIN_ORDER.length);
  const step = () => {
    i = (i + 1) % HUD_SKIN_ORDER.length;
    applyTheme(HUD_SKIN_ORDER[i]);
  };
  step();
  themeCycleTimer = setInterval(step, 1400);
}

const initials = name => (name || '?').slice(0, 2).toUpperCase();
const current = () => state.accounts.find(a => a.id === state.selected) || null;
const statusDot = account => {
  if (account.status === 'reconnecting') return 'connecting';
  if (account.voice) return 'voice';
  return account.status || 'offline';
};

/* ------------------------------------------------------------------ state */

function applyState(payload) {
  state.accounts = payload.accounts || [];
  state.sounds = payload.sounds || [];
  state.settings = payload.settings || state.settings;
  if (payload.playlists) state.playlists = payload.playlists;
  if (payload.logs) state.logs = payload.logs;
  if (Array.isArray(payload.captcha)) {
    state.captchaPending = payload.captcha;
    renderCaptchaPrompt(payload.captcha);
  }
  if (!current() && state.accounts.length) state.selected = state.accounts[0].id;
  if (state.selected && !state.accounts.some(a => a.id === state.selected)) state.selected = state.accounts[0]?.id || null;
  if (liveMic.accountId && liveMic.ready) {
    const liveAccount = state.accounts.find(a => a.id === liveMic.accountId);
    if (!liveAccount || !liveAccount.liveMic) stopLiveMic(false);
  }

  const online = state.accounts.filter(a => a.status === 'online').length;
  $('#onlinePill').textContent = `${online} / ${state.accounts.length} online`;
  $('#accCount').textContent = state.accounts.length;

  if (payload.runtime) state.runtime = payload.runtime;
  if (state.runtime) {
    const mins = Math.floor(state.runtime.uptimeSec / 60);
    const time = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
    $('#runtimeChip').textContent = `${state.runtime.memoryMB} MB · up ${time}`;
    $('#runtimeChip').title = `Node ${state.runtime.node}`;
  }

  const bgNum = Number(state.settings.background) || 1;
  document.body.classList.toggle('bg2', bgNum === 2);
  const bgFile = bgNum === 3 ? 'hud-bg.jpg' : `bg${bgNum === 2 ? 2 : 1}.webp`;
  $('#bg').style.backgroundImage = `url(assets/${bgFile})`;

  renderHud();
  renderAccounts();
  renderStage();
  renderLog();
  renderTargets();
  if ($('#playlistModal') && !$('#playlistModal').hidden) renderPlaylistList();
}

function renderHud() {
  const online = state.accounts.filter(a => a.status === 'online').length;
  const servers = state.accounts.reduce((sum, a) => sum + (Number(a.guilds) || 0), 0);
  const cur = current();
  const set = (sel, text) => { const el = $(sel); if (el) el.textContent = text; };
  set('#hudOnline', `${online} / ${state.accounts.length}`);
  set('#hudServers', String(servers));
  if (state.runtime) {
    const sec = Number(state.runtime.uptimeSec) || 0;
    const mins = Math.floor(sec / 60);
    const up = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
    set('#hudMemory', `${state.runtime.memoryMB} MB`);
    set('#hudUptime', up);
  }
  set('#hudTarget', cur ? cur.name : 'none');
  const owner = state.settings.ownerFriendId || (state.settings.owners || [])[0] || '';
  set('#hudOwner', owner || 'not set');
  const ownerEl = $('#hudOwner');
  if (ownerEl) ownerEl.classList.toggle('good', Boolean(owner));
}

/* --------------------------------------------------------------- render UI */

function renderAccounts() {
  const list = $('#accList');
  const query = state.accQuery.trim().toLowerCase();
  const filter = state.accFilter || 'all';
  const shown = state.accounts.filter(account => {
    if (filter === 'online' && account.status !== 'online') return false;
    if (filter === 'offline' && account.status === 'online') return false;
    if (!query) return true;
    const hay = [
      account.name,
      account.tag,
      account.note,
      account.user?.username,
      account.user?.displayName,
      account.user?.tag,
    ].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(query);
  });
  const empty = $('#accEmpty');
  if (empty) {
    empty.style.display = shown.length ? 'none' : 'block';
    if (!shown.length && state.accounts.length) {
      empty.innerHTML = 'No accounts match this filter.<br />Clear the search or switch filter.';
    } else if (!shown.length) {
      empty.innerHTML = 'No accounts yet.<br />Add one to start.';
    }
  }
  list.innerHTML = shown
    .map(account => {
      const active = account.id === state.selected ? 'active' : '';
      const last = account.lastAction;
      const joinMark = last && last.kind === 'join-server' && !last.ok ? '❌ ' : '';
      const sub = account.voice
        ? `${account.voice.guildName || ''} / ${account.voice.channelName}`
        : account.status === 'online'
          ? `${account.guilds} servers`
          : account.status === 'error'
            ? account.error || 'login failed'
            : account.status;
      const tag = account.tag ? `<span class="acc-tag">${esc(account.tag)}</span> ` : '';
      const tools =
        account.status === 'online'
          ? `<div class="acc-tools">
              <button class="mini" data-quick="join" title="Join voice">🎧</button>
              ${account.voice ? '<button class="mini hot" data-quick="leave" title="Leave voice">✕</button>' : ''}
            </div>`
          : '';
      return `
      <div class="acc ${active}" data-id="${account.id}" title="${esc(account.note || account.tag || '')}">
        <div class="avatar">${account.user?.avatar ? `<img src="${esc(account.user.avatar)}" alt="" />` : esc(initials(account.name))}</div>
        <div class="acc-meta">
          <div class="acc-name">${esc(account.name)}</div>
          <div class="acc-sub">${joinMark}${tag}${esc(sub)}</div>
        </div>
        ${tools}
        <span class="dot ${statusDot(account)}"></span>
      </div>`;
    })
    .join('');

  $$('.acc').forEach(el => (el.onclick = () => {
    state.selected = el.dataset.id;
    renderAccounts();
    renderStage();
  }));

  $$('.acc [data-quick]').forEach(btn => {
    btn.onclick = async event => {
      event.stopPropagation();
      const id = btn.closest('.acc').dataset.id;
      const account = state.accounts.find(a => a.id === id);
      state.selected = id;
      if (btn.dataset.quick === 'join') {
        openVoiceModal(account);
      } else {
        await api(`/accounts/${id}/action`, { method: 'POST', body: { type: 'leave' } }).catch(err => toast(err.message, 'error'));
      }
    };
  });
}

function renderStage() {
  const account = current();
  const stage = $('#stage');
  if (!account) {
    stopMeterPoll();
    if (stage.dataset.sig === 'none') return;
    stage.dataset.sig = 'none';
    stage.innerHTML = `
      <div class="stage-empty glass">
        <div class="orb"></div>
        <h2>Select an account</h2>
        <p>Voice and soundboard controls show up here.</p>
      </div>`;
    return;
  }

  const online = account.status === 'online';
  const muted = Boolean(account.voice?.selfMuted);
  const sig = JSON.stringify([
    account.id,
    account.name,
    account.status,
    account.guilds,
    account.user?.tag,
    account.user?.avatar,
    account.user?.displayName,
    account.user?.bio,
    account.user?.pronouns,
    account.user?.accentColor,
    account.user?.username,
    account.tag,
    account.note,
    account.presence,
    account.voice,
    account.volume,
    account.autoJoin,
    account.friendOwner,
    account.lastAction,
    state.settings.ownerFriendId || '',
    (state.settings.owners || [])[0] || '',
    state.settings.autoFriendOwner,
    state.settings.customSound,
    state.sounds.map(sound => sound.name),
    state.settings.elite,
    account.queue,
  ]);
  if (stage.dataset.sig === sig) return;
  stage.dataset.sig = sig;

  const friend = account.friendOwner;
  const ownerTarget = state.settings.ownerFriendId || (state.settings.owners || [])[0] || '';
  const friendChip = friend
    ? `<span class="chip ${['sent', 'accepted', 'already-friend'].includes(friend.status) ? 'live' : friend.status === 'error' ? 'muted' : ''}">👤 ${esc(friend.text || friend.status)}${friend.target ? ` · ${esc(friend.target)}` : ''}</span>`
    : '<span class="chip">auto-friend ' + (state.settings.autoFriendOwner !== false ? 'on login' : 'off') + '</span>';
  const presence = account.presence || { status: 'online', activityType: '', activityText: '' };
  const presenceChip = (presence.status !== 'online' || presence.activityType)
    ? `<span class="chip presence-chip">◉ ${esc(presence.status)}${presence.activityType && presence.activityText ? ` · ${esc(presence.activityType)} ${esc(presence.activityText)}` : ''}</span>`
    : '';
  const tagChip = account.tag ? `<span class="chip tag-chip">#${esc(account.tag)}</span>` : '';
  const actionChip = account.lastAction
    ? `<span class="chip ${account.lastAction.ok ? 'live' : 'muted'}">${account.lastAction.ok ? '✅' : '❌'} ${esc(account.lastAction.text || '')}</span>`
    : '';
  const voiceChip = account.voice
    ? `<span class="chip voice">🔊 ${esc(account.voice.guildName || '')} / ${esc(account.voice.channelName)}${
        account.voice.playing ? ` · ${esc(account.voice.playing)}` : ''
      }</span>`
    : '';

  stage.innerHTML = `
    <div class="hero glass">
      <div class="avatar">${account.user?.avatar ? `<img src="${esc(account.user.avatar)}" alt="" />` : esc(initials(account.name))}</div>
      <div class="hero-info">
        <h2>${esc(account.name)}</h2>
        <div class="tag">${esc(account.user?.displayName ? `${account.user.displayName} · @${account.user.username || ''}` : (account.user?.tag || account.user?.username || 'not logged in'))}</div>
        ${account.user?.bio ? `<p class="profile-bio-line">${esc(account.user.bio)}</p>` : ''}
        ${account.note ? `<p class="profile-bio-line account-note-line">📝 ${esc(account.note)}</p>` : ''}
        <div class="chips">
          <span class="chip ${online ? 'live' : ''}"><span class="dot ${statusDot(account)}"></span>${esc(account.status)}</span>
          ${presenceChip}
          ${actionChip}
          ${tagChip}
          ${online ? `<span class="chip">${account.guilds} servers</span>` : ''}
          ${voiceChip}
          ${muted ? '<span class="chip muted">🔇 muted</span>' : ''}
        </div>
      </div>
      <div class="hero-actions">
        <button class="btn ghost small" data-act="playlists" title="Saved playlists">🎵 Playlists</button>
        <button class="btn ghost small act-profile-btn" data-act="avatar" title="Change this account's avatar" ${online ? '' : 'disabled'}>🖼 Change avatar</button>
        <button class="btn ghost small act-profile-btn" data-act="username" title="Change this account's username" ${online ? '' : 'disabled'}>✏ Change username</button>
        <button class="icon-btn" data-act="profile" title="Edit Discord profile" ${online ? '' : 'disabled'}>👤</button>
        <button class="icon-btn" data-act="edit" title="Edit account">✎</button>
        <button class="icon-btn" data-act="delete" title="Delete account">🗑</button>
        ${
          online
            ? '<button class="btn ghost" data-act="logout">Log out</button>'
            : `<button class="btn accent" data-act="login">Log in</button>`
        }
      </div>
    </div>

    <div class="tiles">
      <button class="tile cyan" data-act="join" ${online ? '' : 'disabled'}>
        <span class="glyph">🎧</span>
        <span><span class="label">Join voice</span><span class="sub">pick a channel</span></span>
      </button>
      <button class="tile coral" data-act="leave" ${online ? '' : 'disabled'}>
        <span class="glyph">✕</span>
        <span><span class="label">Leave voice</span><span class="sub">disconnect</span></span>
      </button>
      <button class="tile amber" data-act="play" ${online ? '' : 'disabled'}>
        <span class="glyph">▶</span>
        <span><span class="label">Play my sound</span><span class="sub">${esc(state.settings.customSound || 'set it in Settings')}</span></span>
      </button>
      <button class="tile mint" data-act="stop" ${online ? '' : 'disabled'}>
        <span class="glyph">⏹</span>
        <span><span class="label">Stop audio</span><span class="sub">cut the sound</span></span>
      </button>
      <button class="tile violet" data-act="mute" ${online && account.voice ? '' : 'disabled'}>
        <span class="glyph">${muted ? '🔇' : '🎙'}</span>
        <span><span class="label">${muted ? 'Unmute' : 'Mute'}</span><span class="sub">microphone</span></span>
      </button>
      <button class="tile mint" data-act="livemic" ${online && account.voice ? '' : 'disabled'}>
        <span class="glyph">${account.liveMic ? '⏹' : '🎤'}</span>
        <span><span class="label">${account.liveMic ? 'Stop live mic' : 'Live mic'}</span><span class="sub">${account.liveMic ? 'mic → Elite DSP → voice' : 'your mic + Elite DSP, no cable'}</span></span>
      </button>
    </div>

    <div class="strip glass">
      <label class="strip-item">
        <span>Volume</span>
        <input type="range" id="volRange" min="0" max="200" step="5" value="${Math.round((account.volume ?? 1) * 100)}" ${online ? '' : 'disabled'} />
        <b id="volVal">${Math.round((account.volume ?? 1) * 100)}%</b>
      </label>
      <label class="strip-item">
        <input type="checkbox" id="autoJoin" ${account.autoJoin ? 'checked' : ''} />
        <span>Rejoin voice after login</span>
      </label>
    </div>

    <div class="panel-block glass owner-panel">
      <div class="owner-head">
        <div>
          <h3>Owner link &amp; servers</h3>
          <small class="hint">${ownerTarget ? `Friend target: ${esc(ownerTarget)}` : 'Set an Owner user ID in Settings for automatic friend requests.'}</small>
        </div>
        ${friendChip}
      </div>
      <form class="say-row" id="joinServerForm">
        <input id="joinInvite" placeholder="discord.gg/invite or invite code" autocomplete="off" />
        <button class="btn accent" type="submit" ${online ? '' : 'disabled'}>Join server</button>
        <button class="btn ghost" type="button" id="joinAllBtn" ${online ? '' : 'disabled'}>All online</button>
      </form>
      <div class="chips" id="joinResults"></div>
      <div class="owner-row">
        <button class="btn ghost small" type="button" id="friendOwnerBtn" ${online ? '' : 'disabled'}>Send friend request to owner</button>
        <button class="btn ghost small" type="button" id="cameraAllBtn">🎥 Fake camera all</button>
        <button class="btn ghost small" type="button" id="cameraAllOffBtn">🎥 Camera off</button>
        <span class="hint">${friend ? esc(friend.text || '') : 'Auto-sends when this account logs in if enabled in Settings.'}</span>
      </div>
    </div>

    <div class="panel-block glass">
      <h3>Soundboard${account.voice ? ` · ${esc(account.voice.channelName)}` : ''}</h3>
      <div class="sounds" id="soundGrid"></div>
    </div>

    <div class="panel-block glass elite-panel" id="elitePanel">
      <div class="elite-head">
        <div>
          <h3>Elite DSP <span class="elite-tag">runs before Opus · no cable</span></h3>
          <small class="hint">Gain, EQ, gate, voice changer, echo, bleed, reverb, pan and limiter run in this panel's own PCM path. Nothing else to install.</small>
        </div>
        <div class="elite-head-right">
          <span class="elite-status" id="eliteMeter">idle</span>
          <label class="elite-check"><input type="checkbox" id="eliteEnabled" ${eliteCfg().enabled ? 'checked' : ''} /><span>chain on</span></label>
          <button class="btn ghost small" id="eliteUndo" title="Undo the last Elite DSP change">↶ Undo</button>
        </div>
      </div>
      <div class="elite-tabs" id="eliteTabs">
        ${ELITE_TABS.map(([id, label]) => `<button class="elite-tab ${state.eliteTab === id ? 'active' : ''}" data-etab="${id}" type="button">${label}</button>`).join('')}
      </div>
      <div class="elite-body" id="eliteBody"></div>
    </div>
  `;

  stage.querySelectorAll('[data-act]').forEach(btn => (btn.onclick = () => onStageAction(btn.dataset.act, account)));
  bindJoinOwner(account);
  renderSounds(account);
  bindElitePanel(account);
  renderEliteBody(account);
  startMeterPoll(account);

  const vol = $('#volRange');
  if (vol) {
    vol.oninput = () => ($('#volVal').textContent = `${vol.value}%`);
    vol.onchange = async () => {
      try {
        await api(`/accounts/${account.id}`, { method: 'PATCH', body: { volume: Number(vol.value) / 100 } });
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  const autoJoin = $('#autoJoin');
  if (autoJoin) {
    autoJoin.onchange = async () => {
      try {
        await api(`/accounts/${account.id}`, { method: 'PATCH', body: { autoJoin: autoJoin.checked } });
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

}

function bindJoinOwner(account) {
  const form = $('#joinServerForm');
  const inviteInput = $('#joinInvite');
  if (form) {
    form.onsubmit = async event => {
      event.preventDefault();
      const invite = (inviteInput?.value || '').trim();
      if (!invite) return toast('Paste a server invite link or code.', 'error');
      try {
        const result = await api(`/accounts/${account.id}/action`, {
          method: 'POST',
          body: { type: 'join-server', invite },
        });
        toast(`Joined server ${result.guild || result.code}.`, 'ok');
        if (inviteInput) inviteInput.value = '';
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }
  const allBtn = $('#joinAllBtn');
  if (allBtn) {
    allBtn.onclick = async () => {
      const invite = (inviteInput?.value || '').trim();
      if (!invite) return toast('Paste a server invite link or code.', 'error');
      try {
        const result = await api('/join/all', { method: 'POST', body: { invite } });
        const failed = (result.results || []).filter(r => !r.ok).length;
        const first = (result.results || []).find(r => r.ok);
        const box = $('#joinResults');
        if (box) {
          box.innerHTML = (result.results || [])
            .map(r => `<span class="chip ${r.ok ? 'live' : 'muted'}">${r.ok ? '✅' : '❌'} ${esc(r.name)}${r.ok ? '' : ` · ${esc(r.error || 'join failed')}`}</span>`)
            .join('');
        }
        toast(
          `Joined ${first?.guild || result.code || 'server'} on ${result.joined || 0} account${result.joined === 1 ? '' : 's'}${failed ? `, ❌ ${failed} failed` : ''}.`,
          failed && !result.joined ? 'error' : 'ok',
        );
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }
  const camOn = $('#cameraAllBtn');
  if (camOn) camOn.onclick = async () => {
    try {
      const r = await api('/camera/all', { method: 'POST', body: { on: true } });
      toast(`Fake camera started on ${r.started || 0} account${r.started === 1 ? '' : 's'}.`, r.ok ? 'ok' : 'error');
    } catch (err) { toast(err.message, 'error'); }
  };
  const camOff = $('#cameraAllOffBtn');
  if (camOff) camOff.onclick = async () => {
    try {
      const r = await api('/camera/all', { method: 'POST', body: { on: false } });
      toast(`Fake camera stopped on ${r.stopped || 0} account${r.stopped === 1 ? '' : 's'}.`, 'ok');
    } catch (err) { toast(err.message, 'error'); }
  };
  const friendBtn = $('#friendOwnerBtn');
  if (friendBtn) {
    friendBtn.onclick = async () => {
      try {
        const result = await api(`/accounts/${account.id}/action`, {
          method: 'POST',
          body: { type: 'friend-owner' },
        });
        toast(result.text || `Friend status: ${result.status}`, result.status === 'error' ? 'error' : 'ok');
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }
}

function renderSounds(account) {
  const grid = $('#soundGrid');
  if (!grid) return;
  if (!state.sounds.length) {
    grid.innerHTML =
      '<span class="sounds-empty">No sounds yet.</span><button class="sound" id="soundAdd">+ add sound</button>';
  } else {
    grid.innerHTML =
      state.sounds
        .map(
          sound =>
            `<button class="sound" data-sound="${esc(sound.name)}"><span class="spark">▶</span>${esc(sound.name)}<span class="del" data-del="${esc(
              sound.name,
            )}" title="Delete">✕</span></button>`,
        )
        .join('') +
      `<button class="sound loop ${state.loop ? 'on' : ''}" id="loopBtn">⟳ loop ${state.loop ? 'on' : 'off'}</button>` +
      '<button class="sound" id="soundAdd">+ add sound</button>';
  }

  const loopBtn = $('#loopBtn');
  if (loopBtn) {
    loopBtn.onclick = () => {
      state.loop = !state.loop;
      try {
        localStorage.setItem('wd0021-loop', state.loop ? '1' : '0');
      } catch {}
      renderSounds(account);
    };
  }

  grid.querySelectorAll('.sound[data-sound]').forEach(btn => {
    btn.onclick = async event => {
      const delName = event.target.dataset?.del;
      if (delName) {
        event.stopPropagation();
        if (!confirm(`Delete sound "${delName}"?`)) return;
        try {
          await api(`/sounds/${encodeURIComponent(delName)}`, { method: 'DELETE' });
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      try {
        await api(`/accounts/${account.id}/action`, {
          method: 'POST',
          body: { type: 'sound', name: btn.dataset.sound, loop: state.loop },
        });
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  const add = $('#soundAdd');
  if (add) {
    add.onclick = () => {
      // A plain soundboard upload must not replace the play sound.
      state.uploadAsCustom = false;
      $('#soundUpload').click();
    };
  }
}

/* ------------------------------------------------------------- Elite DSP UI */

let meterTimer = null;

async function patchElite(patch) {
  try {
    await api('/settings', { method: 'PATCH', body: { elite: patch } });
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function importApo(body) {
  try {
    const res = await api('/elite/apo', { method: 'POST', body });
    if (res.elite) {
      state.settings.elite = res.elite;
      renderEliteBody(current());
    }
    const bits = [`${res.bands} bands`];
    if (res.preampDb) bits.push(`preamp ${res.preampDb > 0 ? '+' : ''}${res.preampDb} dB`);
    if (res.stats && res.stats.skipped) bits.push(`${res.stats.skipped} skipped`);
    toast(`APO imported: ${bits.join(' · ')}`);
    if (res.warnings && res.warnings.length) console.warn('APO import warnings:', res.warnings);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function fmtGain(gain) {
  const db = 20 * Math.log10(Math.max(1, Number(gain) || 1));
  const g = gain >= 100 ? Math.round(gain) : Math.round(gain * 10) / 10;
  return `${g}x (+${db.toFixed(1)} dB)`;
}

function meterText(m) {
  if (!m) return 'idle';
  return `peak ${m.peakDb} dB · rms ${m.rmsDb} dB${m.clipped ? ' · CLIP' : ''}${m.limiting ? ` · limit ${m.reductionDb} dB` : ''}`;
}

function rangeRow(label, id, min, max, step, value, unit = '', disabled = false) {
  return `<label class="elite-range"><span>${label}</span><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}" ${disabled ? 'disabled' : ''} /><b id="${id}Val" data-unit="${unit}">${value}${unit}</b></label>`;
}

function bindEliteRange(id, commit, format = v => v) {
  const el = $(`#${id}`);
  if (!el) return;
  const out = $(`#${id}Val`);
  el.oninput = () => {
    if (out) out.textContent = `${format(Number(el.value))}${out.dataset.unit || ''}`;
  };
  el.onchange = () => commit(Number(el.value));
}

function stopMeterPoll() {
  clearInterval(meterTimer);
  meterTimer = null;
}

function startMeterPoll(account) {
  stopMeterPoll();
  if (!account || account.status !== 'online') return;
  const update = async () => {
    // Stop polling once the account is gone or another account is selected, so a deleted
    // account is never asked for its meter (the server answers 400 to that).
    if (state.selected !== account.id || !state.accounts.some(a => a.id === account.id)) {
      stopMeterPoll();
      return;
    }
    try {
      const { meter } = await api(`/accounts/${account.id}/meter`);
      state.lastMeter = meter;
      const chip = $('#eliteMeter');
      if (chip) {
        chip.textContent = meterText(meter);
        chip.className = `elite-status ${meter?.clipped ? 'hot' : meter?.limiting ? 'warm' : ''}`;
      }
      const detail = $('#eliteMeterDetail');
      if (detail) detail.textContent = meterText(meter);
      const bar = $('#eliteMeterBar');
      if (bar && meter) {
        const pct = Math.max(0, Math.min(100, ((meter.peakDb + 60) / 60) * 100));
        bar.style.width = `${pct}%`;
        bar.dataset.state = meter.clipped ? 'hot' : pct > 90 ? 'warm' : '';
      }
    } catch {}
  };
  update();
  meterTimer = setInterval(update, 500);
}

function bindElitePanel(account) {
  const enabled = $('#eliteEnabled');
  if (enabled) enabled.onchange = () => patchElite({ enabled: enabled.checked });
  const undo = $('#eliteUndo');
  if (undo) {
    undo.onclick = async () => {
      try {
        await api('/elite/undo', { method: 'POST' });
        toast('Elite DSP change undone.');
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }
  $$('#eliteTabs .elite-tab').forEach(btn => {
    btn.onclick = () => {
      state.eliteTab = btn.dataset.etab;
      try {
        localStorage.setItem('wd0021-elite-tab', state.eliteTab);
      } catch {}
      $$('#eliteTabs .elite-tab').forEach(b => b.classList.toggle('active', b === btn));
      renderEliteBody(account);
    };
  });
}

function renderEliteBody(account) {
  const body = $('#eliteBody');
  if (!body) return;
  const c = eliteCfg();
  const online = account.status === 'online';
  const tab = state.eliteTab;

  if (tab === 'gain') {
    const pos = Math.round((Math.log10(Math.max(1, c.gain)) / Math.log10(MAX_GAIN)) * 100);
    body.innerHTML = `
      <div class="elite-row wrap">
        ${GAIN_PRESET_ORDER.map(p => `<button class="ep-btn ${c.gainPreset === p ? 'active' : ''}" data-gain-preset="${p}" type="button">${p}</button>`).join('')}
      </div>
      <div class="elite-grid">
        <label class="elite-range"><span>Gain <b id="eliteGainVal">${fmtGain(c.gain)}</b></span>
          <input type="range" id="eliteGain" min="0" max="100" step="0.5" value="${pos}" />
        </label>
        <div class="elite-actions">
          <button class="btn accent small" id="eliteMaxOut" type="button">MAX OUT</button>
          <button class="btn ghost small" id="eliteFullSend" type="button">FULL SEND</button>
          <label class="elite-check"><input type="checkbox" id="eliteSafety" ${c.safetyLock ? 'checked' : ''} /><span>safety lock (max 8x)</span></label>
        </div>
      </div>
      <small class="hint">STOCK 1× → EXTINCTION 50000× → OMEGA 500000× → ANNIHILATION 5000000×. MAX OUT = 5000000×, FULL SEND = 5000000× + max bleed with the gate cleared. The limiter keeps peaks under 0 dBFS; there is no level above full scale, so very high presets saturate instead of clipping into a wrap-around.</small>`;
    $$('#eliteBody [data-gain-preset]').forEach(btn => (btn.onclick = () => patchElite({ gainPreset: btn.dataset.gainPreset })));
    const gr = $('#eliteGain');
    if (gr) {
      gr.oninput = () => {
        const g = Math.pow(10, (Number(gr.value) / 100) * Math.log10(MAX_GAIN));
        $('#eliteGainVal').textContent = fmtGain(Math.max(1, g));
      };
      gr.onchange = () => {
        const g = Math.round(Math.pow(10, (Number(gr.value) / 100) * Math.log10(MAX_GAIN)) * 100) / 100;
        patchElite({ gain: Math.max(1, g) });
      };
    }
    const maxOut = $('#eliteMaxOut');
    if (maxOut) maxOut.onclick = () => patchElite({ maxOut: true });
    const fullSend = $('#eliteFullSend');
    if (fullSend) fullSend.onclick = () => patchElite({ fullSend: true });
    const safety = $('#eliteSafety');
    if (safety) safety.onchange = () => patchElite({ safetyLock: safety.checked });
    return;
  }

  if (tab === 'pan') {
    const mode = PAN_MODES.find(m => m.id === c.pan.mode) || PAN_MODES[0];
    body.innerHTML = `
      <div class="elite-row wrap">
        ${PAN_MODES.map(m => `<button class="ep-btn ${c.pan.mode === m.id ? 'active' : ''}" data-pan="${m.id}" type="button">${m.label}</button>`).join('')}
      </div>
      <p class="elite-hint" id="panHint">${esc(mode.hint)}</p>
      <div class="elite-grid">
        <label class="elite-check"><input type="checkbox" id="eliteCues" ${c.pan.cues ? 'checked' : ''} /><span>mono-safe cues (tilt + early reflection)</span></label>
        <label class="elite-check"><input type="checkbox" id="eliteStereo" ${c.stereo.enabled ? 'checked' : ''} /><span>stereo send (2-channel Opus, no cable)</span></label>
        <label class="elite-range"><span>Stereo bitrate <b id="eliteBitrateVal">${c.stereo.bitrate} kbps</b></span>
          <input type="range" id="eliteBitrate" min="64" max="512" step="32" value="${c.stereo.bitrate}" />
        </label>
      </div>
      <small class="hint">The encoder is opened as 2-channel Opus (48 kHz) on every play, so LEFT/RIGHT/FRONT/BACK are carried in the audio itself without VB-Audio cable or any virtual device. Stereo send sets the bitrate (higher survives hot/clipped signals better) and turns FEC off; a new value applies to the next sound. Discord may cap the channel bitrate on its side. A mono listener still gets the cue — mono levels: ${PAN_MODES.map(m => `${m.label} ${PAN_MONO_DB[m.id]} dB`).join(' · ')}.</small>`;
    $$('#eliteBody [data-pan]').forEach(btn => {
      btn.onclick = () => {
        const m = PAN_MODES.find(x => x.id === btn.dataset.pan);
        const hint = $('#panHint');
        if (hint && m) hint.textContent = m.hint;
        patchElite({ panMode: btn.dataset.pan });
      };
    });
    const cues = $('#eliteCues');
    if (cues) cues.onchange = () => patchElite({ pan: { cues: cues.checked } });
    const stereo = $('#eliteStereo');
    if (stereo) stereo.onchange = () => patchElite({ stereo: { enabled: stereo.checked } });
    const bit = $('#eliteBitrate');
    if (bit) {
      bit.oninput = () => ($('#eliteBitrateVal').textContent = `${bit.value} kbps`);
      bit.onchange = () => patchElite({ stereo: { bitrate: Number(bit.value) } });
    }
    return;
  }

  if (tab === 'voice') {
    const v = c.voice;
    body.innerHTML = `
      <div class="elite-row wrap">
        ${VOICE_PRESET_ORDER.map(p => `<button class="ep-btn ${c.voicePreset === p ? 'active' : ''}" data-voice-preset="${p}" type="button">${p}</button>`).join('')}
      </div>
      <div class="elite-grid two">
        ${rangeRow('Pitch', 'elitePitch', -12, 12, 1, v.pitch, ' st')}
        ${rangeRow('Formant (3-resonator approx.)', 'eliteFormant', -12, 12, 1, v.formant, ' st')}
      </div>
      <label class="elite-check"><input type="checkbox" id="eliteRobot" ${v.robot ? 'checked' : ''} /><span>robot ring modulator (40 Hz)</span></label>
      <div class="elite-sub">
        <label class="elite-check"><input type="checkbox" id="eliteEchoOn" ${v.echo.on ? 'checked' : ''} /><span>echo · feedback delay</span></label>
        <div class="elite-grid two">
          ${rangeRow('Echo time', 'eliteEchoTime', 20, 1000, 10, v.echo.time, ' ms', !v.echo.on)}
          ${rangeRow('Echo feedback', 'eliteEchoFb', 0, 85, 1, Math.round(v.echo.feedback * 100), '%', !v.echo.on)}
          ${rangeRow('Echo mix', 'eliteEchoMix', 0, 100, 1, v.echo.mix, '%', !v.echo.on)}
        </div>
      </div>
      <div class="elite-sub">
        <label class="elite-check"><input type="checkbox" id="eliteVerbOn" ${v.verb.on ? 'checked' : ''} /><span>reverb · Freeverb tail</span></label>
        <div class="elite-grid two">
          <label class="elite-select"><span>Type</span><select id="eliteVerbType" class="select" ${v.verb.on ? '' : 'disabled'}>
            ${VERB_ORDER.map(t => `<option value="${t}" ${v.verb.type === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select></label>
          ${rangeRow('Decay', 'eliteVerbDecay', 0.2, 4, 0.1, v.verb.decay, ' s', !v.verb.on)}
          ${rangeRow('Damp', 'eliteVerbDamp', 0, 95, 1, v.verb.damp, '%', !v.verb.on)}
          ${rangeRow('Pre-delay', 'eliteVerbPre', 0, 200, 1, v.verb.predelay, ' ms', !v.verb.on)}
          ${rangeRow('Mix', 'eliteVerbMix', 0, 100, 1, v.verb.mix, '%', !v.verb.on)}
          ${rangeRow('Low cut', 'eliteVerbLow', 20, 600, 10, v.verb.lowcut, ' Hz', !v.verb.on)}
        </div>
      </div>
      <small class="hint">Pitch and robot run in the granular / ring-mod stage, formant is a three-resonator approximation, echo is a feedback delay and reverb is the Freeverb tail. A voice preset resets the voice section to that character.</small>`;
    $$('#eliteBody [data-voice-preset]').forEach(btn => (btn.onclick = () => patchElite({ voicePreset: btn.dataset.voicePreset })));
    bindEliteRange('elitePitch', v => patchElite({ voice: { pitch: v } }));
    bindEliteRange('eliteFormant', v => patchElite({ voice: { formant: v } }));
    const robot = $('#eliteRobot');
    if (robot) robot.onchange = () => patchElite({ voice: { robot: robot.checked } });
    const echoOn = $('#eliteEchoOn');
    if (echoOn) echoOn.onchange = () => patchElite({ voice: { echo: { on: echoOn.checked } } });
    bindEliteRange('eliteEchoTime', v => patchElite({ voice: { echo: { time: v } } }));
    bindEliteRange('eliteEchoFb', v => patchElite({ voice: { echo: { feedback: v / 100 } } }));
    bindEliteRange('eliteEchoMix', v => patchElite({ voice: { echo: { mix: v } } }));
    const verbOn = $('#eliteVerbOn');
    if (verbOn) verbOn.onchange = () => patchElite({ voice: { verb: { on: verbOn.checked } } });
    const verbType = $('#eliteVerbType');
    if (verbType) verbType.onchange = () => patchElite({ voice: { verb: { on: true, type: verbType.value } } });
    bindEliteRange('eliteVerbDecay', v => patchElite({ voice: { verb: { decay: v } } }), v => Number(v).toFixed(1));
    bindEliteRange('eliteVerbDamp', v => patchElite({ voice: { verb: { damp: v } } }));
    bindEliteRange('eliteVerbPre', v => patchElite({ voice: { verb: { predelay: v } } }));
    bindEliteRange('eliteVerbMix', v => patchElite({ voice: { verb: { mix: v } } }));
    bindEliteRange('eliteVerbLow', v => patchElite({ voice: { verb: { lowcut: v } } }));
    return;
  }

  if (tab === 'bleed') {
    const b = c.bleed;
    body.innerHTML = `
      <div class="elite-row wrap">
        <label class="elite-check"><input type="checkbox" id="eliteBleedOn" ${b.on ? 'checked' : ''} /><span>bleed / distortion on</span></label>
        <label class="elite-select"><span>shape</span><select id="eliteBleedMode" class="select">
          ${DIST_ORDER.map(m => `<option value="${m}" ${b.mode === m ? 'selected' : ''}>${m}</option>`).join('')}
        </select></label>
      </div>
      <div class="elite-row wrap">
        ${BLEED_PRESET_ORDER.map(p => `<button class="ep-btn ${c.bleedPreset === p ? 'active' : ''}" data-bleed-preset="${p}" type="button">${p}</button>`).join('')}
      </div>
      <div class="elite-grid two">
        ${rangeRow('Drive', 'eliteDrive', 0, 100, 1, b.drive, '%')}
        ${rangeRow('Tone', 'eliteTone', 0, 100, 1, b.tone, '%')}
        ${rangeRow('Bits (crush)', 'eliteBits', 1, 16, 1, b.bits, '')}
        ${rangeRow('Mix', 'eliteMix', 0, 100, 1, b.mix, '%')}
        ${rangeRow('Whistle (comb feedback)', 'eliteFeedback', 0, 92, 1, b.feedback, '%')}
      </div>
      <div class="elite-sub">
        <label class="elite-check"><input type="checkbox" id="eliteGateOn" ${c.gateOn ? 'checked' : ''} /><span>bleed gate (closes silence)</span></label>
        ${rangeRow('Gate threshold', 'eliteGateThreshold', -90, -6, 1, c.gateThreshold, ' dB', !c.gateOn)}
      </div>
      <div class="elite-meter"><div class="elite-meter-bar" id="eliteMeterBar"></div></div>
      <small class="hint" id="eliteMeterDetail">${esc(meterText(state.lastMeter))}</small>
      <small class="hint">soft = tanh drive, hard = straight clip, fold = wavefolder, crush = bit + rate reduction, bleed = asymmetric gain + 1.1 ms feedback comb + hiss lift. Presets: WHISPER / ELECTRIC / LEAK / HOSTILE / MELT. Everything passes the stereo-linked limiter.</small>`;
    $$('#eliteBody [data-bleed-preset]').forEach(btn => (btn.onclick = () => patchElite({ bleedPreset: btn.dataset.bleedPreset })));
    const on = $('#eliteBleedOn');
    if (on) on.onchange = () => patchElite({ bleed: { on: on.checked } });
    const mode = $('#eliteBleedMode');
    if (mode) mode.onchange = () => patchElite({ bleed: { on: true, mode: mode.value } });
    bindEliteRange('eliteDrive', v => patchElite({ bleed: { drive: v } }));
    bindEliteRange('eliteTone', v => patchElite({ bleed: { tone: v } }));
    bindEliteRange('eliteBits', v => patchElite({ bleed: { bits: v } }));
    bindEliteRange('eliteMix', v => patchElite({ bleed: { mix: v } }));
    bindEliteRange('eliteFeedback', v => patchElite({ bleed: { feedback: v } }));
    const gateOn = $('#eliteGateOn');
    if (gateOn) gateOn.onchange = () => patchElite({ gateOn: gateOn.checked });
    bindEliteRange('eliteGateThreshold', v => patchElite({ gateThreshold: v }));
    return;
  }

  if (tab === 'eq') {
    const bands = c.eqBands || [];
    body.innerHTML = `
      <div class="elite-row wrap">
        <label class="elite-check"><input type="checkbox" id="eliteEqOn" ${c.eqOn ? 'checked' : ''} /><span>EQ on</span></label>
        <label class="elite-select"><span>preset</span><select id="eliteEqPreset" class="select">
          <option value="">(custom)</option>
          ${c.eqPreset && !EQ_PRESET_ORDER.includes(c.eqPreset) ? `<option value="${esc(c.eqPreset)}" selected>${esc(c.eqPreset)}</option>` : ''}
          ${EQ_PRESET_ORDER.map(p => `<option value="${esc(p)}" ${c.eqPreset === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}
        </select></label>
        <button class="btn ghost small" id="eliteEqAdd" type="button">+ band</button>
        <button class="btn ghost small" id="eliteEqApo" type="button" title="Import an Equalizer APO / Peace config.txt">Import APO config</button>
        <button class="btn ghost small" id="eliteEqApoAuto" type="button" title="Read C:\Program Files\EqualizerAPO\config\config.txt">Auto-detect APO</button>
        <input type="file" id="eliteEqApoFile" accept=".txt,.apo,.peace,.eq,text/plain" hidden />
      </div>
      ${rangeRow('Preamp trim', 'elitePreamp', -24, 24, 0.5, c.preampDb ?? 0, ' dB')}
      <div class="elite-bands">
        ${bands.length
          ? bands.map((b, i) => `
            <div class="elite-band" data-band="${i}">
              <select class="select eq-band-type">${EQ_TYPES.map(t => `<option value="${t}" ${b.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
              <input type="number" class="eq-band-freq" min="20" max="20000" step="1" value="${b.freq}" title="Freq (Hz)" />
              <input type="number" class="eq-band-gain" min="-24" max="24" step="0.5" value="${b.gain}" title="Gain (dB)" />
              <input type="number" class="eq-band-q" min="0.1" max="20" step="0.1" value="${b.q}" title="Q" />
              <button class="mini" data-eq-remove="${i}" title="Remove band" type="button">✕</button>
            </div>`).join('')
          : '<small class="hint">No bands. Pick a preset or add one.</small>'}
      </div>
      <small class="hint">Preamp → EQ bands → clip / limiter. Presets: ${EQ_PRESET_ORDER.join(' · ')}. Import APO runs Equalizer APO / Peace filters (PK, LS/HS, LP/HP, GraphicEQ, Bass/Treble, Includes) as up to 32 bands in our own DSP — no APO install, no DLL, no virtual cable. VST/DLL lines are skipped with a warning.</small>`;
    const eqOn = $('#eliteEqOn');
    if (eqOn) eqOn.onchange = () => patchElite({ eqOn: eqOn.checked });
    const preset = $('#eliteEqPreset');
    if (preset) preset.onchange = () => { if (preset.value) patchElite({ eqPreset: preset.value }); };
    const add = $('#eliteEqAdd');
    if (add) add.onclick = () => patchElite({ eqBandAdd: true });
    bindEliteRange('elitePreamp', v => patchElite({ preampDb: v }));
    const apoBtn = $('#eliteEqApo');
    const apoFile = $('#eliteEqApoFile');
    if (apoBtn && apoFile) {
      apoBtn.onclick = () => apoFile.click();
      apoFile.onchange = async () => {
        const file = apoFile.files && apoFile.files[0];
        if (!file) return;
        try {
          const text = await file.text();
          await importApo({ name: file.name, text });
        } catch (err) {
          toast(err.message, 'error');
        }
        apoFile.value = '';
      };
    }
    const apoAuto = $('#eliteEqApoAuto');
    if (apoAuto) apoAuto.onclick = () => importApo({ auto: true });
    $$('#eliteBody .elite-band').forEach(row => {
      const i = Number(row.dataset.band);
      const commit = () => {
        patchElite({
          eqBandIndex: i,
          eqBand: {
            type: row.querySelector('.eq-band-type').value,
            freq: Number(row.querySelector('.eq-band-freq').value),
            gain: Number(row.querySelector('.eq-band-gain').value),
            q: Number(row.querySelector('.eq-band-q').value),
          },
        });
      };
      row.querySelectorAll('select, input').forEach(el => (el.onchange = commit));
      const rm = row.querySelector('[data-eq-remove]');
      if (rm) rm.onclick = () => patchElite({ eqBandRemove: i });
    });
    return;
  }

  if (tab === 'song') {
    const q = account.queue || { items: [], index: -1, shuffle: false, active: false };
    const names = state.sounds.map(s => s.name);
    const playAllOn = state.elitePlayAll !== false;
    const onlineCount = state.accounts.filter(a => a.status === 'online').length;
    body.innerHTML = `
      ${rangeRow('Song level', 'eliteSongLevel', 0, 400, 5, Math.round(c.song.level * 100), '%')}
      <div class="elite-row wrap">
        <label class="elite-check"><input type="checkbox" id="elitePlayAll" ${playAllOn ? 'checked' : ''} /><span>play on all bots at once</span></label>
        <button class="btn accent small" id="elitePlaySel" type="button" ${online && names.length ? '' : 'disabled'}>▶ Play</button>
        <button class="btn accent small" id="elitePlayAllBtn" type="button" ${online && names.length ? '' : 'disabled'}>▶ Play on all bots</button>
        <button class="btn ghost small" id="eliteStopAllBtn" type="button">⏹ Stop all</button>
        <small class="hint">${onlineCount} online · uncheck the box to play on this account only</small>
      </div>
      <div class="elite-queue-head">
        <select id="eliteQueuePick" class="select" ${names.length ? '' : 'disabled'}>
          ${names.length ? names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('') : '<option value="">no sounds</option>'}
        </select>
        <button class="btn accent small" id="eliteQueueAdd" type="button" ${online && names.length ? '' : 'disabled'}>+ Add to queue</button>
        <button class="btn ghost small" id="eliteSongAddFiles" type="button" title="Upload songs and add them to the Elite DSP queue">+ Add songs</button>
        <input type="file" id="eliteSongFile" accept="audio/*,.mp3,.wav,.ogg,.flac,.m4a,.opus,.webm" multiple hidden />
        <button class="btn ghost small ${q.shuffle ? 'active' : ''}" id="eliteQueueShuffle" type="button" ${online ? '' : 'disabled'}>shuffle ${q.shuffle ? 'on' : 'off'}</button>
        <button class="btn ghost small" id="eliteQueuePrev" type="button" ${online && q.items.length ? '' : 'disabled'}>‹ Prev</button>
        <button class="btn ghost small" id="eliteQueueNext" type="button" ${online && q.items.length ? '' : 'disabled'}>Next ›</button>
        <button class="btn ghost small" id="eliteQueueClear" type="button" ${online && q.items.length ? '' : 'disabled'}>Clear</button>
      </div>
      <div class="elite-queue" id="eliteQueueList">
        ${q.items.length
          ? q.items.map((name, i) => `<button class="queue-item ${q.active && q.index === i ? 'active' : ''}" data-queue-index="${i}" type="button" ${online ? '' : 'disabled'}><span>${i + 1}</span>${esc(name)}</button>`).join('')
          : '<small class="hint">The queue is empty. Add sounds and the next one starts by itself when the current one ends.</small>'}
      </div>
      <small class="hint">The queue lives for this login session. A song that ends on its own advances the queue; Next / Prev walk it by hand and Shuffle picks a fresh track each time. Song level goes up to 400%. Use <b>+ Add songs</b> to upload tracks straight into this queue — they start playing the moment you click them (or automatically after the previous one ends).</small>`;
    bindEliteRange('eliteSongLevel', v => patchElite({ song: { level: v / 100 } }));
    const qAct = async payload => {
      try {
        await api(`/accounts/${account.id}/action`, { method: 'POST', body: payload });
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    const playEverywhere = async (name, loop = false) => {
      if (!name) return;
      try {
        const res = await api('/play-all', { method: 'POST', body: { name, loop } });
        const skipped = res.skipped || [];
        toast(
          `Playing “${res.sound}” on ${res.started} bot${res.started > 1 ? 's' : ''} at once.` +
            (skipped.length ? ` (${skipped.length} skipped: could not join voice)` : ''),
          'ok',
        );
      } catch (err) {
        reportClientError(`Play on all failed: ${err.message}`, account.id);
        toast(err.message, 'error');
      }
    };
    const playAllToggle = $('#elitePlayAll');
    if (playAllToggle) playAllToggle.onchange = () => { state.elitePlayAll = playAllToggle.checked; };
    const playSel = $('#elitePlaySel');
    if (playSel) {
      playSel.onclick = async () => {
        const name = $('#eliteQueuePick')?.value;
        if (!name) return;
        if (state.elitePlayAll !== false) await playEverywhere(name);
        else await qAct({ type: 'sound', name, loop: false });
      };
    }
    const playAllBtn = $('#elitePlayAllBtn');
    if (playAllBtn) {
      playAllBtn.onclick = async () => {
        const name = $('#eliteQueuePick')?.value;
        if (name) await playEverywhere(name);
      };
    }
    const stopAllBtn = $('#eliteStopAllBtn');
    if (stopAllBtn) {
      stopAllBtn.onclick = async () => {
        try {
          const res = await api('/stop-all', { method: 'POST', body: {} });
          toast(res.stopped ? `Stopped ${res.stopped} bot${res.stopped > 1 ? 's' : ''}.` : 'Nothing was playing.');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }
    const add = $('#eliteQueueAdd');
    if (add) add.onclick = () => qAct({ type: 'queue-add', name: $('#eliteQueuePick').value });
    const addFilesBtn = $('#eliteSongAddFiles');
    const addFilesInput = $('#eliteSongFile');
    if (addFilesBtn && addFilesInput) {
      addFilesBtn.onclick = () => addFilesInput.click();
      addFilesInput.onchange = async () => {
        const files = [...(addFilesInput.files || [])];
        addFilesInput.value = '';
        if (!files.length) return;
        const added = [];
        const queueStart = account.queue?.items?.length || 0;
        for (const file of files) {
          if (file.size > 25 * 1024 * 1024) {
            toast(`Skipped ${file.name}: over 25 MB.`, 'error');
            continue;
          }
          const name = file.name.replace(/\.[^.]+$/, '');
          try {
            const saved = await uploadSound(file, name);
            const soundName = saved.name || name;
            added.push(soundName);
            if (online) {
              try {
                await api(`/accounts/${account.id}/action`, {
                  method: 'POST',
                  body: { type: 'queue-add', name: soundName },
                });
              } catch (err) {
                reportClientError(`Queue add failed: ${err.message}`, account.id);
                toast(err.message, 'error');
              }
            }
          } catch (err) {
            reportClientError(`Song upload failed: ${err.message}`, account.id);
            toast(`${file.name}: ${err.message}`, 'error');
          }
        }
        if (added.length) {
          try {
            applyState(await (await fetch('/api/state')).json());
          } catch {}
          toast(
            online
              ? `Added ${added.length} song${added.length > 1 ? 's' : ''} to the queue.`
              : `Added ${added.length} song${added.length > 1 ? 's' : ''} to sounds.`,
            'ok',
          );
          if (online) {
            if (account.voice) {
              if (state.elitePlayAll !== false) await playEverywhere(added[0]);
              else await qAct({ type: 'queue-play', index: queueStart });
            } else {
              toast('Join a voice channel, then click the song in the queue to play it.', 'ok');
            }
          }
        }
      };
    }
    const shuffle = $('#eliteQueueShuffle');
    if (shuffle) shuffle.onclick = () => qAct({ type: 'queue-shuffle' });
    const prev = $('#eliteQueuePrev');
    if (prev) prev.onclick = () => qAct({ type: 'queue-prev' });
    const next = $('#eliteQueueNext');
    if (next) next.onclick = () => qAct({ type: 'queue-next' });
    const clear = $('#eliteQueueClear');
    if (clear) clear.onclick = () => qAct({ type: 'queue-clear' });
    $$('#eliteQueueList [data-queue-index]').forEach(btn => {
      btn.onclick = async () => {
        const index = Number(btn.dataset.queueIndex);
        const item = q.items[index];
        if (state.elitePlayAll !== false && item) await playEverywhere(item);
        else await qAct({ type: 'queue-play', index });
      };
    });
    return;
  }
}

function renderLog() {
  const log = $('#log');
  if (!log) return;
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const rows = state.logs.slice(-150);
  if (!rows.length) {
    log.innerHTML = '<div class="log-line"><span class="log-text">Console ready. Type help.</span></div>';
    return;
  }
  log.innerHTML = rows
    .map(entry => {
      const time = new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      return `<div class="log-line ${esc(entry.kind)}"><span class="log-time">${time}</span><span class="log-acc">${esc(
        entry.account,
      )}</span><span class="log-text">${esc(entry.text)}</span></div>`;
    })
    .join('');
  if (nearBottom) log.scrollTop = log.scrollHeight;
}

function renderTargets() {
  const select = $('#cmdTarget');
  const options = ['<option value="all">All accounts</option>']
    .concat(state.accounts.map(a => `<option value="${a.id}">${esc(a.name)}</option>`))
    .join('');
  if (select.dataset.options !== options) {
    select.innerHTML = options;
    select.dataset.options = options;
    if (state.selected && state.accounts.some(a => a.id === state.selected)) select.value = state.selected;
  }
}

/* ------------------------------------------------------------- interactions */

async function onStageAction(action, account) {
  try {
    if (action === 'login') {
      // A dead token can only be fixed with a fresh login, so open the account
      // modal instead of retrying the same rejected token.
      if (!account.hasToken || /invalid token|401: unauthorized/i.test(account.error || '')) {
        openAccountModal(account);
        setDiscordHint('This account needs a fresh login. Click “Log in in the Discord window” to update this same account.');
        return;
      }
      await api(`/accounts/${account.id}/login`, { method: 'POST' });
    }
    else if (action === 'logout') await api(`/accounts/${account.id}/logout`, { method: 'POST' });
    else if (action === 'delete') {
      if (!confirm(`Delete account "${account.name}"?`)) return;
      stopMeterPoll();
      await api(`/accounts/${account.id}`, { method: 'DELETE' });
    } else if (action === 'edit') openAccountModal(account);
    else if (action === 'profile' || action === 'avatar' || action === 'username') openProfileModal(account, action === 'profile' ? '' : action);
    else if (action === 'playlists') openPlaylistModal(account);
    else if (action === 'join') openVoiceModal(account);
    else if (action === 'leave') await api(`/accounts/${account.id}/action`, { method: 'POST', body: { type: 'leave' } });
    else if (action === 'stop') await api(`/accounts/${account.id}/action`, { method: 'POST', body: { type: 'stop' } });
    else if (action === 'mute') {
      const type = account.voice?.selfMuted ? 'unmute' : 'mute';
      await api(`/accounts/${account.id}/action`, { method: 'POST', body: { type } });
    }
    else if (action === 'play') {
      const name = state.settings.customSound || state.sounds[0]?.name;
      if (!name) return toast('Add your own sound in Settings first.', 'error');
      if (!account.voice) return openVoiceModal(account, name);
      await api(`/accounts/${account.id}/action`, { method: 'POST', body: { type: 'play', name, loop: state.loop } });
    }
    else if (action === 'livemic') await toggleLiveMic(account);
  } catch (err) {
    reportClientError(`Action ${action} failed: ${err.message}`, account?.id);
    toast(err.message, 'error');
  }
}

function readProfileFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve(null);
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) {
      return reject(new Error('Choose a PNG, JPG, WebP or GIF image.'));
    }
    if (file.size > 8 * 1024 * 1024) return reject(new Error('That image is larger than 8 MB.'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read that image.'));
    reader.readAsDataURL(file);
  });
}

function setProfilePreview() {
  const account = state.profileAccount;
  if (!account) return;
  const avatarBox = $('#profileAvatarPreview');
  const avatar = state.profileImages.avatar || (state.profileRemoves.avatar ? null : account.user?.avatar);
  if (avatarBox) {
    if (avatar) {
      avatarBox.innerHTML = `<img src="${esc(avatar)}" alt="" />`;
    } else {
      avatarBox.textContent = initials(account.name);
    }
  }
  const bannerBox = $('#profileBannerPreview');
  const banner = state.profileImages.banner || (state.profileRemoves.banner ? null : account.user?.banner);
  if (bannerBox) {
    if (banner) {
      bannerBox.style.backgroundImage = `url("${String(banner).replace(/"/g, '%22')}")`;
      bannerBox.innerHTML = '<span></span>';
    } else {
      bannerBox.style.backgroundImage = '';
      bannerBox.innerHTML = '<span>No banner</span>';
    }
  }
  const accentRaw = ($('#profAccent')?.value || '').trim().replace('#', '');
  if (avatarBox) {
    if (/^[0-9a-f]{6}$/i.test(accentRaw)) {
      avatarBox.style.boxShadow = `0 0 0 3px #${accentRaw}, 0 0 28px #${accentRaw}88`;
    } else {
      avatarBox.style.boxShadow = '';
    }
  }
}

function openProfileModal(account, focus = '') {
  state.profileAccount = account;
  state.profileImages = { avatar: null, banner: null };
  state.profileRemoves = { avatar: false, banner: false };
  const user = account.user || {};
  const initial = {
    displayName: user.displayName || '',
    bio: user.bio || '',
    pronouns: user.pronouns || '',
    accentColor: user.accentColor || '',
    username: user.username || '',
  };
  state.profileOriginal = initial;
  $('#profileAccountLabel').textContent = `Edit the Discord profile of ${account.name} (@${user.username || 'unknown'}).`;
  $('#profDisplayName').value = initial.displayName;
  $('#profBio').value = initial.bio;
  $('#profPronouns').value = initial.pronouns;
  $('#profAccent').value = initial.accentColor;
  $('#profAccentClear').checked = false;
  $('#profUsername').value = '';
  $('#profPassword').value = '';
  $('#profileAvatarRemove').checked = false;
  $('#profileBannerRemove').checked = false;
  $('#profileAvatarFile').value = '';
  $('#profileBannerFile').value = '';
  $('#profileStatus').textContent = '';
  const presence = account.presence || { status: 'online', activityType: '', activityText: '' };
  $('#presStatus').value = presence.status || 'online';
  $('#presActivityType').value = presence.activityType || '';
  $('#presActivityText').value = presence.activityText || '';
  $('#presenceAll').checked = false;
  setProfilePreview();
  $('#profileModal').hidden = false;
  try {
    if (focus === 'username') {
      const details = document.querySelector('#profileModal details.profile-username');
      if (details) details.open = true;
      const input = $('#profUsername');
      input?.scrollIntoView?.({ block: 'center' });
      input?.focus?.();
    } else if (focus === 'avatar') {
      $('#profileAvatarFile')?.closest('label')?.scrollIntoView?.({ block: 'center' });
    }
  } catch {}
}

async function saveProfile() {
  const account = state.profileAccount;
  const orig = state.profileOriginal;
  if (!account || !orig) return;
  const patch = {};
  const displayName = $('#profDisplayName').value.trim();
  if (displayName !== orig.displayName) patch.displayName = displayName;
  const bio = $('#profBio').value.trim();
  if (bio !== orig.bio) patch.bio = bio;
  const pronouns = $('#profPronouns').value.trim();
  if (pronouns !== orig.pronouns) patch.pronouns = pronouns;
  const accent = $('#profAccent').value.trim();
  if ($('#profAccentClear').checked) {
    if (orig.accentColor) patch.accentColor = null;
  } else if (accent !== orig.accentColor) {
    if (accent && !/^#?[0-9a-f]{6}$/i.test(accent)) {
      return toast('Accent colour must be a hex colour like #FF3B30.', 'error');
    }
    patch.accentColor = accent || null;
  }
  if (state.profileImages.avatar) patch.avatar = state.profileImages.avatar;
  else if (state.profileRemoves.avatar) patch.avatar = null;
  if (state.profileImages.banner) patch.banner = state.profileImages.banner;
  else if (state.profileRemoves.banner) patch.banner = null;
  const username = $('#profUsername').value.trim();
  const password = $('#profPassword').value;
  if (username && username !== orig.username) {
    if (!/^[a-z0-9._]{2,32}$/.test(username)) {
      return toast('Username must be 2–32 characters: lowercase letters, numbers, dot or underscore.', 'error');
    }
    if (!password) return toast('Enter the current Discord password to change the username.', 'error');
    patch.username = username;
    patch.password = password;
  }
  if (!Object.keys(patch).length) {
    toast('Nothing changed.', 'info');
    return;
  }
  const btn = $('#profileSave');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Applying…';
  try {
    const res = await api(`/accounts/${account.id}/profile`, { method: 'POST', body: patch });
    const applied = res.applied || [];
    const errors = res.errors || {};
    if (applied.length) toast(`Profile updated: ${applied.join(', ')}.`, 'ok');
    for (const [field, msg] of Object.entries(errors)) toast(`${field}: ${msg}`, 'error');
    if (applied.length) {
      $('#profileModal').hidden = true;
      state.profileAccount = null;
      state.profileImages = { avatar: null, banner: null };
      state.profileRemoves = { avatar: false, banner: false };
      state.profileOriginal = null;
    } else if (Object.keys(errors).length) {
      $('#profileStatus').textContent = Object.entries(errors).map(([f, m]) => `${f}: ${m}`).join(' · ');
    }
  } catch (err) {
    $('#profileStatus').textContent = err.message;
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

function bindProfileModal() {
  const avatarFile = $('#profileAvatarFile');
  if (avatarFile) {
    avatarFile.onchange = async () => {
      try {
        const url = await readProfileFile(avatarFile.files?.[0]);
        if (!url) return;
        state.profileImages.avatar = url;
        state.profileRemoves.avatar = false;
        $('#profileAvatarRemove').checked = false;
        setProfilePreview();
      } catch (err) {
        avatarFile.value = '';
        toast(err.message, 'error');
      }
    };
  }
  const bannerFile = $('#profileBannerFile');
  if (bannerFile) {
    bannerFile.onchange = async () => {
      try {
        const url = await readProfileFile(bannerFile.files?.[0]);
        if (!url) return;
        state.profileImages.banner = url;
        state.profileRemoves.banner = false;
        $('#profileBannerRemove').checked = false;
        setProfilePreview();
      } catch (err) {
        bannerFile.value = '';
        toast(err.message, 'error');
      }
    };
  }
  const avatarRemove = $('#profileAvatarRemove');
  if (avatarRemove) {
    avatarRemove.onchange = () => {
      state.profileRemoves.avatar = avatarRemove.checked;
      if (avatarRemove.checked) state.profileImages.avatar = null;
      setProfilePreview();
    };
  }
  const bannerRemove = $('#profileBannerRemove');
  if (bannerRemove) {
    bannerRemove.onchange = () => {
      state.profileRemoves.banner = bannerRemove.checked;
      if (bannerRemove.checked) state.profileImages.banner = null;
      setProfilePreview();
    };
  }
  const accent = $('#profAccent');
  if (accent) accent.oninput = setProfilePreview;
  const accentClear = $('#profAccentClear');
  if (accentClear) {
    accentClear.onchange = () => {
      if (accentClear.checked && accent) accent.value = '';
      setProfilePreview();
    };
  }
  const save = $('#profileSave');
  if (save) save.onclick = saveProfile;
  const presenceSave = $('#presenceSave');
  if (presenceSave) presenceSave.onclick = savePresenceFromModal;
}

async function savePresenceFromModal() {
  const account = state.profileAccount;
  if (!account) return;
  const status = $('#presStatus').value;
  const activityType = $('#presActivityType').value;
  const activityText = $('#presActivityText').value.trim();
  if (activityType && !activityText) return toast('Enter activity text for the selected activity type.', 'error');
  if (!activityType && activityText) return toast('Choose an activity type, or clear the activity text.', 'error');
  const patch = { status, activityType, activityText: activityType ? activityText : '' };
  const all = $('#presenceAll').checked;
  const btn = $('#presenceSave');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Applying…';
  try {
    if (all) {
      const res = await api('/presence/all', { method: 'POST', body: patch });
      toast(`Presence applied to ${res.applied} account${res.applied === 1 ? '' : 's'}.`, 'ok');
      const failed = (res.results || []).filter(r => !r.ok);
      if (failed.length) toast(`${failed.length} account(s) failed: ${failed[0].error}`, 'error');
    } else {
      const res = await api(`/accounts/${account.id}/presence`, { method: 'POST', body: patch });
      const p = res.presence || patch;
      toast(`Presence: ${p.status}${p.activityType ? ` · ${p.activityType} ${p.activityText}` : ''}.`, 'ok');
    }
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

/* --------------------------------------------------------------- playlists */

function openPlaylistModal(account) {
  state.playlistAccount = account || current() || null;
  state.editingPlaylist = null;
  $('#playlistName').value = '';
  renderPlaylistSounds();
  renderPlaylistList();
  $('#playlistModal').hidden = false;
}

function renderPlaylistSounds(selected = []) {
  const box = $('#playlistSounds');
  if (!box) return;
  const set = new Set(selected);
  if (!state.sounds.length) {
    box.innerHTML = '<div class="playlist-empty">Upload sounds in Settings first.</div>';
    return;
  }
  box.innerHTML = state.sounds.map(sound => `
    <label class="playlist-sound">
      <input type="checkbox" value="${esc(sound.name)}" ${set.has(sound.name) ? 'checked' : ''} />
      <span>${esc(sound.name)}</span>
    </label>`).join('');
}

function renderPlaylistList() {
  const list = $('#playlistList');
  if (!list) return;
  const count = $('#playlistCount');
  if (count) count.textContent = String(state.playlists.length);
  const account = state.playlistAccount || current();
  if (!state.playlists.length) {
    list.innerHTML = '<div class="playlist-empty">No saved playlists yet. Build one on the left.</div>';
    return;
  }
  list.innerHTML = state.playlists.map(playlist => `
    <div class="playlist-item" data-playlist-id="${esc(playlist.id)}">
      <div class="playlist-item-head"><b>${esc(playlist.name)}</b><small>${playlist.items.length} sound${playlist.items.length === 1 ? '' : 's'}</small></div>
      <div class="playlist-item-items">${playlist.items.map(name => `<span>${esc(name)}</span>`).join('')}</div>
      <div class="playlist-item-actions">
        <button class="btn accent small" data-playlist-play ${account?.status === 'online' ? '' : 'disabled'}>Play${account ? ` on ${esc(account.name)}` : ''}</button>
        <button class="btn ghost small" data-playlist-play-all>All online</button>
        <button class="btn ghost small" data-playlist-edit>Edit</button>
        <button class="btn ghost small" data-playlist-delete>Delete</button>
      </div>
    </div>`).join('');
  $$('#playlistList [data-playlist-id]').forEach(row => {
    const id = row.dataset.playlistId;
    const playlist = state.playlists.find(p => p.id === id);
    if (!playlist) return;
    const playBtn = row.querySelector('[data-playlist-play]');
    if (playBtn) {
      playBtn.onclick = async () => {
        const target = state.playlistAccount || current();
        if (!target || target.status !== 'online') return toast('Select an online account first.', 'error');
        try {
          const res = await api(`/accounts/${target.id}/action`, {
            method: 'POST',
            body: { type: 'playlist-play', playlistId: id },
          });
          toast(`Playing playlist "${res.playlist || playlist.name}" on ${target.name}: ${res.playing || playlist.items[0]}.`, 'ok');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }
    const allBtn = row.querySelector('[data-playlist-play-all]');
    if (allBtn) {
      allBtn.onclick = async () => {
        try {
          const res = await api(`/playlists/${id}/play-all`, { method: 'POST' });
          toast(`Started playlist "${res.playlist || playlist.name}" on ${res.started} account${res.started === 1 ? '' : 's'}.`, 'ok');
          const failed = (res.results || []).filter(r => !r.ok);
          if (failed.length) toast(`${failed.length} account(s) skipped: ${failed[0].error}`, 'error');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }
    const editBtn = row.querySelector('[data-playlist-edit]');
    if (editBtn) {
      editBtn.onclick = () => {
        state.editingPlaylist = id;
        $('#playlistName').value = playlist.name;
        renderPlaylistSounds(playlist.items);
        $('#playlistName').focus();
      };
    }
    const deleteBtn = row.querySelector('[data-playlist-delete]');
    if (deleteBtn) {
      deleteBtn.onclick = async () => {
        if (!confirm(`Delete playlist "${playlist.name}"?`)) return;
        try {
          await api(`/playlists/${id}`, { method: 'DELETE' });
          if (state.editingPlaylist === id) {
            state.editingPlaylist = null;
            $('#playlistName').value = '';
            renderPlaylistSounds();
          }
          toast(`Playlist "${playlist.name}" deleted.`, 'ok');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }
  });
}

async function savePlaylistFromUI() {
  const name = $('#playlistName').value.trim();
  if (!name) return toast('Playlist name is required.', 'error');
  const items = $$('#playlistSounds input:checked').map(el => el.value);
  if (!items.length) return toast('Tick at least one sound for the playlist.', 'error');
  const btn = $('#playlistSave');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Saving…';
  try {
    const res = await api('/playlists', {
      method: 'POST',
      body: { id: state.editingPlaylist || undefined, name, items },
    });
    toast(`Playlist "${res.playlist.name}" saved.`, 'ok');
    state.editingPlaylist = res.playlist.id;
    renderPlaylistSounds(res.playlist.items);
    renderPlaylistList();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

function openVoiceModal(account, thenPlay) {
  state.voiceAccount = { account, thenPlay };
  $('#voiceSearch').value = '';
  $('#voiceModal').hidden = false;
  loadVoiceChannels('');
}

async function loadVoiceChannels(filter) {
  const { account } = state.voiceAccount;
  const list = $('#voiceList');
  list.innerHTML = '<div class="voice-item">Loading channels...</div>';
  try {
    const { channels } = await api(`/accounts/${account.id}/channels`);
    const rows = channels.filter(
      ch => !filter || ch.name.toLowerCase().includes(filter.toLowerCase()) || ch.guild.toLowerCase().includes(filter.toLowerCase()),
    );
    list.innerHTML = rows.length
      ? rows
          .map(
            ch =>
              `<div class="voice-item" data-id="${ch.id}"><span>${esc(ch.name)}<br /><small>${esc(ch.guild)}</small></span><small>${ch.members} in voice</small></div>`,
          )
          .join('')
      : '<div class="voice-item">No voice channels found.</div>';
    list.querySelectorAll('[data-id]').forEach(el => (el.onclick = () => chooseVoice(el.dataset.id)));
  } catch (err) {
    list.innerHTML = `<div class="voice-item">${esc(err.message)}</div>`;
  }
}

async function chooseVoice(channelId) {
  const { account, thenPlay } = state.voiceAccount;
  try {
    await api(`/accounts/${account.id}/action`, { method: 'POST', body: { type: 'join', channelId } });
    if (thenPlay) {
      await api(`/accounts/${account.id}/action`, { method: 'POST', body: { type: 'sound', name: thenPlay, loop: state.loop } });
    }
    $('#voiceModal').hidden = true;
  } catch (err) {
    toast(err.message, 'error');
  }
}

let qrId = null;
let qrTimer = null;
let captchaWidget = null;
let captchaShownFor = '';
let hcaptchaScript = null;

// Discord makes a captcha mandatory before it hands over the token, so the panel shows
// Discord's own hCaptcha and sends the answer back to the server. `host=discord.com` tells
// hCaptcha it works for discord.com, which Discord's challenge needs.
function loadHCaptcha() {
  if (window.hcaptcha?.render) return Promise.resolve();
  if (hcaptchaScript) return hcaptchaScript;
  hcaptchaScript = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://js.hcaptcha.com/1/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = () =>
      (window.hcaptcha?.render ? resolve() : reject(new Error('The captcha library did not start.')));
    script.onerror = () => {
      hcaptchaScript = null;
      reject(new Error('The captcha did not load. Check the internet, or add the account with its token instead.'));
    };
    document.head.append(script);
  });
  return hcaptchaScript;
}

/* ----------------------------------------------- Discord API captcha popup */
let appCaptchaWidget = null;
let appCaptchaShownFor = '';
let appCaptchaId = null;

function hideAppCaptcha() {
  if (appCaptchaWidget !== null) {
    try {
      window.hcaptcha?.remove?.(appCaptchaWidget);
    } catch {}
  }
  appCaptchaWidget = null;
  appCaptchaShownFor = '';
  appCaptchaId = null;
  const holder = $('#appCaptchaWidget');
  if (holder) holder.innerHTML = '';
  const modal = $('#captchaModal');
  if (modal) modal.hidden = true;
}

async function submitAppCaptcha(id, token) {
  const status = $('#appCaptchaStatus');
  if (status) status.textContent = 'Sending captcha to Discord…';
  try {
    await api(`/captcha/${encodeURIComponent(id)}`, { method: 'POST', body: { key: token } });
    if (status) status.textContent = 'Captcha accepted — retrying the action…';
  } catch (err) {
    if (status) status.textContent = err.message;
  }
}

// Open the panel in Chrome so the hCaptcha runs in a normal browser. The captcha
// stays on the server, so the new tab shows the same popup.
async function openCaptchaInBrowser() {
  const status = $('#appCaptchaStatus');
  const id = appCaptchaId;
  if (!id) return;
  try {
    const result = await api(`/captcha/${encodeURIComponent(id)}/browser`, { method: 'POST' });
    if (status) status.textContent = `Opened the panel in ${result.browser}. Solve the hCaptcha there — this window finishes the action on its own.`;
  } catch (err) {
    if (status) status.textContent = err.message;
  }
}

async function cancelAppCaptcha() {
  const id = appCaptchaId;
  if (!id) {
    hideAppCaptcha();
    return;
  }
  try {
    await api(`/captcha/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  } catch {}
  hideAppCaptcha();
}

async function renderCaptchaPrompt(pending) {
  const list = Array.isArray(pending) ? pending : [];
  const item = list[0];
  if (!item) {
    hideAppCaptcha();
    return;
  }
  const modal = $('#captchaModal');
  if (!modal) return;
  modal.hidden = false;
  appCaptchaId = item.id;
  const who = item.accountName ? `Account ${item.accountName}` : 'An account';
  const action = item.action || 'Discord action';
  const prompt = $('#captchaPromptText');
  if (prompt) {
    prompt.textContent = `${who} · ${action} — Discord asked for a captcha.${list.length > 1 ? ` (${list.length} waiting)` : ''}`;
  }
  const status = $('#appCaptchaStatus');
  const shownFor = `${item.id}|${item.sitekey}|${item.rqdata || ''}`;
  if (appCaptchaWidget !== null && appCaptchaShownFor === shownFor) return;
  if (item.service && item.service !== 'hcaptcha') {
    if (status) status.textContent = `Discord asked for a ${item.service} captcha, which the panel cannot show. Set up an auto-solver in Settings.`;
    return;
  }
  if (status) {
    status.textContent = item.fallbackNote
      ? `Auto-solver unavailable (${item.fallbackNote}) — solve the hCaptcha below.`
      : `Solve the hCaptcha below — the request continues automatically.${item.invisible ? ' (invisible challenge)' : ''}`;
  }
  try {
    await loadHCaptcha();
  } catch (err) {
    if (status) status.textContent = err.message;
    return;
  }
  if (appCaptchaId !== item.id) return;
  if (appCaptchaWidget !== null) {
    try {
      window.hcaptcha?.remove?.(appCaptchaWidget);
    } catch {}
    appCaptchaWidget = null;
    $('#appCaptchaWidget').innerHTML = '';
  }
  appCaptchaShownFor = shownFor;
  try {
    appCaptchaWidget = window.hcaptcha.render($('#appCaptchaWidget'), {
      sitekey: item.sitekey,
      theme: 'dark',
      ...(item.invisible ? { size: 'invisible' } : {}),
      ...(item.rqdata ? { rqdata: item.rqdata } : {}),
      callback: token => submitAppCaptcha(item.id, token),
      'expired-callback': () => {
        appCaptchaWidget = null;
        appCaptchaShownFor = '';
        if (status) status.textContent = 'Captcha expired — starting a new one…';
        setTimeout(() => renderCaptchaPrompt(state.captchaPending || []), 300);
      },
      'error-callback': () => {
        appCaptchaWidget = null;
        appCaptchaShownFor = '';
        if (status) status.textContent = 'The captcha could not start. Try Cancel, then run the action again.';
      },
    });
    // hCaptcha only takes the Discord enterprise rqdata blob through setData()
    // (an rqdata in the render config is ignored), and a token minted without
    // it is rejected by Discord. Set it before the user solves the challenge.
    if (item.rqdata && appCaptchaWidget !== null && typeof window.hcaptcha?.setData === 'function') {
      try {
        window.hcaptcha.setData(appCaptchaWidget, { rqdata: item.rqdata });
      } catch {}
    }
    if (item.invisible && appCaptchaWidget !== null) {
      setTimeout(() => {
        try {
          window.hcaptcha.execute(appCaptchaWidget, item.rqdata ? { rqdata: item.rqdata } : undefined);
        } catch {}
      }, 60);
    }
  } catch (err) {
    appCaptchaWidget = null;
    appCaptchaShownFor = '';
    if (status) status.textContent = `The captcha could not start (${err.message}).`;
  }
}

// The file goes up as it is. Base64 in JSON made big sounds fail with "Failed to fetch".
async function uploadSound(file, name) {
  let res;
  try {
    res = await fetch(`/api/sounds?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'audio/mpeg' },
      body: file,
    });
  } catch {
    throw new Error('Could not send the sound file. Check that the app is still running, then try again.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    if (res.status === 413) throw new Error('That file is too big. Use a sound under 25 MB.');
    throw new Error(data?.error || `The upload failed (HTTP ${res.status}).`);
  }
  return data || {};
}

async function sendCaptcha(key) {
  if (!qrId) return;
  $('#qrCaptchaText').textContent = 'Checking the captcha…';
  try {
    await api(`/qr/${qrId}/captcha`, { method: 'POST', body: { key } });
  } catch (err) {
    $('#qrCaptchaText').textContent = err.message;
  }
}

async function showQrCaptcha(view) {
  if (!view.captcha?.sitekey) return;
  $('#qrCaptcha').hidden = false;
  // The same widget cannot be reused for a new challenge: make a new one.
  const shownFor = `${view.captcha.attempt || 0}|${view.captcha.sitekey}|${view.captcha.rqdata || ''}`;
  if (captchaWidget !== null && captchaShownFor === shownFor) return;
  if (view.captcha.service && view.captcha.service !== 'hcaptcha') {
    $('#qrCaptchaText').textContent = `Discord asks for a ${view.captcha.service} captcha, which the panel cannot show. Add the account with its token instead.`;
    return;
  }
  $('#qrCaptchaText').textContent = 'Solving this captcha finishes the login.';
  try {
    await loadHCaptcha();
  } catch (err) {
    $('#qrCaptchaText').textContent = err.message;
    return;
  }
  if (!qrId) return;
  if (captchaWidget !== null) {
    try {
      if (window.hcaptcha?.remove) window.hcaptcha.remove(captchaWidget);
    } catch {}
    captchaWidget = null;
    $('#qrCaptchaWidget').innerHTML = '';
  }
  captchaShownFor = shownFor;
  try {
    captchaWidget = window.hcaptcha.render($('#qrCaptchaWidget'), {
      sitekey: view.captcha.sitekey,
      theme: 'dark',
      // Discord binds the answer to this value. Without it the answer is refused.
      ...(view.captcha.rqdata ? { rqdata: view.captcha.rqdata } : {}),
      callback: token => sendCaptcha(token),
      'expired-callback': () => {
        captchaWidget = null;
        captchaShownFor = '';
      },
      'error-callback': () => {
        captchaWidget = null;
        captchaShownFor = '';
        $('#qrCaptchaText').textContent =
          'The captcha could not start. Add the account with its token instead.';
      },
    });
    if (view.captcha.rqdata && captchaWidget !== null && typeof window.hcaptcha?.setData === 'function') {
      try {
        window.hcaptcha.setData(captchaWidget, { rqdata: view.captcha.rqdata });
      } catch {}
    }
  } catch (err) {
    captchaWidget = null;
    $('#qrCaptchaText').textContent = `The captcha could not start (${err.message}). Add the account with its token instead.`;
  }
}

function hideQrCaptcha() {
  if (captchaWidget !== null) {
    try {
      window.hcaptcha?.reset(captchaWidget);
    } catch {}
  }
  captchaWidget = null;
  captchaShownFor = '';
  $('#qrCaptcha').hidden = true;
  $('#qrCaptchaWidget').innerHTML = '';
}

function stopQr(cancel = true) {
  if (qrTimer) clearInterval(qrTimer);
  qrTimer = null;
  const id = qrId;
  qrId = null;
  if (id && cancel) api(`/qr/${id}`, { method: 'DELETE' }).catch(() => {});
  hideQrCaptcha();
  $('#qrBox').hidden = true;
  $('#qrImg').removeAttribute('src');
}

// Log in with a QR code: Discord shows the code, the phone scans it, we get the token.
async function startQr() {
  stopQr();
  const button = $('#qrStart');
  button.disabled = true;
  try {
    const session = await api('/qr/start', { method: 'POST', body: { name: $('#accName').value.trim() } });
    qrId = session.id;
    $('#qrBox').hidden = false;
    $('#qrStatus').textContent = 'Opening the login session…';
    const setImg = () => {
      if (!qrId) return;
      $('#qrImg').src = `/api/qr/${qrId}/qr.svg?t=${Date.now()}`;
    };
    $('#qrImg').onerror = () => setTimeout(setImg, 700);
    setImg();

    const tick = async () => {
      if (!qrId) return;
      let view;
      try {
        view = await api(`/qr/${qrId}`);
      } catch (err) {
        stopQr(false);
        toast(err.message, 'error');
        return;
      }
      if (!qrId) return;
      if (view.status === 'waiting') {
        $('#qrStatus').textContent = 'Waiting for the scan…';
      } else if (view.status === 'scanned') {
        $('#qrStatus').textContent = `Scanned as ${view.user?.username || 'your account'} — accept the login on your phone.`;
      } else if (view.status === 'captcha') {
        $('#qrStatus').textContent = `Scanned as ${view.user?.username || 'your account'} — Discord asks for a captcha.`;
        showQrCaptcha(view);
      } else if (view.status === 'checking') {
        $('#qrStatus').textContent = 'Checking the captcha…';
      } else if (view.status === 'done') {
        stopQr(false);
        $('#accountModal').hidden = true;
        toast(`Account ${view.user?.username ? `“${view.user.username}” ` : ''}added and logging in.`, 'ok');
        // Pull the list again, so the new account shows even if one push was missed.
        fetch('/api/state')
          .then(res => res.json())
          .then(applyState)
          .catch(() => {});
      } else if (view.status === 'error' || view.status === 'cancelled' || view.status === 'expired') {
        $('#qrStatus').textContent = view.error || 'The QR login expired. Press the button again.';
        stopQr(false);
      }
    };
    qrTimer = setInterval(tick, 800);
    tick();
  } catch (err) {
    toast(err.message, 'error');
    stopQr(false);
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------------------------- Discord login window */
// Discord's own login page, opened by the app window. The phone scans Discord's QR code there,
// so the login and any captcha happen on discord.com and cannot fail in this panel. The app
// reads the token from that page and sends it here.
const inAppWindow = () => Boolean(window.chrome?.webview?.postMessage);

function setDiscordHint(text, shown = true) {
  const hint = $('#discordLoginHint');
  if (!hint) return;
  hint.textContent = text;
  hint.hidden = !shown;
}

function startDiscordLogin() {
  if (!inAppWindow()) {
    setDiscordHint('Open this panel in the WD0021 window to use this. A normal browser cannot read the login page of Discord.');
    return;
  }
  setDiscordHint('A Discord window is open. Scan its QR code with your phone, or log in with your password. The account is added here when it finishes.');
  window.chrome.webview.postMessage({ type: 'discord-login', name: $('#accName').value.trim() });
}

// The browser identity of this window (the same WebView2 runtime the Discord
// login window uses). The server sends it to Discord so the token is used by
// the same client that created it.
function panelIdentity() {
  const userAgent = navigator.userAgent || '';
  let secChUa = '';
  let secChUaPlatform = '';
  let secChUaMobile = '?0';
  try {
    const data = navigator.userAgentData;
    if (data) {
      secChUaMobile = data.mobile ? '?1' : '?0';
      if (data.platform) secChUaPlatform = `"${data.platform}"`;
      if (Array.isArray(data.brands) && data.brands.length) {
        secChUa = data.brands.map(b => `"${b.brand}";v="${b.version}"`).join(', ');
      }
    }
  } catch {}
  return {
    userAgent,
    acceptLanguage: navigator.language || 'en-US',
    secChUa,
    secChUaMobile,
    secChUaPlatform,
    browser: /Edg\//.test(userAgent) ? 'Edge' : 'Chrome',
    os: /Windows/.test(userAgent) ? 'Windows' : '',
  };
}

// Identity for tokens copied from the official Discord desktop app. Discord
// binds a token to the client that created it, so these tokens must connect
// with the desktop client's user agent, client hints and X-Super-Properties.
function desktopIdentity() {
  const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9275 Chrome/152.0.7977.169 Electron/44.13.2 Safari/537.36';
  const rand = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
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
    client_launch_id: rand(),
    launch_signature: rand(),
    client_heartbeat_session_id: rand(),
    client_app_state: 'focused',
    client_event_source: null,
  };
  return {
    userAgent,
    acceptLanguage: 'en-US,en;q=0.9',
    secChUa: '"Chromium";v="152", "Not:A-Brand";v="24"',
    secChUaMobile: '?0',
    secChUaPlatform: '"Windows"',
    superProperties: btoa(JSON.stringify(props)),
    browser: 'Discord Client',
    os: 'Windows',
  };
}

async function acceptDiscordToken(message) {
  // A real account token is long. A short value is not a token, so never add an account with it.
  if (typeof message.token !== 'string' || message.token.length < 50) {
    setDiscordHint('That login did not give a real account token. Press the button again and finish the login.');
    return;
  }
  const editing = state.editing;
  const name = $('#accName').value.trim() || message.name || '';
  const autoLogin = $('#accAuto').checked;
  const identity = message.identity && typeof message.identity === 'object' ? message.identity : panelIdentity();
  try {
    if (editing) {
      // Editing an existing account: replace its dead token in place so the
      // account keeps its name, tags, notes and settings.
      await api(`/accounts/${editing.id}`, { method: 'PATCH', body: { token: message.token, identity, autoLogin } });
      $('#accountModal').hidden = true;
      setDiscordHint('', false);
      state.editing = null;
      stopQr();
      const current = state.accounts.find(row => row.id === editing.id);
      if (current && (current.status === 'online' || current.status === 'connecting')) {
        await api(`/accounts/${editing.id}/logout`, { method: 'POST' }).catch(() => {});
      }
      await api(`/accounts/${editing.id}/login`, { method: 'POST' }).catch(err => toast(err.message, 'error'));
      toast(`Account “${editing.name}” got a new login and is logging in.`, 'ok');
    } else {
      await api('/accounts', { method: 'POST', body: { name, token: message.token, autoLogin, identity } });
      $('#accountModal').hidden = true;
      setDiscordHint('', false);
      stopQr();
      toast(`Account ${name ? `“${name}” ` : ''}added and logging in.`, 'ok');
    }
    fetch('/api/state')
      .then(res => res.json())
      .then(applyState)
      .catch(() => {});
  } catch (err) {
    setDiscordHint(`The login finished, but the account was not added: ${err.message}`);
    toast(err.message, 'error');
  }
}

function listenToAppWindow() {
  const view = window.chrome?.webview;
  if (!view?.addEventListener) return;
  view.addEventListener('message', event => {
    const message = event.data || {};
    if (message.type === 'discord-token' && message.token) {
      acceptDiscordToken(message);
    } else if (message.type === 'discord-login-closed') {
      setDiscordHint('The Discord window was closed. Start it again, or use the token.');
    }
  });
}

function openAccountModal(account) {
  state.editing = account || null;
  stopQr();
  $('#accountModalTitle').textContent = account ? 'Edit account' : 'Add account';
  $('#accName').value = account?.name || '';
  $('#accToken').value = '';
  $('#accToken').placeholder = account ? `current token: ${account.token}` : 'paste the account token here';
  $('#accAuto').checked = account ? account.autoLogin : true;
  $('#accTag').value = account?.tag || '';
  $('#accNote').value = account?.note || '';
  const tokenError = account && account.status !== 'online'
    && (!account.hasToken || /invalid token|401/i.test(account.error || ''));
  if (tokenError) {
    setDiscordHint('This account needs a fresh login. Click “Log in in the Discord window” to update this same account (its name, tag and settings stay).');
  } else {
    setDiscordHint('', false);
  }
  $('#accountModal').hidden = false;
}

async function saveAccount() {
  const name = $('#accName').value.trim();
  const token = $('#accToken').value.trim();
  const autoLogin = $('#accAuto').checked;
  const tag = $('#accTag')?.value.trim() || '';
  const note = $('#accNote')?.value.trim() || '';
  try {
    stopQr();
    if (state.editing) {
      const patch = { name, autoLogin, tag, note };
      if (token) {
        patch.token = token;
        patch.identity = $('#accDesktop')?.checked ? desktopIdentity() : panelIdentity();
      }
      await api(`/accounts/${state.editing.id}`, { method: 'PATCH', body: patch });
    } else {
      if (!token) throw new Error('Token is required.');
      const identity = $('#accDesktop')?.checked ? desktopIdentity() : panelIdentity();
      await api('/accounts', { method: 'POST', body: { name, token, autoLogin, tag, note, identity } });
    }
    $('#accountModal').hidden = true;
  } catch (err) {
    toast(err.message, 'error');
  }
}

function fillCustomSound() {
  const select = $('#setCustomSound');
  const options = ['<option value="">(none yet - upload your own)</option>']
    .concat(state.sounds.map(sound => `<option value="${esc(sound.name)}">${esc(sound.name)}</option>`))
    .join('');
  if (select.dataset.options !== options) {
    select.innerHTML = options;
    select.dataset.options = options;
  }
  select.value = state.settings.customSound || '';
}

const fmtBytes = n => {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
};

const fmtSaveTime = ms => (ms ? new Date(ms).toLocaleString([], { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');

function renderSaveInfo(info) {
  state.saveInfo = info;
  const status = $('#saveStatus');
  if (!status) return;
  const recovered = (info.recovery || []).length;
  status.textContent = `v${info.version} · ${info.snapshots} snapshot${info.snapshots === 1 ? '' : 's'} · ${recovered ? `${recovered} recovery event${recovered === 1 ? '' : 's'}` : 'all good'}`;
  status.classList.toggle('save-warn', recovered > 0);
  status.title = info.dataDir || '';

  const snaps = $('#saveSnapshots');
  if (snaps) {
    const list = info.snapshotList || [];
    snaps.innerHTML = list.length
      ? list
          .map(s => `<div class="save-row">
            <div class="save-row-meta">
              <b>${esc(s.label || 'Snapshot')} · ${fmtBytes(s.size)}</b>
              <small>${esc(fmtSaveTime(s.createdAt))} · ${s.accounts} account(s) · ${s.playlists} playlist(s) · ${s.hasSettings ? 'settings' : 'no settings'}</small>
            </div>
            <div class="save-row-actions">
              <button class="btn ghost small" type="button" data-snap-restore="${esc(s.id)}">Restore</button>
              <button class="btn ghost small" type="button" data-snap-delete="${esc(s.id)}">Delete</button>
            </div>
          </div>`)
          .join('')
      : '<div class="save-empty">No snapshots yet. Create one before big changes.</div>';
    $$('#saveSnapshots [data-snap-restore]').forEach(btn => {
      btn.onclick = async () => {
        try {
          const res = await api(`/save/snapshots/${encodeURIComponent(btn.dataset.snapRestore)}/restore`, { method: 'POST' });
          if (res.state) applyState(res.state);
          // Redraw the list before the toast: the toast tells the user (and the
          // tests) the action is done, so the new buttons must already be there.
          await refreshSaveInfo();
          toast(`Snapshot restored (${(res.restored || []).join(', ')}).`, 'ok');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
    $$('#saveSnapshots [data-snap-delete]').forEach(btn => {
      btn.onclick = async () => {
        try {
          await api(`/save/snapshots/${encodeURIComponent(btn.dataset.snapDelete)}`, { method: 'DELETE' });
          await refreshSaveInfo();
          toast('Snapshot deleted.');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
  }

  const backups = $('#saveBackups');
  if (backups) {
    const files = info.files || [];
    backups.innerHTML = files
      .map(f => {
        const latest = (info.backups?.[f.name] || [])[0];
        return `<div class="save-row">
          <div class="save-row-meta">
            <b>${esc(f.name)}</b>
            <small>${f.exists ? `saved ${fmtSaveTime(f.updatedAt)} · ${fmtBytes(f.size)} · ${f.backups || 0} backup(s)` : 'not created yet'}</small>
          </div>
          <div class="save-row-actions">
            <button class="btn ghost small" type="button" data-restore-file="${esc(f.name)}" data-restore-backup="${esc(latest?.id || '')}" ${latest ? '' : 'disabled'}>Restore last</button>
          </div>
        </div>`;
      })
      .join('');
    $$('#saveBackups [data-restore-file]').forEach(btn => {
      btn.onclick = async () => {
        const backup = btn.dataset.restoreBackup;
        if (!backup) return;
        try {
          const res = await api('/save/backups/restore', {
            method: 'POST',
            body: { file: btn.dataset.restoreFile, backup },
          });
          if (res.state) applyState(res.state);
          await refreshSaveInfo();
          toast(`Restored ${res.file} from backup.`, 'ok');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    });
  }
}

async function refreshSaveInfo() {
  try {
    renderSaveInfo(await api('/save/info'));
  } catch (err) {
    const status = $('#saveStatus');
    if (status) status.textContent = err.message;
  }
}

async function createSaveSnapshot() {
  try {
    await api('/save/snapshots', { method: 'POST', body: { label: '' } });
    // One render only: a second redraw right after this one could swap the
    // buttons out while the user is clicking them.
    await refreshSaveInfo();
    toast('Snapshot created.', 'ok');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function exportSaveBackup() {
  try {
    const passphrase = $('#savePassphrase')?.value || '';
    const res = await api('/save/export', {
      method: 'POST',
      body: { includeTokens: Boolean(passphrase), passphrase },
    });
    const blob = new Blob([res.data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = res.fileName || 'wd0021-backup.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast(res.encrypted ? 'Encrypted backup exported.' : 'Backup exported (no tokens).', 'ok');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function importSaveBackup(file) {
  if (!file) return;
  try {
    const data = await file.text();
    const res = await api('/save/import', {
      method: 'POST',
      body: {
        data,
        passphrase: $('#savePassphrase')?.value || '',
        mode: $('#saveImportMode')?.value || 'merge',
      },
    });
    if (res.state) applyState(res.state);
    toast(
      `Backup imported: ${res.accounts.added} added, ${res.accounts.updated} updated.`,
      'ok',
    );
    await refreshSaveInfo();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function openSettings() {
  const s = state.settings;
  fillCustomSound();
  $('#setPrefix').value = s.prefix;
  $('#setOwners').value = (s.owners || []).join(', ');
  $('#setControl').value = s.controlChannelId || '';
  $('#setVolume').value = String(s.volume ?? 1);
  $('#setVolumeLabel').textContent = `${Math.round((s.volume ?? 1) * 100)}%`;
  $('#setLoudness').value = s.loudness || 'studio';
  $('#setAutoFriend').checked = s.autoFriendOwner !== false;
  $('#setOwnerFriend').value = s.ownerFriendId || '';
  $('#setAutoJoinInvites').value = (s.autoJoinInvites || []).join('\n');
  $$('.bg-thumb').forEach(el => el.classList.toggle('active', Number(el.dataset.bg) === (Number(s.background) || 1)));
  const cap = s.captcha || {};
  if ($('#setCaptchaProvider')) $('#setCaptchaProvider').value = cap.provider || 'manual';
  if ($('#setCaptchaKey')) $('#setCaptchaKey').value = cap.apiKey || '';
  if ($('#setCaptchaTimeout')) $('#setCaptchaTimeout').value = String(cap.timeoutSec || 180);
  if ($('#setCaptchaFallback')) $('#setCaptchaFallback').checked = cap.panelFallback !== false;
  $('#settingsModal').hidden = false;
  refreshSaveInfo();
}

async function saveSettings(patch = null) {
  const body = patch || {
    prefix: $('#setPrefix').value.trim() || '!wd',
    owners: $('#setOwners').value.split(',').map(s => s.trim()).filter(Boolean),
    controlChannelId: $('#setControl').value.trim(),
    volume: Number($('#setVolume').value),
    loudness: $('#setLoudness').value,
    customSound: $('#setCustomSound').value,
    background: Number($$('.bg-thumb.active')[0]?.dataset.bg || 1),
    autoFriendOwner: $('#setAutoFriend')?.checked !== false,
    ownerFriendId: $('#setOwnerFriend')?.value.trim() || '',
    autoJoinInvites: ($('#setAutoJoinInvites')?.value || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean),
    captcha: {
      provider: $('#setCaptchaProvider')?.value || 'manual',
      apiKey: ($('#setCaptchaKey')?.value || '').trim(),
      timeoutSec: Number($('#setCaptchaTimeout')?.value) || 180,
      panelFallback: $('#setCaptchaFallback')?.checked !== false,
    },
  };
  try {
    await api('/settings', { method: 'PATCH', body });
    if (!patch) $('#settingsModal').hidden = true;
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function runCommand(raw) {
  const command = String(raw || '').trim();
  if (!command) return;
  const target = $('#cmdTarget').value;
  state.logs.push({ at: Date.now(), account: 'you', kind: 'chat', text: `$ ${command}` });
  renderLog();
  try {
    const result = await api('/command', { method: 'POST', body: { command, target } });
    for (const row of result.results || []) {
      sideLog(row.ok ? 'ok' : 'error', `${row.ok ? '✓' : '✕'} ${typeof row.message === 'string' ? row.message : JSON.stringify(row.message)}`);
    }
  } catch (err) {
    sideLog('error', err.message);
  }
}

function sideLog(kind, text) {
  state.logs.push({ at: Date.now(), account: 'panel', kind, text });
  renderLog();
}

/* ------------------------------------------------------------ HUD customizer */

function hudSwatchStyle(skin) {
  if (skin.rgb) {
    return 'conic-gradient(from 40deg, #FF2BD6, #FFD23B, #33D6F2, #8CFF00, #FF2BD6)';
  }
  return `linear-gradient(135deg, ${skin.colors[0]}, ${skin.colors[1]} 55%, ${skin.colors[2]})`;
}

function saveHudPrefs() {
  try {
    localStorage.setItem('wd0021-hud-anim', state.hudAnim);
    localStorage.setItem('wd0021-hud-speed', state.hudSpeed);
    localStorage.setItem('wd0021-hud-style', state.hudStyle);
  } catch {}
}

function buildHudCustomizer() {
  const grid = $('#hudSkinGrid');
  if (grid && !grid.dataset.built) {
    grid.dataset.built = '1';
    grid.innerHTML = HUD_SKIN_ORDER.map(id => {
      const skin = HUD_SKINS[id];
      return `<button class="hud-skin" type="button" data-hud-skin="${id}">
        <span class="hud-skin-swatch" style="background:${hudSwatchStyle(skin)}"></span>
        <span class="hud-skin-meta"><b>${skin.name}</b><small>${skin.rgb ? `RGB ${skin.rgb.toUpperCase()}` : 'palette skin'}</small></span>
      </button>`;
    }).join('');
    $$('.hud-skin').forEach(btn => {
      btn.onclick = () => {
        if (state.themeCycle) setThemeCycle(false);
        applyTheme(btn.dataset.hudSkin);
      };
    });
  }
  syncHudSkinButtons();
  updateHudThemeMeta();
}

function openHudModal() {
  buildHudCustomizer();
  updateHudThemeMeta();
  const modal = $('#hudModal');
  if (modal) modal.hidden = false;
}

function closeHudModal() {
  const modal = $('#hudModal');
  if (modal) modal.hidden = true;
}

/* ------------------------------------------------------------------- setup */

function bind() {
  $('#btnAdd').onclick = () => openAccountModal(null);
  $('#accSave').onclick = saveAccount;
  $('#qrStart').onclick = startQr;
  $('#discordLoginBtn').onclick = startDiscordLogin;
  listenToAppWindow();
  $('#btnSettings').onclick = openSettings;
  $('#settingsSave').onclick = () => saveSettings();
  const captchaCancel = $('#captchaCancel');
  if (captchaCancel) captchaCancel.onclick = cancelAppCaptcha;
  const captchaBrowser = $('#captchaBrowser');
  if (captchaBrowser) captchaBrowser.onclick = openCaptchaInBrowser;
  const saveSnapshotBtn = $('#saveSnapshot');
  if (saveSnapshotBtn) saveSnapshotBtn.onclick = createSaveSnapshot;
  const saveExportBtn = $('#saveExport');
  if (saveExportBtn) saveExportBtn.onclick = exportSaveBackup;
  const saveImport = $('#saveImportFile');
  if (saveImport) {
    saveImport.onchange = async event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      await importSaveBackup(file);
    };
  }

  bindProfileModal();
  const accSearch = $('#accSearch');
  if (accSearch) {
    accSearch.oninput = () => {
      state.accQuery = accSearch.value;
      renderAccounts();
    };
  }
  const accFilter = $('#accFilter');
  if (accFilter) {
    accFilter.onchange = () => {
      state.accFilter = accFilter.value;
      renderAccounts();
    };
  }
  const playlistSave = $('#playlistSave');
  if (playlistSave) playlistSave.onclick = savePlaylistFromUI;
  const playlistNew = $('#playlistNew');
  if (playlistNew) {
    playlistNew.onclick = () => {
      state.editingPlaylist = null;
      $('#playlistName').value = '';
      renderPlaylistSounds();
    };
  }
  buildHudCustomizer();
  const hudNext = $('#hudNextTheme');
  if (hudNext) hudNext.onclick = cycleHudSkin;
  const hudCustom = $('#hudCustomizeBtn');
  if (hudCustom) hudCustom.onclick = openHudModal;
  const hudClose = $('#hudClose');
  if (hudClose) hudClose.onclick = closeHudModal;
  const hudReset = $('#hudReset');
  if (hudReset) {
    hudReset.onclick = () => {
      state.hudAnim = 'WAVE';
      state.hudSpeed = 'NORMAL';
      state.hudStyle = 'NEON';
      saveHudPrefs();
      applyTheme('ember');
      updateHudThemeMeta();
    };
  }
  const hudAnim = $('#hudAnim');
  if (hudAnim) {
    hudAnim.onchange = () => {
      state.hudAnim = hudAnim.value;
      saveHudPrefs();
      updateHudThemeMeta();
    };
  }
  const hudSpeed = $('#hudSpeed');
  if (hudSpeed) {
    hudSpeed.onchange = () => {
      state.hudSpeed = hudSpeed.value;
      saveHudPrefs();
      updateHudThemeMeta();
      const theme = document.documentElement.dataset.theme;
      if (HUD_SKINS[theme]?.rgb) applyTheme(theme);
    };
  }
  const hudStyle = $('#hudStyle');
  if (hudStyle) {
    hudStyle.onchange = () => {
      state.hudStyle = hudStyle.value;
      saveHudPrefs();
      updateHudThemeMeta();
    };
  }
  const hudBar = $('#hudBar');
  if (hudBar) {
    hudBar.addEventListener('pointermove', event => {
      const rect = hudBar.getBoundingClientRect();
      const x = ((event.clientX - rect.left) / rect.width) * 100;
      hudBar.style.setProperty('--hud-x', `${x.toFixed(1)}%`);
    });
  }

  $('#btnStartAll').onclick = async () => {
    for (const account of state.accounts) {
      await api(`/accounts/${account.id}/login`, { method: 'POST' }).catch(err => toast(err.message, 'error'));
    }
    toast('Login started for all accounts.');
  };

  $('#btnStopAll').onclick = async () => {
    for (const account of state.accounts) {
      await api(`/accounts/${account.id}/logout`, { method: 'POST' }).catch(err => toast(err.message, 'error'));
    }
    toast('All accounts logged out.');
  };

  $$('[data-close]').forEach(
    el =>
      (el.onclick = () => {
        const modal = el.closest('.modal');
        if (modal?.id === 'accountModal') stopQr();
        modal.hidden = true;
      }),
  );
  $$('.modal').forEach(modal => {
    modal.addEventListener('click', event => {
      if (event.target === modal) modal.hidden = true;
    });
  });

  $('#voiceSearch').oninput = event => loadVoiceChannels(event.target.value);

  $('#cmdForm').onsubmit = event => {
    event.preventDefault();
    const input = $('#cmdInput');
    runCommand(input.value);
    input.value = '';
  };

  $('#setVolume').oninput = event => ($('#setVolumeLabel').textContent = `${Math.round(event.target.value * 100)}%`);

  const eliteThemes = $('#eliteThemes');
  if (eliteThemes) {
    eliteThemes.innerHTML = ELITE_THEMES.map(t =>
      `<button class="theme-dot" data-theme="${t.id}" title="${t.name}" style="background:linear-gradient(140deg, rgb(${t.c}), rgb(${t.a}) 55%, rgb(${t.b}))"></button>`,
    ).join('');
  }
  const savedTheme = localStorage.getItem('wd0021-theme') || 'ember';
  applyTheme(savedTheme);
  if (state.themeCycle) setThemeCycle(true);
  const cycleBtn = $('#themeCycleBtn');
  if (cycleBtn) cycleBtn.onclick = () => setThemeCycle(!state.themeCycle);

  $$('.theme-dot').forEach(el => {
    el.onclick = () => {
      if (state.themeCycle) setThemeCycle(false);
      applyTheme(el.dataset.theme);
    };
  });

  $$('.bg-thumb').forEach(el => {
    el.onclick = () => {
      $$('.bg-thumb').forEach(other => other.classList.remove('active'));
      el.classList.add('active');
      saveSettings({ background: Number(el.dataset.bg) });
    };
  });

  $('#setCustomUpload').onclick = () => {
    state.uploadAsCustom = true;
    $('#soundUpload').click();
  };

  $('#soundUpload').onchange = async event => {
    const file = event.target.files?.[0];
    const asCustom = Boolean(state.uploadAsCustom);
    state.uploadAsCustom = false;
    event.target.value = '';
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) {
      toast('That file is too big. Use a sound under 25 MB.', 'error');
      return;
    }
    const name = file.name.replace(/\.[^.]+$/, '');
    try {
      const saved = await uploadSound(file, name);
      const soundName = saved.name || name;
      if (asCustom) {
        await api('/settings', { method: 'PATCH', body: { customSound: soundName } });
        state.settings.customSound = soundName;
        fillCustomSound();
        toast(`“${soundName}” is now your play sound.`, 'ok');
      } else {
        toast(`Sound “${soundName}” added.`);
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      const captchaModal = $('#captchaModal');
      if (captchaModal && !captchaModal.hidden) {
        event.preventDefault();
        cancelAppCaptcha();
        return;
      }
      $$('.modal').forEach(modal => (modal.hidden = true));
    }
    if (event.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
      event.preventDefault();
      $('#cmdInput').focus();
    }
  });
}

function connect() {
  const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  state.socket = socket;
  socket.onmessage = event => {
    const { type, payload } = JSON.parse(event.data);
    if (type === 'state') applyState(payload);
    if (type === 'log') {
      state.logs.push(payload);
      renderLog();
    }
    if (type === 'mic') onMicMessage(payload);
    if (type === 'captcha' && payload && Array.isArray(payload.pending)) {
      state.captchaPending = payload.pending;
      renderCaptchaPrompt(payload.pending);
    }
  };
  socket.onclose = () => {
    if (state.socket === socket) state.socket = null;
    setTimeout(connect, 2000);
  };
}

/* ----------------------------------------------------------- live mic */

const liveMic = { accountId: null, stream: null, ctx: null, source: null, proc: null, gain: null, ready: false };

async function toggleLiveMic(account) {
  if (liveMic.accountId) {
    stopLiveMic(true);
    return;
  }
  if (!account.voice) return toast('Join a voice channel first.', 'error');
  if (!navigator.mediaDevices?.getUserMedia) return toast('Microphone capture is not available in this panel.', 'error');
  if (!state.socket || state.socket.readyState !== WebSocket.OPEN) return toast('Panel is not connected to the server.', 'error');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
        sampleRate: 48000,
      },
    });
  } catch (err) {
    reportClientError(`Microphone failed: ${err.name || 'Error'} ${err.message}`, account.id);
    return toast(`Microphone failed: ${err.message}`, 'error');
  }
  liveMic.accountId = account.id;
  liveMic.stream = stream;
  liveMic.ready = false;
  state.socket.send(JSON.stringify({ type: 'mic-start', accountId: account.id }));
  toast('Live mic: granting mic and connecting to voice...');
}

function onMicMessage(payload) {
  if (!payload || payload.stopped) return;
  if (!payload.ok) {
    stopLiveMic(false);
    toast(payload.error || 'Live mic failed.', 'error');
    return;
  }
  if (liveMic.accountId && liveMic.stream && !liveMic.ctx) startMicCapture();
}

async function startMicCapture() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
    await ctx.resume();
    const source = ctx.createMediaStreamSource(liveMic.stream);
    const proc = ctx.createScriptProcessor(1024, 2, 2);
    const zero = ctx.createGain();
    zero.gain.value = 0;
    source.connect(proc);
    proc.connect(zero);
    zero.connect(ctx.destination);
    proc.onaudioprocess = event => {
      if (!liveMic.accountId) return;
      const socket = state.socket;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 256 * 1024) return;
      const l = event.inputBuffer.getChannelData(0);
      const r = event.inputBuffer.numberOfChannels > 1 ? event.inputBuffer.getChannelData(1) : l;
      const pcm = new Int16Array(l.length * 2);
      for (let i = 0; i < l.length; i++) {
        const a = Math.max(-1, Math.min(1, l[i] || 0));
        const b = Math.max(-1, Math.min(1, r[i] || 0));
        pcm[i * 2] = a < 0 ? Math.round(a * 32768) : Math.round(a * 32767);
        pcm[i * 2 + 1] = b < 0 ? Math.round(b * 32768) : Math.round(b * 32767);
      }
      socket.send(pcm.buffer);
    };
    liveMic.ctx = ctx;
    liveMic.source = source;
    liveMic.proc = proc;
    liveMic.gain = zero;
    liveMic.ready = true;
    toast('Live mic on: your microphone goes through the Elite DSP chain.');
  } catch (err) {
    reportClientError(`Live mic audio failed: ${err.message}`);
    stopLiveMic(true);
    toast(`Live mic audio failed: ${err.message}`, 'error');
  }
}

function stopLiveMic(notifyServer = true) {
  const accountId = liveMic.accountId;
  liveMic.accountId = null;
  liveMic.ready = false;
  try { if (liveMic.proc) liveMic.proc.onaudioprocess = null; } catch {}
  try { liveMic.source?.disconnect(); } catch {}
  try { liveMic.proc?.disconnect(); } catch {}
  try { liveMic.gain?.disconnect(); } catch {}
  try { liveMic.ctx?.close(); } catch {}
  try { liveMic.stream?.getTracks().forEach(track => track.stop()); } catch {}
  liveMic.stream = null;
  liveMic.ctx = null;
  liveMic.source = null;
  liveMic.proc = null;
  liveMic.gain = null;
  if (notifyServer && accountId && state.socket?.readyState === WebSocket.OPEN) {
    state.socket.send(JSON.stringify({ type: 'mic-stop', accountId }));
  }
}

bind();
connect();
fetch('/api/state')
  .then(res => res.json())
  .then(applyState)
  .catch(() => toast('Cannot reach the server.', 'error'));
