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
