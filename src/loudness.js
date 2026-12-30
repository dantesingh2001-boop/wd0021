// Loudness stage for panel audio.
//
// The panel sends raw PCM (s16le, 48 kHz, stereo) straight to Discord, so nothing between the
// file and the voice packet can make it louder. This module sits on that PCM path and adds the
// same idea the "Module Elite" voice module uses on the Discord client: bring the level up to a
// target, then hold the peaks under a ceiling with a soft clipper.
//
// It is plain integer/float maths per 10 ms block, so it runs inside the packaged .exe with no
// extra native module.
import { Transform } from 'node:stream';

export const LOUDNESS_MODES = ['off', 'studio', 'clean', 'loud', 'elite'];

const PROFILES = {
  // targetRms: RMS we push towards, ceiling: peak we never pass, drive: extra input gain,
  // clip: soft clipper shape, boost/cut: how far the automatic gain may travel.
  // studio: flat and clean. Gentle leveling only, no drive and no clipper.
  studio: { targetRmsDb: -16, ceilingDb: -1, driveDb: 0, clip: 0, maxBoostDb: 18, maxCutDb: 18 },
  clean: { targetRmsDb: -18, ceilingDb: -1.5, driveDb: 0, clip: 0.2, maxBoostDb: 24, maxCutDb: 18 },
  loud: { targetRmsDb: -13, ceilingDb: -0.5, driveDb: 3, clip: 0.5, maxBoostDb: 30, maxCutDb: 18 },
  elite: { targetRmsDb: -8.5, ceilingDb: 0, driveDb: 7, clip: 1, maxBoostDb: 36, maxCutDb: 18 },
};

const BLOCK_FRAMES = 480; // 10 ms at 48 kHz
const ATTACK = 0.55; // gain rise per block
const RELEASE = 0.12; // gain fall per block
const RMS_SMOOTH = 0.35;

const dbToGain = db => 10 ** (db / 20);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function softClip(x, amount) {
  if (amount <= 0) return x;
  // tanh-ish shaper: transparent below 0.6, harder as `amount` grows.
  const k = 1 + amount * 2.5;
  const shaped = Math.tanh(x * k) / Math.tanh(k);
  return x * (1 - amount) + shaped * amount;
}

/**
 * Build a PCM transform that normalises and limits the audio.
 * @param {string} mode one of LOUDNESS_MODES
 * @param {{channels?: number, sampleRate?: number}} [format]
 */
export function loudnessTransform(mode = 'elite', format = {}) {
  const channels = format.channels || 2;
  const profile = PROFILES[mode];
  if (!profile) return new Transform({ transform: (chunk, _enc, done) => done(null, chunk) });

  const blockBytes = BLOCK_FRAMES * channels * 2;
  const targetRms = dbToGain(profile.targetRmsDb);
  const ceiling = dbToGain(profile.ceilingDb);
  const drive = dbToGain(profile.driveDb);
  const maxBoost = dbToGain(profile.maxBoostDb);
  const maxCut = dbToGain(-profile.maxCutDb);

  let carry = Buffer.alloc(0);
  let rms = targetRms;
  let gain = 1;

  const processBlock = block => {
    const frames = block.length / (channels * 2);
    if (!frames) return Buffer.alloc(0);

    // 1. Measure the block (float domain so drive/limiting do not wrap).
    const floats = new Float32Array(frames * channels);
    let sumSquares = 0;
    let peak = 0;
    for (let i = 0; i < floats.length; i++) {
      const value = block.readInt16LE(i * 2) / 32768;
      floats[i] = value;
      sumSquares += value * value;
      const abs = value < 0 ? -value : value;
      if (abs > peak) peak = abs;
    }

    // 2. Move the average level towards the target.
    const blockRms = Math.sqrt(sumSquares / floats.length) || 1e-6;
    rms = rms * (1 - RMS_SMOOTH) + blockRms * RMS_SMOOTH;
    let wanted = targetRms / Math.max(rms, 1e-6);
    wanted = clamp(wanted, maxCut, maxBoost);

    // 3. Attack fast, release slow, so the first note is already loud.
    const step = wanted > gain ? ATTACK : RELEASE;
    gain += (wanted - gain) * step;

    // 4. Hold the peaks under the ceiling instead of letting them clip into a square wave.
    const headroom = peak > 0 ? ceiling / (peak * gain) : 1;
    const applied = gain * drive * (peak * gain * drive > ceiling ? headroom : 1);

    const out = Buffer.allocUnsafe(block.length);
    for (let i = 0; i < floats.length; i++) {
      let value = floats[i] * applied;
      if (profile.clip > 0) value = softClip(value, profile.clip);
      value = clamp(value, -ceiling, ceiling);
      out.writeInt16LE(Math.round(value * 32767), i * 2);
    }
    return out;
  };

  return new Transform({
    transform(chunk, _enc, done) {
      const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const usable = data.length - (data.length % blockBytes);
      const out = [];
      for (let offset = 0; offset < usable; offset += blockBytes) {
        out.push(processBlock(data.subarray(offset, offset + blockBytes)));
      }
      carry = Buffer.from(data.subarray(usable));
      done(null, out.length ? Buffer.concat(out) : undefined);
    },
    flush(done) {
      if (carry.length) {
        const tail = carry;
        carry = Buffer.alloc(0);
        done(null, processBlock(tail));
        return;
      }
      done();
    },
  });
}

/** True when the mode changes the audio at all. */
export function loudnessActive(mode) {
  return Boolean(PROFILES[mode]);
}
