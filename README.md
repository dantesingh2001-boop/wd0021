# WD0021

Multi-account Discord control panel with voice and soundboard.

- Add many accounts, they save to disk and log in again when the panel starts.
- Control each account from the panel or from chat commands.
- Each account has its own voice controls in the panel: join, move, mute, leave, play a sound, stop.
- Accounts reconnect by themselves when the connection drops.
- Account tokens are encrypted on disk.
- Per-account volume, sound loop and "rejoin voice after login".
- Glass UI with a female anime background, OriginOS-style tiles and three accent colours.

## Run the app (no Node, no browser)

`dist/WD0021.exe` is one file of about 92 MB. Double-click it and the panel opens in its own
window, like any other Windows program.

- No browser and no console window: the panel runs inside an embedded Edge WebView2 window.
- The window has a normal title bar, taskbar entry and icon. **F5** reloads, **F11** full screen,
  **Ctrl+O** opens the same panel in your browser, and closing the window stops the server.
- It makes a `data` folder and a `sounds` folder next to the exe and keeps using them, so
  accounts, sounds and settings stay put between runs. Keep the exe where it is.
- The window and the file have their own icon (`desktop/app.ico`, built from
  `desktop/icon-source.jpg`).
- The node server is packed inside the exe and written to
  `%LOCALAPPDATA%\WD0021\server\` the first time. The port (8021) is only opened on this PC.
- The panel UI is still a web page, because it is served from the same machine only; nothing is
  reachable from outside unless you open the port yourself.
- Windows may warn about an unknown publisher because the file is not signed. Choose "More info".
- Windows needs the Edge WebView2 runtime (`msedgewebview2`), which is already on Windows 10 and
  11. If it is missing, the app offers to open the panel in your browser instead.
- Sharing it with someone else works: see **Sharing the exe** below.

### ELITE skin + Electron window

- The panel now wears the **WD0021 ELITE** look: Orbitron / Rajdhani / Share Tech Mono fonts,
  neon pink + cyan accents, glass cards and a crossfading **anime / Marvel / DC wallpaper
  slideshow** (26 images in `public/assets/bg`, 11 s per slide, random order). `◐` in the topbar
  skips to the next wallpaper. The skin lives in `public/elite.css` + `public/elite.js`, loaded
  after the original `style.css` / `app.js` so nothing in the panel code changes.
- **Electron host:** `wd0021-electron.bat` (or `electron-panel/`) opens the same panel in a
  frameless Electron window with its own min / max / close buttons, drag strip and the ELITE
  skin. It reuses the Electron runtime from the WD0021 ELITE deck (`panel\electron\electron.exe`)
  and starts `server.js` by itself when the panel is not running yet.
- **Token identity:** the login window captures the browser headers (`X-Super-Properties`, UA,
  sec-ch-ua, cookie) with the token; the selfbot client sends that same identity on REST and the
  gateway WebSocket so Discord does not invalidate a freshly logged-in token. Rebuild the exe
  (`npm run exe`) after changing `src/identity.js` or the desktop login form.

### Sharing the exe

`dist/WD0021.exe` runs on another Windows PC as a single file — no install, no Node, no .NET
runtime, nothing to put next to it:

- **Windows 10 or 11, 64 bit.** It is a self-contained x64 build; it also runs on ARM Windows
  under emulation.
- **Edge WebView2 runtime**, already present on Windows 11 and virtually every Windows 10. If it
  is missing the app offers to open the panel in the normal browser instead.
- **Unsigned file.** Windows SmartScreen shows "Windows protected your PC" → *More info* →
  *Run anyway*. If it was downloaded, right-click the exe → *Properties* → *Unblock* first.
  Some antivirus tools flag packers and account-automation tools heuristically; that is a false
  positive, but it does happen.
- **Loopback only.** The panel listens on `127.0.0.1:8021`, so nobody else on the network can
  reach it, and Windows does not ask about the firewall. Set `WD0021_HOST=0.0.0.0` if you really
  want to open it to your LAN (not recommended: the panel can control accounts).
- **Data stays local.** `data/` and `sounds/` are created next to the exe. In a read-only
  folder (for example `C:\Program Files`) the app falls back to
  `%LOCALAPPDATA%\WD0021\data` instead of failing.
- **Never share your `data/` folder.** It holds `accounts.json` (encrypted tokens) and
  `secret.key`, which is the key for them. Ship the exe alone; every person adds their own
  accounts, with their own phone for the QR login.

### Installers (Windows and macOS)

GitHub Actions builds both installers and puts them on the Releases page
(https://github.com/dantesingh2001-boop/wd0021/releases). Run the workflow from the
Actions tab (**Build installers → Run workflow**) or push a tag such as `v1.0.1`.

- **Windows:** `WD0021-Setup-1.0.1.exe` installs per user to
  `%LOCALAPPDATA%\Programs\WD0021` (no admin). It adds Desktop and Start Menu
  shortcuts, `WD0021.exe`, `ffmpeg.exe` and the default sounds, and registers an
  uninstaller in Apps & Features. Uninstall keeps `data/` unless you say No to keep.
  Build it locally with `npm run installer:win` after `npm run exe`.
- **macOS:** `WD0021-1.0.1-universal.dmg` holds one universal app for Intel and
  Apple Silicon. Drag WD0021 to Applications and open it. It runs the Electron
  window, the packed server and ffmpeg; accounts and settings stay in
  `~/Library/Application Support/WD0021`. The app is not signed/notarized, so the
  first open needs right-click → Open (or System Settings → Privacy & Security →
  Open Anyway). Build it on a Mac with `npm run installer:mac`.

### Builds

```bash
npm run exe            # dist/WD0021.exe  (desktop window app, embeds the server)
npm run exe:server     # dist/wd0021-server.exe (headless server, opens the browser)
npm run installer:win  # dist/installers/WD0021-Setup-1.0.1.exe (needs npm run exe first)
npm run installer:mac  # dist/mac/WD0021-1.0.1-universal.dmg (run on macOS)
npm run icon           # desktop/app.ico from desktop/icon-source.jpg (6 sizes)
```

`dist/WD0021.exe` is the whole app in one file: copy it anywhere on its own and it still works
(it writes `data/` and `sounds/` next to itself). `dist/wd0021-server.exe` is not needed by it.

`npm run exe` needs the .NET SDK and builds the C# window host in `desktop/`.
`dist/wd0021-server.exe` can still be double-clicked on its own; it prints its URL and opens
your browser.

## Run from source

```bash
npm install
npm start
```

Open http://localhost:8021

The server must stay open. The accounts live inside this Node process.

## Add an account

### With a QR code (no token, recommended)

1. Click **+ Account** in the top bar.
2. Click **Log in with a QR code instead**.
3. On your phone open Discord → **Settings → Scan QR Code** and scan the code in the panel.
4. Accept the login on the phone.

The account is created by itself, named after the Discord user, and logged in. The token never
leaves this machine and is never shown — it goes straight into the encrypted account file.

Under the hood this is Discord's remote-auth flow (`src/qrlogin.js`), written out in full: the
app opens `wss://remote-auth-gateway.discord.gg`, does the RSA handshake, gets a
`discord.com/ra/<fingerprint>` URL, draws it as a QR code, and waits. Scanning with your own phone
is what authorises it, so nobody can hijack the session, and the code expires after about five
minutes. Rejecting on the phone cancels it.

