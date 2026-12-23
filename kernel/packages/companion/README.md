# Ocean Companion

The desktop app for Ocean (T-347): a Tauri 2 shell around the shared Home UI (`packages/ui`).
It lives in the menu bar, opens the dashboard from the tray or a global shortcut (`Control+Option+O` by default,
changeable in Settings > Shortcuts), and keeps
one live event stream to the local Ocean API.

The Rust side is the hub. It reads the port from `bridge/state/api.json`, holds the API token
(from the OS keychain), runs the one `GET /events` connection and keeps the connection state.
The dashboard webview is thin: it calls the `api` command and never sees the token.

## Download

Each release attaches:

| System | File |
|---|---|
| macOS, Apple silicon (12 or newer) | `Ocean-macos-arm64.zip` |
| Windows 10 or newer, 64-bit | `Ocean-windows-x64.msi` |
| Linux, 64-bit | `Ocean-linux-x64.AppImage` or `Ocean-linux-x64.deb` |

On a Mac, unzip it and move `Ocean.app` to Applications. The app talks to the local Ocean
service, so Ocean itself (`@amoree-code/ocean`) has to be installed and running.

Windows and Linux (T-341 phase 11) are built and tested by CI on every change to the app, but
nobody has run them on a real machine yet: expect rough edges. Two differences from the Mac:

- Start on login, the Dock icon and the installed-font list are macOS only; the other systems
  show them as off.
- The API token is read the way the service stores it: the macOS keychain, `secret-tool`
  (libsecret) on Linux, and on every system the file `bridge/state/api-token` when there is no
  keychain (Windows always). The installers are not signed, and the in-app update only knows the
  Mac build: download a new installer to update.

On Linux the AppImage needs `libfuse2` (or run it with `--appimage-extract-and-run`); the
`.deb` pulls in WebKitGTK. Windows may show a SmartScreen warning for an unsigned installer:
choose More info, then Run anyway.

The app is not signed or notarized by Apple, so macOS blocks the first launch. Open it once, then
go to System Settings > Privacy & Security and press **Open Anyway**. On macOS 14 or older,
right-click the app and choose Open. A new version may ask again, also for the microphone.

### Updates

The app looks at the latest release on launch and once a day (Settings > General > Check for
updates). When there is a newer one, the menu bar icon offers **Update to X and restart**. The
download is checked against the public key in `tauri.conf.json` before it replaces the app.

The key is made once. The private half is a repository secret and never goes in a file here. The
owner's copy of the key and password is in the login keychain, service `ocean-updater-key`
(accounts `private-key` and `password`). To make a new one:

```sh
npx @tauri-apps/cli@2.13.0 signer generate -w ~/ocean-updater.key
gh secret set TAURI_SIGNING_PRIVATE_KEY --repo amoree-code/ocean < ~/ocean-updater.key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --repo amoree-code/ocean
```

Put the contents of `~/ocean-updater.key.pub` in `plugins.updater.pubkey`, save the private key
and its password in a password manager, then delete the file. Losing it means installed apps can
never be updated again. With an empty `pubkey` the app does not offer updates.

## Build and run

You need Node and the Rust toolchain (`cargo`).

```sh
node packages/companion/scripts/prepare.mjs            # builds the UI bundle and dist/
cd packages/companion/src-tauri
cargo test                                             # unit tests
cargo build --features custom-protocol                 # the app binary: target/debug/ocean-companion
```

`prepare.mjs --build` runs the last step for you. `cargo run` without `custom-protocol` expects
a dev server and is not used here.

### The app (with its icon)

A bare binary has no icon: macOS shows a generic one in the Dock. `bundle.mjs` wraps the binary
into `Ocean.app` (the icon from `src-tauri/assets/icon.icns`, an Info.plist with the bundle id
and the microphone reason, an ad hoc signature). It needs no Tauri CLI and installs nothing.

```sh
node packages/companion/scripts/prepare.mjs            # dist/ first, every time the front end changes
cd packages/companion/src-tauri
cargo build --release --features custom-protocol       # target/release/ocean-companion
node ../scripts/bundle.mjs                             # target/bundle/Ocean.app
open target/bundle/Ocean.app
```

