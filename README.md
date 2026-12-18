<div align="center">
  <img alt="Ocean" src="kernel/packages/companion/src-tauri/assets/128x128@2x.png" width="128" height="128">
  <h1>Ocean</h1>
</div>

<p align="center">
  <strong>One workspace. Every AI agent. Nothing explained twice.</strong>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-3.19.0-7c4dff">
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A5%2022.16-3c873a">
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-555">
  <img alt="Local-first" src="https://img.shields.io/badge/local--first-no%20account%2C%20no%20server-5b2fd6">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-blue">
</p>

---

Ocean is a **local-first operating layer for AI work**. It gives Claude, Codex, Gemini, Qwen,
Cursor, OpenCode and every other AI client you use the **same projects, the same tasks, the
same memory and the same rules** — stored as plain files on your own machine, served to each
client through one runtime, with no hosted service in between.

> The client is the hands. Ocean is the memory and the rules.

---

## Without Ocean vs with Ocean

Every AI client is an island. The more of them you use, the more fragmented your work becomes.

| | 😩 Without Ocean | 🌊 With Ocean |
| --- | --- | --- |
| **Memory** | Each client keeps its own; you re-introduce yourself, your stack and your rules in every tool | One memory, searched by every client over MCP |
| **Switching clients** | Context dies; a task started in one assistant cannot be continued in another | Start in Claude, continue in Codex, review in Gemini — same task file |
| **Decisions** | Buried in chat logs nobody will reread | Filed as records and lessons, found again by search |
| **Context size** | Every agent gets the whole world, or nothing — bloated prompts, higher cost | A small, layered packet with exactly what the work needs |
| **"Done"** | Means the model said so; claims go unverified until something breaks | Means an independent check passed; *verified* and *assumed* are kept apart |
| **Setup** | Config scattered across a dozen apps; every new rule edited by hand | `ocean clients apply` wires every client at once — journaled and reversible |
| **Your data** | Spread across vendors' servers | Plain files on your disk; no account, no server, works offline |

## Philosophy

Seven principles shape every decision in Ocean. They are not aspirations; the code enforces them.

| Principle | What it means | How Ocean enforces it |
| --- | --- | --- |
| **Local-first** | Your records are files on your machine | No account, no server, no phone-home; works fully offline |
| **The record is the truth** | A task declares its own status in its own file | Boards, indexes and summaries are generated from records and checked for drift — never hand-edited |
| **Storage is not context** | An agent gets what the work needs, not everything you own | A layered context ladder builds a small, bounded packet per session |
| **Provider-neutral** | No model is special | Providers are swappable entry points; the workspace outlives all of them |
| **Explicit authority** | Reads are free; consequential writes are asked for | Writes outside the workspace, installs and promotions preview first and need `--yes`, `--apply` or `--approve` |
| **Verified, not claimed** | A model saying "done" is not evidence | Completion is an independent check passing; results record *verified* versus *assumed* |
| **Public engine, private life** | Code is shareable; your life is not | The engine holds code and empty templates only; release gates refuse anything personal |

---

## Install

### Before you start

- [ ] **Node.js 22.16 or newer** — Ocean uses the built-in `node:sqlite` (`node --version`)
- [ ] **macOS or Linux** — Windows runs the engine and its tests; some integrations are untested there
- [ ] **At least one AI client** installed and signed in the usual way — Ocean needs no API key of its own
- [ ] **Linux only, for session recording:** `python3`, `make` and a C++ compiler, so `node-pty` can compile
      (`sudo apt install -y python3 make g++`). Without them Ocean still runs; provider output is simply not recorded. macOS ships a prebuild

### Install in two commands

```bash
npm install --global @amoree-code/ocean
ocean setup
```

The package is `@amoree-code/ocean` on npm and GitHub Packages; the command is `ocean`.
If your npm blocks install scripts, add `--allow-scripts=node-pty`.

```mermaid
flowchart LR
    A["npm install --global<br/>@amoree-code/ocean"] --> B["ocean setup"]
    B --> W["Workspace<br/>~/ocean or $OCEAN_ROOT"]
    B --> S["Shims on PATH<br/>session recording"]
    B --> P["Shell profile line<br/>zsh · bash · fish"]
    B --> L["Login service<br/>LaunchAgent · systemd · startup script"]
```

`ocean setup` prepares your machine and never writes inside the installed package. Run `ocean`
with no arguments for a short first-run guide.

