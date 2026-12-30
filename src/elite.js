// Elite DSP settings: presets, clamps and patch rules.
//
// Taken from the Module Elite ("WD0021 ELITE") voice module: gain presets, pan modes,
// voice changer presets, bleed/distortion presets and EQ presets. In our app the whole
// chain runs in Node on the PCM before the Opus encoder, so it needs no virtual cable,
// no patched Discord client and no external program.

export const MAX_GAIN = 5000000;
export const SAFE_GAIN = 8;
export const MAX_EQ_BANDS = 32;

// mic gain multipliers (same table as the ELITE panel)
export const GAIN_PRESETS = {
  STOCK: 1,
  LOUD: 4,
  MENACE: 8,
  ABYSS: 20,
  APOCALYPSE: 60,
  INSANE: 1000,
  NUKE: 5000,
  DEAFEN: 10000,
  MELTDOWN: 20000,
  BLACKOUT: 30000,
  OBLIVION: 40000,
  EXTINCTION: 50000,
  SUBZERO: 100000,
  SINGULARITY: 250000,
  OMEGA: 500000,
  TOTALITY: 1000000,
  ANNIHILATION: 5000000,
};
export const GAIN_PRESET_ORDER = Object.keys(GAIN_PRESETS);

// what other people hear: stereo placement plus a mono-safe cue (tilt + early reflection)
export const PAN_MODES = [
  { id: 'normal', label: 'NORMAL', hint: 'stock stereo, centre · mono 0 dB' },
  { id: 'left', label: 'LEFT', hint: 'left channel only · mono −6 dB, +2.5 dB brighter with a 5 ms slap' },
  { id: 'right', label: 'RIGHT', hint: 'right channel only · mono −6 dB, −2.5 dB darker with a 10 ms slap' },
  { id: 'both', label: 'BOTH', hint: 'dual mono at −3 dB per side · mono 0 dB' },
  { id: 'front', label: 'FRONT', hint: '4 ms Haas cue on the right · mono: +3 dB crisper, never cancels' },
  { id: 'back', label: 'BACK', hint: 'partial inversion + 14 ms tail · mono: −4 dB darker, never silent' },
];
export const PAN_MODE_IDS = PAN_MODES.map(m => m.id);

// measured pan law: l/r channel gain, right-channel delay (s), high-shelf tilt (dB) and slap
export const PAN_LAW = {
  normal: { l: 1, r: 1, delay: 0, tilt: 0, refl: 0.006, reflGain: 0 },
  left: { l: 1, r: 0, delay: 0, tilt: 2.5, refl: 0.005, reflGain: 0.16 },
  right: { l: 0, r: 1, delay: 0, tilt: -2.5, refl: 0.01, reflGain: 0.16 },
  both: { l: 0.7071, r: 0.7071, delay: 0, tilt: 0, refl: 0.006, reflGain: 0 },
  front: { l: 0.92, r: 1, delay: 0.004, tilt: 3, refl: 0.003, reflGain: 0.1 },
  back: { l: 0.92, r: -0.35, delay: 0.003, tilt: -4, refl: 0.014, reflGain: 0.3 },
};
export const PAN_MONO_DB = { normal: 0, left: -6, right: -6, both: 0, front: -1, back: -5 };

export const DIST_MODES = {
  soft: { id: 'soft', label: 'soft', hint: 'tanh drive — warm, musical, odd harmonics' },
  hard: { id: 'hard', label: 'hard', hint: 'straight clip — squares off as you push it' },
  fold: { id: 'fold', label: 'fold', hint: 'wavefolder — the wave turns back on itself, buzzy' },
  crush: { id: 'crush', label: 'crush', hint: 'bit + rate reduction — lo-fi, 8-bit, robotic' },
  bleed: { id: 'bleed', label: 'bleed', hint: 'asymmetric gain + whistling feedback + hiss lift' },
};
export const DIST_ORDER = ['soft', 'hard', 'fold', 'crush', 'bleed'];

