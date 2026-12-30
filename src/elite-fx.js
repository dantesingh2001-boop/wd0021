// Elite DSP stages (1/2): biquad EQ, gate, voice changer, echo, bleed/distortion.
//
// Ported from the Module Elite voiceforge DSP so the panel sounds the same as the
// in-Discord module, but running on the PCM stream we hand to the Opus encoder.

export const SR = 48000;

export function clampNum(value, lo, hi, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

/** RBJ cookbook biquad coefficients, transposed direct form II. */
export function biquadCoeffs(type, freq, gainDb = 0, q = 1) {
  const f = clampNum(freq, 20, 20000, 1000);
  const Q = clampNum(q, 0.05, 30, 1);
  const A = Math.pow(10, clampNum(gainDb, -40, 40, 0) / 40);
  const w0 = (2 * Math.PI * f) / SR;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const alpha = sin / (2 * Q);
  let b0;
  let b1;
  let b2;
  let a0;
  let a1;
  let a2;
  switch (type) {
    case 'lowpass':
      b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case 'highpass':
      b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case 'bandpass':
      b0 = alpha; b1 = 0; b2 = -alpha;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case 'notch':
      b0 = 1; b1 = -2 * cos; b2 = 1;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case 'allpass':
      b0 = 1 - alpha; b1 = -2 * cos; b2 = 1 + alpha;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
      break;
    case 'lowshelf': {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cos + s);
      b1 = 2 * A * (A - 1 - (A + 1) * cos);
      b2 = A * (A + 1 - (A - 1) * cos - s);
      a0 = A + 1 + (A - 1) * cos + s;
      a1 = -2 * (A - 1 + (A + 1) * cos);
      a2 = A + 1 + (A - 1) * cos - s;
      break;
    }
    case 'highshelf': {
      const s = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cos + s);
      b1 = -2 * A * (A - 1 + (A + 1) * cos);
      b2 = A * (A + 1 + (A - 1) * cos - s);
      a0 = A + 1 - (A - 1) * cos + s;
      a1 = 2 * (A - 1 - (A + 1) * cos);
      a2 = A + 1 - (A - 1) * cos - s;
      break;
    }
    case 'peaking':
    default:
      b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
      break;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

export class Biquad {
  constructor(type = 'peaking', freq = 1000, gainDb = 0, q = 1) {
    this.z1 = [0, 0];
    this.z2 = [0, 0];
    this.set(type, freq, gainDb, q);
  }

  set(type, freq, gainDb = 0, q = 1) {
    const c = biquadCoeffs(type, freq, gainDb, q);
    this.type = type;
    this.b0 = c.b0;
    this.b1 = c.b1;
    this.b2 = c.b2;
    this.a1 = c.a1;
    this.a2 = c.a2;
  }

  reset() {
    this.z1[0] = this.z1[1] = 0;
    this.z2[0] = this.z2[1] = 0;
  }

  process(x, ch = 0) {
    const y = this.b0 * x + this.z1[ch];
    this.z1[ch] = this.b1 * x - this.a1 * y + this.z2[ch];
    this.z2[ch] = this.b2 * x - this.a2 * y;
    return y;
  }
}

/* ------------------------------------------------------------------ gate
 * Same gate as the Module Elite chain: 3 ms up / 120 ms down envelope, 4 dB hysteresis,
 * 120 ms hold, 4 ms open / 180 ms close. Closed is exactly zero. */
export class Gate {
  constructor() {
    this.cUp = 1 - Math.exp(-1 / (SR * 0.003));
    this.cDown = 1 - Math.exp(-1 / (SR * 0.12));
    this.aUp = 1 - Math.exp(-1 / (SR * 0.004));
    this.aDown = 1 - Math.exp(-1 / (SR * 0.18));
    this.holdFrames = Math.round(SR * 0.12);
    this.env = 0;
    this.gain = 0;
    this.held = false;
    this.hold = 0;
    this.set(-45, true);
  }

  set(db, bypass) {
    this.open = Math.pow(10, clampNum(db, -90, -6, -45) / 20);
    this.close = this.open * 0.63;
    this.bypass = bypass !== false;
  }

  /** level = max(|L|, |R|); returns the gain for this frame. */
  next(level) {
    const abs = level < 0 ? -level : level;
    this.env += (abs - this.env) * (abs > this.env ? this.cUp : this.cDown);
    if (this.bypass) {
      this.gain = 1;
      this.held = false;
      return 1;
    }
    if (this.env > this.open) {
      this.held = true;
      this.hold = this.holdFrames;
    } else if (this.held && this.env < this.close) {
      if (this.hold > 0) this.hold -= 1;
      else this.held = false;
    } else if (this.held) {
      this.hold = this.holdFrames;
    }
    const target = this.held ? 1 : 0;
    this.gain += (target - this.gain) * (target > this.gain ? this.aUp : this.aDown);
    return this.gain < 1e-4 ? 0 : this.gain;
  }
}

/* --------------------------------------------------------- voice changer
 * Two delay taps half a grain apart with a sin^2 crossfade (pitch), a 40 Hz ring
 * modulator (robot) and a three-resonator formant approximation. */
export class VoiceStage {
  constructor() {
    this.grain = Math.max(256, Math.round(SR * 0.085));
    this.size = this.grain * 2 + 4;
    this.bufL = new Float32Array(this.size);
    this.bufR = new Float32Array(this.size);
    this.w = 0;
    this.phase = 0;
    this.robotPhase = 0;
    this.ratio = 1;
    this.robot = false;
    this.formantOn = false;
    this.formant = -999;
    this.robotInc = (2 * Math.PI * 40) / SR;
    this.bands = [
      new Biquad('peaking', 700, 6, 1),
      new Biquad('peaking', 1220, 5, 1),
      new Biquad('peaking', 2600, 4, 1),
    ];
  }

  set(cfg) {
    this.ratio = Math.pow(2, clampNum(cfg.pitch, -12, 12, 0) / 12);
    this.robot = cfg.robot === true;
    const formant = clampNum(cfg.formant, -12, 12, 0);
    this.formantOn = Math.abs(formant) >= 0.05;
    if (formant !== this.formant) {
      this.formant = formant;
      const ratio = Math.pow(2, formant / 12);
      const centers = [700, 1220, 2600];
      const gains = [6, 5, 4];
      for (let i = 0; i < 3; i++) {
        this.bands[i].set('peaking', Math.max(80, Math.min(12000, centers[i] * ratio)), gains[i], 1);
        this.bands[i].reset();
      }
    }
    const flat = this.ratio > 0.9995 && this.ratio < 1.0005;
    this.active = !flat || this.robot || this.formantOn;
  }

  read(buf, write, delay) {
    let r = write - delay;
    while (r < 0) r += this.size;
    const i = Math.floor(r);
    const f = r - i;
    const a = buf[i % this.size];
    const c = buf[(i + 1) % this.size];
    return a + (c - a) * f;
  }

  /** pair = [L, R], in place. */
  process(pair) {
    if (!this.active) return;
    const flat = this.ratio > 0.9995 && this.ratio < 1.0005;
    const l = pair[0];
    const r = pair[1];
    this.bufL[this.w] = l;
    this.bufR[this.w] = r;
    const rm = this.robot ? Math.sin(this.robotPhase) : 1;
    if (flat) {
      pair[0] = l * rm;
      pair[1] = r * rm;
    } else {
      const d1 = this.phase * this.grain;
      const d2 = ((this.phase + 0.5) % 1) * this.grain;
      const s = Math.sin(Math.PI * this.phase);
      const w1 = s * s;
      const l1 = this.read(this.bufL, this.w, d1);
      const l2 = this.read(this.bufL, this.w, d2);
      const r1 = this.read(this.bufR, this.w, d1);
      const r2 = this.read(this.bufR, this.w, d2);
      pair[0] = (w1 * l1 + (1 - w1) * l2) * rm;
      pair[1] = (w1 * r1 + (1 - w1) * r2) * rm;
      this.phase += (1 - this.ratio) / this.grain;
      if (this.phase < 0) this.phase += 1;
      else if (this.phase >= 1) this.phase -= 1;
    }
    if (this.robot) {
      this.robotPhase += this.robotInc;
      if (this.robotPhase > 2 * Math.PI) this.robotPhase -= 2 * Math.PI;
    }
    if (this.formantOn) {
      pair[0] = this.bands[2].process(this.bands[1].process(this.bands[0].process(pair[0], 0), 0), 0);
      pair[1] = this.bands[2].process(this.bands[1].process(this.bands[0].process(pair[1], 1), 1), 1);
    }
    this.w = (this.w + 1) % this.size;
  }
}

/* ------------------------------------------------------------------ echo
 * Feedback delay 20..1000 ms, dry (1 - mix) + wet * mix, with the same soft ceiling the
 * Module Elite chain puts after the echo sum so feedback tails can never stack past full scale. */
export class EchoStage {
  constructor() {
    this.max = Math.round(SR) + 1;
    this.bufL = new Float32Array(this.max);
    this.bufR = new Float32Array(this.max);
    this.w = 0;
    this.on = false;
    this.delay = Math.round(0.22 * SR);
    this.fb = 0.35;
    this.mix = 0.45;
  }

  set(cfg) {
    this.on = cfg.on === true;
    if (!this.on) return;
    this.delay = Math.max(1, Math.min(this.max - 1, Math.round((clampNum(cfg.time, 20, 1000, 220) / 1000) * SR)));
    this.fb = clampNum(cfg.feedback, 0, 0.85, 0.35);
    this.mix = clampNum(cfg.mix, 0, 100, 45) / 100;
  }

  process(pair) {
    if (!this.on) return;
    const dryL = pair[0];
    const dryR = pair[1];
    let rIdx = this.w - this.delay;
    if (rIdx < 0) rIdx += this.max;
    const wetL = this.bufL[rIdx];
    const wetR = this.bufR[rIdx];
    let wl = dryL + wetL * this.fb;
    let wr = dryR + wetR * this.fb;
    if (!Number.isFinite(wl)) wl = 0;
    if (!Number.isFinite(wr)) wr = 0;
    this.bufL[this.w] = Math.max(-4, Math.min(4, wl));
    this.bufR[this.w] = Math.max(-4, Math.min(4, wr));
    const outL = dryL * (1 - this.mix) + wetL * this.mix;
    const outR = dryR * (1 - this.mix) + wetR * this.mix;
    pair[0] = Math.tanh(outL * 1.2) * 0.97;
    pair[1] = Math.tanh(outR * 1.2) * 0.97;
    this.w = (this.w + 1) % this.max;
  }
}

/* ---------------------------------------------------- bleed / distortion
 * soft / hard / fold / crush / bleed, exactly the transfer functions the Module Elite
 * distortion worklet runs, including the 1.1 ms feedback comb and envelope hiss of bleed. */
export class DistortionStage {
  constructor() {
    const n = Math.max(8, Math.round(SR * 0.0011));
    this.size = n;
    this.ringL = new Float32Array(n);
    this.ringR = new Float32Array(n);
    this.w = 0;
    this.lp = [0, 0];
    this.env = 0;
    this.seed = 12345;
    this.on = false;
    this.mode = 'soft';
    this.drive = 1;
    this.tone = 0.6;
    this.bits = 8;
    this.mix = 1;
    this.fb = 0.45;
    this.a = 0.54;
  }

  set(cfg) {
    this.on = cfg.on === true && cfg.mode !== 'off';
    this.mode = cfg.mode || 'soft';
    this.drive = Math.max(1, Math.min(64, Math.pow(64, clampNum(cfg.drive, 0, 100, 40) / 100)));
    this.tone = clampNum(cfg.tone, 0, 100, 60) / 100;
    this.bits = clampNum(cfg.bits, 1, 16, 8);
    this.mix = clampNum(cfg.mix, 0, 100, 100) / 100;
    this.fb = clampNum(cfg.feedback, 0, 92, 45) / 100;
    this.a = 0.002 + this.tone * 0.9;
  }

  noise() {
    this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
    return this.seed / 0x3fffffff - 1;
  }

  shape(x, ch) {
    const d = this.drive;
    switch (this.mode) {
      case 'soft':
        return Math.tanh(d * x) / Math.tanh(d);
      case 'hard': {
        const y = d * x;
        return y > 1 ? 1 : y < -1 ? -1 : y;
      }
      case 'fold': {
        const den = Math.sin(d > 1 ? d : 1);
        return Math.sin(d * x) / den;
      }
      case 'crush': {
        const steps = Math.pow(2, this.bits) / 2;
        const y = Math.tanh(d * x) / Math.tanh(d);
        return Math.round(y * steps) / steps;
      }
      case 'bleed': {
        const ring = ch === 0 ? this.ringL : this.ringR;
        const back = ring[this.w] * this.fb;
        const y = Math.tanh((x * d + back) * 1.9);
        ring[this.w] = Number.isFinite(y) ? y : 0;
        return y;
      }
      default:
        return x;
    }
  }

  process(pair) {
    if (!this.on) return;
    const bleed = this.mode === 'bleed';
    if (bleed) {
      const a0 = Math.abs(pair[0]);
      this.env += (a0 - this.env) * (a0 > this.env ? 0.01 : 0.0008);
    }
    for (let ch = 0; ch < 2; ch++) {
      const x = pair[ch];
      let y = this.shape(x, ch);
      if (bleed) y += this.noise() * (0.002 + this.env * 0.22);
      this.lp[ch] += (y - this.lp[ch]) * this.a;
      const wet = this.lp[ch];
      pair[ch] = x + (wet - x) * this.mix;
    }
    this.w = (this.w + 1) % this.size;
  }
}

