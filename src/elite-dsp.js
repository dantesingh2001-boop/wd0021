// Elite DSP chain on the PCM path: s16le 48 kHz stereo in -> same format out.
//
// Signal order (same idea as the Module Elite voice chain):
//   gain -> EQ -> gate -> voice changer -> echo -> bleed/distortion -> soft clip
//        -> reverb send -> pan (stereo + mono-safe cues) -> stereo-linked limiter
//
// Everything is plain JS floats, so it runs inside the packaged .exe with no extra
// native module, no virtual cable, no ffmpeg and no patched Discord client.

import { Transform } from 'node:stream';
import { normalizeElite, SAFE_GAIN } from './elite.js';
import { Biquad, DistortionStage, EchoStage, Gate, VoiceStage, SR } from './elite-fx.js';
import { Limiter, PanStage, ReverbStage } from './elite-room.js';

const BLOCK_FRAMES = 480; // 10 ms at 48 kHz
const BLOCK_BYTES = BLOCK_FRAMES * 4; // stereo s16

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const toDb = x => (x > 1e-6 ? 20 * Math.log10(x) : -100);

export class EliteChain {
  constructor(rawConfig, hooks = {}) {
    this.hooks = hooks;
    this.pair = new Float32Array(2);
    this.limiter = new Limiter(0.98);
    this.gate = new Gate();
    this.voice = new VoiceStage();
    this.echo = new EchoStage();
    this.dist = new DistortionStage();
    this.reverb = new ReverbStage();
    this.pan = new PanStage();
    this.eq = [];
    this.meter = {
      peak: 0,
      rms: 0,
      peakDb: -100,
      rmsDb: -100,
      clipped: false,
      limiting: false,
      reductionDb: 0,
      frames: 0,
      at: Date.now(),
    };
    this.resetMeterWindow();
    this.update(rawConfig);
  }

  resetMeterWindow() {
    this._peak = 0;
    this._sumSq = 0;
    this._samples = 0;
    this._frames = 0;
    this._clipped = false;
    this._limiting = false;
    this._reductionDb = 0;
    this._blocks = 0;
  }

  /** Live settings update: stages keep their delay lines, coefficients are re-applied. */
  update(rawConfig) {
    const c = normalizeElite(rawConfig);
    this.config = c;
    this.enabled = c.enabled;
    // APO-style preamp trim runs with the gain stage, before the EQ.
    let totalGain = c.gain * Math.pow(10, c.preampDb / 20);
    if (c.safetyLock && totalGain > SAFE_GAIN) totalGain = SAFE_GAIN;
    this.gain = totalGain;
    this.softClip = totalGain > 1.001;
    this.eq = c.eqOn ? c.eqBands.map(b => new Biquad(b.type, b.freq, b.gain, b.q)) : [];
    this.gate.set(c.gateThreshold, !c.gateOn);
    this.voice.set(c.voice);
    this.echo.set(c.voice.echo);
    this.dist.set(c.bleed);
    this.reverb.set(c.voice.verb);
    this.pan.set(c.pan);
  }

  commitMeter() {
    const peak = this._peak;
    const rms = Math.sqrt(this._sumSq / Math.max(1, this._samples));
    this.meter = {
      peak,
      rms,
      peakDb: Math.round(toDb(peak) * 10) / 10,
      rmsDb: Math.round(toDb(rms) * 10) / 10,
      clipped: this._clipped,
      limiting: this._limiting,
      reductionDb: Math.round(this._reductionDb * 10) / 10,
      frames: this._frames,
      at: Date.now(),
    };
    this.resetMeterWindow();
    try {
      this.hooks.onMeter?.(this.meter);
    } catch {}
  }