It is our own client rather than the one inside `discord.js-selfbot-v13`, so a failure is
reported instead of silently ending with an empty token. Every step lands in the panel log:

```
QR login: code ready, waiting for a phone to scan it
QR login: scanned by yourname
QR login: Discord asks for a captcha (hcaptcha). Solve it in the panel to finish.
QR login: captcha answered, finishing the login
QR login: token received
```

### The captcha step

Discord does not hand over the token after a scan alone. It sends a captcha request, and the
same login only finishes when the captcha is solved. This is not a panel bug: the official
client shows the same puzzle.

1. Scan the code. The panel says **Discord asks for a captcha**.
2. A captcha box appears under the QR code. Solve it.
3. The panel sends the answer to Discord with the same login ticket and the account is added.

The captcha must be solved within about four minutes, or Discord drops the login. If the box
stays empty or says it could not start, add the account with its token instead: the token login
does not need a captcha.

If something goes wrong you get `QR login failed: ...` with the HTTP status and the body Discord
sent (for example `HTTP 403: Invalid remote authentication ticket`). Set `WD0021_QR_DEBUG=1`
before starting to also log the gateway protocol lines.

Things that make a scan fail, in order of likelihood: using the phone's camera app instead of
Discord's own scanner (**Discord → Settings → Scan QR Code**), scanning a code from an older,
closed window, or waiting longer than the session allows. Press the button again for a fresh code.

When the phone approves, the panel writes `Account "name" added with a QR code login.` and the
account shows up in the list. If the captcha box does not appear or fails to start, use the
token login for that account.

### With a token

1. Click **+ Account** in the top bar.
2. Type a label and paste the account token.
3. Keep "Log in when the panel starts" checked.

