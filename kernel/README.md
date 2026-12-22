# Ocean

**One workspace for every AI agent you use.** Ocean is a local-first layer that gives Claude,
Codex, Gemini, Qwen, Cursor, OpenCode and other AI clients the same projects, tasks, memory
and knowledge — on your machine, without a hosted service.

## The idea

Every AI client keeps its own memory, its own history, and its own idea of what you were
doing. Switch from one to another and the context is gone; come back next week and the
decisions are buried in a chat log nobody will reread.

Ocean moves that state out of the clients and into one place you own. Projects, tasks,
decisions, sessions, and evidence live as plain files in a private workspace on your disk.
Every client — whichever model, whichever vendor — reads from and writes to that same
workspace through one runtime. The client becomes the hands; Ocean is the memory and the
rules.

Like an ocean connects every shore, Ocean connects every agent to the same body of work: a
task started in Claude can be continued in Codex, reviewed in Gemini, and closed from the
terminal, with nothing re-explained.

## Philosophy

- **Local-first.** Your records are files on your machine. No account, no server, no sync
  service in the middle. Ocean works offline and never needs to phone home.
- **The record is the truth.** A task declares its own status in its own file. Boards,
  indexes, and summaries are generated from the records and checked for drift — never
  hand-edited, never authoritative.
- **Storage is not context.** An agent receives a small, bounded packet of what the work
  needs, loaded in layers, not the whole workspace. Less noise, lower cost, better answers.
- **Provider-neutral.** No model is special. Providers are entry points that can be added,
  swapped, or removed; the workspace outlives any of them.
- **Explicit authority.** Reads are free. Writes outside the workspace, promotions and
  installs show a preview and need an explicit flag (`--yes`, `--apply`, `--approve`).
  Nothing is promoted or published implicitly.
- **Verified, not claimed.** A provider saying "done" is not evidence. Completion is an
  independent check passing, and the result records what was verified versus assumed.
- **Public engine, private life.** The engine holds code, tests, and templates only. Your
  records, governance, and machine state live in a separate private workspace and never
  enter it. Ocean never stores provider credentials.

## Requirements

- **Node.js 22.16 or newer** (Ocean uses the built-in `node:sqlite`).
- macOS or Linux. Windows runs the engine and its tests; the layout move and some
  integrations are untested there.
- On Linux, recording a provider's terminal session needs `node-pty`, which has no Linux
  prebuild: npm compiles it when `python3`, `make` and a C++ compiler are present
  (`sudo apt install -y python3 make g++`) and skips it otherwise. Ocean installs and runs either
  way; without it, providers run attached to your terminal and their output is not recorded.
  An npm that blocks install scripts (it prints `npm warn install-scripts`) skips that compile
  even with a toolchain: install with `npm install --global --allow-scripts=node-pty
  @amoree-code/ocean`. macOS needs neither: node-pty ships a prebuild there.
- The AI clients you want to connect, installed and signed in the usual way. Ocean does not
  install credentials and does not need an API key of its own.

## Install

```bash
npm install --global @amoree-code/ocean
ocean setup
```

The npm package is `@amoree-code/ocean` (the name `ocean` belongs to another project); the
command is `ocean`.

The same package and name are on GitHub Packages. The earlier name `@ameer.abdulkareem/ocean`
stops at 1.1.0 and points here.

`ocean setup` creates the private workspace and connects your shell:

- the workspace at **`~/ocean`** — or the directory in `OCEAN_ROOT`, if set;
- shims for the AI CLIs on your `PATH`, so their sessions are recorded;
- a line in your shell profile (`~/.zshrc`, `~/.bashrc` or the fish config);
- a login service (a LaunchAgent on macOS, a systemd user unit on Linux, a startup script on
  Windows) that keeps the local runtime running.

It never writes inside the installed package. `ocean setup --help` shows its options. Running
`ocean` with no command starts a short first-run guide; `ocean setup onboard --status` shows its
steps without running them.

