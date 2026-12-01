import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isValidProjectId } from "../domain/context/project-id.js";
import {
  NO_PROJECT,
  type ProjectDecision,
} from "../domain/sessions/session-identity.js";
import { atomicWrite, registryFile, withFileLock } from "./fs-utils.js";
import { oceanPath, oceanRoot, projectDir, SYSTEM_DIR } from "./paths.js";
import {
  canonicalPath,
  listProjectManifests,
  matchProject,
  newManifest,
  type ProjectManifest,
  portablePath,
  writeManifest,
} from "./project-manifest.js";

// Deterministic, local, metadata-first project resolution: no model call, no network round
// trip. Bindings are a flat JSON registry (same pattern as kernel/bridge/registry/
// providers.json), not a new workspace root.
export type ProjectBinding = {
  id: string;
  name: string;
  path: string;
  gitRoot: string | null;
  boundAt: string;
  // True when the binding comes from a project.json, absent for a legacy registry entry.
  manifest?: boolean;
};

function bindingsFile(): string {
  return registryFile("project-bindings.json");
}

// Bindings recorded before T-256, read from the flat registry file. Kept as a fallback until
// `ocean project migrate --write` folds them into manifests, and rewritten as a cache after
// every manifest change for anything that still reads the file. Entries the cache holds for
// manifests are skipped, so a deleted project folder does not come back through it.
// A corrupt file throws: resolution fails closed (no project, no task references) and writers
// never overwrite what they cannot read. The session-start hook catches it on its own.
export async function listLegacyBindings(): Promise<ProjectBinding[]> {
  try {
    const raw = await readFile(bindingsFile(), "utf8");
    const parsed = JSON.parse(raw) as {
      version: number;
      bindings: ProjectBinding[];
    };
    if (!Array.isArray(parsed?.bindings ?? []))
      throw new Error(`${bindingsFile()}: bindings is not a list`);
    return (parsed.bindings ?? []).filter((binding) => !binding.manifest);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

// gitRoot is left null here: resolution matches on paths, and walking up from every path of
// every project on each session start would cost a filesystem walk per path for nothing.
function manifestBindings(manifests: ProjectManifest[]): ProjectBinding[] {
  return manifests.flatMap((manifest) =>
    manifest.paths.map((stored) => ({
      id: manifest.id,
      name: manifest.name,
      path: canonicalPath(stored),
      gitRoot: null,
      boundAt: manifest.created,
      manifest: true,
    })),
  );
}

export function combineBindings(
  manifests: ProjectManifest[],
  legacy: ProjectBinding[],
): ProjectBinding[] {
  const fromManifests = manifestBindings(manifests);
  const claimed = new Set(fromManifests.map((binding) => binding.path));
  return [
    ...fromManifests,
    ...legacy
      .map((binding) => ({ ...binding, path: canonicalPath(binding.path) }))
      .filter((binding) => !claimed.has(binding.path)),
  ];
}

// The cache keeps every legacy entry, including ones a manifest now claims, so deleting that
// manifest later never loses the old binding.
export function cacheBindings(
  manifests: ProjectManifest[],
  legacy: ProjectBinding[],
): ProjectBinding[] {
  return [...manifestBindings(manifests), ...legacy];
}

export async function saveProjectBindings(
  bindings: ProjectBinding[],
): Promise<void> {
  const file = bindingsFile();
  await mkdir(path.dirname(file), { recursive: true });
  await atomicWrite(
    file,
    `${JSON.stringify({ version: 1, bindings }, null, 2)}\n`,
  );
}

// One lock for every manifest/cache write: bindings are checked across all projects (a path
// may belong to one project only), so per-project locks would let two writers both pass.
export function withProjectsLock<T>(run: () => Promise<T>): Promise<T> {
  return withFileLock(bindingsFile(), run);
}

export type ProjectMigration = {
  migrated: Array<{ id: string; path: string }>;
  orphaned: Array<{ id: string; path: string; reason: string }>;
  written: boolean;
};

// One-time fold of the legacy bindings file into manifests. Generic on purpose (the kernel is
// public): a binding becomes a path of `04-projects/<id>/project.json` only when that project
// folder exists; any other binding is reported and left alone, never turned into a new folder.
export async function migrateProjectBindings(
  write: boolean,
): Promise<ProjectMigration> {
  return withProjectsLock(async () => {
    const legacy = await listLegacyBindings();
    const manifests = await listProjectManifests();
    const claimed = new Set(
      manifestBindings(manifests).map((binding) => binding.path),
    );
    const result: ProjectMigration = {
      migrated: [],
      orphaned: [],
      written: write,
    };
    const updates = new Map<string, ProjectManifest>();
    for (const binding of legacy) {
      const resolved = canonicalPath(binding.path);
      if (claimed.has(resolved)) continue;
      if (!isValidProjectId(binding.id)) {
        result.orphaned.push({
          id: binding.id,
          path: resolved,
          reason: "id is not a valid project folder name; bind it explicitly",
        });
        continue;
      }
      const folder = oceanPath(projectDir(binding.id));
      if (!existsSync(folder)) {
        result.orphaned.push({
          id: binding.id,
          path: resolved,
          reason: `no project folder ${path.relative(oceanRoot(), folder)}; bind it explicitly`,
        });
        continue;
      }
      const base =
        updates.get(binding.id) ??
        manifests.find((manifest) => manifest.id === binding.id) ??
        (await newManifest(
          binding.id,
          {
            name: binding.name || binding.id,
            paths: [],
            created: binding.boundAt || new Date().toISOString(),
            autoRegistered: false,
          },
          [...manifests, ...updates.values()],
        ));
      updates.set(binding.id, {
        ...base,
        paths: [...base.paths, portablePath(resolved)],
      });
      claimed.add(resolved);
      result.migrated.push({ id: binding.id, path: resolved });
    }
    if (write && updates.size) {
      for (const manifest of updates.values()) await writeManifest(manifest);
      await saveProjectBindings(
        cacheBindings(await listProjectManifests(), legacy),
      );
    }
    return result;
  });
}

// The names of the owner's Claude projects this machine has seen, as the always-on service last
// wrote them (T-307): reading Claude Desktop's caches takes too long for a tool call.
export function claudeProjectsFile(): string {
  return oceanPath(SYSTEM_DIR, "state", "clients", "claude-projects.json");
}

export async function readClaudeProjects(): Promise<string[]> {
  try {
    const parsed = JSON.parse(await readFile(claudeProjectsFile(), "utf8")) as {
      names?: unknown;
    };
    return Array.isArray(parsed.names)
      ? parsed.names.filter((name): name is string => typeof name === "string")
      : [];
  } catch {
    return [];
  }
}

// Claude conversation uuid → its title and the Claude project it sits in (T-333), as `ocean
// pull` and the always-on service last read them from the caches. Grow-only: a conversation the
// cache has dropped keeps the last title and project it was seen with.
export type ClaudeConversation = {
  title: string;
  projectName?: string;
  updated?: string;
};

function claudeConversationsFile(): string {
  return oceanPath(SYSTEM_DIR, "state", "clients", "claude-conversations.json");
}

async function readJsonMap<T>(file: string): Promise<Record<string, T>> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, T>)
      : {};
  } catch {
    return {};
  }
}

