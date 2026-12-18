import { existsSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isProjectCategory,
  isValidProjectId,
  PROJECT_CATEGORIES,
  PROJECT_CATEGORY_FOLDERS,
  type ProjectCategory,
  UNCATEGORIZED,
} from "../domain/context/project-id.js";
import {
  derivePrefix,
  isValidPrefix,
  LEGACY_PREFIX,
} from "../domain/task-id.js";
import { atomicWrite } from "./fs-utils.js";
import {
  isWorkspaceProject,
  listProjectDirs,
  oceanPath,
  oceanRoot,
  PROJECTS_DIR,
  projectDir,
  projectFolder,
} from "./paths.js";
import { nearName, normalizeName } from "./project-names.js";

export { PROJECT_CATEGORIES, type ProjectCategory, UNCATEGORIZED };

// The project folder is the project (T-256): `04-projects/<id>/project.json` is the single
// source of truth for identity and paths. Paths are stored `~`-relative so the same record
// works for any user name or machine, and expanded when read.
export type ProjectManifest = {
  id: string;
  name: string;
  paths: string[];
  created: string;
  autoRegistered: boolean;
  // Task id namespace (OL -> OL-001) and the next number to issue. Both optional: a project
  // without a prefix keeps issuing the legacy T-<n> ids.
  prefix?: string;
  nextTask?: number;
  // Hard constraints a session must hold from turn one (single lines), and the commands that
  // verify a task in this project when the task declares none of its own.
  // Kept as written so every writer preserves them; read through projectRules/projectVerify,
  // which validate. A typo here must never unbind the project.
  rules?: unknown;
  verify?: unknown;
  // Labels for the project (company, personal, …) and folders it lived in before, which no
  // longer exist; `ocean pull` files old conversations and memory under the project by them
  // (T-305). Kept as written like rules; read through projectTags/projectFormerPaths.
  tags?: unknown;
  formerPaths?: unknown;
  // Other names the project goes by (T-332): Claude project names, old folder ids. Kept as
  // written like tags; read through projectAliases.
  aliases?: unknown;
  // Where the project is linked in the cloud, with the Claude account each link came from
  // (T-367). Entries are kept as written like aliases (a writer preserves fields it does not
  // know); read through projectLinkRecords. `aliases` keep working without a record.
  links?: unknown;
  // What the project is for, one short paragraph the owner (or a chat on his word) writes with
  // `ocean project goal`. Kept as written; read through projectGoal, which bounds it.
  goal?: unknown;
  // The profiles this project works in (T-338), first one primary for its sessions. Filled
  // from the repository's signals at register and scan time; the owner may edit it. Kept as
  // written like aliases; read through projectProfiles.
  profiles?: unknown;
  // Who the project belongs to, one of PROJECT_CATEGORIES: the category folder it sits in
  // (T-311), or, for a project still flat under 04-projects, the value written in its
  // project.json. Read through projectCategory.
  category?: unknown;
};

const MAX_PROJECT_RULES = 10;

const MAX_PROJECT_RULE_BYTES = 200;

const MAX_PROJECT_VERIFY = 5;

const MAX_PROJECT_VERIFY_BYTES = 300;

const MAX_PROJECT_TAGS = 10;

const MAX_PROJECT_FORMER_PATHS = 20;

export const MAX_PROJECT_ALIASES = 20;

const MAX_PROJECT_PROFILES = 5;

const MAX_PROJECT_LINKS = 40;

const MANIFEST_FILE = "project.json";

export function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\"))
    return path.join(os.homedir(), value.slice(2));
  return value;
}

export function portablePath(value: string): string {
  const home = os.homedir();
  const resolved = path.resolve(value);
  if (resolved === home) return "~";
  if (resolved.startsWith(`${home}${path.sep}`))
    return `~/${path.relative(home, resolved).split(path.sep).join("/")}`;
  return resolved;
}

