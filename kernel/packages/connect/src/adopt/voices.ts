import { parseVoiceSpec, type VoiceSpec } from "../adapters/voice-adapter.js";
import { marketplacePaths } from "../install/default-marketplace.js";
import { readLock } from "../install/lock.js";

export type InstalledVoice = VoiceSpec & { name: string; repo: string };

// The voices the owner approved. Each spec is checked again on the way out: a lock edited by hand
// must not send speech off this Mac.
export async function installedVoices(): Promise<InstalledVoice[]> {
  const lock = await readLock(marketplacePaths().lock);
  return Object.entries(lock.installed).flatMap(([name, entry]) => {
    if (entry.manifest.kind !== "voice") return [];
    try {
      return [
        {
          name,
          repo: entry.adoptedFrom?.repo ?? "",
          ...parseVoiceSpec(entry.manifest.spec),
        },
      ];
    } catch {
      return [];
    }
  });
}