`bundle.mjs --debug` wraps the debug binary instead and `--out <folder>` puts the app elsewhere.
To keep it, drag `Ocean.app` to `~/Applications` (or `/Applications`). The signature is ad hoc, so
macOS may ask once to confirm it and to allow the microphone.

## What S3 includes

- hub: port discovery, keychain token, `api` command, event relay with reconnect, state
- dashboard window (close hides it; the Dock icon or tray brings it back)
- tray with a status line and the count of items waiting for you
- single instance; a global shortcut (default `Control+Option+O`) toggles the dashboard
- mount watchdog: reloads once if the page has not mounted after 3 s, then logs
- CSP fix: Tauri adds a style nonce that makes `'unsafe-inline'` inert, so `style-src` is
  excluded from that rewrite in `tauri.conf.json`

Logs: `companion.log` in the app log folder (rotated at 512 KB).

## What S4 adds (settings core)

- Settings registry in `web/settings-core.js`: one entry per setting (id, category, section, type,
  default, label, description, keywords). The panel, search, per-row and per-section reset,
  changed dots and import/export are all generated from it. Pure JS, tested with
  `node --test packages/companion/tests/settings-core.test.mjs`.
- Persistence in Rust (`src-tauri/src/settings.rs`): `settings.json` in the app data folder,
  `{schema, values}` with only non-defaults, atomic write. A file that does not parse moves to
  `settings.json.bak`; a newer schema is kept as `settings.json.newer`; both show a notice.
- Panel (`web/settings-ui.js`): a centred dialog (up to 860×600, blurred backdrop, sidebar, cards); gear in the header, `Cmd+,` (remappable), tray "Settings…", `Esc` closes.
  Search, "Changed only", export (written to `exports/`, revealed in Finder), import (confirm
  first), reset all.
- General: open at launch, start on login (a LaunchAgent plist in `~/Library/LaunchAgents`, written
  by `autostart.rs` on every launch and settings change; launchd reads it at the next login), Dock icon. Appearance: theme, custom colours with a WCAG contrast
  meter (warns below 4.5, never blocks), text size 80–150%, font family per role (empty keeps the
  shipped font as fallback), reduce motion, CSS snippets from `snippets/` (each with a switch).
- Layer order: tokens.css, built-in theme, colour overrides, font overrides, snippets.
- Fonts: `queryLocalFonts` is absent in the macOS webview, so the font fields fall back to the
  Rust `fonts_list` command (`fonts.rs`, NSFontManager through osascript). Typing a name still works.
- Onboarding (`web/onboarding-core.js` + `onboarding-ui.js`): welcome (language, Minimal / Balanced /
  Everything presets), connection check (`connection_probe`, never returns the token), look, the eye,
  approvals and login, summary with Change links. Every step is skippable with Back, resumable
  through `onboarding.step`, and "Run setup again" in Settings > General restarts it. System values
  (the login item) are applied only on entering the approvals step and read back from macOS.
  Voice, presence and approval choices take effect at once.
- Arabic (`web/i18n.js`, `web/strings-ar.js`): the UI text is keyed by the English string; a
  language switch mirrors the settings panel and setup flow (`dir=rtl`), never the dashboard.
  `tests/i18n.test.mjs` fails on a missing or stale entry. The Arabic wording is Iraqi-leaning and
  not yet reviewed by a native reader.
- Not built: the eye style gallery (no data source in `packages/ui`).

## What S5 adds (shortcuts)

- Command list in `web/shortcuts-core.js`: id, scope (global = anywhere on the Mac, window = in the
  dashboard), default and label. A binding is `Control+Alt+Shift+Command+<KeyboardEvent.code>`
  (physical keys, so it works on any keyboard layout); `""` turns a command off. Shift alone is
  refused. Commands of later slices are listed but hidden so their defaults are already reserved.
- Each command is a `shortcuts.<id>` setting, so search, reset and import/export cover it.
- Recorder in Settings > Shortcuts: click the keys, press new ones; `Esc` cancels, `⌫` turns it
  off. While it listens Rust releases every global key (`shortcuts_recording`) so they reach it.
- Conflicts: another Ocean command on the same keys offers Swap, Keep both (in-window commands
  only: both run) or Cancel. A known macOS shortcut is allowed with a note naming it.
