import { listSounds } from './manager.js';
import { describeElite, DIST_ORDER, PAN_MODE_IDS, VERB_ORDER } from './elite.js';

export const HELP = [
  'join [voice channel]      - join a voice channel',
  'move <voice channel>      - switch to another channel',
  'leave                     - leave voice',
  'mute / unmute             - mute your microphone',
  'sound <name> [loop]      - play a sound in voice',
  'playall [name] [loop]    - play a sound on every online account at once',
  'stopall                   - stop audio on every online account',
  'camera on|off             - fake camera on every account at once',
  'play [name]               - play your own sound (the one set in Settings)',
  'sounds                    - list sound names',
  'loudness [off|studio|clean|loud|elite] - show or set the loudness stage',
  'queue [sound]             - show the song queue, or add a sound to it',
  'next / prev / shuffle / clearqueue - control the song queue',
  'stop                      - stop the sound',
  'status                    - show account status',
  'dsp                       - show the Elite DSP chain status',
  'preset <STOCK..ANNIHILATION> - gain preset',
  'gain <1..5000000>         - set the gain multiplier',
  'pan <normal|left|right|both|front|back> - set the stereo pan',
  'voice <CLEAN..GHOST>      - apply a voice changer preset',
  'pitch <-12..12> / formant <-12..12> / robot on|off',
  'echo on|off|<ms> [feedback] [mix%] / reverb off|<room..stadium> [decay] [mix%]',
  'bleed off|<WHISPER..MELT>|<soft|hard|fold|crush|bleed> / drive <0..100>',
  'gate on|off|<dB> / eq <preset|on|off> / preamp <-60..60> dB',
  'stereo on|off / bitrate <kbps>',
  'songlevel <0..400>        - song level in percent',
  'undo                      - undo the last Elite DSP change',
].join('\n');

export function parseCommand(raw) {
  const text = String(raw || '').trim().replace(/^[!/.]/, '').trim();
  if (!text) return null;
  const [name, ...rest] = text.split(/\s+/);
  return { name: name.toLowerCase(), args: rest, rest: rest.join(' ') };
}

/**
 * Run one command against one or more accounts.
 * Returns { ok, reply, results: [{ accountId, ok, message }] }
 */