export const VERB_TYPES = {
  room: { id: 'room', label: 'room', decay: 0.55, damp: 35, predelay: 8, lowcut: 120 },
  hall: { id: 'hall', label: 'hall', decay: 2.2, damp: 30, predelay: 22, lowcut: 90 },
  plate: { id: 'plate', label: 'plate', decay: 1.4, damp: 18, predelay: 6, lowcut: 200 },
  shower: { id: 'shower', label: 'shower', decay: 1.0, damp: 10, predelay: 4, lowcut: 150 },
  church: { id: 'church', label: 'church', decay: 3.4, damp: 25, predelay: 34, lowcut: 70 },
  stadium: { id: 'stadium', label: 'stadium', decay: 4.0, damp: 45, predelay: 48, lowcut: 60 },
};
export const VERB_ORDER = Object.keys(VERB_TYPES);

export const EQUALIZER_TYPES = ['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass', 'bandpass', 'notch', 'allpass'];

export const DEFAULT_EQ_BANDS = [
  { type: 'highpass', freq: 85, q: 0.7, gain: 0 },
  { type: 'peaking', freq: 180, q: 1.0, gain: 2.5 },
  { type: 'peaking', freq: 420, q: 1.2, gain: -2.5 },
  { type: 'peaking', freq: 3000, q: 1.0, gain: 4.5 },
  { type: 'peaking', freq: 6500, q: 2.0, gain: -1.5 },
  { type: 'highshelf', freq: 9500, q: 0.7, gain: 1.5 },
];

export const EQ_PRESETS = {
  'Loud + Clear': DEFAULT_EQ_BANDS,
  Broadcast: [
    { type: 'highpass', freq: 100, q: 0.7, gain: 0 },
    { type: 'lowshelf', freq: 150, q: 0.7, gain: 1.5 },
    { type: 'peaking', freq: 250, q: 1.0, gain: 3 },
    { type: 'peaking', freq: 700, q: 1.4, gain: -3.5 },
    { type: 'peaking', freq: 2600, q: 1.1, gain: 5 },
    { type: 'peaking', freq: 5200, q: 2.0, gain: 2 },
  ],
  'Deep Radio': [
    { type: 'highpass', freq: 60, q: 0.7, gain: 0 },
    { type: 'lowshelf', freq: 120, q: 0.7, gain: 4 },
    { type: 'peaking', freq: 500, q: 1.2, gain: -4 },
    { type: 'peaking', freq: 2000, q: 1.0, gain: 3 },
    { type: 'highshelf', freq: 8000, q: 0.7, gain: 2 },
  ],
  'Clarity Max': [
    { type: 'highpass', freq: 120, q: 0.7, gain: 0 },
    { type: 'peaking', freq: 300, q: 1.2, gain: -6 },
    { type: 'peaking', freq: 3500, q: 1.2, gain: 6 },
    { type: 'peaking', freq: 7000, q: 2.0, gain: -3 },
  ],
  'Warm Bass Voice': [
    { type: 'lowshelf', freq: 150, q: 0.7, gain: 6 },
    { type: 'peaking', freq: 400, q: 1.2, gain: -3 },
    { type: 'peaking', freq: 3000, q: 1.0, gain: 2.5 },
    { type: 'highshelf', freq: 8500, q: 0.7, gain: -2 },
  ],
  'Flat (modules only)': [],
};
export const EQ_PRESET_ORDER = Object.keys(EQ_PRESETS);

export const VOICE_PRESETS = {
  CLEAN: {},
  DEEP: { pitch: -5 },
  DEMON: { pitch: -12, robot: true, formant: -6 },
  ANIME: { pitch: 6, formant: 5 },
  CHIPMUNK: { pitch: 12 },
  ROBOT: { robot: true },
  MONSTER: { pitch: -12, robot: true, formant: -7 },
  ALIEN: { pitch: 4, robot: true, formant: 9 },
  DOUBLER: { echo: { on: true, time: 90, feedback: 0.15, mix: 35 } },
  CAVE: { echo: { on: true, time: 420, feedback: 0.6, mix: 60 } },
  CATHEDRAL: { verb: { on: true, type: 'church', decay: 3.2, mix: 45 } },
  GHOST: {
    formant: 6,
    verb: { on: true, type: 'hall', decay: 2.6, mix: 35 },
    echo: { on: true, time: 300, feedback: 0.4, mix: 30 },
  },
};
export const VOICE_PRESET_ORDER = Object.keys(VOICE_PRESETS);

