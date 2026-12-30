# WD0021 — status

## Main idea

WD0021 is one Windows app (one .exe file) that runs several Discord
accounts from one panel in one window.

You log in your accounts in the app. Then, from the panel, each account can:

- join a voice channel and play a sound or a song there,
- follow chat commands by reacting to the command message (it never writes text).

Text sending, chat spam and multi-spam were removed on 2026-12-29 at the user's request,
because text sending was what got the accounts flagged. Older sections below that describe
spam boxes are history only; that code and UI no longer exist.

You can give the .exe file to a friend. He runs it on his own PC, logs in
his own accounts, and uses it the same way. His data stays on his PC.

## What is done

### Login

- Login goes through Discord's own login page in a second window inside
  the app (QR code or name and password).
- The app reads the account token from that window and saves the account.
- The panel shows the account as online after login.
- `dist/data/webview-login/login.log` was checked on 2026-12-15: all 4
  successful logins show `token found from network header`, so the healthy
  token path is in use.
- `dist/data/accounts.json` now has 1 account: "account 1" (atomicizer).
  Accounts 2, 3 and 4 were removed on 2026-12-15 after Discord refused
  their tokens ("invalid token" / 401). Add them again if you still want them.

### Panel

- The panel runs on your own PC only, at `http://localhost:8021`.
- You can add, edit, log in, log out and delete accounts.
- You can see the log of what each account did.

### Sounds and songs in voice

- An account joins a voice channel and plays a sound file from the
  `sounds` folder.
- `.wav` and `.mp3` play without ffmpeg. Ogg Vorbis/Opus, FLAC, M4A/AAC
  and WebM now have WASM decoders too (`src/formats.js`, `src/pcm.js`);
  other formats still fall back to ffmpeg when it is on the PC.
- You can upload your own sound in Settings. The **Play** button and the
  `!wd play` chat command play that sound.
- The **Stop** button stops the sound. Leave and log out stop it too.
- Loudness profiles (the voice profile for panel audio):
  `off`, `studio`, `clean`, `loud`, `elite`.
  `studio` is the default now: flat, clean sound, light leveling, no clipping.
  Set it in Settings, in the console (`loudness studio`), or in chat
  (`!wd loudness studio`).
- When a voice connection has dropped, the app now joins again before it
  plays a sound instead of playing into a dead connection.

### Elite DSP chain (new — no virtual cable needed)

Every account page has an **Elite DSP** card. It is the Module Elite voice
chain rebuilt in pure JS on WD0021's own PCM path (`src/elite.js`,
`src/elite-fx.js`, `src/elite-room.js`, `src/elite-dsp.js`):

```
gain -> EQ -> gate -> voice changer -> echo -> bleed/distortion -> soft clip
     -> reverb send -> pan (stereo + mono-safe cues) -> stereo-linked limiter -> Opus
```

Tabs:

- **GAIN** - 17 presets STOCK 1x -> EXTINCTION 50000x -> SUBZERO 100000x ->
  SINGULARITY 250000x -> OMEGA 500000x -> TOTALITY 1000000x ->
  ANNIHILATION 5000000x, log slider 1-5000000x, MAX OUT, FULL SEND,
  safety lock (clamps to 8x), live peak/RMS/limiter meter.
- **PAN** — NORMAL / LEFT / RIGHT / BOTH / FRONT / BACK, mono-safe cues
  (high-shelf tilt + early reflection), stereo send on/off, Opus bitrate
  64–512 kbps (default 256, FEC off). LEFT/RIGHT silence the far side,
  BOTH is −3 dB per side, BACK is −0.35 right with a 3 ms delay so a mono
  listener gets about −5 dB instead of silence.
- **VOICE** — CLEAN / DEEP / DEMON / ANIME / CHIPMUNK / ROBOT / MONSTER /
  ALIEN / DOUBLER / CAVE / CATHEDRAL / GHOST; pitch −12..+12 st,
  formant −12..+12 st, robot ring mod, echo 20–1000 ms, reverb
  room/hall/plate/shower/church/stadium with decay, damp, pre-delay, mix,
  low cut.
- **BLEED** — soft / hard / fold / crush / bleed shapes, presets WHISPER /
  ELECTRIC / LEAK / HOSTILE / MELT, drive, tone, bits, mix, whistle comb,
  gate + threshold, meter.
