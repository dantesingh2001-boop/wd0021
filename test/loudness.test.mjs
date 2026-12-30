// The loudness stage: quiet input must come out louder, peaks must stay under the ceiling
// and the byte layout must not change (the voice encoder needs 48 kHz stereo s16le).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loudnessTransform, loudnessActive, LOUDNESS_MODES } from '../src/loudness.js';
import { ByteLength, decode, encode, peak, rms, run } from './helpers/pcm.mjs';

const RATE = 48000;
const CHANNELS = 2;

const tone = (seconds, amplitude, hz = 440) => {
  const frames = Math.round(seconds * RATE);
  const samples = new Int16Array(frames * CHANNELS);
  for (let i = 0; i < frames; i++) {
    const value = Math.round(Math.sin((2 * Math.PI * hz * i) / RATE) * amplitude * 32767);
    samples[i * CHANNELS] = value;
    samples[i * CHANNELS + 1] = value;
  }
  return encode(samples);
};

test('every mode keeps the PCM layout and length', async () => {
  for (const mode of LOUDNESS_MODES) {
    const input = tone(0.5, 0.1);
    const out = await run(loudnessTransform(mode), input);
    assert.equal(out.length, input.length, `${mode} changed the byte length`);
    assert.equal(out.length % (CHANNELS * 2), 0, `${mode} left a partial frame`);
    assert.equal(loudnessActive(mode), mode !== 'off');
  }
});

test('off is a byte for byte passthrough', async () => {
  const input = tone(0.2, 0.35);
  const out = await run(loudnessTransform('off'), input);
  assert.deepEqual(decode(out), decode(input));
});

test('a quiet sound is made louder in elite, clean stays gentler', async () => {
  const input = tone(1, 0.05);
  const clean = decode(await run(loudnessTransform('clean'), input));
  const elite = decode(await run(loudnessTransform('elite'), input));
  const start = rms(decode(input));
  assert.ok(rms(clean) > start * 1.5, `clean rms ${rms(clean)} vs ${start}`);
  assert.ok(rms(elite) > rms(clean), `elite ${rms(elite)} should beat clean ${rms(clean)}`);
});

test('elite never passes its ceiling even with a hot input', async () => {
  const hot = tone(0.5, 0.999);
  const out = decode(await run(loudnessTransform('elite'), hot));
  assert.ok(peak(out) <= 1.0001, `peak ${peak(out)} above 0 dBFS`);
});

test('odd chunk sizes are buffered into whole blocks', async () => {
  const input = tone(0.3, 0.08);
  const chunks = [];
  for (let i = 0; i < input.length; i += 997) chunks.push(input.subarray(i, i + 997));
  const out = await run(loudnessTransform('elite'), chunks);
  assert.equal(out.length, input.length);
  assert.ok(rms(decode(out)) > rms(decode(input)), 'quiet input was not lifted');
});

test('silence stays silent instead of blowing up', async () => {
  const silence = Buffer.alloc(RATE * CHANNELS * 2);
  const out = decode(await run(loudnessTransform('elite'), silence));
  assert.equal(peak(out), 0);
});

test('ByteLength helper sanity', () => {
  assert.equal(ByteLength(tone(1, 0.1)), RATE * CHANNELS * 2);
});