The panel shows the account status: `online`, `connecting`, `error`, or `voice` (in a voice channel).

> This uses account (user) tokens through `discord.js-selfbot-v13`, because bots cannot use a
> soundboard or act as a normal user. Automating a user account can get the account banned.
> Use accounts you can lose. Voice/soundboard needs a user account. Accounts never send
> messages or text: commands only react to the command message, and there is no text-send feature.

## Control from chat

Send a command in any channel where that account can read. Default prefix is `!wd` (change it in Settings).

Commands never write text in chat; the account only adds a reaction to the command message.

| Command | Action |
| --- | --- |
| `!wd join [voice channel]` | Join a voice channel (default: your current channel) |
| `!wd move <voice channel>` | Switch to another voice channel |
| `!wd leave` | Leave voice |
| `!wd mute` / `!wd unmute` | Mute or unmute the microphone |
| `!wd sound <name> [loop]` | Play a sound in the voice channel, or loop it |
| `!wd play [name] [loop]` | Play your own sound (the one set in Settings) |
| `!wd sounds` | List sound names |
| `!wd stop` | Stop the sound |
| `!wd status` | Show that account status |
| `!wd help` | Command list |

Security: commands from other people are ignored unless their user ID is in **Settings → Owner user IDs**,
or the message is in the **control channel ID**.

## Control from the panel

The command console at the bottom runs the same commands for **All accounts** or one account,
for example `join`, `sound boom`, `status`.

Each account also has tiles: **Join voice** (opens the channel picker), **Leave voice**,
**Play board**, **Stop audio**, **Mute/Unmute**, plus the soundboard.
The account list has small join and leave buttons when you move the mouse over an account.

Below the tiles: a **volume** slider (0-200% for that account) and **Rejoin voice after login**.
The soundboard has a **loop** switch. The top bar shows the panel uptime and memory use.

## Sounds

`npm run sounds` builds the default pack (boom, airhorn, ding, whoosh, riser, error, pluck, bass).

Add your own: click **+ add sound** on the account page, or copy files into `sounds/`
(mp3, wav, ogg, m4a, flac, opus, webm).

### Your own sound and the play command

1. Open **Settings → Your own sound for the play command**.
2. Click **Upload mine** and pick an audio file on your PC. It is saved in `sounds/`.
3. The file becomes your play sound. Choose another one from the same list at any time.

Then use one of these to play it in the voice channel the account is in:

- the **Play my sound** tile on the account page;
- `play` (or `play loop`) in the console;
- `!wd play` in chat.

`play <name>` plays a different file once, without changing your play sound. If the file is
deleted, the play sound is cleared, and the panel asks for a new one.

WAV files at 48 kHz, 2 channels, 16 bit play without any extra program. The panel reads them
with its own small decoder. MP3 files also play in the `.exe`: `src/mp3.js` decodes them with a
small WASM decoder and resamples to 48 kHz. Ogg Vorbis, Ogg Opus, FLAC, M4A/AAC and WebM play
in the `.exe` too: `src/formats.js` decodes them with small WASM decoders (`@audio/decode`) and
turns them into 48 kHz stereo PCM. The format is read from the file itself, so even a file with
the wrong extension plays. WAV files with another sample rate or channel count are handled the
same way. Formats outside that list still need `ffmpeg` on your PATH.

## No text sending

Text sending, chat spam and multi-spam were removed completely: the panel, API and commands have
no way to make an account write a message. Accounts only join voice, play sounds and react to
chat commands. This keeps accounts from being flagged for automated text.

## Loudness stage

Panel audio is processed before it goes into the voice channel, the same idea the Module Elite
voice module applies to the Discord client: push the level up to a target, then hold the peaks
under a ceiling with a soft clipper. It runs in Node on the PCM stream (`src/loudness.js`), so it
works for every account without a patched Discord client or a virtual cable.

| Mode | What it does |
| --- | --- |
| `off` | file as it is |
| `studio` | flat and clean: light leveling to about -16 dBFS RMS, peaks under -1 dB, no drive, no clipper |
| `clean` | evens out quiet sound files to about -18 dBFS RMS, peaks under -1.5 dB |
| `loud` | -13 dBFS RMS, a little drive and soft clipping |
| `elite` | -8.5 dBFS RMS, +7 dB drive, soft clip to 0 dB (the loud one) |

Default is `studio`. Change it in **Settings → Loudness stage for panel audio**, from the console
(`loudness clean`), or in chat (`!wd loudness off`). It never digitally clips past the ceiling,
but it is a big gain: quiet files get boosted a lot, so the sound is squashed rather than clean.

