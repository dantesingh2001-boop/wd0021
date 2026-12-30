// Elite DSP chain: presets, clamps, panning, voice, echo/reverb, bleed, gate, EQ,
// queue and manager integration. Runs the real chain on generated PCM.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  applyElitePatch,
  BLEED_PRESET_ORDER,
  describeElite,
  ELITE_DEFAULTS,
  EQ_PRESET_ORDER,
  GAIN_PRESET_ORDER,
  normalizeElite,
  PAN_MODE_IDS,
  VERB_ORDER,
  VOICE_PRESET_ORDER,
} from '../src/elite.js';
import { eliteTransform } from '../src/elite-dsp.js';
import { decode, encode, peak, rms, run } from './helpers/pcm.mjs';

const RATE = 48000;
const CHANNELS = 2;

function stereo(lengthFrames, fn) {
  const samples = new Int16Array(lengthFrames * CHANNELS);
  for (let i = 0; i < lengthFrames; i++) {
    const [l, r] = fn(i);
    samples[i * 2] = Math.max(-32768, Math.min(32767, Math.round(l * 32767)));
    samples[i * 2 + 1] = Math.max(-32768, Math.min(32767, Math.round(r * 32767)));
  }
  return encode(samples);
}

const tone = (seconds, amplitude = 0.2, hz = 440) => {
  const frames = Math.round(seconds * RATE);
  return stereo(frames, i => {
    const v = Math.sin((2 * Math.PI * hz * i) / RATE) * amplitude;
    return [v, v];
  });
};

const silence = seconds => encode(new Int16Array(Math.round(seconds * RATE) * CHANNELS));

function channelRms(samples, startFrame = 0, endFrame = Infinity) {
  const frames = Math.floor(samples.length / 2);
  const end = Math.min(frames, endFrame);
  let sumL = 0;
  let sumR = 0;
  let n = 0;
  for (let i = startFrame; i < end; i++) {
    const l = samples[i * 2] / 32768;
    const r = samples[i * 2 + 1] / 32768;
    sumL += l * l;
    sumR += r * r;
    n++;
  }
  return { left: Math.sqrt(sumL / Math.max(1, n)), right: Math.sqrt(sumR / Math.max(1, n)) };
}

const runElite = (config, input) => run(eliteTransform(config), input);

