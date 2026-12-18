import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  chmod,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { inTypeLocation } from "@ocean/brain/memory/fact-routing.js";
import {
  doctorMemoryIndexes,
  syncMemoryIndexes,
} from "@ocean/brain/memory/index-sync.js";
import { memorySettings } from "@ocean/brain/memory/memory-audit.js";
import type { WrapperManagerPort } from "@ocean/core/domain/ports/platform-ports.js";
import {
  listProfileEntries,
  profileCollisions,
} from "@ocean/core/profiles/profile-files.js";
import {
  BRAIN_RECORD_DIRS,
  CHARTER_DIR,
  enginePath,
  INBOX_DIR,
  LEGACY_NOTES_DIR,
  NOTES_DIR,
  oceanEnv,
  oceanPath,
  POLICIES_DIR,
  PROJECTS_DIR,
  projectDir,
  repoPath,
  SYSTEM_DIR,
  workspaceTasksRoot,
} from "@ocean/core/shared/paths.js";
import {
  listProjectManifests,
  scanProjectManifests,
  UNCATEGORIZED,
} from "@ocean/core/shared/project-manifest.js";
import {
  ensureProjectLayout,
  PROJECT_ROOT_ENTRIES,
} from "@ocean/core/shared/project-register.js";
import {
  readRemoteConfig,
  readRemoteTokens,
  remoteConfigFile,
  remoteTokensFile,
} from "../integrations/mcp/remote/remote-store.js";
import { projectDoctor } from "../projects/project-doctor.js";

const execFile = promisify(execFileCallback);

export type Finding = {
  code: string;
  severity: "OK" | "WARN" | "FAIL";
  path?: string;
  message: string;
  fixable: boolean;
};

// The notes root is inside 02-personal (not a record dir of its own) but still checked here.
const roots = [...BRAIN_RECORD_DIRS, NOTES_DIR, PROJECTS_DIR, SYSTEM_DIR];

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function markdownFiles(directory: string): Promise<string[]> {
  if (!(await exists(directory))) return [];
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (
      entry.name.startsWith(".") ||
      entry.name === "archive" ||
      entry.name === "node_modules"
    )
      continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await markdownFiles(file)));
    else if (entry.name.endsWith(".md")) files.push(file);
  }
  return files;
}

async function activeDirectories(directory: string): Promise<string[]> {
  if (!(await exists(directory))) return [];
  const directories = [directory];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "archive") continue;
    if (entry.isDirectory())
      directories.push(
        ...(await activeDirectories(path.join(directory, entry.name))),
      );
  }
  return directories;
}

