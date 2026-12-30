// Fake Discord client used by WD0021_MOCK=1 (demo mode) and by the tests.
// It behaves like the small part of discord.js-selfbot-v13 that the panel uses.
import { EventEmitter } from 'node:events';

class Collection extends Map {
  find(fn) {
    for (const [key, value] of this) if (fn(value, key)) return value;
    return undefined;
  }
  filter(fn) {
    const out = new Collection();
    for (const [key, value] of this) if (fn(value, key)) out.set(key, value);
    return out;
  }
}

let seed = 0;
const nextId = prefix => `${prefix}${String(++seed).padStart(6, '0')}`;

function makeChannel({ id, name, type, guild }) {
  const channel = {
    id,
    name,
    type,
    guild,
    joinable: type === 'GUILD_VOICE' || type === 'GUILD_STAGE_VOICE',
    members: new Collection(),
    permissionsFor: () => ({ has: () => true }),
    messages: [],
    async send(text) {
      const message = { id: nextId('msg-'), content: text, channel };
      channel.messages.push(message);
      return message;
    },
  };
  return channel;
}

function takeMockCaptcha(client, kind) {
  let cap = client.__mock.captchaNext;
  if (cap) client.__mock.captchaNext = null;
  if (!cap && kind === 'friend' && process.env.WD0021_MOCK_CAPTCHA_FRIEND === '1') {
    cap = { service: 'hcaptcha', sitekey: 'api-friend-site', rqdata: 'api-friend-rq' };
  }
  if (!cap && kind === 'invite' && process.env.WD0021_MOCK_CAPTCHA_INVITE === '1') {
    cap = { service: 'hcaptcha', sitekey: 'api-invite-site', rqdata: 'api-invite-rq' };
  }
  return cap;
}

/**
 * Stand-in for the library's dispatcher: destroy() clears the slot on the
 * connection, and a natural finish/error runs cleanup (clearing that slot)
 * BEFORE custom listeners, exactly like BaseDispatcher._cleanup does.
 */
function makeMockDispatcher(client, connection, kind) {
  const dispatcher = new EventEmitter();
  dispatcher.destroyed = false;
  const clear = () => {
    if (kind === 'video') {
      if (connection.videoDispatcher === dispatcher) connection.videoDispatcher = null;
    } else if (connection.dispatcher === dispatcher) {
      connection.dispatcher = null;
    }
  };
  dispatcher.prependListener('finish', () => {
    dispatcher.destroyed = true;
    clear();
  });
  dispatcher.prependListener('close', () => {
    dispatcher.destroyed = true;
    clear();
  });
  dispatcher.prependListener('error', () => {
    dispatcher.destroyed = true;
    clear();
  });
  dispatcher.destroy = function destroy() {
    const wasDestroyed = this.destroyed;
    this.destroyed = true;
    clear();
    if (!wasDestroyed) this.emit('close');
  };
  return dispatcher;
}