- **EQ** - on/off, preamp trim -60..+60 dB, presets Loud + Clear /
  Broadcast / Deep Radio / Clarity Max / Warm Bass Voice / Flat, up to
  32 editable bands (gain -24..+24 dB), add/remove band, **Import APO
  config / Auto-detect APO** (Equalizer APO / Peace filters: Preamp,
  Filter PK/LS/HS/LP/HP/BP/NO/AP, BW, GraphicEQ, Bass/Treble, Include).
  APO configs run in our own DSP, so no Equalizer APO install, no driver
  and no DLL are needed; VST/DLL lines are reported as skipped.
- **SONG** — song level 0–400%, song queue (add, play, Next, Prev,
  Shuffle, Clear, auto-advance when a song ends).

Settings → Accent colour also has the 16 Elite HUD colour variants and
RGB CYCLE. All Elite settings live in `data/settings.json` under `elite`.
**Undo** steps back through the last 12 changes. Commands: `dsp`, `preset`,
`gain`, `maxout`, `fullsend`, `pan`, `cues`, `voice`, `pitch`, `formant`,
`robot`, `echo`, `reverb`, `bleed`, `drive`, `tone`, `bits`, `gate`, `eq`,
`preamp`, `stereo`, `bitrate`, `songlevel`, `queue`, `next`, `prev`,
`shuffle`, `clearqueue`, `undo`.

**Why no cable:** Module Elite runs inside the Discord client and Discord
captures the mic in native code, so it has to use VB-Audio Virtual Cable
(`CABLE Input` → `CABLE Output`) to get processed audio into a real call.
WD0021 is the client itself: it decodes the sound, applies the DSP to the
PCM and hands it straight to its own Opus encoder. Its encoder is always
2-channel Opus at 48 kHz, so panning survives the codec. No virtual device,
no patched Discord install and no ffmpeg are needed for the chain.

### Voice join fixed (2026-12-16) - Discord endpoint port + DAVE E2EE

- Reproduced the 15-second join failure with voice debug logs and found two
  causes introduced by Discord's voice backend:
  1. `VOICE_SERVER_UPDATE` now returns endpoints with a port
     (`c-bom09-...discord.media:2087`). The old `discord.js-selfbot-v13`
     stripped the port, dialled 443 and got close `4006 Session is no
     longer valid`.
  2. Discord now rejects voice identifies without DAVE/E2EE support with
     close `4017 E2EE/DAVE protocol required` (enforced since March 2026).
- Switched the Discord library to `discord.js-selfbot-youtsuho-v13@3.7.8`,
  a drop-in 3.7 fork with the endpoint-port fix and full DAVE support
  (`@snazzah/davey`, MLS session, `max_dave_protocol_version: 1`). Both
  `@snazzah/davey` and its Windows x64 native binding are packaged in the
  exe (`pkg.assets`) and esbuild marks `@snazzah/davey` external.
- Added a leave-first step when the account member is shown in a voice
  channel without our own connection, and detailed join-attempt logs.
- Verified on the real account: join now completes in about 1.2 s (was 3 x
  15 s timeout). The packaged `dist/wd0021-server.exe` joined an empty voice
  channel, played `Powerhouse x Disco` (Elite meter showed 191 processed
  frames), stopped and left with no errors. Also added
  `test/voice-compat.test.mjs` (port preserved + DAVE protocol version >= 1).
- Suppressed the fork's unused worker pool (workers cannot load scripts from
  pkg's snapshot) so login no longer logs "Worker stopped with exit code 1".

### Stale voice socket auto-rejoin (2026-12-16)

- `connectionHealthy()` now checks that the voice websocket is actually open
  (and the DAVE session is alive when Discord requires E2EE), not just
  `status === CONNECTED`. A dropped voice socket used to stay "connected",
  silently swallowing audio until the bot was manually kicked and rejoined;
  playback (`sound`, queue, live mic, play-all) now leaves/rejoins the
  channel automatically before starting again. Manager test covers a stale
  socket (`readyState: 3`) being replaced on play.

### All-bots playback + one-click song add (2026-12-16)

- **Play on all bots**: new SONG-tab controls: **▶ Play**, **▶ Play on all
  bots**, **⏹ Stop all**, plus a **play on all bots at once** checkbox
  (on by default). Clicking a queue row or a newly added song now plays on
  every online account in voice simultaneously (`POST /api/play-all`), with
  accounts that are not in voice skipped and reported. Commands:
  `playall [name] [loop]` and `stopall`.