function links(content: string): string[] {
  return [...content.matchAll(/\]\(([^)#]+)(?:#[^)]+)?\)/g)]
    .map((match) => match[1]?.trim() ?? "")
    .filter((link) => link && !/^(?:https?:|mailto:|data:)/i.test(link));
}

async function checkStructure(): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const root of roots) {
    const directory = oceanPath(root);
    findings.push(
      (await exists(directory))
        ? {
            code: "ROOT_PRESENT",
            severity: "OK",
            path: root,
            message: `${root} root exists`,
            fixable: false,
          }
        : // The notes root arrived in a later version (T-314): a workspace made before it is not broken.
          root === NOTES_DIR
          ? {
              code: "ROOT_MISSING",
              severity: "WARN",
              path: root,
              message: `${root} (your own notes) does not exist yet; \`ocean setup\` creates it`,
              fixable: false,
            }
          : {
              code: "ROOT_MISSING",
              severity: "FAIL",
              path: root,
              message: `${root} root is missing`,
              fixable: false,
            },
    );
  }
  // The notes moved from 07-notes into 02-personal/notes; setup moves a folder still there.
  if (await exists(oceanPath(LEGACY_NOTES_DIR)))
    findings.push({
      code: "LEGACY_NOTES_ROOT",
      severity: "WARN",
      path: LEGACY_NOTES_DIR,
      message: (await exists(oceanPath(NOTES_DIR)))
        ? `${LEGACY_NOTES_DIR}/ and ${NOTES_DIR}/ both exist; move what is left in ${LEGACY_NOTES_DIR}/ by hand`
        : `your notes moved to ${NOTES_DIR}/; \`ocean setup\` moves ${LEGACY_NOTES_DIR}/ there`,
      fixable: false,
    });
  return findings;
}

// Session summaries are machine-written records that quote links from past chats, and
// bridge/skills holds installed third-party skill docs whose links are relative to their upstream
// repo. Neither is authored here, so their links are not ours to fix.
// Soft-deleted memory in state/memory/trash keeps the links it had when it was deleted, and the
// version snapshots (memory edits, harvest undo) are copies of records stored away from the
// folder their relative links point from.
const UNCHECKED_LINK_DIRS = [
  "sessions",
  "skills",
  path.join("state", "memory", "trash"),
  path.join("state", "memory", "versions"),
  path.join("state", "harvest", "versions"),
];

async function checkLinks(): Promise<Finding[]> {
  const findings: Finding[] = [];
  const unchecked = [
    ...UNCHECKED_LINK_DIRS.map(
      (name) => path.join(oceanPath(SYSTEM_DIR), name) + path.sep,
    ),
    // Candidates hold text copied from other tools' memory, links relative to where it was.
    path.join(oceanPath(INBOX_DIR), "candidates") + path.sep,
  ];
  for (const root of roots) {
    for (const file of await markdownFiles(oceanPath(root))) {
      if (unchecked.some((prefix) => file.startsWith(prefix))) continue;
      const content = await readFile(file, "utf8");
      for (const link of links(content)) {
        const target = path.resolve(path.dirname(file), link);
        if (!(await exists(target)))
          findings.push({
            code: "BROKEN_LINK",
            severity: "WARN",
            path: path.relative(oceanPath(), file),
            message: `broken relative link: ${link}`,
            fixable: false,
          });
      }
    }
  }
  return findings;
}

async function checkMemory(): Promise<Finding[]> {
  try {
    const result = await doctorMemoryIndexes();
    if (result.ok)
      return [
        {
          code: "INDEXES_SYNCED",
          severity: "OK",
          message: "memory and knowledge indexes are synchronized",
          fixable: false,
        },
      ];
    return [
      {
        code: "INDEX_DRIFT",
        severity: "WARN",
        message: `index drift: ${[...result.missing, ...result.broken].join(", ")}`,
        fixable: true,
      },
    ];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [
        {
          code: "INDEXES_UNCHECKED",
          severity: "WARN",
          message: "memory and knowledge indexes are not initialized",
          fixable: true,
        },
      ];
    }
    throw error;
  }
}

async function checkWrappers(
  wrapperManager: WrapperManagerPort,
): Promise<Finding[]> {
  const errors = await wrapperManager.wrapperDoctor();
  return errors.length
    ? errors.map((message) => ({
        code: "WRAPPER_DRIFT",
        severity: "WARN" as const,
        message,
        fixable: /wrapper is (stale|missing)/i.test(message),
      }))
    : [
        {
          code: "WRAPPERS_READY",
          severity: "OK",
          message: "Ocean wrappers are synchronized",
          fixable: false,
        },
      ];
}

async function checkDependencies(): Promise<Finding[]> {
  if (oceanEnv("SKIP_DEPENDENCY_AUDIT") === "1") {
    return [
      {
        code: "DEPENDENCY_AUDIT_SKIPPED",
        severity: "WARN",
        message: "dependency audit was not run because the caller skipped it",
        fixable: false,
      },
    ];
  }
  if (!(await exists(enginePath("pnpm-lock.yaml"))))
    return [
      {
        code: "DEPENDENCY_AUDIT_SKIPPED",
        severity: "WARN",
        message:
          "dependency audit was not run because metadata is not included in the installed package",
        fixable: false,
      },
    ];
  try {
    await execFile("pnpm", ["audit", "--audit-level", "high", "--json"], {
      cwd: enginePath(),
      timeout: 20_000,
    });
    return [
      {
        code: "DEPENDENCIES_CLEAN",
        severity: "OK",
        message: "no high-severity dependency advisories reported",
        fixable: false,
      },
    ];
  } catch {
    return [
      {
        code: "DEPENDENCY_AUDIT_FAILED",
        severity: "WARN",
        message:
          "dependency audit failed or reported high-severity advisories; run pnpm audit manually",
        fixable: false,
      },
    ];
  }
}

