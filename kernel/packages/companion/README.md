# Ocean Companion

The desktop app for Ocean (T-347): a Tauri 2 shell around the shared Home UI (`packages/ui`).
It lives in the menu bar, opens the dashboard from the tray or a global shortcut (`Control+Option+O` by default,
changeable in Settings > Shortcuts), and keeps
one live event stream to the local Ocean API.

The Rust side is the hub. It reads the port from `bridge/state/api.json`, holds the API token
(from the OS keychain), runs the one `GET /events` connection and keeps the connection state.
The dashboard webview is thin: it calls the `api` command and never sees the token.

## Build and run

You need Node and the Rust toolchain (`cargo`).

```sh
node packages/companion/scripts/prepare.mjs            # builds the UI bundle and dist/
cd packages/companion/src-tauri
cargo test                                             # unit tests
cargo build --features custom-protocol                 # the app binary: target/debug/ocean-companion
```

`prepare.mjs --build` runs the last step for you. `cargo run` without `custom-protocol` expects
a dev server and is not used here. The binary is not a `.app` bundle; bundling is a later step.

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
  Voice, presence and approval choices are stored only; the UI says they start in a later update.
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

- SETTINGS is a button in the dashboard header next to CUSTOMIZE (core `io.openSettings`); the
  floating gear is gone. Its tooltip shows the live keys.
- CUSTOMIZE has ✕ CANCEL: it closes the editor and puts back the layout it opened with.
- LETTERS chip in the footer (and Settings > Appearance > Dashboard labels): UPPERCASE or Sentence
  case. Only text with no lower-case letter is rewritten, so task titles keep their own case.
- Settings dialog 1080×760, segmented buttons for short choices, a font picker that previews each
  family, and confirm questions shown in the footer (Reset all is a red button).

## What S6 adds (summon bar, approvals, fixture)

- Summon bar (`web/summon.html`, global `Control+Option+K`): a frameless window centred on the
  screen. Enter sends the text to `POST /ask`; the service answers 428 with the profile and why,
  and the bar shows that with Run and Cancel. Run resends with `approved: true` and the same
  profile. `/ask` waits for the whole run, so the hub gives it a 16-minute timeout. Esc or a click
  in another app closes the bar.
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