  /**
   * Process a block of s16le stereo PCM. input and out may be different buffers of
   * length >= frames * 4.
   */
  processBlock(input, out, frames) {
    const pair = this.pair;
    const gain = this.gain;
    const eq = this.eq;
    const gateOn = this.config.gateOn;
    const softClip = this.softClip;
    const enabled = this.enabled;
    let sumSq = 0;
    let peak = 0;
    let clipped = false;
    let limiting = false;
    let reductionDb = 0;

    if (!enabled) {
      input.copy(out, 0, 0, frames * 4);
      for (let i = 0; i < frames; i++) {
        const l = input.readInt16LE(i * 4) / 32768;
        const r = input.readInt16LE(i * 4 + 2) / 32768;
        sumSq += l * l + r * r;
        const abs = Math.max(Math.abs(l), Math.abs(r));
        if (abs > peak) peak = abs;
      }
      this._peak = Math.max(this._peak, peak);
      this._sumSq += sumSq;
      this._samples += frames * 2;
      this._frames += frames;
      if (++this._blocks >= 8) this.commitMeter();
      return;
    }

    let off = 0;
    for (let i = 0; i < frames; i++) {
      let l = (input.readInt16LE(off) / 32768) * gain;
      let r = (input.readInt16LE(off + 2) / 32768) * gain;
      off += 4;

      if (eq.length) {
        for (let b = 0; b < eq.length; b++) {
          l = eq[b].process(l, 0);
          r = eq[b].process(r, 1);
        }
      }
      if (gateOn) {
        const g = this.gate.next(Math.max(Math.abs(l), Math.abs(r)));
        l *= g;
        r *= g;
      }

      pair[0] = l;
      pair[1] = r;
      this.voice.process(pair);
      this.echo.process(pair);
      this.dist.process(pair);
      if (softClip) {
        pair[0] = Math.tanh(pair[0]);
        pair[1] = Math.tanh(pair[1]);
      }
      this.reverb.process(pair);
      this.pan.process(pair);

      let preL = pair[0];
      let preR = pair[1];
      if (!Number.isFinite(preL)) preL = 0;
      if (!Number.isFinite(preR)) preR = 0;
      let prePeak = Math.max(Math.abs(preL), Math.abs(preR));
      if (prePeak >= 0.999) clipped = true;
      pair[0] = preL;
      pair[1] = preR;
      this.limiter.process(pair);
      if (this.limiter.engaged) {
        limiting = true;
        if (this.limiter.reductionDb < reductionDb) reductionDb = this.limiter.reductionDb;
      }

      l = pair[0];
      r = pair[1];
      if (!Number.isFinite(l)) l = 0;
      if (!Number.isFinite(r)) r = 0;
      l = clamp(l, -1, 1);
      r = clamp(r, -1, 1);
      out.writeInt16LE(Math.round(l * 32767), (i * 4));
      out.writeInt16LE(Math.round(r * 32767), (i * 4 + 2));
      sumSq += l * l + r * r;
      const abs = Math.max(Math.abs(l), Math.abs(r));
      if (abs > peak) peak = abs;
    }

    this._peak = Math.max(this._peak, peak);
    this._sumSq += sumSq;
    this._samples += frames * 2;
    this._frames += frames;
    this._clipped = this._clipped || clipped;
    this._limiting = this._limiting || limiting;
    this._reductionDb = Math.min(this._reductionDb, reductionDb);
    if (++this._blocks >= 8) this.commitMeter();
  }
}

/**
 * Transform stream: s16le 48 kHz stereo PCM in, same format out, same byte length.
 * The stream exposes .chain (EliteChain) so callers can update settings live or read
 * the meter.
 */
export function eliteTransform(rawConfig, hooks = {}) {
  const chain = new EliteChain(rawConfig, hooks);
  let carry = Buffer.alloc(0);

  const stream = new Transform({
    transform(chunk, _enc, done) {
      try {
        const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        const usable = data.length - (data.length % BLOCK_BYTES);
        if (!usable) {
          carry = Buffer.from(data);
          done();
          return;
        }
        const out = Buffer.allocUnsafe(usable);
        for (let offset = 0; offset < usable; offset += BLOCK_BYTES) {
          chain.processBlock(
            data.subarray(offset, offset + BLOCK_BYTES),
            out.subarray(offset, offset + BLOCK_BYTES),
            BLOCK_FRAMES,
          );
        }
        carry = Buffer.from(data.subarray(usable));
        done(null, out);
      } catch (err) {
        done(err);
      }
    },
    flush(done) {
      try {
        if (carry.length) {
          const frames = Math.floor(carry.length / 4);
          if (frames > 0) {
            const out = Buffer.allocUnsafe(frames * 4);
            chain.processBlock(carry, out, frames);
            carry = Buffer.alloc(0);
            chain.commitMeter();
            done(null, out);
            return;
          }
          carry = Buffer.alloc(0);
        }
        chain.commitMeter();
        done();
      } catch (err) {
        done(err);
      }
    },
  });

  stream.chain = chain;
  stream.updateConfig = config => chain.update(config);
  return stream;
}

export { BLOCK_FRAMES, SR };
