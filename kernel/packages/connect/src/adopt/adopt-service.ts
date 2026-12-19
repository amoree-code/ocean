import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicWrite } from "@ocean/core/shared/fs-utils.js";
import {
  KNOWLEDGE_DIR,
  oceanPath,
  SYSTEM_DIR,
} from "@ocean/core/shared/paths.js";
import {
  type Detection,
  detectSlot,
  type RepoFacts,
  readFacts,
  walkRepo,
} from "./detect-slot.js";
import { parseGithubUrl, type RepoRef } from "./github-url.js";
import { renderRepoNote } from "./repo-note.js";
import {
  type ClonePolicy,
  defaultClonePolicy,
  safeClone,
} from "./safe-clone.js";

export type AdoptOptions = {
  url: string;
  // Clone and look, but write nothing under the workspace.
  dryRun?: boolean;
  // Tests only: clone from somewhere else (a local fixture) under another transport. The
  // identity (owner, repo, folder names) still comes from `url`.
  source?: { cloneUrl: string; policy: ClonePolicy };
  now?: Date;
};

export type AdoptResult = {
  repo: string;
  sha: string;
  slot: Detection["slot"];
  confidence: Detection["confidence"];
  evidence: string[];
  also: Detection["also"];
  license: string;
  risks: string[];
  commands: string[];
  clonePath: string;
  notePath: string;
  dryRun: boolean;
};

const MAX_BYTES = 500 * 1024 * 1024;

export const adoptedDir = (ref: RepoRef) =>
  oceanPath(SYSTEM_DIR, "adopted", ref.slug);
export const repoNotePath = (ref: RepoRef) =>
  oceanPath(KNOWLEDGE_DIR, "repos", `${ref.slug}.md`);

// Fetch and understand: a shallow clone (no script runs), a slot, and a knowledge note. It does
// not install or register anything; that is the next step of the marketplace.
export async function adoptRepo(options: AdoptOptions): Promise<AdoptResult> {
  const ref = parseGithubUrl(options.url);
  const destination = adoptedDir(ref);
  const notePath = repoNotePath(ref);
  const dryRun = options.dryRun === true;
  if (!dryRun && existsSync(destination))
    throw new Error(
      `${ref.owner}/${ref.repo} is already adopted at ${destination}. Updating an adopted repository is not built yet; remove that folder to adopt it again.`,
    );
  const staging = dryRun
    ? await mkdtemp(path.join(os.tmpdir(), "ocean-adopt-"))
    : await (async () => {
        const parent = path.dirname(destination);
        await mkdir(parent, { recursive: true });
        return mkdtemp(path.join(parent, ".adopting-"));
      })();
  const cloneDir = path.join(staging, "repo");
  try {
    const { sha } = await safeClone(
      options.source?.cloneUrl ?? ref.cloneUrl,
      cloneDir,
      options.source?.policy ?? defaultClonePolicy,
    );
    const walk = walkRepo(cloneDir);
    if (walk.bytes > MAX_BYTES)
      throw new Error(
        `the repository is ${(walk.bytes / 1024 / 1024).toFixed(0)} MB, over the ${MAX_BYTES / 1024 / 1024} MB limit; nothing was kept`,
      );
    const facts: RepoFacts = readFacts(cloneDir, walk);
    const detection = detectSlot(cloneDir, facts, walk);
    if (!dryRun) {
      await rename(cloneDir, destination);
      const date = (options.now ?? new Date()).toISOString().slice(0, 10);
      await mkdir(path.dirname(notePath), { recursive: true });
      await atomicWrite(
        notePath,
        renderRepoNote({
          ref,
          sha,
          detection,
          facts,
          date,
          clonePath: destination,
        }),
      );
    }
    return {
      repo: `${ref.owner}/${ref.repo}`,
      sha,
      slot: detection.slot,
      confidence: detection.confidence,
      evidence: detection.evidence,
      also: detection.also,
      license: facts.license ?? "unknown",
      risks: facts.risks,
      commands: facts.commands,
      clonePath: destination,
      notePath,
      dryRun,
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
