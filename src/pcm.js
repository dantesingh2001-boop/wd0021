// Shared PCM helpers for the decoders: decoded float channels (any rate, mono or stereo)
// become 48 kHz stereo signed 16-bit little endian, the format Discord voice wants.
import { Readable } from 'node:stream';

export const TARGET_RATE = 48000;

export function toS16(value) {
  const clamped = value < -1 ? -1 : value > 1 ? 1 : value;
  return Math.round(clamped * 32767);
}

/** One-shot linear resample of the decoded channels to 48 kHz stereo s16le. */
export function floatToPcm48kStereo(channelData, sampleRate) {
  const left = channelData?.[0] || new Float32Array(0);
  const right = channelData?.[1] || left;
  const frames = left.length;
  if (!frames) return Buffer.alloc(0);
  const step = sampleRate && sampleRate !== TARGET_RATE ? sampleRate / TARGET_RATE : 1;
  const outFrames = Math.max(1, Math.floor(frames / step));
  const out = Buffer.alloc(outFrames * 4);
  for (let i = 0; i < outFrames; i += 1) {
    const pos = i * step;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, frames - 1);
    const frac = pos - i0;
    const l = left[i0] + (left[i1] - left[i0]) * frac;
    const r = right[i0] + (right[i1] - right[i0]) * frac;
    out.writeInt16LE(toS16(l), i * 4);
    out.writeInt16LE(toS16(r), i * 4 + 2);
  }
  return out;
}

/**
 * Stateful linear resampler for streamed decoder chunks. Keeps the last sample and
 * the fractional read position so 44.1 kHz MP3/AAC chunks join without clicks or drift.
 */
export class Pcm48kResampler {
  constructor() {
    this.prevL = 0;
    this.prevR = 0;
    this.t = 0;
    this.rate = 0;
  }

  push(channelData, sampleRate) {
    const left = channelData?.[0];
    if (!left || !left.length) return Buffer.alloc(0);
    const right = channelData?.[1] || left;
    const n = left.length;
    const rate = sampleRate > 0 ? sampleRate : TARGET_RATE;
    if (this.rate && this.rate !== rate) this.t = 0;
    this.rate = rate;
    const step = rate === TARGET_RATE ? 1 : rate / TARGET_RATE;
    const maxFrames = Math.ceil(n / step) + 2;
    const out = Buffer.allocUnsafe(maxFrames * 4);
    let frames = 0;
    let p = this.t;
    while (p < n) {
      const i0 = Math.floor(p);
      if (i0 + 1 >= n) break;
      const frac = p - i0;
      const l0 = i0 < 0 ? this.prevL : left[i0];
      const l1 = left[i0 + 1];
      const r0 = i0 < 0 ? this.prevR : right[i0];
      const r1 = right[i0 + 1];
      const l = l0 + (l1 - l0) * frac;
      const r = r0 + (r1 - r0) * frac;
      out.writeInt16LE(toS16(l), frames * 4);
      out.writeInt16LE(toS16(r), frames * 4 + 2);
      frames += 1;
      p += step;
    }
    this.t = p - n;
    this.prevL = left[n - 1];
    this.prevR = right[n - 1];
    return out.subarray(0, frames * 4);
  }

  /** Emit the final held sample (if any) at end of stream. */
  flush() {
    // The loop holds back one sample because interpolation needs the next one.
    // At EOF emit it so the last fraction of a frame is not lost.
    if (!this.prevL && !this.prevR) return Buffer.alloc(0);
    const out = Buffer.allocUnsafe(4);
    out.writeInt16LE(toS16(this.prevL), 0);
    out.writeInt16LE(toS16(this.prevR), 2);
    return out;
  }
}

/** Turn an async generator of PCM chunks into a backpressure-aware Readable. */
export function streamFromAsync(iterable) {
  const iterator = iterable[Symbol.asyncIterator]();
  let pending = false;
  let finished = false;
  const stream = new Readable({
    read() {
      if (pending || finished) return;
      pending = true;
      iterator.next().then(
        ({ value, done }) => {
          pending = false;
          if (done) {
            finished = true;
            stream.push(null);
            return;
          }
          stream.push(value);
        },
        err => {
          pending = false;
          finished = true;
          stream.destroy(err);
        },
      );
    },
    destroy(err, done) {
      finished = true;
      Promise.resolve(iterator.return?.())
        .catch(() => {})
        .finally(() => done(err));
    },
  });
  return stream;
}
