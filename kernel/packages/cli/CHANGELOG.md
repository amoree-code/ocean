# Changelog

## 3.19.1

- docs(readme): the root README is one self-contained page: the violet Ocean icon, a without/with Ocean comparison and the philosophy up top, install first with checkpoints, and Mermaid diagrams, checklists and tables for every feature (#461)

## 3.19.0

- test(cli): the bundle and chat-skill tests unpack zips with `tar` on Windows, where `unzip` is not on the PATH, so the Windows gate passes (#459)
- chore(style): format the files that had drifted from the formatter and sort one import, so `check:style` passes again (#456)
- fix(companion): the AI settings page read its on/off switch through a helper that does not exist there, so the page could not draw; it now reads the setting like every other page (#455)
- feat(ui): Obsidian's Home follows the Tide Obsidian screen: a greeting with an ask field that copies the question, four task tiles, what needs you beside the work done, and projects beside your recent notes (the app keeps Orbit) (#454)
- feat(companion): the first-run flow is a centred column on a violet glow, with the orb and "Meet Ocean" on the first step, pill buttons and a row of progress segments (#453)
- feat(companion): desktop widgets show an orb and "N need you" with a Review pill, and the summon bar's close button is an Esc chip with a Copy button on answers (#452)
- feat(companion): the voice bar shows a small state label over what was heard, large, with a longer waveform, and the glow shows how to call Ocean (the summon keys, and the name when the wake word is on) (#451)
- fix(ui): the light theme's red and green match the Tide reference (`#b42318`, `#14703f`) in the app and Obsidian (#450)
- feat(ui): Ocean Home in Obsidian shows the same Home and pages as the Companion app (it replaces the panel dashboard and CUSTOMIZE); typing in a search box no longer loses the cursor after one letter
- feat(ui): the Work board uses Ocean's task states and shows finished tasks; stuck runs are one banner with Clear all; Profiles can suggest a profile from a typed job
- fix(companion): a stuck run has a Clear button that ends it, Retry shows only on workflow runs, and a test build no longer rewrites the login item
- feat(tasks): `ocean tasks dispatch finish <id> --done` records the owner's confirmation of the definition of done and closes the task; without it the unticked items are listed, and a cleaned-up task that stayed open can be finished again (#448)
- fix(tasks): a dry run of `ocean tasks archive <id>` no longer reports a half-archived task as "task not found" (T-366)
- feat(tasks): `ocean tasks archive <id>...` archives only the named tasks and says why a named id was not archived (unknown, or not done or cancelled); without ids it behaves as before (#446)
- fix(tasks): `ocean tasks dispatch finish` also cleans up a branch that has follow-up commits (a changelog line, a CI fix) once the whole branch is in the remote base and the reviewed commit is still under them; a squash merge or a rewritten branch is still kept (#445)
- feat(tasks): `ocean tasks dispatch approve <id>` shows what the dispatched task cost on the approval preview, taken from the same spend the budget counted, and "not recorded" when the task has no figure (T-365) (#444)
- fix(tasks): `tasks complete` no longer counts a Blockers line that starts with "None" as an unresolved blocker (#443)
- feat(tasks): `ocean tasks dispatch finish <id>` runs after the owner merged the PR: it removes the agent's worktree and local branch (only while the branch is still at the reviewed commit), marks the dispatch merged and closes the task; it changes nothing while the PR is not merged and never touches the remote (#442)
- feat(tasks): `ocean tasks draft "<sentence>"` has the chief of staff (read-only, no shell) turn one sentence into a task with its own definition of done; the task is only written until `--go` assigns it to the developer and marks it ready, and a reply not in the asked shape or a request an open task already covers makes no task (#441)
- feat(tasks): the roles of the agent cycle are written down and enforced: a developer profile must be writable in its worktree and run no commands, a reviewer or chief-of-staff profile must write nothing, and a dispatch whose profile breaks its role stops before the task is claimed; each row of the role table has a test (#440)
- fix(tasks): agent spend is counted by price (a cache read a tenth of an input token, an output token five) instead of raw tokens, and the read-only reviewer runs lean (no user settings, plugins or MCP servers), so a one-file review no longer reads ~30k of context on every call; the default budget is 150k weighted tokens per profile (#439)
- feat(tasks): a dispatched change whose checks failed or whose review asks for changes goes back to the developer for up to two fix rounds, folded into the same single commit, under one token budget for the whole task (developer's plus reviewer's); a fix round that fails or overspends is dropped and the last reviewed commit stands (#438)
- feat(tasks): `ocean tasks dispatch once` runs the project's `verify` commands on the agent's change in a macOS sandbox (empty HOME, localhost-only network) before review; a change whose checks failed or did not run cannot be approved, and a refused verify command now fails `tasks verify` instead of being skipped (#437)
- fix(tasks): a failed task verification shows the last lines its command printed, and a command that prints a lot is no longer reported as failed for that alone
- feat(ui): every app page follows the Tide design, with new Skills and Tools pages, Settings pages listed in the side bar, delete and rename for files and meetings, task titles before their numbers, steadier scrolling and no floating orb (#422)
- fix(tasks): a verification command with a label other than `AC-n:` (say `P1: pnpm test`) is refused with "label must be AC-n" naming it, instead of "not allowed" (T-361)
- refactor(runs): two helpers used only in their own file are no longer exported (T-360)
- fix(tasks): a checkpoint replaces the whole Next action instead of stacking old ones; a dispatched review only approves on its first line and on a diff it saw in full (T-358)
- feat(tasks): `ocean tasks dispatch approve <id>` shows what a dispatched change would publish, and with `--yes` pushes the reviewed commit and opens the PR; it refuses `main`, a moved branch and unpushed base commits (T-358)
- feat(tasks): each dispatched agent run has a token budget (the profile's `budgetTokens`, else 500000); a Claude run is stopped when it goes over, and the spend is written on the task (T-358)
- feat(tasks): `ocean tasks dispatch once` runs a ready task through a developer and a different reviewer in its own worktree, and pushes nothing (T-358) (#431)
- feat(runs): a Claude agent with `writePolicy: workspace` writes only inside its own linked git worktree, with no shell, settings or MCP (T-358) (#430)
- feat(workflows): a command step with `capture: true` hands its output to the agent steps after it as data, and an agent step with `save: <name>` saves the agent's final text as an inbox note, so a read-only provider can still produce a written brief (T-357)
- fix(sessions): a run that fails while it is being prepared (missing skill, provider lookup) is recorded as failed with its real error, instead of the failure handler throwing "Invalid session status transition: created -> failed" and hiding the cause (T-357)
- fix(workflows): an agent step in a workflow with a guard runs under an approved run contract, so a profile that writes or needs approval no longer fails with "Writable profile runs require an approved run contract"; a workflow without a guard still refuses (T-357)
- docs(skills): AGENTS.md and the README name the `handoff` skill, not the retired `session-handoff` (#426)
- feat(skills): the `session-handoff` skill is now `handoff`: it writes a six-part `handoff.md` (goal, where things stand, files involved, what changed, what failed and why, next step) into the open task's folder so the next session finds it (#423)
- feat(companion): a Meetings page records through `minutes` and shows what it wrote: the transcript, and decisions, actions and words per speaker when the file has them (#421)
- feat(companion): a Files page opens, edits and creates the notes of your vault; a save never overwrites a note that changed on disk, and keeps the previous version (#420)
- feat(ui): the eye is replaced by the Ocean icon, a violet sphere with moving water, in the app, Obsidian, the floating button, the summon bar, the menu bar and the app icon (#419)
- feat(ui): every profile has its own icon, the Profiles page shows what the picked one can use and how often it ran, and Home gets charts for work done, task mix, spend and busiest profiles (#419)
- feat(companion): calling Ocean by key or by name lights up the screen the pointer is on, with a bar that rises from its bottom edge (#418)
- feat(ui): the app and the Obsidian plugin get side navigation with pages for Home, My day, Approvals, Work, Profiles and Memory; Settings moves into it (#417)
- Dispatch checks each profile against its role (developer, reviewer, chief of staff) before it starts.
- Dispatch counts agent spend by price and runs the reviewer lean, so token budgets match what a run costs.
- Dispatch runs the project's `verify` commands on the agent's change inside a macOS sandbox (no network but localhost, an empty HOME, no private files). The results go to the reviewer and the approval preview, and a change whose checks failed or did not run cannot be approved. A refused verify command now fails `tasks verify` instead of being skipped.
- Add `ocean tasks dispatch finish`, which cleans up after a merged dispatch.
- Dispatch sends failed checks and review findings back to the developer for up to two fix rounds, amended into one commit, under one shared token budget.
- Add `ocean tasks draft`, which drafts a task from one sentence.

## 3.18.0

- feat(ui): the app and the Obsidian plugin take the new Tide look: Violet Bloom colours, rounded cards and buttons, bundled fonts that work offline, and sentence case labels by default (#415)

## 3.17.1

- fix(companion): releases get the desktop app again: the update is signed with a new key, and a signing failure no longer holds back the download (#414)

## 3.17.0

- feat(companion): the desktop app can update itself: it looks on launch and once a day, and the menu bar icon offers the new version, checked against Ocean's update key before it installs (#413)

## 3.16.0

- feat(companion): each release now attaches the desktop app for Apple silicon Macs (`Ocean-macos-arm64.zip`), not signed by Apple, so the first launch needs Open Anyway in System Settings (#412)

## 3.15.0

- feat(companion): Home gets a Today panel with the morning plan and evening summary, and Settings > Memory lets you read, edit or forget what Ocean remembers, with undo (#411)
- feat(companion): when a Composio call fails because an app is not connected, Settings > AI tools offers to connect it (#410)

## 3.14.0

- feat(companion): onboarding gets an AI tools step (see what each change does first, connect the ticked ones, undo any), and Settings > AI tools names a connector a profile uses whose keychain sign-in is missing (#409)

## 3.13.0

- feat(companion): an optional desktop widget (Small, Medium or Large) sits behind your windows on every Space and shows what needs you, what is running and what is next; off by default, switched on in Settings (#408)

## 3.12.0

- feat(companion): Settings gets an AI tools page: connect or disconnect Ocean in each AI client (the changes to its files are shown first, with undo), see connectors and MCP servers, and accept or reject lessons; the local API gets the routes behind it (`/clients`, `/connectors`, `/mcp`, `/skills`) (#407)

## 3.11.1

- fix(ui): the dashboard no longer says "all clear" when the approval queue cannot be read; red text in the dashboard edit bar reaches WCAG AA in the dark theme; adds a story page for the shared dashboard (`node packages/ui/stories.mjs`) and a contrast test for its themes (#406)

## 3.11.0

- feat(companion): the app gets an AI on/off switch and a choice of talk provider (claude, codex, deepseek, openrouter) from Settings, the summon bar and the eye menu; the summon bar creates a task from "create task <title>" after a confirm card (`POST /tasks`); `scripts/bundle.mjs` builds `Ocean.app` with its icon; theme, letter case, reduced motion and the AI switch are shared with the Obsidian plugin through the service (`GET/POST /settings`, new Settings tab in Ocean Home) (#404)

## 3.10.2

- fix(companion): Settings → Appearance shows the active theme's colours after the THEME chip changes it; in paper the swatches showed the dark values, because Settings read the colours before the dashboard's theme had changed (#403)

## 3.10.1

- refactor(companion): the app's windows share `packages/ui` instead of copying it: one table of approval risk signals and one set of queue actions for the dashboard, the approval card and the eye; the hub reads the queue and running runs once for every window instead of each window reading them again; and every app page takes its colours and themes from `home.css` tokens, so paper and contrast reach the settings, card and eye too (#402)

## 3.10.0

- feat(companion): talk knows your work: every `/talk` turn carries a short read-only snapshot of open tasks, the approval queue and running, queued and recently failed runs (repeats grouped with a count), so questions like "what am I working on?" or "is anything failing?" are answered in the turn itself, without an agent run (#400)
- perf(companion): spoken answers come about three times faster: `/talk` keeps a spare Claude Code process warm between turns (claimed by the next turn, dropped after 10 quiet minutes, a cold start when there is none) and takes the answer as soon as the model gives it instead of waiting for Claude Code's turn summary; a talk turn goes from about 5 s to about 1 s (about 2 s with the work snapshot) (#400)
- feat(companion): the eye starts speaking an answer at its first sentence: `POST /talk` with `stream: true` answers NDJSON (a line per sentence of `say` as the model writes it, then the reply), the app says each sentence as it arrives in one turn of speech, and the eye says only what the stream did not cover; without `stream` the answer is unchanged (#400)

## 3.9.0

- feat(companion): hold Control+Option+V to talk: speech becomes text on the Mac with whisper.cpp (Arabic to the Iraqi dialect pack, English to Turbo, language detected per clip) and opens in the summon bar without sending anything; Settings > Voice to choose packs, download them in the background (a stopped download continues where it stopped), and test the microphone (#398)

## 3.8.0

- feat(companion): voice benchmark (no UI) that records the owner's sentences and measures four local Whisper models and the system voices, so the default voice packs come from measurements: the Iraqi dialect model for Arabic, turbo for English (#397)

## 3.7.0

- feat(companion): the eye, a floating presence that shows Ocean's state (needs you, working, paused, error, offline), a hover peek, a click panel to approve, reject or ask, bubbles for new items and finished runs, drag and snap, and Settings > The eye (#396)

## 3.6.0

- fix(release): the version step skips package folders with no package.json, so packages/companion (a Tauri app) no longer stops every release at ENOENT (#395)
- feat(companion): summon bar (Control+Option+K: ask Ocean from any app, see the profile, run only on Run), an always-on-top approval card with hold-to-approve for risky items, a notification banner fallback, quiet hours, and a fixture service so tests never call the real approve or ask routes (#394)
- feat(companion): remappable shortcuts (global and in-window, recorder, clash handling, rollback when macOS refuses the keys), a SETTINGS button in the dashboard header, CANCEL in CUSTOMIZE, an UPPERCASE / Sentence case switch for labels, and a cleaner settings dialog with a font picker
- feat(companion): Ocean desktop app (Tauri) with a live dashboard, a settings panel, a first-run setup flow and Arabic UI text (#392)

## 3.5.1

- fix(cli): `GET /events` treats a missing session database as an empty ledger, so the first run on a fresh install is announced instead of skipped

## 3.5.0

- feat(ui): Ocean Home split into a host-neutral `core.js` and the Obsidian shell `obsidian.js`; the build also writes a browser bundle (`dist/ui.js`, `dist/ui.css`) for the desktop app, and the plugin reads the API port from `bridge/state/api.json` (4747 if absent)
- feat(cli): `GET /overview` (read scope) returns every project's tasks without goal text, the project count and a year of note activity, so a client with no vault can draw Home; `GET /events` now also streams `queue`, `run` and `cost` events (ids and states only) so clients stop polling

## 3.4.0

- feat(ui): Ocean Home dashboard as an Obsidian plugin in `packages/ui` — live panels, CUSTOMIZE mode (drag, corner resize, field toggles, templates), and auto, dark, paper and high-contrast themes; install with `node packages/ui/build.mjs --vault <vault>` and no build tools
- feat(cli): `GET /schedule` (read scope) lists the local schedules (id, profile, enabled, interval, next run) without exposing prompt text

## 3.3.0

- feat(work): T-346 work engine — every run (schedule, task loop, workflow, ask) has a state in `GET /runs` (queued, running, waiting-approval, done, failed, cancelled, skipped; `POST /runs/:id/cancel|retry`); a workflow is a Markdown file in `bridge/workflows/<id>.md` whose steps (agent, command, approval, notify) each go through the decision check (`ocean workflows list|test|run|approve|cancel|retry|enable|disable|fire|templates|install|create`); it starts from `manual`, `every <n><unit>`, `event <name>`, `webhook <name>`, `composio <slug>` or `file <path>`, with one open run per workflow and a 24 h `max_runs` ceiling; four templates (`morning-brief`, `pr-merge-sync`, `failure-triage`, `weekly-review`) install switched off; a failed run follows `on_fail`: `stop`, `escalate` (a note in `00-inbox/escalations/` and a failure record) or `retry` (30 s, then x4 up to an hour, up to `retries`, then escalate), and the same failure twice in a row stops and escalates (#388)

## 3.2.0

- feat(cli): T-345 decision engine — an action runs on its own only when it is reversible, costs no money, adds no outside recipient and confidence is at least 0.8, otherwise it waits in a queue (`GET /queue /actions`, `POST /queue/:id/approve|reject`); auto actions are logged with a 24 h undo and a pre-image snapshot (`POST /actions/:id/undo` restores it, and refuses if a file changed since); three identical approvals propose a rule in `bridge/rules/` that waives low confidence only; `POST /pause` and `POST /resume` stop every write, run, schedule and loop; `bridge/config/spend-caps.json` sets a USD cap per profile per day from `ocean cost`, a profile at its cap is paused for the day and you are notified (`GET /caps`, `POST /caps/:profile/lift`, `ocean cost --caps`); `ocean operate` now auto-runs a high-confidence write, and `task.complete`, `project.create` and `project.update` always queue (#387)

## 3.1.0

- feat(cli): T-344 foundations — profile routing picks a routed profile instead of `base`; one health report (doctor, telemetry, failures, schedules, scorecard) behind `ocean health`, a daily service check and the API; a notify port with macOS, Linux and Windows adapters and quiet hours (`bridge/config/notify.json`); a local API served by `ocean service` on 127.0.0.1 (scoped tokens, rate limit, `GET /status /health /profiles /sessions /tasks /cost`, SSE `/events`, `POST /ask` that needs `approved: true`, `POST /webhook` for the gateway; the token sits in the OS keychain, `ocean service token` prints it); scheduled runs carry a guard-approved run contract, so `scholarship-watch` runs (#386)

## 3.0.0

- refactor(cli)!: T-343 renames the packages — `loop` is now `work`, `market` is `connect` and `harness` is `cli` (`packages/cli` holds the `ocean` binary); `ocean client sync` repoints client, service and shim entries that still name `packages/harness` (#374, #375, #376)
- refactor(cli)!: T-343 merges 62 commands into 23 listed ones (`setup`, `uninstall`, `doctor`, `policy`, `context`, `project`, `tasks`, `sessions`, `run`, `profiles`, `schedule`, `service`, `cost`, `clients`, `connectors`, `mcp`, `skills`, `browser`, `memory`, `capture`, `day`, `health`, `obsidian`) plus `hook`, `migrate`, `intercept` and `layout`, which clients and shims call; the 36 names that went (`loop`, `session`, `handoff`, `client`, `install`, `auth`, `market`, `scout`, `pull`, `note`, `rhythm`, `harvest`, `upkeep`, `scorecard` …) still work and, on a terminal, print what they became (hooks, shims and the service print nothing extra); `ocean doctor repair --fix` replaces `ocean repair --apply` (the old pair still works), `client status` is `clients wrappers`, `lifecycle` is `policy checkpoint`; `command-registry.ts` splits into one file per command under `interfaces/cli/commands/`; the README command map lists the old names
- chore(clean): T-342 removes dead code and stale docs — five unused modules (verification report, daily narrative, context compression, task linker, session pointer) and their tests, three shell scripts replaced by `ocean` commands, about 257 unused exports and types, and the `market` dependency from `brain` (signal detection moved into `brain/memory`); `knip` now checks package entry exports (`includeEntryExports`); `docs/architecture.md` is rewritten for the seven-package layout; `ocean layout` prints a deprecation notice and goes in the next major release (#372)
- feat(tasks): a task with several pieces of work lists them under `## Phases` as checkboxes and lands them all on one branch in one PR; `ocean tasks sync` moves it to `in-qa` only once every phase is ticked (an open PR with a phase still open keeps it `active`, and sends a `todo` or `in-qa` task there), and a task with no `## Phases` section behaves as before (#371)
- feat(cli): `ocean cost [--days N] [--by day|hour|client|project|model|session|kind] [--json]` shows what Claude use cost at API list price, from the transcripts every Claude client writes under `~/.claude/projects` (each request counted once by message and request id; 1-hour cache writes priced at 2x input, 5-minute at 1.25x; prices in one dated table), session capture's calls from the tokens in `extraction-log.jsonl`, and the Desktop app's plan meter; it reports spend by kind (interactive, subagent, capture), the share of cost above 100K tokens of context and the top five sessions, flags a day above twice the median of the seven before, a session over $15, capture spend in hours with no session of yours, five capture failures in a row and any model without a price, and names what no local file shows (claude.ai chats, Cowork tasks, cloud routines) (T-340) (#370)
- feat(memory): session capture spends fewer calls and records what each costs — Desktop capture runs at most hourly (`StartInterval` and `ThrottleInterval` 3600, was 900 and 300); a chat that is only quiet, not closed, waits until it has 2,000 characters of new text (a closed chat or `--latest` is read whatever its size); each call's reported tokens (input, output, cache read, cache write) go into `extraction-log.jsonl`, and `ocean sessions cost` sums them, estimating only lines without them (T-340) (#370)
- fix(memory): session fact capture no longer retries a failing call every 15 minutes forever — a Desktop chat stretch is tried three times (1 h, 6 h, 24 h apart) then parked until the chat gets a new message, a sign-in failure pauses all calls for 30 minutes, each failure is logged with a reason code (`auth`, `timeout`, `exit`, `no-answer`, `bad-answer`), and the call sets `USER`, `LOGNAME` and `HOME` so a launchd job is not "Not logged in" (T-340) (#369)
- fix(context): Claude Desktop is recorded as not re-listing: its app host (`claude-ai`) and its chat agent (`local-agent-mode-<server>`, matched by prefix since the name ends in the server's own name) are pointed at `ocean_call` by `ocean_tools {open}` (T-339)
- fix(context): Hermes, which sends the Python SDK default `clientInfo` name `mcp`, is recorded as not re-listing: it re-lists on `list_changed`, but `hermes -z` keeps the model's tools fixed for the turn, so `ocean_tools {open}` points it at `ocean_call` (T-339) (#367)
- feat(context): Context v4 — `charter/core.md` keeps only the hard boundaries and a router line, every policy carries trigger frontmatter and the prompt hook adds at most two matching policy lines per prompt, once per session (`ocean policy list` shows triggers, `ocean policy validate` checks them, `ocean_context {policy}` reads one); Ocean's MCP server lists 8 core tools (about 5.8 KB of schemas), `ocean_tools` opens a group and `ocean_call` calls any tool through the write gate, the prompt hook's selection widens the server's and the gateway's lists with `list_changed` and a member's own `list_changed` reaches the client; `ocean mcp probe-client` measures which clients re-list, and a client known not to (Codex) is told to use `ocean_call`; `ocean connectors list|doctor|add --approve|remove|auth` keeps one hub of pinned, token-free connector entries (built-in: Meta through Composio, for `marketing-ads` and `analysis`) and the gateway lists an MCP connector only where the profile uses it; `ocean scout <profile>` writes a read-only report of candidate servers and installs nothing (T-339)
- feat(mcp): Ocean's MCP server lists 18 core tools (12,009 B of schemas) and opens its 13 ops tools on the `ocean-ops` profile, `ocean_profile_get ocean-ops` (with `list_changed`) or `OCEAN_MCP_TOOLS=all`; hidden tools stay callable, directly and through the gateway; `ocean context cost` adds an MCP-schema column measured over a real `tools/list`, for the folder and for Claude Desktop; `ocean profiles doctor` turns repeated routing misses in the selection log into suggestions, offered at session end (T-338) (#365)
- feat(gateway): the MCP gateway lists only the members the session's profile names in `mcp:` (Ocean's own server stays ungated; no profiles installed, or `--profile '*'`, gates nothing), and `gateway__use_profile` switches profile mid-session with `list_changed`; each member's listing is cached in `bridge/market/gateway-manifests/`, so a cached member starts on its first call instead of at launch; an npm member with an exact version runs from a pinned copy under `bridge/market/packages/` (pinned in the background after its first `npx` start), so later starts spawn no `npx`; the client's MCP roots are forwarded to members; browser errors such as a stale page or uid carry a one-line hint naming the next call; first-party servers left out by `--installed-only` are no longer logged as not routed; `use-browser` 1.2.0 is an 8-rule browser playbook (T-338) (#364)
- feat(profiles): Ocean chooses each session's profile — one resolver, `resolveProfile()`, replaces the `ocean run` rule table and picks the primary profile from the project's `project.json` `profiles`, then the task, then the repository's signals (dependencies, top-level files), else `base`, with no model call; prompt triggers only add up to two secondary profiles; the old profile names answer for the new ones, and a profile is chosen by name only, so its identity and session resume do not change; the start line and `ocean_context` carry `profile=<name>` (within the 256-byte cap) and a one-line brief of at most 200 bytes; the new MCP tool `ocean_profile_get` returns a profile's bundle (at most 2 KB) and `ocean_profiles_list` adds kind, description and triggers; each choice is logged to `bridge/state/profiles/selections.jsonl`; the profile loader, repository signals and the tokenizer move into `@ocean/core` so the hook and the MCP server share them (T-338)
- feat(skills): `ocean skill doctor` flags a skill one client loads twice — two folders under its skills root, or (Claude) a user skill and an enabled plugin's skill of the same name — as a `DUPLICATE:` warning; Desktop's `synced/<account>` caches under `~/.claude/skills` are not counted, since Claude Code does not load them (T-338)
- feat(skills): the skill router weighs the session's profiles — a skill that already matches the prompt scores +4 when the primary profile (from the project, task and repository, as at session start) lists it and +3 when a profile the prompt itself triggered does; a boost the top skill and a runner-up share does not make them count as close, so a profile full of similar skills does not silence the router (T-338)
- feat(skills): `ocean skill doctor` checks skills against profiles — a profile that names a skill neither core nor in the hub, or that does not load, fails the command; a skill only a client ships (Claude's `xlsx`, `docx`, `pdf`, …, found in its skill folders) and a hub skill listed by no profile are reported as warnings, the latter to be adopted into a profile or archived; the `analysis` profile no longer names `dataviz`, which no client holds on disk (T-338)
- feat(profiles): fourteen domain profiles ship as v3 Markdown templates (`base`, `frontend`, `backend`, `qa-testing`, `code-review`, `security`, `devops`, `marketing-ads`, `marketing-content-seo`, `analysis`, `product-strategy`, `docs-office`, `ocean-ops`, `learning`) with their triggers, signals, skills, gateway members and connectors, each extending `base`; `ocean setup` installs the ones a workspace lacks and never replaces an installed or edited one; binding or registering a project (`ocean project bind | register`, the session-start auto-register) writes the profile its repository points at into `project.json` `profiles` once, and an owner's edit is never replaced (T-338)
- feat(profiles): profiles are Markdown — `bridge/profiles/<name>.md` holds every field as YAML frontmatter and the instructions as its body (Obsidian-editable; `.json` and the legacy directory still load), a name kept in both forms is refused by `ocean run` and reported by `ocean doctor` (`PROFILE_COLLISION`), `extends: <profile>` inherits a parent's fields (child wins key by key, cycles and chains deeper than 4 refused), schema v3 adds `kind`, `triggers`, `signals`, `mcp`, `connectors`, `composio` and `plugins` without changing any v1/v2 identity, every profile reader lists through one place, shipped templates and `ocean setup`'s default are Markdown, and `ocean profiles migrate --check | --apply | --rollback` converts JSON profiles with their identity unchanged (sessions still resume), a checksummed JSON copy per file and an all-or-nothing apply; adds the `yaml` dependency to `@ocean/core` (T-338) (#362)
- fix(harvest): a lesson or decision harvested from a project's session is scoped to that project (`scope: project:<id>`), so a search from another project no longer surfaces it — Ocean's own (`ocean`) records stay global, since every session runs on Ocean; a record's title is cut at a word instead of mid-word, and a "problem → fix" line is titled by its problem, the fix staying in the body (#361)
- fix(projects): a Claude project shared with the owner in a team organization (view only, no `chat_project:delete` permission) is no longer counted as one of his — Ocean neither warns about its name nor registers it as an Ocean project; his own projects there still count (T-330) (#360)
- fix(projects): the Claude project names Ocean keeps come from each account's newest full project list plus anything newer, not every response the cache ever held — a project deleted in Claude (seen only in an older lookup by uuid) drops out, and an account not seen for 30 days longer than the newest one is left out, so `ocean project doctor` stops warning about names that no longer exist (T-330) (#359)
- feat(sessions): `ocean sessions relink --dry-run | --yes` brings old session records to what new sessions write — a CLI record takes its project and task from the store row (canonicalized through aliases, so `star-people` → `starpeople-dashboard`, `crm-web-sdk` → `stardesk-web-sdk`; a folder name no project knows, such as `kernel` or a scratch folder, becomes `""`), a Desktop record takes `conversation_title`, `claude_project` and the linked project from the conversation map, `started`/`ended` and the activity counts come from the kept transcript (counts only when read whole), and a project decided after the fact is marked `project_how: backfill`; pending project-fact candidates whose project now resolves get that project's `memory/` as target; only frontmatter changes, every changed file is copied to `bridge/state/backups/relink-<time>/` first, a file edited since planning is left alone, and a second run changes nothing (T-337) (#358)
- fix(sessions): headless runs are never captured and Codex hook trust is checked — a Codex rollout whose `session_meta` names `originator: codex_exec` is skipped by the session-end hook and by fact capture (no store row, no model call); `ocean doctor` reports each of Ocean's Codex hooks that has no `[hooks.state]` trust entry (an untrusted SessionEnd hook never runs, so the session is never recorded) with the step to trust it in Codex, and never writes `trusted_hash` itself; tests guard the existing `FACTS_CALL` skip and fail when a record writer takes a project from a folder `basename` (T-336)
- feat(sessions): extraction is project-aware and cheaper — a bound session's prompt names its project and its project facts cannot go elsewhere, an unbound one gets the known projects (ids + aliases, ≤ 1 KB) to answer from or `none`, and a project fact with no known project is kept in `00-inbox/unrouted/` with its suggested project; tool results keep at most 240 characters and stay on their own lines (fixing tool-sourced facts, which never grounded once turns were flattened), the same turns are never extracted twice, and each call is logged to `bridge/state/extraction-log.jsonl`, summed by the new `ocean sessions cost` per day and week (T-335) (#356)
- feat(sessions): every session record (CLI, Desktop, closeout) carries a bounded metadata block counted without a model — `project_how`, `project_confidence`, `branch`, `started`/`ended`/`duration_min`, `turns_user`/`turns_assistant`, top-5 `tools`, top-8 repo-relative `files`, `model` and the digest call's `extraction {model, input_chars, ms}`; the start brief shows the last session's task and branch, the weekly patterns add `Project decided by`, `Hours` and `Tools`, and `brain_search` gains `task` and `branch` filters (T-334) (#354)
- feat(desktop): Claude Desktop chats are filed under their project — the refresh keeps each claude.ai conversation's title and Claude project (`claude-conversations.json`), and a Desktop record takes its project from a hand binding, else its Claude project's name, else none, carrying `conversation_title` and `claude_project`; a Claude project name seen for the first time is linked, only suggested when near a known name, or registered and aliased; MCP gains `ocean_project_link {project|name+create}`, `ocean_session_save {project}` and `ocean_context {project}` (that project's start brief); CLI gains `ocean desktop link <id>`, `ocean desktop capture --latest --project <id>` and `ocean project snippet <id>` (T-333) (#353)
- feat(projects): one project, many names — `project.json` gains `aliases`, `matchProject` binds by id, name, alias, then the normalized form (case, spacing and ` - `, `|`, `_`, `.` are one separator; a form two projects share binds neither) while a near name (two edits, singular/plural, a former folder) is only ever suggested; `ocean project link "<name>" <id>` adds an alias and `--new <category>` registers and links in one step; `ocean project doctor` lists every unlinked Claude project, near-duplicate, typo, stray space, unknown record `project` and unreachable project with the command that fixes it, its count shown in `ocean doctor` and the weekly digest; a session in an unlinked repo gets one line at start (at most 120 bytes, once per name per day); `projectSlug` no longer repeats separators (`jira---karwatt` → `jira-karwatt`) (T-332) (#352)
- fix(sessions): every session record carries the project decided when its session began, never a folder's name — a working directory inside `04-projects/<category>/<id>/` resolves to that project (`matchedOn: "project-folder"`) instead of the workspace, the decision is kept as a `project_identity` session event read through `sessionIdentity()`, the digest and closeout records take `project` and the new `task` key from the store (`""` when unbound, where `kernel`, `packages` or a scratch folder's name used to land), and a digest's new `started`/`ended` come from the transcript's own timestamps instead of capture time (T-331) (#351)
- feat(sessions): every session starts where its project stands, and each week shows its patterns — beside the start line, hook clients and `ocean_context` get a start brief (at most 600 bytes, pointers only) listing the project's active, in-QA and blocked tasks with their next action and the last session's next step; the weekly digest gains a `## Patterns` section counted without a model: sessions by project, client and status, the untitled share, tasks named in two or more sessions, failure signatures repeated across sessions, and how many sessions left a next step (T-329) (#350)
- feat(knowledge)!: `05-knowledge/` has two folders, `decisions/` and `lessons/` — architecture records join decisions, and solutions, discoveries, failures, results and research become lessons whose `kind:` says what each was born as; the harvest, `ocean failures`, capture and session promotion write there (`knowledge/<decisions|lessons>` are the only targets), `routing.json` routes every kind to one of the two, Obsidian folder templates take the first type routed to a shared folder, and project references belong in the project's `docs/` (T-329) (#349)
- feat(memory): session capture files what it learns on its own, and every filing can be undone — a fact with a route becomes a new record (a record that exists, or a similar one, is never written over: that fact waits as a candidate), `ocean memory filed [--date]` and a "Filed" section in the daily note list each one with its `ocean memory undo <audit-id>`, which soft-deletes a created record or brings back the earlier version of an updated one and refuses once the record has changed; `ocean memory review archive [--yes]` moves the old review queue, unreviewed and audited, to `00-inbox/archive/candidates/` (T-329) (#348)
- feat(memory): session capture costs less and files only what was said or shown — a free triage skips the model call for a trivial chat (a greeting, one short lookup) and keeps a one-line record, extraction runs on Sonnet instead of Haiku with a digest that grows with the conversation, and every decision, fix and learned item is tagged `[user]`, `[tool]` or `[unverified]` after its quote is checked against the user's own lines or a tool result; the daily harvest never files an `[unverified]` item (T-329) (#347)
- feat(memory): Claude Desktop capture keeps the whole conversation — tool calls and their results (cut short) are part of the text the digest reads, each chat is read once it is closed (quiet two hours, or ten minutes once a newer chat has started) instead of every quarter hour, its raw transcript is kept owner-only under `bridge/state/transcripts/claude-desktop/`, and the new `ocean_session_save` MCP tool (`ocean desktop capture --latest`) saves the current chat at once when asked (T-329) (#346)
- feat(tasks): `ocean tasks sync` moves a task by itself, with nothing linked by hand — a PR whose title or branch carries the task id or a Jira key from its URLs finds the task's PRs (open → `in-qa`, merged → the `done` gate), and a `todo` task whose branch is ahead of its base becomes `active`; a bare sync outside a project syncs every project instead of reporting an empty workspace, and its output lists what was `scanned` (T-327) (#345)
- feat(projects): a fifth topic category, `education` — for language study and study abroad — beside `career`, `learning`, `tooling` and `products`, so `ocean project move <id> education` files a project under `04-projects/education/` and the name stays reserved as a project id (#343)
- feat(clients): a client without a session-start hook gets the user's rules too — `ocean_context` adds one line naming them and the new `ocean_policy` tool reads `core` or a policy module such as `response`; `ocean doctor` now makes a real `ocean_ping` call through every wired client's configured command (`CLIENT_LIVE_OK`/`FAIL`), kept out of the call ledger; and the daily note's morning block has an Ocean line of which clients read or wrote Ocean yesterday (T-328) (#342)
- feat(projects): four topic categories — `career`, `learning`, `tooling`, `products` — join the ownership ones, so `ocean project move <id> career` files a project under `04-projects/career/` and the four names stay reserved as project ids (#341)
- feat(clients): a macOS LaunchAgent, `com.ocean.client-detect`, notices a client installed after setup (on a change to `/Applications` and hourly) and shows one notification naming `ocean clients apply --client <id> --yes`, never editing anything itself; `ocean clients detect --new [--notify]` runs it by hand, a whole apply and `ocean onboard` add it, restore and uninstall remove it, and doctor reports it missing (T-328) (#340)
- docs(readme): Ocean has a logo — the icon's blue-to-teal tile with two waves beside an "Ocean" wordmark (Inter SemiBold, outlined so it renders the same everywhere), with light and dark versions and the mark alone in `kernel/docs/assets/`; the README shows it at the top and follows the reader's color scheme (#339)
- feat(clients): Warp is now wired (`~/.warp/.mcp.json`), and Xcode's Claude Agent, Codex and Gemini agents are clients of their own, each found by its `CodingAssistant` folder and given the Ocean entry and its CLI's memory switch there; VS Code's memory is reported as uncaptured with the reason instead of unknown, Cursor's reason is corrected for 2.1, and an uncaptured client whose session-end hook is wired shows capture as partial (T-328) (#338)
- feat(onboarding): `ocean onboard` reviews each detected client as one card — connect, trigger, capture, live (its last Ocean call from the ledger) — so the capture lines are the consent the single "apply" question asks for; before the first edit of each batch the whole client config is saved next to it as `<file>.ocean-backup-<batch>` (0600), which brings back an entry the journal kept only as a hash, and `ocean uninstall` removes those backups except where a conflict means the owner still needs them (T-328) (#337)
- Desktop session capture runs at most once an hour, waits for 2,000 characters of new text before reading a chat that is only quiet (a closed chat is read whatever its size), and logs the tokens each extraction call reports so `ocean sessions cost` shows real spend instead of an estimate. `ocean cost` reports what Claude use cost at API list price over the last N days — by day, hour, client, project, model, session or kind — from local transcripts, the extraction log and the Desktop app's plan meter, and flags spike days, costly sessions, capture spend while you are away and failure runs.
- Session fact capture no longer retries a failing call forever. A stretch of a Desktop chat is tried three times, an hour, six hours and a day apart, then parked until the chat gets a new message; a sign-in failure pauses every call for half an hour instead of failing each conversation. Each failed call is logged with a reason code (`auth`, `timeout`, `exit`, `no-answer`, `bad-answer`), and the call names `USER`, `LOGNAME` and `HOME` itself so a launchd job is not "Not logged in".
- A fifth topic category, `education`, beside `career`, `learning`, `tooling` and `products`: `ocean project move <id> education` files a project under `04-projects/education/`, and the name is reserved as a project id.
- Four topic categories for personal work — `career`, `learning`, `tooling`, `products` — beside `company`, `personal`, `freelance`, `former-company` and `vendor`: `ocean project move <id> career` files a project under `04-projects/career/`, and a category name is never a project id.
- Profiles v3, phase 4, gateway (T-338): - The MCP gateway lists only the members the session's profile names. Ocean's own server stays in every profile. `gateway__use_profile` switches profile and sends `notifications/tools/list_changed`. `--profile '*'` turns gating off, and so does having no profiles installed. - Members load lazily. A member with a cached listing (`bridge/market/gateway-manifests/`) is listed without starting and starts on its first call. - An npm member with an exact version runs from a pinned copy (`bridge/market/packages/`), so a start needs no `npx`. The first start pins it in the background. - Members get the client's MCP roots, or the gateway's folder when the client offers none. - A stale-page or stale-uid error now ends with a one-line hint naming the next call. - Ocean's own servers, left out on purpose by `--installed-only`, are no longer logged as "not routed". - The `use-browser` skill is rewritten as a browser playbook.
- Profiles v3, phases 2 and 3 (T-338): - Each session's profile is now chosen automatically from the project, the task, the repository and the prompt. - 14 domain profiles ship, and `ocean setup` installs them. - A newly bound project gets its profile filled in. - `ocean skill doctor` checks skills against profiles: a missing skill fails; a skill held only by a client, a hub skill in no profile, or a skill loaded twice warns. - The skill router boosts skills from the session's profiles.
- T-338 P5: Ocean's MCP server lists 18 core tools (12,009 B of schemas, down from 31) and opens its 13 ops tools on the `ocean-ops` profile, `ocean_profile_get ocean-ops` (with `list_changed`) or `OCEAN_MCP_TOOLS=all`; hidden tools stay callable, directly and through the gateway. `ocean context cost` adds an MCP-schema column measured over a real `tools/list`, for the folder and for Claude Desktop (`/`). `ocean profiles doctor` reads the profile selection log and turns repeated routing misses into suggestions, which the skill-observer policy offers at session end.
- T-339 Context v4: `charter/core.md` keeps only the hard boundaries and a router line; every policy carries trigger frontmatter, and the prompt hook adds at most two matching policy lines per prompt, once per session (`ocean policy list` shows triggers, `ocean policy validate` checks them, `ocean_context {policy}` reads one). Ocean's MCP server lists 8 core tools (about 5.8 KB of schemas); `ocean_tools` opens a group and `ocean_call` calls any tool through the write gate; the prompt hook's selection widens the server's and the gateway's lists with `list_changed`, and a member's own `list_changed` reaches the client. `ocean mcp probe-client` measures which clients re-list; a client known not to (Codex) is told to use `ocean_call`. `ocean connectors list|doctor|add --approve|remove|auth` keeps one hub of pinned, token-free connector entries (built-in: Meta through Composio, for `marketing-ads` and `analysis`), and the gateway lists an MCP connector only where the profile uses it. `ocean scout <profile>` writes a read-only report of candidate servers and installs nothing.
- Record the Claude Desktop probe: `claude-ai` and `local-agent-mode-<server>` do not re-list, so `ocean_tools {open}` points them at `ocean_call`.
- T-339: Hermes (clientInfo `mcp`) is recorded as not re-listing, so `ocean_tools {open}` points it at `ocean_call`.
- T-342 Phase 1 clean: five unused modules, three shell scripts and about 257 unused exports removed, `brain` no longer depends on `market`, `docs/architecture.md` rewritten, and `ocean layout` prints a deprecation notice (removed in the next major release).

## 2.23.0

- feat(clients): one-click bundles: `ocean clients bundles` writes `Ocean.mcpb`, a Claude Desktop Extension (MCPB 0.3, named Ocean, with an icon) whose launcher starts the Ocean installed on the machine, and `ocean.plugin`, a Claude plugin named Ocean carrying the `ocean-memory` skill for chat, Cowork and Claude Code; it warns when Desktop already has Ocean in its config, so the tools never show twice (T-328) (#336)
- feat(clients): the repository is a Claude plugin marketplace again (`.claude-plugin/marketplace.json` → `kernel/plugins/ocean`, generated from the core skill, versioned by commit), so a marketplace added on claude.ai with Sync automatically keeps the Ocean plugin current (T-328) (#336)

## 2.22.0

- feat(clients): Ocean is now visible without asking: session-start hooks show the user `🌊 Ocean connected: <project>`, the server reports one display name (`serverInfo.title: "Ocean"`) under the one `ocean` key, and the hook and `ocean client sync` keep a small `bridge/state/visibility.json` that a Claude Code status line reads with `jq` to show `🌊 Ocean · <project> · synced <age>` (T-328) (#335)
- feat(clients): the core `ocean-memory` skill now has the model begin its first reply that uses Ocean with `🌊 Ocean · <project>`, once per conversation, so Claude chat and Cowork, which have no start hook or status line, show Ocean too; chat needs the skill uploaded again to get it (T-328) (#335)

## 2.21.0

- feat(clients): the `ocean-memory` skill now ships with Ocean as a core skill, so Claude Code, Codex, Gemini, Cursor, Hermes and Antigravity get it at every session start with no step, worded for any client; Claude chat and Cowork get the same file as an uploaded skill (T-328)
- fix(clients): `ocean clients status` and onboarding no longer say the Ocean plugin is missing from your Claude account when it is there: Ocean now reads Claude Desktop's own plugin list, which also shows an uploaded plugin (`ocean-memory@My Uploads`), instead of Claude Code's account mirror, which lags and never names an upload (T-328)
- fix(clients): Claude chat setup (onboarding's `chat-plugin` step and `ocean clients chat-plugin`) now saves `ocean-memory.zip` to Downloads, shows it and lists the upload clicks, instead of telling you to add the marketplace: Desktop installs a marketplace plugin locally for the Code tab only, so chat never got the skill (T-328)
- feat(mcp): new read-only `ocean_chat_skill` tool lets Claude Desktop chat install Ocean's memory skill itself: asked to, chat gets the core `SKILL.md` and proposes it as a skill card (or, failing that, a `ocean-memory.skill` file) that the user saves with one click, with no Finder upload; onboarding's chat step names it as the other way (T-328)
- chore(clients): Ocean's repository is no longer a Claude plugin marketplace: the root `.claude-plugin/` and `kernel/plugins/ocean/` are gone, since Desktop keeps a marketplace plugin local to its Code tab and Claude Code gets the skill from the session-start sync (T-328)

## 2.20.0

- feat(clients): Claude chat (Desktop, claude.ai, phone) now reaches Ocean through an account plugin instead of the admin-only organization folder: Ocean's repository is a plugin marketplace whose `ocean-memory` skill makes Claude call `brain_search` and answer from Ocean, onboarding's new `chat-plugin` step (and `ocean clients chat-plugin`) copies the marketplace name, opens Claude and lists the clicks, `ocean clients status` reads Claude Code's mirror of the account's marketplaces to say whether it is added, and the first memory tool result of each connection carries the authority line for hosts that drop `instructions` (T-328) (#333)

## 2.19.0

- feat(clients): every session-start hook now prints a second line saying Ocean is the user's single memory and the authority over the client's own, and `ocean clients apply` / `ocean clients desktop-plugin` install a Claude Desktop plugin that carries the same line into chat and Cowork. It goes into Desktop's organization plugins folder as a required plugin, so Desktop installs it by itself after one admin password prompt, with nothing to upload — Desktop's own memory prompt outranked the MCP instructions, so asked alone "where is my memory saved?" it named Anthropic's store (T-328) (#332)

## 2.18.1

- fix(clients): `ocean clients status` treats Claude Desktop's two MCP names as one row with no modes, because current Desktop chat sends `local-agent-mode-ocean` too and was shown as silent for 10 days. The server instructions and `brain_search` now say Ocean is the authority over a client's own memory, which is only a copy (T-328) (#331)
- `ocean clients status` counts either Claude Desktop MCP name as proof for its one row, since current Desktop chat sends the agent-mode name too; the server instructions and `brain_search` say Ocean is the authority over a client's own memory (T-328).

## 2.18.0

- feat(mcp): the server instructions and the `brain_search` / `memory_propose` descriptions say *when* to call Ocean with concrete cues. Search when a message touches the user's projects, code, tasks, people, past decisions or preferences (or says my, our, last time, as before) and before planning, writing or reviewing for them. Propose a stated decision, preference or correction. This replaces "before answering about the user", which clients without a session hook read too narrowly (T-328) (#330)
- feat(mcp): the server instructions and the `brain_search` / `memory_propose` descriptions say *when* to call Ocean with concrete cues. Search when a message touches the user's projects, code, tasks, people, past decisions or preferences (or says my, our, last time, as before) and before planning, writing or reviewing for them. Propose a stated decision, preference or correction. Clients without a session hook (Claude Desktop chat, Cowork) previously read "before answering about the user" too narrowly.

## 2.17.0

- feat(clients): `ocean clients status [--json] [--days <n>]` shows one row per installed AI client: connected (its `ocean` entry is current), triggered (hooks current, or a real call in the ledger within the window, per mode — Desktop chat and Cowork are judged apart), captured (its own memory flows into Ocean) and the last call per mode. Ledger callers no client claims are listed rather than guessed (T-328) (#329)
- feat(clients): `ocean clients status [--json] [--days <n>]` shows one row per installed AI client: connected (its `ocean` entry is current), triggered (hooks current, or a real call in the ledger within the window, per mode — Desktop chat and Cowork are judged apart), captured (its own memory flows into Ocean) and the last call per mode. Ledger callers no client claims are listed rather than guessed.

## 2.16.0

- feat(skills): skills fire on their own per message, in every client, without their descriptions in always-on context. A skill router indexes every installed skill (name, description, trigger phrases) at session start and scores each prompt deterministically (BM25, no model call), with the working directory's dependencies and files breaking ties; above the threshold, `ocean hook prompt` adds one line naming the SKILL.md to read, at most once per skill per session. Wired as UserPromptSubmit for Claude, Codex and Qwen and BeforeAgent for Gemini (Hermes and Cursor have no verified prompt hook). Skills hidden with `user-invocable-only` stay routable; only `off` removes them. `ocean skill route "<message>"` shows the match and scores (T-325) (#327)

## 2.15.0

- feat(daily): a tidy, readable 01-daily. One record per session: the chat digest upserts, so a second transcript slice merges into the same file (title and goal from the first slice, outcome from the latest, decisions, fixes and learned unioned and de-duplicated, five each) and replaces the thin closeout record instead of adding a second file; frontmatter says `source: digest` or `source: closeout`. The closeout writes nothing when a digest exists or the session is trivial (no changed files, no reply over 40 characters), skips wrapper messages (`<system-reminder>`, `<task-notification>`, `<command-…>`…) when choosing the goal, and states the last reply or "Changed N file(s)" as the outcome instead of a fixed "Completed."; "NOT PROVEN" appears only for a failed run. The harvested day note replaces its session link list, flat Decisions / Fixes / Learned lists and every-Next open loops with a `## Journal`: one entry per session, newest first (time · client · title, goal, outcome, first decision, up to three Next steps as loops, link to the record). Open loops carry three mornings (was 14); `ocean harvest archive` moves day notes after 7 days (was 30) and session records after 30. Generated reports move to `01-daily/reports/<kind>/` (briefs, digest, scorecard, hygiene, weekly, monthly); `ocean setup` moves existing folders once, never over an existing one (T-326) (#328)

## 2.14.0

- feat(tasks): task state follows its PRs. `ocean tasks sync [--all] [--dry-run]` reads the GitHub PR links in each task with `gh`: an open PR moves it to `in-qa`; once every linked PR is merged it goes through the `ocean tasks complete` gate to `done`, or stays `in-qa` with the reason (unticked work, missing sections, failed verification) — never a `done` without evidence. Session start runs it in the background for every project with tasks (#326)
- feat(tasks): `ocean tasks sync [--all] [--dry-run]` moves a task's state from the GitHub PRs it links: an open PR → `in-qa`; every linked PR merged → `done` through the same completion gate as `ocean tasks complete` (or it stays `in-qa` with the reason). Session start runs it in the background for every project.

## 2.13.0

- feat(tasks): new task state `in-qa` for work that is built with its PR open, waiting on test or review, so it no longer sits as `active`. The validator accepts it, the projects overview and day plan count it as open, and `ocean context` / `context.sh` list it beside active and blocked; the task policy and contract document it (`in-qa` → `done` once the PR merges, → `active` when a fix is needed) (#325)
- feat(tasks): new task state `in-qa`, for work that is built with its PR open and waiting on test or review. The validator accepts it, the projects overview and day plan count it as open, and `ocean context` / `context.sh` list it beside active and blocked. It moves to `done` once the PR merges and verification passed, or back to `active` when a fix is needed. The task policy and contract document it.

## 2.12.0

- feat(browser): the signed-in browser costs fewer tokens and asks once. `dev.ocean/chrome-devtools` moves to `ocean-browser-mcp` 0.3.0 (Chrome DevTools MCP 1.13.0): one shared background connection for every session, so the browser asks to allow it once (idle stop after 8 hours); a pointer and a blue "Ocean" frame on the tab the agent drives; snapshots after the first carry only changed lines and oversized ones are cut to interactive elements; WebP screenshots, also saved with a `Preview:` path; cookies and auth headers redacted, `file://` refused. New `ocean browser profile standard|full|lean|slim` (tool sets from ~0.3K to ~8.1K schema tokens), `ocean browser block add|rm|list <url-pattern>`, `ocean browser usage` (tokens and time per tool) and `ocean browser status|stop`. New `dev.ocean/firefox-devtools` (Mozilla's Firefox MCP 0.11.0, separate profile; `ocean browser use firefox`). `ocean doctor` warns when the browser is older than Chromium 144. The `use-browser` skill now prefers the browser MCP tools over the terminal capability (T-324) (#324)

## 2.11.0

- feat(failures): Ocean learns from its own repeated failures. `ocean telemetry` names each recurring error by a signature (`<command>/<error class>/<hash>`, stable across ids, paths and numbers); `ocean failures open|status|climb` keeps one record per signature in `05-knowledge/failures/` stating mechanism, fix and guardrail, with a closed status `open → fix-landing → absorbed → superseded-by <id>` changed only by code (one field per update, one status-log line, the body never rewritten); absorbing names the cheapest mechanism first (doctor → template → code → skill-edit → new-skill) and retires the failure's lesson so it leaves context. When an absorbed signature comes back, telemetry proposes climbing its guardrail one rung (lesson → doctor → test). Injected lessons now record `lesson_applied` (was `skill_auto_activated`, still read), and telemetry compares sessions with and without each lesson on verified rate and the linked failure's recurrence, proposing retirement for one that does no better. The scorecard's "Lessons used" counts `lesson_applied`, and new rows count each failure's sessions over 14 days and the failures at zero that long. `ocean skill learn` says when a session is not verified and so taught nothing (T-323) (#323)

## 2.10.0

- feat(autopilot): upkeep runs itself. `ocean rhythm` now runs `ocean upkeep` once a day: doctor, telemetry, reindex, the search eval (its hit@5 now fills the scorecard row), record drift, the curator and `scorecard --write`, each a child process with a timeout and no model, plus `ocean memory hygiene` on the first run of a month; then a morning digest in `01-daily/digest/<date>.md` says what ran, what failed, which scorecard rows moved and every token budget. `ocean curator` marks lessons and skills stale after 30 days unused (or 90 unreviewed) and archives after 90 (lessons into `lessons/archive/`, skills marked in place); `ocean curator review <key>` undoes it — with no use signal recorded yet, an item's clock starts the first night the curator sees it. `ocean memory hygiene` re-checks records' paths, URLs and GitHub repos, stamps `last_verified` and a word `confidence` (never a numeric one), lists drifted records as proposed for archive and writes `01-daily/hygiene/<month>.md` with the trend; `ocean memory drift` lists records changed with no audited write; both fill scorecard rows. Every scheduled job and task loop now declares a guard — `--verify <cmd> --max-runs N --budget-tokens N --no-progress N --escalate inbox` — or `schedule add` / `loop start` refuse it; a tripped guard stops it and leaves a note in `00-inbox/escalations/`. Schedules or loops saved without a guard no longer run; the service runs due schedules hourly. `loop start --max-iterations` is replaced by `--max-runs` (T-322) (#322)

## 2.9.0

- feat(search): search is measurably better and hybrid by default. `ocean memory search` now embeds the query with the local Ollama model (as MCP `brain_search` already did) and reports `mode: hybrid`; `--fts` pins keyword-only. New filters: `--type`, `--since YYYY-MM-DD`, `--as-of YYYY-MM-DD` (MCP `since`, `asOf`). Time-aware facts: records may declare `valid_from` and `superseded_by` — a superseded record still shows today but ranks below its replacement, and `as-of` returns only what held on that day. Ranking nudges, tuned on an eval set: decisions ×1.05, raw session logs ×0.6, `confidence: low` ×0.8, `last_verified` older than 180 days ×0.9; hits now carry `validFrom` and `supersededBy`. `ocean memory eval` reads JSON or JSON Lines and reports hit@1, hit@k, MRR@10 and the settings it ran with (hybrid when the embedder answers, `--fts` to pin). Index schema 3: run `ocean memory reindex` (T-321) (#321)

## 2.8.0

- feat(tasks): "verified" now means the outcome was checked. `ocean tasks verify <ID>` (and `tasks complete`) runs the task's checks with no model, then writes `verified: yes|no|partial`, `verified_at` and `evidence` (event ids) into the task, records one `task_verify` evidence event per check in a `tasks-verify` session linked to the task, copies them to the task's sessions and sets their `verification_status`. `verify:` is read from the frontmatter only, also as a block list, and a check may name the Definition-of-done item it proves (`AC-1: pnpm test`); an `AC-n` with no check makes the task `partial`. The first `ocean tasks claim` records a sticky `base_commit`, and verify fails a claimed task whose `claimed_paths` never changed since. `class: high` asks for an independent review that runs only with `review: agent` (owner opt-in; cheapest model, read-only, after the deterministic checks, one `pass`/`fail — reason` line). Lesson learning and session promotion count only `task_verify` or `test` evidence, never `provider_exit`. `ocean tasks doctor` fails a `done` task without verify evidence (tasks last updated from 2026-11-21; older ones warn) (T-320) (#320)

## 2.7.0

- feat(skills): `ocean skill doctor` also checks the skill surface (borrowed from COG's validate-agent-surface): every installed client must hold the engine's core skills, plus the hub's skills in the clients that get copies; a client with no skills folder is listed, not judged, and its own extra skills are shown, not faulted. Output is now `{core, surface}`, and a gap prints `NOT CONSISTENT: <client> lacks …` and exits 1 (T-319) (#319)

## 2.6.0

- feat(mcp): CONTEXT-ACK — the Ocean start line ends with `ack=<hash>` (a hash of the line), and every Ocean tool takes an optional `contextAck`; a connection's first tool call records one `context_ack` row in the MCP call ledger, ok only when it echoes a hash Ocean actually handed out, so "did this client load Ocean?" has a recorded answer per connection (`ocean clients` lists it per client). The handoff sentence leaves the server instructions (its tool description already says it) to keep them under 1 KB (T-319) (#318)

## 2.5.0

- feat(memory): `ocean memory audit [--client <name>] [--days N] [--limit N] [--json]` answers who wrote, changed or deleted what — changes per client and action, the latest entries, and how many name no client; each audit entry now also records the session it was made in (`OCEAN_SESSION_ID`, else the id Claude Code passes to its tools and MCP servers, which is Ocean's id for that session) (T-319) (#317)

## 2.4.0

- feat(mcp): Claude Desktop, which Ocean sees only over MCP, gets a light session per connection — opened on its first tool call (an app that never asks Ocean anything leaves no record), one `mcp_tool_call` event per call with the tool name and outcome only (never arguments or results), completed when the connection ends. `ocean mcp serve` now answers every request already sent before it closes the session. Clients recorded by hooks or interception (Claude Code, Codex…) are not recorded twice (#316) The session opens before that first call runs and its id is set as `OCEAN_SESSION_ID`, so a memory change the call makes names it (T-319).

## 2.3.0

- feat(sessions): a session that names no task gets one when the answer is unambiguous — started inside a task's own folder, on a git branch that names a task (`feat/t318-scorecard` → T-318; not inside workspace areas with no code, such as `02-personal`, since the Ocean workspace is one repository), or inside exactly one live claim's `claimed_paths`. Applies to intercepted runs, headless runs and hook-recorded client sessions; never a guess, so the scorecard's "sessions with a task" row can start to move (#314)

## 2.2.3

- fix(tasks): `ocean tasks claim` moves a `todo` or `paused` task to `active`, so a task a session is working on shows as active in the task index and the Home view instead of staying `todo`; `blocked` keeps its state and `release` leaves the state alone (#315)

## 2.2.2

- fix(scorecard): the memory-writes row counts only real clients — a client id or MCP client name, or a `session:<id>` the session store traces to a provider — and shows the owner's reviews and Ocean's own jobs (distill, telemetry, instruction harvest) apart instead of as clients; the search row reports the mode a client's `brain_search` actually runs in (a probe search with the local embedder, as over MCP) and why it is not hybrid, instead of only whether the index holds vectors (#313)

## 2.2.1

- ci: the release gate runs only what a change needs (`.github/scripts/ci-scope.sh`): a PR runs the tests on Ubuntu, and on macOS and Windows too only when a changed line touches OS-specific code (processes, paths, file modes, the service), dependencies, scripts or CI, or the PR carries the `full-ci` label; a site-only PR runs no tests; after a merge, macOS and Windows run once more. The one-off checks run once, on Ubuntu. The Docker image no longer runs the whole suite while it builds (that made it the slowest job, ~3.5 min of every PR) and builds only when its Dockerfile or dependency manifests change; `docker run` still runs the suite (#311)
- test: the two Claude process-group tests wait up to 5 s for the stopped descendant instead of checking at once or after a fixed 200 ms, which failed the v2.x release run on a busy runner (`a Ctrl+C to Ocean ends the Claude run's whole process group`) (#311)

## 2.2.0

- feat(notes): your own notes move from `07-notes/` to `02-personal/notes/`, beside the rest of what is personal. `ocean setup` moves an existing `07-notes/` once (never over a folder already there) and `ocean doctor` warns (`LEGACY_NOTES_ROOT`) while it remains. They stay yours: agents index them once as `notes/…`, ranked as human, and never write them. The brain index, the `MEMORY.md` index, `ocean memory flatten`, the similar-record check and capture promotion all skip the subfolder, so a note is never treated as agent memory. The note template starts at `status: todo` (notes use the task states: todo, active, paused, blocked, done, cancelled), and `/weekly-review` suggests a folder, a status or a project for each note still `todo` after a week (#309)
- feat(projects): `ocean project new <id> <category> [name]` registers a project with no code yet, e.g. one grown from a note: a manifest with no paths in its category folder, with `tasks/`, `memory/` and `docs/`; `ocean project bind <id> <path>` adds its first repo later (#309)
- chore(template): the workspace no longer ships an empty `02-personal/preferences/`; preferences are filed in `02-personal/work/` (routing.json), so the folder only collected strays (#309)

## 2.1.1

- docs(site): a GitHub Pages landing page (`kernel/site`, deployed by `.github/workflows/pages.yml`) with search metadata, so a search for Ocean finds the project; the npm package's `repository.directory` points at `kernel/packages/harness`, where it now lives, and its keywords name every supported client

## 2.1.0

- feat(tasks): a task's verification may run `typst compile` or `typst query`, so a Typst project (the resume) can prove its build and be completed; `typst update` and every other typst verb stay refused, since a check never changes the machine (#306)

## 2.0.2

- fix(market): npm capabilities start with plain `npx -y` again; `--prefer-offline` (2.0.0) made npx answer from a cached package list and refuse any version published after it (ETARGET, measured for 10 minutes with no recovery), so a capability bump would never start on a machine that ran the old one (T-316)
- perf(browser): `dev.ocean/chrome-devtools` runs `ocean-browser-mcp` 0.2.0: page tools (`new_page`, `navigate_page`, `select_page`, …) answer with the selected tab and a count of the others instead of every open tab (25 tabs: 1942 → 139 characters a call, and private tabs stay out of the agent's view; `list_pages` still lists all), and navigation waits 30 s instead of 10 s by default (T-316)

## 2.0.1

- ci: the release gate splits the test suite across three runners per system (`node --test-shard`), runs the one-off checks on the first only, and starts `docker` and `linux-install` beside the gate instead of after it — a PR's checks took ~9 minutes (5 of them Windows tests, then 3 more for the jobs that waited); one `test:files` script now holds the test flags for the suite, the shards and the pre-push hook (#304)
- ci(hooks): `git push` runs only the tests the push touches — the test files it changed and those that name a changed source file — instead of the whole suite (~10 minutes, which CI then ran again on three systems); a change to the build, the lockfile or the test setup still runs everything, and `OCEAN_FULL_TESTS=1 git push` forces it. The hook also warns when an added assertion expects a hard-coded POSIX path (`"/p/custom"`), the shape that kept failing the Windows gate (#304)

## 2.0.0

- feat(projects): `ocean project status [--json] [--write]` — one row per project, derived every time: activity from its last commit (active ≤ 60 days, warm ≤ a year, dormant), branch, uncommitted files, last session, open tasks and the active task's next action. `--write` keeps a generated block in `04-projects/registry.md` current and leaves the hand-kept text around it alone (T-317, #303)
- test: the per-test timeout is 60 s (was 30 s): `agent-run`, `task-claim` and `task-renumber` tests went over 30 s on a loaded machine and on the Windows gate, then passed on rerun (T-317, #303)
- perf(market): an npm capability pinned to an exact version starts with `npx -y --prefer-offline`, so a cached package skips the registry round-trip on every server start (measured 0.3–0.5 s each); `dev.ocean/chrome-devtools` sets `CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS=1`, so upstream no longer spawns an npm child and fetches the registry at start (T-316, T-317, #303)
- feat(browser): `dev.ocean/chrome-devtools` attaches to any Chromium browser, not only Chrome: `ocean browser use <chrome|brave|edge|arc|vivaldi|opera|chromium|chrome-beta|chrome-canary|/profile/path>` stores the choice on this machine and every client's launch passes it as `--userDataDir`; `ocean browser attach` shows the selected browser and every one listening now; `ocean doctor` names whichever is listening. Unset stays Chrome. Firefox and Safari have no CDP and stay out (T-317, #303)
- fix(sessions): session records, the harvest and the weekly digest no longer take a client's raw first turn as a title (`<browser_instruction># Claude in Chrome …`, `<system-reminder>…`): the harness's tags and their words are dropped, also when the turn was cut before the tag closed, and the project name is the fallback. One `cleanTitle` in core serves all three (T-317, #303)
- docs: the 1.8.0 `ocean harvest` entry credited T-316, the browser MCP cost task; it now credits the harvest PR (#295) alone (T-317, #303)
- fix(harvest): the undo copies and ledger `ocean harvest` writes under `bridge/state/harvest/` are created owner-only, so `ocean doctor` stops warning PRIVATE_PERMISSIONS after every harvest (T-317, #303)
- fix(tasks)!: `ocean tasks verify|complete` runs only a `verify:` field or the lines of a fenced block under `## Verification`; a command named inline in prose is never run (on T-308 a prose span ran `npm publish`). Publishing, signing in (`login`, `adduser`, `token`, `owner`, `dist-tag`) and global installs (`-g`, `--global`) are refused from every source. A task that named its checks only inline now falls back to its project's `verify` (T-317, #303)
- fix(brain): a natural question finds the record it is about: the any-word fallback drops English question words ("what did I … where my …"), matches long Latin words by stem ("decide" also finds "decision"), and a word in a record's title outweighs the same word in its body. "What did I decide about where my memory lives?" went from no hit to the memory-home decision in the top five (T-317, #303)

## 1.12.0

- fix(clients): Codex was reported as needing a hand edit ("the server table cannot be read") on every machine where `ocean client sync` had written its skill-filter block: the TOML reader did not treat a `[[skills.config]]` header as a new section, so the block was read as part of the last server. `[[…]]` headers now end a section. `ocean doctor` also stops reporting broken links inside the memory and harvest version snapshots, which are copies stored away from the folder their links point from
- feat(skills): skills reach every client with no command run: each session start copies new or updated core skills and skill-hub skills (made by hand or installed from the market) into Claude, Codex, Gemini and Hermes; `ocean market install|update` copies at once and `ocean market uninstall` removes the copies it made. A copy edited inside a client after Ocean's version is kept, never overwritten. Core skills have one source, the engine: the skill hub no longer gets a copy of them, and the stale copies older hubs hold move into `bridge/archive/` at the next session start (#301)

## 1.11.0

- feat(uninstall): `ocean uninstall` puts a machine back the way it was before Ocean — every `clients apply` undone (MCP entries, hooks, native-memory switches, the OpenCode plugin), any Ocean MCP entry or hook the journal missed removed, the skills and rules Ocean copied into clients taken out, the login service and Desktop watcher unloaded, the shell profile block and shims removed, and the VS Code wrapper setting cleared. Only what Ocean wrote goes; the owner's own entries stay. It previews until `--yes`; the workspace is kept unless `--purge` (typed confirmation, refused for a git checkout) (#300)

## 1.10.1

- fix(T-315): the Desktop chat watcher's PATH is now only the folder holding `claude` (resolved through symlinks) plus `/usr/bin:/bin`, not the whole shell PATH, so the plist is the same from every shell and `ocean doctor` stops reporting `DESKTOP_WATCHER_MISSING` for a watcher that is running (#299)

## 1.10.0

- feat(T-314): `ocean obsidian templates --yes` also gives QuickAdd one "Ocean: New <type>" choice per routed type with a template (from routing.json, like Templater's folder templates); types only Ocean writes and captures get none, choices the owner made are kept, and nothing is written when QuickAdd is not installed

## 1.9.1

- style: `pnpm check:style` passes on main again (comma operators in two test callbacks, unused imports left by the closeout change, test formatting); no behaviour change (#297)

## 1.9.0

- feat(T-314): the daily note, redesigned: a morning block (`ocean daily start`, no model) with focus, what is coming in the next 30 days from your records, open loops carried until ticked, your hours, what waits on you and the brief; the harvest writes the day's account (summary, open loops, corrections, time) in the same note before your `## Notes`, and keeps your ticks. Closeout stops adding duplicate lines. `ocean rhythm` runs morning note, harvest, archive, last week's digest and last month's review once per period from the service and session hooks. Long Claude Code sessions reach the day through the digest their compaction fact capture returns in the same call. The archive also removes empty inbox folders, and the brief drops pre-releases (dev, rc, beta, canary) from release feeds (#296)
- feat(T-314): Claude Desktop conversations reach the daily summary: the fact extraction that already reads each quiet conversation also returns a short digest in the same call (goal, outcome, decisions, problems → fixes, lessons, next; bounded and redacted), and it is written as a session record (`provider: "claude-desktop"`) that `ocean harvest` summarizes and files like any other session. No second model call (#296)

## 1.8.0

- feat(skills): `memory-review` core skill: review pending memory candidates one at a time with the owner — group duplicates, compare each with the record it would change, recommend, and merge an approved fact into that record as one current statement instead of an appended paragraph (#295)
- feat(harvest): `ocean harvest`: each day's sessions from every AI client become one summary in that day's note (decisions, fixes, lessons, open next, the owner's corrections, time per project), and their decisions, fixes and lessons are filed into `05-knowledge/` with no review step — strengthening a record that already says it, undoable per day with `ocean harvest undo <date>`. The background service runs it daily and archives harvested days after 30 days. The `daily-harvest` skill does the judgement work: imports and candidates filed by topic, legacy records, corrections into rules (#295)

## 1.7.0

- fix(T-313): `ocean memory session-facts on|off` now sets the answer; it read the word after it instead, so it only ever showed the setting
- feat(T-314): follow-ups. `07-notes/` ships in the public repo as an empty folder; a session with no title gets its closeout handoff again (zod `too_small` on `title`, found by `ocean telemetry` in 113 sessions); `memory_propose` takes `contradicts: 07-notes/<note>.md`, and the disagreement waits in `02-personal/CONFLICTS.md`, the note untouched; `ocean distill --month` reviews last month against `goals.md`; `ocean onboard` asks stack, goals and topics, and `ocean interests signals` proposes topics recurring in sessions, all as candidates (#294)
- feat(T-314): `ocean express cv|linkedin|scholarship [--dry-run]` drafts a CV section, a LinkedIn post or a scholarship paragraph from the done milestones in `02-personal/milestones/` into `00-inbox/drafts/` for review — from the records only, no model, nothing sent (#293)
- feat(T-314): the journey: milestone and study Bases in the workspace template; each daily brief resurfaces one decision due for re-evaluation (last verified over 90 days ago) or one quiet note from `07-notes`; `ocean telemetry [--days N] [--yes]` turns errors recurring across sessions and providers that keep failing into proposed backlog lines (#292)
- feat(T-314): distill and review: `ocean distill --week [--yes]` writes `01-daily/weekly/<YYYY-Www>.md` from the week's session records and briefs, proposes their decisions and lessons as candidates, marks records `distilled: true` and archives processed captures; a `/weekly-review` skill walks to inbox zero; search now covers session records and briefs and skips `status: retired` records; `ocean memory archive-retired [--yes]` moves retired lessons to `lessons/archive/` (#291)
- feat(T-314): session records replace the brain-dump: each finished session writes `01-daily/sessions/YYYY-MM/<date>-<time>-<slug>.md` with flat frontmatter (`type: session`, project, provider, status, session_id, date, `distilled: false`) and fixed sections (Goal, Outcome, Decisions, Problems → fixes, Learned, Verification, Files / commits, Next); `ocean memory migrate-sessions [--yes]` moves older `00-inbox/brain-dump/` files there, never deleting one (#290)
- feat(T-314): interest discovery for any user: `ocean interests discover [--yes]` maps the dependencies of every registered project through a kernel source registry to release feeds and proposes each new topic as a review candidate; `ocean interests keep|skip <name>` adjusts weight; `ocean interests decay [--weeks N] [--yes]` lowers discovered interests with no signal, never ones the owner wrote (#289)
- feat(T-314): `ocean brief [--weekly] [--dry-run]` writes `01-daily/briefs/<date>.md` from the feeds of the interests in `02-personal/interests/` (`https://` RSS/Atom, or `github:<owner>/<repo>` releases): high priority and at most 5 items daily, every interest and at most 15 weekly, keywords narrow general feeds, a seen-ledger prevents repeats, and a failing source is listed rather than fatal (#288)
- feat(T-314): people, one file each in `02-personal/people/` (`type: person`, aliases in English and Arabic): the read-only `people_lookup` MCP tool matches a name exactly (file name, title or alias; case, spacing and Unicode form ignored; never part of a name), and the workspace template ships `people.base` (#287)
- feat(T-314): capture from anywhere: `ocean note "<text>"` writes a capture with frontmatter into `00-inbox/captures/` (secrets redacted), and `ocean obsidian templates [--yes]` generates Templater folder templates from `routing.json` (the owner's entries for other folders are kept); `docs/workspace.md` documents the Obsidian URI for Shortcuts, Raycast and QuickAdd (#286)
- feat(T-314): one routing table for records too: `routing.json` names the folder of every type with one home (capture, daily, session, brief, weekly, note, decision, lesson, solution, failure, discovery, architecture, research, result, person, interest, milestone, study; `experiential`, `technical-solution`, `task-result` as aliases). `ocean doctor` reports `TYPE_LOCATION` for a record outside its type's folder (a project's own memory/docs may hold any type) and `FRONTMATTER_MISSING` for a record without frontmatter; the workspace template ships a frontmatter template per type (#285)
- feat(T-314): flat frontmatter, so Obsidian Properties and Bases can read a record: `ocean memory flatten [--yes]` moves a nested `metadata:` block to top level (a key already top-level keeps its value; originals are copied to `bridge/archive/` first; `07-notes` is never touched), and session promotion and capture now write flat frontmatter (#284)
- feat(T-314): `ocean doctor` warns `INBOX_STALE` when inbox items sat more than 7 days, counted by folder (the inbox index and the clients' native memory staging are not items) (#284)
- feat(T-314): `07-notes/` is the owner's own notes root: `ocean setup` creates it, a memory write under it is refused as `PROTECTED`, and the brain index reads it as a `notes` store whose hits carry `origin: "human"` and rank above agent-written records on the same question (others carry `origin: "agent"`). A workspace made before it gets a `ROOT_MISSING` warning, not a failure (#284)
- feat(T-314): a session fact arrives with the place it belongs: the extraction asks the model for a fact type, and one routing table (`brain/src/memory/routing.json`: identity, preference, person, interest, goal, education, career, schedule, project) turns it into the candidate's `target`, one file per fact named after its title; a project fact goes to that project's `memory/` only when the project is registered. `ocean memory review approve <id>` needs no `--to` for such a candidate, and `--type <type>` routes one that has no target through the same table (#284)
- feat(T-315): `ocean desktop capture --export <folder>` reads the official claude.ai data export's `conversations.json`, so a conversation from the web or the phone reaches the same capture, with the same cursor (message times): a conversation already read from the app is not read again. `docs/mcp.md` gets a Watcher tier for Claude Desktop chat and explains the local store, its limits and `DESKTOP_CHAT_UNREADABLE` (#283)
- feat(T-315): Claude Desktop chat is captured with no command run: `ocean clients apply` adds a per-user LaunchAgent (macOS, Claude Desktop installed, session facts on) that runs `ocean desktop capture` when the app writes its chat store (at most every 5 minutes) and every 15 minutes. It is journaled and loaded with `launchctl`; `ocean clients restore` unloads and removes it, and a plist Ocean did not write is never touched. `ocean doctor` reports `DESKTOP_WATCHER_MISSING`, the last run, and `DESKTOP_CHAT_UNREADABLE` when an app update changed the store's format (#282)
- feat(T-315): Claude Desktop chat gets the same fact capture as Claude Code: `ocean desktop capture` sends the new turns of each conversation quiet for 10 minutes (`--quiet`) to the T-313 extraction, with a per-conversation cursor so each turn is read once and a failed model call hands its turns back. Candidates carry `source: session:desktop:<uuid>` and stay review-only. The cursor and the last run's outcome (for `ocean doctor`) hold ids and counts, never text (#281)
- feat(T-315): Ocean can read Claude Desktop's plain chat from the app's own local IndexedDB, with no dependency: a LevelDB reader (MANIFEST, logs, Snappy tables), Chromium IndexedDB keys, value wrappers and blob files, and Blink/V8 values. The folder is copied aside and read, never opened in place. `ocean desktop capture --dry-run` lists the conversations the app holds, with message counts and never text; an unreadable store is reported as `DESKTOP_CHAT_UNREADABLE` (#280)

## 1.6.2

- fix(T-313): session fact capture with Claude no longer loads Claude Code's own context: the call runs isolated (its own short system prompt, no settings or CLAUDE.md, no tools, no MCP servers, no saved session), which takes its fixed cost from about 30,700 tokens to about 1,000 per call

## 1.6.1

- docs(T-313): `docs/mcp.md` explains how the memory loop runs in code (read at session start, facts captured at session end and before a compaction) and what each client gets, from full integration to MCP-only best effort; the privacy scan now also runs before every push, not only before a commit and in CI (#277)

## 1.6.0

- feat(T-313): `ocean doctor` reports `RUNNING_STALE` when a client still runs an Ocean server older than the installed release (restart that client), from the release each call-ledger row now records; `ocean_status` adds `installed` and `restartNeeded`. The link check skips soft-deleted memory and candidates, which quote other tools' text (#276)

## 1.5.1

- fix(T-313): `ocean mcp gateway` now carries Ocean's memory contract (`instructions` in `initialize`, sent only to a client allowed to see Ocean's own server) and forwards resources and prompts as well as tools, so a client wired through the gateway (the default since 1.5.0) gets the same Ocean as a direct connection (#274)

## 1.5.0

- feat(T-309): `ocean mcp gateway` now routes remote MCP servers installed from the marketplace (streamable HTTP and SSE, through the official SDK client) alongside the stdio ones, instead of skipping them. A remote must be `https`, or `http` on loopback, with its host declared as a `network` permission; redirects stay on the same origin, and a remote that requires a header is refused rather than sent a credential. The marketplace now also accepts loopback `http` remotes at install (#267)
- feat(T-309): `ocean market add <server.json> [--yes]` installs your own MCP server (official registry format) through the same install path as any other: Ocean writes it into the owner's index with only the permissions its launch needs (runner and declared variables, or the remote's host), then the description scan, consent and the lock decide. A refused server is taken out of the index again, so it never installs or starts; `dev.ocean` names are reserved for the engine (#268)
- feat(T-309): `ocean mcp gateway` shows each client only the servers it may see, by the name the client gives in `initialize`; a server that declares file writes or drives a browser is hidden unless `bridge/market/gateway-access.json` allows it for that client, and `deny` hides any server. A hidden server is never started, so its tools cost that client no context (#269)
- feat(T-309): `ocean clients gateway <id> on|off` wires a client to one `ocean-gateway` entry (`ocean mcp gateway --installed-only`) in place of one entry per installed server; `ocean clients apply` swaps the entries both ways, Ocean's own `ocean` and `ocean-obsidian` entries stay direct so their tool names do not change, and a gateway entry the owner added by hand is never removed. `ocean doctor` reports the wired clients and fails an access file the gateway cannot read (`GATEWAY`) (#270)
- feat(T-309): `ocean market search <term>` lists servers from the official MCP registry, and `ocean market add <registry name>` installs one by name through the same scan, consent and lock as a `server.json`. A server's keys and tokens (declared variables, `{placeholders}` in arguments and headers, secret headers) come from the environment, then the macOS keychain, managed with `ocean market secret list|set|remove` (the value is read from stdin and never written or logged); remote servers that need a header are now routed. An optional value that is missing drops its argument instead of passing a literal `{token}` (#271)
- feat(T-309): the gateway is the default on a freshly onboarded machine (a machine wired before keeps per-server entries until `ocean clients gateway --default gateway`), with per-client exceptions (`ocean clients gateway <id> off`) kept across default changes. Each client's `ocean-gateway` entry carries `--client <id>`, so access rules use Ocean's client ids; `ocean clients allow|deny|unset <id> <server>` edits them, and installing a sensitive server prints the `allow` command for it (#272)
- feat(T-309): `ocean mcp status [--check] [--json]` shows every installed MCP server in one view: how it runs, whether it can start and why not, each value it takes and where it comes from (with the command that sets a missing one; never the value), and which clients see it through the gateway or their own entry; `--check` starts each ready server and counts its tools (#273)

## 1.4.0

- feat(T-298): the marketplace browser capability `dev.ocean/chrome-devtools` now runs the published npm package `ocean-browser-mcp@0.1.0` (source amoree-code/Ocean-BROWSER-MCP), which pins Chrome DevTools MCP 1.12.0 exactly and carries the attach and privacy flags itself; the name and the `chrome-devtools` client key are unchanged, so `ocean market update dev.ocean/chrome-devtools --yes` is the whole migration (#266)

## 1.3.0

- feat(T-298): `ocean clients apply` wires every MCP server installed from the marketplace into every supported client, as an `ocean market exec <name>` entry under its `clientKey`; it keeps them current, removes them once uninstalled, and never rewrites the owner's own server under the same key. New clients: VS Code (`servers` in its user `mcp.json`) and the Antigravity CLI (`~/.gemini/config/mcp_config.json`, which `agy` reads instead of the app's file). A marketplace server now finds `npx`/`uvx` next to the node running Ocean, so GUI clients that start it with the login PATH (Claude Desktop, VS Code) no longer fail with `spawn npx ENOENT`. The loopback browser bridge is retired (`ocean mcp browser-config`, `browser-bridge`, `browser-service install` removed; `browser-service uninstall` stays to clean up), and `ocean doctor` reports `BROWSER` for an installed browser capability instead of `BROWSER_BRIDGE` (#265)

## 1.2.0

- feat: the package is `@amoree-code/ocean` on npm too, the same name as on GitHub Packages and the repository; `@ameer.abdulkareem/ocean` stops at 1.1.0 and is deprecated in favour of it. Install with `npm install --global @amoree-code/ocean` (#264)

## 1.1.0

- fix(T-312): the release commit is made with git hooks off (`LEFTHOOK=0`): CI's `pnpm install` installs the repo's hooks, and the no-commit-on-main guard refused the release commit, so the first automatic release stopped before tagging (#263)
- feat(T-311): `ocean project move <id> <category> [--write]` files a project under its category folder and rewrites the workspace paths (records, projects, charter) that named its old folder, as whole paths only; without `--write` it reports what would change. `ocean doctor` warns on a project left flat (`PROJECT_FLAT`) or in `uncategorized/` (`PROJECT_UNCATEGORIZED`) and fails on one id with project.json in two category folders (`PROJECT_DUPLICATE_ID`); a folder holding project.json wins over a bare one of the same name (#263)
- feat(T-311): projects can live in category folders, `04-projects/<category>/<id>/` (`company`, `personal`, `freelance`, `former-company`, `vendor`); the generated project index groups them under one heading per category and `ocean project list --category <name>` lists one; every path to a project goes through one resolver (`projectDir`, `listProjectDirs`), which reads both that and the flat layout. A new project lands in `uncategorized/` (the workspace's own project in `personal/`), a category folder name is never a project id, and a record path or memory history written in either layout reaches the same record. `storeRelativeToRoot` now takes the root, so a search against another root cites its files (#263)
- feat(T-312): releases are automatic. Every push to `main` with something pending bumps the version (major on a `type!:` line, minor on `feat`, else patch), moves the Unreleased lines under the version in both changelogs, consumes the changesets, tags `v<version>`, writes the GitHub release, and publishes to npm through trusted publishing (no stored token) and to GitHub Packages. The 45 changesets that shipped in 1.0.0 are removed (#262)
- ci: each published release also goes to GitHub Packages as `@amoree-code/ocean` (the npm tarball, renamed to the scope GitHub Packages requires), from a `production` environment; `workflow_dispatch` with a tag publishes an existing release (#261)
- feat(T-310): one repository rooted at `~/ocean`: the engine moves to `kernel/` (history kept), every workspace folder ships as an empty `.gitkeep`, and the root `.gitignore` is a whitelist so no private file can be committed; `lefthook.yml` moves to the git root and CI runs inside `kernel/` (#260)

## 1.0.0

First public npm release, as `@ameer.abdulkareem/ocean` (`npm install --global @ameer.abdulkareem/ocean`, then `ocean setup`). Requires Node.js 22.16 or newer. The tarball carries the engine and an empty workspace template only; `ocean setup` creates the private workspace outside the package. Changes since 0.3.7:

- Make `package.json` the single version authority and remove the duplicate `VERSION` file.
- Replace the stale partial CLI help text with a grouped catalog of every top-level command.
- Ignore generated Graphify analysis output and document the current CLI module boundary.
- Upgrade to pnpm 12, TypeScript 7, and Zod 4.
- Add Biome and Knip quality gates plus a unified `pnpm check` command.
- Align task creation and validation with the current task contract while retaining legacy-task compatibility.
- Exclude Git-ignored, machine-generated files from the public privacy scan.
- Add an interactive approval gate for pending observations (capped to the 5 most recent);
  approving one now creates a skill candidate, with signal quality scoped to user input.
- Surface task observations in the daily narrative, and generate a human-readable session
  closeout and daily narrative with an opt-in model call.
- Wire in `graft` for local code-graph context during development.
- Harden Ocean runtime contracts and recovery, and fix newline-delimited JSON-RPC framing
  for the MCP stdio transport.
- Add reviewed skill learning from completed sessions, with auto-activation of reviewed skills.
- Add Kilo and Kimi as supported headless providers.
- Add provider-neutral MCP setup and complete Ocean client integration.
- Add governed Obsidian vault integration: read-only discovery, automatic hash sync, guarded
  writes, inbox promotion, and exposure through the provider-neutral MCP server.
- Make Ocean client-neutral with bounded context and cross-client sync (T-198); remediate
  security-audit findings.
- Add workspace context and safe maintenance commands (`ocean doctor`, `ocean repair`),
  `.nvmrc`/lefthook for local dev tooling, and a cross-platform Docker release gate.
- Fix a test that depended on the ambient `OCEAN_ROOT` instead of an isolated workspace,
  causing a false failure whenever a real Obsidian vault is connected on the host.
- Generate `skills/index.json` from each `SKILL.md`'s frontmatter instead of hand-maintaining
  it; `pnpm check:skills` now fails if the catalog drifts from the skill files.
- Add layer-scoped `AGENTS.md` files under `src/domain`, `src/application`,
  `src/infrastructure`, and `src/interfaces`.
- Add a PR template with a changelog checklist.
- Add an Obsidian sync flow diagram to `docs/mcp.md`.

## 0.3.7

### Patch Changes

- [#92](https://github.com/amoree-code/ocean/pull/92) [`6e7274c`](https://github.com/amoree-code/ocean/commit/6e7274ccb96e945b94d00afdd587a8dd4285e8d8) Thanks [@amoree-code](https://github.com/amoree-code)! - Adopt changesets for versioning: add `.changeset/` config (GitHub-flavored changelog,
  restricted access, patch bump for internal dependencies) and a `pnpm changeset` script.

## 0.3.6

- Add Hermes as a supported headless provider.
- Generate Hermes wrappers and invoke its native one-shot mode.

## 0.3.5

- Run headless providers through their original executable when Ocean shims are on `PATH`.
- Add coverage proving headless execution bypasses the managed shims.

## 0.3.4

- Make the `ocean` CLI available through the managed shell shim after setup.
- Verify the generated Ocean CLI wrapper forwards commands to the engine.

## 0.3.3

- Fix shell detection for Ocean CLI shim setup.
- Keep the public release gate green on the current mainline.

## 0.3.2

Release candidate for the Ocean v2 public engine foundation.

- Provider-neutral headless CLI execution for Claude, Codex, Gemini, and Antigravity.
- Validated profiles, bounded context, SQLite sessions, evidence, capabilities, MCP approval,
  run contracts, structured logs, Agent Skills, and release/privacy gates.
- Private workspace data remains outside the public engine package.

Publication remains subject to the release gate and owner approval.