async function checkWorkspaceContracts(): Promise<Finding[]> {
  const checks = [
    ["PRIVACY_BOUNDARY", "node", ["scripts/scan-privacy.mjs", "."], repoPath],
    ["PACKAGE_BOUNDARY", "node", ["scripts/validate-package.mjs"], repoPath],
    [
      "TASK_RECORDS",
      "node",
      ["scripts/validate-tasks.mjs", workspaceTasksRoot()],
      enginePath,
    ],
  ] as const;
  const findings: Finding[] = [];
  for (const [code, command, args, basePath] of checks) {
    const script = args[0];
    if (!(await exists(basePath(script)))) {
      findings.push({
        code,
        severity: "OK",
        message: `${code.toLowerCase().replaceAll("_", " ")} not included in the installed package`,
        fixable: false,
      });
      continue;
    }
    try {
      await execFile(command, [...args], {
        cwd: basePath(),
        timeout: 20_000,
      });
      findings.push({
        code,
        severity: "OK",
        message: `${code.toLowerCase().replaceAll("_", " ")} passed`,
        fixable: false,
      });
    } catch {
      findings.push({
        code,
        severity: "WARN",
        message: `${code.toLowerCase().replaceAll("_", " ")} failed; inspect its dedicated check`,
        fixable: false,
      });
    }
  }
  return findings;
}

async function checkPermissions(): Promise<Finding[]> {
  if (process.platform === "win32")
    return [
      {
        code: "PERMISSIONS_SKIPPED",
        severity: "OK",
        message: "owner-only directory mode is not applicable on Windows",
        fixable: false,
      },
    ];
  const unsafe: string[] = [];
  for (const directory of await activeDirectories(oceanPath(SYSTEM_DIR))) {
    const mode = (await stat(directory)).mode & 0o777;
    if ((mode & 0o077) !== 0)
      unsafe.push(path.relative(oceanPath(), directory));
  }
  return unsafe.length
    ? [
        {
          code: "PRIVATE_PERMISSIONS",
          severity: "WARN",
          message: `system directories are not owner-only: ${unsafe.join(", ")}`,
          fixable: true,
        },
      ]
    : [
        {
          code: "PRIVATE_PERMISSIONS",
          severity: "OK",
          message: "active system directories are owner-only",
          fixable: false,
        },
      ];
}

// A project folder keeps reference material in docs/ and lessons in memory/; anything else at
// its root is a file a session put in the wrong place. Moving it is a judgment call, so repair
// only adds the missing standard folders.
async function checkProjectLayout(): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const manifest of await listProjectManifests()) {
    const relative = projectDir(manifest.id);
    const entries = await readdir(oceanPath(relative)).catch(
      (): string[] => [],
    );
    const missing = ["tasks", "memory", "docs", "MEMORY.md"].filter(
      (entry) => !entries.includes(entry),
    );
    const stray = entries.filter(
      (entry) =>
        !entry.startsWith(".") && !PROJECT_ROOT_ENTRIES.includes(entry),
    );
    if (missing.length)
      findings.push({
        code: "PROJECT_LAYOUT_MISSING",
        severity: "WARN",
        path: relative,
        message: `project '${manifest.id}' is missing ${missing.join(", ")}`,
        fixable: true,
      });
    if (stray.length)
      findings.push({
        code: "PROJECT_LAYOUT_STRAY",
        severity: "WARN",
        path: relative,
        message: `project '${manifest.id}' has ${stray.join(", ")} at its root; reference material belongs in docs/, lessons in memory/`,
        fixable: false,
      });
  }
  return findings.length
    ? findings
    : [
        {
          code: "PROJECT_LAYOUT_OK",
          severity: "OK",
          message: "every project folder follows the standard layout",
          fixable: false,
        },
      ];
}

