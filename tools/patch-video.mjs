// Idempotently patch discord.js-selfbot-youtsuho-v13 so fake-camera video
// works in a voice channel that uses Discord's DAVE end-to-end encryption.
//
// What the library got wrong:
// 1. It encrypted every RTP packet with encryptOpus(), which tags H264 video as
//    Opus audio. Receivers cannot decode that.
// 2. DAVE is a FRAME transform. The whole encoded frame (one H264 Annex B
//    access unit, including its trailing DAVE footer) must be encrypted first;
//    the encrypted frame is then split into RTP packets (single NAL / FU-A).
//    Encrypting each RTP payload separately breaks every receiver.
// 3. Turning the camera on needs a voice state update with self_video: true on
//    the main gateway (op 4), not only opcode 12 on the voice socket. Without
//    it other members never show the camera.
// 4. H264NalSplitter removed emulation-prevention bytes from SPS/SEI, so the
//    NAL units were not valid Annex B and could contain fake start codes.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const voiceDir = path.join(root, 'node_modules', 'discord.js-selfbot-youtsuho-v13', 'src', 'client', 'voice');
const dispatcherDir = path.join(voiceDir, 'dispatcher');
const session = path.join(voiceDir, 'util', 'DAVESession.js');
const connection = path.join(voiceDir, 'VoiceConnection.js');
const baseDispatcher = path.join(dispatcherDir, 'BaseDispatcher.js');
const annexBDispatcher = path.join(dispatcherDir, 'AnnexBDispatcher.js');
const nalSplitter = path.join(voiceDir, 'player', 'processing', 'AnnexBNalSplitter.js');

/** Read a file, normalise CRLF to LF, apply the patch, write it back when changed. */
function patchFile(file, patch, label) {
  if (!fs.existsSync(file)) {
    console.warn(`[patch-video] missing ${file} (skipped)`);
    return;
  }
  const raw = fs.readFileSync(file, 'utf8');
  const before = raw.replace(/\r\n/g, '\n');
  const after = patch(before);
  if (after !== before) {
    fs.writeFileSync(file, after);
    console.log(`[patch-video] patched ${label}`);
  } else {
    console.log(`[patch-video] ${label} already up to date`);
  }
}

/* 1. DAVESession: add encryptVideo (whole Annex B frame, MediaType.VIDEO + codec). */
patchFile(
  session,
  text => {
    if (text.includes('encryptVideo(')) return text;
    const anchor = '  encrypt(packet) {';
    if (!text.includes(anchor)) throw new Error('[patch-video] DAVESession.encrypt anchor not found');
    const method = [
      '  /**',
      '   * End-to-end encrypt one whole video frame (Annex B access unit) with the',
      '   * right media type and codec. DAVE encrypts frames, not RTP packets.',
      '   * @param {Buffer} frame The encoded frame (Annex B start codes + NAL units)',
      '   * @param {string} [codec=\'H264\'] The video codec of the voice connection',
      '   */',
      '  encryptVideo(frame, codec = \'H264\') {',
      '    if (this.protocolVersion === 0 || !this.session?.ready) return frame;',
      '    const codecs = { VP8: 2, VP9: 3, H264: 4, H265: 5, AV1: 6 };',
      '    return this.session.encrypt(1 /* MediaType.VIDEO */, codecs[codec] || 4, frame);',
      '  }',
      '',
    ].join('\n');
    return text.replace(anchor, `${method}${anchor}`);
  },
  'DAVESession.js',
);

