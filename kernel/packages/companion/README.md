# Ocean Companion

The desktop app for Ocean (T-347): a Tauri 2 shell around the shared Home UI (`packages/ui`).
It lives in the menu bar, opens the dashboard from the tray or `Control+Option+O`, and keeps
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
- single instance; `Control+Option+O` toggles the dashboard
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
- Panel (`web/settings-ui.js`): a centred dialog (up to 860×600, blurred backdrop, sidebar, cards); gear in the header, `Cmd+,`, tray "Settings…", `Esc` closes.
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