export const BLEED_PRESETS = {
  WHISPER: { mode: 'bleed', drive: 35, feedback: 72, tone: 30, bits: 8, mix: 100, gate: true, gateThreshold: -52 },
  ELECTRIC: { mode: 'bleed', drive: 62, feedback: 58, tone: 48, bits: 8, mix: 100, gate: true, gateThreshold: -45 },
  LEAK: { mode: 'bleed', drive: 80, feedback: 84, tone: 62, bits: 8, mix: 100, gate: false, gateThreshold: -45 },
  HOSTILE: { mode: 'bleed', drive: 95, feedback: 95, tone: 78, bits: 8, mix: 100, gate: true, gateThreshold: -38 },
  MELT: { mode: 'bleed', drive: 100, feedback: 100, tone: 88, bits: 8, mix: 100, gate: false, gateThreshold: -30 },
};
export const BLEED_PRESET_ORDER = Object.keys(BLEED_PRESETS);

export const ELITE_DEFAULTS = {
  enabled: true,
  gain: 1,
  gainPreset: 'STOCK',
  safetyLock: false,
  eqOn: false,
  eqPreset: '',
  eqBands: DEFAULT_EQ_BANDS.map(b => ({ ...b })),
  preampDb: 0,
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
  // Our voice encoder is always 2-channel (Opus stereo), so panning survives the codec.
  stereo: { enabled: true, bitrate: 256, fec: false },
  song: { level: 1 },
};

export function clampNum(value, lo, hi, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

const clone = value => (value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value);

function mergeDeep(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = mergeDeep(out[key], value);
    } else {
      out[key] = clone(value);
    }
  }
  return out;
}

function normalizeBand(band, fallback) {
  const b = band && typeof band === 'object' ? band : {};
  const type = EQUALIZER_TYPES.includes(b.type) ? b.type : fallback?.type || 'peaking';
  return {
    type,
    freq: Math.round(clampNum(b.freq, 20, 20000, fallback?.freq ?? 1000)),
    q: Math.round(clampNum(b.q, 0.1, 20, fallback?.q ?? 1) * 100) / 100,
    gain: Math.round(clampNum(b.gain, -24, 24, fallback?.gain ?? 0) * 10) / 10,
  };
}

