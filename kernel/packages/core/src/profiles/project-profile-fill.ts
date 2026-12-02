import { resolveProfile } from "../domain/profiles/profile-resolution.js";
import { withProjectsLock } from "../shared/project-legacy.js";
import {
  expandHome,
  listProjectManifests,
  writeManifest,
} from "../shared/project-manifest.js";
import { projectSignals } from "../shared/repo-signals.js";
import { profileCatalog } from "./session-profile.js";

// A new project gets the profile its repository points at in `project.json` `profiles` (T-338
// P2), so its sessions start there without guessing again. Only a project that has no
// `profiles` yet, and only when the repository gives a real answer (two signals or more): base is what an absent
// list already means. The owner's edit is never replaced. Never throws: registering a project
// does not depend on the profiles being readable.
export async function fillProjectProfiles(
  projectId: string,
  repoPath: string,
): Promise<string[] | null> {
  try {
    const catalog = await profileCatalog();
    const resolution = resolveProfile({
      profiles: catalog.profiles,
      signals: await projectSignals(repoPath),
    });
    // One matching signal (`.github` → devops) is too thin to bind a project for good.
    if (
      resolution.primary === "base" ||
      resolution.confidence === "none" ||
      resolution.confidence === "low"
    )
      return null;
    return await withProjectsLock(async () => {
      const manifest = (await listProjectManifests()).find(
        (candidate) => candidate.id === projectId,
      );
      if (!manifest || manifest.profiles !== undefined) return null;
      const profiles = [resolution.primary];
      await writeManifest({ ...manifest, profiles });
      return profiles;
    });
  } catch {
    return null;
  }
}

// `ocean project register --profiles` (T-344 3a): the same fill, for every registered project
// that has no `profiles` yet, from the first of its paths. Returns what it bound, one line per
// project; a project the repository gives no answer for is left as it is.
export async function fillAllProjectProfiles(): Promise<
  { project: string; profiles: string[] }[]
> {
  const filled: { project: string; profiles: string[] }[] = [];
  for (const manifest of await listProjectManifests().catch(() => [])) {
    const first = manifest.paths?.[0];
    if (manifest.profiles !== undefined || !first) continue;
    const profiles = await fillProjectProfiles(manifest.id, expandHome(first));
    if (profiles) filled.push({ project: manifest.id, profiles });
  }
  return filled;
}
