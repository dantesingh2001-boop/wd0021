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

test('video packets use DAVE video encryption, not encryptOpus (fake camera regression)', () => {
  const source = BaseDispatcher.prototype._createPacket.toString();
  assert.match(source, /encryptVideo\(/);
  assert.match(DAVESession.prototype.encryptVideo.toString(), /MediaType\.VIDEO|encrypt\(1/);
});