/* 2. BaseDispatcher: do NOT DAVE-encrypt video per RTP packet any more. */
patchFile(
  baseDispatcher,
  text => {
    const done = 'const audioData = daveSession && this.getTypeDispatcher() !== \'video\' ? daveSession.encrypt(buffer) : buffer;';
    if (!text.includes(done)) {
      const comment = [
        '// Audio is DAVE-encrypted packet by packet (one Opus frame per packet).',
        '    // Video frames are encrypted as whole frames before packetization in',
        '    // AnnexBDispatcher#_videoNalus, so nothing is encrypted here for video.',
      ].join('\n');
      const anchor = '    const audioData = daveSession ? daveSession.encrypt(buffer) : buffer;';
      if (text.includes(anchor)) {
        text = text.replace(anchor, `    ${comment}\n    ${done}`);
      } else {
        // previous version of this patch (encrypted each video RTP packet)
        const oldPatched = [
          '    const daveSession = this.player.voiceConnection.daveSession;',
          '    const audioData = daveSession',
          "      ? this.getTypeDispatcher() === 'video'",
          '        ? daveSession.encryptVideo(buffer, this.player.voiceConnection.videoCodec)',
          '        : daveSession.encrypt(buffer)',
          '      : buffer;',
        ].join('\n');
        if (text.includes(oldPatched)) {
          text = text.replace(oldPatched, `    const daveSession = this.player.voiceConnection.daveSession;\n    ${comment}\n    ${done}`);
        } else {
          throw new Error('[patch-video] BaseDispatcher DAVE anchor not found');
        }
      }
    }
    // A destroyed video dispatcher means the camera stopped: also clear the
    // video state (opcode 12 + gateway self_video) on the connection.
    const destroyAnchor = [
      '  _destroy(err, cb) {',
      '    this._cleanup();',
      '    super._destroy(err, cb);',
      '  }',
    ].join('\n');
    const destroyNew = [
      '  _destroy(err, cb) {',
      '    this._cleanup();',
      '    // A destroyed video dispatcher means the camera stopped: clear the video',
      '    // state (voice opcode 12 + gateway self_video) on the connection.',
      "    if (this.getTypeDispatcher() === 'video') this._setVideoStatus(false);",
      '    super._destroy(err, cb);',
      '  }',
    ].join('\n');
    if (text.includes(destroyAnchor)) text = text.replace(destroyAnchor, destroyNew);
    return patchVideoExtensions(text);
  },
  'BaseDispatcher.js',
);

/* 2b. BaseDispatcher: valid video RTP one-byte header extensions. */
function patchVideoExtensions(text) {
  if (text.includes('VIDEO_EXTENSION_BYTES')) return text;
  // Header: BE DE + length in 32-bit words (not the extension count).
  const headerAnchor = '    profile.writeInt16BE(extensions.length, 2); // Extension count';
  if (!text.includes(headerAnchor)) throw new Error('[patch-video] BaseDispatcher createHeaderExtension anchor not found');
  let out = text.replace(
    headerAnchor,
    '    // length of the extension elements in 32-bit words (see createPayloadExtension)\n    profile.writeUInt16BE(VIDEO_EXTENSION_WORDS, 2);',
  );

  // Elements: id 5 transport-wide sequence (2 bytes), id 7 video content type
  // (1 byte, 0 = camera), id 11 RTP stream id (3 bytes, "100" = opcode 12 rid),
  // then zero padding to 32 bits.
  const methodStart = out.indexOf('  createPayloadExtension() {');
  if (methodStart === -1) throw new Error('[patch-video] BaseDispatcher createPayloadExtension not found');
  let depth = 0;
  let methodEnd = -1;
  for (let i = out.indexOf('{', methodStart); i < out.length; i++) {
    if (out[i] === '{') depth += 1;
    else if (out[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        methodEnd = i + 1;
        break;
      }
    }
  }
  if (methodEnd === -1) throw new Error('[patch-video] BaseDispatcher createPayloadExtension end not found');
  const newPayload = [
    '  createPayloadExtension() {',
    '    // One-byte header extension elements, in the numbering Discord native',
    '    // video packets use. Discord drops video packets with a malformed one.',
    '    const elements = Buffer.alloc(VIDEO_EXTENSION_BYTES);',
    '    let offset = 0;',
    '    // id 5, 2 bytes: transport-wide sequence number (increments per packet)',
    '    elements[offset++] = 0x51;',
    '    this._videoExtSeq = ((this._videoExtSeq || 0) + 1) & 0xffff;',
    '    elements.writeUInt16BE(this._videoExtSeq, offset);',
    '    offset += 2;',
    '    // id 7, 1 byte: video content type (0 = camera)',
    '    elements[offset++] = 0x70;',
    '    elements[offset++] = 0x00;',
    '    // id 11, 3 bytes: RTP stream id "100" (same rid as voice opcode 12)',
    '    elements[offset++] = 0xb2;',
    '    elements.write(\'100\', offset, \'ascii\');',
    '    offset += 3;',
    '    // the remaining bytes stay zero padding to the 32-bit boundary',
    '    return elements;',
    '  }',
  ].join('\n');
  out = out.slice(0, methodStart) + newPayload + out.slice(methodEnd);

  const extAnchor = 'const extensions = [{ id: 5, length: 2, value: 0 }];';
  if (!out.includes(extAnchor)) throw new Error('[patch-video] BaseDispatcher extensions anchor not found');
  const extConsts = [
    '// Video RTP header extension elements: 3 (twcc seq) + 2 (content type) +',
    '// 4 (rid) + 3 padding bytes = 12 bytes = 3 32-bit words.',
    'const VIDEO_EXTENSION_BYTES = 12;',
    'const VIDEO_EXTENSION_WORDS = VIDEO_EXTENSION_BYTES / 4;',
    'const extensions = [{ id: 5, length: 2, value: 0 }];',
  ].join('\n');
  return out.replace(extAnchor, extConsts);
}

