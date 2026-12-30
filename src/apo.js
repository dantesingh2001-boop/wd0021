// Equalizer APO / Peace config importer.
//
// Reads the plain-text config format used by Equalizer APO and Peace:
//   Preamp: -6.0 dB
//   Filter 1: ON PK Fc 100 Hz Gain 3.5 dB Q 1.41
//   Filter 2: ON LS Fc 120 Hz Gain 2 dB Q 0.70
//   Filter 3: ON HP Fc 80 Hz Q 0.70
//   GraphicEQ: 20 0; 25 -1; ...
//   Bass: 6 dB Fc 105 Hz Q 0.70
//   Treble: 4 dB Fc 10000 Hz Q 0.70
//   Include: other.txt
//
// The filters are converted to the same normalised band objects our EliteChain
// runs (Biquad), so an APO preset works in the panel with no Equalizer APO
// install, no driver/APO registration and no virtual cable. VSTPlugin / DLL
// lines cannot be loaded by the JS chain and are reported as skipped.

import { EQUALIZER_TYPES, MAX_EQ_BANDS, clampNum } from './elite.js';

const TYPE_MAP = {
  pk: 'peaking',
  peq: 'peaking',
  modal: 'peaking',
  peak: 'peaking',
  ls: 'lowshelf',
  lsc: 'lowshelf',
  lowshelf: 'lowshelf',
  hs: 'highshelf',
  hsc: 'highshelf',
  highshelf: 'highshelf',
  lp: 'lowpass',
  lpq: 'lowpass',
  lowpass: 'lowpass',
  hp: 'highpass',
  hpq: 'highpass',
  highpass: 'highpass',
  bp: 'bandpass',
  bandpass: 'bandpass',
  no: 'notch',
  notch: 'notch',
  ap: 'allpass',
  allpass: 'allpass',
};

const DEFAULT_Q = {
  peaking: 1.0,
  lowshelf: 0.707,
  highshelf: 0.707,
  lowpass: 0.707,
  highpass: 0.707,
  bandpass: 1.0,
  notch: 1.0,
  allpass: 1.0,
};

function qFromBandwidth(bwOct) {
  const n = Math.pow(2, clampNum(bwOct, 0.05, 8, 1));
  return Math.sqrt(n) / Math.max(1e-6, n - 1);
}

function cleanBand(type, freq, gain, q) {
  const t = EQUALIZER_TYPES.includes(type) ? type : 'peaking';
  return {
    type: t,
    freq: Math.round(clampNum(freq, 20, 20000, 1000)),
    q: Math.round(clampNum(q, 0.1, 20, DEFAULT_Q[t] || 1) * 100) / 100,
    gain: Math.round(clampNum(gain, -24, 24, 0) * 10) / 10,
  };
}

function parseFilter(tokens, line, warnings, addBand) {
  const first = String(tokens[0] || '').toLowerCase();
  const type = TYPE_MAP[first];
  if (!type) {
    if (first !== 'none') warnings.push(`${line}: unsupported filter type "${tokens[0]}"`);
    return false;
  }
  let freq = 1000;
  let gain = 0;
  let q = null;
  let bw = null;
  for (let i = 1; i < tokens.length; i++) {
    const key = String(tokens[i]).toLowerCase();
    const raw = tokens[i + 1];
    const num = Number.parseFloat(String(raw ?? '').replace(',', '.'));
    if (!Number.isFinite(num)) continue;
    if (key === 'fc' || key === 'f') {
      freq = num;
      i++;
    } else if (key === 'gain' || key === 'g') {
      gain = num;
      i++;
    } else if (key === 'q') {
      q = num;
      i++;
    } else if (key === 'bw') {
      bw = num;
      i += raw && /oct/i.test(String(tokens[i + 2] || '')) ? 2 : 1;
    }
  }
  if (q == null && bw != null) q = qFromBandwidth(bw);
  addBand(cleanBand(type, freq, gain, q ?? DEFAULT_Q[type] ?? 1));
  return true;
}

/**
 * Parse Equalizer APO config text.
 * @param {string} text
 * @param {{ name?: string, readInclude?: (name: string) => string | null, depth?: number, warnings?: string[], state?: object }} [options]
 */
