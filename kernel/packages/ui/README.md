# @ocean/ui — Ocean Home dashboard

The Ocean Home dashboard as a native Obsidian view: live panels (needs you, running now,
next in queue, cost, health, tasks, projects, activity, rules, profiles), a CUSTOMIZE mode
(drag, resize from the corners, show or hide fields, templates), and four themes
(auto, dark, paper, high contrast). It reads the local Ocean API (`http://127.0.0.1:<port>`, the port taken
from `bridge/state/api.json`, 4747 if absent) and your vault. Nothing is faked: a panel with no source says NOT WIRED or PLANNED.

## Install in Obsidian (one command)

Requirements: Obsidian 1.5+ on macOS, Node 20+, and the Ocean service running (`ocean service`).

```bash
node packages/ui/build.mjs --vault ~/path/to/your-vault
```

Then in Obsidian: Settings → Community plugins → turn on **Ocean Home**.
No build tools are needed. The folder `packages/ui/obsidian/ocean-home/` is the prebuilt
plugin, so you can also copy it by hand to `<vault>/.obsidian/plugins/ocean-home/`.

## Use it

- The side navigation opens Home, My day, Approvals, Work, Profiles and Memory (icons only in a
  narrow pane). Home is the dashboard you can customize; the other pages are fixed.
- Open a note named `Home` (it opens as the dashboard), or run the command **Open Ocean Home**.
- **Edit the Home note as text (source)** opens the raw note.
- Embed in any note with a code block: ` ```ocean-home `.
- **CUSTOMIZE**: drag a panel title to move it, drag a corner to resize, click a field to
  show or hide it, pick or save a template. The layout is stored in the plugin data.
- **Switch Ocean Home theme** (command, or the THEME chip in the footer) cycles
  auto → dark → paper → contrast. Auto follows Obsidian's light/dark setting.

## How it authenticates

The plugin reads the Ocean API token from the macOS keychain (service `ocean-api`) each time
it runs. The token is never written to a file, a note or the plugin data.

## Develop

```bash
node packages/ui/build.mjs          # rebuild the prebuilt copy in obsidian/ocean-home
node packages/ui/build.mjs --check  # CI: fail if the prebuilt copy is stale
node packages/ui/stories.mjs        # after a build: dist/stories.html, every state and theme
```

Sources are in `src/` (`render.js` draws the dashboard, `core.js` holds the data model, cache,
themes, layout and interaction, `obsidian.js` is the Obsidian shell: plugin, view, vault reads,
keychain token and API port, `home.css` holds the tokens and themes) and `avatars/` (the eye SVGs). Edit them, rebuild,
then reload the plugin in Obsidian. Commit `obsidian/ocean-home/` together with the sources.

The build also writes a browser bundle for the Companion app (git-ignored): `dist/ui.js` sets
`window.OceanHome = { OceanCore, REFRESH_MS, renderHome }` and `dist/ui.css` is `home.css`.
The app creates `new OceanCore(io, data)` with its own `io` (request, save, notify, openLink,
isLight); the contract is documented at the top of `src/core.js`.
