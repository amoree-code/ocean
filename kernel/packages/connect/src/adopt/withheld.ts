import { listedInProfiles } from "@ocean/core/profiles/profile-scope.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { readLock } from "../install/lock.js";

// An adopted skill reaches a client only when some profile lists it (T-368): the skill hub copies
// every hub skill to every client, so an adopted one that no profile names is held back from that
// sync. Returns the hub folder names to leave out. A lock that cannot be read withholds nothing:
// a session-start sync must not fail because of it.
export async function withheldAdoptedSkills(): Promise<Set<string>> {
  let adopted: string[] = [];
  try {
    const lock = await readLock(
      oceanPath(SYSTEM_DIR, "installed", "ocean.lock"),
    );
    adopted = Object.values(lock.installed)
      .filter(
        (entry) =>
          entry.origin === "adopted" && entry.manifest.kind === "skill",
      )
      .map(
        (entry) => (entry.manifest.spec as { directory?: unknown })?.directory,
      )
      .filter(
        (directory): directory is string => typeof directory === "string",
      );
  } catch {
    return new Set();
  }
  if (!adopted.length) return new Set();
  const listed = await listedInProfiles("skills");
  return new Set(adopted.filter((directory) => !listed.has(directory)));
}