/** Full validation + clamp. Unknown junk never reaches the DSP. */
export function normalizeElite(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const d = ELITE_DEFAULTS;
  const safetyLock = src.safetyLock === true;
  const maxGain = safetyLock ? SAFE_GAIN : MAX_GAIN;
  let gain = clampNum(src.gain, 1, MAX_GAIN, d.gain);
  if (gain > maxGain) gain = maxGain;
  let gainPreset = typeof src.gainPreset === 'string' ? src.gainPreset.toUpperCase() : d.gainPreset;
  if (gainPreset !== 'CUSTOM' && GAIN_PRESETS[gainPreset] === undefined) gainPreset = 'CUSTOM';

  const eqSrc = Array.isArray(src.eqBands) ? src.eqBands.slice(0, MAX_EQ_BANDS) : d.eqBands;
  const eqBands = eqSrc.map((band, i) => normalizeBand(band, d.eqBands[i % d.eqBands.length]));

  const voiceSrc = src.voice && typeof src.voice === 'object' ? src.voice : {};
  const echoSrc = voiceSrc.echo && typeof voiceSrc.echo === 'object' ? voiceSrc.echo : {};
  const verbSrc = voiceSrc.verb && typeof voiceSrc.verb === 'object' ? voiceSrc.verb : {};
  const verbType = VERB_TYPES[verbSrc.type] ? verbSrc.type : d.voice.verb.type;
  const verbBase = VERB_TYPES[verbType];
  const voice = {
    pitch: Math.round(clampNum(voiceSrc.pitch, -12, 12, d.voice.pitch) * 10) / 10,
    formant: Math.round(clampNum(voiceSrc.formant, -12, 12, d.voice.formant) * 10) / 10,
    robot: voiceSrc.robot === true,
    echo: {
      on: echoSrc.on === true,
      time: Math.round(clampNum(echoSrc.time, 20, 1000, d.voice.echo.time)),
      feedback: Math.round(clampNum(echoSrc.feedback, 0, 0.85, d.voice.echo.feedback) * 100) / 100,
      mix: Math.round(clampNum(echoSrc.mix, 0, 100, d.voice.echo.mix)),
    },
    verb: {
      on: verbSrc.on === true,
      type: verbType,
      decay: Math.round(clampNum(verbSrc.decay, 0.2, 4, verbBase.decay) * 100) / 100,
      damp: Math.round(clampNum(verbSrc.damp, 0, 95, verbBase.damp)),
      predelay: Math.round(clampNum(verbSrc.predelay, 0, 200, verbBase.predelay)),
      mix: Math.round(clampNum(verbSrc.mix, 0, 100, d.voice.verb.mix)),
      lowcut: Math.round(clampNum(verbSrc.lowcut, 20, 600, verbBase.lowcut)),
    },
  };

  const panSrc = src.pan && typeof src.pan === 'object' ? src.pan : {};
  const pan = {
    mode: PAN_MODE_IDS.includes(panSrc.mode) ? panSrc.mode : d.pan.mode,
    cues: panSrc.cues !== false,
  };

  const bleedSrc = src.bleed && typeof src.bleed === 'object' ? src.bleed : {};
  const bleed = {
    on: bleedSrc.on === true,
    mode: DIST_ORDER.includes(bleedSrc.mode) ? bleedSrc.mode : d.bleed.mode,
    drive: Math.round(clampNum(bleedSrc.drive, 0, 100, d.bleed.drive)),
    tone: Math.round(clampNum(bleedSrc.tone, 0, 100, d.bleed.tone)),
    bits: Math.round(clampNum(bleedSrc.bits, 1, 16, d.bleed.bits)),
    mix: Math.round(clampNum(bleedSrc.mix, 0, 100, d.bleed.mix)),
    feedback: Math.round(clampNum(bleedSrc.feedback, 0, 92, d.bleed.feedback)),
  };

  const stereoSrc = src.stereo && typeof src.stereo === 'object' ? src.stereo : {};
  const stereo = {
    enabled: stereoSrc.enabled !== false,
    bitrate: Math.round(clampNum(stereoSrc.bitrate, 64, 512, d.stereo.bitrate)),
    fec: stereoSrc.fec === true,
  };

  const songSrc = src.song && typeof src.song === 'object' ? src.song : {};
  const song = { level: Math.round(clampNum(songSrc.level, 0, 4, d.song.level) * 100) / 100 };

  const voicePresetRaw = typeof src.voicePreset === 'string' ? src.voicePreset.toUpperCase() : d.voicePreset;
  const voicePreset = voicePresetRaw === 'CUSTOM' || VOICE_PRESETS[voicePresetRaw] ? voicePresetRaw : 'CUSTOM';
  const bleedPresetRaw = typeof src.bleedPreset === 'string' ? src.bleedPreset.toUpperCase() : d.bleedPreset;
  const bleedPreset = bleedPresetRaw === 'CUSTOM' || BLEED_PRESETS[bleedPresetRaw] ? bleedPresetRaw : 'CUSTOM';
  const eqPreset = typeof src.eqPreset === 'string' ? src.eqPreset : d.eqPreset;

  return {
    enabled: src.enabled !== false,
    gain,
    gainPreset,
    safetyLock,
    eqOn: src.eqOn === true,
    eqPreset,
    eqBands,
    preampDb: Math.round(clampNum(src.preampDb, -60, 60, d.preampDb) * 100) / 100,
    gateOn: src.gateOn === true,
    gateThreshold: Math.round(clampNum(src.gateThreshold, -90, -6, d.gateThreshold)),
    voicePreset,
    bleedPreset,
    voice,
    pan,
    bleed,
    stereo,
    song,
  };
}