> **✅ Checkpoint 1 — installed.** `ocean --version` prints `3.19.0` or newer, and `~/ocean` exists.

### Your first ten minutes

| Step | Command | What it does |
| --- | --- | --- |
| 1 | `ocean clients plan` | Shows which clients Ocean can connect, and exactly what would change |
| 2 | `ocean clients apply --yes` | Connects them — journaled, so `ocean clients restore` undoes it |
| 3 | `cd ~/code/acme && ocean project bind acme "$PWD"` | Makes a repository an Ocean project |
| 4 | `ocean project move acme company --write` | Files it under its category |
| 5 | `ocean tasks new "Ship the login page"` | Opens a task any client can continue |
| 6 | `ocean memory reindex && ocean memory search "login"` | Builds the search index and tries it |
| 7 | `ocean doctor` | Confirms everything is wired; every failure names its fix |

> **✅ Checkpoint 2 — connected.** `ocean doctor` shows no `FAIL` line, and `ocean clients status`
> lists your clients as connected.

> **✅ Checkpoint 3 — working.** Open any connected client in `~/code/acme` and ask what the open
> task is. It answers from Ocean — without you explaining anything.

---

## The idea

Move the state **out of the clients** and into **one place you own**.

Projects, tasks, decisions, sessions, lessons and evidence live as readable files in a private
workspace on your disk. Every client — whichever model, whichever vendor — reads from and
writes to that same workspace through a single local runtime.

Like an ocean connects every shore, Ocean connects every agent to the same body of work:

```mermaid
flowchart LR
    C1["Start in<br/>Claude"] --> C2["Continue in<br/>Codex"] --> C3["Review in<br/>Gemini"] --> C4["Close from<br/>the terminal"]
    O[("Ocean<br/>one task file · one memory · one history")]
    C1 <-.-> O
    C2 <-.-> O
    C3 <-.-> O
    C4 <-.-> O
```

No sync service. No account. No vendor lock-in. When the next great model arrives, it plugs into
the workspace you already have — and starts with everything you already know.

## Ocean at a glance

| Capability | In one line |
| --- | --- |
| 🗂️ **Projects** | Every repository you work in maps to a project, filed by who it belongs to |
| ✅ **Tasks** | Self-describing task files any client can claim, checkpoint, verify and close |
| 🧠 **Shared memory** | Curated markdown facts and lessons, indexed for full-text and vector search |
| 🎯 **Bounded context** | Each session receives a small, layered packet — not the whole workspace |
| 🔌 **One-command client setup** | `ocean clients apply` wires MCP and hooks into every installed client, journaled and reversible |
| 🎥 **Session capture** | `PATH` shims record what every AI CLI did, so work can be reviewed and resumed |
| 🤝 **Handoffs** | Pass work between sessions and clients with a structured continuation packet |
| 🔁 **Guarded loops** | Repeated agent runs with a verifier, run cap, token budget and no-progress exit |
| ⏱️ **Schedules and workflows** | Timed, event, webhook and file-triggered automations with approval gates |
| 📥 **Capture** | Notes, ideas, command output and other assistants' memories flow into one inbox |
| 📅 **Daily rhythm** | Morning notes, end-of-day harvest, weekly digests and monthly reviews |
| 🩺 **Health** | `ocean doctor`, scorecards, failure tracking and a nightly upkeep pass |
| 💰 **Cost insight** | What your AI use cost, by day, client, project, model and session |
| 🧩 **Skills and connectors** | Provider-neutral skills and MCP servers distributed to every client automatically |
| 🌐 **Browser** | Drive a browser session with explicit approval for uploads and submits |
| 📓 **Obsidian** | Connect, sync and write to an Obsidian vault |
| 🖥️ **Ocean Companion** | A menu-bar desktop app with the Ocean Home dashboard, one shortcut away |
| 🔒 **Privacy by design** | No stored credentials, redaction of secrets, content-free call logs |

## How it works

```mermaid
flowchart TB
    subgraph Clients["AI clients"]
        direction LR
        CC["Claude Code<br/>Claude Desktop"]
        CX["Codex<br/>ChatGPT"]
        GM["Gemini<br/>Antigravity"]
        ED["Cursor · VS Code<br/>Xcode · Continue"]
        TM["OpenCode · Qwen<br/>Hermes · Aider · Warp"]
    end
    subgraph Runtime["Ocean runtime"]
        direction LR
        CTX["Context ladder"]
        TSK["Task lifecycle"]
        MEM["Memory index"]
        SES["Session store"]
        GRD["Guards and approvals"]
    end
    subgraph Workspace["Private workspace · ~/ocean · plain files"]
        direction LR
        W1["inbox · daily"]
        W2["personal · professional"]
        W3["projects · tasks"]
        W4["knowledge · charter"]
    end
    Clients -- "MCP (stdio)" --> Runtime
    Clients -- "session hooks" --> Runtime
    Clients -- "PATH shims" --> Runtime
    Runtime --> Workspace
```