- **+ Add songs** now auto-plays the first uploaded track right after the
  upload when the account is in voice (on all bots if the checkbox is on),
  refreshes the queue immediately, and adds explicit Play buttons so a new
  song does not need to wait for the queue to advance.
- **Stop all** (`POST /api/stop-all`, `manager.stopAllAudio()`) stops every
  online account without leaving voice; queue items and Play work again
  right after stopping (covered by API test).
- API test now covers play-all, stop-all, play-after-stop and queue-play;
  UI test checks the new buttons. 132 non-UI tests + 23 UI tests pass.

### Instant playback + Add songs in Elite DSP (2026-12-16)

- Old playback decoded the whole MP3/other file and ran the whole song
  through the DSP before the first packet: ~1 s wait for one MP3, much
  longer for long songs, plus big buffers that could cause GC audio
  glitches. Now every decoder is streamed:
  - MP3/Ogg/Opus/FLAC/AAC/M4A/WebM: `@audio/decode` chunked decoders read
    the file in 16 KB pieces and yield 4 KB PCM slices (21 ms, one Opus
    frame) through a stateful 48 kHz resampler (`src/pcm.js`).
  - WAV: `src/wav.js` pushes 4 KB slices from the file instead of one
    huge buffer.
  - Measured first chunk: MP3 9-13 ms when warm, WAV 2 ms (was ~967 ms
    for `Powerhouse x Disco.mp3` and 51 MB of PCM).
- Server startup now warms the Opus encoder (`src/warmup.js`, removes the
  ~500 ms first-encoder init) and the WASM decoders (`warmDecoders()`).
  First Play on the real account: action returned in 18 ms, first voice
  packet at 83 ms (MP3) / 14-23 ms (WAV).
- Elite DSP **SONG** tab has a **+ Add songs** button: pick one or more
  audio files (up to 25 MB each), they upload straight into `sounds` and
  are appended to the queue; click a queue row to play it now or let the
  queue advance automatically.
- Audio tests cover small-chunk streaming and streaming resampler
  continuity; 131 non-UI tests + 23 UI tests pass.

### Live microphone (new, no virtual cable)

- The account stage has a **Live mic** tile. The panel captures the mic
  (`getUserMedia`; the WD0021 window grants microphone permission to its
  own local panel automatically, a normal browser asks once) and streams
  48 kHz stereo PCM over the panel WebSocket.
- The server feeds those frames through the exact same Elite DSP chain
  (`startLiveMic` / `pushLiveMic` / `stopLiveMic` in `src/manager.js`)
  and straight into the account's Discord voice connection, so gain, EQ,
  APO presets, voice changer, reverb, bleed and pan apply to the real
  microphone in Discord with no VB-Audio cable and no patched client.
- Soundboard playback and live mic share one connection; playing a sound
  or Stop/Leave/Log out ends the live mic cleanly. Headphones recommended.

### APO config import (new)

- `src/apo.js` parses Equalizer APO / Peace text configs: `Preamp`, `Filter`
  (PK/PEQ/Modal, LS/LSC, HS/HSC, LP/LPQ, HP/HPQ, BP, NO/Notch, AP/AllPass,
  `Fc`, `Gain`, `Q`, `BW Oct`), `GraphicEQ`, `Bass`, `Treble`, `Include`
  (limited to the same folder) and reports skipped VST/DLL/Delay lines.
- `POST /api/elite/apo` with `{ text, name }` or `{ auto: true }` (reads
  `C:/Program Files/EqualizerAPO/config/config.txt` when present) applies
  the bands, preamp and EQ on/off as one undoable Elite change. Bands can
  boost or cut (up to +/-24 dB each, preamp -60..+60 dB, 32 bands max), so
  it can boost any frequency like APO does.
- The EQ tab has **Import APO config** (file picker) and **Auto-detect
  APO** buttons; imported bands show up as editable rows and a saved APO
  label.

### Chat spam (one account)

- On each account page there is a **Chat spam** box.
- You type a channel ID, a message, and a delay in seconds.
- **Start spam** sends the message again and again in that channel until
  you press **Stop**, the account logs out, or Discord refuses a send.