// A Claude project registered by a conversation (T-307) has no repo path: the owner should see
// it once, then keep it (set `autoRegistered` to false in its project.json), rename or remove it.
async function checkClaudeProjects(): Promise<Finding[]> {
  const registered = (await listProjectManifests()).filter(
    (manifest) => manifest.autoRegistered && manifest.paths.length === 0,
  );
  return registered.length
    ? [
        {
          code: "PROJECT_AUTO_REGISTERED",
          severity: "WARN",
          message: `registered from Claude projects: ${registered.map((manifest) => manifest.id).join(", ")} — keep (set autoRegistered to false in project.json), rename or remove`,
          fixable: false,
        },
      ]
    : [];
}

// Project names that drifted apart (T-332): the count here, each warning and its fix in
// `ocean project doctor`.
async function checkProjectNames(): Promise<Finding[]> {
  const warnings = await projectDoctor().catch(() => null);
  if (!warnings)
    return [
      {
        code: "PROJECT_NAMES_UNCHECKED",
        severity: "WARN",
        message: "project names could not be checked",
        fixable: false,
      },
    ];
  return [
    warnings.length
      ? {
          code: "PROJECT_NAMES",
          severity: "WARN",
          message: `${warnings.length} project name warning(s) — run \`ocean project doctor\` for each fix`,
          fixable: false,
        }
      : {
          code: "PROJECT_NAMES_OK",
          severity: "OK",
          message: "every project name is linked and unified",
          fixable: false,
        },
  ];
}

// A project lives in its category folder (T-311): one still flat under 04-projects or waiting
// in uncategorized/ is reported until `ocean project move` files it, and one id in two category
// folders is an error, since only the first is read.
async function checkProjectCategories(): Promise<Finding[]> {
  const { manifests, errors } = await scanProjectManifests();
  const findings: Finding[] = errors
    .filter(({ error }) => error.includes("already used by another"))
    .map(({ file, error }) => ({
      code: "PROJECT_DUPLICATE_ID",
      severity: "FAIL",
      path: path.relative(oceanPath(), file).split(path.sep).join("/"),
      message: `${error}; merge or rename one of them`,
      fixable: false,
    }));
  for (const { id } of manifests) {
    const dir = projectDir(id);
    const [first, second] = path.posix.relative(PROJECTS_DIR, dir).split("/");
    const where =
      second === undefined ? "flat" : first === UNCATEGORIZED ? "new" : null;
    if (where)
      findings.push({
        code: where === "flat" ? "PROJECT_FLAT" : "PROJECT_UNCATEGORIZED",
        severity: "WARN",
        path: dir,
        message: `project '${id}' ${where === "flat" ? "sits flat in" : "has no category yet in"} ${dir}; file it with \`ocean project move ${id} <category>\``,
        fixable: false,
      });
  }
  return findings;
}

// The inbox is a waiting room, not a home (T-314): what sits there longer than a week was never
// sorted. Its own index and the clients' native memory staging are not items.
const INBOX_STALE_DAYS = 7;

async function checkInboxStale(now = Date.now()): Promise<Finding[]> {
  const inbox = oceanPath(INBOX_DIR);
  const cutoff = now - INBOX_STALE_DAYS * 24 * 60 * 60 * 1000;
  const byFolder = new Map<string, number>();
  for (const file of await markdownFiles(inbox)) {
    const [folder, ...rest] = path.relative(inbox, file).split(path.sep);
    if (!rest.length || folder === "native") continue;
    if ((await stat(file)).mtimeMs >= cutoff) continue;
    byFolder.set(folder, (byFolder.get(folder) ?? 0) + 1);
  }
  const total = [...byFolder.values()].reduce((sum, n) => sum + n, 0);
  return [
    total
      ? {
          code: "INBOX_STALE",
          severity: "WARN",
          path: INBOX_DIR,
          message: `${total} inbox item(s) older than ${INBOX_STALE_DAYS} days: ${[
            ...byFolder,
          ]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([folder, n]) => `${folder} ${n}`)
            .join(", ")}; sort them or archive them`,
          fixable: false,
        }
      : {
          code: "INBOX_FRESH",
          severity: "OK",
          path: INBOX_DIR,
          message: `nothing in the inbox is older than ${INBOX_STALE_DAYS} days`,
          fixable: false,
        },
  ];
}