The gain is applied to the PCM stream, not to your mix, so it cannot be applied to live
microphone audio — only to sounds the panel plays.

## Elite DSP chain (no virtual cable)

Every account page has an **Elite DSP** card. It is the Module Elite voice chain rebuilt in
pure JavaScript on the panel's own PCM path (`src/elite.js`, `src/elite-fx.js`,
`src/elite-room.js`, `src/elite-dsp.js`):

```
gain -> EQ -> gate -> voice changer -> echo -> bleed/distortion -> soft clip
     -> reverb send -> pan (stereo + mono-safe cues) -> stereo-linked limiter -> Opus
```

**Why no cable is needed here.** Module Elite runs inside the Discord client's renderer. Discord
captures the microphone in native code outside that JS, so the only way its effects can reach a
real call is a virtual audio cable (VB-Audio `CABLE Input` / `CABLE Output`) plus changing
Discord's input device. WD0021 is the client itself: it decodes the sound, processes the PCM and
hands it straight to its own Opus encoder, so the same DSP works for every account with no
virtual device, no patched Discord install and no ffmpeg. The encoder is already opened as 2-channel
Opus (48 kHz), so LEFT/RIGHT/FRONT/BACK are carried in the audio instead of being summed to mono.

| Tab | What you can do |
| --- | --- |
| **GAIN** | 17 presets STOCK 1x -> LOUD 4x -> MENACE 8x -> ABYSS 20x -> APOCALYPSE 60x -> INSANE 1000x -> NUKE 5000x -> DEAFEN 10000x -> MELTDOWN 20000x -> BLACKOUT 30000x -> OBLIVION 40000x -> EXTINCTION 50000x -> SUBZERO 100000x -> SINGULARITY 250000x -> OMEGA 500000x -> TOTALITY 1000000x -> ANNIHILATION 5000000x, log slider 1-5000000x, **MAX OUT**, **FULL SEND**, safety lock (clamps to 8x), live peak/RMS/limiter meter |
| **PAN** | NORMAL / LEFT / RIGHT / BOTH / FRONT / BACK, mono-safe cues (high-shelf tilt + early reflection), stereo send on/off, Opus bitrate 64–512 kbps (default 256), FEC off. LEFT/RIGHT silence the far side; BOTH is −3 dB per side; BACK is −0.35 on the right with a 3 ms delay so a mono listener gets about −5 dB instead of silence |
| **VOICE** | 12 presets CLEAN / DEEP / DEMON / ANIME / CHIPMUNK / ROBOT / MONSTER / ALIEN / DOUBLER / CAVE / CATHEDRAL / GHOST; pitch −12..+12 st, formant −12..+12 st (three-resonator approximation), robot ring modulator 40 Hz, echo 20–1000 ms / feedback / mix, reverb room / hall / plate / shower / church / stadium with decay, damp, pre-delay, mix, low cut |
| **BLEED** | shapes soft / hard / fold / crush / bleed, presets WHISPER / ELECTRIC / LEAK / HOSTILE / MELT, drive, tone, bits, mix, whistle comb feedback, bleed gate + threshold |
| **EQ** | on/off, preamp trim -60..+60 dB, presets Loud + Clear / Broadcast / Deep Radio / Clarity Max / Warm Bass Voice / Flat, up to 32 editable bands (type, freq, gain -24..+24 dB, Q), add / remove band, **Import APO config / Auto-detect APO**: reads Equalizer APO / Peace configs (Preamp, Filter PK/LS/HS/LP/HP/BP/NO/AP, BW, GraphicEQ, Bass/Treble, Include) and runs them in our DSP with no APO install and no DLL; VST/DLL lines are reported as skipped |
| **SONG** | song level 0–400%, song queue (add, play, Next, Prev, Shuffle, Clear, auto-advance when a song ends) |

**LOOK** in Settings has the 16 Elite HUD colour variants (Neon Reaper, Cyber Ice, Blood Moon, ...
Sakura Storm) plus **RGB CYCLE**; the colour is remembered in the browser and never touches audio.

### HUD customizer + Ember Obsidian GUI

The top HUD bar is now live and customizable: click **HUD CUSTOMIZE** (or **THEME ›** to cycle)
to pick from 11 skins — EMBER, CYBER, TOXIC, ROYAL, ICE, GOLD, SUNSET, NEON, plus three live RGB
modes **RGB FADE / RGB PULSE / RGB WAVE**. Each skin can use **FADE / PULSE / WAVE** animation,
a speed (**CHILL / NORMAL / FAST / HYPER**) and a **NEON / GLASS / MINIMAL** HUD line style.
The HUD shows online accounts, total servers, memory, uptime, selected target and the current
owner target. The panel also has a new obsidian/glass finish, animated glossy buttons, sweeping
tile highlights, a third background (**Ember Obsidian**) and an emblem logo. Themes and the HUD
style are stored in the browser (`localStorage`), while audio settings stay in `data/settings.json`.