- Global keys (`src-tauri/src/shortcuts.rs`): a binding is saved only once the system accepts it;
  a refused one keeps the old keys, the panel rolls back and says the keys are taken. The live and
  refused bindings are sent as `shortcuts-state`.
- Shipped commands: show or hide the dashboard (global), open Settings, next theme, customize the
  layout (window). Tested by `tests/shortcuts-core.test.mjs` and the Rust unit tests.

UI polish in the same change:

- Settings is an entry in the dashboard's side navigation (core `io.openSettings`); the
  floating gear is gone. Its tooltip shows the live keys.
- CUSTOMIZE has ✕ CANCEL: it closes the editor and puts back the layout it opened with.
- LETTERS chip in the footer (and Settings > Appearance > Dashboard labels): UPPERCASE or Sentence
  case. Only text with no lower-case letter is rewritten, so task titles keep their own case.
- Settings dialog 1080×760, segmented buttons for short choices, a font picker that previews each
  family, and confirm questions shown in the footer (Reset all is a red button).

## What S6 adds (summon bar, approvals, fixture)

- Summon bar (`web/summon.html`, global `Control+Option+K`): a bar at the bottom of the screen
  the pointer is on, with a click-through glow around that screen (`web/glow.html`). The voice
  bar (talk keys or the wake word) looks the same and comes with the same glow. Enter sends the text to `POST /ask`; the service answers 428 with the profile and why,
  and the bar shows that with Run and Cancel. Run resends with `approved: true` and the same
  profile. `/ask` waits for the whole run, so the hub gives it a 16-minute timeout. Esc or a click
  outside closes the bar.
- Approval card (`web/card.html`): always on top, on every Space, beside the eye (top-right
  under the menu bar when the eye is off). One queue item at a time with its risks and profile; Approve,
  Reject, Next, Open Ocean. Items that cannot be undone, move money, have a new recipient or low
  confidence need Approve held for a second (Settings > Approvals > Confirm before approving:
  never / risky only / always). It hides itself when the queue is empty. A shortcut to focus it
  exists and is off by default.
- Routing (`web/approvals-core.js`, run in the dashboard window): a queue item not seen before
  opens the card (default), or a banner when the card is off and banners are on. Quiet hours hold
  back both; the item still waits on the dashboard. The banner has no buttons and only says to
  open Ocean, because the notification click round-trip is not verified.
- Settings > Approvals is visible now (card, banner, quiet hours, confirm level).
- Fixture service (`tests/fixture/server.mjs`): `/overview`, `/queue` with approve and reject in
  memory, `/ask` with its 428 step, `/events`, and a record of every request. It refuses the real
  port from `api.json` and 4747. The debug app takes `OCEAN_COMPANION_TEST_PORT` and
  `OCEAN_COMPANION_TEST_TOKEN` and refuses the same ports; release builds have no override.

```sh
node packages/companion/scripts/fixture.mjs --launch   # app against the fixture, isolated HOME
# then type: add | risky | run | done | fail | list
```

## What S7 adds (the eye)

- The eye (`web/eye.html`, `src-tauri/src/presence.rs`): a small round window, always on top, on
  every Space and beside full-screen apps (Settings > The eye > Hide in full screen turns that
  off). It sits in the chosen corner; drag it anywhere and it snaps to an edge within 48 px and
  remembers the spot (`eye-position.json`). Picking a corner again forgets the spot.
- States, most urgent first: offline, connecting, paused (lid closed), error (a run failed in the
  last minute), listening (the summon bar is open), speaking (a bubble is up), needs you (amber
  ring and count), working (a run is going), idle. The colour and title change with the state;
  motion stops when macOS or the app asks for reduced motion.
- Hover shows the peek: the top three waiting items, what is running and today's cost. The hub
  watches the cursor, so the peek works while another app is in front.
- Click opens the mini panel: the queue with Approve and Reject, an ask box that hands the text
  to the summon bar (nothing runs until Run there), and Open Ocean. Risky items show Review
  instead of Approve, which opens the approval card on that item. Double-click opens the
  dashboard; right-click has Open, Hide for 1 hour, Pause or Resume, Settings, Quit.