// Every record carries frontmatter, and a record whose type has one home sits there (T-314,
// routing.json). Index files, templates, task folders and the inbox's machine areas are not
// records; neither are the owner's notes, which are his to shape.
const INDEX_FILE = /^[A-Z][A-Z0-9_-]*\.md$/;
const NOT_RECORDS = [
  /^00-inbox\/(?:candidates|native|brain-dump)\//,
  /^06-templates\//,
  /^02-personal\/notes\//,
  /^04-projects\/(?:.+\/)?tasks\//,
  // Indexes Ocean generates or appends to, not records: frontmatter there would be rewritten away.
  /^04-projects\/(?:backlog|registry)\.md$/,
  /^04-projects\/.+\/index\.md$/,
];

async function checkRecordShape(): Promise<Finding[]> {
  // Relative to the records prefix (flat: the root; nested: brain/), the form routing.json uses.
  const base = oceanPath(path.posix.dirname(INBOX_DIR));
  const missing = new Map<string, number>();
  const misplaced: string[] = [];
  for (const root of new Set([...BRAIN_RECORD_DIRS, PROJECTS_DIR]))
    for (const file of await markdownFiles(oceanPath(root))) {
      const relative = path.relative(base, file).split(path.sep).join("/");
      if (INDEX_FILE.test(path.basename(file))) continue;
      if (NOT_RECORDS.some((pattern) => pattern.test(relative))) continue;
      const text = await readFile(file, "utf8");
      if (!/^---\r?\n/.test(text)) {
        const area = relative.split("/")[0];
        missing.set(area, (missing.get(area) ?? 0) + 1);
        continue;
      }
      const head = text.split(/\r?\n---/, 1)[0];
      const type = /^type:\s*["']?([\w-]+)/m.exec(head)?.[1];
      if (type && !inTypeLocation(relative, type))
        misplaced.push(`${relative} (${type})`);
    }
  const total = [...missing.values()].reduce((sum, n) => sum + n, 0);
  const counts = [...missing]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([area, n]) => `${area} ${n}`)
    .join(", ");
  return [
    total
      ? {
          code: "FRONTMATTER_MISSING",
          severity: "WARN",
          message: `${total} record(s) without frontmatter: ${counts}`,
          fixable: false,
        }
      : {
          code: "FRONTMATTER_PRESENT",
          severity: "OK",
          message: "every record has frontmatter",
          fixable: false,
        },
    misplaced.length
      ? {
          code: "TYPE_LOCATION",
          severity: "WARN",
          message: `${misplaced.length} record(s) outside their type's folder (routing.json): ${misplaced.slice(0, 5).join("; ")}${misplaced.length > 5 ? "; …" : ""}`,
          fixable: false,
        }
      : {
          code: "TYPE_LOCATION_OK",
          severity: "OK",
          message: "every typed record sits in its type's folder",
          fixable: false,
        },
  ];
}

async function checkDuplicates(): Promise<Finding[]> {
  const seen = new Map<string, string>();
  const duplicates: string[] = [];
  for (const root of [...BRAIN_RECORD_DIRS, PROJECTS_DIR]) {
    for (const file of await markdownFiles(oceanPath(root))) {
      const hash = createHash("sha256")
        .update(await readFile(file))
        .digest("hex");
      const relative = path.relative(oceanPath(), file);
      const previous = seen.get(hash);
      if (previous) duplicates.push(`${previous} = ${relative}`);
      else seen.set(hash, relative);
    }
  }
  return duplicates.length
    ? [
        {
          code: "DUPLICATE_RECORDS",
          severity: "WARN",
          message: `identical active markdown files: ${duplicates.join("; ")}`,
          fixable: false,
        },
      ]
    : [
        {
          code: "DUPLICATES_NONE",
          severity: "OK",
          message: "no identical active personal/project markdown files",
          fixable: false,
        },
      ];
}