## First useful workflow

```bash
ocean clients plan              # which installed AI clients Ocean can connect, and what changes
ocean clients apply --yes       # add Ocean's MCP server and session hooks to them (journaled)
ocean doctor                    # read-only health check; FAIL lines name the fix
```

Make a folder an Ocean project, then work in it from any connected client or the terminal:

```bash
cd ~/code/acme
ocean project bind acme "$PWD"  # this folder is the project "acme" (records in ~/ocean/04-projects/uncategorized/acme)
ocean project move acme company --write  # file it under ~/ocean/04-projects/company/acme
ocean context                   # what Ocean knows here: project, memory, active tasks
ocean tasks new "Ship the login page"
ocean memory reindex            # build the search index (the background service keeps it current)
ocean memory search "login"
```

A connected client opened in that folder starts with a bounded Ocean context line, can search
and read your records over MCP, and proposes facts worth keeping. `ocean memory review`
approves or rejects them; `ocean clients restore` undoes the last `clients apply`.

## Uninstall

```bash
ocean uninstall                 # shows what it would remove; changes nothing
ocean uninstall --yes           # puts every client config, hook, service and shell line back
npm uninstall --global @amoree-code/ocean
```

It removes only what Ocean wrote: the MCP entries, hooks and native-memory switches from
`clients apply`, the skills and rules Ocean copied into clients, the login service and Desktop
watcher, the shell profile block and the shims. Your workspace is kept, and running
`ocean setup` again reconnects it. `--purge` deletes the workspace too, after you type its
folder name; it refuses a workspace that is a git checkout or holds the running engine.

## Commands

`ocean --help` lists every command; `ocean <command> --help` (or `-h`, anywhere before `--`)
prints its usage and never runs it. To hand `--help` to a wrapped client, put it after `--`:
`ocean clients open claude -- --help`. **Reads** only reads. **Writes** changes the workspace, or files outside it where noted.
**Runs** starts a process: an agent, a provider CLI, a browser, a server or an installer.
**Approval** is the flag a command needs before it acts; without it, the command previews.

