import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 8124;
const base = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-ui-'));

const chromePaths = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean).find(p => fs.existsSync(p));

const waitFor = async (fn, label, timeout = 20000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise(r => setTimeout(r, 60));
  }
  throw new Error(`timeout: ${label}`);
};

test('WD0021 panel UI', { skip: !chromePaths && 'Chrome not found' }, async t => {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), WD0021_MOCK: '1', WD0021_QR_MOCK: '1', WD0021_QR_SCAN_MS: '700', WD0021_QR_FINISH_MS: '2600', WD0021_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    server.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  await waitFor(async () => (await fetch(`${base}/health`)).ok, 'server start');

  const browser = await puppeteer.launch({
    executablePath: chromePaths,
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('dialog', dialog => dialog.accept());
  t.after(() => browser.close());

  const logText = () => page.$eval('#log', el => el.innerText);
  const clickText = async (selector, text) => {
    // The stage can be redrawn between lookup and click after a live state update;
    // retry on a fresh handle so the test never clicks a detached node.
    let lastError = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const handles = await page.$$(selector);
      for (const handle of handles) {
        const label = await handle.evaluate(el => el.innerText).catch(() => '');
        if (!label.includes(text)) continue;
        try {
          await handle.click();
          return;
        } catch (err) {
          lastError = err;
          break;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (lastError) throw lastError;
    throw new Error(`no ${selector} with text ${text}`);
  };

  await page.goto(base, { waitUntil: 'networkidle0' });
  assert.match(await page.title(), /WD0021/);
  assert.equal(await page.$eval('#onlinePill', el => el.innerText), '0 / 0 online');
  assert.match(await page.$eval('.stage-empty', el => el.innerText), /Select an account/);

  await t.test('add an account from the panel', async () => {
    await page.click('#btnAdd');
    await page.waitForSelector('#accountModal:not([hidden])');
    await page.type('#accName', 'ui main');
    await page.type('#accToken', 'mock-token-ui');
    await page.click('#accSave');
    await page.waitForSelector('#accountModal[hidden]', { visible: false });
    await waitFor(async () => (await page.$eval('#onlinePill', el => el.innerText)).startsWith('1 / 1'), '1 online');
    assert.match(await page.$eval('.acc', el => el.innerText), /ui main/);
    assert.match(await page.$eval('.hero', el => el.innerText), /wd0021_demo/);
  });

  await t.test('the Discord window button explains itself outside the app window', async () => {
    await page.click('#btnAdd');
    await page.waitForSelector('#accountModal:not([hidden])');
    await page.click('#discordLoginBtn');
    const hint = await page.$eval('#discordLoginHint', el => ({ text: el.innerText, hidden: el.hidden }));
    assert.equal(hint.hidden, false);
    assert.match(hint.text, /Open this panel in the WD0021 window/);
    await page.click('#accountModal [data-close]');
    await page.waitForSelector('#accountModal[hidden]', { visible: false });
  });

  await t.test('tiles are enabled and the account is shown', async () => {
    const disabled = await page.$$eval('.tile', tiles => tiles.map(tile => tile.disabled));
    assert.deepEqual(disabled, [false, false, false, false, true, true]);
    assert.match(await page.$eval('.hero', el => el.innerText), /1 servers/);
    assert.equal(await page.$$eval('.acc-tools .mini', els => els.length), 1);
  });

  await t.test('join a voice channel with the picker', async () => {
    await clickText('.tile', 'Join voice');
    await page.waitForSelector('#voiceModal:not([hidden])');
    await page.type('#voiceSearch', 'lounge');
    // The list is drawn again on every search keystroke, so wait for the settled result
    // before clicking: a handle from the earlier list would be detached.
    await waitFor(async () => {
      const rows = await page.$$eval('.voice-item[data-id]', els => els.map(el => el.innerText));
      return rows.length === 1 && rows[0].includes('Lounge');
    }, 'filtered voice list');
    await page.click('.voice-item[data-id]');
    await page.waitForSelector('#voiceModal[hidden]', { visible: false });
    await waitFor(async () => (await page.$eval('.hero', el => el.innerText)).includes('Lounge'), 'voice chip');
    assert.match(await logText(), /Joined Demo Server \/ Lounge/);
  });

  await t.test('mute and unmute from the panel', async () => {
    await clickText('.tile', 'Mute');
    await waitFor(async () => (await page.$eval('.hero', el => el.innerText)).includes('muted'), 'muted chip');
    assert.match(await logText(), /Microphone muted/);
    await clickText('.tile', 'Unmute');
    await waitFor(async () => !(await page.$eval('.hero', el => el.innerText)).includes('muted'), 'unmuted chip');
    assert.match(await logText(), /Microphone unmuted/);
  });

  await t.test('volume, auto-join and loop controls save', async () => {
    await page.$eval('#volRange', el => {
      el.value = '40';
      el.dispatchEvent(new Event('change'));
    });
    await waitFor(async () => (await page.$eval('#volVal', el => el.textContent)) === '40%', 'volume label');
    await page.click('#autoJoin');
    await new Promise(resolve => setTimeout(resolve, 800));
    const saved = await page.evaluate(async () => (await fetch('/api/state')).json());
    assert.equal(saved.accounts[0].volume, 0.4);
    assert.equal(saved.accounts[0].autoJoin, true);

    await page.click('#loopBtn');
    assert.match(await page.$eval('#loopBtn', el => el.textContent), /loop on/);
    assert.equal(await page.evaluate(() => localStorage.getItem('wd0021-loop')), '1');
    await page.click('#loopBtn');
    assert.match(await page.$eval('#loopBtn', el => el.textContent), /loop off/);
  });

  await t.test('runtime chip shows memory use', async () => {
    await waitFor(async () => (await page.$eval('#runtimeChip', el => el.textContent)).includes('MB'), 'runtime chip');
  });

  await t.test('play a sound from the soundboard', async () => {
    await clickText('.sound', 'boom');
    await waitFor(async () => /Playing sound "boom"/.test(await logText()), 'sound log');
    await waitFor(async () => (await page.$eval('.hero', el => el.innerText)).includes('boom'), 'playing chip');
  });

  await t.test('stop audio and leave voice', async () => {
    await clickText('.tile', 'Stop audio');
    await waitFor(async () => /Stopped audio/.test(await logText()), 'stop log');
    await page.click('.acc.active .acc-tools .mini.hot');
    await waitFor(async () => /Left voice/.test(await logText()), 'leave log');
    await waitFor(async () => !(await page.$eval('.hero', el => el.innerText)).includes('Lounge'), 'voice chip gone');
  });

  await t.test('text sending controls are gone from the panel', async () => {
    for (const selector of ['#sayForm', '#sayInput', '#spamForm', '#spamStop', '#spamChannel', '#multiSpamForm', '#multiSpamStop']) {
      assert.equal(await page.$(selector), null, `${selector} must be removed`);
    }
    assert.doesNotMatch(await page.$eval('#stage', el => el.innerText), /\bSpam\b/i);
  });

  await t.test('console rejects say and runs status for the selected account', async () => {
    await page.select('#cmdTarget', await page.$eval('.acc', el => el.dataset.id));
    await page.type('#cmdInput', 'say console message');
    await page.click('#cmdForm button[type=submit]');
    await waitFor(async () => /Unknown command "say"/.test(await logText()), 'say rejected');
    await page.type('#cmdInput', 'status');
    await page.click('#cmdForm button[type=submit]');
    await waitFor(async () => /"status":"online"/.test(await logText()), 'status result');
  });

  await t.test('elite dsp panel controls save', async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    assert.equal(
      await page.$$eval('#eliteTabs .elite-tab', els => els.map(e => e.textContent.trim()).join(',')),
      'GAIN,VOICE,PAN,BLEED,EQ,SONG',
    );
    await page.click('#eliteBody [data-gain-preset="LOUD"]');
    await waitFor(async () => (await (await fetch(`${base}/api/state`)).json()).settings.elite.gain === 4, 'gain loud');
    await wait(250);
    await page.click('#eliteTabs [data-etab="pan"]');
    await page.waitForSelector('#eliteBody [data-pan="left"]');
    await page.click('#eliteBody [data-pan="left"]');
    await waitFor(async () => (await (await fetch(`${base}/api/state`)).json()).settings.elite.pan.mode === 'left', 'pan left');
    await wait(250);
    await page.click('#eliteTabs [data-etab="voice"]');
    await page.waitForSelector('#eliteBody [data-voice-preset="ROBOT"]');
    await page.click('#eliteBody [data-voice-preset="ROBOT"]');
    await waitFor(async () => (await (await fetch(`${base}/api/state`)).json()).settings.elite.voice.robot === true, 'robot');
    await wait(250);
    await page.click('#eliteTabs [data-etab="bleed"]');
    await page.waitForSelector('#eliteBody [data-bleed-preset="HOSTILE"]');
    await page.click('#eliteBody [data-bleed-preset="HOSTILE"]');
    await waitFor(async () => (await (await fetch(`${base}/api/state`)).json()).settings.elite.bleed.mode === 'bleed', 'bleed');
    await wait(250);
    await page.click('#eliteTabs [data-etab="song"]');
    await page.waitForSelector('#eliteQueueAdd');
    await page.waitForSelector('#eliteSongAddFiles');
    assert.equal(await page.$eval('#eliteSongAddFiles', el => el.textContent.trim()), '+ Add songs');
    await page.waitForSelector('#elitePlayAllBtn');
    await page.waitForSelector('#eliteStopAllBtn');
    await page.waitForSelector('#elitePlayAll');
    await page.click('#eliteQueueAdd');
    await waitFor(async () => (await (await fetch(`${base}/api/state`)).json()).accounts[0]?.queue?.items?.length === 1, 'queue add');
    await waitFor(async () => (await page.$('#eliteQueueList .queue-item')) !== null, 'queue item shown');
    // reset for the tests that follow
    await fetch(`${base}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ elite: { reset: true } }),
    });
    await wait(250);
  });

  await t.test('settings save and background switch', async () => {
    await page.click('#btnSettings');
    await page.waitForSelector('#settingsModal:not([hidden])');
    await page.$eval('#setPrefix', el => (el.value = ''));
    await page.type('#setPrefix', '!vibe');
    await page.click('.theme-dot[data-theme="cyan"]');
    await page.click('.bg-thumb[data-bg="2"]');
    await page.click('#settingsSave');
    await page.waitForSelector('#settingsModal[hidden]', { visible: false });
    await waitFor(async () => (await page.$eval('#bg', el => el.style.backgroundImage)).includes('bg2.webp'), 'bg switch');
    assert.equal(await page.$eval('html', el => el.dataset.theme), 'cyan');
    assert.equal(
      await page.$eval('.theme-dot[data-theme="cyan"]', el => el.classList.contains('active')),
      true,
    );
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.settings.prefix, '!vibe');
    assert.equal(state.settings.background, 2);
  });

  await t.test('captcha solver settings save and avatar/username quick buttons open the editor', async () => {
    await page.click('#btnSettings');
    await page.waitForSelector('#settingsModal:not([hidden])');
    const options = await page.$$eval('#setCaptchaProvider option', els => els.map(e => e.value));
    assert.deepEqual(options, ['manual', '2captcha', 'capsolver', 'anticaptcha', 'capmonster']);
    await page.select('#setCaptchaProvider', 'capsolver');
    await page.type('#setCaptchaKey', 'ui-test-key');
    await page.$eval('#setCaptchaTimeout', el => (el.value = '90'));
    await page.click('#setCaptchaFallback');
    await page.click('#settingsSave');
    await page.waitForSelector('#settingsModal[hidden]', { visible: false });
    await waitFor(async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      return state.settings.captcha?.provider === 'capsolver'
        && state.settings.captcha?.apiKey === 'ui-test-key'
        && state.settings.captcha?.timeoutSec === 90
        && state.settings.captcha?.panelFallback === false;
    }, 'captcha settings saved');
    // restore the safe default (panel popup) for the rest of the UI run
    await page.click('#btnSettings');
    await page.waitForSelector('#settingsModal:not([hidden])');
    await page.select('#setCaptchaProvider', 'manual');
    await page.$eval('#setCaptchaKey', el => (el.value = ''));
    await page.$eval('#setCaptchaTimeout', el => (el.value = '180'));
    await page.click('#setCaptchaFallback');
    await page.click('#settingsSave');
    await page.waitForSelector('#settingsModal[hidden]', { visible: false });
    await waitFor(async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      return state.settings.captcha?.provider === 'manual' && state.settings.captcha?.apiKey === '';
    }, 'captcha settings reset');

    // Quick avatar / username buttons open Profile Studio focused on the right field
    await page.click('.hero [data-act="avatar"]');
    await page.waitForSelector('#profileModal:not([hidden])');
    await page.click('#profileModal .modal-actions [data-close]');
    await page.waitForSelector('#profileModal[hidden]', { visible: false });
    await page.click('.hero [data-act="username"]');
    await page.waitForSelector('#profileModal:not([hidden])');
    assert.equal(await page.$eval('#profileModal details.profile-username', el => el.open), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'profUsername');
    await page.click('#profileModal .modal-actions [data-close]');
    await page.waitForSelector('#profileModal[hidden]', { visible: false });
  });

  await t.test('save system snapshots, restore and delete from Settings', async () => {
    await page.click('#btnSettings');
    await page.waitForSelector('#settingsModal:not([hidden])');
    await waitFor(async () => !/loading/.test(await page.$eval('#saveStatus', el => el.textContent)), 'save info loaded');
    assert.match(await page.$eval('#saveBackups', el => el.innerText), /accounts\.json/);
    assert.match(await page.$eval('#saveBackups', el => el.innerText), /settings\.json/);
    await page.click('#saveSnapshot');
    await waitFor(async () => (await page.$$('#saveSnapshots [data-snap-restore]')).length >= 1, 'snapshot row shown');
    await page.click('#saveSnapshots [data-snap-restore]');
    await waitFor(async () => /Snapshot restored/i.test(await page.$eval('#toasts', el => el.innerText)), 'restore toast');
    await page.click('#saveSnapshots [data-snap-delete]');
    await waitFor(async () => (await page.$$('#saveSnapshots [data-snap-delete]')).length === 0, 'snapshot deleted');
    assert.match(await page.$eval('#saveSnapshots', el => el.innerText), /No snapshots yet/);
    await page.click('#settingsModal .modal-actions [data-close]');
    await page.waitForSelector('#settingsModal[hidden]', { visible: false });
  });

  await t.test('owner friend and auto-join invite settings save from the panel', async () => {
    await page.click('#btnSettings');
    await page.waitForSelector('#settingsModal:not([hidden])');
    await page.$eval('#setOwnerFriend', el => (el.value = ''));
    await page.type('#setOwnerFriend', '444444444444444444');
    await page.$eval('#setAutoJoinInvites', el => (el.value = ''));
    await page.type('#setAutoJoinInvites', 'discord.gg/ui-invite');
    await page.click('#settingsSave');
    await page.waitForSelector('#settingsModal[hidden]', { visible: false });
    await waitFor(async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      return state.settings.ownerFriendId === '444444444444444444'
        && state.settings.autoJoinInvites?.[0] === 'discord.gg/ui-invite'
        && state.settings.autoFriendOwner === true;
    }, 'owner settings saved');
    await page.waitForSelector('#friendOwnerBtn');
    assert.match(await page.$eval('.owner-panel', el => el.innerText), /444444444444444444/);
  });

  await t.test('send friend request to the owner and join a server from the stage', async () => {
    await page.click('#friendOwnerBtn');
    await waitFor(async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      return state.accounts[0]?.friendOwner?.status === 'sent';
    }, 'friend request sent');
    await waitFor(async () => /Sent friend request to owner/.test(await page.$eval('.owner-panel', el => el.innerText)), 'friend chip update');

    const before = (await (await fetch(`${base}/api/state`)).json()).accounts[0].guilds;
    await page.type('#joinInvite', 'discord.gg/ui-join');
    await page.click('#joinServerForm button[type="submit"]');
    await waitFor(async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      return state.accounts[0]?.guilds === before + 1;
    }, 'joined server');
    await waitFor(async () => (await page.$eval('#joinInvite', el => el.value)) === '', 'join invite cleared');
    await page.waitForSelector('#joinAllBtn');

    await page.type('#joinInvite', 'https://discord.com/invite/ui-all');
    await page.click('#joinAllBtn');
    await waitFor(async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      return state.accounts[0]?.guilds === before + 2;
    }, 'joined server on all online');
  });

  await t.test('HUD customizer changes RGB theme, fade mode and speed live', async () => {
    await page.click('#hudCustomizeBtn');
    await page.waitForSelector('#hudModal:not([hidden])');
    assert.equal(await page.$$eval('.hud-skin', els => els.length), 11);
    await page.click('.hud-skin[data-hud-skin="rgb-wave"]');
    await waitFor(async () => (await page.$eval('html', el => el.dataset.theme)) === 'rgb-wave', 'rgb wave theme');
    assert.equal(await page.$eval('.hud-skin[data-hud-skin="rgb-wave"]', el => el.classList.contains('active')), true);
    await page.select('#hudAnim', 'FADE');
    await page.select('#hudSpeed', 'FAST');
    await page.select('#hudStyle', 'GLASS');
    assert.equal(await page.$eval('html', el => el.dataset.hudAnim), 'fade');
    assert.equal(await page.$eval('html', el => el.dataset.hudSpeed), 'fast');
    assert.equal(await page.$eval('html', el => el.dataset.hudStyle), 'glass');
    assert.equal(await page.$eval('#hudBar', el => el.dataset.hudStyle), 'glass');
    assert.equal(await page.evaluate(() => localStorage.getItem('wd0021-hud-speed')), 'FAST');
    assert.match(await page.$eval('#hudPreviewMode', el => el.innerText), /FADE · FAST · GLASS/);

    await page.click('#hudReset');
    await waitFor(async () => (await page.$eval('html', el => el.dataset.theme)) === 'ember', 'reset theme');
    assert.equal(await page.$eval('#hudAnim', el => el.value), 'WAVE');
    assert.equal(await page.$eval('#hudSpeed', el => el.value), 'NORMAL');
    assert.equal(await page.$eval('#hudStyle', el => el.value), 'NEON');
    await page.click('#hudClose');
    await page.waitForSelector('#hudModal[hidden]', { visible: false });
    assert.match(await page.$eval('#hudThemeName', el => el.innerText), /EMBER/);

    await page.click('#hudNextTheme');
    assert.notEqual(await page.$eval('html', el => el.dataset.theme), 'ember');
    assert.equal(await page.$eval('#hudThemeName', el => el.innerText), 'CYBER');
  });

  await t.test('Profile Studio edits display name, bio, pronouns, accent and avatar', async () => {
    await page.click('.hero [data-act="profile"]');
    await page.waitForSelector('#profileModal:not([hidden])');
    await page.$eval('#profDisplayName', el => (el.value = ''));
    await page.type('#profDisplayName', 'UI Boss');
    await page.$eval('#profBio', el => (el.value = ''));
    await page.type('#profBio', 'bio from panel');
    await page.type('#profPronouns', 'they/them');
    await page.type('#profAccent', '#33D6F2');
    const [chooser] = await Promise.all([
      page.waitForFileChooser(),
      page.evaluate(() => document.querySelector('#profileAvatarFile').closest('label').click()),
    ]);
    await chooser.accept([path.join(root, 'public', 'assets', 'hud-emblem.png')]);
    await waitFor(async () => (await page.$eval('#profileAvatarPreview', el => el.innerHTML)).includes('<img'), 'avatar preview');
    await page.click('#profileSave');
    await page.waitForSelector('#profileModal[hidden]', { visible: false });
    await waitFor(async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      return state.accounts[0]?.user?.displayName === 'UI Boss'
        && state.accounts[0]?.user?.bio === 'bio from panel';
    }, 'profile saved');
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.accounts[0].user.pronouns, 'they/them');
    assert.equal(state.accounts[0].user.accentColor, '#33d6f2');
    assert.match(state.accounts[0].user.avatar, /^data:image\/png;base64,/);
    await waitFor(async () => /UI Boss/.test(await page.$eval('.hero', el => el.innerText)), 'hero display name');
    assert.match(await page.$eval('.hero', el => el.innerText), /bio from panel/);
  });

  await t.test('Presence Studio sets status and activity', async () => {
    await page.click('.hero [data-act="profile"]');
    await page.waitForSelector('#profileModal:not([hidden])');
    await page.select('#presStatus', 'dnd');
    await page.select('#presActivityType', 'playing');
    await page.type('#presActivityText', 'MIC UP');
    await page.click('#presenceSave');
    await waitFor(async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      return state.accounts[0]?.presence?.status === 'dnd'
        && state.accounts[0]?.presence?.activityType === 'playing'
        && state.accounts[0]?.presence?.activityText === 'MIC UP';
    }, 'presence saved');
    await waitFor(async () => /dnd · playing MIC UP/.test(await page.$eval('.hero', el => el.innerText)), 'presence chip');
    await page.click('#profileModal .modal-actions [data-close]');
    await page.waitForSelector('#profileModal[hidden]', { visible: false });
  });

  await t.test('Playlist Studio creates, edits and deletes a playlist', async () => {
    await page.click('.hero [data-act="playlists"]');
    await page.waitForSelector('#playlistModal:not([hidden])');
    await page.type('#playlistName', 'UI Set');
    await page.click('#playlistSounds input[type="checkbox"]');
    await page.click('#playlistSave');
    await waitFor(async () => {
      const state = await (await fetch(`${base}/api/state`)).json();
      return state.playlists?.[0]?.name === 'UI Set';
    }, 'playlist saved');
    await waitFor(async () => (await page.$eval('#playlistList', el => el.innerText)).includes('UI Set'), 'playlist shown');
    await page.click('#playlistList [data-playlist-edit]');
    assert.equal(await page.$eval('#playlistName', el => el.value), 'UI Set');
    await page.click('#playlistList [data-playlist-delete]');
    await waitFor(async () => (await (await fetch(`${base}/api/state`)).json()).playlists.length === 0, 'playlist deleted');
    await waitFor(async () => /No saved playlists yet/.test(await page.$eval('#playlistList', el => el.innerText)), 'empty list');
    await page.click('#playlistModal [data-close]');
    await page.waitForSelector('#playlistModal[hidden]', { visible: false });
  });

  await t.test('edit and delete the account', async () => {
    await page.click('.hero [data-act="edit"]');
    await page.waitForSelector('#accountModal:not([hidden])');
    await page.$eval('#accName', el => (el.value = ''));
    await page.type('#accName', 'ui renamed');
    await page.type('#accTag', 'alpha');
    await page.type('#accNote', 'private note');
    await page.click('#accSave');
    await waitFor(async () => (await page.$eval('.acc', el => el.innerText)).includes('ui renamed'), 'rename');
    await waitFor(async () => (await page.$eval('.acc', el => el.innerText)).includes('alpha'), 'tag shown');
    await waitFor(async () => /private note/.test(await page.$eval('.hero', el => el.innerText)), 'note shown');
    // Sidebar search and status filter
    await page.type('#accSearch', 'zzz-no-match');
    await waitFor(async () => (await page.$$eval('#accList .acc', els => els.length)) === 0, 'search hides accounts');
    assert.match(await page.$eval('#accEmpty', el => el.innerText), /No accounts match/);
    await page.$eval('#accSearch', el => {
      el.value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitFor(async () => (await page.$$eval('#accList .acc', els => els.length)) === 1, 'search cleared');
    await page.select('#accFilter', 'offline');
    await waitFor(async () => (await page.$$eval('#accList .acc', els => els.length)) === 0, 'offline filter empty');
    await page.select('#accFilter', 'all');
    await waitFor(async () => (await page.$$eval('#accList .acc', els => els.length)) === 1, 'filter reset');
    const tagged = await (await fetch(`${base}/api/state`)).json();
    assert.equal(tagged.accounts[0].tag, 'alpha');
    assert.equal(tagged.accounts[0].note, 'private note');
    await page.click('.hero [data-act="delete"]');
    await waitFor(async () => (await page.$eval('#onlinePill', el => el.innerText)) === '0 / 0 online', 'deleted');
    assert.match(await page.$eval('.stage-empty', el => el.innerText), /Select an account/);
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.accounts.length, 0);
  });

  await t.test('add an account by scanning a QR code', async () => {
    await page.click('#btnAdd');
    await page.waitForSelector('#accountModal:not([hidden])');
    await page.click('#qrStart');
    await page.waitForSelector('#qrBox:not([hidden])');
    await waitFor(async () => (await page.$eval('#qrImg', img => img.src)).includes('/qr/'), 'qr image src');
    await waitFor(
      async () => /Scanned as/.test(await page.$eval('#qrStatus', el => el.innerText)),
      'scan status',
    );
    await page.waitForSelector('#accountModal[hidden]', { visible: false });
    await waitFor(async () => (await page.$eval('#onlinePill', el => el.innerText)).startsWith('1 / 1'), 'qr account online');
    assert.match(await page.$eval('.acc', el => el.innerText), /qr user/);
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.accounts.length, 1);
    assert.equal(state.accounts[0].autoLogin, true);
  });

  await t.test('the play sound can be picked in the settings', async () => {
    await page.click('#btnSettings');
    await page.waitForSelector('#settingsModal:not([hidden])');
    const options = await page.$$eval('#setCustomSound option', els => els.map(el => el.value));
    assert.ok(options.includes('ding'), 'ding must be in the sound list');
    await page.select('#setCustomSound', 'ding');
    await page.click('#settingsSave');
    await page.waitForSelector('#settingsModal[hidden]', { visible: false });
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.settings.customSound, 'ding');
    await waitFor(
      async () => (await page.$eval('.tile[data-act="play"]', el => el.innerText)).includes('ding'),
      'play tile shows the sound name',
    );
  });

  await t.test('upload my own sound and make it the play sound', async () => {
    await page.click('#btnSettings');
    await page.waitForSelector('#settingsModal:not([hidden])');
    const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('#setCustomUpload')]);
    await chooser.accept([path.join(root, 'sounds', 'pluck.wav')]);
    await waitFor(
      async () => /is now your play sound/.test(await page.$eval('#toasts', el => el.innerText)),
      'upload toast',
    );
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.settings.customSound, 'pluck');
    assert.equal(await page.$eval('#setCustomSound', el => el.value), 'pluck');
    await page.click('#settingsModal .modal-actions [data-close]');
    await page.waitForSelector('#settingsModal[hidden]', { visible: false });
  });

  await t.test('play my own sound with the tile', async () => {
    await clickText('.tile', 'Play my sound');
    await page.waitForSelector('#voiceModal:not([hidden])');
    await page.waitForSelector('.voice-item[data-id]');
    await page.click('.voice-item[data-id]');
    await waitFor(async () => /Playing sound "pluck"/.test(await logText()), 'play log');
    await waitFor(async () => (await page.$eval('.hero', el => el.innerText)).includes('pluck'), 'playing chip');
    await clickText('.tile', 'Stop audio');
    await waitFor(async () => /Stopped audio/.test(await logText()), 'stop log');
  });

  await t.test('no javascript errors in the panel', () => {
    assert.deepEqual(errors.filter(e => !/404|favicon/i.test(e)), []);
  });
});

test('WD0021 panel captcha step', { skip: !chromePaths && 'Chrome not found' }, async t => {
  const port = 8126;
  const url = `http://127.0.0.1:${port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd0021-capui-'));
  const server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      WD0021_MOCK: '1',
      WD0021_QR_MOCK: '1',
      WD0021_QR_MOCK_CAPTCHA: '1',
      WD0021_QR_SCAN_MS: '150',
      WD0021_QR_FINISH_MS: '500',
      WD0021_DATA_DIR: dir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const browser = await puppeteer.launch({
    executablePath: chromePaths,
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu'],
    defaultViewport: { width: 1440, height: 900 },
  });
  t.after(async () => {
    await browser.close();
    server.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await waitFor(async () => (await fetch(`${url}/health`)).ok, 'captcha server start');

  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  // The hCaptcha library needs the internet; a stand-in records what the panel asks it to draw.
  await page.evaluateOnNewDocument(() => {
    window.__captcha = { renders: [] };
    window.hcaptcha = {
      render: (element, options) => {
        window.__captcha.renders.push({
          sitekey: options.sitekey,
          rqdata: options.rqdata,
          drew: Boolean(element),
        });
        window.__captcha.answer = options.callback;
        return 7;
      },
      reset: () => {},
    };
  });
  await page.goto(url, { waitUntil: 'networkidle0' });

  await page.click('#btnAdd');
  await page.waitForSelector('#accountModal:not([hidden])');
  await page.click('#qrStart');
  await page.waitForSelector('#qrCaptcha:not([hidden])');

  const renders = await page.evaluate(() => window.__captcha.renders);
  assert.equal(renders.length, 1, 'the captcha must be drawn once');
  assert.equal(renders[0].sitekey, 'mock-sitekey');
  // Discord ties the answer to its rqdata; the widget must get it.
  assert.equal(renders[0].rqdata, 'mock-rqdata');
  assert.equal(renders[0].drew, true);
  assert.match(await page.$eval('#qrCaptchaText', el => el.innerText), /captcha/i);
  assert.match(await page.$eval('#qrStatus', el => el.innerText), /captcha/i);

  // The widget callback is what the panel sends back when the user solves it.
  await page.evaluate(() => window.__captcha.answer('an-answer'));
  await page.waitForSelector('#accountModal[hidden]', { visible: false });
  await waitFor(async () => (await page.$eval('#onlinePill', el => el.innerText)).startsWith('1 / 1'), 'account after captcha');
  assert.match(await page.$eval('.acc', el => el.innerText), /qr user/);
  const state = await (await fetch(`${url}/api/state`)).json();
  assert.equal(state.accounts.length, 1, 'the captcha answer must add the account');
  assert.deepEqual(errors, []);
});