async function writeOwnerJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`, 0o600);
}

export async function readClaudeConversations(): Promise<
  Record<string, ClaudeConversation>
> {
  const parsed = await readJsonMap<{ conversations?: unknown }>(
    claudeConversationsFile(),
  );
  const conversations = (parsed as { conversations?: unknown }).conversations;
  return conversations && typeof conversations === "object"
    ? (conversations as Record<string, ClaudeConversation>)
    : {};
}

export async function mergeClaudeConversations(
  found: Record<string, ClaudeConversation>,
): Promise<number> {
  const file = claudeConversationsFile();
  return withFileLock(file, async () => {
    const conversations = { ...(await readClaudeConversations()) };
    for (const [uuid, seen] of Object.entries(found)) {
      const known = conversations[uuid];
      conversations[uuid] = {
        title: seen.title || known?.title || "",
        ...((seen.projectName ?? known?.projectName)
          ? { projectName: seen.projectName ?? known?.projectName }
          : {}),
        ...((seen.updated ?? known?.updated)
          ? { updated: seen.updated ?? known?.updated }
          : {}),
      };
    }
    await writeOwnerJson(file, {
      at: new Date().toISOString(),
      conversations,
    });
    return Object.keys(conversations).length;
  });
}

// A Desktop chat bound to a project by hand (`ocean_project_link`, `capture --project`): the
// explicit evidence, ahead of the Claude project the chat sits in.
function conversationProjectsFile(): string {
  return oceanPath(
    SYSTEM_DIR,
    "state",
    "clients",
    "conversation-projects.json",
  );
}

export async function bindConversation(
  uuid: string,
  projectId: string,
): Promise<void> {
  if (!uuid) throw new Error("a conversation to bind is required");
  const manifests = await listProjectManifests();
  if (!manifests.some((manifest) => manifest.id === projectId))
    throw new Error(`no project '${projectId}'`);
  const file = conversationProjectsFile();
  await withFileLock(file, async () => {
    const bindings = await readJsonMap<string>(file);
    await writeOwnerJson(file, { ...bindings, [uuid]: projectId });
  });
}

export type ConversationDecision = ProjectDecision & {
  title?: string;
  claudeProject?: string;
};

// The project of one Claude conversation, decided once (T-333): a hand binding, else the Claude
// project it sits in when that name matches a project, else none. Never a model guess.
export async function conversationProjectDecision(
  uuid: string,
): Promise<ConversationDecision> {
  const seen = (await readClaudeConversations())[uuid];
  const facts = {
    ...(seen?.title ? { title: seen.title } : {}),
    ...(seen?.projectName ? { claudeProject: seen.projectName } : {}),
  };
  const manifests = await listProjectManifests();
  const bound = (await readJsonMap<string>(conversationProjectsFile()))[uuid];
  if (bound && manifests.some((manifest) => manifest.id === bound))
    return { projectId: bound, how: "explicit", confidence: "high", ...facts };
  const named = seen?.projectName
    ? matchProject(manifests, seen.projectName)
    : undefined;
  if (named)
    return {
      projectId: named,
      how: "claude-project",
      confidence: "high",
      ...facts,
    };
  return { ...NO_PROJECT, ...facts };
}