export function parseApoConfig(text, options = {}) {
  const depth = options.depth || 0;
  const state = options.state || { preampDb: 0, bands: [], skipped: 0, filters: 0, graphicEq: 0, includes: [], warnings: [] };
  if (!Array.isArray(state.warnings)) state.warnings = [];
  const warnings = options.warnings || state.warnings;
  const addBand = band => {
    if (state.bands.length >= MAX_EQ_BANDS) {
      if (!state.truncated) {
        state.truncated = true;
        warnings.push(`more than ${MAX_EQ_BANDS} bands; extra bands were dropped`);
      }
      return;
    }
    state.bands.push(band);
  };
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  if (depth > 5) {
    warnings.push('Include nested too deeply; skipped');
    return state;
  }

  for (let ln = 0; ln < lines.length; ln++) {
    const raw = lines[ln].trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//')) continue;

    // Preamp: -6.5 dB
    let m = raw.match(/^Preamp\s*:\s*([-+]?\d+(?:[.,]\d+)?)\s*dB/i);
    if (m) {
      state.preampDb += Number.parseFloat(m[1].replace(',', '.'));
      continue;
    }

    // Filter N: ON PK Fc 100 Hz Gain 3 dB Q 1.41
    m = raw.match(/^Filter\s*\d*\s*:\s*(ON|OFF)\s+(.+)$/i);
    if (m) {
      state.filters++;
      if (m[1].toUpperCase() === 'OFF') continue;
      const tokens = m[2].trim().split(/\s+/);
      parseFilter(tokens, `line ${ln + 1}`, warnings, addBand);
      continue;
    }

    // GraphicEQ: 25 0; 40 -1.5; ...
    m = raw.match(/^GraphicEQ\s*:\s*(.+)$/i);
    if (m) {
      state.graphicEq++;
      const points = [];
      for (const part of m[1].split(/[;\n]+/)) {
        const pair = part.trim().split(/\s+/);
        if (pair.length < 2) continue;
        const freq = Number.parseFloat(pair[0]);
        const gain = Number.parseFloat(pair[1]);
        if (Number.isFinite(freq) && Number.isFinite(gain)) points.push({ freq, gain });
      }
      points.sort((a, b) => a.freq - b.freq);
      let kept = points.filter(p => Math.abs(p.gain) >= 0.05);
      if (kept.length > MAX_EQ_BANDS - state.bands.length) {
        const room = Math.max(1, MAX_EQ_BANDS - state.bands.length);
        const step = kept.length / room;
        kept = Array.from({ length: room }, (_, i) => kept[Math.min(kept.length - 1, Math.floor(i * step))]);
      }
      for (let i = 0; i < kept.length; i++) {
        const p = kept[i];
        let spacing = 1;
        if (kept.length > 1) {
          const lo = i > 0 ? Math.log2(p.freq / kept[i - 1].freq) : Math.log2(kept[i + 1].freq / p.freq);
          const hi = i < kept.length - 1 ? Math.log2(kept[i + 1].freq / p.freq) : lo;
          spacing = Math.max(0.05, (lo + hi) / 2);
        }
        addBand(cleanBand('peaking', p.freq, p.gain, qFromBandwidth(spacing)));
      }
      continue;
    }

    // Bass: 6 dB Fc 105 Hz Q 0.70   /   Treble: 4 dB Fc 10000 Hz Q 0.70
    m = raw.match(/^(Bass|Treble)\s*:\s*([-+]?\d+(?:[.,]\d+)?)\s*dB(?:\s+Fc\s*([-+]?\d+(?:[.,]\d+)?)\s*Hz)?(?:\s+Q\s*([-+]?\d+(?:[.,]\d+)?))?/i);
    if (m) {
      const isBass = m[1].toLowerCase() === 'bass';
      const gain = Number.parseFloat(m[2].replace(',', '.'));
      const freq = m[3] != null ? Number.parseFloat(m[3].replace(',', '.')) : isBass ? 105 : 10000;
      const q = m[4] != null ? Number.parseFloat(m[4].replace(',', '.')) : 0.707;
      addBand(cleanBand(isBass ? 'lowshelf' : 'highshelf', freq, gain, q));
      continue;
    }

    // Include: other.txt
    m = raw.match(/^Include\s*:\s*(.+)$/i);
    if (m) {
      const inc = m[1].trim().replace(/^"|"$/g, '');
      if (!options.readInclude) {
        warnings.push(`line ${ln + 1}: Include "${inc}" was not followed (no directory context)`);
      } else {
        let incText = null;
        try {
          incText = options.readInclude(inc);
        } catch {
          incText = null;
        }
        if (incText == null) {
          warnings.push(`line ${ln + 1}: Include "${inc}" not found`);
        } else {
          state.includes.push(inc);
          parseApoConfig(incText, { ...options, depth: depth + 1, state, warnings });
        }
      }
      continue;
    }

    // Unsupported Equalizer APO lines (VST/DLL plugins, delays, etc.)
    if (/^VSTPlugin\s*:/i.test(raw) || /\.dll\b/i.test(raw)) {
      state.skipped++;
      warnings.push(`line ${ln + 1}: ${raw.split(':')[0]} DLL/VST effect skipped (JS chain has no native plugin loader)`);
    } else if (/^(Channel|Copy|Delay|Device|LoudnessCorrection|Stage|Mute)\s*:/i.test(raw)) {
      state.skipped++;
    } else {
      state.skipped++;
      warnings.push(`line ${ln + 1}: unrecognised line skipped`);
    }
  }
  return state;
}

/** Format a parsed result for the API/UI. */
export function summarizeApo(parsed, name = 'APO config') {
  return {
    name,
    preampDb: Math.round(clampNum(parsed.preampDb, -60, 60, 0) * 100) / 100,
    bands: parsed.bands.map(b => ({ ...b })),
    warnings: parsed.warnings.slice(0, 20),
    stats: {
      filters: parsed.filters || 0,
      graphicEq: parsed.graphicEq || 0,
      skipped: parsed.skipped || 0,
      includes: (parsed.includes || []).length,
      bands: parsed.bands.length,
    },
  };
}
