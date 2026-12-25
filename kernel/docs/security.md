# Security

## Credentials

Ocean never stores, reads, or manages provider credentials. Authentication is delegated
entirely to each provider's own CLI (`claude`, `codex`, `gemini`, `agy`, `hermes`) — Ocean only spawns
that binary and streams its stdout/stderr (see [providers.md](providers.md)). Before any of
that stdout/stderr is persisted, `redactSecrets()`
(`src/infrastructure/observability/runtime-logger.ts`) strips known credential shapes
(vendor API key prefixes, bearer tokens, JWTs, PEM keys, connection strings, webhook URLs)
plus a high-entropy-token fallback for unrecognized secrets. This is pattern- and
entropy-based, best-effort redaction, not a filesystem-level or cryptographic guarantee — a
credential shaped like ordinary low-entropy text could still slip through.

## Network listeners

Nothing in Ocean listens on the network by default: its MCP server is `stdio`, and the webhook
gateway binds 127.0.0.1 only, with a token, and only if the owner starts it. The remote MCP
server (`ocean mcp remote`, [mcp.md](mcp.md#remote-mcp-the-phone-and-claude-code-cloud-sessions))
is the one deliberate loosening of that rule, so that a phone or a cloud session can reach Ocean's
memory. It is opt-in at four points (`ocean mcp remote on`, a token, `serve`, and a tunnel the
owner runs), and what it exposes is bounded:

- **Binding.** Loopback only, enforced in code. Reaching it from claude.ai needs a tunnel the owner
  chooses; the tunnel, not Ocean, is then what faces the internet, and the token is the only thing
  between the internet and the memory it can read.
- **Authentication.** A bearer token per client, shown once and stored only as a SHA-256 hash in
  an owner-only file, compared in constant time, 90 days by default. Claude stores the header
  value you give the connector and sends it on every call; treat that as the token's second home.
  There is no OAuth and no query-string token. A browser `Origin` header is refused.
- **Scope.** A `read` token sees nine read tools; a `propose` token adds `memory_propose`, which
  can only queue a candidate for review. No write, delete, session, handoff, status or doctor tool
  is reachable, and a caller cannot choose a folder or a filing target.
- **Content out.** Results and errors pass through `redactKnownSecrets` (secret shapes and the
  home path). It is pattern-based; a secret in an unknown shape, or sensitive prose, in an indexed
  record is not caught. Records are exposed as the brain index holds them, `02-personal/`
  included.
- **Audit.** The call ledger records `{ts, client, tool, ok}` only, never a question or a result.
- **Off.** `ocean mcp remote off` refuses the next request (the setting is read per request),
  `--revoke-all` also deletes every token, and `ocean doctor` warns while it is on.

What it does not defend against: the owner's Mac being asleep or offline (the connector then
fails), a token leaking from claude.ai or from the owner's clipboard (revoke it), and the tunnel
provider seeing the traffic.

## Public engine / private workspace boundary

This repository contains no user data. All user and technical state lives in a private
workspace outside of `engine/` (see [workspace.md](workspace.md)), which:

- Is not part of this repository's git history.
- Is git-ignored by this repository's `.gitignore` as a safety net (its top-level folders,
  `00-inbox/` … `06-templates/`, `charter/`, `bridge/`, `sessions/`, anchored to the repo root)
  even if a workspace is ever accidentally nested inside a clone.
- Is created by `ocean setup` with `config` restricted to `0700` permissions.
- Cannot enter a release: the npm tarball (`pnpm release:pack`) and the source export
  (`scripts/publish.mjs`) share one hard deny list for those folders, machine-local tool
  config and credential files; the tarball also passes the template purity check and the
  privacy scan before it is written ([release.md](release.md), [publishing.md](publishing.md)).

## Owner-only files on Windows

Ocean writes `clients.json`, the client journal, the memory audit and new client configs with mode
`0600`, and directories with `0700`. Windows ignores those modes: Node can only change a file's
write permission there. Owner-only access comes from the ACL a file inherits instead.

Under the user profile that is enough. `%USERPROFILE%` grants the user, `SYSTEM` and
`Administrators`, and other standard users get nothing, which matches what `0600` gives on POSIX,
where root can also read the file. `windows-profile-acl.test.mjs` checks this on the Windows CI job.