test('elite settings: clamps, presets and validation', async t => {
  await t.test('defaults are neutral and complete', () => {
    const c = normalizeElite(ELITE_DEFAULTS);
    assert.equal(c.gain, 1);
    assert.equal(c.pan.mode, 'normal');
    assert.equal(c.voice.pitch, 0);
    assert.equal(c.bleed.on, false);
    assert.equal(c.stereo.enabled, true);
    assert.equal(c.stereo.bitrate, 256);
    assert.equal(c.song.level, 1);
    assert.equal(c.eqOn, false);
  });

  await t.test('junk values are clamped instead of reaching the DSP', () => {
    const c = normalizeElite({
      gain: 999999999,
      gateThreshold: -500,
      pan: { mode: 'sideways', cues: 'junk' },
      voice: { pitch: 99, formant: -99, echo: { on: true, time: 5, feedback: 99, mix: 999 }, verb: { type: 'nope', decay: 99 } },
      bleed: { on: true, mode: 'nope', drive: 1000, tone: -5, bits: 99, mix: 999, feedback: 1000 },
      stereo: { bitrate: 99999 },
      song: { level: 999 },
      eqBands: [{ type: 'nope', freq: 1, gain: 999, q: 999 }],
    });
    assert.equal(c.gain, 5000000);
    assert.equal(c.gateThreshold, -90);
    assert.equal(c.pan.mode, 'normal');
    assert.equal(c.pan.cues, true);
    assert.equal(c.voice.pitch, 12);
    assert.equal(c.voice.formant, -12);
    assert.equal(c.voice.echo.time, 20);
    assert.equal(c.voice.echo.feedback, 0.85);
    assert.equal(c.voice.echo.mix, 100);
    assert.equal(c.voice.verb.type, 'room');
    assert.equal(c.voice.verb.decay, 4);
    assert.equal(c.bleed.mode, 'soft');
    assert.equal(c.bleed.drive, 100);
    assert.equal(c.bleed.tone, 0);
    assert.equal(c.bleed.bits, 16);
    assert.equal(c.bleed.mix, 100);
    assert.equal(c.bleed.feedback, 92);
    assert.equal(c.stereo.bitrate, 512);
    assert.equal(c.song.level, 4);
    assert.equal(c.eqBands.length, 1);
    assert.equal(c.eqBands[0].freq, 20);
  });

  await t.test('gain presets, MAX OUT, FULL SEND, safety lock and undo data', () => {
    let c = normalizeElite(ELITE_DEFAULTS);
    for (const name of GAIN_PRESET_ORDER) {
      const next = applyElitePatch(c, { gainPreset: name });
      assert.ok(next.gain >= 1 && next.gain <= 5000000, `${name} gain`);
      assert.equal(next.gainPreset, name);
    }
    c = applyElitePatch(c, { gainPreset: 'EXTINCTION' });
    assert.equal(c.gain, 50000);
    c = applyElitePatch(c, { safetyLock: true });
    assert.equal(c.gain, 8, 'safety lock clamps the gain in use');
    c = applyElitePatch(c, { safetyLock: false, maxOut: true });
    assert.equal(c.gain, 5000000);
    c = applyElitePatch(c, { fullSend: true });
    assert.equal(c.gain, 5000000);
    assert.equal(c.bleed.on, true);
    assert.equal(c.bleed.mode, 'bleed');
    assert.equal(c.gateOn, false);
    assert.equal(c.safetyLock, false);
    assert.throws(() => applyElitePatch(c, { gainPreset: 'NOPE' }), /Unknown gain preset/);
    assert.throws(() => applyElitePatch(c, { panMode: 'nope' }), /Use pan mode/);
    assert.throws(() => applyElitePatch(c, { voicePreset: 'NOPE' }), /Unknown voice preset/);
    assert.throws(() => applyElitePatch(c, { bleedPreset: 'NOPE' }), /Unknown bleed preset/);
    assert.throws(() => applyElitePatch(c, { eqPreset: 'NOPE' }), /Unknown EQ preset/);
    const reset = applyElitePatch(c, { reset: true });
    assert.deepEqual(reset, normalizeElite(ELITE_DEFAULTS));
  });

  await t.test('every voice, bleed and EQ shorthand validates', () => {
    let c = normalizeElite(ELITE_DEFAULTS);
    for (const name of VOICE_PRESET_ORDER) {
      c = applyElitePatch(c, { voicePreset: name });
      assert.equal(c.voicePreset, name);
    }
    for (const name of BLEED_PRESET_ORDER) {
      c = applyElitePatch(c, { bleedPreset: name });
      assert.equal(c.bleed.on, true);
      assert.equal(c.bleed.mode, 'bleed');
      assert.ok(c.bleed.drive >= 0 && c.bleed.drive <= 100);
      assert.ok(c.bleed.feedback <= 92);
    }
    for (const name of EQ_PRESET_ORDER) {
      c = applyElitePatch(c, { eqPreset: name });
      if (name === 'Flat (modules only)') assert.equal(c.eqOn, false);
      else assert.equal(c.eqOn, true);
    }
    for (const mode of VERB_ORDER) c = applyElitePatch(c, { voice: { verb: { on: true, type: mode } } });
    for (const mode of PAN_MODE_IDS) c = applyElitePatch(c, { panMode: mode });
    c = applyElitePatch(c, { eqPreset: 'Loud + Clear' });
    c = applyElitePatch(c, { panMode: 'left', eqBandIndex: 0, eqBand: { gain: 3 }, eqBandAdd: true });
    assert.equal(c.pan.mode, 'left');
    assert.equal(c.eqBands[0].gain, 3);
    assert.equal(c.eqBands.length, 7);
    assert.match(describeElite(c), /pan left/);
  });
});

