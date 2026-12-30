// Idempotently patch discord.js-selfbot-youtsuho-v13 so a client can send the
// browser identity captured by the login window on the gateway WebSocket
// upgrade too. Discord invalidates a token when REST / gateway / IDENTIFY do
// not look like the client that created the token.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const file = path.join(
  root,
  'node_modules',
  'discord.js-selfbot-youtsuho-v13',
  'src',
  'client',
  'websocket',
  'WebSocketShard.js',
);

if (!fs.existsSync(file)) {
  console.warn(`[patch-identity] missing ${file} (skipped)`);
} else {
  let text = fs.readFileSync(file, 'utf8');
  const before = text;
  if (!text.includes('client.options.ws.headers')) {
    text = text.replace(
      /(agent: Util\.verifyProxyAgent\(client\.options\.ws\.agent\) \? client\.options\.ws\.agent : undefined,)(\r?\n)(\s*\}\)\);)/,
      '$1$2        headers: client.options.ws.headers,$2$3',
    );
  }
  if (!text.includes('delete d.headers;')) {
    text = text.replace(
      /(delete d\.version;(\r?\n)\s*delete d\.agent;)/,
      '$1$2    delete d.headers;',
    );
  }
  if (text !== before) {
    fs.writeFileSync(file, text);
    console.log('[patch-identity] patched WebSocketShard.js');
  } else {
    console.log('[patch-identity] WebSocketShard.js already up to date');
  }
}