### Owner auto-friend + automatic server invites

In **Settings**: turn **Owner auto-friend** on (default) and each account that logs in sends a
friend request to **Owner friend user ID** (if blank, the first **Owner user ID** is used).
Already-friends, pending-outgoing and incoming requests are handled safely (incoming requests
are accepted, duplicates are skipped). On any account page, the **Owner link & servers** card
shows the last friend status and lets you send the owner request again manually.

Paste one or more invite links/codes (`discord.gg/...` or raw code) into **Auto-join server
invites on login** to have every account join those servers right after login. The same card on
the account page has **Join server** for the selected account and **All online** to join that
invite from every online account. Auto-friend and auto-join settings are saved in
`data/settings.json` as `autoFriendOwner`, `ownerFriendId` and `autoJoinInvites`.

### Profile Studio (avatar, display name, bio, more)

Every online account has a **👤** button in the account header that opens **Profile Studio**.
You can change the account's Discord profile directly from the panel:

- **Avatar** — upload a PNG/JPG/WebP/GIF (max 8 MB), preview it live, or remove it.
- **Display name** (global name, max 32 characters).
- **Bio / About me** (max 190 characters), **Pronouns** (max 40), **Accent colour** (hex).
- **Banner** — upload/remove (requires Discord Nitro on the account; Discord's error is shown if not).
- **Username** — under the username section; Discord limits this to about 2 changes per hour and
  requires the account's current password (the password is sent only for that request and never saved).

Only fields you actually changed are sent. The panel calls `POST /api/accounts/:id/profile` (or the
account action `{ "type": "profile", "patch": { ... } }`). Per-field Discord errors are returned
and logged without aborting the fields that did succeed. Display name and bio also show in the
account header after saving. Server-side validation rejects >32 display name, >190 bio, >40
pronouns, invalid accent hex, non-image files, images over 8 MB and invalid usernames before any
Discord request is made.

### Presence Studio (status + activity) and apply-to-all

Inside **Profile Studio** there is a **PRESENCE / ACTIVITY** box. Pick
**Online / Idle / Do Not Disturb / Invisible**, an activity type (**Playing,
Watching, Listening to, Competing in, Streaming**) and activity text (max 128),
then click **Apply presence**. Tick **Apply to all online accounts** to set the
same status/activity on every online account at once. Presence is saved per
account and re-applied automatically when that account logs in again; it also
shows as a chip in the account header. API: `POST /api/accounts/:id/presence`,
`POST /api/presence/all`, or account action `{ "type": "presence", "patch": {...} }`.

### Playlist Studio

Open **🎵 Playlists** in the account header. Tick any sounds from your library,
give the playlist a name and **Save playlist**; saved playlists can be edited,
deleted, played into an account's queue (`Play on <account>`) or started on every
online account that is in voice (`All online`). Playlists are stored in
`data/playlists.json`, shown in the live state, and automatically lose sounds
that get deleted from the library. API: `GET/POST /api/playlists`,
`DELETE /api/playlists/:id`, `POST /api/playlists/:id/play-all`, and account
action `{ "type": "playlist-play", "playlistId": "..." }`.

### Account tags, private notes and sidebar search

Accounts now have an optional **Tag / group** (max 24 chars) and a **Private
note** (max 500 chars, visible only in this panel). Both are edited in the
account modal, saved in `accounts.json`, shown in the sidebar/dossier, and can
be searched from the new **Search** box. The account list also has an
**All / Online / Offline** filter. Both are in the account modal and API
`PATCH /api/accounts/:id`.

Everything is saved in `data/settings.json` under `elite`. **Undo** (↶) steps back through the last
12 changes. The same controls are chat/console commands:

| Command | Action |
| --- | --- |
| `dsp` | show the chain summary |
| `preset <STOCK..ANNIHILATION>` / `gain <1..5000000>` / `maxout` / `fullsend` | gain |
| `pan <normal\|left\|right\|both\|front\|back>` / `cues on\|off` | pan + mono cues |
| `voice <CLEAN..GHOST>` / `pitch <-12..12>` / `formant <-12..12>` / `robot on\|off` | voice changer |
| `echo on\|off\|<ms> [feedback] [mix%]` / `reverb off\|<room..stadium> [decay] [mix%]` | echo + reverb |
| `bleed off\|<WHISPER..MELT>\|<soft\|hard\|fold\|crush\|bleed>` / `drive <0..100>` / `tone <0..100>` / `bits <1..16>` | bleed / distortion |
| `gate on\|off\|<dB>` / `eq on\|off\|<preset>` / `preamp <-60..60>` | gate + EQ + APO-style preamp trim |
| `stereo on\|off` / `bitrate <64..512>` / `songlevel <0..400>` | encoder + song level |
| `queue [sound]` / `next` / `prev` / `shuffle [on\|off]` / `clearqueue` | song queue for the account |
| `playall [name] [loop]` / `stopall` | play a song on every online account at once / stop all |
| `undo` | undo the last Elite DSP change |

API: `PATCH /api/settings` with `{ "elite": { ... } }` (partial patches and preset shorthands such
as `{ "gainPreset": "OMEGA" }`, `{ "voicePreset": "DEMON" }`, `{ "bleedPreset": "HOSTILE" }`,
`{ "panMode": "left" }`, `{ "reset": true }`), `POST /api/elite/undo`,
`POST /api/elite/apo` with `{ "text": "...", "name": "config.txt" }` or `{ "auto": true }`,
and `GET /api/accounts/:id/meter` for the live meter.

### Discord voice compatibility (endpoint port + DAVE E2EE)

Discord voice endpoints can include a port (`host:2087`) and now require the
DAVE/E2EE protocol on voice identify (close `4017` without it). WD0021 uses
`discord.js-selfbot-youtsuho-v13@3.7.8` with `@snazzah/davey`, so joins keep
the endpoint port and negotiate DAVE automatically. The native davey binding
for Windows x64 is bundled inside the `.exe`; if you run from source, keep
`@snazzah/davey` and its platform package installed. `test/voice-compat.test.mjs`
guards both behaviours.

### Instant playback (streamed decoders + startup warm-up)

Playback no longer waits for a whole song to decode. MP3/Ogg/Opus/FLAC/AAC/M4A/WebM
files are decoded in 16 KB chunks and pushed as 21 ms PCM slices; WAV streams 4 KB
slices. The server also warms the Opus encoder and WASM decoders at startup, so the
first Play sends its first voice packet in tens of milliseconds instead of about a
second, and playback no longer allocates giant buffers that caused occasional
stutters. The Elite DSP **SONG** tab has **+ Add songs**: upload tracks directly
there and they are added to the queue and start playing right away. The SONG
tab also has **▶ Play**, **▶ Play on all bots**, **⏹ Stop all** and a
**play on all bots at once** checkbox (on by default): a queue row or newly
added song plays on every online account that is in voice simultaneously.
`POST /api/play-all` and `POST /api/stop-all` back the buttons.

### Live microphone through the same chain (no virtual cable)

The account stage has a **Live mic** tile. The panel asks Windows for the microphone
(`getUserMedia`, granted automatically to the local panel in the WD0021 window), captures
48 kHz stereo PCM and streams it over the panel WebSocket to the server. The server runs those
frames through the exact same Elite DSP chain as the soundboard and feeds them straight into
the account's Discord voice connection, so gain, EQ, APO presets, voice changer, reverb, bleed
and pan all apply to your real microphone in Discord with no VB-Audio cable, no patched
client and no ffmpeg. Headphones are recommended: speakers will echo into the mic.

**Why no cable is needed here.** Module Elite runs inside the Discord client's renderer. Discord
captures the microphone in native code outside that JS, so the only way its effects can reach a
real call is a virtual audio cable (VB-Audio `CABLE Input` / `CABLE Output`) plus changing
Discord's input device. WD0021 is its own voice client: it decodes sounds (or takes the live
mic stream), processes the PCM and hands it straight to its own Opus encoder, so the same DSP
works for every account with no virtual device, no patched Discord install and no ffmpeg. The
encoder is opened as 2-channel Opus (48 kHz), so LEFT/RIGHT/FRONT/BACK are carried in the audio
instead of being summed to mono.

