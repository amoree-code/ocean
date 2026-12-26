# Profiles

A profile is one Markdown file describing one agent configuration: YAML frontmatter holds every
field (the machine-enforced contract) and the body is the instructions. A `<name>.json` profile
with an `instructions` field still loads.

## Storage and loading

Profiles live at `<workspace>/bridge/profiles/<name>.md` (or `<name>.json`; see
[workspace.md](workspace.md)). `loadProfile(name)` (`src/infrastructure/filesystem/profile-loader.ts`)
reads and validates the single canonical file; a name kept as both `.md` and `.json` is refused
(and `ocean doctor` reports it as `PROFILE_COLLISION`); legacy profile directories are read only
for compatibility. Every reader lists profiles through `@ocean/core/profiles/profile-files`.

```markdown
---
schemaVersion: 2
name: frontend
extends: default
role: frontend engineer
skills:
  - responsive-craft
---

Mind RTL and both locales.
```

`extends: <profile>` inherits the parent's fields; the child's replace them key by key (a nested
map such as `clients` is replaced whole). Cycles and chains deeper than 4 are refused. Schema
version 3 adds `kind` (`role` | `domain`), `triggers`, `signals`, `mcp`, `connectors`, `composio`
and `plugins`; none of them changes a v1 or v2 profile's identity.

`ocean profiles migrate --check | --apply | --rollback` converts JSON profiles to Markdown: the
identity is unchanged (so sessions still resume), every JSON file is copied with its checksum to
`bridge/profiles/.migrate/` first, one rejected profile blocks the whole apply, and rollback
restores a JSON file only while its Markdown file is unedited.

## Schema (`src/domain/profiles/profile.ts`)

```ts
{
  name: string,                                        // non-empty
  description: string,                                  // default ""
  version: string,                                      // non-empty, default "1.0.0"
  provider: "claude" | "codex" | "gemini" | "antigravity" | "hermes" | "kilo" | "kimi",
  model: string,                                        // non-empty
  role: string,                                         // non-empty
  skills: string[],                                      // default core-thinking + verification
  allowedPaths: string[],                                // default []
  allowedCommands: string[],                             // default []
  writePolicy: "none" | "workspace" | "allowed-paths",  // default "none"
  contextSources: string[],                              // default []
  contextCompression: "none" | "ocean-bounded",        // default "none"
  clients: { [client: string]: { enabled: boolean, model?: string, profile?: string,
    home?: string, mode?: string, capabilities: string[], limitations: string[] } },
}
```

Validation is via Zod (`profileSchema` in `profile.ts`, applied by
`validateProfile` in `profile-validator.ts`); an invalid profile throws before an agent run
starts. `description` and `version` are both optional on disk (they default to `""` and
`"1.0.0"`), so profiles written before these fields existed keep loading unchanged.

## Fields in use today

- `provider` and `model` select which provider CLI runs and are passed through to it
  (see [providers.md](providers.md)).
- `contextSources` and `allowedPaths` bound what a headless prompt references — a source path,
  or a task record selected by the context packet, is only referenced (path and size, never its
  body) if it resolves inside one of `allowedPaths` (see [context.md](context.md)).
- `allowedCommands` is checked before a run starts: when non-empty, the selected provider
  command must appear in the list. `writePolicy` is validated at the same boundary;
  `allowed-paths` requires at least one allowed path. Provider processes still need a
  sandbox or client-native write boundary to enforce individual file writes.
- `autonomy` (`off` | `read` | `draft` | `dispatch`, absent means off) says what the profile may
  do with nobody watching. Only `dispatch` is acted on so far: `ocean tasks dispatch night --yes`
  then runs the tasks you marked `dispatch: ready` for this profile, one after the other.
  `read` and `draft` are accepted and start nothing yet. `dispatch` needs both
  `nightWindow: "22:00-06:00"` (local times a task may *start* in; one already running is not
  stopped at the end) and `nightBudget` (tokens for the whole night, developer and reviewer
  together, at least 50000). A child profile never inherits these three fields through `extends`.
  The always-on service starts the loop: every 10 minutes it looks through all projects
  (`ocean tasks dispatch night --all --yes`), each in the one repository its `project.json` names.
  Claude runs there inside the agent sandbox ([security.md](security.md)), which needs macOS.
  What a pass did, or why it held a task, is in `bridge/state/night-runs.log`. It never
  pushes: each result waits for `ocean tasks dispatch approve`.
  On a Mac connected to power, the service also keeps the computer awake while the window of a
  profile with `autonomy: dispatch` is open, whether or not a task is ready, and for up to 11
  minutes after it; the display may still turn off. On battery, or when Ocean or that profile is
  paused, it sleeps as usual. It does not wake a Mac that was already asleep when the window
  opened, and a laptop with its lid closed and no external display still sleeps.
