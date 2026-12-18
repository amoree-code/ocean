import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  type ClaudeAccount,
  claudeAccounts,
} from "@ocean/core/shared/claude-accounts.js";
import { oceanPath, projectDir } from "@ocean/core/shared/paths.js";
import { readClaudeProjects } from "@ocean/core/shared/project-legacy.js";
import {
  canonicalPath,
  expandHome,
  listProjectManifests,
  type ProjectManifest,
  projectAliases,
  projectCategory,
  projectFormerPaths,
  projectLinkRecords,
} from "@ocean/core/shared/project-manifest.js";
import { normalizeName } from "@ocean/core/shared/project-names.js";

// `ocean project links` (T-367, P1): for each project, every place it is linked, derived now from
// project.json, source.json and the Claude project names Claude Desktop last showed. Read-only,
// no model, no network. A name is "seen" when Claude Desktop's last scan listed it; an alias that
// is no Claude project name at all (an old folder id) is reported as a plain alias, never stale.
type FolderLink = { path: string; exists: boolean };

// `account` is where the link was made (label as the owner named it, else the start of its id);
// absent for an old alias, which no account was recorded for. `here` says the link belongs to the
// account Claude Desktop is signed in to now; `seen` only means something there.
type ClaudeLink = {
  name: string;
  seen: boolean;
  account?: string;
  here?: boolean;
  unconfirmed?: boolean;
};

export type ProjectLinks = {
  id: string;
  category?: string;
  folders: FolderLink[];
  formerPaths: string[];
  claudeProjects: ClaudeLink[];
  otherAliases: string[];
  tracker?: { kind: string; where: string };
  code?: { kind: string; repo: string };
  stale: string[];
};

type SourceFile = {
  tracker?: { kind?: unknown; site?: unknown; board?: unknown };
  code?: { kind?: unknown; repo?: unknown };
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

async function readSource(id: string): Promise<SourceFile | null> {
  try {
    const parsed = JSON.parse(
      await readFile(oceanPath(projectDir(id), "source.json"), "utf8"),
    ) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as SourceFile) : null;
  } catch {
    return null;
  }
}

function safe<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

const accountName = (account: {
  label?: string;
  org?: string;
  id?: string;
}): string | undefined =>
  account.label ?? (account.id ? account.id.slice(0, 8) : undefined);

async function linksOf(
  manifest: ProjectManifest,
  claudeNames: Set<string>,
  scanned: boolean,
  active: ClaudeAccount | undefined,
): Promise<ProjectLinks> {
  const folders = manifest.paths.map((stored) => {
    const resolved = canonicalPath(stored);
    return { path: stored, exists: existsSync(expandHome(resolved)) };
  });
  const aliases = safe(() => projectAliases(manifest), [] as string[]);
  const records = projectLinkRecords(manifest);
  const recorded = new Set(records.map((record) => normalizeName(record.name)));
  const claudeProjects: ClaudeLink[] = [];
  const otherAliases: string[] = [];
  const stale: string[] = [];
  for (const record of records) {
    const label = record.account ? accountName(record.account) : undefined;
    const here =
      !record.account || !active
        ? undefined
        : record.account.org === active.org && record.account.id === active.id;
    const seen = claudeNames.has(normalizeName(record.name));
    claudeProjects.push({
      name: record.name,
      seen,
      ...(label ? { account: label } : {}),
      ...(here !== undefined ? { here } : {}),
      ...(record.unconfirmed ? { unconfirmed: true } : {}),
    });
    // The last scan lists the active account's projects only, so only a link made there can be
    // told gone; a copied link waits unconfirmed until a scan sees it.
    if (here && scanned && !seen && !record.unconfirmed)
      stale.push(`Claude project not in the last scan: ${record.name}`);
  }
  for (const alias of aliases) {
    if (recorded.has(normalizeName(alias))) continue;
    if (claudeNames.has(normalizeName(alias)))
      claudeProjects.push({ name: alias, seen: true });
    else otherAliases.push(alias);
  }
  const source = await readSource(manifest.id);
  const tracker = text(source?.tracker?.kind);
  const repo = text(source?.code?.repo);
  stale.unshift(
    ...folders
      .filter((folder) => !folder.exists)
      .map((folder) => `folder missing: ${folder.path}`),
  );
  // Only meaningful when Claude Desktop has been scanned at all.
  if (!scanned && (aliases.length || records.length))
    stale.push("Claude projects not scanned: open Claude Desktop once");
  return {
    id: manifest.id,
    category: safe(() => projectCategory(manifest), undefined),
    folders,
    formerPaths: safe(() => projectFormerPaths(manifest), [] as string[]),
    claudeProjects,
    otherAliases,
    tracker: tracker
      ? {
          kind: tracker,
          where:
            text(source?.tracker?.board) ?? text(source?.tracker?.site) ?? "",
        }
      : undefined,
    code: repo ? { kind: text(source?.code?.kind) ?? "git", repo } : undefined,
    stale,
  };
}

export async function projectLinks(
  only?: string,
  // The signed-in accounts; read from this machine when the caller does not pass them.
  accounts?: { active?: ClaudeAccount },
): Promise<ProjectLinks[]> {
  const active = (accounts ?? (await claudeAccounts())).active;
  const names = await readClaudeProjects();
  const claudeNames = new Set(names.map(normalizeName));
  const manifests = (await listProjectManifests())
    .filter((manifest) => !only || manifest.id === only)
    .sort((a, b) => a.id.localeCompare(b.id));
  return Promise.all(
    manifests.map((manifest) =>
      linksOf(manifest, claudeNames, names.length > 0, active),
    ),
  );
}

export function formatProjectLinks(rows: ProjectLinks[]): string {
  if (!rows.length) return "No projects.";
  return rows
    .map((row) => {
      const lines = [`${row.id}${row.category ? `  (${row.category})` : ""}`];
      for (const folder of row.folders)
        lines.push(
          `  folder   ${folder.path}${folder.exists ? "" : "  ✗ missing"}`,
        );
      if (!row.folders.length) lines.push("  folder   none");
      for (const former of row.formerPaths) lines.push(`  former   ${former}`);
      for (const claude of row.claudeProjects) {
        const where = claude.account
          ? `  [${claude.account}${claude.here === false ? ", other account" : ""}${claude.unconfirmed ? ", unconfirmed" : ""}]`
          : "";
        lines.push(`  claude   ${claude.name}${where}`);
      }
      if (!row.claudeProjects.length) lines.push("  claude   none");
      if (row.tracker)
        lines.push(
          `  tracker  ${row.tracker.kind}${row.tracker.where ? `  ${row.tracker.where}` : ""}`,
        );
      if (row.code) lines.push(`  repo     ${row.code.kind}  ${row.code.repo}`);
      if (row.otherAliases.length)
        lines.push(`  aliases  ${row.otherAliases.join(", ")}`);
      for (const note of row.stale) lines.push(`  ! ${note}`);
      return lines.join("\n");
    })
    .join("\n\n");
}