There is no level above 0 dBFS: very high presets saturate and the limiter holds the output at
−0.2 dBFS instead of wrapping around. The chain is plain JS floats on 10 ms blocks and runs
inside the packaged `.exe`; if no effect is set it is transparent within one 16-bit step.

## Lite design

The panel is kept small on purpose:

- the two backgrounds are WebP files of about 30-40 KB instead of 2 MB of JPG;
- text files go out gzipped and cached by the browser;
- the panel uses one WebSocket, no polling;
- the built-in sound pack is read without ffmpeg;
- the `.exe` has no ffmpeg inside. Discord voice uses the pure-JS `opusscript` codec.

These are local audio files played into the voice channel. Real Discord soundboard sounds
cannot be triggered by an account library, so this plays your own files instead.

## Try it without a token (demo mode)

```bash
npm run demo
```

This starts the panel on http://localhost:8021 with one fake account (`demo account`)
in `data/demo`. The fake account is always online and has two voice channels: `Lounge` and `Gaming`.
Everything in the panel works, but no real Discord call happens.

## Tests

```bash
npm test
```

| File | What it covers |
| --- | --- |
| `test/manager.test.mjs` | login, join, sound, stop, leave, chat commands, owners, saving |
| `test/api.test.mjs` | every HTTP route, WebSocket, upload, restart, persistence, QR login |
| `test/ui.test.mjs` | the panel in Chrome: add account, QR login, join via picker, sound, console, Elite DSP tab, settings |
| `test/audio.test.mjs` | ffmpeg, the WAV/MP3/Ogg/Opus/FLAC/M4A/WebM decoders and opus encoding used for voice |
| `test/loudness.test.mjs` | the loudness stage: gain, ceiling, chunk boundaries, silence |
| `test/elite.test.mjs` | Elite DSP: clamps and presets, pan law, pitch/formant/robot, echo, reverb, gate, bleed, EQ, limiter, stereo options, queue, commands, undo |
| `test/qrclient.test.mjs` | the QR login protocol against a fake gateway: handshake, nonce proof, ticket, cancel |