- `description` is a free-text summary of what the profile is for; it has no runtime effect.
- `clients` is the provider capability overlay. It does not duplicate role policy: the same role,
  paths, commands, approval, verification, and skills apply to every enabled client. Only the
  selected client's model/home/mode/capabilities/limitations are added to effective context.
- `version` is a human-assigned label for a profile's configuration (bump it when you
  change a profile's fields); it participates in the identity described below.

When `skills` is empty, Ocean selects only `core-thinking` and `verification`. This is the
small default set; expensive or promoted skills remain prompt-matched and owner-reviewed.
`contextCompression` is kept in the schema and the profile identity, but has no effect on
headless prompts (and is not written into the profile contract): context sources are
referenced, not inlined, so there is nothing to compress.

Writable profiles fail closed because direct provider execution cannot enforce file writes.
`writePolicy` is therefore not treated as advisory; an enforcing sandbox must be added before
profiles with write access can run.

## Session reproducibility (`profileIdentity`)

A profile file can be edited after a session has already been created from it, so a
session records more than the profile's name: `profileIdentity(profile)`
(`src/domain/profiles/profile.ts`) hashes every field of a `Profile` (sha256 of a fixed-key
JSON encoding, including `version`) into one deterministic string. `runAgent`
(`packages/work/src/runs/run-agent.ts`) computes this hash when it creates a session and
stores it as `Session.profileIdentity` (persisted as the `profile_identity` column in
`sessions.sqlite`, see [sessions.md](sessions.md)).

Two profiles with identical fields — including `version` — always produce the same
identity; changing any field, including bumping `version` alone, changes it. This lets a
session be traced back to the exact profile configuration that produced it, independent of
how the profile file on disk has changed since. Sessions created before this field existed
read back with `profileIdentity: ""`.

## Profile vs. project vs. session

These three are easy to conflate because all three can be named on the command line, but
they answer different questions:

- **Profile** (`bridge/profiles/<name>.md`) — *how* an agent runs: provider, model, role,
  skills, and read/write policy. It is configuration, reused across many runs, and owns no
  data of its own.
- **Project** (`04-projects/<name>/`) — *what* the work is about: the tasks, plans, and
  private notes for one piece of work (see the workspace-root layout in
  [workspace.md](workspace.md)). A project has no execution configuration; a profile
  points at paths, it does not define what lives there.
- **Session** (one row in `bridge/sessions/sessions.sqlite`) — *one run*: the record of a single
  agent invocation, which profile (and, via `profileIdentity`, which exact profile
  configuration) produced it, its status, and its transcript of events (see
  [sessions.md](sessions.md)). A session is created fresh every time `ocean run` starts,
  and can be resumed, but it never becomes a profile or a project.

A profile is loaded by name for a run; the run happens against a project's files (via
`cwd`/`allowedPaths`); the result of that run is one session.

## Default profile

`ocean setup` writes `bridge/profiles/default.md` from `templates/profiles/default.md` unless a
`default` profile already exists in any form.

## Role profiles

`templates/profiles/` also ships public starter templates for three other roles; unlike
`default`, `ocean setup` does not install these automatically — copy the one you need into
`bridge/profiles/<name>.md` under the workspace root:

- **`strategist.md`** — plans and reasons about approach; `writePolicy: "none"`.
- **`developer.md`** — implements and fixes code; `writePolicy: "workspace"`.
- **`reviewer.md`** — reviews changes and reports findings; `writePolicy: "none"`.

The active instances a workspace actually runs with live only at `<workspace
root>/bridge/profiles/<name>.md` — never inside `kernel/`.

The root-level file (Markdown or JSON) is canonical. The older directory form with `profile.json` and
`instructions.md` remains read-compatible during migration; it is not a second authority.

## Skill roots

Profile skill names resolve progressively in this order: public `engine/skills/`, private
`bridge/integrations/claude-code/skills/`, then the active project's `skills/` directory under
`04-projects/<project>/skills/`. Each private or project root uses the same `index.json` and
`<category>/<name>/SKILL.md` contract as the public catalog. The first matching name wins and
duplicate profile names are listed once. The prompt carries a skill index (name, description,
SKILL.md path); the provider reads a skill's body on demand. Owner-reviewed promoted skills,
which have no SKILL.md, stay inline up to 4 KB in total. Private and project skill content never belongs in
the public engine repository.

The local Agent Skills validator runs with `pnpm check:skills`. CI runs the same pinned
Node.js script (`scripts/validate-skills.mjs`) and checks every public `SKILL.md` against its
frontmatter, directory name, and `skills/index.json` entry. It is a development check only;
runtime skill loading does not invoke CI tooling.