test('elite chain: safe output, panning and effects', async t => {
  await t.test('neutral chain is transparent within one LSB', async () => {
    const input = tone(0.4, 0.25);
    const out = decode(await runElite(normalizeElite(ELITE_DEFAULTS), input));
    const src = decode(input);
    assert.equal(out.length, src.length);
    let maxDiff = 0;
    for (let i = 0; i < out.length; i++) maxDiff = Math.max(maxDiff, Math.abs(out[i] - src[i]));
    assert.ok(maxDiff <= 1, `neutral changed by ${maxDiff} LSB`);
  });

  await t.test('every preset keeps length, stays finite and never passes full scale', async () => {
    const input = tone(0.25, 0.8);
    const configs = [];
    for (const name of GAIN_PRESET_ORDER) configs.push(applyElitePatch(ELITE_DEFAULTS, { gainPreset: name }));
    for (const name of VOICE_PRESET_ORDER) configs.push(applyElitePatch(ELITE_DEFAULTS, { voicePreset: name }));
    for (const name of BLEED_PRESET_ORDER) configs.push(applyElitePatch(ELITE_DEFAULTS, { bleedPreset: name }));
    for (const name of EQ_PRESET_ORDER) configs.push(applyElitePatch(ELITE_DEFAULTS, { eqPreset: name }));
    for (const name of VERB_ORDER) configs.push(applyElitePatch(ELITE_DEFAULTS, { voice: { verb: { on: true, type: name } } }));

    for (const config of configs) {
      const out = decode(await runElite(config, input));
      assert.equal(out.length, input.length / 2, `length changed for ${JSON.stringify([config.gainPreset, config.voicePreset, config.bleedPreset])}`);
      assert.ok(peak(out) <= 1.0001, `peak ${peak(out)}`);
      for (let i = 0; i < out.length; i += 997) assert.ok(Number.isFinite(out[i] / 32768));
    }
  });

  await t.test('a louder gain preset really is louder and the limiter holds the ceiling', async () => {
    const quiet = tone(0.4, 0.02);
    const stock = decode(await runElite(ELITE_DEFAULTS, quiet));
    const loud = decode(await runElite(applyElitePatch(ELITE_DEFAULTS, { gainPreset: 'LOUD' }), quiet));
    const ext = decode(await runElite(applyElitePatch(ELITE_DEFAULTS, { gainPreset: 'EXTINCTION' }), quiet));
    assert.ok(rms(loud) > rms(stock) * 1.5, `LOUD rms ${rms(loud)} vs stock ${rms(stock)}`);
    assert.ok(rms(ext) > rms(loud) * 1.3, `EXTINCTION rms ${rms(ext)} vs loud ${rms(loud)}`);
    assert.ok(peak(ext) <= 1.0001);
    const hot = decode(await runElite(applyElitePatch(ELITE_DEFAULTS, { gainPreset: 'INSANE' }), tone(0.4, 0.999)));
    assert.ok(peak(hot) <= 1.0001, 'hot input under gain stays under full scale');
  });

  await t.test('pan law: LEFT/RIGHT silence the far side, BOTH is mono, BACK is not silent', async () => {
    const input = tone(0.4, 0.3);
    const normal = channelRms(decode(await runElite(ELITE_DEFAULTS, input)));
    const left = channelRms(decode(await runElite({ ...ELITE_DEFAULTS, pan: { mode: 'left', cues: false } }, input)));
    const right = channelRms(decode(await runElite({ ...ELITE_DEFAULTS, pan: { mode: 'right', cues: false } }, input)));
    const both = channelRms(decode(await runElite({ ...ELITE_DEFAULTS, pan: { mode: 'both', cues: false } }, input)));
    const back = channelRms(decode(await runElite({ ...ELITE_DEFAULTS, pan: { mode: 'back', cues: false } }, input)));
    const front = channelRms(decode(await runElite({ ...ELITE_DEFAULTS, pan: { mode: 'front', cues: false } }, input)));

    assert.ok(left.right < 0.002, `LEFT right channel rms ${left.right}`);
    assert.ok(left.left > 0.1, `LEFT left channel rms ${left.left}`);
    assert.ok(right.left < 0.002, `RIGHT left channel rms ${right.left}`);
    assert.ok(right.right > 0.1, `RIGHT right channel rms ${right.right}`);
    assert.ok(Math.abs(both.left - both.right) < 0.001, 'BOTH is mono');
    assert.ok(Math.abs(both.left / normal.left - 0.7071) < 0.02, `BOTH should be -3 dB per side, got ${both.left / normal.left}`);
    assert.ok(back.left > 0.1 && back.right > 0.04, `BACK is not silent (${back.left}/${back.right})`);
    assert.ok(front.left > 0.1 && front.right > 0.1, 'FRONT is not silent');
    assert.ok(back.left + back.right < left.left + 0.2, 'BACK mono sum is reduced, never cancelled');
  });

  await t.test('mono cues survive a mono downmix (LEFT still changes when cues are on)', async () => {
    const hi = tone(0.4, 0.25, 4000);
    const plain = decode(await runElite(ELITE_DEFAULTS, hi));
    const leftNoCue = decode(await runElite({ ...ELITE_DEFAULTS, pan: { mode: 'left', cues: false } }, hi));
    const leftCue = decode(await runElite({ ...ELITE_DEFAULTS, pan: { mode: 'left', cues: true } }, hi));
    const mono = samples => {
      let sum = 0;
      for (let i = 0; i < samples.length; i += 2) sum += ((samples[i] + samples[i + 1]) / 2 / 32768) ** 2;
      return Math.sqrt(sum / (samples.length / 2));
    };
    assert.ok(mono(leftNoCue) > 0.01);
    assert.ok(Math.abs(mono(leftCue) - mono(leftNoCue)) > 0.002, 'cue changes the mono sum');
    assert.ok(mono(plain) > mono(leftNoCue) * 1.3, 'LEFT mono is quieter than NORMAL');
  });

  await t.test('pitch and robot change the signal, formant and echo work', async () => {
    const input = tone(0.6, 0.3, 440);
    const freq = samples => {
      const start = Math.floor(samples.length * 0.5);
      const end = Math.floor(samples.length * 0.9);
      let crossings = 0;
      for (let i = start + 2; i < end; i += 2) {
        const a = samples[i - 2] / 32768;
        const b = samples[i] / 32768;
        if ((a <= 0 && b > 0) || (a >= 0 && b < 0)) crossings++;
      }
      const seconds = ((end - start) / 2) / RATE;
      return crossings / 2 / seconds;
    };
    const base = freq(decode(input));
    const up = freq(decode(await runElite({ ...ELITE_DEFAULTS, voice: { ...ELITE_DEFAULTS.voice, pitch: 12 } }, input)));
    const down = freq(decode(await runElite({ ...ELITE_DEFAULTS, voice: { ...ELITE_DEFAULTS.voice, pitch: -12 } }, input)));
    assert.ok(Math.abs(base - 440) < 8, `base freq ${base}`);
    assert.ok(up > base * 1.5, `pitch +12 freq ${up} vs ${base}`);
    assert.ok(down < base * 0.7, `pitch -12 freq ${down} vs ${base}`);

    const robot = decode(await runElite({ ...ELITE_DEFAULTS, voice: { ...ELITE_DEFAULTS.voice, robot: true } }, input));
    assert.ok(rms(robot) > 0.02);
    let different = false;
    const plain = decode(input);
    for (let i = 0; i < robot.length; i += 2) if (Math.abs(robot[i] - plain[i]) > 200) { different = true; break; }
    assert.ok(different, 'robot ring modulator changes the wave');

    const formant = decode(await runElite({ ...ELITE_DEFAULTS, voice: { ...ELITE_DEFAULTS.voice, formant: 9 } }, input));
    assert.ok(rms(formant) > 0.02 && peak(formant) <= 1.0001);

    const burst = Buffer.concat([tone(0.1, 0.3, 440), silence(0.6)]);
    const echoed = decode(await runElite({ ...ELITE_DEFAULTS, voice: { ...ELITE_DEFAULTS.voice, echo: { on: true, time: 220, feedback: 0.5, mix: 60 } } }, burst));
    const tail = channelRms(echoed, Math.floor(0.24 * RATE), Math.floor(0.42 * RATE));
    assert.ok(tail.left > 0.005, `echo tail rms ${tail.left} should be audible`);
    assert.ok(peak(echoed) <= 1.0001);
  });

  await t.test('reverb creates a decaying tail', async () => {
    const burst = Buffer.concat([tone(0.08, 0.4, 330), silence(0.9)]);
    const wet = decode(await runElite({ ...ELITE_DEFAULTS, voice: { ...ELITE_DEFAULTS.voice, verb: { on: true, type: 'hall', decay: 2, damp: 30, predelay: 20, mix: 50, lowcut: 90 } } }, burst));
    const early = channelRms(wet, Math.floor(0.1 * RATE), Math.floor(0.3 * RATE));
    const late = channelRms(wet, Math.floor(0.7 * RATE), Math.floor(0.9 * RATE));
    assert.ok(early.left > 0.004, `reverb tail rms ${early.left}`);
    assert.ok(late.left < early.left, 'reverb tail decays');
    assert.ok(peak(wet) <= 1.0001);
  });

  await t.test('gate closes silence and lets a loud signal through', async () => {
    const quiet = tone(0.5, 0.0008, 440); // about -62 dBFS
    const loud = tone(0.5, 0.3, 440);
    const gated = applyElitePatch(ELITE_DEFAULTS, { gateOn: true, gateThreshold: -45 });
    const q = decode(await runElite(gated, quiet));
    const l = decode(await runElite(gated, loud));
    const qRms = channelRms(q, Math.floor(0.2 * RATE), q.length / 2).left;
    const lRms = channelRms(l, Math.floor(0.2 * RATE), l.length / 2).left;
    assert.ok(qRms < 0.0004, `quiet signal should be gated, rms ${qRms}`);
    assert.ok(lRms > 0.15, `loud signal should pass, rms ${lRms}`);
    assert.ok(peak(q) <= 1.0001 && peak(l) <= 1.0001);
  });

  await t.test('bleed modes are bounded, bleed/drive is loud and crush is lo-fi', async () => {
    const input = tone(0.3, 0.2, 660);
    for (const mode of ['soft', 'hard', 'fold', 'crush', 'bleed']) {
      const cfg = { ...ELITE_DEFAULTS, bleed: { on: true, mode, drive: mode === 'bleed' ? 95 : 80, tone: 60, bits: 5, mix: 100, feedback: 80 } };
      const out = decode(await runElite(cfg, input));
      assert.ok(peak(out) <= 1.0001, `${mode} peak ${peak(out)}`);
      assert.ok(rms(out) > 0.01, `${mode} is audible`);
      for (let i = 0; i < out.length; i += 499) assert.ok(Number.isFinite(out[i]) && out[i] >= -32768 && out[i] <= 32767);
    }
    const clean = decode(await runElite(ELITE_DEFAULTS, input));
    const driven = decode(await runElite({ ...ELITE_DEFAULTS, bleed: { on: true, mode: 'soft', drive: 90, tone: 60, bits: 8, mix: 100, feedback: 45 } }, input));
    assert.ok(rms(driven) > rms(clean), 'distortion raises RMS');
  });

  await t.test('EQ presets change the tone and stay bounded', async () => {
    const low = tone(0.25, 0.25, 100);
    const flat = decode(await runElite(ELITE_DEFAULTS, low));
    const deep = decode(await runElite(applyElitePatch(ELITE_DEFAULTS, { eqPreset: 'Deep Radio' }), low));
    assert.ok(rms(deep) > rms(flat) * 1.05, `Deep Radio should lift 100 Hz: ${rms(deep)} vs ${rms(flat)}`);
    assert.ok(peak(deep) <= 1.0001);
  });

  await t.test('odd chunk sizes and live config update keep the stream shape', async () => {
    const input = tone(0.5, 0.25);
    const chunks = [];
    for (let i = 0; i < input.length; i += 1001) chunks.push(input.subarray(i, i + 1001));
    const cfg = applyElitePatch(ELITE_DEFAULTS, { panMode: 'left', gainPreset: 'LOUD' });
    const out = decode(await runElite(cfg, chunks));
    assert.equal(out.length, input.length / 2);
    assert.ok(peak(out) <= 1.0001);

    const transform = eliteTransform(ELITE_DEFAULTS);
    const out2 = await new Promise((resolve, reject) => {
      const parts = [];
      transform.on('data', c => parts.push(c));
      transform.once('end', () => resolve(Buffer.concat(parts)));
      transform.once('error', reject);
      transform.write(input.subarray(0, 48000));
      transform.updateConfig(applyElitePatch(ELITE_DEFAULTS, { panMode: 'right' }));
      transform.end(input.subarray(48000));
    });
    assert.equal(out2.length, input.length);
    assert.ok(peak(decode(out2)) <= 1.0001);
    assert.ok(transform.chain.meter.frames > 0 || out2.length > 0);
  });

  await t.test('disabled chain is a byte-for-byte passthrough', async () => {
    const input = tone(0.2, 0.3);
    const out = await runElite({ ...ELITE_DEFAULTS, enabled: false, gain: 1000, bleed: { on: true, mode: 'hard' } }, input);
    assert.deepEqual(out, input);
  });
});