### Multi spam (all bots)

- There is a **Multi spam · all bots** card above the command console.
- You type one channel ID, one message, and one delay.
- **Start all bots** makes every online account send the message in that
  channel. Offline accounts are skipped.
- **Stop all** stops every account at once.

### Tests and build

- Latest build: `dist/WD0021.exe` (101,162,993 bytes, 2026-12-16 02:38)
  and `dist/wd0021-server.exe` (84,857,213 bytes, 02:38). Adds streamed
  audio decoding (4 KB / 21 ms slices, stateful 48 kHz resampler),
  WAV async streaming, Opus + WASM decoder warm-up before the port opens,
  and **+ Add songs** in the Elite DSP SONG tab. Packaged server latency
  checked: first WAV play 28 ms, first MP3 play 43 ms, stop 10-125 ms
  (was ~0.5-3 s + 51 MB decode before playback). Tests: 131 non-UI pass
  (31 API, 25 elite, 44 manager, 2 voice-compat, 16 audio, loudness,
  qrclient) and `test/ui.test.mjs` alone 23/23.

  and `dist/wd0021-server.exe` (84,882,534 bytes, 01:47). Voice join now
  works with Discord's endpoint port + DAVE E2EE (fork 3.7.8 + bundled
  `@snazzah/davey`); the new exe logged in as `account 1` and is running
  at `http://localhost:8021`. Verified on the real account: join in 1.8 s,
  played `Powerhouse x Disco` in an empty voice channel, stop and leave OK,
  no worker errors in `app.log`. Tests: 129 non-UI pass (31 API, 25 elite,
  44 manager, 2 voice-compat, audio, loudness, qrclient) and
  `test/ui.test.mjs` alone 23/23. Run test files one group at a time; two
  Playwright/API runs in parallel interfere with each other.

  and `dist/wd0021-server.exe` (84,108,443 bytes, 23:50). Adds gain
  presets up to ANNIHILATION 5000000x, preamp trim, 32-band EQ, Equalizer
  APO / Peace config import (`POST /api/elite/apo`, EQ tab buttons), the
  Live mic tile + WebSocket PCM stream through the same Elite chain, and
  the desktop microphone permission grant for its own local panel.
  Tests: 127 non-UI tests pass (25 elite, 44 manager, 31 API, audio,
  loudness, qrclient); `test/ui.test.mjs` alone 23/23. Packaged server
  selftest passes (`opusscript: ok`, `opus encoder: ok`) and the packaged
  `/api/elite/apo` returned `preampDb: 6`, 1 band, EQ on.

- `test/elite.test.mjs` covers the Elite DSP chain: clamps/presets, pan law
  (including LEFT/RIGHT silence, BOTH mono level, BACK not silent), pitch /
  formant / robot, echo tail, reverb tail, gate, all bleed shapes, EQ,
  limiter ceiling, stereo options, queue auto-advance, commands and undo.
- Full `npm test` on 2026-12-15 23:13 passed **143/143** (0 failed, 63.6 s)
  with no other test running. `test/ui.test.mjs` alone is 23/23, including
  the Elite DSP panel test. (Earlier failures were port clashes from two
  test runs at once, plus one real UI bug below.)
- Real panel bug found and fixed during that run: after an account was
  deleted, the Elite meter poll kept calling
  `/api/accounts/<deleted>/meter` (HTTP 400, browser console error). The
  poll now stops before deleting and whenever the account is gone or no
  longer selected (`public/app.js`, `stopMeterPoll`).
- `dist/WD0021.exe` (95.7 MB, 100,391,353 bytes) was rebuilt on 2026-12-15
  23:09 with the Elite DSP chain, voice PCM re-join fix, WASM format
  decoders, spam fixes and the meter-poll fix. `dist/wd0021-server.exe`
  (84,085,927 bytes) is the headless server of the same build. The exe was
  started again at 23:11; `account 1` (atomicizer) logged in and is online.
- A 5 MB dummy upload left in `sounds/` by a timed-out API test
  (`big-1797354312340.mp3`) was deleted before the build, so it is not
  inside the exe's built-in sounds. The built-in pack is the 8 real sounds.

## What is still to be done