/* 3. AnnexBDispatcher: encrypt the whole Annex B frame, then packetize the NALs. */
const ANNEX_HELPERS = [
  '// 4-byte Annex B start code (the form DAVE and WebRTC use between NAL units).',
  'const ANNEX_B_START = Buffer.from([0x00, 0x00, 0x00, 0x01]);',
  '',
  '// Split an Annex B byte stream into NAL unit payloads (start codes removed).',
  'function splitAnnexB(buffer) {',
  '  const nalus = [];',
  '  let start = -1;',
  '  for (let i = 0; i + 2 < buffer.length; i++) {',
  '    if (buffer[i] === 0 && buffer[i + 1] === 0 && buffer[i + 2] === 1) {',
  '      if (start >= 0) {',
  '        let end = i;',
  '        // the zero before a 4-byte start code is part of that start code',
  '        if (end > start && buffer[end - 1] === 0) end -= 1;',
  '        if (end > start) nalus.push(buffer.subarray(start, end));',
  '      }',
  '      start = i + 3;',
  '      i += 2;',
  '    }',
  '  }',
  '  if (start >= 0 && start < buffer.length) nalus.push(buffer.subarray(start));',
  '  return nalus;',
  '}',
  '',
  '',
].join('\n');

const CODEC_CALLBACK = [
  '  _codecCallback(frame) {',
  '    const nalFunctions = this._nalFunctions;',
  '    const nalus = this._videoNalus(frame);',
  '    for (let index = 0; index < nalus.length; index++) {',
  '      const nalu = nalus[index];',
  '      if (!nalu.length) continue;',
  '      const isLastNal = index === nalus.length - 1;',
  '      if (nalu.length <= this.mtu) {',
  '        // Send as Single NAL Unit Packet.',
  '        this._playChunk(Buffer.concat([this.createPayloadExtension(), nalu]), isLastNal);',
  '      } else {',
  '        const [naluHeader, naluData] = nalFunctions.splitHeader(nalu);',
  '        const dataFragments = this.partitionMtu(naluData);',
  '        // Send as Fragmentation Unit A (FU-A):',
  '        for (let fragmentIndex = 0; fragmentIndex < dataFragments.length; fragmentIndex++) {',
  '          const data = dataFragments[fragmentIndex];',
  '          const isFirstPacket = fragmentIndex === 0;',
  '          const isFinalPacket = fragmentIndex === dataFragments.length - 1;',
  '',
  '          this._playChunk(',
  '            Buffer.concat([',
  '              this.createPayloadExtension(),',
  '              this.makeFragmentationUnitHeader(isFirstPacket, isFinalPacket, naluHeader),',
  '              data,',
  '            ]),',
  '            isLastNal && isFinalPacket,',
  '          );',
  '        }',
  '      }',
  '    }',
  '  }',
  '',
  '  /**',
  '   * Return the NAL units to packetize for one encoded access unit.',
  '   * The access unit arrives as AVCC (4-byte big-endian length before each NAL).',
  '   * With DAVE, the whole frame is encrypted as ONE Annex B frame first; the',
  '   * encrypted frame is then split into NAL units for the RTP packetizer.',
  '   */',
  '  _videoNalus(frame) {',
  '    const nalus = [];',
  '    let offset = 0;',
  '    while (offset + 4 <= frame.length) {',
  '      const size = frame.readUInt32BE(offset);',
  '      offset += 4;',
  '      if (size <= 0 || offset + size > frame.length) break;',
  '      nalus.push(frame.subarray(offset, offset + size));',
  '      offset += size;',
  '    }',
  '    const connection = this.player?.voiceConnection;',
  '    const daveSession = connection?.daveSession;',
  '    if (!daveSession || typeof daveSession.encryptVideo !== \'function\') return nalus;',
  '    const annexB = Buffer.concat(nalus.flatMap(nalu => [ANNEX_B_START, nalu]));',
  '    const encrypted = daveSession.encryptVideo(annexB, connection.videoCodec);',
  '    // Not ready / protocol 0: encryptVideo returns the input unchanged.',
  '    if (!encrypted || encrypted === annexB) return nalus;',
  '    return splitAnnexB(encrypted);',
  '  }',
].join('\n');