// One spelling per directory: symlinks resolved (macOS /var is /private/var, and process.cwd()
// returns the resolved form), so a bound path and the cwd of a session inside it compare equal.
// A path that does not exist (a repo not cloned on this machine yet) is kept as written.
export function canonicalPath(value: string): string {
  const resolved = path.resolve(expandHome(value));
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function projectsRoot(): string {
  return oceanPath(PROJECTS_DIR);
}

// The category folder a project folder sits in, or undefined while it is flat.
export function folderCategory(dir: string): string | undefined {
  const [first, second] = path.posix.relative(PROJECTS_DIR, dir).split("/");
  return second && PROJECT_CATEGORY_FOLDERS.includes(first) ? first : undefined;
}

// Control characters (tab aside) and Unicode line breaks: a rule or command is one plain line.
const LINE_BREAKING = /[\p{Cc}\u2028\u2029]/u;

export function hasControlCharacters(value: string): boolean {
  return LINE_BREAKING.test(value.replace(/\t/g, " "));
}

function lineList(
  field: string,
  value: unknown,
  maxEntries: number,
  maxBytes: number,
): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw new Error(`${field} must be a list of strings`);
  if (value.length > maxEntries)
    throw new Error(`${field} holds at most ${maxEntries} entries`);
  return value.map((entry, index) => {
    if (typeof entry !== "string" || !entry.trim())
      throw new Error(`${field}[${index}] must be a non-empty string`);
    const line = entry.trim();
    if (hasControlCharacters(line))
      throw new Error(
        `${field}[${index}] must be a single line without control characters`,
      );
    if (Buffer.byteLength(line, "utf8") > maxBytes)
      throw new Error(`${field}[${index}] exceeds ${maxBytes} bytes`);
    return line;
  });
}

// The validated lists, or an Error naming the field.
export function projectRules(
  manifest: Pick<ProjectManifest, "rules">,
): string[] {
  return lineList(
    "rules",
    manifest.rules,
    MAX_PROJECT_RULES,
    MAX_PROJECT_RULE_BYTES,
  );
}

export function projectVerify(
  manifest: Pick<ProjectManifest, "verify">,
): string[] {
  return lineList(
    "verify",
    manifest.verify,
    MAX_PROJECT_VERIFY,
    MAX_PROJECT_VERIFY_BYTES,
  );
}

export function projectTags(manifest: Pick<ProjectManifest, "tags">): string[] {
  return lineList("tags", manifest.tags, MAX_PROJECT_TAGS, 40).map((tag) =>
    tag.toLowerCase(),
  );
}

// The category, undefined when none is set, or an Error naming the allowed values.
export function projectCategory(
  manifest: Pick<ProjectManifest, "category">,
): ProjectCategory | undefined {
  if (manifest.category === undefined) return undefined;
  if (!isProjectCategory(manifest.category))
    throw new Error(`category must be one of ${PROJECT_CATEGORIES.join(", ")}`);
  return manifest.category;
}

export function projectFormerPaths(
  manifest: Pick<ProjectManifest, "formerPaths">,
): string[] {
  return lineList(
    "formerPaths",
    manifest.formerPaths,
    MAX_PROJECT_FORMER_PATHS,
    500,
  );
}

export function projectAliases(
  manifest: Pick<ProjectManifest, "aliases">,
): string[] {
  return lineList("aliases", manifest.aliases, MAX_PROJECT_ALIASES, 200);
}

// One cloud link of a project (T-367): a Claude project by name, the account it was made on
// (label as the owner named it, the account's org and id), and when it was last seen there.
// `unconfirmed` marks a link copied to another account that no scan on that account has seen yet.
export type ProjectLinkRecord = {
  kind: "claude-project";
  name: string;
  account?: { label?: string; org?: string; id?: string };
  seenAt?: string;
  unconfirmed?: boolean;
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() && !hasControlCharacters(value)
    ? value.trim()
    : undefined;

// The valid records, best-effort: a malformed entry is skipped, never fatal, so a typo in
// `links` cannot unbind the project. Unknown fields of an entry are not returned here; writers
// edit the raw list (see upsertProjectLink) and keep them.
export function projectLinkRecords(
  manifest: Pick<ProjectManifest, "links">,
): ProjectLinkRecord[] {
  if (!Array.isArray(manifest.links)) return [];
  const records: ProjectLinkRecord[] = [];
  for (const entry of manifest.links.slice(0, MAX_PROJECT_LINKS)) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    const name = text(raw.name);
    if (raw.kind !== "claude-project" || !name) continue;
    const account =
      raw.account && typeof raw.account === "object"
        ? (raw.account as Record<string, unknown>)
        : {};
    const label = text(account.label);
    const org = text(account.org);
    const id = text(account.id);
    const seenAt = text(raw.seenAt);
    records.push({
      kind: "claude-project",
      name,
      ...(label || org || id
        ? {
            account: {
              ...(label ? { label } : {}),
              ...(org ? { org } : {}),
              ...(id ? { id } : {}),
            },
          }
        : {}),
      ...(seenAt ? { seenAt } : {}),
      ...(raw.unconfirmed === true ? { unconfirmed: true } : {}),
    });
  }
  return records;
}