1. **Test sounds by ear on a real account (needs you).**
   The newest `dist/WD0021.exe` (95.7 MB, built 23:09) is running with
   `account 1` online. Pick the account, join a voice channel, press a
   sound, and listen with your own ears (or a second device in the
   channel). Try the Stop button right after. Then try the Elite tabs
   (pan LEFT/RIGHT, voice DEMON, bleed HOSTILE) on a real call and confirm
   what listeners hear. The chain is measured in tests, but nobody has
   listened to it in a real Discord channel yet.

2. **Re-add accounts 2, 3 and 4 if you want them back.**
   Their tokens no longer work. Log in again through the login window.

3. **Test on a clean PC (for your friend).**
   Not done yet. Things to expect there:
   - Windows may warn that the .exe is not signed ("More info → Run anyway").
   - Microsoft Edge WebView2 must be installed (most Windows PCs have it).
   - The .exe is about 95.7 MB. That is too big for a normal Discord
     upload; send it another way (USB stick, cloud drive, etc.).

4. **Codec note in the packaged exe.**
   The packaged exe reports `@discordjs/opus` missing and falls back to the
   pure-JS `opusscript` codec; `opus encoder: ok` still passes. That is
   expected for the single-file build.

Checked on 2026-12-15 and no longer open: both spam boxes and the Elite
card were looked at on screen (browser screenshots at 1440 and 1100 px,
no overflow) and are covered by the UI tests; the login log shows the
healthy token path (see Login above).

## Module Elite / package.rar review (2026-12-15)

`Downloads/YOO/Module Elite/package.rar` was extracted to a temp folder and
scanned; the extracted copy was removed afterwards.

- Windows Defender (signatures 1.467.10.0) custom scan of all 66 files:
  **no threats found**.
- The rar has six variants (`x1`, `x2`, `x10`, `x16`, `x24`, `x1000`). All
  six share one identical `index.js` — the stock Discord voice wrapper with
  no obfuscation, eval, webhook or network code. `ffmpeg.dll`,
  `audio_effects_helper.exe`, `gpu_encoder_helper.exe`, `mediapipe.dll` and
  the `.tflite` files are identical across variants and carry valid
  Authenticode signatures.
- Only `discord_voice.node` differs per variant (~650 bytes different from
  `x1`, same 14.4 MB size). Its Authenticode status is **HashMismatch**:
  the Microsoft/Discord signature is broken because the binary was patched
  after signing. `Module Elite/discord_voice.node` is byte-identical to
  the `x1000` variant. This is consistent with binary-patched gain modules,
  not with a clean Discord file. It was not executed here.
- Verdict: no malware was detected by the scan, but `discord_voice.node` is
  a modified, signature-broken binary; do not install it into your real
  Discord folder unless you accept the ToS/ban and tampering risk. None of
  its code was copied into WD0021; only the documented DSP ideas and the
  colour/preset tables were reimplemented in plain JS.

## Important notes

- Your real data is in `dist/data/` and your sounds are in `dist/sounds/`.
  Do not delete those folders.
- No git repo. Nothing is committed anywhere.
- Automating a user account can get the account banned by Discord.

### Ember Obsidian GUI + HUD customizer (2026-12-19)

- New obsidian/glass UI skin: deep glass cards, animated glossy buttons, tile sweep
  highlight, third background `Ember Obsidian` (`public/assets/hud-bg.jpg`), emblem logo
  (`public/assets/hud-emblem.png`), hero banner art (`public/assets/hud-banner.jpg`).
- Live top HUD bar (`#hudBar`) with online count, server total, memory/uptime, selected
  account and owner target.
- **HUD CUSTOMIZE** modal: 11 skins (EMBER, CYBER, TOXIC, ROYAL, ICE, GOLD, SUNSET, NEON,
  RGB FADE, RGB PULSE, RGB WAVE), animation FADE/PULSE/WAVE, speed CHILL/NORMAL/FAST/HYPER,
  style NEON/GLASS/MINIMAL, live preview, reset to EMBER. Persisted in `localStorage`
  (`wd0021-hud-anim`, `wd0021-hud-speed`, `wd0021-hud-style`).
- **THEME ›** cycles HUD skins; all buttons/thumbnails wired.

### Owner auto-friend + automatic server invites (2026-12-19)

- Settings fields `autoFriendOwner` (default true), `ownerFriendId` (blank = first owner ID)
  and `autoJoinInvites` (list of invite links/codes).