export async function executeCommand(manager, accountIds, raw, meta = {}) {
  const cmd = parseCommand(raw);
  if (!cmd) return { ok: false, reply: 'Empty command.' };

  const ids = accountIds === 'all' ? [...manager.accounts.keys()] : accountIds;
  if (!ids.length) return { ok: false, reply: 'No accounts selected.' };

  const aliases = {
    sb: 'sound',
    soundboard: 'sound',
    music: 'sound',
    mine: 'play',
    vc: 'join',
    help: 'help',
    '?': 'help',
    switch: 'join',
    muted: 'mute',
    unmuted: 'unmute',
  };
  const name = aliases[cmd.name] || cmd.name;

  if (name === 'loudness') {
    if (!cmd.args[0]) {
      const current = manager.settings.loudness || 'studio';
      return { ok: true, reply: `Loudness: ${current}`, results: [] };
    }
    try {
      const mode = manager.setLoudness(cmd.args[0]);
      return { ok: true, reply: `Loudness set to ${mode}.`, results: [] };
    } catch (err) {
      return { ok: false, reply: err.message, results: [] };
    }
  }

  // Elite DSP commands change the shared chain, so they run once, not once per account.
  const eliteReply = message => ({
    ok: true,
    reply: message,
    results: meta.source === 'chat' ? [] : [{ accountId: null, ok: true, message }],
  });
  const eliteError = message => ({
    ok: false,
    reply: message,
    results: meta.source === 'chat' ? [] : [{ accountId: null, ok: false, message }],
  });
  const onOff = value => {
    if (/^(on|1|true|yes)$/i.test(String(value))) return true;
    if (/^(off|0|false|no)$/i.test(String(value))) return false;
    return null;
  };
  const eliteApply = (patch, label) => {
    try {
      manager.setElite(patch, { log: true, label });
      return eliteReply(label || `Elite: ${describeElite(manager.settings.elite)}`);
    } catch (err) {
      return eliteError(err.message);
    }
  };

  const eliteCommands = new Set([
    'dsp', 'elite', 'preset', 'gain', 'maxout', 'fullsend', 'pan', 'cues', 'voice',
    'pitch', 'formant', 'robot', 'echo', 'reverb', 'bleed', 'drive', 'tone', 'bits',
    'gate', 'eq', 'stereo', 'bitrate', 'songlevel', 'undo',
  ]);
  if (eliteCommands.has(name)) {
    const a = cmd.args;
    const num = (v, fallback) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : fallback;
    };
    switch (name) {
      case 'dsp':
        return eliteReply(`Elite: ${describeElite(manager.settings.elite)}`);
      case 'elite':
        if (!a[0]) return eliteReply(`Elite: ${describeElite(manager.settings.elite)}`);
        return eliteApply({ gainPreset: a[0] }, `Gain preset ${String(a[0]).toUpperCase()}.`);
      case 'preset':
        if (!a[0]) return eliteError('Use: preset <STOCK|LOUD|MENACE|ABYSS|APOCALYPSE|INSANE|NUKE|DEAFEN|MELTDOWN|BLACKOUT|OBLIVION|EXTINCTION|SUBZERO|SINGULARITY|OMEGA|TOTALITY|ANNIHILATION>');
        return eliteApply({ gainPreset: a[0] }, `Gain preset ${String(a[0]).toUpperCase()}.`);
      case 'gain':
        if (!a[0]) return eliteError('Use: gain <1..5000000>');
        return eliteApply({ gain: num(a[0], NaN) }, `Gain ${num(a[0], 1)}x.`);
      case 'maxout':
        return eliteApply({ maxOut: true }, 'MAX OUT: gain 5000000x.');
      case 'fullsend':
        return eliteApply({ fullSend: true }, 'FULL SEND: maximum gain + max bleed, safety lock off.');
      case 'pan':
        if (!a[0]) return eliteError(`Use: pan ${PAN_MODE_IDS.join('|')}`);
        return eliteApply({ panMode: a[0] }, `Pan ${String(a[0]).toLowerCase()}.`);
      case 'cues': {
        const v = onOff(a[0]);
        if (v === null) return eliteError('Use: cues on|off');
        return eliteApply({ pan: { cues: v } }, `Mono cues ${v ? 'on' : 'off'}.`);
      }
      case 'voice':
        if (!a[0]) return eliteError('Use: voice <CLEAN|DEEP|DEMON|ANIME|CHIPMUNK|ROBOT|MONSTER|ALIEN|DOUBLER|CAVE|CATHEDRAL|GHOST>');
        return eliteApply({ voicePreset: a[0] }, `Voice preset ${String(a[0]).toUpperCase()}.`);
      case 'pitch':
        if (!a[0]) return eliteError('Use: pitch <-12..12>');
        return eliteApply({ voice: { pitch: num(a[0], 0) } }, `Pitch ${num(a[0], 0)} st.`);
      case 'formant':
        if (!a[0]) return eliteError('Use: formant <-12..12>');
        return eliteApply({ voice: { formant: num(a[0], 0) } }, `Formant ${num(a[0], 0)} st.`);
      case 'robot': {
        const v = onOff(a[0]);
        if (v === null) return eliteError('Use: robot on|off');
        return eliteApply({ voice: { robot: v } }, `Robot ${v ? 'on' : 'off'}.`);
      }
      case 'echo': {
        if (!a[0]) return eliteError('Use: echo on|off | echo <ms> [feedback 0..0.85] [mix 0..100]');
        const v = onOff(a[0]);
        if (v !== null) return eliteApply({ voice: { echo: { on: v } } }, `Echo ${v ? 'on' : 'off'}.`);
        const patch = { on: true, time: num(a[0], 220) };
        if (a[1] !== undefined) patch.feedback = num(a[1], 0.35);
        if (a[2] !== undefined) patch.mix = num(a[2], 45);
        return eliteApply({ voice: { echo: patch } }, `Echo ${Math.round(patch.time)} ms.`);
      }
      case 'reverb': {
        if (!a[0]) return eliteError(`Use: reverb off|${VERB_ORDER.join('|')} [decay] [mix%]`);
        const first = String(a[0]).toLowerCase();
        if (first === 'off') return eliteApply({ voice: { verb: { on: false } } }, 'Reverb off.');
        if (!VERB_ORDER.includes(first)) return eliteError(`Use: reverb off|${VERB_ORDER.join('|')}`);
        const patch = { on: true, type: first };
        if (a[1] !== undefined) patch.decay = num(a[1], 1.2);
        if (a[2] !== undefined) patch.mix = num(a[2], 30);
        return eliteApply({ voice: { verb: patch } }, `Reverb ${first}.`);
      }
      case 'bleed': {
        if (!a[0]) return eliteError('Use: bleed off|<WHISPER|ELECTRIC|LEAK|HOSTILE|MELT>|<soft|hard|fold|crush|bleed>');
        const first = String(a[0]);
        const lower = first.toLowerCase();
        if (lower === 'off') return eliteApply({ bleed: { on: false }, gateOn: false }, 'Bleed off.');
        if (DIST_ORDER.includes(lower)) return eliteApply({ bleed: { on: true, mode: lower } }, `Bleed ${lower}.`);
        return eliteApply({ bleedPreset: first }, `Bleed preset ${first.toUpperCase()}.`);
      }
      case 'drive':
        if (!a[0]) return eliteError('Use: drive <0..100>');
        return eliteApply({ bleed: { drive: num(a[0], 40) } }, `Bleed drive ${num(a[0], 40)}.`);
      case 'tone':
        if (!a[0]) return eliteError('Use: tone <0..100>');
        return eliteApply({ bleed: { tone: num(a[0], 60) } }, `Bleed tone ${num(a[0], 60)}.`);
      case 'bits':
        if (!a[0]) return eliteError('Use: bits <1..16>');
        return eliteApply({ bleed: { bits: num(a[0], 8) } }, `Bleed bits ${num(a[0], 8)}.`);
      case 'gate': {
        if (!a[0]) return eliteError('Use: gate on|off|<dB>');
        const v = onOff(a[0]);
        if (v !== null) return eliteApply({ gateOn: v }, `Gate ${v ? 'on' : 'off'}.`);
        return eliteApply({ gateOn: true, gateThreshold: num(a[0], -45) }, `Gate on at ${num(a[0], -45)} dB.`);
      }
      case 'preamp': {
        if (!a[0]) return eliteError('Use: preamp <-60..60> dB');
        return eliteApply({ preampDb: num(a[0], 0) }, `Preamp ${num(a[0], 0)} dB.`);
      }
      case 'eq': {
        if (!a[0]) return eliteError('Use: eq on|off|<preset>');
        const v = onOff(a[0]);
        if (v !== null) return eliteApply({ eqOn: v }, `EQ ${v ? 'on' : 'off'}.`);
        return eliteApply({ eqPreset: cmd.rest }, `EQ preset ${cmd.rest}.`);
      }
      case 'stereo': {
        const v = onOff(a[0]);
        if (v === null) return eliteError('Use: stereo on|off');
        return eliteApply({ stereo: { enabled: v } }, `Stereo send ${v ? 'on' : 'off'}.`);
      }
      case 'bitrate':
        if (!a[0]) return eliteError('Use: bitrate <64..512>');
        return eliteApply({ stereo: { bitrate: num(a[0], 256) } }, `Stereo bitrate ${num(a[0], 256)}k.`);
      case 'songlevel':
        if (!a[0]) return eliteError('Use: songlevel <0..400>');
        return eliteApply({ song: { level: num(a[0], 100) / 100 } }, `Song level ${num(a[0], 100)}%.`);
      case 'undo':
        try {
          manager.undoElite();
          return eliteReply(`Elite undone: ${describeElite(manager.settings.elite)}`);
        } catch (err) {
          return eliteError(err.message);
        }
    }
  }

  const globalReply = (ok, message) => ({
    ok,
    reply: message,
    results: meta.source === 'chat' ? [] : [{ accountId: null, ok, message }],
  });
  if (name === 'playall') {
    try {
      const raw = cmd.rest.trim();
      const loop = /(^|\s)loop$/i.test(raw);
      const wanted = (loop ? raw.replace(/\s*loop$/i, '') : raw).trim() || manager.settings.customSound || listSounds()[0]?.name;
      const out = await manager.playOnAll(wanted, { loop });
      const extra = out.skipped?.length ? ` (${out.skipped.length} skipped)` : '';
      return globalReply(true, `Playing "${out.sound}" on ${out.started} account${out.started > 1 ? 's' : ''} at once${extra}.`);
    } catch (err) {
      return globalReply(false, err.message);
    }
  }
  if (name === 'stopall') {
    const out = manager.stopAllAudio();
    return globalReply(true, out.stopped ? `Stopped audio on ${out.stopped} account${out.stopped > 1 ? 's' : ''}.` : 'Nothing was playing.');
  }
  if (name === 'camera') {
    const value = onOff(cmd.args[0]);
    if (value === null) return globalReply(false, 'Use: camera on|off');
    try {
      const out = await manager.cameraAll(value);
      return globalReply(Boolean(out.ok), value ? `Fake camera on ${out.started} account${out.started === 1 ? '' : 's'}.` : `Fake camera stopped on ${out.stopped} account${out.stopped === 1 ? '' : 's'}.`);
    } catch (err) {
      return globalReply(false, err.message);
    }
  }

  const results = [];
  let reply = '';

  for (const id of ids) {
    const account = manager.accounts.get(id);
    if (!account) {
      results.push({ accountId: id, ok: false, message: 'Account not found.' });
      continue;
    }

    try {
      if (name === 'help') {
        results.push({ accountId: id, ok: true, message: HELP });
        continue;
      }

      if (name === 'sounds') {
        const names = listSounds().map(sound => sound.name);
        results.push({ accountId: id, ok: true, message: names.length ? `Sounds: ${names.join(', ')}` : 'No sounds yet.' });
        continue;
      }

      const action = { type: name };

      if (name === 'join' || name === 'move') {
        if (name === 'move' && !cmd.rest) throw new Error('Use: move <voice channel>');
        action.channelId = cmd.rest;
      } else if (name === 'mute' || name === 'unmute') {
        action.type = name;
      } else if (name === 'sound' || name === 'play') {
        // "play loop" and "sound boom loop" both work: the trailing word is the switch.
        const raw = cmd.rest.trim();
        const loop = /(^|\s)loop$/i.test(raw);
        action.loop = loop;
        action.name = (loop ? raw.replace(/\s*loop$/i, '') : raw).trim();
      } else if (name === 'queue') {
        const raw = cmd.rest.trim();
        if (!raw) action.type = 'queue';
        else {
          action.type = 'queue-add';
          action.name = raw;
        }
      } else if (name === 'next') {
        action.type = 'queue-next';
      } else if (name === 'prev') {
        action.type = 'queue-prev';
      } else if (name === 'shuffle') {
        action.type = 'queue-shuffle';
        const v = cmd.args[0] === undefined ? null : onOff(cmd.args[0]);
        if (v !== null) action.on = v;
      } else if (name === 'clearqueue') {
        action.type = 'queue-clear';
      } else if (!['leave', 'stop', 'status'].includes(name)) {
        throw new Error(`Unknown command "${name}". Try help.`);
      }

      const out = await manager.act(id, action);
      const queueText = out.queue
        ? `Queue: ${out.queue.items.length ? out.queue.items.join(', ') : 'empty'}${out.queue.active ? ' · playing' : ''}`
        : '';
      const label =
        out.data ||
        out.added ||
        queueText ||
        (out.sound ? `${out.sound}${out.loop ? ' (loop)' : ''}` : '') ||
        out.channel ||
        'ok';
      results.push({ accountId: id, ok: true, message: label });
    } catch (err) {
      results.push({ accountId: id, ok: false, message: err.message });
    }
  }

  const failed = results.filter(r => !r.ok);
  if (meta.source === 'chat') {
    if (name === 'help') return { ok: true, reply: `\`\`\`\n${HELP}\n\`\`\`` };
    if (name === 'sounds' && results[0]?.ok) return { ok: true, reply: results[0].message };
    if (name === 'status') {
      reply = results
        .map(r => {
          if (!r.ok) return `⚠️ ${r.message}`;
          const d = r.message;
          const where = d.voice ? `${d.voice.guildName || ''} / ${d.voice.channelName}` : 'not in voice';
          return `**${d.name}** - ${d.status} - ${where}`;
        })
        .join('\n');
    } else if (failed.length) {
      reply = `⚠️ ${failed[0].message}`;
    }
  }

  return { ok: failed.length === 0, reply, results };
}