A single session, end to end:

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant Client as AI client
    participant Ocean as Ocean runtime
    participant WS as Workspace
    You->>Client: open a project folder
    Client->>Ocean: session hook
    Ocean->>WS: read project, active task, policies
    Ocean-->>Client: bounded context line
    You->>Client: "continue the login task"
    Client->>Ocean: brain_search / ocean_task_get (MCP)
    Ocean-->>Client: records and task state
    Client->>Ocean: memory_propose (a fact worth keeping)
    Client->>Ocean: session end
    Ocean->>WS: redacted session record + candidate
    You->>Ocean: ocean memory review → approve
    Ocean->>WS: fact filed — every client sees it next time
```

| Step | What happens |
| --- | --- |
| 1. **Connect** | `ocean clients apply` adds Ocean's MCP server and session hooks to each installed client |
| 2. **Open** | A client starts in a project folder and receives a short, bounded context line |
| 3. **Work** | The client searches and reads your records over MCP, and works the active task |
| 4. **Record** | Hooks and shims capture the session; redaction strips secrets and home paths |
| 5. **Learn** | Facts worth keeping become *proposals*; you approve them with `ocean memory review` |
| 6. **Continue** | Any other client, tomorrow or next month, picks up exactly where the work stopped |

## Feature tour

### Projects and tasks

| Feature | Description | Command |
| --- | --- | --- |
| Project binding | Make any folder an Ocean project | `ocean project bind <id> "$PWD"` / `ocean project register` |
| Categories | File projects under `company`, `personal`, `freelance`, `former-company`, `vendor` or `uncategorized` | `ocean project move <id> <category> --write` |
| Portfolio status | Git state, open tasks, last session and next action for every project | `ocean project status` |
| Task lifecycle | Create, claim, checkpoint, verify, complete and archive | `ocean tasks new \| claim \| checkpoint \| complete` |
| Task loops | Repeated agent runs on one task, each guarded by verifier, run cap, token budget, no-progress exit and escalation | `ocean tasks loop start --approve` |
| Handoffs | A six-part continuation packet so a fresh session can take over | `ocean sessions handoff create` |

Every task is a folder with a file that declares its own status:

```mermaid
stateDiagram-v2
    [*] --> todo: ocean tasks new
    todo --> active: claim
    active --> paused
    paused --> active
    active --> blocked
    blocked --> active
    active --> in_qa: pull request opened
    in_qa --> done: verified + complete
    active --> cancelled
    done --> [*]
    cancelled --> [*]
```

**Checkpoint discipline.** Work survives a closed window, a crashed client or a switch of model
because state lives on disk, not in a chat. Checkpoint when:

- [ ] a meaningful step is finished (`ocean tasks checkpoint`)
- [ ] you are about to switch client, model or machine
- [ ] the context window is filling up — checkpoint *before* compacting
- [ ] you are stopping for the day — write a `handoff` so the next session starts cold and still wins

`ocean policy checkpoint` tells you whether now is the moment.

**Definition of done.** A task is complete only when every box is true:

- [ ] the change exists — branch, diff or file, not a promise
- [ ] an independent check ran and passed (`ocean tasks verify`)
- [ ] the result separates what was **verified** from what was **assumed**
- [ ] the task file's status is updated, so every board regenerates correctly
- [ ] anything worth remembering was proposed to memory

### Memory and knowledge

| Feature | Description | Command |
| --- | --- | --- |
| Search | Full-text and vector search across facts, lessons and records | `ocean memory search "<query>"` |
| Proposals and review | Clients propose facts; nothing becomes memory until you approve it | `ocean memory review` |
| Audited writes | Updates must name the record's current hash; deletes are soft and restorable | `memory_write`, `memory_delete`, `memory_restore` |
| Hygiene | Re-checks records' paths, URLs and repositories for rot | `ocean memory hygiene` |
| Drift detection | Finds records changed without an audited write | `ocean memory drift` |
| Reindex | Rebuilds the search index (the background service keeps it current) | `ocean memory reindex` |
| People | Look up a person by exact name or alias | `people_lookup` (MCP) |

Nothing becomes memory by accident:

```mermaid
flowchart LR
    S["Session, capture<br/>or import"] --> P["Candidate<br/>memory_propose"]
    P --> R{"ocean memory review"}
    R -- approve --> F["Filed record<br/>indexed for search"]
    R -- reject --> X["Discarded"]
    F --> H["Hygiene and drift checks"]
    H -- stale --> A["Curator archives<br/>after 90 days unused"]
    F -- "memory_delete (soft)" --> D["Deleted"]
    D -- memory_restore --> F
