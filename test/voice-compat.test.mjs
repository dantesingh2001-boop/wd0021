// Voice compatibility regression tests: Discord now sends voice endpoints with
// a port ("host:2087") and requires the DAVE (E2EE) protocol on voice identify.
// Both fixes live in discord.js-selfbot-youtsuho-v13 + @snazzah/davey; these
// tests fail if the dependency is downgraded or the port is stripped again.
import test from 'node:test';
import assert from 'node:assert/strict';

import VoiceConnection from 'discord.js-selfbot-youtsuho-v13/src/client/voice/VoiceConnection.js';
import DAVESession from 'discord.js-selfbot-youtsuho-v13/src/client/voice/util/DAVESession.js';
import VoiceWebSocket from 'discord.js-selfbot-youtsuho-v13/src/client/voice/networking/VoiceWebSocket.js';
import BaseDispatcher from 'discord.js-selfbot-youtsuho-v13/src/client/voice/dispatcher/BaseDispatcher.js';
import AnnexBDispatcher from 'discord.js-selfbot-youtsuho-v13/src/client/voice/dispatcher/AnnexBDispatcher.js';

const { H264Dispatcher } = AnnexBDispatcher;

test('voice endpoint keeps its port (Discord voice close 4006 regression)', () => {
  const fake = Object.create(VoiceConnection.prototype);
  fake.authentication = {};
  fake.status = 2; // VoiceStatus.AUTHENTICATING
  fake.emit = () => {};
  fake.authenticateFailed = reason => {
    throw new Error(`authenticateFailed: ${reason}`);
  };
  fake.checkAuthenticated = () => {};
  fake.reconnect = () => {};
  fake.setTokenAndEndpoint('token123', 'c-bom09-5961ba5e.discord.media:2087');
  assert.equal(fake.authentication.token, 'token123');
  assert.equal(fake.authentication.endpoint, 'c-bom09-5961ba5e.discord.media:2087');
});

test('voice identify advertises DAVE protocol version 1 (close 4017 regression)', () => {
  const max = DAVESession.getMaxProtocolVersion();
  assert.ok(max >= 1, `DAVE protocol version is ${max}; @snazzah/davey native binding may be missing`);
  const source = VoiceWebSocket.prototype.sendIdentify.toString();
  assert.match(source, /max_dave_protocol_version/);
  assert.match(source, /getMaxProtocolVersion/);
});

test('DAVE encryptVideo uses MediaType.VIDEO and the codec', () => {
  const source = DAVESession.prototype.encryptVideo.toString();
  assert.match(source, /encrypt\(1|MediaType\.VIDEO/);
  assert.match(source, /codecs\[codec\]/);
});

test('video is not DAVE-encrypted per RTP packet', () => {
  const source = BaseDispatcher.prototype._createPacket.toString();
  assert.doesNotMatch(source, /encryptVideo/);
  assert.match(source, /getTypeDispatcher\(\) !== 'video'/);
});

test('fake camera video: whole Annex B frame is DAVE-encrypted before packetization', () => {
  const sent = [];
  let daveInput = null;
  const dave = {
    encryptVideo(frame, codec) {
      daveInput = { frame: Buffer.from(frame), codec };
      const out = Buffer.from(frame);
      out[out.length - 1] ^= 0xff; // stand-in for ciphertext
      return out;
    },
  };
  const player = { voiceConnection: { daveSession: dave, videoCodec: 'H264' } };
  const dispatcher = new H264Dispatcher(player, 12, {}, 30);
  dispatcher._playChunk = (chunk, last) => sent.push({ chunk: Buffer.from(chunk), last });

  // AVCC access unit: one 4-byte length prefixed IDR NAL unit.
  const nalu = Buffer.from([0x65, 0x11, 0x22, 0x33]);
  const frame = Buffer.concat([Buffer.from([0, 0, 0, 4]), nalu]);
  dispatcher._codecCallback(frame);

  assert.ok(daveInput, 'DAVE encryptVideo was called');
  assert.deepEqual([...daveInput.frame], [0, 0, 0, 1, 0x65, 0x11, 0x22, 0x33], 'input is Annex B');
  assert.equal(daveInput.codec, 'H264');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].last, true, 'marker bit on the last packet');
  // Payload = 12-byte header extension elements + encrypted NAL unit.
  assert.deepEqual([...sent[0].chunk.subarray(0, 12)], [
    0x51, 0x00, 0x01, // id 5, transport-wide sequence 1
    0x70, 0x00, // id 7, video content type 0 (camera)
    0xb2, 0x31, 0x30, 0x30, // id 11, RTP stream id "100"
    0x00, 0x00, 0x00, // padding to 32 bits
  ]);
  assert.deepEqual([...sent[0].chunk.subarray(12)], [0x65, 0x11, 0x22, 0x33 ^ 0xff]);
});

test('fake camera video: packets are sent unencrypted when DAVE is not ready', () => {
  const sent = [];
  const dave = { encryptVideo: frame => frame };
  const player = { voiceConnection: { daveSession: dave, videoCodec: 'H264' } };
  const dispatcher = new H264Dispatcher(player, 12, {}, 30);
  dispatcher._playChunk = chunk => sent.push(Buffer.from(chunk));

  const nalu = Buffer.from([0x65, 0x11, 0x22, 0x33]);
  dispatcher._codecCallback(Buffer.concat([Buffer.from([0, 0, 0, 4]), nalu]));

  assert.equal(sent.length, 1);
  assert.deepEqual([...sent[0].subarray(12)], [...nalu]);
});

test('video RTP header carries a valid one-byte extension preamble', () => {
  const dispatcher = new H264Dispatcher({ voiceConnection: {} }, 12, {}, 30);
  assert.deepEqual([...dispatcher.createHeaderExtension()], [0xbe, 0xde, 0x00, 0x03], '3 words of elements');
});

test('turning the camera on sends self_video: true to the gateway', () => {
  const source = VoiceConnection.prototype.setVideoStatus.toString();
  assert.match(source, /sendVoiceStateUpdate\(\{ self_video: value \}\)/);
});