- On account login: auto-send friend request to the owner (or accept incoming), never
  duplicates; auto-join every invite in `autoJoinInvites` via `client.acceptInvite`.
- Account page **Owner link & servers** card: friend status chip, manual "Send friend request
  to owner", "Join server" for selected account, and "All online" (`POST /api/join/all`).
- Manager: `sendOwnerFriendRequest`, `joinServer`, `joinServerAll`, `ownerFriendTarget`,
  `inviteCode`; actions `friend-owner` and `join-server`.
- Tests added in `test/manager.test.mjs`, `test/api.test.mjs`, `test/ui.test.mjs`.

### Profile Studio (2026-12-19)

- New **Profile Studio** modal (`#profileModal`) opened from the 👤 button in the account header.
  Edits avatar (upload/remove with live preview), display name, bio/about me, pronouns, accent
  colour, banner (upload/remove) and username + current password.
- Server: `POST /api/accounts/:id/profile` and action `profile`. Manager `updateProfile` validates
  all fields first (display name <=32, bio <=190, pronouns <=40, hex accent, image data URL <=8 MB,
  username rules + password for username), applies only supplied fields through `client.user`
  (`setGlobalName`, `setAboutMe`, `setPronouns`, `setAccentColor`, `setAvatar`, `setBanner`,
  `setUsername`), reports per-field errors without aborting other fields, logs and updates panel
  state. Login now snapshots display name, bio, pronouns, accent colour and banner.
- UI shows changed display name/bio in the hero; mock client implements the profile methods and
  records edits. Tests added in `test/manager.test.mjs`, `test/api.test.mjs`, `test/ui.test.mjs`.

### Presence Studio, Playlists, Tags/Notes/Search (2026-12-19)

- Presence per account (`status`, `activityType`, `activityText`) with validation, stored in
  `accounts.json`, auto-applied after login, shown in hero chips. APIs: `POST /api/accounts/:id/presence`,
  `POST /api/presence/all`, action `presence`. Profile Studio now has a PRESENCE / ACTIVITY box
  with an apply-to-all-online option.
- Saved Playlists in `data/playlists.json`: save/edit/delete/play-on-account/play-on-all-online,
  pruned when sounds are deleted. APIs: `GET/POST /api/playlists`, `DELETE /api/playlists/:id`,
  `POST /api/playlists/:id/play-all`; new Playlist Studio modal from the hero.
- Account `tag` (max 24) and private `note` (max 500) saved in `accounts.json`; editable in the
  account modal, shown in the sidebar/hero; sidebar search + All/Online/Offline filter.
- Mock client implements `setPresence`/`setStatus`/`setActivity`; tests added across
  `test/manager.test.mjs`, `test/api.test.mjs`, `test/ui.test.mjs` (all passing).


### Robust save system (2026-12-19)

- `src/store.js` rewritten into a crash-safe save engine: atomic writes (temp + fsync + rename,
  Windows lock retries), `.bak` last-good copy, rolling timestamped backups in `data/backups/`
  (25 per file), automatic corruption recovery with broken-copy preservation and logged
  recovery events, UTF-8 BOM / UTF-16 / trailing-comma tolerant parsing, and self-backing-up
  `secret.key` recovery.
- Snapshots bundle accounts + settings + playlists (`data/backups/snapshots/`, manual and an
  automatic startup snapshot), with restore/delete APIs and panel controls.
- Export/import bundles: plain (tokens stripped), passphrase-encrypted AES-256-GCM + scrypt
  (tokens included), merge/replace modes, and legacy shapes (bare accounts/settings/playlists
  files or `{ accounts, settings, playlists }` dumps).
- Read-only app folder falls back to `%LOCALAPPDATA%\WD0021\data` (then temp) so the exe
  works from Program Files / locked USB / any friend's PC.
- Settings modal has a **Save system** box: status, Create snapshot, Export backup, Import
  backup with mode + passphrase, snapshot list (Restore/Delete), and per-file "Restore last".
- APIs: `/api/save/info`, `/api/save/snapshots`, `/api/save/snapshots/:id/restore`,
  `/api/save/backups/restore`, `/api/save/export`, `/api/save/import`.
- Tests: `test/store.test.mjs` (16) + `test/save-api.test.mjs` (7) and a UI snapshot test.


