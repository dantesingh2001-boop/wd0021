import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.WD0021_MOCK = '1';
process.env.WD0021_RECONNECT_MS = '60';
process.env.WD0021_AUTOJOIN_MS = '60';
process.env.WD0021_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-manager-'));

const { Manager, listSounds, findSound, findFfmpeg } = await import('../src/manager.js');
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

test('WD0021 manager (mock Discord client)', async t => {
  const manager = new Manager();
  let account;
  let client;

  await t.test('account is saved and loaded again', () => {
    account = manager.addAccount({ name: 'main', token: 'mock-token-1', autoLogin: true });
    assert.equal(manager.accounts.size, 1);
    const reloaded = new Manager();
    assert.equal(reloaded.accounts.size, 1);
    assert.equal(reloaded.accounts.get(account.id).name, 'main');
    assert.equal(reloaded.accounts.get(account.id).token, 'mock-token-1');
    const shown = manager.publicAccount(manager.accounts.get(account.id));
    assert.notEqual(shown.token, 'mock-token-1');
    assert.ok(!shown.token.includes('token-1'));
    assert.equal(shown.hasToken, true);
  });

  await t.test('tokens are encrypted on disk', () => {
    const file = path.join(process.env.WD0021_DATA_DIR, 'accounts.json');
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes('mock-token-1'), 'token is not in plain text');
    assert.match(raw, /"token": "v1:/);
    assert.ok(fs.existsSync(path.join(process.env.WD0021_DATA_DIR, 'secret.key')));
    assert.equal(new Manager().accounts.get(account.id).token, 'mock-token-1');
  });

  await t.test('login turns the account online', async () => {
    await manager.start(account.id);
    await waitFor(() => manager.accounts.get(account.id).status === 'online', 'online');
    const live = manager.accounts.get(account.id);
    client = live.client;
    assert.equal(live.user.username, 'wd0021_demo');
    assert.equal(live.guilds, 1);
    assert.ok(client.__mock);
  });

  await t.test('text sending actions are removed and never write to channels', async () => {
    const general = client.__mock.channels.general;
    const chat = client.__mock.channels.chat;
    const beforeGeneral = general.messages.length;
    const beforeChat = chat.messages.length;

    await assert.rejects(
      () => manager.act(account.id, { type: 'say', text: 'hello from wd0021' }),
      /Unknown action/,
    );
    await assert.rejects(
      () => manager.act(account.id, { type: 'spam', channelId: chat.id, text: 'spam line' }),
      /Unknown action/,
    );
    await assert.rejects(() => manager.act(account.id, { type: 'stop-spam' }), /Unknown action/);
    for (const method of ['startSpam', 'stopSpam', 'spamAll', 'stopSpamAll']) {
      assert.equal(manager[method], undefined, `${method} must not exist`);
    }

    const command = await executeCommand(manager, [account.id], 'say hello', { source: 'panel' });
    assert.equal(command.ok, false);
    assert.match(command.results[0].message, /Unknown command/);

    assert.equal(general.messages.length, beforeGeneral, 'no message was sent to general');
    assert.equal(chat.messages.length, beforeChat, 'no message was sent to chat');
    assert.equal('spam' in manager.publicAccount(manager.accounts.get(account.id)), false);
  });

  await t.test('join voice works and voice state is tracked', async () => {
    const result = await manager.act(account.id, { type: 'join', channelId: 'Lounge' });
    assert.equal(result.channel, 'Lounge');
    const live = manager.accounts.get(account.id);
    assert.equal(live.voice.channelName, 'Lounge');
    assert.equal(live.voice.guildName, 'Demo Server');
  });

  await t.test('text actions are rejected while in voice and send nothing', async () => {
    const general = client.__mock.channels.general;
    const before = general.messages.length;
    await assert.rejects(
      () => manager.act(account.id, { type: 'say', text: 'still here' }),
      /Unknown action/,
    );
    assert.equal(general.messages.length, before);
    assert.equal(manager.accounts.get(account.id).voice.channelName, 'Lounge');
  });

  await t.test('sound plays in the voice channel', async () => {
    assert.ok(listSounds().length >= 8);
    assert.ok(findSound('BOOM'));
    const result = await manager.act(account.id, { type: 'sound', name: 'boom' });
    assert.equal(result.sound, 'boom');
    const connection = client.voice.connection;
    assert.equal(connection.played[0], 'pcm');
    assert.equal(connection.lastType, 'converted');
    assert.equal(manager.accounts.get(account.id).voice.playing, 'boom');
    assert.equal(manager.accounts.get(account.id).client.guilds.cache.size, 1);
  });

  await t.test('stop audio destroys the dispatcher that plays', async () => {
    const connection = client.voice.connection;
    const dispatcher = connection.dispatcher;
    assert.equal(dispatcher.destroyed, false);
    const result = await manager.act(account.id, { type: 'stop' });
    assert.equal(result.stopped, true);
    assert.equal(dispatcher.destroyed, true, 'dispatcher destroyed');
    assert.equal(connection.dispatcher, null);
    assert.equal(manager.accounts.get(account.id).voice.playing, false);
  });

  await t.test('play works immediately after stop on the same voice connection', async () => {
    const live = manager.accounts.get(account.id);
    const connection = client.voice.connection;
    const beforeConnections = client.__mock.connections.length;
    const playedBefore = connection.played.length;
    const result = await manager.act(account.id, { type: 'sound', name: 'ding' });
    assert.equal(result.sound, 'ding');
    assert.equal(client.voice.connection, connection, 'reuses the healthy voice connection');
    assert.equal(client.__mock.connections.length, beforeConnections, 'no rejoin');
    assert.equal(live.voice.playing, 'ding');
    const dispatcher = connection.dispatcher;
    assert.ok(dispatcher && !dispatcher.destroyed);
    assert.ok(connection.played.length > playedBefore);
    const stopped = await manager.act(account.id, { type: 'stop' });
    assert.equal(stopped.stopped, true);
    assert.equal(dispatcher.destroyed, true);
    assert.equal(live.voice.playing, false);
    assert.equal(live.playback, null);
    assert.equal(live.voice.channelName, 'Lounge', 'stop does not leave voice');
  });

  await t.test('stop audio says when nothing was playing', async () => {
    const result = await manager.act(account.id, { type: 'stop' });
    assert.equal(result.stopped, false);
  });

  await t.test('live mic streams PCM through the Elite chain into voice', async () => {
    const live = manager.accounts.get(account.id);
    const started = await manager.startLiveMic(account.id);
    assert.equal(started.ok, true);
    assert.equal(manager.publicAccount(live).liveMic, true);
    assert.equal(live.voice.playing, 'Live mic');
    assert.equal(client.voice.connection.lastType, 'converted');
    // 48 kHz stereo s16le: 1 kHz tone, 480 frames per block, 5 blocks.
    const block = Buffer.alloc(480 * 4);
    for (let i = 0; i < 480; i++) {
      const v = Math.round(Math.sin((2 * Math.PI * 1000 * i) / 48000) * 20000);
      block.writeInt16LE(v, i * 4);
      block.writeInt16LE(v, i * 4 + 2);
    }
    for (let i = 0; i < 20; i++) assert.notEqual(manager.pushLiveMic(account.id, block), undefined);
    await waitFor(() => manager.accounts.get(account.id).meter != null, 'live mic meter');
    const stopped = manager.stopLiveMic(account.id);
    assert.equal(stopped.stopped, true);
    assert.equal(manager.publicAccount(live).liveMic, false);
    assert.equal(manager.pushLiveMic(account.id, block), false, 'no frames accepted after stop');
    assert.equal(live.voice.playing, false);
  });

  await t.test('sound and live mic replace each other on the same connection', async () => {
    const live = manager.accounts.get(account.id);
    const connection = client.voice.connection;
    const beforeConnections = client.__mock.connections.length;
    assert.equal((await manager.startLiveMic(account.id)).ok, true);
    const liveDispatcher = connection.dispatcher;
    const sound = await manager.act(account.id, { type: 'sound', name: 'ding' });
    assert.equal(sound.sound, 'ding');
    assert.equal(liveDispatcher.destroyed, true, 'live mic dispatcher stopped');
    assert.equal(manager.publicAccount(live).liveMic, false);
    assert.equal(live.voice.playing, 'ding');
    assert.equal(client.voice.connection, connection);
    const soundDispatcher = connection.dispatcher;
    const again = await manager.startLiveMic(account.id);
    assert.equal(again.ok, true);
    assert.equal(soundDispatcher.destroyed, true, 'sound dispatcher stopped');
    assert.equal(manager.publicAccount(live).liveMic, true);
    assert.equal(live.voice.playing, 'Live mic');
    assert.equal(client.voice.connection, connection);
    const stopped = manager.stopLiveMic(account.id);
    assert.equal(stopped.stopped, true);
    assert.equal(connection.dispatcher, null);
    assert.equal(live.voice.playing, false);
    assert.equal(client.__mock.connections.length, beforeConnections, 'no rejoin');
  });

  await t.test('live mic requires a voice connection', async () => {
    await manager.act(account.id, { type: 'leave' });
    await assert.rejects(() => manager.startLiveMic(account.id), /Join a voice channel/);
    await manager.act(account.id, { type: 'join', channelId: 'Lounge' });
  });

  await t.test('sound re-joins when the voice connection dropped', async () => {
    const live = manager.accounts.get(account.id);
    const old = client.voice.connection;
    old.status = 4; // VoiceStatus.DISCONNECTED: the connection is closed, the account is not in voice
    live.voice = { ...live.voice, channelId: old.channel.id, channelName: old.channel.name };
    const result = await manager.act(account.id, { type: 'sound', name: 'boom' });
    assert.equal(result.ok, true);
    const fresh = client.voice.connection;
    assert.notEqual(fresh, old, 'joined again with a new connection');
    assert.equal(fresh.played[0], 'pcm');
    assert.equal(live.voice.channelName, 'Lounge');
  });

  await t.test('sound re-joins when the voice socket is closed but status still says connected', async () => {
    const live = manager.accounts.get(account.id);
    const old = client.voice.connection;
    // This is what happens after Discord drops the voice socket while idle:
    // status stays CONNECTED, but audio written to the dead socket is lost.
    old.sockets = { ws: { ws: { readyState: 3 }, serverDaveVersion: 1, daveSession: null } };
    live.voice = { ...live.voice, channelId: old.channel.id, channelName: old.channel.name };
    const before = client.__mock.connections.length;
    const result = await manager.act(account.id, { type: 'sound', name: 'boom' });
    assert.equal(result.ok, true);
    const fresh = client.voice.connection;
    assert.notEqual(fresh, old, 'stale connection was replaced');
    assert.equal(client.__mock.connections.length, before + 1);
    assert.equal(fresh.played[0], 'pcm');
  });

  await t.test('sound joins when the account is in voice but our connection is missing', async () => {
    const live = manager.accounts.get(account.id);
    // Simulate joining the channel from the Discord app: the guild member is in voice,
    // but this process has no voice connection yet.
    client.voice.connection = null;
    live.connection = null;
    live.voice = {
      channelId: '300000000000000003',
      channelName: 'Lounge',
      guildId: '200000000000000001',
      guildName: 'Demo Server',
      playing: false,
      selfMuted: false,
    };
    const before = client.__mock.connections.length;
    // A real client has ws.broadcast; a leave must be sent before our own join so
    // Discord gives this session a fresh voice server update.
    let left = null;
    client.ws = {
      broadcast: async msg => {
        if (msg?.op === 4 && msg.d?.channel_id === null) {
          left = msg;
          const me = client.__mock.channels.guildA.members.cache.get(client.user.id);
          if (me) me.voice.channel = null;
        }
      },
    };
    const result = await manager.act(account.id, { type: 'sound', name: 'boom' });
    delete client.ws;
    assert.equal(result.ok, true);
    assert.ok(left, 'sent a leave voice state update before joining');
    assert.ok(client.__mock.connections.length > before, 'a fresh connection was made');
    assert.equal(client.voice.connection.played[0], 'pcm');
  });

  await t.test('join retries after a voice timeout', async () => {
    await manager.act(account.id, { type: 'leave' });
    const original = client.voice.joinChannel;
    let calls = 0;
    client.voice.joinChannel = function joinOnceFails(channel, config) {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error('Connection not established within 15 seconds.'));
      return original.call(this, channel, config);
    };
    try {
      const result = await manager.act(account.id, { type: 'join', channelId: 'Lounge' });
      assert.equal(result.channel, 'Lounge');
      assert.equal(calls, 2, 'joined again after the first timeout');
      assert.equal(manager.accounts.get(account.id).voice.channelName, 'Lounge');
    } finally {
      client.voice.joinChannel = original;
    }
  });

  await t.test('mute and unmute send a voice state update', async () => {
    await manager.act(account.id, { type: 'mute' });
    assert.equal(client.__mock.muted, true);
    assert.equal(manager.accounts.get(account.id).voice.selfMuted, true);
    await manager.act(account.id, { type: 'unmute' });
    assert.equal(client.__mock.muted, false);
    assert.equal(manager.accounts.get(account.id).voice.selfMuted, false);
  });

  await t.test('a looping sound plays again when it ends', async () => {
    const live = manager.accounts.get(account.id);
    await manager.act(account.id, { type: 'sound', name: 'ding', loop: true });
    assert.equal(live.loop.name, 'ding');
    const before = live.connection.played.length;
    live.connection.dispatcher.emit('finish');
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.ok(live.connection.played.length > before, 'sound started again');
    await manager.act(account.id, { type: 'stop' });
    assert.equal(live.loop, null);
    const after = live.connection.played.length;
    live.connection.dispatcher?.emit?.('finish');
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(live.connection.played.length, after, 'stopped sound does not restart');
  });

  await t.test('account volume is used for playback', async () => {
    manager.updateAccount(account.id, { volume: 0.35 });
    await manager.act(account.id, { type: 'sound', name: 'ding' });
    assert.equal(client.__mock.volume, 0.35);
  });

  await t.test('stop destroys the dispatcher', async () => {
    await manager.act(account.id, { type: 'sound', name: 'ding' });
    await manager.act(account.id, { type: 'stop' });
    assert.equal(manager.accounts.get(account.id).voice.playing, false);
  });

  await t.test('play on all auto-joins online accounts and plays together after stop', async () => {
    const main = manager.accounts.get(account.id);
    const second = manager.addAccount({ name: 'crowd', token: 'mock-token-crowd', autoLogin: false });
    const offline = manager.addAccount({ name: 'sleeping', token: 'mock-token-sleeping', autoLogin: false });
    await manager.start(second.id);
    await waitFor(() => manager.accounts.get(second.id).status === 'online', 'crowd online');
    const extra = manager.accounts.get(second.id);
    const mainConnection = client.voice.connection;
    const mainConnections = client.__mock.connections.length;
    const extraConnections = extra.client.__mock.connections.length;
    try {
      const first = await manager.playOnAll('ding');
      assert.equal(first.ok, true);
      assert.equal(first.sound, 'ding');
      assert.equal(first.started, 2);
      assert.deepEqual(first.results.map(r => r.name).sort(), ['crowd', 'main']);
      assert.ok(first.results.every(r => r.ok));
      assert.equal(extra.voice.channelName, 'Lounge', 'second account was auto-joined');
      const extraConnection = extra.client.voice.connection;
      assert.ok(extraConnection);
      assert.notEqual(extraConnection, mainConnection);
      assert.equal(client.voice.connection, mainConnection, 'main account stayed on its connection');
      assert.equal(main.voice.playing, 'ding');
      assert.equal(extra.voice.playing, 'ding');
      assert.equal(main.connection.lastType, 'converted');
      assert.equal(extra.connection.lastType, 'converted');
      assert.equal(client.__mock.connections.length, mainConnections, 'main account did not rejoin');
      assert.equal(extra.client.__mock.connections.length, extraConnections + 1, 'only the second account joined');
      assert.equal(offline.voice, null);
      const mainDispatcher = mainConnection.dispatcher;
      const extraDispatcher = extraConnection.dispatcher;
      assert.ok(mainDispatcher && extraDispatcher);

      const stopped = manager.stopAllAudio();
      assert.equal(stopped.stopped, 2);
      assert.equal(mainDispatcher.destroyed, true);
      assert.equal(extraDispatcher.destroyed, true);
      assert.equal(main.voice.playing, false);
      assert.equal(extra.voice.playing, false);

      const again = await manager.playOnAll('boom');
      assert.equal(again.started, 2);
      assert.equal(client.voice.connection, mainConnection, 'play again after stop does not rejoin');
      assert.equal(extra.client.voice.connection, extraConnection, 'second account did not rejoin');
      assert.equal(client.__mock.connections.length, mainConnections);
      assert.equal(extra.client.__mock.connections.length, extraConnections + 1);
      assert.equal(main.voice.playing, 'boom');
      assert.equal(extra.voice.playing, 'boom');
      assert.ok(mainConnection.dispatcher && !mainConnection.dispatcher.destroyed);
      assert.ok(extraConnection.dispatcher && !extraConnection.dispatcher.destroyed);
      manager.stopAllAudio();
      assert.equal(main.voice.channelName, 'Lounge');
      assert.equal(extra.voice.channelName, 'Lounge');
    } finally {
      await manager.removeAccount(second.id).catch(() => {});
      await manager.removeAccount(offline.id).catch(() => {});
    }
    assert.equal(manager.accounts.size, 1);
  });

  await t.test('queue survives stop-all, auto-advances, and clears when done', async () => {
    const live = manager.accounts.get(account.id);
    await manager.act(account.id, { type: 'queue-clear' });
    await manager.act(account.id, { type: 'queue-add', name: 'boom' });
    await manager.act(account.id, { type: 'queue-add', name: 'ding' });
    const connection = client.voice.connection;
    const beforeConnections = client.__mock.connections.length;

    await manager.act(account.id, { type: 'queue-play', index: 0 });
    assert.deepEqual(manager.publicAccount(live).queue.items, ['boom', 'ding']);
    assert.equal(manager.publicAccount(live).queue.active, true);
    assert.equal(live.voice.playing, 'boom');

    const direct = await manager.act(account.id, { type: 'sound', name: 'ding' });
    assert.equal(direct.sound, 'ding');
    assert.equal(manager.publicAccount(live).queue.active, false, 'direct sound releases the queue');

    const stopped = manager.stopAllAudio();
    assert.equal(stopped.stopped, 1);
    assert.equal(live.voice.playing, false);
    const afterStop = manager.publicAccount(live).queue;
    assert.deepEqual(afterStop.items, ['boom', 'ding'], 'queue items survive stop-all');
    assert.equal(afterStop.active, false);

    await manager.act(account.id, { type: 'queue-play', index: 0 });
    assert.equal(live.voice.playing, 'boom');
    const first = connection.dispatcher;
    first.emit('finish');
    await waitFor(() => live.voice.playing === 'ding', 'queue auto-advances to ding');
    assert.equal(manager.publicAccount(live).queue.index, 1);
    assert.equal(manager.publicAccount(live).queue.active, true);
    const second = connection.dispatcher;
    assert.notEqual(second, first);
    assert.equal(first.destroyed, true);
    second.emit('finish');
    await waitFor(() => manager.publicAccount(live).queue.active === false, 'queue finishes');
    assert.equal(live.voice.playing, false);
    assert.equal(live.playback, null);
    assert.equal(manager.publicAccount(live).queue.index, 1);
    assert.equal(connection.dispatcher, null);
    assert.equal(client.voice.connection, connection);
    assert.equal(client.__mock.connections.length, beforeConnections, 'queue never rejoined voice');
    await manager.act(account.id, { type: 'queue-clear' });
  });

  await t.test('fake camera resolves ffmpeg, starts, restarts on finish and stops', async () => {
    const live = manager.accounts.get(account.id);
    const connection = client.voice.connection;
    const ffmpeg = findFfmpeg();
    assert.ok(ffmpeg && fs.existsSync(ffmpeg), 'ffmpeg binary resolved');
    assert.equal(process.env.FFMPEG_BIN, ffmpeg);
    assert.equal(process.env.FFMPEG_PATH, ffmpeg);
    const beforeVideos = client.__mock.videos.length;

    const on = await manager.cameraAll(true);
    assert.equal(on.ok, true, JSON.stringify(on));
    assert.equal(on.started, 1);
    const file = path.join(process.env.WD0021_DATA_DIR, 'fake-camera.mp4');
    assert.ok(fs.existsSync(file) && fs.statSync(file).size > 1000, 'fake camera video built');
    assert.equal(client.__mock.videos.length, beforeVideos + 1);
    assert.equal(client.__mock.videos.at(-1).file, file);
    assert.equal(live.voice.camera, true);
    const first = connection.videoDispatcher;
    assert.ok(first && !first.destroyed);

    first.emit('finish');
    await waitFor(() => connection.videoDispatcher && connection.videoDispatcher !== first, 'camera restarts');
    assert.equal(client.__mock.videos.length, beforeVideos + 2);
    assert.equal(first.destroyed, true);
    assert.equal(live.voice.camera, true);
    const second = connection.videoDispatcher;

    const off = await manager.cameraAll(false);
    assert.equal(off.ok, true);
    assert.equal(off.stopped, 1);
    assert.equal(second.destroyed, true);
    assert.equal(connection.videoDispatcher, null);
    assert.equal(live.videoDispatcher, null);
    assert.equal(live.voice.camera, false);
    assert.equal(client.voice.connection, connection, 'camera stops without leaving voice');
  });

  await t.test('leave disconnects from voice', async () => {
    await manager.act(account.id, { type: 'leave' });
    assert.equal(manager.accounts.get(account.id).voice, null);
    assert.equal(client.voice.connection, null);
  });

  await t.test('play on all needs at least one account in voice', async () => {
    await assert.rejects(() => manager.playOnAll('boom'), /voice channel/i);
  });

  await t.test('sound without voice fails with a clear error', async () => {
    await assert.rejects(() => manager.act(account.id, { type: 'sound', name: 'boom' }), /Join a voice channel first/);
  });

  await t.test('join by channel id and by wrong name behave correctly', async () => {
    const result = await manager.act(account.id, { type: 'join', channelId: '300000000000000004' });
    assert.equal(result.channel, 'Gaming');
    assert.equal(result.moved, false);
    const moved = await manager.act(account.id, { type: 'join', channelId: 'Lounge' });
    assert.equal(moved.moved, true);
    assert.match(manager.logs.at(-1).text, /Moved to/);
    await assert.rejects(() => manager.act(account.id, { type: 'join', channelId: 'nope' }), /not found/);
    await manager.act(account.id, { type: 'leave' });
  });

  await t.test('move command requires a channel name', async () => {
    const result = await executeCommand(manager, [account.id], 'move', { source: 'panel' });
    assert.equal(result.ok, false);
    assert.match(result.results[0].message, /move <voice channel>/);
  });

  await t.test('chat mute and unmute commands work', async () => {
    client.__mock.message({ content: '!wd join Gaming' });
    await waitFor(() => manager.accounts.get(account.id).voice?.channelName === 'Gaming', 'join for mute');
    client.__mock.message({ content: '!wd mute' });
    await waitFor(() => manager.accounts.get(account.id).voice?.selfMuted === true, 'muted');
    client.__mock.message({ content: '!wd unmute' });
    await waitFor(() => manager.accounts.get(account.id).voice?.selfMuted === false, 'unmuted');
    client.__mock.message({ content: '!wd leave' });
    await waitFor(() => manager.accounts.get(account.id).voice === null, 'leave after mute');
  });

  await t.test('chat commands react on the message and never post text', async () => {
    const channel = client.__mock.channels.general;
    const beforeMessages = channel.messages.length;
    const beforeReactions = client.__mock.reactions.length;
    const msg = client.__mock.message({ content: '!wd status' });
    await waitFor(() => msg.reactions.length === 1, 'status reaction');
    assert.equal(msg.reactions[0], '✅');
    assert.equal(channel.messages.length, beforeMessages, 'no message posted');
    assert.equal(client.__mock.reactions.length, beforeReactions + 1);
    assert.equal(channel.messages.some(m => m.content.includes('main')), false);
  });

  await t.test('chat join + sound + leave react and control voice', async () => {
    const join = client.__mock.message({ content: '!wd join Gaming' });
    await waitFor(() => manager.accounts.get(account.id).voice?.channelName === 'Gaming', 'chat join');
    await waitFor(() => join.reactions.includes('✅'), 'join reaction');
    const sound = client.__mock.message({ content: '!wd sound ding' });
    await waitFor(() => client.voice.connection?.played.includes('pcm'), 'chat sound');
    await waitFor(() => sound.reactions.includes('✅'), 'sound reaction');
    const leave = client.__mock.message({ content: '!wd leave' });
    await waitFor(() => manager.accounts.get(account.id).voice === null, 'chat leave');
    await waitFor(() => leave.reactions.includes('✅'), 'leave reaction');
  });

  await t.test('chat errors react with a cross and write nothing', async () => {
    const channel = client.__mock.channels.general;
    const before = channel.messages.length;
    const msg = client.__mock.message({ content: '!wd nonsense' });
    await waitFor(() => msg.reactions.length === 1, 'error reaction');
    assert.equal(msg.reactions[0], '❌');
    assert.equal(channel.messages.length, before);
  });

  await t.test('strangers cannot run commands', async () => {
    const channel = client.__mock.channels.general;
    const before = channel.messages.length;
    const beforeReactions = client.__mock.reactions.length;
    const msg = client.__mock.message({ content: '!wd sound boom', author: { id: '999999', bot: false } });
    await new Promise(r => setTimeout(r, 150));
    assert.equal(msg.reactions.length, 0);
    assert.equal(client.__mock.reactions.length, beforeReactions);
    assert.equal(channel.messages.length, before);
  });

  await t.test('owner id allows commands from another user', async () => {
    manager.settings.owners = ['555555'];
    const channel = client.__mock.channels.general;
    const before = channel.messages.length;
    const msg = client.__mock.message({ content: '!wd status', author: { id: '555555', bot: false } });
    await waitFor(() => msg.reactions.includes('✅'), 'owner command');
    assert.equal(channel.messages.length, before);
  });

  await t.test('panel command runs for all accounts', async () => {
    const second = manager.addAccount({ name: 'second', token: 'mock-token-2', autoLogin: false });
    await manager.start(second.id);
    await waitFor(() => manager.accounts.get(second.id).status === 'online', 'second online');
    const channel = client.__mock.channels.general;
    const before = channel.messages.length;
    const result = await executeCommand(manager, 'all', 'status', { source: 'panel' });
    assert.ok(result.ok, JSON.stringify(result.results));
    assert.equal(result.results.length, 2);
    assert.ok(result.results.every(r => r.ok && r.message.status === 'online'));
    assert.equal(channel.messages.length, before);
    await manager.stop(second.id);
    await manager.removeAccount(second.id);
    assert.equal(manager.accounts.size, 1);
  });

  await t.test('bad token shows an error and does not crash', async () => {
    const bad = manager.addAccount({ name: 'bad one', token: 'bad-token', autoLogin: false });
    await manager.start(bad.id);
    const live = manager.accounts.get(bad.id);
    assert.equal(live.status, 'error');
    assert.match(live.error, /invalid token/i);
    await manager.removeAccount(bad.id);
  });

  await t.test('settings persist', () => {
    manager.settings = {
      ...manager.settings,
      prefix: '!vibe',
      volume: 0.6,
      autoFriendOwner: true,
      ownerFriendId: '123456789012345678',
      autoJoinInvites: ['discord.gg/keepme'],
    };
    store.saveSettings(manager.settings);
    const fresh = store.loadSettings();
    assert.equal(fresh.prefix, '!vibe');
    assert.equal(fresh.volume, 0.6);
    assert.equal(fresh.autoFriendOwner, true);
    assert.equal(fresh.ownerFriendId, '123456789012345678');
    assert.deepEqual(fresh.autoJoinInvites, ['discord.gg/keepme']);
    // Put the friend settings back to quiet defaults before the restart tests.
    manager.settings = { ...manager.settings, autoFriendOwner: false, ownerFriendId: '', autoJoinInvites: [] };
    store.saveSettings(manager.settings);
  });

  await t.test('auto friend request goes to the owner on login and never duplicates', async () => {
    manager.settings = {
      ...manager.settings,
      owners: [],
      ownerFriendId: '555555555555555555',
      autoFriendOwner: true,
    };
    await manager.stop(account.id);
    await manager.start(account.id);
    await waitFor(() => manager.accounts.get(account.id).status === 'online', 'online for friend');
    const fresh = manager.accounts.get(account.id).client;
    await waitFor(() => fresh.__mock.friendRequests.length === 1, 'owner friend request', 5000);
    assert.equal(fresh.__mock.friendRequests[0].targetId, '555555555555555555');
    assert.equal(fresh.__mock.friendRequests[0].data.confirm_stranger_request, undefined);
    const shown = manager.publicAccount(manager.accounts.get(account.id));
    assert.equal(shown.friendOwner.status, 'sent');
    assert.equal(shown.friendOwner.target, '555555555555555555');
    const repeat = await manager.act(account.id, { type: 'friend-owner' });
    assert.equal(repeat.ok, true);
    assert.equal(repeat.status, 'pending-outgoing');
    assert.equal(fresh.__mock.friendRequests.length, 1);
  });

  await t.test('owner fallback uses the first owners id and accepts incoming requests', async () => {
    manager.settings = {
      ...manager.settings,
      owners: ['777777777777777777'],
      ownerFriendId: '',
    };
    const live = manager.accounts.get(account.id);
    assert.equal(manager.ownerFriendTarget(), '777777777777777777');
    live.client.relationships.cache.set('777777777777777777', 3);
    const result = await manager.act(account.id, { type: 'friend-owner' });
    assert.equal(result.status, 'accepted');
    assert.equal(result.target, '777777777777777777');
    assert.equal(live.client.__mock.friendRequests.at(-1).data.confirm_stranger_request, true);
    assert.equal(live.client.__mock.friendRequests.length, 2);
  });

  await t.test('auto-join server invites on login joins each invite once', async () => {
    manager.settings = {
      ...manager.settings,
      autoFriendOwner: false,
      autoJoinInvites: ['https://discord.gg/abc123', 'https://discord.com/invite/def456'],
    };
    await manager.stop(account.id);
    await manager.start(account.id);
    await waitFor(() => manager.accounts.get(account.id).status === 'online', 'online for invites');
    const fresh = manager.accounts.get(account.id).client;
    await waitFor(() => fresh.__mock.joinedInvites.length >= 2, 'auto server invites', 5000);
    assert.deepEqual(fresh.__mock.joinedInvites.map(i => i.code), ['abc123', 'def456']);
    assert.equal(fresh.__mock.joinedInvites[0].options.bypassOnboarding, true);
    assert.equal(manager.accounts.get(account.id).guilds, 3);
    // Joining the same invite again is idempotent on the client side.
    const again = await manager.act(account.id, { type: 'join-server', invite: 'discord.gg/abc123' });
    assert.equal(again.ok, true);
    assert.equal(again.guild, 'Joined abc123');
    assert.equal(fresh.__mock.joinedInvites.length, 2);
  });

  await t.test('joinServerAll joins every online account and reports failures', async () => {
    manager.settings = { ...manager.settings, autoJoinInvites: [] };
    const second = manager.addAccount({ name: 'second', token: 'mock-token-2', autoLogin: false });
    await manager.start(second.id);
    await waitFor(() => manager.accounts.get(second.id).status === 'online', 'second online');
    const beforeA = manager.accounts.get(account.id).guilds;
    const beforeB = manager.accounts.get(second.id).guilds;
    const result = await manager.joinServerAll('https://discord.gg/shared99');
    assert.equal(result.ok, true);
    assert.equal(result.code, 'shared99');
    assert.equal(result.joined, 2);
    assert.equal(manager.accounts.get(account.id).guilds, beforeA + 1);
    assert.equal(manager.accounts.get(second.id).guilds, beforeB + 1);
    await manager.removeAccount(second.id);
  });

  await t.test('profile edit updates display name, bio, pronouns, accent, avatar and banner', async () => {
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=';
    const result = await manager.act(account.id, {
      type: 'profile',
      patch: {
        displayName: 'WD Boss',
        bio: 'Voice console owner',
        pronouns: 'they/them',
        accentColor: '#33D6F2',
        avatar: tinyPng,
        banner: tinyPng,
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.applied, ['displayName', 'bio', 'pronouns', 'accentColor', 'avatar', 'banner']);
    assert.equal(result.profile.displayName, 'WD Boss');
    assert.equal(result.profile.bio, 'Voice console owner');
    assert.equal(result.profile.pronouns, 'they/them');
    assert.equal(result.profile.accentColor, '#33d6f2');
    assert.match(result.profile.avatar, /^data:image\/png;base64,/);
    const live = manager.accounts.get(account.id);
    assert.equal(live.user.displayName, 'WD Boss');
    assert.equal(live.user.bio, 'Voice console owner');
    assert.equal(live.user.pronouns, 'they/them');
    assert.equal(live.user.accentColor, '#33d6f2');
    const methods = live.client.__mock.profileEdits.map(edit => edit.method);
    assert.deepEqual(methods.slice(-6), [
      'setGlobalName', 'setAboutMe', 'setPronouns', 'setAccentColor', 'setAvatar', 'setBanner',
    ]);
  });

  await t.test('profile username change needs a password and partial failures are reported', async () => {
    await assert.rejects(
      () => manager.act(account.id, { type: 'profile', patch: { username: 'new_name' } }),
      /password is required/i,
    );
    const live = manager.accounts.get(account.id);
    const originalBanner = live.client.user.setBanner;
    live.client.user.setBanner = async () => { throw new Error('Nitro required'); };
    const partial = await manager.act(account.id, {
      type: 'profile',
      patch: { displayName: 'Still Boss', bio: 'new bio', banner: null },
    });
    assert.equal(partial.ok, false);
    assert.deepEqual(partial.applied, ['displayName', 'bio']);
    assert.equal(partial.errors.banner, 'Nitro required');
    live.client.user.setBanner = originalBanner;
    assert.equal(live.user.displayName, 'Still Boss');
    assert.equal(live.user.bio, 'new bio');
  });

  await t.test('profile username change with password and clearing fields works', async () => {
    const result = await manager.act(account.id, {
      type: 'profile',
      patch: {
        username: 'boss_renamed',
        password: 'secret-password',
        displayName: '',
        bio: '',
        pronouns: '',
        accentColor: null,
        avatar: null,
        banner: null,
      },
    });
    assert.equal(result.ok, true);
    const live = manager.accounts.get(account.id);
    assert.equal(live.user.username, 'boss_renamed');
    assert.equal(live.user.displayName, '');
    assert.equal(live.user.bio, '');
    assert.equal(live.user.pronouns, '');
    assert.equal(live.user.accentColor, '');
    assert.equal(live.user.avatar, null);
    assert.equal(live.user.banner, null);
    const edits = live.client.__mock.profileEdits;
    assert.equal(edits.findLast(e => e.method === 'setUsername').value, 'boss_renamed');
    assert.equal(edits.findLast(e => e.method === 'setAvatar').value, null);
    assert.equal(edits.findLast(e => e.method === 'setBanner').value, null);
  });

  await t.test('profile validation rejects bad input before calling Discord', async () => {
    const live = manager.accounts.get(account.id);
    const callsBefore = live.client.__mock.profileEdits.length;
    await assert.rejects(
      () => manager.updateProfile(live, { displayName: 'x'.repeat(33) }),
      /32 characters/,
    );
    await assert.rejects(
      () => manager.updateProfile(live, { bio: 'x'.repeat(191) }),
      /190 characters/,
    );
    await assert.rejects(
      () => manager.updateProfile(live, { pronouns: 'x'.repeat(41) }),
      /40 characters/,
    );
    await assert.rejects(
      () => manager.updateProfile(live, { accentColor: 'red' }),
      /hex colour/,
    );
    await assert.rejects(
      () => manager.updateProfile(live, { avatar: 'data:text/plain;base64,aGk=' }),
      /PNG/,
    );
    await assert.rejects(
      () => manager.updateProfile(live, {
        avatar: `data:image/png;base64,${Buffer.alloc(8 * 1024 * 1024 + 2).toString('base64')}`,
      }),
      /8 MB/,
    );
    await assert.rejects(
      () => manager.updateProfile(live, { username: 'Bad Name', password: 'x' }),
      /lowercase/,
    );
    await assert.rejects(() => manager.updateProfile(live, {}), /Nothing to update/);
    assert.equal(live.client.__mock.profileEdits.length, callsBefore);
  });

  await t.test('account tags and private notes save and reload', () => {
    const updated = manager.updateAccount(account.id, { tag: 'main crew', note: 'line one\nline two' });
    assert.equal(updated.tag, 'main crew');
    assert.equal(updated.note, 'line one\nline two');
    const reloaded = new Manager().accounts.get(account.id);
    assert.equal(reloaded.tag, 'main crew');
    assert.equal(reloaded.note, 'line one\nline two');
    const cleared = manager.updateAccount(account.id, { tag: '', note: '' });
    assert.equal(cleared.tag, '');
    assert.equal(cleared.note, '');
  });

  await t.test('presence updates status and activity for one account and all online', async () => {
    const live = manager.accounts.get(account.id);
    const res = await manager.act(account.id, {
      type: 'presence',
      patch: { status: 'dnd', activityType: 'playing', activityText: 'MIC UP' },
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.presence, { status: 'dnd', activityType: 'playing', activityText: 'MIC UP' });
    const payload = live.client.__mock.presences.at(-1);
    assert.equal(payload.status, 'dnd');
    assert.equal(payload.activities[0].name, 'MIC UP');
    assert.equal(payload.activities[0].type, 0);
    assert.equal(new Manager().accounts.get(account.id).presence.status, 'dnd');

    await assert.rejects(
      () => manager.updatePresence(live, { status: 'sleeping' }),
      /Status must be/,
    );
    await assert.rejects(
      () => manager.updatePresence(live, { activityType: 'playing', activityText: '' }),
      /Activity text is required/,
    );
    await assert.rejects(
      () => manager.updatePresence(live, { activityType: 'dancing', activityText: 'x' }),
      /Activity type/,
    );
    await assert.rejects(
      () => manager.updatePresence(live, { activityText: 'x'.repeat(129) }),
      /128 characters/,
    );

    const second = manager.addAccount({ name: 'presence two', token: 'mock-token-presence', autoLogin: false });
    await manager.start(second.id);
    await waitFor(() => manager.accounts.get(second.id).status === 'online', 'second online for presence');
    const all = await manager.updatePresenceAll({ status: 'idle', activityType: 'watching', activityText: 'WD0021' });
    assert.equal(all.ok, true);
    assert.equal(all.applied, 2);
    assert.equal(manager.accounts.get(account.id).presence.status, 'idle');
    assert.equal(manager.accounts.get(second.id).presence.activityText, 'WD0021');

    const cleared = await manager.updatePresence(live, { status: 'online', activityType: '', activityText: '' });
    assert.equal(cleared.presence.activityType, '');
    assert.equal(live.client.__mock.presences.at(-1).activities.length, 0);
    await manager.removeAccount(second.id);
  });

  await t.test('saved playlists create, update, persist, play and delete', async () => {
    const names = listSounds().map(s => s.name);
    assert.ok(names.length >= 2, 'need two sounds for playlists');
    const [first, second] = names;
    const saved = manager.savePlaylist({ name: 'Test Set', items: [first, second, first, 'missing-sound'] });
    assert.equal(saved.ok, true);
    assert.equal(saved.playlist.name, 'Test Set');
    assert.deepEqual(saved.playlist.items, [first, second]);
    assert.equal(new Manager().listPlaylists()[0].name, 'Test Set');
    assert.equal(manager.snapshot().playlists.length, 1);

    const updated = manager.savePlaylist({ id: saved.playlist.id, name: 'Test Set 2', items: [second] });
    assert.equal(updated.playlist.name, 'Test Set 2');
    assert.deepEqual(updated.playlist.items, [second]);
    assert.throws(() => manager.savePlaylist({ name: '', items: [first] }), /name is required/);
    assert.throws(() => manager.savePlaylist({ name: 'x', items: [] }), /at least one sound/);
    assert.throws(() => manager.savePlaylist({ name: 'x', items: ['missing'] }), /at least one sound/);

    await manager.act(account.id, { type: 'join', channelId: 'Lounge' });
    const played = await manager.act(account.id, { type: 'playlist-play', playlistId: saved.playlist.id });
    assert.equal(played.ok, true);
    assert.equal(played.playlist, 'Test Set 2');
    assert.equal(played.playing, second);
    assert.deepEqual(played.queue.items, [second]);
    assert.equal(manager.accounts.get(account.id).voice.playing, second);

    const all = await manager.playPlaylistAll(saved.playlist.id);
    assert.equal(all.ok, true);
    assert.equal(all.started, 1);
    await manager.act(account.id, { type: 'stop' });
    await manager.act(account.id, { type: 'leave' });

    manager.deletePlaylist(saved.playlist.id);
    const pruned = manager.savePlaylist({ name: 'Prune Test', items: [first, second] });
    manager.prunePlaylists(second);
    assert.deepEqual(manager.listPlaylists().find(p => p.id === pruned.playlist.id).items, [first]);
    manager.deletePlaylist(pruned.playlist.id);
    assert.equal(manager.listPlaylists().length, 0);
    assert.throws(() => manager.deletePlaylist('nope'), /Playlist not found/);
  });

  await t.test('auto-join returns to the last channel after a restart', async () => {
    await manager.act(account.id, { type: 'join', channelId: 'Lounge' });
    await manager.updateAccount(account.id, { autoJoin: true });
    await manager.stop(account.id);
    await manager.start(account.id);
    await waitFor(() => manager.accounts.get(account.id).status === 'online', 'online again');
    await waitFor(() => manager.accounts.get(account.id).voice?.channelName === 'Lounge', 'auto joined', 4000);
    await manager.act(account.id, { type: 'leave' });
    manager.updateAccount(account.id, { autoJoin: false });
  });

  await t.test('a dropped connection reconnects by itself', async () => {
    const live = manager.accounts.get(account.id);
    assert.equal(live.status, 'online');
    live.client.emit('disconnect');
    assert.equal(live.status, 'reconnecting');
    await waitFor(() => manager.accounts.get(account.id).status === 'online', 'reconnected', 4000);
    assert.ok(manager.accounts.get(account.id).client);
    assert.match(manager.logs.map(l => l.text).join('\n'), /Retry 1/);
  });

  await t.test('log file records activity', () => {
    const file = path.join(process.env.WD0021_DATA_DIR, 'app.log');
    assert.ok(fs.existsSync(file));
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /Logged in as wd0021_demo/);
  });

  await t.test('logout stops the account', async () => {
    await manager.stop(account.id);
    assert.equal(manager.accounts.get(account.id).status, 'offline');
    await assert.rejects(() => manager.act(account.id, { type: 'status' }), /not online/);
  });

  await t.test('plain text tokens from an older version are encrypted', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-legacy-'));
    const previous = process.env.WD0021_DATA_DIR;
    process.env.WD0021_DATA_DIR = dir;
    fs.writeFileSync(
      path.join(dir, 'accounts.json'),
      JSON.stringify([{ id: 'old', name: 'legacy', token: 'legacy-token-123', autoLogin: false, addedAt: 1 }]),
    );
    const rows = store.loadAccounts();
    assert.equal(rows[0].token, 'legacy-token-123');
    const raw = fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8');
    assert.ok(!raw.includes('legacy-token-123'));
    assert.match(raw, /v1:/);
    process.env.WD0021_DATA_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await t.test('remove account deletes the saved row', async () => {
    await manager.removeAccount(account.id);
    assert.equal(manager.accounts.size, 0);
    assert.equal(new Manager().accounts.size, 0);
  });
});