| Command | What it does | Kind |
| --- | --- | --- |
| `ocean setup` | create the workspace, shims, shell line and login service; `onboard` runs the pending first-run steps (`--status` reads); `path` prints the shell line that puts the shims on `PATH` | Writes (also outside: shell profile, login service); `path`, `onboard --status` read |
| `ocean uninstall` | undo `setup` and `clients apply` outside the workspace; `--purge` also deletes the workspace | Reads; `--yes` writes (also outside: client configs, shell profile, login service) |
| `ocean doctor` | health check of workspace, clients and integrations; an area (`tasks`, `sessions`, `profiles`, `connectors`, `clients`, `memory`, `project`, `skills`) narrows it; `repair` shows what it can fix | Reads; `repair --fix` writes |
| `ocean policy` | list the charter's policies or print one; `checkpoint` decides whether work should checkpoint now | Reads |
| `ocean context` | the workspace context for this folder; `cost` measures each client's always-on context | Reads |
| `ocean project` | resolve, bind, register, rename, move and index projects; `status`: each one's git state, open tasks, last session and next action | Reads; `bind`, `register`, `rename`, `unbind`, `--write` write |
| `ocean tasks` | list, create, claim, checkpoint, verify and complete tasks; `loop`: repeated agent runs on one task, each loop with a guard (verifier, run cap, token budget, no-progress exit, escalation) | Reads; `new`, `claim`, `checkpoint`, `complete`, `archive --apply` write; `loop start` runs and needs `--approve` and the guard |
| `ocean sessions` | list, show, resume, promote and compact sessions; `handoff` hands work from one session or client to another; `cost`: what session capture's extraction calls cost per day and week, from `bridge/state/extraction-log.jsonl` | Reads; `resume` runs; `promote` needs `--approve`; `compact --apply`, `handoff create` write |
| `ocean run` | run a headless agent with a profile; `--op <text>` classifies a plain-language request and runs the matching operation (`--dry` only classifies) | Runs |
| `ocean profiles` | validate, upgrade or suggest agent profiles | Reads; `upgrade --apply` writes |
| `ocean schedule` | scheduled agent runs, each with a guard (verifier, run cap, token budget, no-progress exit, escalation); `add` refuses one without it; the service runs due ones hourly | Writes; `run-now`, `worker` run |
| `ocean workflows` | `list`, and `test <id>`: a dry run of a workflow file in `bridge/workflows/` that shows what each step would do and which way the decision check sends it; `run <id>` executes it, `approve <id> <run-id>` continues a run that stopped, `fire <event> [json]` starts the workflows that listen for an Ocean event, `cancel <run-id>` stops one, `retry <id> <run-id>` starts a failed or cancelled run again, `enable|disable <id>` flips the file's `enabled`, `templates` lists the starters (`morning-brief`, `pr-merge-sync`, `failure-triage`, `weekly-review`) and `install <template> [id]` copies one into `bridge/workflows/` switched off (it never overwrites), `create <id> [--yes]` reads a drafted workflow file on stdin, checks it and shows the preview, and saves it switched off only with `--yes`. The API has `POST /runs/:id/cancel` and `/retry` (act scope). A workflow starts from `manual`, `every <n><unit>` (the service checks every 30 s; the clock runs from the last run, or from service start), `event <name>`, `webhook <name>` (`POST /triggers/webhook/<name>`, gateway token), `composio <slug>` (`POST /triggers/composio`) or `file <path>` (watched by the service). A failed run follows its `on_fail`: `stop` leaves it, `escalate` (default) writes a note to `00-inbox/escalations/` and opens a failure record, `retry` schedules a retry with backoff (30 s, then x4, up to an hour) up to `retries` times (the service tick starts it) and then escalates; the same failure twice in a row stops and escalates instead of retrying | `list` and `test` are read-only; `run` sends every step through the decision check |
| `ocean service` | the background runtime (the login service starts it); `webhook` is the local gateway on 127.0.0.1 (needs `OCEAN_GATEWAY_TOKEN`) | Runs |
| `ocean cost` | what Claude use cost over the last N days at API list price, by day, hour, client, project, model, session or kind, from local transcripts, the extraction log and the Desktop app's plan meter; flags spike days, sessions over $15, capture spend while you are away, failure runs, and names what local files cannot see | Reads |
| `ocean clients` | connect installed AI clients to Ocean (`status`, `plan`, `apply`, `verify`); inspect, open, register and sync them (`list`, `open`, `sync`, `register`, `wrappers`); `install` / `update` / `remove` their CLIs; `catalog` lists what Ocean can install; `auth` shows or starts a login | Reads; `open` runs; `sync`, `register`, `enable`, `disable` write; `apply` needs `--yes` and writes client config outside the workspace; `install`, `update`, `remove` run an installer and need `--yes`; `auth login` runs |
| `ocean connectors` | connector entries: list, check, add, remove, sign-in help; `market`: marketplace skills and MCP servers; `scout <profile>`: search for servers a profile could use | Reads; `add` writes with `--approve`, `remove` deletes a live entry; `market install`, `update`, `uninstall` write and permissions need `--yes`; `market exec` runs; `scout` writes one report under `bridge/state/scout/` and installs nothing |
| `ocean adopt` | `adopt <github-url>`: bring an open-source GitHub repository in: a shallow clone pinned to a commit, the slot it fits (skill, mcp, computer, stt, tts, vad or reference) and a note in `05-knowledge/repos/`; `adopt register <owner__repo> --profile <name>`: register a skill or MCP server from that copy, after your approval, into the named profiles only; `adopt update`/`adopt remove <owner__repo>`: pick up newer commits (re-approved) or uninstall and unlist | Writes the copy under `bridge/adopted/` and the note; nothing in the repository is installed or run; `--dry-run` writes nothing; `register` queues one approval item bound to the content digest, then installs, records the lock and edits only the named profiles' `skills`/`mcp` list |
| `ocean mcp` | print MCP client configs, or serve Ocean's MCP server and gateway | Reads; `serve`, `gateway`, `probe-client` run; `browser-service uninstall` removes the retired browser bridge's service |
| `ocean skills` | sync, list, add, review and learn skills | Reads; `add`, `review`, `learn`, `sync` write |
| `ocean browser` | drive a browser session | Runs; `upload`, `submit` need `--approve` |
| `ocean memory` | search, read, review and maintain memory; `hygiene` re-checks records' paths, URLs and repos, `drift` finds records changed without an audited write | Reads; `approve`, `delete`, `restore`, `reindex`, `sync --apply`, `purge --yes`, `hygiene --yes`, `drift --yes` write |
| `ocean capture` | put things into Ocean: `note "<text>"` (into `00-inbox/captures/` with frontmatter), `idea` (save, list, classify, discard), `observe -- <command>` (run and record output), `import` (what AI clients hold, as review candidates), `desktop` (facts from Claude Desktop's chat, from the app's local store); `add`, `scan`, `list`, `promote`, `discard` work the idea inbox | Writes; `import` reads as a dry run and `--yes` writes; `desktop --dry-run` reads; `observe` runs |
| `ocean day` | the day's notes: `start` the morning half of today's note (`--apply` writes); `end` harvests a day's sessions into knowledge (undo per day; archive after 30 days); `week` a weekly digest; `month` last month against your goals; `brief` the daily or weekly brief from your interests' feeds; `interests` propose, decay, keep, skip; `express` draft a CV section, LinkedIn post or scholarship paragraph; `auto` runs the rhythm once per period with no model (the service runs it) | Writes; `start` reads without `--apply` |
| `ocean health` | Ocean's health numbers from real data (`scorecard`, the default; `--write` saves `01-daily/scorecard/`); `failures` records by signature in `05-knowledge/lessons/` (`open → fix-landing → absorbed → superseded-by`, guardrail ladder `lesson → doctor → test`); `telemetry` recurring session errors and failing providers, as proposed backlog lines; `curator` marks lessons and skills stale after 30 days unused (or 90 unreviewed) and archives them after 90; `nightly` the nightly jobs with no model, then the morning digest in `01-daily/digest/` | Reads; `failures open`, `status`, `climb`, `telemetry`, `curator --yes`, `nightly --yes` write |
| `ocean obsidian` | connect, sync and write to an Obsidian vault | Writes; vault writes need `--read-write` and `--apply` |
| `ocean hook` | session hooks the AI clients call | Writes session records |
| `ocean migrate` | migrate the session store | Reads (dry run); `--apply` writes |
| `ocean intercept` | run an AI CLI with session capture (the shims call it) | Runs |
| `ocean layout` | move the workspace to the current layout | Reads (`plan`); `apply --yes`, `rollback --yes` write outside |