/** Replace the method starting at `signature` (brace-matched to its closing brace). */
function replaceMethod(text, signature, newMethod, label) {
  const start = text.indexOf(signature);
  if (start === -1) throw new Error(`[patch-video] ${label} method not found`);
  let depth = 0;
  let end = -1;
  for (let i = text.indexOf('{', start); i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end === -1) throw new Error(`[patch-video] ${label} method end not found`);
  return text.slice(0, start) + newMethod + text.slice(end);
}

patchFile(
  annexBDispatcher,
  text => {
    let out = text;
    if (!out.includes('function splitAnnexB(')) {
      const anchor = 'class AnnexBDispatcher extends VideoDispatcher {';
      if (!out.includes(anchor)) throw new Error('[patch-video] AnnexBDispatcher class anchor not found');
      out = out.replace(anchor, `${ANNEX_HELPERS}${anchor}`);
    }
    const hasNew = out.includes('_videoNalus(frame)') && out.includes('return splitAnnexB(encrypted);');
    if (!hasNew) {
      out = replaceMethod(out, '  _codecCallback(frame) {', CODEC_CALLBACK, 'AnnexBDispatcher._codecCallback');
    }
    return out;
  },
  'AnnexBDispatcher.js',
);

/* 4. H264NalSplitter: keep emulation-prevention bytes so NAL units stay valid. */
patchFile(
  nalSplitter,
  text => {
    const anchor = [
      '  removeEpbs(frame, unitType) {',
      '    return unitType === H264NalUnitTypes.SPS || unitType === H264NalUnitTypes.SEI ? this.rbsp(frame) : frame;',
      '  }',
    ].join('\n');
    if (!text.includes(anchor)) return text;
    const replacement = [
      '  removeEpbs(frame) {',
      '    // Keep the emulation-prevention bytes: RTP carries the NAL unit as it',
      '    // comes from the encoder (EBSP). Removing them can create fake start',
      '    // codes, which breaks Annex B scanning (DAVE frame encryption).',
      '    return frame;',
      '  }',
    ].join('\n');
    return text.replace(anchor, replacement);
  },
  'AnnexBNalSplitter.js',
);

/* 5. VoiceConnection: announce the camera on the gateway (op 4 self_video). */
patchFile(
  connection,
  text => {
    let out = text;
    if (!out.includes('_gatewaySelfVideo')) {
      const anchor = '    this.videoStatus = value;\n    if (!value) {';
      if (!out.includes(anchor)) throw new Error('[patch-video] VoiceConnection.setVideoStatus anchor not found');
      const insert = [
        '    this.videoStatus = value;',
        '    // Tell the main gateway the camera is on or off (op 4 self_video).',
        '    // Without this update other members never see the camera video.',
        '    if (this._gatewaySelfVideo !== value) {',
        '      this._gatewaySelfVideo = value;',
        '      try {',
        '        this.sendVoiceStateUpdate({ self_video: value })?.catch?.(() => {});',
        '      } catch {}',
        '    }',
        '    if (!value) {',
      ].join('\n');
      out = out.replace(anchor, insert);
    }
    // Stream parameters that match the fake camera video (640x360, 30 fps).
    out = out.replace(
      '                max_framerate: 60,\n                max_resolution: {\n                  type: \'source\',\n                  width: 0,\n                  height: 0,\n                },',
      '                max_framerate: 30,\n                max_resolution: {\n                  type: \'fixed\',\n                  width: 640,\n                  height: 360,\n                },',
    );
    return out;
  },
  'VoiceConnection.js',
);
