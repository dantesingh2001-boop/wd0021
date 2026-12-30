// Elite DSP stages (2/2): Freeverb reverb, panning with mono-safe cues, brickwall limiter.

import { PAN_LAW, VERB_TYPES } from './elite.js';
import { Biquad, SR, clampNum } from './elite-fx.js';

const COMB_TUNING = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_TUNING = [556, 441, 341, 225];
const STEREO_SPREAD = 23;
const REFERENCE_RATE = 44100;

class Comb {
  constructor(size) {
    this.buffer = new Float32Array(Math.max(1, size | 0));
    this.index = 0;
    this.store = 0;
  }

  process(input, feedback, damp) {
    const output = this.buffer[this.index];
    this.store = output * (1 - damp) + this.store * damp;
    this.buffer[this.index] = input + this.store * feedback;
    if (++this.index >= this.buffer.length) this.index = 0;
    return output;
  }
}

class Allpass {
  constructor(size) {
    this.buffer = new Float32Array(Math.max(1, size | 0));
    this.index = 0;
  }

  process(input, feedback) {
    const buffered = this.buffer[this.index];
    const output = -input + buffered;
    this.buffer[this.index] = input + buffered * feedback;
    if (++this.index >= this.buffer.length) this.index = 0;
    return output;
  }
}

const scaled = tuning => Math.max(1, Math.round((tuning * SR) / REFERENCE_RATE));

/** Freeverb topology: 8 damped combs + 4 series allpasses per channel, stereo spread. */
export class Freeverb {
  constructor({ roomSize = 0.84, damping = 0.28, wet = 1, dry = 0, width = 1, preDelayMs = 0 } = {}) {
    this.feedback = Math.max(0.7, Math.min(0.98, roomSize * 0.28 + 0.7));
    this.damp = Math.max(0, Math.min(0.4, damping * 0.4));
    this.wet = wet;
    this.dry = dry;
    this.width = width;
    this.preDelay = new Float32Array(Math.max(0, Math.round((preDelayMs / 1000) * SR)));
    this.preIndex = 0;
    const spread = scaled(STEREO_SPREAD);
    this.combsL = COMB_TUNING.map(t => new Comb(scaled(t)));
    this.combsR = COMB_TUNING.map(t => new Comb(scaled(t) + spread));
    this.allpassL = ALLPASS_TUNING.map(t => new Allpass(scaled(t)));
    this.allpassR = ALLPASS_TUNING.map(t => new Allpass(scaled(t) + spread));
    this._out = [0, 0];
  }

  reset() {
    for (const c of [...this.combsL, ...this.combsR]) {
      c.buffer.fill(0);
      c.store = 0;
      c.index = 0;
    }
    for (const a of [...this.allpassL, ...this.allpassR]) {
      a.buffer.fill(0);
      a.index = 0;
    }
    if (this.preDelay.length) {
      this.preDelay.fill(0);
      this.preIndex = 0;
    }
  }

  /** one mono sample in -> reused [left, right] out */
  processSample(input) {
    let x = input;
    if (this.preDelay.length) {
      const delayed = this.preDelay[this.preIndex];
      this.preDelay[this.preIndex] = input;
      if (++this.preIndex >= this.preDelay.length) this.preIndex = 0;
      x = delayed;
    }
    const inputMix = x * 0.015;
    let outL = 0;
    let outR = 0;
    for (let i = 0; i < this.combsL.length; i++) {
      outL += this.combsL[i].process(inputMix, this.feedback, this.damp);
      outR += this.combsR[i].process(inputMix, this.feedback, this.damp);
    }
    for (let i = 0; i < this.allpassL.length; i++) {
      outL = this.allpassL[i].process(outL, 0.5);
      outR = this.allpassR[i].process(outR, 0.5);
    }
    const wet1 = this.wet * (this.width / 2 + 0.5);
    const wet2 = this.wet * ((1 - this.width) / 2);
    this._out[0] = outL * wet1 + outR * wet2 + x * this.dry;
    this._out[1] = outR * wet1 + outL * wet2 + x * this.dry;
    return this._out;
  }
}

/** Reverb send built from the voice.verb settings (type, decay, damp, predelay, mix, lowcut). */
export class ReverbStage {
  constructor() {
    this.on = false;
    this.rv = null;
    this.key = '';
    this.lowcut = new Biquad('highpass', 120, 0, 0.7);
    this.mix = 0.3;
  }

