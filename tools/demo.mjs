// Runs the panel with a fake Discord account, so you can try the UI without a real token.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataDir = path.join(root, 'data', 'demo');

fs.mkdirSync(dataDir, { recursive: true });
const accountsFile = path.join(dataDir, 'accounts.json');
if (!fs.existsSync(accountsFile)) {
  fs.writeFileSync(
    accountsFile,
    JSON.stringify(
      [{ id: 'demo-account', name: 'demo account', token: 'demo-token', autoLogin: true, addedAt: Date.now() }],
      null,
      2,
    ),
  );
}

process.env.WD0021_MOCK = '1';
process.env.WD0021_DATA_DIR = dataDir;
process.env.PORT ||= '8021';

console.log('Demo mode: fake account, no Discord login.');
await import('../server.js');
