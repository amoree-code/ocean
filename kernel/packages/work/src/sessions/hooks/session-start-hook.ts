import { readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildOceanBootstrap } from "@ocean/context/resource-injection.js";
import { MEMORY_AUTHORITY_LINE } from "@ocean/core/domain/mcp/memory-contract.js";
import type { TaskSignals } from "@ocean/core/domain/profiles/profile-resolution.js";
import { fillProjectProfiles } from "@ocean/core/profiles/project-profile-fill.js";
import {
  baseProfileBody,
  leadProfileBody,
  profileBrief,
  profileCatalog,
  recordProfileSelection,
  type SessionProfile,
  sessionProfile,
} from "@ocean/core/profiles/session-profile.js";
import {
  policyCatalog,
  readRules,
  rulesPointer,
} from "@ocean/core/shared/charter.js";
import { recordIssuedAck } from "@ocean/core/shared/context-ack.js";
import { truncateUtf8 } from "@ocean/core/shared/fs-utils.js";
import { oceanRoot, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import {
  expandHome,
  listProjectManifests,
  matchProject,
  type ProjectManifest,
  projectRules,
  readProjectManifest,
  scanProjectManifests,
} from "@ocean/core/shared/project-manifest.js";
import { autoRegisterProject } from "@ocean/core/shared/project-register.js";
import {
  gitChangedFiles,
  type ProjectResolution,
  resolveProject,
} from "@ocean/core/shared/project-resolution.js";
import {
  connectedLine,
  recordConnected,
} from "@ocean/core/shared/visibility.js";
import { listTasks } from "../../tasks/list-tasks.js";
import { projectDigest } from "./project-digest.js";
import { startBrief } from "./start-brief.js";
import { captureAlarm } from "./transcript-sweep.js";
import { unlinkedFolderWarning } from "./unlinked-warning.js";

// The documented Claude Code SessionStart hook contract on this machine (verified against
// the live ~/.claude/settings.json hook entries, e.g. the existing ai-guard-push PreToolUse
// hook): a hook reads a small JSON payload on stdin and may print
// {"hookSpecificOutput": {"hookEventName": "...", "additionalContext": "..."}} on stdout.
// additionalContext is the only thing Ocean adds — never file content, never a transcript.
export type ClaudeSessionStartPayload = {
  cwd?: string;
  session_id?: string;
  hook_event_name?: string;
};

export type ClaudeSessionStartResult = {
  // Shown to the owner, not the model (T-328 phase 3): `🌊 Ocean connected: <project>`.
  // Claude Code, Codex, Gemini CLI and Qwen Code all read this common hook field.
  systemMessage: string;
  hookSpecificOutput: {
    hookEventName: "SessionStart";
    additionalContext: string;
  };
};

const MAX_STDIN_BYTES = 65_536;

export async function readBoundedStdin(
  stream: NodeJS.ReadStream = process.stdin,
  maxBytes = MAX_STDIN_BYTES,
): Promise<string> {
  if (stream.isTTY) return "";
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxBytes)
      throw new Error(
        `Session-start hook payload exceeds the ${maxBytes}-byte bound`,
      );
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const WORKTREE_WARNING_MAX_BYTES = 200;

// Sessions share the Ocean working tree, so one session's `git add -A` can capture another's
// in-progress files (T-257). When a session starts inside the Ocean workspace and its repo
// already has uncommitted changes, say so in one bounded line, beside — not inside — the
// 256-byte bootstrap. The line points at `ocean tasks claim`, not at a worktree (owner decision
// 2026-10-16: no worktrees; changes must stay visible in the one folder). Anything that goes wrong here means no warning, never a failed hook.
export async function oceanWorktreeWarning(
  cwd: string,
): Promise<string | null> {
  try {
    const root = await realpath(oceanRoot());
    const here = await realpath(cwd);
    if (here !== root && !here.startsWith(`${root}${path.sep}`)) return null;
    const changed = (await gitChangedFiles(here, 3_000)).length;
    if (!changed) return null;
    // Those changes are another live session's: never stash, commit or `git add -A` them. The
    // way to avoid colliding is to claim the task (and the dirs) before editing (T-270).
    const line = `ocean-dirty=${changed}: other sessions' uncommitted changes here; never stash/commit/add -A them. Claim first: ocean tasks claim <ID> --by <you> --paths <dirs>`;
    return truncateUtf8(line, WORKTREE_WARNING_MAX_BYTES);
  } catch {
    return null;
  }
}

// The first session in an unregistered repo under a code root registers it (T-256 phase 2).
// Best-effort: a failure here leaves the session unbound, never fails the hook.
async function registerIfUnbound(
  cwd: string,
  resolved: ProjectResolution,
): Promise<ProjectResolution> {
  if (resolved.status !== "unbound") return resolved;
  try {
    const registered = await autoRegisterProject(cwd, { resolution: resolved });
    if (registered.status === "registered")
      await fillProjectProfiles(registered.projectId, registered.path);
    return registered.resolution;
  } catch {
    return resolved;
  }
}

// The bound project's manifest, read best-effort: a broken manifest costs the session its
// rules, never its bootstrap (the same contract as the registry above) — and says so.
export async function boundProjectManifest(
  project: ProjectResolution,
): Promise<{ manifest: ProjectManifest | null; problem: string | null }> {
  if (project.status !== "bound") return { manifest: null, problem: null };
  try {
    return {
      manifest: await readProjectManifest(project.projectId),
      problem: null,
    };
  } catch (error) {
    return {
      manifest: null,
      problem: error instanceof Error ? error.message : String(error),
    };
  }
}

// An unbound session may be unbound only because its project's manifest does not parse; its
// rules would then vanish without a word. Name the unreadable manifests (at most three).
async function unreadableManifestsWarning(): Promise<string | null> {
  try {
    const { errors } = await scanProjectManifests();
    if (!errors.length) return null;
    const named = errors
      .slice(0, 3)
      .map(
        ({ file, error }) => `${path.relative(oceanRoot(), file)} (${error})`,
      )
      .join("; ");
    return `Ocean: ${errors.length} project manifest(s) unreadable, those projects are unbound and their rules not loaded: ${named}`;
  } catch {
    return null;
  }
}

// Hard constraints must hold from turn one, so the rules themselves ride beside the bootstrap
// (at most 10 lines of 200 bytes), not just a count.
function projectRulesBlock(
  projectId: string,
  rules: readonly string[],
): string {
  return `Project rules (${projectId}):\n${rules.map((rule) => `- ${rule}`).join("\n")}`;
}

export async function claudeSessionStartHook(
  payload: ClaudeSessionStartPayload,
): Promise<ClaudeSessionStartResult> {
  // `||`, not `??`: Hermes sends cwd "" when its own cwd is unreadable.
  const cwd = payload.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const [resolved, warning] = await Promise.all([
    // A broken registry must cost this session its project, never its bootstrap.
    resolveProject(cwd).catch(
      (): ProjectResolution => ({
        status: "unbound",
        cwd: path.resolve(cwd),
        gitRoot: null,
        confidence: "none",
      }),
    ),
    oceanWorktreeWarning(cwd),
  ]);
  const project = await registerIfUnbound(cwd, resolved);
  const { manifest, problem } = await boundProjectManifest(project);
  let rules: string[] = [];
  let rulesProblem: string | null = problem;
  if (manifest)
    try {
      rules = projectRules(manifest);
    } catch (error) {
      rulesProblem = error instanceof Error ? error.message : String(error);
    }
  const catalog = await profileCatalog().catch(() => undefined);
  const projectId = project.status === "bound" ? project.projectId : undefined;
  const profile = await sessionProfile({
    projectId,
    cwd,
    task: await onlyActiveTask(projectId),
    catalog,
  });
  const bootstrap = buildOceanBootstrap(project, {
    rules: rules.length,
    profile: profile.primary,
  });
  const shown = project.status === "bound" ? project.projectId : project.status;
  await Promise.all([
    recordIssuedAck(bootstrap.ack),
    recordConnected(cwd, shown),
    recordProfileSelection({
      source: "hook",
      project: shown,
      session: profile,
    }),
  ]);
  // Beside the 256-byte bootstrap, never inside it: the authority claim is its own line.
  const parts = [bootstrap.content, MEMORY_AUTHORITY_LINE];
  if (project.status === "bound" && rules.length)
    parts.push(projectRulesBlock(project.projectId, rules));
  // Fail visible: rules that cannot be read are said so, never silently dropped.
  if (project.status === "bound" && rulesProblem)
    parts.push(
      `Project rules (${project.projectId}) unreadable: ${rulesProblem} — fix 04-projects/${project.projectId}/project.json`,
    );
  if (project.status !== "bound") {
    const unreadable = await unreadableManifestsWarning();
    if (unreadable) parts.push(unreadable);
    const unlinked = await unlinkedFolderWarning(project);
    if (unlinked) parts.push(unlinked);
  }
  if (project.status === "bound") {
    const brief = await startBrief(project.projectId);
    if (brief) parts.push(brief);
  }
  const briefLine = profileBrief(profile);
  if (briefLine) parts.push(briefLine);
  const base = catalog ? baseProfileBody(catalog) : null;
  if (base) parts.push(base);
  const lead = catalog ? leadProfileBody(catalog) : null;
  if (lead) parts.push(lead);
  // The active profile's own policies, as digests (T-339 P1 §1.4); a prompt opens the rest.
  if (profile.profile?.policies.length) {
    const policies = await policyCatalog().catch(() => []);
    for (const name of profile.profile.policies) {
      const entry = policies.find((candidate) => candidate.name === name);
      if (entry?.digest) parts.push(`Policy ${name}: ${entry.digest}`);
    }
  }
  if (warning) parts.push(warning);
  const alarm = await captureAlarm().catch(() => null);
  if (alarm)
    parts.push(`${alarm} Tell the user; \`ocean doctor\` has details.`);
  return {
    systemMessage: alarm
      ? `${connectedLine(shown)}\n⚠️ ${alarm}`
      : connectedLine(shown),
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: parts.join("\n"),
    },
  };
}

