import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import prism from 'prism-media';
import { wavPcmStream } from '../src/wav.js';
import { mp3PcmStream } from '../src/mp3.js';
import { audioFileType, hasWasmDecoder, wasmPcmStream } from '../src/formats.js';
import { pcmSource } from '../src/manager.js';
import { Pcm48kResampler, floatToPcm48kStereo } from '../src/pcm.js';
import { decode, rms } from './helpers/pcm.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = path.join(root, 'sounds', 'boom.wav');
const fixture = name => path.join(root, 'test', 'fixtures', name);

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

test('audio pipeline used for voice playback', async t => {
  await t.test('ffmpeg is found', () => {
    assert.ok(fs.existsSync(file), 'boom.wav exists');
    const info = prism.FFmpeg.getInfo();
    assert.match(info.command, /ffmpeg/i);
  });

  await t.test('sound file turns into opus packets', async () => {
    const decoded = fs.createReadStream(file).pipe(
      new prism.FFmpeg({ args: ['-f', 's16le', '-ar', '48000', '-ac', '2'] }),
    );
    const encoder = new prism.opus.Encoder({ channels: 2, rate: 48000, frameSize: 960 });
    decoded.pipe(encoder);

    let packets = 0;
    await new Promise((resolve, reject) => {
      encoder.on('data', chunk => {
        if (chunk.length > 1) packets += 1;
      });
      encoder.once('end', resolve);
      encoder.once('error', reject);
      setTimeout(() => reject(new Error('encoder timed out')), 15000);
    });

    assert.ok(packets > 20, `only ${packets} opus packets`);
  });

  await t.test('the built-in WAV reader needs no ffmpeg', async () => {
    const pcm = wavPcmStream(file);
    assert.ok(pcm, 'wav parsed');
    const encoder = new prism.opus.Encoder({ channels: 2, rate: 48000, frameSize: 960 });
    pcm.pipe(encoder);

    let packets = 0;
    await new Promise((resolve, reject) => {
      encoder.on('data', chunk => {
        if (chunk.length > 1) packets += 1;
      });
      encoder.once('end', resolve);
      encoder.once('error', reject);
      setTimeout(() => reject(new Error('encoder timed out')), 15000);
    });
    assert.ok(packets > 20, `only ${packets} opus packets`);
  });

  await t.test('mp3 turns into PCM without ffmpeg', async () => {
    const mp3 = path.join(root, 'test', 'fixtures', 'tone.mp3');
    const pcm = mp3PcmStream(mp3);
    assert.ok(pcm, 'mp3 stream started');
    let bytes = 0;
    await new Promise((resolve, reject) => {
      pcm.on('data', chunk => {
        bytes += chunk.length;
      });
      pcm.once('end', resolve);
      pcm.once('error', reject);
      setTimeout(() => reject(new Error('mp3 decode timed out')), 15000);
    });
    // One second of 48 kHz stereo is 192000 bytes. Allow some slack.
    assert.ok(bytes > 150000, `only ${bytes} PCM bytes`);
    assert.equal(bytes % 4, 0, 'whole stereo frames');
  });

  await t.test('a non mp3 file is not taken by the mp3 reader', () => {
    assert.equal(mp3PcmStream(file), null);
    assert.equal(mp3PcmStream(path.join(root, 'package.json')), null);
  });

  await t.test('non PCM input is rejected by the WAV reader', () => {
    assert.equal(wavPcmStream(path.join(root, 'package.json')), null);
    assert.equal(wavPcmStream(path.join(root, 'nope.wav')), null);
  });

  const formats = [
    ['tone.ogg', 'oga'],
    ['tone.opus', 'opus'],
    ['tone.flac', 'flac'],
    ['tone.webm', 'webm'],
    ['tone.m4a', 'm4a'],
  ];
  for (const [name, type] of formats) {
    await t.test(`${name} turns into PCM without ffmpeg`, async () => {
      const input = fixture(name);
      assert.equal(audioFileType(input), type);
      assert.equal(hasWasmDecoder(input), true);
      const pcm = wasmPcmStream(input);
      assert.ok(pcm, 'stream started');
      const out = await collect(pcm);
      // About one second of 48 kHz stereo is 192000 bytes; some slack for codec padding.
      assert.ok(out.length > 150000, `only ${out.length} PCM bytes`);
      assert.equal(out.length % 4, 0, 'whole stereo frames');
      assert.ok(rms(decode(out)) > 0.01, 'decoded audio must not be silence');
    });
  }

  await t.test('pcmSource decodes the new formats even with the loudness stage off', async () => {
    for (const [name] of formats) {
      const stream = pcmSource(fixture(name), 'off');
      assert.ok(stream, `${name} must decode without ffmpeg`);
      const out = await collect(stream);
      assert.ok(out.length > 150000, `${name}: only ${out.length} PCM bytes`);
      assert.equal(out.length % 4, 0, 'whole stereo frames');
    }
  });

  await t.test('streamed decoding yields small chunks right away', async () => {
    const wav = wavPcmStream(file);
    let wavChunks = 0;
    let firstWav = null;
    for await (const chunk of wav) {
      if (!firstWav) firstWav = chunk;
      wavChunks += 1;
    }
    assert.ok(wavChunks > 10, `wav chunks ${wavChunks}`);
    assert.ok(firstWav.length <= 4096, `first wav chunk ${firstWav.length}`);

    const t0 = performance.now();
    const mp3 = mp3PcmStream(fixture('tone.mp3'));
    let firstMp3 = null;
    let firstAt = 0;
    for await (const chunk of mp3) {
      if (!firstMp3) {
        firstMp3 = chunk;
        firstAt = performance.now() - t0;
      }
    }
    assert.ok(firstMp3 && firstMp3.length <= 4096, `first mp3 chunk ${firstMp3?.length}`);
    assert.ok(firstAt < 900, `first mp3 chunk took ${Math.round(firstAt)} ms`);
  });

  await t.test('streaming resampler matches one-shot 44.1k resampling', () => {
    const frames = 44100;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      left[i] = Math.sin((2 * Math.PI * 440 * i) / 44100) * 0.5;
      right[i] = Math.sin((2 * Math.PI * 660 * i) / 44100) * 0.5;
    }
    const whole = floatToPcm48kStereo([left, right], 44100);
    const rs = new Pcm48kResampler();
    const parts = [];
    for (let off = 0; off < frames; off += 1000) {
      const end = Math.min(frames, off + 1000);
      parts.push(rs.push([left.subarray(off, end), right.subarray(off, end)], 44100));
    }
    parts.push(rs.flush());
    const streamed = Buffer.concat(parts);
    assert.ok(Math.abs(streamed.length - whole.length) <= 16, `${streamed.length} vs ${whole.length}`);
    const samples = Math.min(streamed.length, whole.length) / 2;
    let maxDiff = 0;
    for (let i = 100; i < samples - 100; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(streamed.readInt16LE(i * 2) - whole.readInt16LE(i * 2)));
    }
    assert.ok(maxDiff <= 2, `max sample difference ${maxDiff}`);
  });

  await t.test('non audio files are not taken by the format decoder', () => {
    assert.equal(wasmPcmStream(path.join(root, 'package.json')), null);
    assert.equal(wasmPcmStream(path.join(root, 'nope.ogg')), null);
    assert.equal(audioFileType(path.join(root, 'package.json')), null);
  });
});
