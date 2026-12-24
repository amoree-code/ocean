import { spawn } from "node:child_process";
import { listProfileNames } from "@ocean/core/profiles/profile-files.js";
import { loadProfile } from "@ocean/core/profiles/profile-loader.js";
import { nightWindowOpen } from "@ocean/work/tasks/night-dispatch.js";

// How often the service looks for night work, and renews this.
export const NIGHT_MS = 10 * 60 * 1000;
// A minute longer than the tick, so the next assertion starts before this one ends.
const HOLD_SECONDS = NIGHT_MS / 1000 + 60;

type Start = (command: string, args: string[]) => void;

const startDetached: Start = (command, args) => {
  spawn(command, args, { stdio: "ignore" })
    .on("error", () => {})
    .unref();
};

// Keeps the Mac awake while the night window of a profile with `autonomy: dispatch` is open.
// `-s` counts only on AC power, so on battery the Mac sleeps as usual; the display may still turn
// off. `-t` and `-w` end it on their own when it is not renewed or the service stops. It cannot
// wake a Mac that is already asleep, nor hold one whose lid is closed with no external display.
// Returns whether it asked macOS to stay awake.
export async function keepAwakeAtNight(
  options: { platform?: NodeJS.Platform; now?: Date; start?: Start } = {},
): Promise<boolean> {
  if ((options.platform ?? process.platform) !== "darwin") return false;
  const now = options.now ?? new Date();
  for (const name of await listProfileNames()) {
    // A profile that does not load cannot run a task either.
    const profile = await loadProfile(name).catch(() => null);
    if (!profile || !nightWindowOpen(name, profile, now)) continue;
    (options.start ?? startDetached)("/usr/bin/caffeinate", [
      "-s",
      "-t",
      String(HOLD_SECONDS),
      "-w",
      String(process.pid),
    ]);
    return true;
  }
  return false;
}