/**
 * Merge a panel/command patch into the current settings. Preset shorthands are handled
 * here so the panel and chat commands share one implementation.
 */
export function applyElitePatch(current, patch) {
  const cur = normalizeElite(current);
  const p = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  let next = clone(cur);

  if (p.reset === true) next = clone(ELITE_DEFAULTS);

  if (p.gainPreset !== undefined) {
    const name = String(p.gainPreset).toUpperCase();
    if (gainPresetName(name) === null) throw new Error(`Unknown gain preset "${p.gainPreset}".`);
    next.gain = GAIN_PRESETS[gainPresetName(name)];
    next.gainPreset = gainPresetName(name);
  }
  if (p.maxOut === true) {
    next.gain = MAX_GAIN;
    next.gainPreset = 'ANNIHILATION';
  }
  if (p.fullSend === true) {
    next.enabled = true;
    next.safetyLock = false;
    next.gain = MAX_GAIN;
    next.gainPreset = 'ANNIHILATION';
    next.gateOn = false;
    next.pan = { ...next.pan, mode: 'normal' };
    next.bleed = { ...next.bleed, on: true, mode: 'bleed', drive: 95, tone: 78, bits: 8, mix: 100, feedback: 92 };
    next.stereo = { ...next.stereo, enabled: true, fec: false };
  }

  if (p.voicePreset !== undefined) {
    const name = String(p.voicePreset).toUpperCase();
    if (!VOICE_PRESETS[name]) throw new Error(`Unknown voice preset "${p.voicePreset}".`);
    const base = normalizeElite(ELITE_DEFAULTS).voice;
    next.voice = mergeDeep(base, VOICE_PRESETS[name]);
    next.voicePreset = name;
  }

  if (p.bleedPreset !== undefined) {
    const name = String(p.bleedPreset).toUpperCase();
    if (!BLEED_PRESETS[name]) throw new Error(`Unknown bleed preset "${p.bleedPreset}".`);
    const bp = BLEED_PRESETS[name];
    next.bleed = {
      ...next.bleed,
      on: true,
      mode: bp.mode || 'bleed',
      drive: bp.drive,
      tone: bp.tone,
      bits: bp.bits,
      mix: bp.mix,
      feedback: bp.feedback,
    };
    next.gateOn = Boolean(bp.gate);
    next.gateThreshold = bp.gateThreshold;
    next.bleedPreset = name;
  }

  if (p.eqPreset !== undefined) {
    const wanted = String(p.eqPreset);
    const name = EQ_PRESET_ORDER.find(n => n.toLowerCase() === wanted.toLowerCase());
    if (name) {
      next.eqBands = EQ_PRESETS[name].map(b => ({ ...b }));
      next.eqOn = name !== 'Flat (modules only)';
      next.eqPreset = name;
    } else if (/^APO/i.test(wanted) || wanted === 'CUSTOM') {
      // Imported APO / hand-built band sets carry their own label and eqBands.
      next.eqPreset = wanted;
    } else {
      throw new Error(`Unknown EQ preset "${p.eqPreset}".`);
    }
  }

  if (p.panMode !== undefined) {
    const id = String(p.panMode).toLowerCase();
    if (!PAN_MODE_IDS.includes(id)) throw new Error(`Use pan mode: ${PAN_MODE_IDS.join(' | ')}`);
    next.pan = { ...next.pan, mode: id };
  }

  // plain fields
  for (const key of ['enabled', 'safetyLock', 'eqOn', 'gateOn']) {
    if (typeof p[key] === 'boolean') next[key] = p[key];
  }
  if (p.gateThreshold !== undefined) next.gateThreshold = p.gateThreshold;
  if (p.preampDb !== undefined) next.preampDb = p.preampDb;
  if (p.gain !== undefined) {
    next.gain = p.gain;
    if (p.gainPreset === undefined) next.gainPreset = 'CUSTOM';
  }

  // nested groups
  if (p.voice && typeof p.voice === 'object') {
    next.voice = mergeDeep(next.voice, p.voice);
    if (p.voicePreset === undefined && p.voicePreset !== '') next.voicePreset = 'CUSTOM';
  }
  if (p.pan && typeof p.pan === 'object') next.pan = { ...next.pan, ...p.pan };
  if (p.bleed && typeof p.bleed === 'object') {
    next.bleed = { ...next.bleed, ...p.bleed };
    if (p.bleedPreset === undefined) next.bleedPreset = 'CUSTOM';
  }
  if (p.stereo && typeof p.stereo === 'object') next.stereo = { ...next.stereo, ...p.stereo };
  if (p.song && typeof p.song === 'object') next.song = { ...next.song, ...p.song };
  if (Array.isArray(p.eqBands)) {
    next.eqBands = p.eqBands.map(b => ({ ...b }));
    if (p.eqPreset === undefined) next.eqPreset = 'CUSTOM';
  }
  if (Number.isInteger(p.eqBandIndex) && p.eqBand && typeof p.eqBand === 'object') {
    const i = p.eqBandIndex;
    if (i >= 0 && i < next.eqBands.length) next.eqBands[i] = { ...next.eqBands[i], ...p.eqBand };
  }
  if (p.eqBandAdd === true && next.eqBands.length < MAX_EQ_BANDS) {
    next.eqBands.push({ type: 'peaking', freq: 1000, q: 1, gain: 0 });
  }
  if (Number.isInteger(p.eqBandRemove)) {
    next.eqBands.splice(p.eqBandRemove, 1);
  }

  const out = normalizeElite(next);
  // Applying a safety lock must actually clamp the gain that is in use.
  if (out.safetyLock && out.gain > SAFE_GAIN) {
    out.gain = SAFE_GAIN;
    out.gainPreset = 'CUSTOM';
  }
  return out;
}