Outside the profile it is not enough. With `OCEAN_ROOT` on another drive or directly under `C:\`,
files inherit that location's ACL, which often lets other local users read them, and Ocean does not
detect this. Keep the workspace under the profile, or restrict the folder yourself:

```powershell
icacls D:\ocean /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F" "SYSTEM:(OI)(CI)F"
```

## Filesystem access

Profiles declare `allowedPaths`, and a headless prompt only references a `contextSources`
entry or a context-packet record if its realpath resolves inside one of those paths; a symlink
escaping them is omitted. The context packet is used only for an exact task-id lookup, never
for keyword-triggered memory, knowledge or decision lookups. Ocean reads no context body into
the prompt (see [context.md](context.md)). Skill folders, the facts store directory (only when the
facts digest is partial) and reference directories that themselves lie inside `allowedPaths` are
granted to Claude (`--add-dir`) and Gemini (`--include-directories`) for reading only, on the
first turn and again on a resumed Claude turn; a single-file `allowedPaths` entry never grants its
siblings. The schema also
carries `allowedCommands` and `writePolicy` per profile (see [profiles.md](profiles.md));
the run boundary rejects an unauthorized provider command and an empty `allowed-paths`
policy. Direct interception keeps provider-owned execution behavior. Outside a
dispatched run (below) Ocean does not provide an enforcing filesystem sandbox, so writable profiles
fail closed. Ocean does not copy or invent credentials; authentication remains owned by each
provider CLI.

## The agent sandbox

A Claude run started by `ocean tasks dispatch` (developer and reviewer, by day or in the night
loop) works with nobody watching, so the operating system limits its process as well as Ocean's
tool guard. `claude-sandbox.ts` starts it through Anthropic's sandbox-runtime
(`@anthropic-ai/sandbox-runtime`, a beta, pinned exactly), which uses macOS `sandbox-exec` for files
and a local proxy to allow the network by host name. What a run may touch:

| Path or host | Access | Why |
|---|---|---|
| its own git worktree | read; write for the developer only | the work |
| a temporary folder, removed afterwards | read, write | Claude's temporary files |
| the folder of the Claude program | read | to start it |
| `~/.claude/projects/<this worktree>` | read, write | this run's transcript |
| `~/Library/Keychains` | read | Claude's sign-in |
| skill and context folders the prompt names | read | already limited to the profile's `allowedPaths` |
| `api.anthropic.com` | network | the model |

Everything else in the home folder, `/Users`, `/Volumes` and the shared temporary folders cannot be
read, nor can `.env` and `.env.*` files (so not `.env.example` either). System folders stay readable.
`~/.claude.json` stays closed on purpose: interactive sessions start MCP servers from it. Claude
retries saving it, which adds some seconds to a run.

- **It never falls back.** On another system than macOS, or without the package, the run is refused
  and Claude is not started. A stopped run counts as failed, never as finished.
- **Sign-in.** An expired sign-in cannot be renewed inside, because the new one could not be saved. So
  each run first asks Claude one fixed question outside the sandbox, with no tools and nothing from
  the task, and stops there if Claude does not answer. A sign-in that expires during a run fails it.
- **Not covered.** Interactive sessions, `ocean ask`, and dispatched runs on a provider other than
  Claude. The keychain can be read, so a run must never be given a shell.

## Data validation

Publication goes through `scripts/publish.mjs` (see [publishing.md](publishing.md)): a deny-by-default
export, gitleaks, trufflehog and the privacy scan, and a content-bound confirmation before any push.
Before publication, run `pnpm check:privacy`. This read-only release-gate scan checks tracked
and publishable untracked source, documentation, and templates for credential patterns, real
private paths, and personal data. It reports finding types and file paths without secret values
and fails closed; Git-ignored machine-local files, license text, dependencies, and build output
are intentionally ignored.

Profiles, sessions, and context manifests are all validated against Zod schemas on read and
write (`profile-validator.ts`, `session-validator.ts`, `context-validator.ts`), so malformed
state fails fast rather than propagating silently.

## Session status integrity

Session status transitions are enforced by `assertValidStatusTransition`
(`src/domain/sessions/session.ts`): a session can only move along the documented
lifecycle (see [sessions.md](sessions.md#status-lifecycle)); `cancelled` is terminal.

## Installation and bypass boundaries

`ocean clients install` uses only cataloged package-manager recipes and requires `--yes`. Unknown
clients and arbitrary URLs are rejected. `ocean clients update` repeats the approved recipe; `ocean
clients remove` removes only Ocean registration, wrappers, and receipts. Provider binaries, user data,
and provider-owned credentials remain outside Ocean ownership.

Native desktop clients, absolute-path launches, unconfigured shells, and operating-system
processes outside the managed shim remain explicit bypass boundaries; a plain provider
command is one of them unless its native hook is registered. Ocean reports these when
detectable; it does not claim universal interception.

Gateway credentials support an identity and optional profile scope using the environment-only
format `id@profile-a|profile-b=token`; an unscoped `token` remains the default identity. Each
gateway request includes an approval fingerprint over its exact profile and prompt, and the
resulting session records the gateway identity. MCP writes and promotions use the same
action-bound approval model. These bindings constrain the request; they do not replace provider
authentication.
