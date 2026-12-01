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
} from "../domain/tasks/task-id.js";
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
