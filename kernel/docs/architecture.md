# Architecture

See [operating-model.md](operating-model.md) for the canonical ownership, request-flow,
provenance, credential, CLI/MCP, and provider-boundary contract.

Ocean is a local-first operating layer for AI agents, implemented as a Node.js runtime that
runs headless AI agent CLIs (Claude, Codex, Gemini, Antigravity, Hermes) inside one workspace.
The kernel (this repository) is public and provider-neutral; all user data and machine-local
state live in the workspace root beside it.

Capabilities declare the operation, authority, idempotency, and independent verification
contract. Infrastructure implements the mechanics; a provider response never substitutes for
the post-condition check.

## Packages

The kernel is a pnpm workspace of seven packages. Each may import only the packages below it
in the table, and nothing may form a cycle — `pnpm check:deps` enforces both (rules in
`.dependency-cruiser.cjs`), plus "application code never imports an infrastructure concrete"
in every package. `pnpm check:unused` (knip) keeps every export, file and dependency in use.

| package | path | holds |
| --- | --- | --- |
| `ocean` | `packages/cli` | CLI (`src/main.ts`, `src/interfaces/cli/`), composition root, providers, process spawning, wrappers, desktop readers, auth, install, profiles distribution, gateway, scheduler, onboarding |
| `@ocean/services` | `packages/services` | `day/` (brief, day, distill, express, harvest, note, onboarding), `health/` (doctor, curator, failures, hygiene, scorecard, telemetry, upkeep), `integrations/` (browser, MCP servers, Obsidian), `projects/` (project doctor, overview, snippet) |
| `@ocean/work` | `packages/work` | `runs/` (`runAgent`, prompt assembly, tool loop, operations incl. the write guard), `sessions/` (the SQLite session store, closeout, `hooks/`), `tasks/` (task lifecycle, task loop, verification, handoff) |
| `@ocean/context` | `packages/context` | context ladder, packet, intent router, resource injection, references, size — flat files in `src/` |
| `@ocean/brain` | `packages/brain` | brain index and service (flat in `src/`), `memory/` (facts, lessons, signal detection, narrative), `people/`, `sessions-capture/` |
| `@ocean/connect` | `packages/connect` | skills (hub, core-skill sync), MCP connection wiring, connectors, registry, install, security |
| `@ocean/core` | `packages/core` | domain types and ports (`domain/`), `profiles/` (profile files, loader, session profile), and `shared/` — paths, fs-utils, project manifest/legacy/resolution/register, task lookup |

Dependency order, lowest first: `core ← connect ← brain ← context ← work ← services ← cli`.

## Layers inside a package

- **Interfaces** — `packages/cli/src/main.ts` performs top-level dispatch; focused
  handlers and the canonical help catalog are under `packages/cli/src/interfaces/cli/`.
  Run `ocean --help` for the current command surface.
- **Application** — use cases. `runAgent` in `packages/work/src/runs/run-agent.ts` is the
  orchestration entry point; the rest of the CLI use cases are in
  `packages/cli/src/application/`.
- **Domain** — types, ports and validators in `packages/core/src/domain/` (profiles,
  sessions, runs, tasks, evidence, skills, providers, redaction, …).
- **Infrastructure** — mechanics: `packages/cli/src/infrastructure/providers/`
  (provider CLI invocations), `.../process/cli-process.ts` (`runHeadless`, spawns and streams
  a child process), and `packages/work/src/sessions/session-store.ts`
  (SQLite via `node:sqlite`).

```mermaid
flowchart TB
    Main["cli: main.ts → interfaces/cli"] --> Run["work: runs/run-agent.ts"]
    Main --> App["cli: application/*"]
    Run --> Domain["core: domain/*"]
    Run --> Ctx["context: ladder, packet, references"]
    Run --> Providers["cli: infrastructure/providers"]
    Providers --> Headless["cli: infrastructure/process/cli-process.ts"]
    Run --> Store["work: sessions/session-store.ts (SQLite)"]
    App --> Services["services: browser, doctor, upkeep, …"]
    App --> Brain["brain: memory, index"]
    Store -.reads/writes.-> Bridge["workspace: bridge/ (machine-local, git-ignored)"]
    Brain -.reads/writes.-> Notes["workspace: 01-daily, 02-personal, 04-projects, … (private)"]
```

## Kernel / workspace boundary

This repository holds only source, tests, templates and build output — no user data.
Everything Ocean reads or writes at run time lives in the workspace root, where `kernel/` is
the only committed directory (see [workspace.md](workspace.md)). The two are joined through
paths resolved at startup (`packages/core/src/shared/paths.ts`) and are never mixed into the
same git history.

## Execution flow (`ocean run`)

1. `main.ts` parses the command and calls `runAgent`.
2. `runAgent` loads the named profile, opens the session store, and creates a `Session` row
   with status `created`.
3. `runAgent` assembles a lean prompt: context references (the profile's `contextSources` and
   an exact task-id packet record, both filtered by `allowedPaths`), a skill index with
   SKILL.md paths, and a bounded profile facts digest — paths and pointers, not file bodies
   (see [context.md](context.md)).
4. `runProvider` builds the provider's CLI invocation and `runHeadless` spawns it, streaming
   stdout as JSON/text events back into the session's event log.
5. The session status moves to `running`, then `completed` or `failed` from the exit code, and
   session closeout writes the summary, handoff and learned signals.

See [providers.md](providers.md), [profiles.md](profiles.md), [sessions.md](sessions.md),
and [context.md](context.md) for detail on each stage.

## Adding a capability

1. Propose one narrow operation with its authority, idempotency, and verification contract.
2. Implement provider mechanics under `packages/cli/src/infrastructure/` without adding
   business rules.
3. Enforce profile/session allowlists and explicit approval for writes.
4. Add denied, timeout, and post-condition tests before exposing the operation through MCP.
5. Record evidence from the independent verification result, not from the provider response.