The tests use the fake Discord client, so they do not need an account. The UI test needs Chrome
and is skipped when Chrome is not found. A real login and a real voice channel are not tested,
because they need a real token.

## Discord captcha solver (friend requests, invite joins, profile edits)

Discord answers high-risk REST calls (friend requests, accepting invites, joining
servers, sometimes messages or profile edits) with `400 captcha_service` and an
hCaptcha challenge. `src/captcha.js` is wired into every account's
`discord.js` client as `options.captchaSolver`, so any such request is retried
automatically after solving:

- **Panel popup (default, no key):** a **Discord captcha required** dialog shows
  Discord's own hCaptcha inside the panel (same widget as QR login). The
  enterprise `rqdata` blob is passed with `hcaptcha.setData`, which Discord
  requires; an `rqdata` in the render options is ignored by hCaptcha. Solving it
  resumes the exact same request; Cancel fails only that action with a clear
  error. Account log out cancels its pending captcha.
- **Auto-solve (optional):** Settings → **CAPTCHA SOLVER** lets you choose
  **2Captcha, CapSolver, Anti-Captcha or CapMonster Cloud** and paste an API key.
  The captcha is sent to the service with sitekey, `rqdata` and user agent and
  polled until solved — no popup. If the service fails or has no key and
  "Panel popup if auto-solver fails" is on, it falls back to the panel widget.
  Timeout is configurable (30–900 s, default 180).
- **One solve attempt, no popup loop:** each request gets a single captcha
  attempt. If Discord rejects the solved answer and asks again, the action stops
  with "Discord did not accept the captcha answer. Wait a few seconds…" instead
  of reopening the popup up to 5 times. Cancel stops every pending captcha for
  that account, and the popup shows the reason when an auto-solver falls back to
  manual (for example a wrong/missing API key).
- **Full retry headers:** `tools/patch-captcha.mjs` (run on install and before
  every exe build) patches `discord.js-selfbot-youtsuho-v13` so the retry sends
  `X-Captcha-Key`, `X-Captcha-Rqtoken` **and** `X-Captcha-Session-Id` (required
  for the enterprise challenges) and handles non-array `captcha_key` replies.
  Invisible challenges (`should_serve_invisible`) are rendered with an invisible
  hCaptcha widget and executed automatically.
- **Profile identity:** the account hero now has direct **🖼 Change avatar** and
  **✏ Change username** buttons that open Profile Studio focused on that field
  (username needs the current Discord password; avatar accepts PNG/JPG/WebP/GIF
  up to 8 MB). These edits run through the same captcha-aware client, and any
  per-field error (including captcha timeout/cancel) is shown on the field.
- APIs: `GET /api/captcha/pending`, `POST /api/captcha/:id {key}`,
  `POST /api/captcha/:id/cancel`; captcha settings live in `data/settings.json`
  under `captcha`.

## Save system (backups, snapshots, restore)

Everything the panel remembers (accounts, settings, Elite DSP, playlists) is written by
`src/store.js` with a crash-safe save system:

- **Atomic saves**: every write goes to a temp file, is fsynced and then renamed over the old
  file (with Windows lock retries and a read-only chmod fallback). A crash or power cut leaves
  either the old file or the new one, never half a file.
- **Automatic backups**: before each changed save the previous good version is copied to
  `data/<name>.json.bak`, and timestamped copies go to `data/backups/` (last 25 per file,
  throttled so rapid slider changes don't spam the folder).
- **Self-healing files**: if a JSON file is corrupt, the next read keeps the broken copy as
  `<name>.json.corrupt-<time>`, restores the newest valid `.bak` or backup automatically and
  logs `Save recovery: ...` in the panel log. Hand-edited files with a UTF-8 BOM, UTF-16
  (Notepad) or trailing commas are read fine.
- **Key protection**: `secret.key` is written atomically and backed up to `secret.key.bak` and
  `data/backups/secret.key.bak`; if the key file is damaged it is recovered from the backup so
  saved tokens still decrypt. Legacy plaintext tokens are encrypted on first load and never
  copied into a backup.
- **Snapshots**: one-click snapshots (`data/backups/snapshots/`) hold accounts, settings and
  playlists together; restore or delete them from **Settings → Save system**. The app also
  takes an automatic `auto · startup` snapshot on launch once there are accounts.
- **Export / Import**: export a plain backup (no account tokens) or, with a passphrase, an
  AES-256-GCM + scrypt encrypted backup that includes tokens so your accounts move to another
  PC. Import merges or replaces, and also accepts older shapes: a bare `accounts.json`,
  `settings.json`, `playlists.json` or a `{ accounts, settings, playlists }` dump.
- **Portable data folder**: if the folder next to the exe is read-only, data falls back to
  `%LOCALAPPDATA%\WD0021\data` (or a temp folder), so the exe works from Program Files, a
  locked USB stick or another friend's PC without admin rights.

APIs: `GET /api/save/info`, `GET/POST /api/save/snapshots`, `POST /api/save/snapshots/:id/restore`,
`DELETE /api/save/snapshots/:id`, `POST /api/save/backups/restore`, `POST /api/save/export`,
`POST /api/save/import`. Sounds and logs are not included in snapshots/exports.

## Files

```
server.js            HTTP + WebSocket server, REST API
src/manager.js       account login, voice, chat command listener
src/commands.js      command parser shared by chat and panel
src/store.js         JSON storage (works inside the .exe)
src/wav.js           small WAV reader, no ffmpeg
src/mp3.js           MP3 decoder (WASM) that needs no ffmpeg
src/formats.js       Ogg Vorbis/Opus, FLAC, M4A/AAC and WebM decoders (WASM), no ffmpeg
src/pcm.js           turns decoded audio into 48 kHz stereo 16-bit PCM
src/loudness.js      loudness / limiter stage on the PCM path
src/elite.js         Elite DSP settings, presets, clamps and patch rules
src/elite-fx.js      biquad EQ, gate, pitch/formant/robot voice, echo, bleed/distortion
src/elite-room.js    Freeverb reverb, pan law + mono cues, stereo-linked limiter
src/elite-dsp.js     the Elite chain on the PCM path + live meter
src/apo.js           Equalizer APO / Peace config parser (preamp, filters, GraphicEQ, Include)
src/qrlogin.js       QR code (remote auth) account login
src/codec.cjs        packaging self test for the opus codec
desktop/             C# window host (WinForms + WebView2) that runs the server and shows the panel
desktop/icon-source.jpg  icon artwork, built into app.ico
  Program.cs         extracts the server exe, starts it, opens the window
desktop/Wd0021.Desktop.csproj
  MainWindow.cs      the native window around the panel
sounds/              soundboard files
data/accounts.json   saved accounts (tokens encrypted with AES-256-GCM)
data/secret.key      encryption key for the tokens
public/              panel UI (HTML, CSS, JS, background art)
src/mockClient.js    fake Discord client for demo mode and tests
test/                automated tests
```

`dist\wd0021-server.exe` prints its codec check with `set WD0021_SELFTEST=1` before you run it.

Delete `data/accounts.json` to remove all saved accounts. To also wipe the backup copies, delete
`data/backups/` and the `data/*.bak` files.

The token encryption key sits next to the data in `data/secret.key`. It stops someone from
reading tokens in the file, but it does not protect the folder from a full disk copy.

Settings, accounts and log live in `data/`. The panel writes `data/app.log` and keeps the
last 2 MB. Drop a connection and the account retries with a growing delay (5 s, 10 s, ...).
