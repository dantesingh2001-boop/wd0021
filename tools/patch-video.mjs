// Idempotently patch discord.js-selfbot-youtsuho-v13 so fake-camera video
// works in a voice channel that uses Discord's DAVE end-to-end encryption.
// The fork encrypts every packet with encryptOpus(), which tags H264 video as
// Opus audio. Receivers cannot decode that, so the camera shows nothing.
// Video must be encrypted with MediaType.VIDEO and the matching codec.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const voiceDir = path.join(root, 'node_modules', 'discord.js-selfbot-youtsuho-v13', 'src', 'client', 'voice');
const dispatcher = path.join(voiceDir, 'dispatcher', 'BaseDispatcher.js');
const session = path.join(voiceDir, 'util', 'DAVESession.js');

function patchFile(file, patch, label) {
  if (!fs.existsSync(file)) {
    console.warn(`[patch-video] missing ${file} (skipped)`);
    return;
  }
  const before = fs.readFileSync(file, 'utf8');
  const after = patch(before);
  if (after !== before) {
    fs.writeFileSync(file, after);
    console.log(`[patch-video] patched ${label}`);
  } else {
    console.log(`[patch-video] ${label} already up to date`);
  }
}

patchFile(
  session,
  text => {
    if (text.includes('encryptVideo(')) return text;
    const anchor = '  encrypt(packet) {';
    if (!text.includes(anchor)) throw new Error('[patch-video] DAVESession.encrypt anchor not found');
    const method = [
      '  /**',
      '   * End-to-end encrypt a video packet with the right media type and codec.',
      '   * @param {Buffer} packet The video packet (H264 NAL units, no Opus TOC)',
      '   * @param {string} [codec=\'H264\'] The video codec of the voice connection',
      '   */',
      '  encryptVideo(packet, codec = \'H264\') {',
      '    if (this.protocolVersion === 0 || !this.session?.ready) return packet;',
      '    const codecs = { VP8: 2, VP9: 3, H264: 4, H265: 5, AV1: 6 };',
      '    return this.session.encrypt(1 /* MediaType.VIDEO */, codecs[codec] || 4, packet);',
      '  }',
      '',
    ].join('\n');
    return text.replace(anchor, `${method}${anchor}`);
  },
  'DAVESession.js',
);

patchFile(
  dispatcher,
  text => {
    const anchor = 'const audioData = daveSession ? daveSession.encrypt(buffer) : buffer;';
    if (text.includes('daveSession.encryptVideo(')) return text;
    if (!text.includes(anchor)) throw new Error('[patch-video] BaseDispatcher DAVE anchor not found');
    return text.replace(
      anchor,
      'const audioData = daveSession\n      ? this.getTypeDispatcher() === \'video\'\n        ? daveSession.encryptVideo(buffer, this.player.voiceConnection.videoCodec)\n        : daveSession.encrypt(buffer)\n      : buffer;',
    );
  },
  'BaseDispatcher.js',
);
