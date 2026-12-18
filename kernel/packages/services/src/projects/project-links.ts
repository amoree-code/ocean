import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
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
} from "@ocean/core/shared/project-manifest.js";
import { normalizeName } from "@ocean/core/shared/project-names.js";

// `ocean project links` (T-367, P1): for each project, every place it is linked, derived now from
// project.json, source.json and the Claude project names Claude Desktop last showed. Read-only,
// no model, no network. A name is "seen" when Claude Desktop's last scan listed it; an alias that
// is no Claude project name at all (an old folder id) is reported as a plain alias, never stale.
export type FolderLink = { path: string; exists: boolean };

export type ClaudeLink = { name: string; seen: boolean };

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

async function linksOf(
  manifest: ProjectManifest,
  claudeNames: Set<string>,
  scanned: boolean,
): Promise<ProjectLinks> {
  const folders = manifest.paths.map((stored) => {
    const resolved = canonicalPath(stored);
    return { path: stored, exists: existsSync(expandHome(resolved)) };
  });
  const aliases = safe(() => projectAliases(manifest), [] as string[]);
  const claudeProjects: ClaudeLink[] = [];
  const otherAliases: string[] = [];
  for (const alias of aliases) {
    if (claudeNames.has(normalizeName(alias)))
      claudeProjects.push({ name: alias, seen: true });
    else otherAliases.push(alias);
  }
  const source = await readSource(manifest.id);
  const tracker = text(source?.tracker?.kind);
  const repo = text(source?.code?.repo);
  const stale = folders
    .filter((folder) => !folder.exists)
    .map((folder) => `folder missing: ${folder.path}`);
  // Only meaningful when Claude Desktop has been scanned at all.
  if (!scanned && aliases.length)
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

export async function projectLinks(only?: string): Promise<ProjectLinks[]> {
  const names = await readClaudeProjects();
  const claudeNames = new Set(names.map(normalizeName));
  const manifests = (await listProjectManifests())
    .filter((manifest) => !only || manifest.id === only)
    .sort((a, b) => a.id.localeCompare(b.id));
  return Promise.all(
    manifests.map((manifest) =>
      linksOf(manifest, claudeNames, names.length > 0),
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
      for (const claude of row.claudeProjects)
        lines.push(`  claude   ${claude.name}`);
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
