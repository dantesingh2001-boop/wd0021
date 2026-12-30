// Small PCM helpers for the audio tests: encode/decode s16le stereo and stream it through a transform.
import { Readable } from 'node:stream';

export function encode(samples) {
  const buffer = Buffer.allocUnsafe(samples.length * 2);
  for (let i = 0; i < samples.length; i++) buffer.writeInt16LE(samples[i], i * 2);
  return buffer;
}

export function decode(buffer) {
  const out = new Int16Array(Math.floor(buffer.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = buffer.readInt16LE(i * 2);
  return out;
}

export function ByteLength(buffer) {
  return buffer.length;
}

export function peak(samples) {
  let max = 0;
  for (const value of samples) {
    const abs = Math.abs(value / 32768);
    if (abs > max) max = abs;
  }
  return max;
}

export function rms(samples) {
  let sum = 0;
  for (const value of samples) {
    const scaled = value / 32768;
    sum += scaled * scaled;
  }
  return Math.sqrt(sum / Math.max(1, samples.length));
}

export function run(transform, input) {
  const chunks = Array.isArray(input) ? input : [input];
  return new Promise((resolve, reject) => {
    const out = [];
    transform.on('data', chunk => out.push(chunk));
    transform.on('end', () => resolve(Buffer.concat(out)));
    transform.on('error', reject);
    Readable.from(chunks).pipe(transform);
  });
}