export function createMockClient(options = {}) {
  const client = new EventEmitter();
  client.options = options && typeof options === 'object' ? options : {};
  client.__mock = {
    sent: [],
    videos: [],
    reactions: [],
    connections: [],
    guilds: [],
    friendRequests: [],
    joinedInvites: [],
    profileEdits: [],
    presences: [],
    avatarUrl: null,
    bannerUrl: null,
    failNextRelationship: null,
    failNextInvite: null,
    captchaNext: null,
    captchaTokens: [],
  };

  const user = {
    id: '100000000000000001',
    username: 'wd0021_demo',
    discriminator: '0',
    globalName: null,
    bio: null,
    pronouns: null,
    accentColor: null,
    banner: null,
    displayAvatarURL: () => client.__mock.avatarUrl,
    bannerURL: () => client.__mock.bannerUrl,
    async setAvatar(avatar) {
      client.__mock.profileEdits.push({ method: 'setAvatar', value: avatar });
      client.__mock.avatarUrl = avatar
        ? 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII='
        : null;
      return user;
    },
    async setBanner(banner) {
      client.__mock.profileEdits.push({ method: 'setBanner', value: banner });
      client.__mock.bannerUrl = banner ? 'data:image/png;base64,banner' : null;
      user.banner = banner ? 'mock-banner' : null;
      return user;
    },
    async setUsername(username, password) {
      if (!password) throw new Error('PASSWORD_REQUIRED');
      client.__mock.profileEdits.push({ method: 'setUsername', value: username });
      user.username = username;
      return user;
    },
    async setGlobalName(globalName = '') {
      client.__mock.profileEdits.push({ method: 'setGlobalName', value: globalName });
      user.globalName = globalName || null;
      return user;
    },
    async setAboutMe(bio = null) {
      client.__mock.profileEdits.push({ method: 'setAboutMe', value: bio });
      user.bio = bio || null;
      return user;
    },
    async setPronouns(pronouns = '') {
      client.__mock.profileEdits.push({ method: 'setPronouns', value: pronouns });
      user.pronouns = pronouns || null;
      return user;
    },
    async setAccentColor(color = null) {
      client.__mock.profileEdits.push({ method: 'setAccentColor', value: color });
      user.accentColor = color ?? null;
      return user;
    },
    setPresence(data = {}) {
      client.__mock.presences.push(data);
      user.presence = data;
      return data;
    },
    setStatus(status) {
      return user.setPresence({ status, activities: [] });
    },
    setActivity(name, options = {}) {
      return user.setPresence({ activities: name ? [{ name, ...options }] : [] });
    },
  };
  Object.defineProperty(user, 'hexAccentColor', {
    enumerable: true,
    get() {
      return typeof user.accentColor === 'number'
        ? `#${user.accentColor.toString(16).padStart(6, '0')}`
        : user.accentColor || null;
    },
  });

  const guildA = {
    id: '200000000000000001',
    name: 'Demo Server',
    channels: { cache: new Collection() },
    members: { cache: new Collection() },
  };

  const general = makeChannel({ id: '300000000000000001', name: 'general', type: 'GUILD_TEXT', guild: guildA });
  const chat = makeChannel({ id: '300000000000000002', name: 'chat', type: 'GUILD_TEXT', guild: guildA });
  const lounge = makeChannel({ id: '300000000000000003', name: 'Lounge', type: 'GUILD_VOICE', guild: guildA });
  const gaming = makeChannel({ id: '300000000000000004', name: 'Gaming', type: 'GUILD_VOICE', guild: guildA });

  for (const channel of [general, chat, lounge, gaming]) guildA.channels.cache.set(channel.id, channel);

  const member = { id: user.id, voice: { channel: null } };
  guildA.members.cache.set(user.id, member);

  client.user = user;
  client.guilds = { cache: new Collection([[guildA.id, guildA]]) };
  client.channels = {
    cache: new Collection([...guildA.channels.cache].filter(([, c]) => c.type !== 'GUILD_CATEGORY')),
  };
  client.__mock.guilds.push(guildA);

  const voice = {
    connection: null,
    joinChannel(channel) {
      const connection = {
        channel,
        status: 0, // VoiceStatus.CONNECTED
        dispatcher: null,
        videoDispatcher: null,
        played: [],
        sendVoiceStateUpdate(options = {}) {
          client.__mock.muted = Boolean(options.self_mute);
        },
        playAudio(file, options = {}) {
          // Drain stream sources so write() backpressure works in mock mode/tests.
          if (file && typeof file.on === 'function') {
            file.on('error', () => {});
            file.resume?.();
          }
          this.played.push(typeof file === 'string' ? file : 'pcm');
          this.lastType = options.type || 'unknown';
          this.lastOptions = options;
          client.__mock.volume = options.volume;
          const old = this.dispatcher;
          const dispatcher = makeMockDispatcher(client, connection, 'audio');
          this.dispatcher = dispatcher;
          if (old && old !== dispatcher) old.destroy?.();
          client.__mock.sent.push({ type: 'sound', file, channel: channel.name });
          return dispatcher;
        },
        playVideo(file, options = {}) {
          const old = this.videoDispatcher;
          const dispatcher = makeMockDispatcher(client, connection, 'video');
          this.videoDispatcher = dispatcher;
          if (old && old !== dispatcher) old.destroy?.();
          client.__mock.videos.push({ file, options, channel: channel.name });
          return dispatcher;
        },
        disconnect() {
          member.voice.channel = null;
          voice.connection = null;
          client.emit('voiceStateUpdate', { oldState: null, newState: null });
        },
      };
      voice.connection = connection;
      member.voice.channel = channel;
      client.__mock.connections.push(connection);
      return Promise.resolve(connection);
    },
  };
  client.voice = voice;

  // Friendship / relationship manager used by the auto friend-owner feature.
  client.relationships = {
    cache: new Collection(),
    async fetch() {
      return this;
    },
  };
  client.api = {
    users: {
      '@me': {
        relationships: new Proxy(
          {},
          {
            get: (_target, ownerId) => ({
              put: async (options = {}) => {
                const cap = takeMockCaptcha(client, 'friend');
                if (cap) {
                  if (typeof client.options?.captchaSolver !== 'function') {
                    throw new Error('captcha required');
                  }
                  const token = await client.options.captchaSolver({
                    captcha_service: cap.service || 'hcaptcha',
                    captcha_sitekey: cap.sitekey || 'mock-sitekey',
                    captcha_rqdata: cap.rqdata || '',
                    captcha_rqtoken: cap.rqtoken || 'mock-rqtoken',
                    captcha_session_id: cap.session || 'mock-session',
                  }, 'MockUA');
                  client.__mock.captchaTokens.push(token);
                }
                if (client.__mock.failNextRelationship) {
                  const fail = client.__mock.failNextRelationship;
                  client.__mock.failNextRelationship = null;
                  const err = new Error(fail.message || 'captcha required');
                  if (fail.captcha) err.captcha = fail.captcha;
                  throw err;
                }
                const data = options.data || {};
                const id = String(ownerId);
                client.__mock.friendRequests.push({ targetId: id, data });
                client.relationships.cache.set(id, data.confirm_stranger_request ? 1 : 4);
                return {};
              },
            }),
          },
        ),
      },
    },
  };

  client.acceptInvite = async (invite, options = {}) => {
    const cap = takeMockCaptcha(client, 'invite');
    if (cap) {
      if (typeof client.options?.captchaSolver !== 'function') throw new Error('captcha required');
      const token = await client.options.captchaSolver({
        captcha_service: cap.service || 'hcaptcha',
        captcha_sitekey: cap.sitekey || 'mock-sitekey',
        captcha_rqdata: cap.rqdata || '',
        captcha_rqtoken: cap.rqtoken || 'mock-rqtoken',
        captcha_session_id: cap.session || 'mock-session',
      }, 'MockUA');
      client.__mock.captchaTokens.push(token);
    }
    if (client.__mock.failNextInvite) {
      const fail = client.__mock.failNextInvite;
      client.__mock.failNextInvite = null;
      const err = new Error(fail.message || 'captcha required');
      if (fail.captcha) err.captcha = fail.captcha;
      throw err;
    }
    const raw = String(invite || '').trim();
    const match = raw.match(/([A-Za-z0-9-]{2,64})$/);
    const code = match ? match[1] : '';
    if (!code) throw new Error('INVITE_RESOLVE_CODE');
    const existing = client.__mock.guilds.find(g => g.inviteCode === code);
    if (existing) return existing;
    const index = client.__mock.guilds.length + 1;
    const guild = {
      id: `40000000000000000${index}`,
      name: `Joined ${code}`,
      inviteCode: code,
      channels: { cache: new Collection() },
      members: { cache: new Collection() },
    };
    client.guilds.cache.set(guild.id, guild);
    client.__mock.guilds.push(guild);
    client.__mock.joinedInvites.push({ code, options });
    return guild;
  };

  client.login = async token => {
    if (!token || /bad|invalid|fake/i.test(token)) throw new Error('An invalid token was provided.');
    setTimeout(() => client.emit('ready'), 30);
    return token;
  };

  client.destroy = async () => {
    client.emit('disconnect');
  };

  // Test helper: make the mock account receive a message like a real client event.
  client.__mock.message = ({ content, channel = general, author = user, guild = guildA }) => {
    const message = {
      id: nextId('msg-'),
      content,
      channel,
      channelId: channel.id,
      guild,
      author,
      reactions: [],
      async react(emoji) {
        this.reactions.push(emoji);
        client.__mock.reactions.push({ emoji, messageId: this.id, content });
        return this;
      },
    };
    client.emit('messageCreate', message);
    return message;
  };

  client.__mock.channels = { general, chat, lounge, gaming, guildA };
  return client;
}