/* ------------------------------------------------------- manager integration */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-elite-'));
process.env.WD0021_MOCK = '1';
process.env.WD0021_DATA_DIR = dataDir;
process.env.WD0021_RECONNECT_MS = '60';

const { Manager } = await import('../src/manager.js');
const { executeCommand } = await import('../src/commands.js');
const { store } = await import('../src/store.js');

const waitFor = async (fn, label, timeout = 3000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error(`timeout: ${label}`);
};

test('elite manager: settings, stereo options, queue, commands, undo', async t => {
  const manager = new Manager();
  let account;
  let client;

  await t.test('settings save, reload and undo', () => {
    const before = manager.settings.elite;
    manager.setElite({ panMode: 'left', voicePreset: 'DEMON' }, { log: true });
    assert.equal(manager.settings.elite.pan.mode, 'left');
    assert.equal(manager.settings.elite.voice.pitch, -12);
    const saved = store.loadSettings();
    assert.equal(saved.elite.pan.mode, 'left');
    assert.equal(saved.elite.voice.robot, true);
    const undone = manager.undoElite();
    assert.deepEqual(undone, normalizeElite(before));
    assert.equal(manager.settings.elite.pan.mode, 'normal');
    assert.throws(() => manager.undoElite(), /Nothing to undo/);
  });

  await t.test('account is online and playing uses the elite chain + stereo options', async () => {
    account = manager.addAccount({ name: 'elite main', token: 'mock-elite-1', autoLogin: false });
    await manager.start(account.id);
    await waitFor(() => manager.accounts.get(account.id).status === 'online', 'online');
    client = manager.accounts.get(account.id).client;
    await manager.act(account.id, { type: 'join', channelId: 'Lounge' });
    manager.setElite({ panMode: 'left', stereo: { enabled: true, bitrate: 384 }, song: { level: 2 } }, { log: false });
    const result = await manager.act(account.id, { type: 'sound', name: 'boom' });
    assert.equal(result.sound, 'boom');
    const connection = client.voice.connection;
    assert.equal(connection.lastType, 'converted');
    assert.equal(connection.lastOptions.type, 'converted');
    assert.equal(connection.lastOptions.bitrate, 384);
    assert.equal(connection.lastOptions.fec, false);
    assert.equal(client.__mock.volume, 2, 'song level multiplies the account volume');
    assert.ok(manager.accounts.get(account.id).eliteChain, 'the chain is attached to the account');
    await manager.act(account.id, { type: 'stop' });
    assert.equal(manager.accounts.get(account.id).eliteChain, null);
    manager.setElite({ song: { level: 1 } }, { log: false });
  });

  await t.test('queue add, play, auto-advance and finish', async () => {
    await manager.act(account.id, { type: 'queue-add', name: 'boom' });
    await manager.act(account.id, { type: 'queue-add', name: 'ding' });
    let state = manager.publicAccount(manager.accounts.get(account.id));
    assert.deepEqual(state.queue.items, ['boom', 'ding']);
    assert.equal(state.queue.index, -1);

    await manager.act(account.id, { type: 'queue-play', index: 0 });
    state = manager.publicAccount(manager.accounts.get(account.id));
    assert.equal(state.queue.index, 0);
    assert.equal(state.queue.active, true);
    assert.equal(manager.accounts.get(account.id).voice.playing, 'boom');

    const connection = client.voice.connection;
    const dispatcher = connection.dispatcher;
    const before = connection.played.length;
    dispatcher.emit('finish');
    await waitFor(() => connection.played.length > before, 'auto advance');
    await waitFor(() => manager.publicAccount(manager.accounts.get(account.id)).queue.index === 1, 'queue index 1');
    assert.equal(manager.accounts.get(account.id).voice.playing, 'ding');

    // end of queue: auto-advance stops instead of looping
    connection.dispatcher.emit('finish');
    await waitFor(() => manager.publicAccount(manager.accounts.get(account.id)).queue?.active === false, 'queue finished');
    assert.equal(manager.publicAccount(manager.accounts.get(account.id)).queue.index, 1);

    // manual next wraps around
    await manager.act(account.id, { type: 'queue-next' });
    assert.equal(manager.publicAccount(manager.accounts.get(account.id)).queue.index, 0);

    await manager.act(account.id, { type: 'queue-prev' });
    assert.equal(manager.publicAccount(manager.accounts.get(account.id)).queue.index, 1);

    await manager.act(account.id, { type: 'queue-shuffle', on: true });
    assert.equal(manager.publicAccount(manager.accounts.get(account.id)).queue.shuffle, true);
    await manager.act(account.id, { type: 'queue-shuffle', on: false });

    await manager.act(account.id, { type: 'queue-clear' });
    const cleared = manager.publicAccount(manager.accounts.get(account.id)).queue;
    assert.deepEqual(cleared.items, []);
    assert.equal(cleared.active, false);
    await assert.rejects(() => manager.act(account.id, { type: 'queue-add', name: 'nope' }), /not found/i);
    await manager.act(account.id, { type: 'stop' });
  });

  await t.test('commands drive the elite chain globally and the queue per account', async () => {
    let res = await executeCommand(manager, 'all', 'pan right', { source: 'panel' });
    assert.equal(res.ok, true);
    assert.equal(manager.settings.elite.pan.mode, 'right');

    res = await executeCommand(manager, 'all', 'voice CATHEDRAL', { source: 'panel' });
    assert.equal(res.ok, true);
    assert.equal(manager.settings.elite.voice.verb.on, true);
    assert.equal(manager.settings.elite.voice.verb.type, 'church');

    res = await executeCommand(manager, 'all', 'bleed HOSTILE', { source: 'panel' });
    assert.equal(res.ok, true);
    assert.equal(manager.settings.elite.bleed.mode, 'bleed');
    assert.equal(manager.settings.elite.bleed.feedback, 92);

    res = await executeCommand(manager, 'all', 'preset DEAFEN', { source: 'panel' });
    assert.equal(res.ok, true);
    assert.equal(manager.settings.elite.gain, 10000);

    res = await executeCommand(manager, 'all', 'stereo off', { source: 'panel' });
    assert.equal(manager.settings.elite.stereo.enabled, false);
    res = await executeCommand(manager, 'all', 'bitrate 320', { source: 'panel' });
    assert.equal(manager.settings.elite.stereo.bitrate, 320);
    res = await executeCommand(manager, 'all', 'songlevel 150', { source: 'panel' });
    assert.equal(manager.settings.elite.song.level, 1.5);
    res = await executeCommand(manager, 'all', 'gain 12', { source: 'panel' });
    assert.equal(manager.settings.elite.gain, 12);
    assert.equal(manager.settings.elite.gainPreset, 'CUSTOM');
    res = await executeCommand(manager, 'all', 'gate -50', { source: 'panel' });
    assert.equal(manager.settings.elite.gateOn, true);
    assert.equal(manager.settings.elite.gateThreshold, -50);
    res = await executeCommand(manager, 'all', 'eq Broadcast', { source: 'panel' });
    assert.equal(manager.settings.elite.eqOn, true);
    res = await executeCommand(manager, 'all', 'reverb hall 2 40', { source: 'panel' });
    assert.equal(manager.settings.elite.voice.verb.type, 'hall');
    res = await executeCommand(manager, 'all', 'echo 300 0.4 30', { source: 'panel' });
    assert.equal(manager.settings.elite.voice.echo.on, true);
    res = await executeCommand(manager, 'all', 'dsp', { source: 'panel' });
    assert.match(res.results[0].message, /gain 12x/);
    res = await executeCommand(manager, 'all', 'undo', { source: 'panel' });
    assert.equal(res.ok, true);
    res = await executeCommand(manager, 'all', 'badcommand', { source: 'panel' });
    assert.equal(res.ok, false);

    res = await executeCommand(manager, [account.id], 'queue boom', { source: 'panel' });
    assert.equal(res.ok, true);
    let items = manager.publicAccount(manager.accounts.get(account.id)).queue.items;
    assert.deepEqual(items, ['boom']);
    await executeCommand(manager, [account.id], 'queue ding', { source: 'panel' });
    res = await executeCommand(manager, [account.id], 'queue', { source: 'panel' });
    assert.match(res.results[0].message, /Queue: boom, ding/);
    res = await executeCommand(manager, [account.id], 'next', { source: 'panel' });
    assert.equal(res.ok, true);
    assert.equal(manager.publicAccount(manager.accounts.get(account.id)).queue.index, 0);
    res = await executeCommand(manager, [account.id], 'next', { source: 'panel' });
    assert.equal(manager.publicAccount(manager.accounts.get(account.id)).queue.index, 1);
    res = await executeCommand(manager, [account.id], 'prev', { source: 'panel' });
    assert.equal(manager.publicAccount(manager.accounts.get(account.id)).queue.index, 0);
    res = await executeCommand(manager, [account.id], 'clearqueue', { source: 'panel' });
    assert.equal(res.ok, true);
    assert.deepEqual(manager.publicAccount(manager.accounts.get(account.id)).queue.items, []);

    // back to clean defaults for the other tests / files
    manager.setElite({ reset: true }, { log: false });
    assert.equal(manager.settings.elite.pan.mode, 'normal');
  });

  await t.test('preamp trim, 32-band EQ and APO config parsing', async () => {
    const { parseApoConfig, summarizeApo } = await import('../src/apo.js');
    const text = [
      '# Peace preset',
      'Preamp: -6.5 dB',
      'Filter 1: ON PK Fc 120 Hz Gain 4.5 dB Q 1.41',
      'Filter 2: ON LS Fc 105 Hz Gain 3 dB Q 0.70',
      'Filter 3: ON HS Fc 9000 Hz Gain -2 dB Q 0.70',
      'Filter 4: ON HP Fc 70 Hz Q 0.70',
      'Filter 5: OFF PK Fc 1000 Hz Gain 12 dB Q 2',
      'Filter 6: ON None',
      'GraphicEQ: 31 -1; 250 2.5; 4000 3',
      'Bass: 2 dB Fc 100 Hz Q 0.70',
      'Treble: 1.5 dB Fc 8000 Hz Q 0.70',
      'Include: extra.txt',
      'VSTPlugin: Library "C:/Plugins/fx.dll"',
    ].join(String.fromCharCode(10));
    const parsed = parseApoConfig(text, {
      readInclude: name => (name === 'extra.txt' ? 'Filter 1: ON PK Fc 2500 Hz Gain -3 dB Q 2' : null),
    });
    assert.equal(parsed.preampDb, -6.5);
    assert.equal(parsed.filters, 7);
    assert.equal(parsed.graphicEq, 1);
    assert.equal(parsed.includes.length, 1);
    assert.ok(parsed.bands.length >= 8, `bands ${parsed.bands.length}`);
    assert.ok(parsed.warnings.some(w => /DLL\/VST/.test(w)));
    assert.ok(parsed.bands.some(b => b.type === 'lowshelf' && b.freq === 105));
    assert.ok(parsed.bands.some(b => b.type === 'highpass' && b.freq === 70));
    assert.ok(parsed.bands.some(b => b.freq === 2500 && b.gain === -3));
    const summary = summarizeApo(parsed, 'preset.txt');
    assert.equal(summary.name, 'preset.txt');

    // APO results round-trip through normalizeElite, stay in the 32-band limit and
    // the preamp/gain stage stays bounded by the safety lock.
    const patched = applyElitePatch(ELITE_DEFAULTS, {
      eqOn: true,
      eqBands: parsed.bands,
      preampDb: parsed.preampDb,
      eqPreset: 'APO · preset.txt',
    });
    assert.equal(patched.preampDb, -6.5);
    assert.equal(patched.eqBands.length, parsed.bands.length);
    assert.equal(patched.eqPreset, 'APO · preset.txt');
    const many = Array.from({ length: 40 }, (_, i) => ({ type: 'peaking', freq: 100 + i * 100, q: 1, gain: 1 }));
    assert.equal(normalizeElite({ eqBands: many }).eqBands.length, 32);
    assert.equal(applyElitePatch(ELITE_DEFAULTS, { preampDb: 999 }).preampDb, 60);

    const out = decode(await runElite(patched, tone(0.2, 0.3)));
    assert.equal(out.length, Math.round(0.2 * RATE) * 2);
    assert.ok(peak(out) <= 1.0001);
  });

  await t.test('logout clears the queue and meter', async () => {
    await manager.act(account.id, { type: 'queue-add', name: 'boom' });
    await manager.stop(account.id);
    const offline = manager.accounts.get(account.id);
    assert.equal(offline.queue, null);
    assert.equal(offline.meter, null);
    await manager.removeAccount(account.id);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});
