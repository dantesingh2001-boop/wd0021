import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8123;
const base = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-api-'));

const waitFor = async (fn, label, timeout = 20000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(`timeout: ${label}`);
};

const request = async (method, url, body) => {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
};

let server;
let accountId;

test('WD0021 HTTP API', async t => {
  server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), WD0021_MOCK: '1', WD0021_QR_MOCK: '1', WD0021_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', chunk => (serverLog += chunk));
  server.stderr.on('data', chunk => (serverLog += chunk));

  await waitFor(async () => (await request('GET', '/health')).data.ok, 'server start');
  t.after(async () => {
    server.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await t.test('panel files are served', async () => {
    for (const file of ['/', '/style.css', '/app.js', '/assets/bg1.webp', '/assets/bg2.webp', '/assets/hud-bg.jpg', '/assets/hud-banner.jpg', '/assets/hud-emblem.png']) {
      const res = await fetch(base + file);
      assert.equal(res.status, 200, file);
    }
    const html = await (await fetch(base + '/')).text();
    assert.match(html, /WD0021/);
    assert.match(html, /id="cmdForm"/);
    assert.match(html, /id="accList"/);

    const packed = await fetch(base + '/app.js', { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(packed.headers.get('content-encoding'), 'gzip');
    assert.match(packed.headers.get('cache-control'), /max-age/);
  });

  await t.test('health reports lite runtime facts', async () => {
    const body = await (await fetch(base + '/health')).json();
    assert.equal(body.ok, true);
    assert.equal(typeof body.memoryMB, 'number');
    assert.equal(body.packaged, false);
  });

  await t.test('state starts empty', async () => {
    const { data } = await request('GET', '/api/state');
    assert.deepEqual(data.accounts, []);
    assert.ok(data.sounds.length >= 8);
    assert.equal(data.settings.prefix, '!wd');
    assert.equal(typeof data.runtime.memoryMB, 'number');
    assert.equal(data.runtime.node, process.versions.node);
  });

  await t.test('add account, then it logs in', async () => {
    const res = await request('POST', '/api/accounts', { name: 'api main', token: 'mock-token-api', autoLogin: true });
    assert.equal(res.status, 200);
    accountId = res.data.account.id;
    assert.equal(res.data.account.name, 'api main');
    await waitFor(async () => (await request('GET', '/api/state')).data.accounts[0].status === 'online', 'online');
    const { data } = await request('GET', '/api/state');
    assert.equal(data.accounts[0].user.username, 'wd0021_demo');
  });

  await t.test('websocket sends live state', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const payload = await new Promise((resolve, reject) => {
      socket.once('message', raw => resolve(JSON.parse(raw.toString())));
      socket.once('error', reject);
      setTimeout(() => reject(new Error('no ws message')), 4000);
    });
    assert.equal(payload.type, 'state');
    assert.equal(payload.payload.accounts.length, 1);
    socket.close();
  });

  await t.test('voice channel list comes from the account', async () => {
    const { data } = await request('GET', `/api/accounts/${accountId}/channels`);
    assert.equal(data.channels.length, 2);
    assert.deepEqual(data.channels.map(c => c.name).sort(), ['Gaming', 'Lounge']);
  });

  await t.test('join, sound, stop, play again and leave through actions', async () => {
    const join = await request('POST', `/api/accounts/${accountId}/action`, { type: 'join', channelId: 'Lounge' });
    assert.equal(join.status, 200);
    assert.equal(join.data.channel, 'Lounge');

    const sound = await request('POST', `/api/accounts/${accountId}/action`, { type: 'sound', name: 'airhorn' });
    assert.equal(sound.data.sound, 'airhorn');

    let state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].voice.channelName, 'Lounge');
    assert.equal(state.accounts[0].voice.playing, 'airhorn');

    const stop = await request('POST', `/api/accounts/${accountId}/action`, { type: 'stop' });
    assert.equal(stop.data.ok, true);
    state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].voice.playing, false);
    assert.equal(state.accounts[0].voice.channelName, 'Lounge', 'stop keeps the voice connection');

    const again = await request('POST', `/api/accounts/${accountId}/action`, { type: 'sound', name: 'ding' });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(again.data.sound, 'ding');
    state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].voice.channelName, 'Lounge');
    assert.equal(state.accounts[0].voice.playing, 'ding');

    const stopAgain = await request('POST', `/api/accounts/${accountId}/action`, { type: 'stop' });
    assert.equal(stopAgain.data.ok, true);

    const leave = await request('POST', `/api/accounts/${accountId}/action`, { type: 'leave' });
    assert.equal(leave.data.ok, true);
    state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].voice, null);
  });

  await t.test('removed text features are rejected and no messages are sent', async () => {
    const say = await request('POST', `/api/accounts/${accountId}/action`, { type: 'say', text: 'api hello' });
    assert.equal(say.status, 400);
    assert.match(say.data.error, /Unknown action/);

    const sayCommand = await request('POST', '/api/command', { command: 'say api hello', target: accountId });
    assert.equal(sayCommand.data.ok, false);
    assert.match(sayCommand.data.results[0].message, /Unknown command/);

    for (const url of ['/api/spam/all', '/api/spam/all/stop']) {
      const res = await request('POST', url, { channelId: '300000000000000002', text: 'x' });
      assert.equal(res.status, 404, `${url} must be removed`);
    }

    const state = (await request('GET', '/api/state')).data;
    assert.equal('spam' in state.accounts[0], false);
  });

  await t.test('mute, unmute and move a voice connection', async () => {
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'join', channelId: 'Lounge' });
    const mute = await request('POST', `/api/accounts/${accountId}/action`, { type: 'mute' });
    assert.equal(mute.data.muted, true);
    let state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].voice.selfMuted, true);

    const unmute = await request('POST', `/api/accounts/${accountId}/action`, { type: 'unmute' });
    assert.equal(unmute.data.muted, false);

    const move = await request('POST', `/api/accounts/${accountId}/action`, { type: 'join', channelId: 'Gaming' });
    assert.equal(move.data.moved, true);
    state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].voice.channelName, 'Gaming');
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'leave' });
  });

  await t.test('mute without voice returns an error', async () => {
    const res = await request('POST', `/api/accounts/${accountId}/action`, { type: 'mute' });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /Not in a voice channel/);
  });

  await t.test('chat command move and mute go through the parser', async () => {
    const res = await request('POST', '/api/command', { command: 'move', target: accountId });
    assert.equal(res.data.ok, false);
    assert.match(res.data.results[0].message, /move <voice channel>/);
  });

  await t.test('bad voice channel returns a 400 and a message', async () => {
    const res = await request('POST', `/api/accounts/${accountId}/action`, { type: 'join', channelId: 'missing' });
    assert.equal(res.status, 400);
    assert.match(res.data.error, /not found/i);
  });

  await t.test('panel command runs for all accounts', async () => {
    const res = await request('POST', '/api/command', { command: 'status', target: 'all' });
    assert.equal(res.status, 200);
    assert.ok(res.data.ok, JSON.stringify(res.data));
    assert.equal(res.data.results.length, 1);
    assert.equal(res.data.results[0].message.status, 'online');
    assert.equal(res.data.results[0].message.name, 'api main');
  });

  await t.test('unknown command is reported', async () => {
    const res = await request('POST', '/api/command', { command: 'dance', target: accountId });
    assert.equal(res.data.ok, false);
    assert.match(res.data.results[0].message, /Unknown command/);
  });

  await t.test('settings save and load', async () => {
    const patch = await request('PATCH', '/api/settings', {
      prefix: '!vibe',
      owners: ['111', '222'],
      controlChannelId: '300000000000000001',
      background: 2,
      volume: 0.5,
    });
    assert.equal(patch.data.prefix, '!vibe');
    assert.deepEqual(patch.data.owners, ['111', '222']);
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.settings.background, 2);
    assert.equal(state.settings.volume, 0.5);
  });

  await t.test('owner friend, invite and HUD settings save', async () => {
    const patch = await request('PATCH', '/api/settings', {
      background: 3,
      autoFriendOwner: false,
      ownerFriendId: ' 123-456-789 ',
      autoJoinInvites: ['discord.gg/one', ' https://discord.com/invite/two ', ''],
    });
    assert.equal(patch.data.background, 3);
    assert.equal(patch.data.autoFriendOwner, false);
    assert.equal(patch.data.ownerFriendId, '123456789');
    assert.deepEqual(patch.data.autoJoinInvites, ['discord.gg/one', 'https://discord.com/invite/two']);
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.settings.background, 3);
    assert.equal(state.settings.ownerFriendId, '123456789');
    assert.deepEqual(state.settings.autoJoinInvites, ['discord.gg/one', 'https://discord.com/invite/two']);
  });

  await t.test('friend owner and server invite actions work over HTTP', async () => {
    await request('PATCH', '/api/settings', { ownerFriendId: '888888888888888888' });
    const friend = await request('POST', `/api/accounts/${accountId}/action`, { type: 'friend-owner' });
    assert.equal(friend.status, 200);
    assert.equal(friend.data.ok, true);
    assert.equal(friend.data.status, 'sent');
    assert.equal(friend.data.target, '888888888888888888');
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].friendOwner.status, 'sent');

    const joined = await request('POST', `/api/accounts/${accountId}/action`, {
      type: 'join-server',
      invite: 'https://discord.gg/apiinvite',
    });
    assert.equal(joined.status, 200);
    assert.equal(joined.data.ok, true);
    assert.equal(joined.data.code, 'apiinvite');
    assert.equal(joined.data.guild, 'Joined apiinvite');

    const bad = await request('POST', '/api/join/all', { invite: '' });
    assert.equal(bad.status, 400);
    const all = await request('POST', '/api/join/all', { invite: 'discord.gg/sharedapi' });
    assert.equal(all.status, 200);
    assert.equal(all.data.ok, true);
    assert.equal(all.data.joined, 1);
    assert.match(all.data.results[0].guild, /Joined sharedapi/);
  });

  await t.test('profile endpoint updates display name, bio, pronouns, colour and avatar', async () => {
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=';
    const res = await request('POST', `/api/accounts/${accountId}/profile`, {
      displayName: 'API Boss',
      bio: 'api bio',
      pronouns: 'she/her',
      accentColor: '#ff8a3d',
      avatar: tinyPng,
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.deepEqual(res.data.applied, ['displayName', 'bio', 'pronouns', 'accentColor', 'avatar']);
    assert.equal(res.data.profile.displayName, 'API Boss');
    assert.equal(res.data.profile.bio, 'api bio');
    assert.equal(res.data.profile.accentColor, '#ff8a3d');
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].user.displayName, 'API Boss');
    assert.equal(state.accounts[0].user.bio, 'api bio');
    assert.equal(state.accounts[0].user.pronouns, 'she/her');
    assert.equal(state.accounts[0].user.accentColor, '#ff8a3d');

    const viaAction = await request('POST', `/api/accounts/${accountId}/action`, {
      type: 'profile',
      patch: { bio: 'bio from action', displayName: 'API Boss 2' },
    });
    assert.equal(viaAction.status, 200);
    assert.equal(viaAction.data.ok, true);
    assert.equal(viaAction.data.profile.bio, 'bio from action');

    const bad = await request('POST', `/api/accounts/${accountId}/profile`, { bio: 'x'.repeat(191) });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /190 characters/);
    const badImage = await request('POST', `/api/accounts/${accountId}/profile`, {
      avatar: 'data:text/plain;base64,aGk=',
    });
    assert.equal(badImage.status, 400);
    assert.match(badImage.data.error, /PNG/);
  });

  await t.test('account tag and note save through the API', async () => {
    const res = await request('PATCH', `/api/accounts/${accountId}`, { tag: 'crew', note: 'api private note' });
    assert.equal(res.data.account.tag, 'crew');
    assert.equal(res.data.account.note, 'api private note');
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].tag, 'crew');
    assert.equal(state.accounts[0].note, 'api private note');
  });

  await t.test('presence endpoint updates one account and all online accounts', async () => {
    const one = await request('POST', `/api/accounts/${accountId}/presence`, {
      status: 'dnd',
      activityType: 'playing',
      activityText: 'API Game',
    });
    assert.equal(one.status, 200);
    assert.equal(one.data.presence.status, 'dnd');
    assert.equal(one.data.presence.activityType, 'playing');
    let state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].presence.activityText, 'API Game');

    const all = await request('POST', '/api/presence/all', {
      status: 'idle',
      activityType: 'watching',
      activityText: 'API Panel',
    });
    assert.equal(all.status, 200);
    assert.equal(all.data.applied, 1);
    state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].presence.status, 'idle');

    const badStatus = await request('POST', `/api/accounts/${accountId}/presence`, { status: 'bogus' });
    assert.equal(badStatus.status, 400);
    const badActivity = await request('POST', `/api/accounts/${accountId}/presence`, {
      activityType: 'playing', activityText: '',
    });
    assert.equal(badActivity.status, 400);
    await request('POST', `/api/accounts/${accountId}/presence`, { status: 'online', activityType: '', activityText: '' });
  });

  await t.test('playlist API saves, plays on one/all online, and deletes', async () => {
    const save = await request('POST', '/api/playlists', { name: 'API Set', items: ['airhorn', 'ding', 'airhorn'] });
    assert.equal(save.status, 200);
    assert.deepEqual(save.data.playlist.items, ['airhorn', 'ding']);
    const id = save.data.playlist.id;
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.playlists.length, 1);
    assert.equal(state.playlists[0].name, 'API Set');

    await request('POST', `/api/accounts/${accountId}/action`, { type: 'join', channelId: 'Lounge' });
    const play = await request('POST', `/api/accounts/${accountId}/action`, { type: 'playlist-play', playlistId: id });
    assert.equal(play.status, 200);
    assert.equal(play.data.playing, 'airhorn');
    assert.deepEqual(play.data.queue.items, ['airhorn', 'ding']);
    const all = await request('POST', `/api/playlists/${id}/play-all`, {});
    assert.equal(all.status, 200);
    assert.equal(all.data.started, 1);
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'stop' });
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'leave' });

    const bad = await request('POST', '/api/playlists', { name: '', items: [] });
    assert.equal(bad.status, 400);
    const del = await request('DELETE', `/api/playlists/${id}`);
    assert.equal(del.status, 200);
    assert.equal((await request('GET', '/api/state')).data.playlists.length, 0);
  });

  await t.test('volume, auto-join and loop settings save', async () => {
    const res = await request('PATCH', `/api/accounts/${accountId}`, { volume: 0.4, autoJoin: true });
    assert.equal(res.data.account.volume, 0.4);
    assert.equal(res.data.account.autoJoin, true);

    await request('POST', `/api/accounts/${accountId}/action`, { type: 'join', channelId: 'Lounge' });
    const play = await request('POST', `/api/accounts/${accountId}/action`, { type: 'sound', name: 'ding', loop: true });
    assert.equal(play.data.loop, true);
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].lastVoice.channelName, 'Lounge');
    assert.equal(state.accounts[0].volume, 0.4);
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'stop' });
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'leave' });
  });

  await t.test('rename account', async () => {
    const res = await request('PATCH', `/api/accounts/${accountId}`, { name: 'renamed' });
    assert.equal(res.data.account.name, 'renamed');
  });

  await t.test('upload and delete a sound', async () => {
    const name = `test-sound-${Date.now()}`;
    const up = await request('POST', '/api/sounds', {
      name,
      data: 'data:audio/wav;base64,' + Buffer.from('fake wav bytes').toString('base64'),
    });
    assert.equal(up.status, 200);
    let sounds = (await request('GET', '/api/sounds')).data.sounds;
    assert.ok(sounds.some(s => s.name === name));
    const del = await request('DELETE', `/api/sounds/${encodeURIComponent(name)}`);
    assert.equal(del.data.ok, true);
    sounds = (await request('GET', '/api/sounds')).data.sounds;
    assert.ok(!sounds.some(s => s.name === name));
  });

  await t.test('a big sound uploads as a raw file, and an oversized one answers JSON', async () => {
    const name = `big-${Date.now()}`;
    const big = Buffer.alloc(5 * 1024 * 1024, 1);
    const res = await fetch(`${base}/api/sounds?name=${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/mpeg' },
      body: big,
    });
    assert.equal(res.status, 200, 'a 5 MB sound must upload');
    const saved = await res.json();
    assert.equal(saved.name, name);
    const listed = (await request('GET', '/api/sounds')).data.sounds;
    const entry = listed.find(s => s.name === name);
    assert.ok(entry, 'the 5 MB sound must be listed');
    assert.equal(entry.bytes, big.length, 'the whole file must arrive');

    const huge = Buffer.alloc(27 * 1024 * 1024, 1);
    const tooBig = await fetch(`${base}/api/sounds?name=${name}-huge`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/mpeg' },
      body: huge,
    });
    assert.equal(tooBig.status, 413);
    const answer = await tooBig.json().catch(() => ({}));
    assert.match(String(answer.error || ''), /too big/i, 'the panel needs a readable error');

    await request('DELETE', `/api/sounds/${encodeURIComponent(name)}`);
  });

  await t.test('an uploaded ogg keeps its own extension', async () => {
    const name = `tone-${Date.now()}`;
    const ogg = fs.readFileSync(path.join(root, 'test', 'fixtures', 'tone.ogg'));
    const res = await fetch(`${base}/api/sounds?name=${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/ogg' },
      body: ogg,
    });
    assert.equal(res.status, 200);
    const listed = (await request('GET', '/api/sounds')).data.sounds;
    const entry = listed.find(s => s.name === name);
    assert.ok(entry, 'the ogg sound must be listed');
    assert.equal(entry.file, `${name}.ogg`);
    await request('DELETE', `/api/sounds/${encodeURIComponent(name)}`);
  });

  await t.test('your own sound plays with the play command', async () => {
    const name = `mine-${Date.now()}`;
    await request('POST', '/api/sounds', {
      name,
      data: 'data:audio/wav;base64,' + Buffer.from('fake wav bytes').toString('base64'),
    });
    const set = await request('PATCH', '/api/settings', { customSound: name });
    assert.equal(set.data.customSound, name);

    const noVoice = await request('POST', '/api/command', { command: 'play', target: accountId });
    assert.equal(noVoice.data.ok, false);
    assert.match(noVoice.data.results[0].message, /voice/i);

    await request('POST', `/api/accounts/${accountId}/action`, { type: 'join', channelId: 'Lounge' });
    const play = await request('POST', '/api/command', { command: 'play', target: accountId });
    assert.equal(play.data.ok, true);
    assert.equal(play.data.results[0].message, name);

    const loop = await request('POST', '/api/command', { command: 'play loop', target: accountId });
    assert.equal(loop.data.results[0].message, `${name} (loop)`);

    await request('POST', `/api/accounts/${accountId}/action`, { type: 'stop' });
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'leave' });
    await request('DELETE', `/api/sounds/${encodeURIComponent(name)}`);
    const after = (await request('GET', '/api/settings')).data;
    assert.equal(after.customSound, '', 'the play sound must clear when its file is deleted');
  });

  await t.test('logout then login again', async () => {
    await request('POST', `/api/accounts/${accountId}/logout`);
    let state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].status, 'offline');
    await request('POST', `/api/accounts/${accountId}/login`);
    await waitFor(async () => (await request('GET', '/api/state')).data.accounts[0].status === 'online', 'relogin');
    state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].status, 'online');
  });

  await t.test('accounts survive a server restart and stay encrypted', async () => {
    const raw = fs.readFileSync(path.join(dataDir, 'accounts.json'), 'utf8');
    assert.ok(!raw.includes('mock-token-api'), 'token stays encrypted on disk');
    server.kill();
    await new Promise(r => server.once('exit', r));
    server = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: { ...process.env, PORT: String(PORT), WD0021_MOCK: '1', WD0021_QR_MOCK: '1', WD0021_DATA_DIR: dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitFor(async () => (await request('GET', '/health')).data.ok, 'restart');
    await waitFor(async () => (await request('GET', '/api/state')).data.accounts[0]?.status === 'online', 'auto login');
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts[0].name, 'renamed');
    assert.equal(state.settings.prefix, '!vibe');
  });

  await t.test('a QR code login adds the account by itself', async () => {
    const started = await request('POST', '/api/qr/start', { name: '' });
    assert.equal(started.status, 200);
    assert.ok(started.data.id, 'no session id');
    assert.match(started.data.url, /^https:\/\/discord\.com\/ra\//);

    const svg = await fetch(`${base}/api/qr/${started.data.id}/qr.svg`);
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-type'), /svg/);
    assert.match(await svg.text(), /<svg/);

    let view;
    await waitFor(async () => {
      view = (await request('GET', `/api/qr/${started.data.id}`)).data;
      return view.status === 'done';
    }, 'qr login to finish');
    assert.ok(view.accountId, 'no account was created');

    const state = (await request('GET', '/api/state')).data;
    const account = state.accounts.find(a => a.id === view.accountId);
    assert.ok(account, 'account missing from state');
    assert.equal(account.autoLogin, true);
    assert.equal(account.name, 'qr user');
    await waitFor(async () => {
      const now = (await request('GET', '/api/state')).data;
      return now.accounts.find(a => a.id === view.accountId)?.status === 'online';
    }, 'QR account to log in');

    await request('DELETE', `/api/accounts/${view.accountId}`);
    const afterDelete = (await request('GET', '/api/state')).data.accounts;
    assert.ok(!afterDelete.some(a => a.id === view.accountId), 'QR account still saved');
  });

  await t.test('an unknown QR session reports an error and a cancelled one adds nothing', async () => {
    const missing = await request('GET', '/api/qr/not-a-session');
    assert.equal(missing.status, 400);

    const before = (await request('GET', '/api/state')).data.accounts.length;
    const started = await request('POST', '/api/qr/start', {});
    const cancelled = await request('DELETE', `/api/qr/${started.data.id}`);
    assert.equal(cancelled.data.ok, true);
    const view = (await request('GET', `/api/qr/${started.data.id}`)).data;
    assert.equal(view.status, 'cancelled');

    // Give the unfinished session time to (not) add an account.
    await new Promise(r => setTimeout(r, 900));
    const after = (await request('GET', '/api/state')).data.accounts.length;
    assert.equal(after, before);
  });

  await t.test('a QR login that needs a captcha waits for the answer', async () => {
    const port = PORT + 1;
    const captchaData = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-cap-'));
    const second = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        WD0021_MOCK: '1',
        WD0021_QR_MOCK: '1',
        WD0021_QR_MOCK_CAPTCHA: '1',
        WD0021_DATA_DIR: captchaData,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const call = async (method, url, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    };
    try {
      await waitFor(async () => (await call('GET', '/health')).data.ok, 'captcha server start');
      const started = await call('POST', '/api/qr/start', {});
      const id = started.data.id;

      await waitFor(async () => (await call('GET', `/api/qr/${id}`)).data.status === 'captcha', 'captcha status');
      const view = (await call('GET', `/api/qr/${id}`)).data;
      assert.equal(view.captcha.sitekey, 'mock-sitekey');
      assert.equal(view.captcha.rqtoken, undefined, 'the rq token must stay on the server');
      assert.equal((await call('GET', '/api/state')).data.accounts.length, 0);

      const empty = await call('POST', `/api/qr/${id}/captcha`, { key: '' });
      assert.equal(empty.status, 400);

      const answered = await call('POST', `/api/qr/${id}/captcha`, { key: 'an-answer' });
      assert.equal(answered.status, 200);
      await waitFor(async () => (await call('GET', '/api/state')).data.accounts.length === 1, 'account after captcha');
      const account = (await call('GET', '/api/state')).data.accounts[0];
      assert.equal(account.name, 'qr user');
      await waitFor(async () => (await call('GET', `/api/qr/${id}`)).data.status === 'done', 'captcha session done');
    } finally {
      second.kill();
      fs.rmSync(captchaData, { recursive: true, force: true });
    }
  });

  await t.test('Equalizer APO config import applies bands, preamp and can be undone', async () => {
    const NL = String.fromCharCode(10);
    const text = [
      'Preamp: -6 dB',
      'Filter 1: ON PK Fc 180 Hz Gain 5 dB Q 1.4',
      'Filter 2: ON HS Fc 9000 Hz Gain 3 dB Q 0.7',
      'GraphicEQ: 60 2; 400 -1.5; 3000 4',
      'VSTPlugin: Library "C:/Plugins/skip.dll"',
    ].join(NL);
    const res = await request('POST', '/api/elite/apo', { name: 'test.txt', text });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.ok, true);
    assert.equal(res.data.bands, 5);
    assert.equal(res.data.preampDb, -6);
    assert.equal(res.data.stats.skipped, 1);
    const state = (await request('GET', '/api/state')).data;
    const elite = state.settings.elite;
    assert.equal(elite.eqOn, true);
    assert.equal(elite.preampDb, -6);
    assert.equal(elite.eqBands.length, 5);
    assert.match(elite.eqPreset, /^APO/);
    assert.match(elite.eqPreset, /test\.txt$/);
    assert.ok(elite.eqBands.some(b => b.freq === 180 && b.gain === 5 && b.type === 'peaking'));
    assert.ok(elite.eqBands.some(b => b.type === 'highshelf' && b.gain === 3));
    // preamp boosts are allowed too, up to the clamp
    const boosted = await request('POST', '/api/elite/apo', {
      name: 'boost.txt',
      text: ['Preamp: 12 dB', 'Filter 1: ON PK Fc 3000 Hz Gain 12 dB Q 1.2'].join(NL),
    });
    assert.equal(boosted.data.preampDb, 12);
    assert.equal(boosted.data.bands, 1);
    const bElite = (await request('GET', '/api/state')).data.settings.elite;
    assert.equal(bElite.preampDb, 12);
    assert.equal(bElite.eqBands[0].gain, 12);
    const undo = await request('POST', '/api/elite/undo', {});
    assert.equal(undo.data.elite.preampDb, -6);
    assert.match(undo.data.elite.eqPreset, /test\.txt$/);
    // reject an empty import without touching the current settings
    const empty = await request('POST', '/api/elite/apo', { text: '   ' });
    assert.equal(empty.status, 400);
    await request('POST', '/api/settings', { elite: { reset: true } });
  });

  await t.test('WebSocket live mic accepts PCM frames and streams into voice', async () => {
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'join', channelId: 'Lounge' });
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    try {
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      const nextMic = () =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('mic ack timeout')), 4000);
          const onMessage = raw => {
            let msg;
            try {
              msg = JSON.parse(String(raw));
            } catch {
              return;
            }
            if (msg.type !== 'mic') return;
            clearTimeout(timer);
            ws.off('message', onMessage);
            resolve(msg.payload);
          };
          ws.on('message', onMessage);
        });
      ws.send(JSON.stringify({ type: 'mic-start', accountId }));
      const started = await nextMic();
      assert.equal(started.ok, true, JSON.stringify(started));
      const block = Buffer.alloc(480 * 4);
      for (let i = 0; i < 480; i++) {
        const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 18000);
        block.writeInt16LE(v, i * 4);
        block.writeInt16LE(v, i * 4 + 2);
      }
      for (let i = 0; i < 20; i++) ws.send(block);
      await waitFor(async () => {
        const state = (await request('GET', '/api/state')).data;
        return state.accounts[0]?.liveMic === true;
      }, 'live mic state');
      await waitFor(async () => {
        const state = (await request('GET', '/api/state')).data;
        return state.accounts[0]?.meter != null;
      }, 'live mic meter');
      ws.send(JSON.stringify({ type: 'mic-stop', accountId }));
      const stopped = await nextMic();
      assert.equal(stopped.stopped, true);
      await waitFor(async () => {
        const state = (await request('GET', '/api/state')).data;
        return state.accounts[0]?.liveMic === false;
      }, 'live mic stopped state');
    } finally {
      ws.close();
      await request('POST', `/api/accounts/${accountId}/action`, { type: 'stop' });
    }
  });

  await t.test('play on all bots at once, stop all, and play again after stop', async () => {
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'join', channelId: 'Lounge' });

    const camera = await request('POST', '/api/camera/all', { on: true });
    assert.equal(camera.status, 200, JSON.stringify(camera.data));
    assert.equal(camera.data.ok, true, JSON.stringify(camera.data));
    assert.equal(camera.data.started, 1);
    let cameraState = (await request('GET', '/api/state')).data;
    assert.equal(cameraState.accounts[0].voice.camera, true);
    const cameraOff = await request('POST', '/api/camera/all', { on: false });
    assert.equal(cameraOff.status, 200, JSON.stringify(cameraOff.data));
    assert.equal(cameraOff.data.stopped, 1);
    cameraState = (await request('GET', '/api/state')).data;
    assert.equal(Boolean(cameraState.accounts[0].voice.camera), false);

    const played = await request('POST', '/api/play-all', { name: 'ding' });
    assert.equal(played.status, 200, JSON.stringify(played.data));
    assert.equal(played.data.ok, true);
    assert.equal(played.data.started, 1);
    assert.equal(played.data.sound, 'ding');
    await waitFor(async () => {
      const state = (await request('GET', '/api/state')).data;
      return state.accounts[0]?.voice?.playing === 'ding';
    }, 'play-all starts on the account');
    // queue item after stop-all must still play
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'queue-add', name: 'boom' });
    const stopped = await request('POST', '/api/stop-all', {});
    assert.equal(stopped.status, 200, JSON.stringify(stopped.data));
    assert.equal(stopped.data.ok, true);
    assert.equal(stopped.data.stopped, 1);
    const afterStop = await request('POST', `/api/accounts/${accountId}/action`, { type: 'queue-play', index: 0 });
    assert.equal(afterStop.status, 200, JSON.stringify(afterStop.data));
    assert.equal(afterStop.data.ok, true);
    const allAgain = await request('POST', '/api/play-all', { name: 'boom' });
    assert.equal(allAgain.status, 200, JSON.stringify(allAgain.data));
    assert.equal(allAgain.data.started, 1);
    await request('POST', '/api/stop-all', {});
    // not in voice: play-all says why instead of crashing
    await request('POST', `/api/accounts/${accountId}/action`, { type: 'leave' });
    const noVoice = await request('POST', '/api/play-all', { name: 'boom' });
    assert.equal(noVoice.status, 400);
    assert.match(noVoice.data.error, /voice channel/i);
  });

  await t.test('delete removes the account', async () => {
    const res = await request('DELETE', `/api/accounts/${accountId}`);
    assert.equal(res.data.ok, true);
    const state = (await request('GET', '/api/state')).data;
    assert.equal(state.accounts.length, 0);
  });

  await t.test('server log has no stack traces', () => {
    assert.ok(!/\bat .*\.js:\d+/.test(serverLog), serverLog);
  });
});