function gainPresetName(name) {
  const upper = String(name || '').toUpperCase();
  return GAIN_PRESETS[upper] !== undefined ? upper : null;
}

/** True when the chain would not change a single sample. */
export function eliteNeutral(config) {
  const c = normalizeElite(config);
  if (!c.enabled) return true;
  const v = c.voice;
  return (
    c.gain === 1 &&
    !c.eqOn &&
    !c.gateOn &&
    !c.bleed.on &&
    c.pan.mode === 'normal' &&
    !v.echo.on &&
    !v.verb.on &&
    Math.abs(v.pitch) < 0.01 &&
    !v.robot &&
    Math.abs(v.formant) < 0.01
  );
}

/** One-line summary for the `dsp` command and logs. */
export function describeElite(config) {
  const c = normalizeElite(config);
  const parts = [
    `gain ${c.gain}x (${(20 * Math.log10(c.gain)).toFixed(1)} dB)${c.preampDb ? ` preamp ${c.preampDb > 0 ? '+' : ''}${c.preampDb} dB` : ''}`,
    `pan ${c.pan.mode}`,
    `voice pitch ${c.voice.pitch} formant ${c.voice.formant}${c.voice.robot ? ' robot' : ''}`,
    `echo ${c.voice.echo.on ? 'on' : 'off'} reverb ${c.voice.verb.on ? c.voice.verb.type : 'off'}`,
    `bleed ${c.bleed.on ? c.bleed.mode + ' drive ' + c.bleed.drive : 'off'}`,
    `gate ${c.gateOn ? c.gateThreshold + ' dB' : 'off'}`,
    `eq ${c.eqOn ? c.eqBands.length + ' bands' : 'off'}`,
    `stereo ${c.stereo.enabled ? c.stereo.bitrate + 'k' : 'off'} · song ${Math.round(c.song.level * 100)}%`,
  ];
  return `${c.enabled ? '' : 'BYPASSED · '}${parts.join(' · ')}`;
}

export function gainDb(gain) {
  return 20 * Math.log10(Math.max(1, Number(gain) || 1));
}