async function checkProfileAuthority(): Promise<Finding[]> {
  const root = oceanPath(SYSTEM_DIR, "profiles");
  if (!(await exists(root)))
    return [
      {
        code: "PROFILES_UNCHECKED",
        severity: "WARN",
        message: "profiles root is missing",
        fixable: false,
      },
    ];
  const entries = await listProfileEntries(root);
  const legacy = entries
    .filter((entry) => entry.format === "directory")
    .map((entry) => entry.name);
  const collisions = profileCollisions(entries);
  const findings: Finding[] = [];
  if (collisions.length)
    findings.push({
      code: "PROFILE_COLLISION",
      severity: "FAIL",
      message: `profiles exist in more than one form (keep one): ${collisions.join(", ")}`,
      fixable: false,
    });
  if (legacy.length)
    findings.push({
      code: "PROFILE_AUTHORITY_DRIFT",
      severity: "WARN",
      message: `legacy profile directories remain active: ${legacy.join(", ")}`,
      fixable: false,
    });
  return findings.length
    ? findings
    : [
        {
          code: "PROFILE_AUTHORITY_CANONICAL",
          severity: "OK",
          message:
            "profiles use canonical root-level Markdown or JSON authority",
          fixable: false,
        },
      ];
}

// Session fact capture (T-313) is asked once at `ocean client apply`; a machine that never
// answered (a non-interactive install) captures nothing until the owner chooses.
async function checkSessionFacts(): Promise<Finding[]> {
  let saved: boolean | null;
  try {
    saved = (await memorySettings()).sessionFacts;
  } catch (error) {
    return [
      {
        code: "MEMORY_SETTINGS_INVALID",
        severity: "WARN",
        message: error instanceof Error ? error.message : String(error),
        fixable: false,
      },
    ];
  }
  if (saved === null)
    return [
      {
        code: "SESSION_FACTS_UNSET",
        severity: "WARN",
        message:
          "automatic fact capture from sessions is off until you choose: ocean memory session-facts on|off",
        fixable: false,
      },
    ];
  return [
    {
      code: saved ? "SESSION_FACTS_ON" : "SESSION_FACTS_OFF",
      severity: "OK",
      message: saved
        ? "facts from finished and compacted sessions go to the review queue"
        : "automatic fact capture from sessions is off (owner's choice)",
      fixable: false,
    },
  ];
}

async function checkVersion(): Promise<Finding[]> {
  const packageFile = enginePath("package.json");
  if (!(await exists(packageFile)))
    return [
      {
        code: "VERSION_UNCHECKED",
        severity: "WARN",
        message: "package version file is missing",
        fixable: false,
      },
    ];
  const pkg = JSON.parse(await readFile(packageFile, "utf8")) as {
    version?: string;
  };
  return [
    {
      code: "PACKAGE_VERSION",
      severity: "OK",
      message: `installed package version ${pkg.version ?? "unknown"}`,
      fixable: false,
    },
  ];
}

async function checkGovernance(): Promise<Finding[]> {
  const core = oceanPath(CHARTER_DIR, "core.md");
  const policies = oceanPath(POLICIES_DIR);
  if (!(await exists(core)) || !(await exists(policies)))
    return [
      {
        code: "GOVERNANCE_MISSING",
        severity: "WARN",
        message: "canonical governance rules or policies are missing",
        fixable: false,
      },
    ];
  const source = await readFile(core, "utf8");
  const available = new Set(
    (await readdir(policies))
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3)),
  );
  const referenced = [...source.matchAll(/ocean policy ([a-z-]+)/g)]
    .map((match) => match[1])
    .filter((name) => name !== "list");
  const missing = [
    ...new Set(referenced.filter((name) => !available.has(name))),
  ];
  return missing.length
    ? [
        {
          code: "GOVERNANCE_DRIFT",
          severity: "WARN",
          message: `governance references missing policies: ${missing.join(", ")}`,
          fixable: false,
        },
      ]
    : [
        {
          code: "GOVERNANCE_ALIGNED",
          severity: "OK",
          message: "governance policy references resolve",
          fixable: false,
        },
      ];
}