  set(cfg) {
    this.on = cfg.on === true;
    if (!this.on) return;
    const base = VERB_TYPES[cfg.type] || VERB_TYPES.room;
    const decay = clampNum(cfg.decay, 0.2, 4, base.decay);
    const damp = clampNum(cfg.damp, 0, 95, base.damp);
    const predelay = clampNum(cfg.predelay, 0, 200, base.predelay);
    const lowcut = clampNum(cfg.lowcut, 20, 600, base.lowcut);
    const mix = clampNum(cfg.mix, 0, 100, 30) / 100;
    const key = [cfg.type, decay, damp, predelay, lowcut].join('|');
    if (key !== this.key) {
      const roomSize = clampNum(0.55 + decay * 0.11, 0.5, 0.98, 0.7);
      this.rv = new Freeverb({
        roomSize,
        damping: damp / 100,
        wet: 1,
        dry: 0,
        width: 1,
        preDelayMs: predelay,
      });
      this.lowcut.set('highpass', lowcut, 0, 0.7);
      this.lowcut.reset();
      this.key = key;
    }
    this.mix = mix;
  }

  process(pair) {
    if (!this.on || !this.rv) return;
    const mono = this.lowcut.process((pair[0] + pair[1]) * 0.5, 0);
    const wet = this.rv.processSample(mono);
    const gain = this.mix * 1.8;
    pair[0] += wet[0] * gain;
    pair[1] += wet[1] * gain;
  }
}

/* ------------------------------------------------------------------- pan
 * The same pan law and mono-safe cues as the Module Elite chain. NORMAL leaves a stereo
 * sound's own channels alone; every other mode places the mono sum so the position is
 * audible in stereo and the tilt/slap cue still reads for a listener who gets mono. */
export class PanStage {
  constructor() {
    this.mode = 'normal';
    this.cues = true;
    this.law = PAN_LAW.normal;
    this.shelf = new Biquad('highshelf', 2500, 0, 0.7);
    this.reflMax = Math.round(SR * 0.06) + 2;
    this.reflBuf = new Float32Array(this.reflMax);
    this.reflPos = 0;
    this.haasMax = Math.round(SR * 0.02) + 2;
    this.haasBuf = new Float32Array(this.haasMax);
    this.haasPos = 0;
    this.reflSamples = 0;
    this.haasSamples = 0;
  }

  set(pan) {
    const mode = PAN_LAW[pan?.mode] ? pan.mode : 'normal';
    const cues = pan?.cues !== false;
    this.mode = mode;
    this.cues = cues;
    const law = PAN_LAW[mode];
    this.law = law;
    this.reflSamples = Math.max(0, Math.min(this.reflMax - 2, Math.round(law.refl * SR)));
    this.haasSamples = Math.max(0, Math.min(this.haasMax - 2, Math.round(law.delay * SR)));
    this.shelf.set('highshelf', 2500, law.tilt || 0, 0.7);
  }

  process(pair) {
    if (this.mode === 'normal') return;
    const law = this.law;
    const mono = (pair[0] + pair[1]) * 0.5;
    const tone = this.cues && law.tilt !== 0 ? this.shelf.process(mono, 0) : mono;

    // early reflection (both channels -> survives a mono downmix)
    this.reflBuf[this.reflPos] = tone;
    let refl = 0;
    if (this.cues && law.reflGain > 0) {
      let idx = this.reflPos - this.reflSamples;
      if (idx < 0) idx += this.reflMax;
      refl = this.reflBuf[idx] * law.reflGain;
    }
    this.reflPos = (this.reflPos + 1) % this.reflMax;

    const left = tone * law.l + refl;
    const beforeRight = tone * law.r + refl;
    let right = beforeRight;
    if (this.haasSamples > 0) {
      this.haasBuf[this.haasPos] = beforeRight;
      let idx = this.haasPos - this.haasSamples;
      if (idx < 0) idx += this.haasMax;
      right = this.haasBuf[idx];
      this.haasPos = (this.haasPos + 1) % this.haasMax;
    }
    pair[0] = left;
    pair[1] = right;
  }
}

/* --------------------------------------------------------------- limiter
 * Stereo-linked peak limiter (1.5 ms attack, 90 ms release) so the two channels are
 * always reduced by the same amount and the stereo image never collapses. */
export class Limiter {
  constructor(ceiling = 0.98) {
    this.ceiling = ceiling;
    this.attack = Math.exp(-1 / (0.0015 * SR));
    this.release = Math.exp(-1 / (0.09 * SR));
    this.env = 0;
    this.engaged = false;
    this.reductionDb = 0;
  }

  process(pair) {
    const peak = Math.max(Math.abs(pair[0]), Math.abs(pair[1]));
    if (peak > this.env) this.env = this.attack * this.env + (1 - this.attack) * peak;
    else this.env = this.release * this.env + (1 - this.release) * peak;
    this.engaged = this.env > this.ceiling;
    this.reductionDb = this.engaged ? 20 * Math.log10(this.ceiling / this.env) : 0;
    const target = this.engaged ? this.ceiling / this.env : 1;
    let l = pair[0] * target;
    let r = pair[1] * target;
    if (l > 1) l = 1;
    else if (l < -1) l = -1;
    if (r > 1) r = 1;
    else if (r < -1) r = -1;
    pair[0] = l;
    pair[1] = r;
  }
}