`hook`, `migrate`, `intercept` and `layout` are called by clients, shims and migrations; `ocean
--help` lists them last, as internal. The names that were commands of their own before the merge still
work and, on a terminal, say what they became:

| Old name | Now |
| --- | --- |
| `onboard`, `env` | `setup onboard`, `setup path` |
| `repair`, `lifecycle` | `doctor repair`, `policy checkpoint` |
| `loop` | `tasks loop` |
| `session`, `handoff` | `sessions`, `sessions handoff` |
| `operate`, `intent` | `run --op`, `run --op --dry` |
| `gateway` | `service webhook` |
| `client`, `install`, `update`, `remove`, `catalog`, `auth` | `clients` (`client status` is `clients wrappers`), `clients install`, `clients update`, `clients remove`, `clients catalog`, `clients auth` |
| `market`, `scout` | `connectors market`, `connectors scout` |
| `skill` | `skills` |
| `note`, `idea`, `observe`, `pull`, `desktop` | `capture note`, `capture idea`, `capture observe`, `capture import`, `capture desktop` |
| `daily`, `harvest`, `distill`, `brief`, `interests`, `express`, `rhythm` | `day`, `day end`, `day week` / `day month`, `day brief`, `day interests`, `day express`, `day auto` |
| `failures`, `telemetry`, `scorecard`, `curator`, `upkeep` | `health failures`, `health telemetry`, `health scorecard`, `health curator`, `health nightly` |