// The remote (phone) MCP server loosens "nothing listens on the network" (docs/security.md), so
// the doctor says when it is on, when a token has lapsed, and when its files are not owner-only.
async function checkRemoteMcp(): Promise<Finding[]> {
  const findings: Finding[] = [];
  const config = await readRemoteConfig();
  const tokens = await readRemoteTokens();
  const now = Date.now();
  const expired = tokens.filter((token) => Date.parse(token.expiresAt) <= now);
  if (config.enabled)
    findings.push({
      code: "REMOTE_MCP_ON",
      severity: "WARN",
      message: `remote MCP is on (port ${config.port}, ${tokens.length - expired.length} valid token(s)): a holder of a token can read Ocean through your tunnel; \`ocean mcp remote off\` stops it`,
      fixable: false,
    });
  if (expired.length)
    findings.push({
      code: "REMOTE_TOKEN_EXPIRED",
      severity: "WARN",
      message: `${expired.length} remote MCP token(s) expired (${expired.map((token) => token.name).join(", ")}); \`ocean mcp remote token revoke <name>\` removes them`,
      fixable: false,
    });
  for (const file of [remoteConfigFile(), remoteTokensFile()]) {
    const mode = await stat(file).then(
      (entry) => entry.mode & 0o777,
      () => null,
    );
    if (mode !== null && process.platform !== "win32" && mode & 0o077)
      findings.push({
        code: "REMOTE_FILE_PERMISSIONS",
        severity: "FAIL",
        path: file,
        message: `remote MCP file is readable by other users (mode ${mode.toString(8)}); run chmod 600`,
        fixable: false,
      });
  }
  return findings;
}

async function scanWorkspace(
  wrapperManager: WrapperManagerPort,
): Promise<Finding[]> {
  return [
    ...(await checkStructure()),
    ...(await checkLinks()),
    ...(await checkMemory()),
    ...(await checkSessionFacts()),
    ...(await checkVersion()),
    ...(await checkGovernance()),
    ...(await checkWrappers(wrapperManager)),
    ...(await checkDependencies()),
    ...(await checkWorkspaceContracts()),
    ...(await checkPermissions()),
    ...(await checkDuplicates()),
    ...(await checkInboxStale()),
    ...(await checkRecordShape()),
    ...(await checkProjectLayout()),
    ...(await checkClaudeProjects()),
    ...(await checkProjectCategories()),
    ...(await checkProjectNames()),
    ...(await checkProfileAuthority()),
    ...(await checkRemoteMcp()),
  ];
}

export function hasFailures(findings: Finding[]): boolean {
  return findings.some((finding) => finding.severity === "FAIL");
}

export async function repairWorkspace(
  wrapperManager: WrapperManagerPort,
): Promise<{
  changes: string[];
  findings: Finding[];
}> {
  const before = await scanWorkspace(wrapperManager);
  const changes: string[] = [];
  if (before.some((finding) => finding.code === "INDEX_DRIFT")) {
    await syncMemoryIndexes(true);
    changes.push("synchronized memory and knowledge indexes");
  }
  if (
    before.some(
      (finding) => finding.code === "PRIVATE_PERMISSIONS" && finding.fixable,
    )
  ) {
    for (const directory of await activeDirectories(oceanPath(SYSTEM_DIR)))
      await chmod(directory, 0o700);
    changes.push("restricted active system directories to owner-only");
  }
  if (before.some((finding) => finding.code === "PROJECT_LAYOUT_MISSING")) {
    for (const manifest of await listProjectManifests()) {
      const created = await ensureProjectLayout(manifest.id);
      if (created.length)
        changes.push(`project '${manifest.id}': created ${created.join(", ")}`);
    }
  }
  await wrapperManager.syncProviderWrappers();
  changes.push("synchronized provider wrappers");
  const after = await scanWorkspace(wrapperManager);
  const reportDirectory = oceanPath(SYSTEM_DIR, "runtime", "reports");
  await mkdir(reportDirectory, { recursive: true });
  await writeFile(
    path.join(reportDirectory, "repair-report.json"),
    `${JSON.stringify({ changes, before, after }, null, 2)}\n`,
  );
  return { changes, findings: after };
}

export async function workspaceReport(
  wrapperManager: WrapperManagerPort,
): Promise<{
  findings: Finding[];
  generatedAt: string;
}> {
  return {
    findings: await scanWorkspace(wrapperManager),
    generatedAt: new Date().toISOString(),
  };
}