// The same link, by name (any case) and account (org and id; a record with no account matches
// only another with none).
function sameLink(
  a: Pick<ProjectLinkRecord, "name" | "account">,
  b: Pick<ProjectLinkRecord, "name" | "account">,
): boolean {
  return (
    a.name.toLowerCase() === b.name.toLowerCase() &&
    (a.account?.org ?? "") === (b.account?.org ?? "") &&
    (a.account?.id ?? "") === (b.account?.id ?? "")
  );
}

// The manifest's raw list with `record` added, or its existing entry for the same link updated
// (seenAt, label, confirmed) with every field this version does not know left as written.
export function upsertProjectLink(
  manifest: Pick<ProjectManifest, "links">,
  record: ProjectLinkRecord,
): unknown[] {
  const list = Array.isArray(manifest.links) ? [...manifest.links] : [];
  const index = list.findIndex((entry) => {
    const [parsed] = projectLinkRecords({ links: [entry] });
    return parsed && sameLink(parsed, record);
  });
  const { unconfirmed, ...rest } = record;
  // The entry keeps the spelling it was first linked with.
  if (index < 0) {
    if (list.length >= MAX_PROJECT_LINKS)
      throw new Error(`a project holds at most ${MAX_PROJECT_LINKS} links`);
    return [...list, record];
  }
  const kept: Record<string, unknown> = {
    ...rest,
    ...(list[index] as Record<string, unknown>),
    ...(rest.seenAt ? { seenAt: rest.seenAt } : {}),
    ...(rest.account ? { account: rest.account } : {}),
  };
  if (unconfirmed) kept.unconfirmed = true;
  else delete kept.unconfirmed;
  list[index] = kept;
  return list;
}

// Read best-effort: a typo here must never unbind the project or break its session start.
export function projectProfiles(
  manifest: Pick<ProjectManifest, "profiles">,
): string[] {
  try {
    return lineList("profiles", manifest.profiles, MAX_PROJECT_PROFILES, 64);
  } catch {
    return [];
  }
}

// Matching reads aliases best-effort: a typo in one manifest's aliases never unbinds it.
function aliasesOrNone(manifest: Pick<ProjectManifest, "aliases">): string[] {
  try {
    return projectAliases(manifest);
  } catch {
    return [];
  }
}