```

### Context

| Feature | Description | Command |
| --- | --- | --- |
| Context for here | What Ocean knows about the current folder: project, memory, active tasks | `ocean context` |
| Context cost | Measures each client's always-on context, so you can keep it lean | `ocean context cost` |
| Policies | Rules live in a charter and are routed to on demand, not inlined everywhere | `ocean policy list` / `ocean policy <name>` |
| Checkpoint advice | Decides whether the current work should checkpoint now | `ocean policy checkpoint` |

```mermaid
flowchart TB
    L1["Layer 1 · Charter — the rules every client loads"] --> L2["Layer 2 · Project — the folder you are in"]
    L2 --> L3["Layer 3 · Active task and its last checkpoint"]
    L3 --> L4["Layer 4 · Relevant facts — a small digest with pointers"]
    L4 --> L5["On demand · search and read over MCP"]
```

Storage grows forever; context stays small. Each layer carries references, not bodies.

### Sessions

| Feature | Description | Command |
| --- | --- | --- |
| Session store | Every captured session in a local SQLite store | `ocean sessions list \| show` |
| Resume | Re-enter a previous session | `ocean sessions resume` |
| Promote | Turn a session's result into a durable record, with approval | `ocean sessions promote --approve` |
| Compact | Shrink old session data | `ocean sessions compact --apply` |
| Capture cost | What session extraction calls cost per day and week | `ocean sessions cost` |

### Capture and daily rhythm

| Feature | Description | Command |
| --- | --- | --- |
| Quick note | Drop a note into the inbox with frontmatter | `ocean capture note "<text>"` |
| Ideas | Save, list, classify, promote or discard ideas | `ocean capture idea` |
| Observe | Run a command and record its output | `ocean capture observe -- <command>` |
| Import | Pull what other AI clients remember, as review candidates | `ocean capture import` |
| Desktop | Extract facts from Claude Desktop conversations, locally | `ocean capture desktop` |
| Morning | Start today's note | `ocean day start --apply` |
| Harvest | Turn a day's sessions into filed knowledge, undoable per day | `ocean day end` |
| Reviews | Weekly digest and a monthly review against your goals | `ocean day week` / `ocean day month` |
| Brief | Daily or weekly brief from the feeds you care about | `ocean day brief` |
| Express | Draft a CV section, LinkedIn post or scholarship paragraph from your records | `ocean day express` |
| Autopilot | Runs the rhythm once per period, with no model | `ocean day auto` |

```mermaid
timeline
    title The Ocean rhythm
    Morning : ocean day start : brief from your feeds
    During the day : capture notes and ideas : sessions recorded automatically
    Evening : ocean day end — harvest sessions into knowledge
    Night : ocean health nightly — model-free upkeep and morning digest
    Weekly : ocean day week — digest, candidates, inbox zero
    Monthly : ocean day month — progress against your goals