- Bubbles (mode "bubbles"): a short line beside the eye when an item needs you, a run ends or
  Ocean goes away, each kind switchable, with a minimum gap and quiet hours. No bubble covers a
  card that is already opening.
- Settings > The eye: mode, size, corner, opacity, hide in full screen, hide while idle, bubbles.
- Fixture: `GET /cost`, `GET /runs?state=`, `POST /pause` and `/resume`; driver commands
  `run`, `done`, `fail`.

The single-instance lock is per machine: quit any running Ocean Companion first, or the launch
hands over to it and exits.


## Voice benchmark (S7v-0, no UI)

`scripts/voice-bench.mjs` picks the default voice packs from measurements on this Mac, not a
guess. It records the owner's sentences (`scripts/voice-bench-sentences.json`: Iraqi, MSA,
English, mixed), runs four whisper.cpp models on them, times the system voices, and writes a
report. Recordings and results live outside the repo (`~/.local/share/ocean-voice-bench`,
`clean` deletes them); nothing is sent anywhere. Needs `whisper-cli` and `ffmpeg` (Homebrew).

```sh
node packages/companion/scripts/voice-bench.mjs record --auto --device 3 --redo   # list devices: ffmpeg -f avfoundation -list_devices true -i ""
node packages/companion/scripts/voice-bench.mjs stt
node packages/companion/scripts/voice-bench.mjs tts
node packages/companion/scripts/voice-bench.mjs report
```

Result on the owner's voice (2026-12-04): the Iraqi dialect fine-tune is best for Arabic, turbo
for English; mixed Arabic and English lines fail on every model, an open problem for S7v.

## Listening (S7v-b)

Hold Control+Option+V, speak, release: whisper.cpp turns the speech into text on this Mac and
the summon bar opens with it. Nothing is sent and nothing runs until Run; the audio stays in
memory and is dropped once the text is out (`src-tauri/src/voice.rs`).

- Language: Auto runs a detect-only pass on the Small pack, then sends Arabic to the Arabic pack
  (default: Iraqi dialect) and English to the English pack (default: Turbo). Choosing Arabic or
  English skips the detect pass.
- Packs live in the app data folder under `voice-packs/` and download only when Download is
  pressed: Small and Turbo from huggingface.co/ggerganov/whisper.cpp, the Iraqi dialect pack
  from a third-party whisper.cpp conversion (huggingface.co/JoaoZaokk, q8_0 of
  oddadmix/whisper-large-v3-turbo-arabic-dialectal-v2). Every pack is pinned by SHA-256; a
  changed file is refused. A download runs in the background (the eye says when it is ready),
  and a cancelled or broken one continues from its `.part` file next time.
- Each loaded pack keeps its working state between clips, and every pack is unloaded on quit
  (the Metal backend aborts the process otherwise).
- Settings > Voice: listen on or off, language, pack for Arabic, pack for English, installed
  packs, and Listen to me to test the microphone. A press under a moment or a silent microphone
  shows a note on the eye instead of a result.
- macOS asks for the microphone the first time (`src-tauri/Info.plist`). Run from a terminal,
  the permission belongs to the terminal app.
- Building needs `cmake` on `PATH` (whisper-rs compiles whisper.cpp).

Measured on an M1 Pro: first load about 1 to 10 s, then about 0.9 s (English, Turbo) and 1.2 s
(an Arabic sentence, dialect pack) per clip.

## Speaking (S7v speak)

With The eye speaks on, the eye says its bubbles aloud through macOS `say` with the voices
already on this Mac: nothing is downloaded and nothing is sent (`src-tauri/src/speech.rs`).

- Voices: Majed for Arabic and Samantha for English by default (S7v-0: about 0.8 s and 0.9 s to
  speak). Settings > Voice lists the Mac's own voices for each language, with speed, volume and
  Say something to try it while speaking is off.
- A line that mixes Arabic and English is cut into runs by script, and each run is read by its
  own voice, in order. Digits and spaces go with the words that follow them; a line with no
  letters is read in the UI language.
- A new line stops the one being said, and so do the talk keys and quitting. `[[...]]` in the
  text is removed so a line cannot change how `say` speaks.