// `folder` is the project folder's name, `category` the category folder it sits in, if any.
function parseManifest(folder: string, raw: string, category?: string) {
  const parsed = JSON.parse(raw) as Partial<ProjectManifest>;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !Array.isArray(parsed.paths) ||
    parsed.paths.some((entry) => typeof entry !== "string" || !entry.trim())
  )
    throw new Error("paths must be a list of non-empty strings");
  if (
    parsed.prefix !== undefined &&
    (typeof parsed.prefix !== "string" ||
      parsed.prefix === LEGACY_PREFIX ||
      !isValidPrefix(parsed.prefix))
  )
    throw new Error(
      `prefix '${String(parsed.prefix)}' is not a valid task prefix`,
    );
  if (
    parsed.nextTask !== undefined &&
    (!Number.isInteger(parsed.nextTask) || (parsed.nextTask as number) < 1)
  )
    throw new Error("nextTask must be a positive integer");
  // The folder name is the id; a manifest cannot claim another project's identity.
  return {
    id: folder,
    name: typeof parsed.name === "string" && parsed.name ? parsed.name : folder,
    paths: parsed.paths,
    created: typeof parsed.created === "string" ? parsed.created : "",
    autoRegistered: parsed.autoRegistered === true,
    ...(parsed.prefix !== undefined ? { prefix: parsed.prefix } : {}),
    ...(parsed.nextTask !== undefined ? { nextTask: parsed.nextTask } : {}),
    ...(parsed.rules !== undefined ? { rules: parsed.rules } : {}),
    ...(parsed.verify !== undefined ? { verify: parsed.verify } : {}),
    ...(parsed.tags !== undefined ? { tags: parsed.tags } : {}),
    ...(parsed.formerPaths !== undefined
      ? { formerPaths: parsed.formerPaths }
      : {}),
    ...(parsed.aliases !== undefined ? { aliases: parsed.aliases } : {}),
    ...(parsed.links !== undefined ? { links: parsed.links } : {}),
    ...(parsed.goal !== undefined ? { goal: parsed.goal } : {}),
    ...(parsed.profiles !== undefined ? { profiles: parsed.profiles } : {}),
    ...(category === UNCATEGORIZED
      ? {}
      : category !== undefined
        ? { category }
        : parsed.category !== undefined
          ? { category: parsed.category }
          : {}),
  } satisfies ProjectManifest;
}

export type ProjectManifestScan = {
  manifests: ProjectManifest[];
  errors: Array<{ file: string; error: string }>;
};