```

### Health and cost

| Feature | Description | Command |
| --- | --- | --- |
| Doctor | Read-only health check; every failure names its fix | `ocean doctor [area]` |
| Repair | Shows, then applies, what it can fix | `ocean doctor repair --fix` |
| Scorecard | Ocean's health numbers from real data | `ocean health scorecard --write` |
| Failures | Tracks failures by signature through a guardrail ladder: lesson → doctor check → test | `ocean health failures` |
| Telemetry | Recurring session errors and failing providers, proposed as backlog lines | `ocean health telemetry` |
| Curator | Marks unused lessons and skills stale after 30 days, archives after 90 | `ocean health curator --yes` |
| Nightly | Model-free nightly jobs, then a morning digest | `ocean health nightly --yes` |
| Cost | AI spend by day, hour, client, project, model or session; flags spikes and sessions over $15 | `ocean cost` |

**Weekly health checklist**

- [ ] `ocean doctor` — no `FAIL` lines
- [ ] `ocean memory review` — no candidates waiting
- [ ] `ocean memory drift` — no record changed without an audited write
- [ ] `ocean health failures` — every open failure has a fix landing
- [ ] `ocean context cost` — always-on context still lean
- [ ] `ocean cost` — no unexpected spike days

### Clients, connectors and integrations

| Feature | Description | Command |
| --- | --- | --- |
| Client plan and apply | Preview, then wire every installed client; every change is journaled | `ocean clients plan` / `ocean clients apply --yes` |
| Restore | Undo the last apply | `ocean clients restore` |
| Install and update | Install, update or remove AI client CLIs from a catalog | `ocean clients install \| update \| remove --yes` |
| Auth | Show or start a client's login (Ocean never stores the credential) | `ocean clients auth` |
| Call ledger | Summary of MCP calls per client and tool — never content | `ocean clients ledger` |
| Connectors | List, check, add and remove MCP connector entries | `ocean connectors` |
| Marketplace | Install skills and MCP servers, with permission prompts | `ocean connectors market install --yes` |
| Scout | Search for servers a profile could use; installs nothing | `ocean connectors scout <profile>` |
| Browser | Drive a browser; uploads and submits need approval | `ocean browser` |
| Obsidian | Connect and sync a vault; writes need `--read-write --apply` | `ocean obsidian` |

## Supported clients and providers

### Clients Ocean can connect

| Family | Clients |
| --- | --- |
| Anthropic | Claude Code, Claude Desktop, claude.ai |
| OpenAI | Codex, ChatGPT |
| Google | Gemini, Antigravity, Antigravity CLI |
| Editors and IDEs | Cursor, VS Code, Continue, Xcode (with Claude, Codex and Gemini) |
| Terminals and agents | OpenCode, Qwen, Hermes, Aider, Warp |

### Headless providers for `ocean run`

Ocean runs agents by invoking each provider's own CLI. It never calls a provider API directly
and never holds a provider credential — authentication stays with the CLI you already signed into.

| Provider | Binary | Invocation | Resume |
| --- | --- | --- | --- |
| Claude | `claude` | Claude Agent SDK | ✅ |
| Codex | `codex` | `exec --json <prompt>` | — |
| Gemini | `gemini` | `--prompt <prompt> --output-format stream-json` | — |
| Antigravity | `agy` | `--print <prompt> --output-format stream-json` | — |
| Hermes | `hermes` | `-z <prompt>` | — |
| Kilo | `kilo` | `run --auto <prompt>` | — |
| Kimi | `kimi` | `--prompt <prompt> --print --output-format stream-json` | — |

## Command reference

Every command answers `--help` without running. Each one is labelled by what it may do:

| Label | Meaning |
| --- | --- |
| **Reads** | Only reads |
| **Writes** | Changes the workspace (or, where noted, files outside it) |
| **Runs** | Starts a process: an agent, a provider CLI, a browser, a server or an installer |
| **Approval** | The flag required before it acts; without it, the command previews |

| Command | What it does | Kind |
| --- | --- | --- |
| `ocean setup` | Create the workspace, shims, shell line and login service; `onboard` runs pending first-run steps; `path` prints the shell line | Writes (also outside) |
| `ocean uninstall` | Undo setup and client wiring; `--purge` also deletes the workspace | Reads; `--yes` writes |
| `ocean doctor` | Health check of workspace, clients and integrations; `repair` fixes | Reads; `repair --fix` writes |
| `ocean policy` | List or print charter policies; `checkpoint` advises when to checkpoint | Reads |
| `ocean context` | The context for this folder; `cost` measures always-on context | Reads |
| `ocean project` | Resolve, bind, register, rename, move, index; `status` for the portfolio | Reads; binding and `--write` write |
| `ocean tasks` | List, create, claim, checkpoint, verify, complete; `loop` for guarded runs | Reads/Writes; `loop start` runs with `--approve` |
| `ocean sessions` | List, show, resume, promote, compact; `handoff`; `cost` | Reads; `resume` runs; `promote --approve` |
| `ocean run` | Run a headless agent with a profile; `--op` routes a plain-language request | Runs |
| `ocean profiles` | Validate, upgrade or suggest agent profiles | Reads; `upgrade --apply` writes |
| `ocean schedule` | Scheduled agent runs, each with a mandatory guard | Writes; `run-now` runs |
| `ocean workflows` | List, test, run, approve, fire, cancel, retry, install and create workflows | `list`/`test` read; `run` gated |
| `ocean service` | The background runtime; `webhook` is the local gateway on 127.0.0.1 | Runs |
| `ocean cost` | AI spend at list price from local transcripts and logs | Reads |
| `ocean clients` | Status, plan, apply, verify, open, sync, install, update, remove, auth, ledger | Reads; `apply`/`install` need `--yes` |
| `ocean connectors` | Connector entries, marketplace and scout | Reads; installs need `--yes` / `--approve` |
| `ocean mcp` | Print client configs, or serve the MCP server and gateway | Reads; `serve` runs |
| `ocean skills` | Sync, list, add, review and learn skills | Reads; changes write |
| `ocean browser` | Drive a browser session | Runs; `upload`/`submit` need `--approve` |
| `ocean memory` | Search, read, review, approve, delete, restore, reindex, hygiene, drift | Reads; changes write |
| `ocean capture` | Notes, ideas, observed commands, imports and desktop facts | Writes; `import` previews |
| `ocean day` | Morning note, harvest, week, month, brief, interests, express, auto | Writes; `start` previews |
| `ocean health` | Scorecard, failures, telemetry, curator, nightly | Reads; `--yes` writes |
| `ocean obsidian` | Connect, sync and write to an Obsidian vault | Writes with `--read-write --apply` |
| `ocean hook` · `migrate` · `intercept` · `layout` | Internal: called by clients, shims and migrations | Varies |

> **No `ocean` command publishes anything.** Releasing the engine and the npm package are
> separate maintainer steps, each with its own confirmation.

## MCP server and tools

`ocean clients apply --yes` adds Ocean's MCP server to every supported client; `ocean mcp config`
prints the entry for one you configure by hand. The server runs over **local `stdio` only** and
receives no provider credentials.

### Read tools

| Tool | Purpose |
| --- | --- |
| `brain_search` | Search memory, knowledge and records |
| `brain_read` | Read one record in full |
| `brain_neighbors` | Records linked to a given record |
| `memory_read` / `memory_history` | Read a memory record and its change history |
| `ocean_context` | The bounded context packet for the current folder |
| `ocean_status` / `ocean_doctor` / `ocean_ping` | Runtime status and health |
| `ocean_policy` | Read a charter policy |
| `ocean_tasks_list` / `ocean_task_get` | Tasks across projects |
| `ocean_projects_list` / `ocean_project_link` | Projects and their bindings |
| `ocean_session_get` / `ocean_session_events` / `ocean_session_summary` | Captured sessions |
| `ocean_handoffs_list` / `ocean_handoff_get` | Handoff packets |
| `ocean_profiles_list` / `ocean_profile_get` | Agent profiles |
| `ocean_review_task` / `ocean_review_workspace` | Review a task or the whole workspace |
| `ocean_capabilities` / `ocean_tools` / `ocean_call` / `ocean_chat_skill` | Discover and call Ocean operations and skills |
| `people_lookup` | A person by exact name or alias |

### Write tools

| Tool | Purpose | Safeguard |
| --- | --- | --- |
| `memory_propose` | Suggest a fact for your review | Nothing lands until you approve |
| `memory_write` | Create or update a record when you ask | An update must name the record's current hash |
| `memory_delete` | Remove a record | Soft delete; `memory_restore` undoes it |
| `ocean_handoff_create` | Write a handoff packet | Stays in the workspace |
| `ocean_session_save` / `ocean_session_promote` | Save or promote a session result | Promotion needs approval |

Every call is logged as `{ts, client, tool, ok}` — **never the question, never the content**.

## Agent skills

Ocean ships provider-neutral skills that every connected client can invoke by name. At each
session start, Ocean copies new or updated skills into Claude, Codex, Gemini and Hermes — and
leaves alone any copy you edited by hand.

| Skill | What it does |
| --- | --- |
| `catch-up` | Reconstructs project state, completed work, blockers and the next action |
| `core-thinking` | Separates facts from assumptions and picks the smallest valid solution before acting |
| `design-thinking` | Frames the problem, the desired outcome and the definition of success |
| `business-logic` | Turns a product request into explicit rules, states, permissions and acceptance criteria |
| `verification` | Turns an implementation claim into a focused, repeatable check |
| `loop` | Continues a bounded task across runs with checkpoints, retries and stop conditions |
| `handoff` | Writes a six-part continuation packet for the next session |
| `ocean-memory` | Teaches a client that Ocean is the memory, and how to search and propose |
| `memory-review` | Walks you through pending memory candidates one at a time |
| `daily-harvest` | Files everything in the inbox and daily folder into knowledge, then archives |
| `weekly-review` | Takes you to inbox zero: digest, candidates, captures and loose notes |
| `use-browser` | Completes and verifies a task on a live web page |
| `graft` | Uses a code index for understanding, tracing and scoping changes before reading source |

Skills also grow from your own work: `ocean skills learn <session>` extracts a candidate skill from
a finished session, and `ocean skills review <candidate> promoted` activates it.

## Workflows and automation

Workflows are files in `bridge/workflows/`. Every step passes through a decision check, and a new
workflow is always saved **switched off**.

| Trigger | Fires when |
| --- | --- |
| `manual` | You run it |
| `every <n><unit>` | On an interval (checked every 30 seconds by the service) |
| `event <name>` | Ocean emits the named event |
| `webhook <name>` | `POST /triggers/webhook/<name>` on the local gateway, with token |
| `composio <slug>` | A Composio trigger arrives |
| `file <path>` | The watched file changes |

| On failure | Behaviour |
| --- | --- |
| `stop` | Leaves the run stopped |
| `escalate` *(default)* | Writes a note to `00-inbox/escalations/` and opens a failure record |
| `retry` | Backs off (30 s, ×4, up to an hour), then escalates; the same failure twice in a row escalates at once |

```mermaid
flowchart LR
    T["Trigger"] --> D{"Decision check"}
    D -- pass --> St["Run step"]
    D -- needs approval --> Ap["Wait for<br/>ocean workflows approve"]
    Ap --> St
    St -- ok --> N["Next step"]
    St -- fail --> F{"on_fail"}
    F -- stop --> S1["Stopped"]
    F -- retry --> R["Backoff 30s → ×4 → max 1h"]
    R -- "same failure twice" --> E
    R -- "retries left" --> St
    F -- escalate --> E["Note in 00-inbox/escalations<br/>+ failure record"]