**New exe built 2026-12-19 13:51:** `dist/WD0021.exe` (101,446,907 bytes, 96.7 MB) and
`dist/wd0021-server.exe` (85,143,392 bytes, 81.2 MB). Packaged server smoke test passed:
selftest (`opusscript: ok`, `opus encoder: ok`), `/api/save/info` reports v2 atomic saves,
snapshot create and plain export work inside the exe. Test groups all pass sequentially:
store 16, save-api 7, api 38, ui 30, manager 56, elite 25, audio 16, loudness 7, qrclient 6,
voice-compat 2 (note: `npm test` runs files in parallel and can hit port/startup clashes on
this machine; run files one at a time as before).


### Captcha solver + quick avatar/username buttons (2026-12-19)

- `src/captcha.js`: CaptchaService wired as `captchaSolver` on every Discord
  client. Manual panel popup hCaptcha (modal `#captchaModal`, `rqdata` forwarded,
  resolve/cancel APIs) plus optional auto-solve providers 2captcha / capsolver /
  anticaptcha / capmonster with API key, polling, timeout and panel fallback.
- Patched `discord.js-selfbot-youtsuho-v13` RequestHandler/APIRequest to pass
  `X-Captcha-Key`, `X-Captcha-Rqtoken`, `X-Captcha-Session-Id` on retry and to
  tolerate non-array `captcha_key` (`tools/patch-captcha.mjs`, postinstall +
  build-exe step).
- Friend request, invite join / auto-join and profile edits label the pending
  captcha action, cancel on logout/disconnect, and surface helpful captcha
  errors; friend requests no longer hide a captcha failure.
- Settings → CAPTCHA SOLVER box (provider, API key, timeout, fallback toggle).
- Hero actions now include **🖼 Change avatar** and **✏ Change username**
  buttons opening Profile Studio focused on the right field; profile edits stay
  captcha-aware.
- Tests: `test/captcha.test.mjs` 11, `test/captcha-manager.test.mjs` 10,
  `test/captcha-api.test.mjs` 7; UI test added for captcha settings + quick
  buttons (31/31 UI pass).


**New exe built 2026-12-19 15:05:** `dist/WD0021.exe` (101,476,753 bytes, 96.8 MB) and
`dist/wd0021-server.exe` (85,171,503 bytes, 81.2 MB) include the captcha solver
(manual panel popup + 2Captcha/CapSolver/Anti-Captcha/CapMonster auto-solve), the
patched captcha retry headers (key + rqtoken + session id), and the quick
Change avatar / Change username hero buttons. Packaged server smoke test passed:
mock friend request opened a pending captcha (`api-friend-site`), POST
`/api/captcha/:id` resolved it and the friend action finished `sent`; captcha
settings returned `manual`. Test groups pass: captcha 11, captcha-manager 10,
captcha-api 7, api 38, ui 31, manager 56, store 16, save-api 7, elite 25,
qrclient 6.


### Captcha popup loop fix (2026-12-19)

- `RequestHandler.js` (and `tools/patch-captcha.mjs`): after a solved captcha is
  sent, a second challenge on the same request no longer calls the solver again
  (previously `captchaRetryLimit: 5` could reopen the modal 5 times in a row). It
  logs the rejection and throws "Discord did not accept the captcha answer. Wait
  a few seconds and try the action again.".
- `captchaHelpText` recognizes the rejected-answer message and returns it without
  double-wrapping; if Discord keeps challenging *new* actions, that is account
  rate/risk flagging — slow down or use an auto-solver.
- `CaptchaService`: pending entries carry `invisible` and `fallbackNote`;
  `cancel(id, reason, { allForAccount: true })` clears all prompts for that
  account (used by the panel Cancel / Escape path), so concurrent captcha
  requests don't keep the modal open one after another.
- Panel UI renders invisible challenges (`size: 'invisible'` + `hcaptcha.execute`)
  and explains when the panel popup is a fallback from a failed auto-solver.
- Tests: `test/captcha.test.mjs` 12 pass (new invisible/fallback/cancel-all and
  rejected-answer cases), captcha-manager 10, captcha-api 7.