// A broken project.json takes only its own project out of resolution: resolveProject runs in
// every session's start hook, so one bad file must not break every project. The errors are
// returned for `ocean project list` to report.
export async function scanProjectManifests(): Promise<ProjectManifestScan> {
  const scan: ProjectManifestScan = { manifests: [], errors: [] };
  const seen = new Set<string>();
  for (const { id, category, dir } of listProjectDirs()) {
    const file = oceanPath(dir, MANIFEST_FILE);
    // One id with project.json in two folders: the first, where projectDir looks first, is the
    // project. A folder without project.json claims nothing.
    if (seen.has(id)) {
      if (existsSync(file))
        scan.errors.push({
          file,
          error: `project id '${id}' is already used by another category folder`,
        });
      continue;
    }
    try {
      scan.manifests.push(
        parseManifest(id, await readFile(file, "utf8"), category),
      );
      seen.add(id);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      seen.add(id);
      scan.errors.push({
        file,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return scan;
}

// One project's manifest, or null when it has none. A manifest that does not parse throws:
// callers that must hold a project's rules fail closed instead of dropping them.
export async function readProjectManifest(
  id: string,
  root: string = oceanRoot(),
): Promise<ProjectManifest | null> {
  if (!isValidProjectId(id)) return null;
  const dir = projectDir(id, root);
  try {
    return parseManifest(
      projectFolder(id),
      await readFile(path.join(root, dir, MANIFEST_FILE), "utf8"),
      folderCategory(dir),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export const MAX_PROJECT_GOAL_CHARS = 400;

// The project's goal as one bounded line, or "" when none is written. Best-effort: a goal of the
// wrong type never unbinds the project.
export function projectGoal(manifest: Pick<ProjectManifest, "goal">): string {
  if (typeof manifest.goal !== "string") return "";
  return manifest.goal
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_PROJECT_GOAL_CHARS);
}

export async function listProjectManifests(): Promise<ProjectManifest[]> {
  return (await scanProjectManifests()).manifests;
}

export async function writeManifest(manifest: ProjectManifest): Promise<void> {
  const dir = projectDir(manifest.id);
  const file = oceanPath(dir, MANIFEST_FILE);
  // In a category folder the folder is the category; only a flat project keeps the field.
  const { category, ...rest } = manifest;
  const record =
    folderCategory(dir) === undefined && category !== undefined
      ? manifest
      : rest;
  await mkdir(path.dirname(file), { recursive: true });
  await atomicWrite(file, `${JSON.stringify(record, null, 2)}\n`);
}

// A manifest for a project seen for the first time. A folder with no tasks gets its own task
// prefix and counter; one that already holds tasks stays on the legacy T namespace until
// `ocean tasks renumber`. The workspace project is always T.
export async function newManifest(
  id: string,
  fields: Pick<
    ProjectManifest,
    "name" | "paths" | "created" | "autoRegistered"
  >,
  others: ProjectManifest[],
): Promise<ProjectManifest> {
  const manifest: ProjectManifest = { id, ...fields };
  if (isWorkspaceProject(id)) return manifest;
  const tasks = await readdir(oceanPath(projectDir(id), "tasks")).catch(
    () => [],
  );
  if (tasks.some((entry) => !entry.startsWith("."))) return manifest;
  const taken = others.flatMap((other) => (other.prefix ? [other.prefix] : []));
  return { ...manifest, prefix: derivePrefix(id, taken), nextTask: 1 };
}

// The existing project a client names (T-307, T-332), first hit wins: its id, its name in any
// case (`LetSpeak` is `letspeak`), one of its aliases, then any of those normalized
// (`Jira - KarWatt` is `jira_karwatt`), then the name's slug. A normalized form two projects
// share binds neither. Never a guess beyond that: near names only suggest (suggestProjects).
export function matchProject(
  manifests: ProjectManifest[],
  ref: string,
): string | undefined {
  const name = ref.trim().toLowerCase();
  if (!name) return undefined;
  const byId = manifests.find(
    (manifest) => manifest.id === ref || manifest.id === ref.trim(),
  );
  if (byId) return byId.id;
  const byName = manifests.find(
    (manifest) => manifest.name.trim().toLowerCase() === name,
  );
  if (byName) return byName.id;
  const byAlias = manifests.find((manifest) =>
    aliasesOrNone(manifest).some((alias) => alias.toLowerCase() === name),
  );
  if (byAlias) return byAlias.id;
  const normalized = normalizeName(ref);
  const byNormalized = [
    ...new Set(
      manifests
        .filter((manifest) =>
          [manifest.id, manifest.name, ...aliasesOrNone(manifest)].some(
            (known) => normalizeName(known) === normalized,
          ),
        )
        .map((manifest) => manifest.id),
    ),
  ];
  if (byNormalized.length === 1) return byNormalized[0];
  if (byNormalized.length > 1) return undefined;
  const slug = projectSlug(ref);
  return slug
    ? manifests.find((manifest) => manifest.id === slug)?.id
    : undefined;
}

export type ProjectSuggestion = {
  id: string;
  // near-name: one of its names is near this one; path: a folder it is or was bound to has this
  // name (`star-people` for the project bound to …/star-people).
  via: "near-name" | "path";
  name: string;
};

// The projects a name probably means, when matchProject binds none. Never bound on their own:
// a warning shows them beside the `ocean project link` that would.
export function suggestProjects(
  manifests: ProjectManifest[],
  ref: string,
): ProjectSuggestion[] {
  const normalized = normalizeName(ref);
  const suggestions: ProjectSuggestion[] = [];
  for (const manifest of manifests) {
    const near = [manifest.id, manifest.name, ...aliasesOrNone(manifest)].find(
      (known) => nearName(known, ref),
    );
    if (near) {
      suggestions.push({ id: manifest.id, via: "near-name", name: near });
      continue;
    }
    let former: string[] = [];
    try {
      former = projectFormerPaths(manifest);
    } catch {
      /* a bad formerPaths only loses its suggestions */
    }
    const folder = [...manifest.paths, ...former]
      .map((stored) => path.basename(stored))
      .find((base) => normalized && normalizeName(base) === normalized);
    if (folder)
      suggestions.push({ id: manifest.id, via: "path", name: folder });
  }
  return suggestions;
}

// A run of separators is one separator (T-332): `Jira - KarWatt` is `jira-karwatt`, never
// `jira---karwatt`. A run holding a hyphen becomes a hyphen; any other run keeps its first.
export function projectSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/[-._]{2,}/g, (run) => (run.includes("-") ? "-" : run[0]))
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 64)
    .replace(/[-._]+$/, "");
}