// The same bounded bootstrap line a session-start hook gives, for clients without hooks (T-307).
// Read-only: it never registers a project, and it carries no records or warnings, only a pointer
// to the rules.
// A project named outright (T-333: a Claude Desktop chat has no cwd that means anything), as the
// bound resolution the start line and brief take. A name no project answers to is an error.
async function namedProject(ref: string): Promise<ProjectResolution> {
  const manifests = await listProjectManifests();
  const id = matchProject(manifests, ref);
  const manifest = manifests.find((candidate) => candidate.id === id);
  if (!manifest) throw new Error(`no project answers to '${ref}'`);
  return {
    status: "bound",
    projectId: manifest.id,
    name: manifest.name,
    // project.json keeps paths portable (`~/…`); the repository signals need the real one.
    path: expandHome(manifest.paths[0] ?? ""),
    matchedOn: "path",
    confidence: "high",
  };
}

export async function oceanContext(
  cwd: string,
  projectRef?: string,
  policy?: string,
): Promise<string> {
  // T-339 P2: `ocean_policy` folded in — a named policy (or "core") is returned as is.
  if (policy) return readRules(policy);
  if (projectRef)
    return contextFor(await namedProject(projectRef), undefined, true);
  const project = await resolveProject(cwd).catch(
    (): ProjectResolution => ({
      status: "unbound",
      cwd: path.resolve(cwd),
      gitRoot: null,
      confidence: "none",
    }),
  );
  return contextFor(project, cwd);
}