**Rebuild after captcha loop fix (2026-12-19 15:46):** `dist/WD0021.exe`
(101,474,771 bytes) and `dist/wd0021-server.exe` (85,168,755 bytes). The user's
app was open while building, so the old exe was renamed to
`dist/WD0021.prev.exe` and the new exe copied into `dist/WD0021.exe`; restart
WD0021 to load it (the old `prev` file can be deleted after closing). Build
script now does this automatically. Verified: captcha test 12, manager 10, API 7,
UI 31 pass; packaged server smoke test starts and cancel-all returns `cancelled: 1`.


### Critical captcha fix: `captchaKey2` TDZ bug (2026-12-19 17:04)

User logs showed `Cannot access 'captchaKey2' before initialization` for friend
request, join server and profile edits. Cause: in `RequestHandler.execute`, the
patched guard read parameter `captchaKey` before an inner block-scoped
`const captchaKey` (esbuild renamed both to `captchaKey2`), so every challenge
threw a TDZ ReferenceError before the solver/popup was called. Renamed the inner
local to `solvedCaptchaKey` in `node_modules` and in `tools/patch-captcha.mjs`
(idempotent third step). Added a runtime RequestHandler test: solver runs once,
retry carries key/rqtoken/session id, and a second challenge throws the
"Discord did not accept the captcha answer" error instead of looping.
Rebuilt `dist/WD0021.exe` (101,476,563 bytes) and `dist/wd0021-server.exe`
(85,171,326 bytes); packaged smoke test pending->manual resolve->friend action
sent 200. Tests: captcha 13/13. Presence uses the gateway (`setPresence`) and has
no captcha flow; logs confirm presence updates applied.

### hCaptcha `rqdata` fix + random multi-message spam (2026-12-20)

- Friend requests, invite joins and profile edits were challenged by Discord and
  every solved captcha was rejected. Cause found: the panel passed `rqdata` inside
  `hcaptcha.render()`, but hCaptcha ignores it there. Discord's enterprise
  `captcha_rqdata` must be set with `hcaptcha.setData(widgetId, { rqdata })`
  (and `hcaptcha.execute(widgetId, { rqdata })` for invisible challenges).
  Fixed in `public/app.js` for both the API captcha popup and the QR login
  captcha; the non-existent `host=discord.com` script parameter was removed.
  Verified in Chrome that the widget renders, the modal shows and `setData`
  accepts `{ rqdata }`; a real solved captcha still needs a human.
- Profile errors now use readable field names ("display name" instead of
  "displayName") in the log and the popup.
- Multi spam takes several messages (one per line): every send picks one line at
  random. API accepts `texts: [...]` or a `text` with line breaks; one-account
  spam uses the same code. Checked with the mock client: 4 sends, all random
  picks from the list.
- Rebuilt `dist/WD0021.exe` and `dist/wd0021-server.exe`.
### Per-message delay, live counts, invite retry, browser captcha (2026-12-20)

- Multi spam lines can have their own delay: `message | 5` waits 5 s after that
  send; a line without it uses the number box. The spam loop now uses a chained
  timer instead of a fixed interval so each message keeps its delay.
- The Multi spam card shows a live count of messages sent per bot (kept after a
  stop as the last totals). `src/manager.js` `startSpam` already tracked `sent`.
- Invite joins retry the same invite once after a captcha failure (default wait
  2.5 s, `WD0021_JOIN_RETRY_MS`). The log now lists the captcha fields Discord
  sent (`describeCaptchaFields` in `src/captcha.js`), both when the captcha is
  created and when an invite error carries `err.captcha`.
- Captcha popup has a **Solve in browser** button. `POST /api/captcha/:id/browser`
  opens `http://localhost:PORT/?captcha=<id>` in Chrome (falls back to the default
  browser); the pending captcha stays on the server, so the new tab shows the same
  popup and finishes the action.
- Checked: `test/manager.test.mjs` 56/56, `test/captcha-api.test.mjs` 7/7, the
  line parser, the new route (400 for an unknown id), and in Chrome that the
  button, the counts element and the hint are on the page with no JS errors.
  Not checked: a live per-bot count during real spam, a real invite retry, and
  the Chrome window itself on this PC.
- Rebuilt `dist/WD0021.exe` and `dist/wd0021-server.exe`.
- Note: during the 2026-12-20 testing the saved token of `account 1`
  (atomicizer) became invalid (Discord returned 401 "An invalid token was
  provided"), probably because of the repeated manual API probes. Log the
  account in again (QR or token) in the panel; the account entry is still there.