```

| Starter template | Purpose |
| --- | --- |
| `morning-brief` | Assemble the morning brief |
| `pr-merge-sync` | Sync records when a pull request merges |
| `failure-triage` | Triage a new failure |
| `weekly-review` | Run the weekly review |

Scheduled runs and task loops share one rule: **no guard, no run.** Ocean refuses to start one
unless every box is ticked:

- [ ] a **verifier** that decides, independently, whether the run succeeded
- [ ] a **run cap** — the most attempts it may make
- [ ] a **token budget** — the most it may spend
- [ ] a **no-progress exit** — it stops when attempts stop improving
- [ ] an **escalation path** — who hears about it when it gives up

## The workspace

```text
~/ocean/
├── 00-inbox/          intake waiting for triage: captures, candidates, escalations
├── 01-daily/          daily notes, digests and scorecards
├── 02-personal/       durable personal facts (your own notes: agents read, never write)
├── 03-professional/   applications, contracts, interviews
├── 04-projects/       projects by category, each with its tasks
├── 05-knowledge/      reusable lessons and decisions
├── 06-templates/      templates for tasks, decisions and sessions
├── charter/           the rules every AI client loads, and the policies they route to
├── bridge/            machine-local state: config, profiles, sessions, skills, workflows
└── kernel/            the engine: packages, docs, scripts
```

| Layer | Holds | Shared? |
| --- | --- | --- |
| **Engine** (`kernel/`) | Code, tests, empty templates | Public, read-only at runtime |
| **Workspace** (`00`–`06`, `charter/`) | Everything that is yours | Private, never leaves the machine |
| **Machine state** (`bridge/`) | Sessions, client wiring, shims | Private, specific to one computer |

```mermaid
flowchart LR
    subgraph Public["Public"]
        K["Engine · kernel/<br/>code · tests · empty templates"]
    end
    subgraph Private["Private — never leaves the machine"]
        W["Workspace<br/>00–06 · charter/"]
        B["Machine state<br/>bridge/"]
    end
    K -- "ocean setup seeds" --> W
    W -. "never copied back · release gates refuse it" .-> K