// The project's one active task, as the resolver's task signals: with two or more active, no
// task says which one this session is for, so none is passed (T-344).
async function onlyActiveTask(
  projectId: string | undefined,
): Promise<TaskSignals | undefined> {
  if (!projectId) return undefined;
  try {
    const active = await listTasks("active", projectId);
    if (active.length !== 1) return undefined;
    const [task] = active;
    return { id: task.id, title: task.title, objective: task.goal };
  } catch {
    return undefined;
  }
}

async function contextFor(
  project: ProjectResolution,
  cwd?: string,
  named = false,
): Promise<string> {
  // A named project (Desktop) has no cwd of its own: its signals come from its own folder.
  const catalog = await profileCatalog().catch(() => undefined);
  const profile: SessionProfile = await sessionProfile({
    projectId: project.status === "bound" ? project.projectId : undefined,
    cwd: cwd ?? (project.status === "bound" ? project.path : undefined),
    catalog,
  });
  const bootstrap = buildOceanBootstrap(project, { profile: profile.primary });
  await Promise.all([
    recordIssuedAck(bootstrap.ack),
    recordProfileSelection({
      source: "context",
      project: project.status === "bound" ? project.projectId : project.status,
      session: profile,
    }),
  ]);
  // A hookless client never sees the rules a hook client gets as its CLAUDE.md copy: a pointer
  // beside the bounded line, never inside it (T-328).
  const rules = await rulesPointer();
  // The same start brief a hook client gets, so a hookless client starts where the project stands.
  const brief =
    project.status === "bound" ? await startBrief(project.projectId) : null;
  // Goals and the project's memory index, read from the files on each call: a chat that names a
  // project (no hook, no cwd) gets them current, with nothing copied into it.
  const digest =
    project.status === "bound" && named
      ? await projectDigest(project.projectId)
      : null;
  // The base body and the policies a hook client would get per prompt (T-339 P1 §1.4): the
  // active profile's own policy digests, and every policy with its first triggers.
  const base = catalog ? baseProfileBody(catalog) : null;
  const policies = rules ? await policyCatalog().catch(() => []) : [];
  const own = (profile.profile?.policies ?? [])
    .map((name) => policies.find((entry) => entry.name === name))
    .filter((entry) => entry?.digest)
    .map((entry) => `Policy ${entry?.name}: ${entry?.digest}`);
  const index = policies.length
    ? `Policies (ocean_context with policy=<name> when one applies): ${policies
        .map((entry) =>
          entry.triggers.length
            ? `${entry.name} [${entry.triggers.slice(0, 3).join(", ")}]`
            : entry.name,
        )
        .join("; ")}`
    : null;
  return [
    bootstrap.content,
    rules,
    brief,
    digest,
    profileBrief(profile),
    base,
    catalog ? leadProfileBody(catalog) : null,
    ...own,
    index,
  ]
    .filter(Boolean)
    .join("\n");
}