Completed sessions can produce a bounded, redacted skill candidate with
`ocean skills learn <session-id>`. The candidate is stored privately with its source session
and remains inactive until an owner explicitly runs `ocean skills review <id> promoted`.

## Suggesting a profile for a task (T-296)

`ocean profiles suggest --task <id> [--profile <name>]` reads the task record and applies a fixed
rule table (`packages/core/src/domain/profiles/profile-selection.ts`): the declared `kind` first,
then the title and objective — security → `security-auditor`, review → `reviewer`, tests →
`tester`, delivery → `devops`, research → `researcher`, planning → `strategist`, implementation
→ `developer`. The first matching rule wins; no match, or a profile that is not installed, gives
`default`. `class: high` or `risk: high` adds "verify before completing" to the reason. An
explicit `--profile` always wins. Every selection, suggested or overridden, is appended to
`bridge/state/profiles/selections.jsonl`.

`ocean run --task <id>` without `--profile` uses the suggestion only when
`bridge/config/runtime.json` sets `"autoProfile": true`; otherwise `defaultProfile` applies as
before. The suggestion never widens a run on its own: it names an installed profile, whose own
`writePolicy` and allowed paths still bound what the run may do.

## The lead, and profiles working together

`ceo` leads the profiles and advises the owner. It is the default when nothing else matches, and
its body (at most 1,000 bytes) reaches every session beside the base body, whichever profile does
the work. Delete `bridge/profiles/ceo.md` to go back to `base`; the next `ocean setup` adds it again.

- **Add** (`ocean_profile_add {names}`): merges one to three profiles into the session. Their Ocean
  tool groups open, the gateway lists their MCP servers, and their skills and instructions are
  returned to follow beside the current profile's, which wins a conflict. The merge is kept per
  folder for up to a day.
- **Ask** (`ocean_profile_ask {profile, question}`, or `ocean profiles ask <name> "<question>"`):
  the profile answers in a separate session. It is read-only whatever its write policy says, with
  no shell and no MCP, and a profile that requires approval refuses. It may consult one more
  profile first, so an ask is one run, or three when it consults; each run stops after 3 minutes.
  A remote client cannot ask.
- **Skills** (`ocean profiles skills [--install]`): names each skill a profile lists that Ocean
  cannot find, which fails every agent run of that profile. `--install`, and `ocean setup`, copy it
  into `bridge/skills/` from a client's skills folder on this computer (Claude's synced skills
  included). Nothing is downloaded; use `ocean adopt` for a skill from the internet.

## Choosing a profile for a session (T-338)

One resolver, `resolveProfile()` (`packages/core/src/domain/profiles/profile-resolution.ts`),
serves both `ocean run` and interactive sessions. It makes no model call. The primary profile
is, in order:

1. the first installed name in the project's `project.json` `profiles` (the rest become
   secondary);
2. the task's `kind`, then its title and objective, scored against each profile's `triggers`;
3. the repository's signals (`package.json` dependencies as `dep:<name>`, top-level file names
   such as `components.json` or `Dockerfile`) against each profile's `signals`;
4. otherwise the lead, `ceo` (`base` where it is not installed, or `default` when only the older
   set is).

Prompt text never moves the primary. A strong trigger match (two triggers, or one phrase of
two words or more) adds up to two secondary profiles. A profile that declares no `triggers`
keeps the words of the old rule table, and the old names answer for the new ones
(`tester` ↔ `qa-testing`, `reviewer` ↔ `code-review`, `security-auditor` ↔ `security`,
`researcher` ↔ `analysis`, `strategist` ↔ `product-strategy`, `developer` ↔
`frontend`/`backend`, `default` ↔ `base`). A profile is chosen by name only, so its identity,
and a session's resume, never change.

Delivery: the start line (hook clients) and `ocean_context` (hookless clients) carry
`profile=<name>` within the 256-byte cap, with one brief line of at most 200 bytes beside it
(`Profile frontend · skills: … · tools: …`). The MCP tool `ocean_profile_get {name?}` returns
the bundle (at most 2 KB). `ocean_profiles_list` returns each profile's name, kind,
description and triggers. Each session choice is appended to
`bridge/state/profiles/selections.jsonl` with `source: hook | context`. A profile that does
not load is skipped, and the session keeps its start line.

The fifteen shipped profiles live in `templates/profiles-v3/` (`base`, the lead `ceo`, and thirteen
domains, all but `base` with `extends: base`). `ocean setup` installs any a workspace lacks and never replaces one that is
there. `ocean project bind`, `ocean project register` and the session-start auto-register write
the profile the repository points at into `project.json` `profiles` when the project has none,
once; `base` is what an empty list already means, so it is never written.