```

This repository mirrors `~/ocean/`. Every workspace folder ships as an empty `.gitkeep`, and the
root `.gitignore` is a whitelist — a private file cannot be committed by accident.

## Architecture

Ocean is a pnpm monorepo, versioned as one unit.

```mermaid
flowchart TB
    CLI["@amoree-code/ocean · CLI"] --> SV["@ocean/services"]
    CLI --> WK["@ocean/work"]
    CLI --> CN["@ocean/connect"]
    SV --> WK
    SV --> BR["@ocean/brain"]
    WK --> CT["@ocean/context"]
    WK --> BR
    CT --> BR
    CT --> CN
    CT --> CO["@ocean/core"]
    BR --> CO
    CN --> CO
    UI["@ocean/ui · Home dashboard"] -. "local API" .-> CLI
    CMP["Ocean Companion · desktop"] -. "local API" .-> CLI
```

| Package | Responsibility |
| --- | --- |
| `@amoree-code/ocean` (`packages/cli`) | The CLI, composition root, providers, process spawning, shims, gateway, scheduler and onboarding |
| `@ocean/core` | Domain types and ports, profiles, paths and project resolution |
| `@ocean/context` | The context ladder, packet assembly, intent router and size control |
| `@ocean/brain` | The search index, memory (facts, lessons, signals), people and session capture |
| `@ocean/work` | Agent runs and the write guard, the SQLite session store, task lifecycle, loops and handoffs |
| `@ocean/services` | Daily rhythm, health (doctor, curator, failures, scorecard), integrations and project overviews |
| `@ocean/connect` | Skills hub, MCP wiring, connectors, registry and install security |
| `@ocean/ui` | The Ocean Home dashboard, themes and the Obsidian plugin build |
| Ocean Companion (`packages/companion`) | A Tauri 2 desktop app around the Home dashboard: lives in the menu bar, opens with `Control+Option+O`, and keeps one live event stream to the local Ocean API |

## Security and privacy

| Guarantee | How |
| --- | --- |
| No stored credentials | Each client keeps its own login; Ocean never sees it |
| Owner-only machine state | `bridge/` is created with owner-only permissions |
| Redaction | Summaries, promoted results and handoffs are scrubbed of secret shapes and home paths |
| No network by default | MCP is `stdio`; the webhook gateway and the opt-in remote MCP endpoint (`ocean mcp remote`, for a phone) listen on 127.0.0.1 only, with tokens, and only if you start them |
| Content-free logs | MCP calls record time, client, tool and outcome — never the content |
| Release gates | The npm tarball and the source export refuse workspace folders, credentials, local config and anything the privacy scan flags (home paths, e-mail addresses, credential shapes) |
| Reversible changes | Client wiring is journaled; `ocean clients restore` and `ocean uninstall` put everything back |

**Privacy checklist — what Ocean will never do**

- [x] store a provider password, token or API key
- [x] send your records to a server
- [x] log the content of an MCP call
- [x] listen on the network unless you start the gateway
- [x] publish anything from an `ocean` command
- [x] ship a private file in the engine or the npm package

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `ocean: command not found` | npm's global `bin` is not on `PATH`. Run `npm prefix --global` and add its `bin` |
| `EBADENGINE` or `No such built-in module: node:sqlite` | Node is older than 22.16 — upgrade and reinstall |
| Workspace in the wrong place | Set `OCEAN_ROOT` and run `ocean setup` again |
| A client does not see Ocean | `ocean doctor`, then `ocean clients apply --yes`, then restart the client |
| Provider output not recorded on Linux | Install `python3 make g++` and reinstall so `node-pty` compiles |

## Uninstall

```bash
ocean uninstall          # preview: shows what would be removed, changes nothing
ocean uninstall --yes    # removes it
npm uninstall --global @amoree-code/ocean
```

Ocean removes **only what it added**: MCP entries and hooks, copied skills and rules, the login
service, the shell line and the shims. Your own settings stay untouched, and your workspace is
kept — `ocean setup` reconnects it later. `--purge` deletes the workspace too, after you type its
folder name, and refuses a workspace that is a git checkout.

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

| Fact | Detail |
| --- | --- |
| Toolchain | Node 22 LTS, pnpm, TypeScript (strict), Biome |
| Tests | Use temporary workspaces and SQLite databases; never call a real provider or need an API key |
| Isolated run | `docker build -t ocean-test . && docker run --rm ocean-test` |
| Versioning | One version for every package |
| Changelog | Every pull request adds a line under **Unreleased** |

## License

MIT © AMEER ABDULKAREEM JABBAR LAMI

<p align="center"><sub>Ocean — every agent, one shore.</sub></p>