// Clients that take the bootstrap through their own hooks instead of a same-name shim (T-266).
// Codex and Gemini CLI (0.58: fireSessionStartEvent → getAdditionalContext, T-296) read Claude
// Code's hookSpecificOutput shape. Hermes injects context only from a pre_llm_call shell hook,
// as {"context": "..."} (hermes agent/shell_hooks.py _parse_response); that hook fires on every
// turn, so only the first turn gets the bootstrap. Qwen Code reads Claude's shape too; Cursor's
// sessionStart reads `additional_context` and sends `workspace_roots` instead of cwd; OpenCode's
// Ocean plugin reads Claude's shape (T-307).
export const SESSION_START_CLIENTS = [
  "claude",
  "codex",
  "gemini",
  "hermes",
  "qwen",
  "cursor",
  "opencode",
] as const;
export type SessionStartClient = (typeof SESSION_START_CLIENTS)[number];

export function isSessionStartClient(
  value: string,
): value is SessionStartClient {
  return (SESSION_START_CLIENTS as readonly string[]).includes(value);
}

// Hermes' payload: {hook_event_name, tool_name, tool_input, session_id, cwd, extra}, where
// extra.is_first_turn is false on every turn after the first (agent/turn_context.py).
export type SessionStartPayload = ClaudeSessionStartPayload & {
  extra?: { is_first_turn?: boolean };
  workspace_roots?: unknown;
};

// Cursor names its folder in `workspace_roots`, not `cwd`. Nothing else in a payload is kept.
function payloadCwd(payload: SessionStartPayload): string | undefined {
  if (payload.cwd) return payload.cwd;
  const roots = payload.workspace_roots;
  return Array.isArray(roots) && typeof roots[0] === "string"
    ? roots[0]
    : undefined;
}

export async function sessionStartHookForClient(
  client: SessionStartClient,
  payload: SessionStartPayload,
): Promise<
  | ClaudeSessionStartResult
  | { context?: string }
  | { additional_context: string }
> {
  if (client === "cursor") {
    const result = await claudeSessionStartHook({
      ...payload,
      cwd: payloadCwd(payload),
    });
    return { additional_context: result.hookSpecificOutput.additionalContext };
  }
  if (client !== "hermes") return claudeSessionStartHook(payload);
  // Later turns: no context and no git/project work on Hermes' per-turn hot path.
  if (payload.extra?.is_first_turn === false) return {};
  const result = await claudeSessionStartHook(payload);
  return { context: result.hookSpecificOutput.additionalContext };
}

export type ClaudeNativeHookStatus = {
  scriptPath: string;
  scriptInstalled: boolean;
  settingsPath: string;
  registered: boolean;
};

// The hook script and its registration are named after the product.
const HOOK_NAMES = ["ocean-session-bootstrap"];
const WORKSPACE_FOLDERS = ["ocean"];

// Read-only status check: does the hook script exist on disk, and is it actually registered
// under hooks.SessionStart in the live Claude Code settings? Registration is never done
// automatically here (see kernel/bridge/integrations/claude-code/hooks/ for the manual-copy
// convention) — this only reports the truth, it never assumes it.
export async function claudeNativeHookStatus(
  homeDir = os.homedir(),
): Promise<ClaudeNativeHookStatus> {
  const candidates = WORKSPACE_FOLDERS.flatMap((folder) =>
    HOOK_NAMES.map((hook) =>
      path.join(
        homeDir,
        folder,
        SYSTEM_DIR,
        "integrations",
        "claude-code",
        "hooks",
        hook,
      ),
    ),
  );
  let scriptPath = candidates[0];
  let scriptInstalled = false;
  for (const candidate of candidates) {
    try {
      await readFile(candidate, "utf8");
      scriptPath = candidate;
      scriptInstalled = true;
      break;
    } catch {
      // try the next known location
    }
  }
  const settingsPath = path.join(homeDir, ".claude", "settings.json");
  let registered = false;
  try {
    const settings = JSON.parse(await readFile(settingsPath, "utf8")) as {
      hooks?: { SessionStart?: Array<{ hooks?: Array<{ command?: string }> }> };
    };
    const entries = settings.hooks?.SessionStart ?? [];
    // When a script is installed, only a registration of that very script counts: a command
    // naming the other hook name would point at a file that is not there and silently fail.
    const wanted = scriptInstalled ? [path.basename(scriptPath)] : HOOK_NAMES;
    registered = entries.some((entry) =>
      (entry.hooks ?? []).some((hook) =>
        wanted.some((name) => hook.command?.includes(name)),
      ),
    );
  } catch {
    registered = false;
  }
  return { scriptPath, scriptInstalled, settingsPath, registered };
}