No `ocean` command publishes anything. Publishing the engine (`scripts/publish.mjs`) and the
npm package are maintainer steps, each with its own confirmation ([publishing](docs/publishing.md),
[release](docs/release.md)).

## MCP

`ocean clients apply --yes` adds Ocean's MCP server to each supported client; `ocean mcp
config` prints the entry for a client you configure by hand. The server is local `stdio`
only and receives no provider credentials. It offers:

- **reads** — `brain_search`, `brain_read`, `brain_neighbors`, `memory_read`,
  `memory_history`, tasks, sessions, handoffs, projects, profiles, `ocean_context`,
  `ocean_status`, `ocean_doctor` and `people_lookup` (a person by exact name or alias);
- **writes** — `memory_write` (only when you ask a client to remember or change something;
  an update must name the record's current hash), `memory_propose` (a candidate for your
  review), `memory_delete` (soft, undone by `memory_restore`), `ocean_handoff_create`, and
  `ocean_session_promote`.

Every call is logged as `{ts, client, tool, ok}` only — never the question or the content —
in `bridge/state/mcp/calls.jsonl`; `ocean clients ledger` summarizes it. See [MCP](docs/mcp.md).

## Agent skills

Ocean ships provider-neutral Agent Skills under `packages/cli/skills/core/`, invoked
by name from any registered client. The core loop:

- `catch-up` — reconstruct project state, completed work, blockers, and the next action.
- `core-thinking` — separate facts from assumptions and choose the smallest valid
  solution before executing.
- `verification` — turn an implementation claim into a focused, repeatable check.
- `handoff` — write `handoff.md`, a six-part continuation packet in the open task folder, for the next session.

Alongside them: `business-logic`, `design-thinking`, `graft`, `loop`, and `use-browser`.
See [skills/index.json](packages/cli/skills/index.json) for the current catalog.
`ocean skills learn <completed-session-id>` extracts a candidate skill from a finished
session, and `ocean skills review <candidate-id> promoted` activates it.

Skills reach every client by themselves. At each session start Ocean copies any new or updated
skill — the engine's core skills, and the ones in the skill hub (`bridge/skills/`, where
`ocean connectors market install` puts a skill and where you can make your own) — into Claude, Codex,
Gemini and Hermes. `ocean connectors market install|update` copies at once, and `ocean connectors market uninstall`
removes the copies it made. A copy you edited inside a client after Ocean's version is left as
you wrote it. `ocean skills sync` still does the core skills by hand.

## Public engine, private workspace, machine state

```text
~/ocean/                        private workspace (OCEAN_ROOT) — local only, never published
├── 00-inbox/ … 06-templates/   your records: inbox, daily, personal, professional,
│                               projects, knowledge, templates; your own notes in
│                               02-personal/notes/ — agents read them, never write them
├── charter/                    your rules and the policies they route to
└── bridge/                     machine state: sessions, config, client integrations, shims

<npm prefix>/lib/node_modules/@amoree-code/ocean/
                                the engine: code, the empty workspace template, skills