- Bubbles keep their existing rules: which events speak, at most one every N seconds, quiet
  hours. The Mac's Arabic voices speak Modern Standard Arabic; an Iraqi voice (Habibi IRQ) is a
  later pack.

## Talking (S7v talk)

Speech and typing both reach a spoken answer with no queue in between.

- `POST /talk` (kernel, `packages/cli/src/infrastructure/providers/talk-completer.ts`): one
  bare model turn, the same isolation as fact capture (no tools, no MCP, no hooks, nothing kept
  by the client), Haiku by default (`OCEAN_TALK_MODEL` overrides). Body `{ text, history }`
  with up to 12 earlier turns; reply `{ say, action, risky }`. Because it cannot change anything it
  needs no approval, but it stops while Ocean is paused. An instruction to act comes back as
  `action`, and the companion offers Approve to run, which goes through `POST /ask` with its
  usual approval.
- Memory: when the answer is in neither the conversation nor the work snapshot, the model says it
  is checking and names a search. Ocean runs that one search of your memory itself (the model still
  has no tools) and asks again with what it found, on Sonnet unless you chose a model. This works
  with Claude and Codex; with DeepSeek or OpenRouter nothing is looked up, so your memory is not
  sent to them. An action offered after a lookup always needs Approve pressed.
- Voice: when you let go of the talk keys the text goes to `/talk` at once (Settings > Voice >
  When you stop talking; the other choice opens the summon bar first). The eye shows Listening,
  Thinking, then Speaking with the pupil moving; the answer is shown beside it and said aloud
  even when "The eye speaks" is off, because you started the conversation. The talk keys stop
  it.
- Typing: the summon bar sends to `/talk` too and shows the answer under your line.
- The conversation lives in the window that holds it (the eye for voice, the bar for typing)
  and starts over after ten minutes of quiet.

## Wake word (S7v wake)

With Settings > Voice > Wake word on (and The eye listens on), saying Ocean or أوشن starts a
turn without the keys (`src-tauri/src/wake.rs`).

- The microphone is read continuously. A loudness gate cuts it into utterances; each one's first
  three seconds go through the Small pack, and only an utterance that starts with the name (a
  greeting may come first) goes on to the routed pack. "Ocean, what is due today" is one breath;
  a bare "Ocean" arms the next sentence for six seconds.
- Audio stays in memory, only while someone is talking, and is dropped once checked. Nothing is
  saved or sent. macOS shows its orange microphone dot for as long as this is on.
- It does not listen while the eye speaks, nor for 0.9 s after, and it waits while the talk keys
  are in use.
- Off by default. Not measured yet: battery and CPU over a day, and false triggers.

## Voice session and spoken approval (S7v session)

Settings > Voice > Keep listening after an answer (on by default) turns one spoken request into
a conversation.

- One start: the talk keys or the wake word. After that the wake word's listener keeps running
  without the name (`wake.rs`, `Session`), so even with the wake word off the microphone stays
  open for the session. A pause in speech ends a sentence.
- The microphone is shut while the eye thinks, speaks (and 0.9 s after) or runs an action; the
  eye frees it when it has answered (`voice_session` command: `free`, `hold`, `end`).
- It ends on a short goodbye ("thanks", "that's all", "خلصنا", "شكراً"), on ✕ in the talk popover,
  or after 20 s with nothing said (thinking and speaking do not count).
- Spoken approval: `/talk` marks an action `risky` (deletes, sends, spends, pushes, cannot be
  undone). A safe one is offered aloud ("I'll list your open tasks, shall I?"); a short yes
  ("yes", "go ahead", "إي", "سويها") sends it through `POST /ask` with `approved: true`, and
  the agent's answer (`answer`, new in the reply) is said in a sentence or two. A no drops it;
  anything else is a new request and the offer lapses (also after 60 s). A risky action, by the
  model's flag or the local word guard (`talk-core.js` `riskyAction`), is never run by voice:
  the popover's Approve to run opens the summon bar, where it runs by hand.
- Yes, no and goodbye are matched on the Mac (`talk-core.js`), never by the model. The eye's own
  short lines are said in the language you just spoke.
- Not done yet: interrupting it while it speaks (it hears itself; needs echo cancellation).
