import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { PROJECT_CATEGORY_FOLDERS } from "@ocean/core/domain/context/project-id.js";
import {
  type Skill,
  type SkillIndexEntry,
  type SkillMetadata,
  skillMetadataSchema,
} from "@ocean/core/domain/skills/skill.js";
import { validateSkill } from "@ocean/core/domain/skills/skill-validator.js";
import {
  enginePath,
  oceanPath,
  oceanRoot,
  PROJECTS_DIR,
  SYSTEM_DIR,
} from "@ocean/core/shared/paths.js";
import { frontmatterField } from "../../application/integrations/skill-router.js";

type ResolvedSkill = { metadata: SkillMetadata; file: string };

const catalogPath = enginePath("skills", "index.json");

export async function listSkills(): Promise<SkillMetadata[]> {
  return readCatalog(catalogPath);
}

export async function loadSkill(name: string): Promise<Skill> {
  const { metadata, file } =
    (await findSkillFile(name, [enginePath("skills")])) ?? notFound(name);
  return validateSkill({
    ...metadata,
    instructions: await readFile(file, "utf8"),
  });
}

// Resolves profile skills to catalog metadata plus their SKILL.md path, in order and
// deduplicated, without returning any body. The description comes from index.json, or from the
// SKILL.md frontmatter for a skill in the hub.
export async function loadSkillIndex(
  names: string[],
  cwd = oceanRoot(),
): Promise<SkillIndexEntry[]> {
  const roots = skillRoots(cwd);
  const entries: SkillIndexEntry[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    const { metadata, file } =
      (await findSkillFile(name, roots)) ??
      (await findHubSkill(name)) ??
      notFound(name);
    entries.push({ ...metadata, path: file });
  }
  return entries;
}

function skillRoots(cwd: string): string[] {
  return [
    enginePath("skills"),
    oceanPath(SYSTEM_DIR, "integrations", "claude-code", "skills"),
    projectSkillRoot(cwd),
  ].filter(Boolean) as string[];
}

// The first root whose index.json lists the skill and whose SKILL.md exists wins.
async function findSkillFile(
  name: string,
  roots: string[],
): Promise<ResolvedSkill | null> {
  for (const root of roots) {
    const catalog = path.join(root, "index.json");
    try {
      const metadata = (await readCatalog(catalog)).find(
        (skill) => skill.name === name,
      );
      if (!metadata) continue;
      const file = path.join(root, metadata.category, name, "SKILL.md");
      await stat(file);
      return { metadata, file };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
  }
  return null;
}

// The skill hub (`bridge/skills/<name>/SKILL.md`), where `ocean adopt` and the marketplace
// install skills. It has no index.json; a profile lists a hub skill by its folder name.
async function findHubSkill(name: string): Promise<ResolvedSkill | null> {
  // One folder name, never a path out of the hub.
  if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) return null;
  const file = oceanPath(SYSTEM_DIR, "skills", name, "SKILL.md");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return {
    metadata: {
      name,
      description: frontmatterField(text, "description") || name,
      version: frontmatterField(text, "version") || "0.0.0",
      category: "personal",
    },
    file,
  };
}

function notFound(name: string): never {
  throw new Error(`Skill not found: ${name}`);
}

async function readCatalog(file: string): Promise<SkillMetadata[]> {
  try {
    return skillMetadataSchema
      .array()
      .parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function projectSkillRoot(cwd: string): string | null {
  const projectsRoot = path.resolve(oceanPath(PROJECTS_DIR));
  const relative = path.relative(projectsRoot, path.resolve(cwd));
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    return null;
  const parts = relative.split(path.sep);
  const grouped = PROJECT_CATEGORY_FOLDERS.includes(parts[0] ?? "");
  const projectParts = grouped ? parts.slice(0, 2) : parts.slice(0, 1);
  return path.join(projectsRoot, ...projectParts, "skills");
}