```

Three things are kept apart:

- **The engine** is public and read-only at runtime. It holds no record of yours.
- **The private workspace** holds everything that is yours. `ocean setup` seeds it from an
  empty template; nothing in it is ever copied back into the engine.
- **Machine state** (`bridge/`) is specific to one computer: sessions, client wiring, shims.

Two release gates enforce the boundary. The npm tarball is built by `pnpm release:pack`,
which refuses any workspace folder, machine-local config, credential file, source, test or
source map, any template file beyond its approved empty placeholders, and anything the
privacy scan flags (home paths, e-mail addresses, credential shapes). The source export
(`scripts/publish.mjs`) uses the same deny list. See [Security](docs/security.md).

## Security

- Ocean never stores provider credentials; each client keeps its own login.
- `bridge/` is created owner-only. Secrets do not belong in any Ocean file.
- Text Ocean keeps from a session — summaries, promoted results, handoffs — passes through
  redaction of secret shapes and your home-directory paths first.
- The MCP server is local `stdio` only; nothing listens on the network unless you start
  `ocean service webhook` (127.0.0.1, token required) or the opt-in remote MCP endpoint for a
  phone (`ocean mcp remote`, loopback behind your own tunnel, hashed per-client tokens,
  read-only plus review-only proposals).

See [Security](docs/security.md) for the workspace boundary and access control.

## Troubleshooting

- **`ocean: command not found` after install** — npm's global `bin` is not on `PATH`:
  `npm prefix --global` shows the prefix; add its `bin` to `PATH`.
- **`EBADENGINE`, `No such built-in module: node:sqlite` or `does not provide an export named
  'backup'`** — Node is older than 22.16;
  upgrade it and reinstall.
- **The workspace is in the wrong place** — set `OCEAN_ROOT` and run `ocean setup` again.
- **A client does not see Ocean** — run `ocean doctor`, then `ocean clients apply --yes`,
  and restart the client.

More in [Troubleshooting](docs/troubleshooting.md).

## Development

```bash
git clone https://github.com/amoree-code/ocean.git ~/ocean/kernel
cd ~/ocean/kernel
pnpm install
pnpm build
node packages/cli/dist/main.js setup
pnpm test
pnpm check
```

A checkout inside a workspace (`~/ocean/kernel`) serves that workspace (`~/ocean`); elsewhere
it uses `~/ocean` like an installed package. The test suite uses temporary workspaces and
SQLite databases; it never invokes a real provider or needs an API key. `docker build -t
ocean-test . && docker run --rm ocean-test` runs it in an isolated image.

Ocean is versioned as one unit; every package shares the version in its `package.json`.
Every pull request adds a line under **Unreleased** in the [changelog](CHANGELOG.md).

## Documentation

- [Operating model](docs/operating-model.md) — ownership, request flow, and the provider boundary
- [Architecture](docs/architecture.md) — packages, layers, and the public/private boundary
- [Workspace](docs/workspace.md) — layout, path resolution, and `ocean setup`
- [Entry points](docs/entry-points.md) — `ocean run`, the shims and the managed PTY
- [Profiles](docs/profiles.md) — schema, loading, and the default profile
- [Sessions](docs/sessions.md) — storage, status lifecycle, and CLI usage
- [Providers](docs/providers.md) — supported providers and how they are invoked
- [Context](docs/context.md) — how the prompt context is assembled and bounded
- [MCP](docs/mcp.md) — the MCP servers, client wiring and the gateway
- [Browser](docs/browser.md) — the browser capability and its approvals
- [Security](docs/security.md) — credentials, the workspace boundary, and access control
- [Publishing](docs/publishing.md) — how the public source export is checked and pushed
- [Release](docs/release.md) — building, checking and publishing the npm package
- [Troubleshooting](docs/troubleshooting.md) — common errors and how to resolve them
- [Migration](docs/migration.md) — what changes between versions and how to move a workspace
- [Changelog](CHANGELOG.md) — what changed, per release

## License

Ocean is open source under the [MIT License](LICENSE).
