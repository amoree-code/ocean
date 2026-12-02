import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { localDate } from "@ocean/core/shared/local-date.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";

// T-345 slice 5: the kill switch. One local file, `bridge/state/paused`. While it exists the
// decision engine queues every write, a resumed approval is not honoured, and no agent run
// starts. Pausing and resuming are the owner's acts (`POST /pause`, `POST /resume`); nothing
// in the engine lifts a pause on its own. A file, not a database row, so any process — a
// scheduler worker, the shim, the API — sees it the moment it is written.

export type PauseState = {
  paused: boolean;
  since: string | null;
  by: string | null;
  reason: string | null;
};

const RUNNING: PauseState = {
  paused: false,
  since: null,
  by: null,
  reason: null,
};

function pauseFile(): string {
  return oceanPath(SYSTEM_DIR, "state", "paused");
}

// Paused for this profile: the global switch, or a spend cap hit today (T-345 slice 6).
export function isPaused(profile?: string): boolean {
  if (existsSync(pauseFile())) return true;
  return profile !== undefined && profilePause(profile)?.status === "paused";
}

// A spend cap pauses one profile for the rest of that local day: the cap is per day, so the
// pause lapses on its own at midnight. Lifting it is the owner's act and holds for the day;
// the cap check does not pause the profile again that day.
export type ProfilePause = {
  profile: string;
  day: string;
  status: "paused" | "lifted";
  since: string;
  reason: string;
  spent: number;
  cap: number;
};

const profileFile = (profile: string) =>
  oceanPath(
    SYSTEM_DIR,
    "state",
    "paused-profiles",
    `p-${encodeURIComponent(profile)}.json`,
  );

function readProfilePause(profile: string): ProfilePause | null {
  try {
    const data = JSON.parse(
      readFileSync(profileFile(profile), "utf8"),
    ) as ProfilePause;
    return data.profile === profile ? data : null;
  } catch {
    return null;
  }
}

// Today's pause record for a profile, or null when none was made today.
export function profilePause(
  profile: string,
  now = Date.now(),
): ProfilePause | null {
  const found = readProfilePause(profile);
  return found && found.day === localDate(new Date(now)) ? found : null;
}

function writeProfile(record: ProfilePause): ProfilePause {
  mkdirSync(path.dirname(profileFile(record.profile)), { recursive: true });
  writeFileSync(profileFile(record.profile), JSON.stringify(record), {
    mode: 0o600,
  });
  return record;
}

// Pauses a profile for today. Nothing changes when it is already paused or the owner lifted it.
export function pauseProfile(
  profile: string,
  detail: { reason: string; spent: number; cap: number },
  now = Date.now(),
): { changed: boolean; state: ProfilePause } {
  const existing = profilePause(profile, now);
  if (existing) return { changed: false, state: existing };
  return {
    changed: true,
    state: writeProfile({
      profile,
      day: localDate(new Date(now)),
      status: "paused",
      since: new Date(now).toISOString(),
      ...detail,
    }),
  };
}

// The owner lets a capped profile run again for the rest of today.
export function liftProfile(
  profile: string,
  now = Date.now(),
): ProfilePause | null {
  const existing = profilePause(profile, now);
  if (!existing) return null;
  return writeProfile({ ...existing, status: "lifted" });
}

export function pauseState(): PauseState {
  if (!isPaused()) return RUNNING;
  try {
    const data = JSON.parse(
      readFileSync(pauseFile(), "utf8"),
    ) as Partial<PauseState>;
    return {
      paused: true,
      since: data.since ?? null,
      by: data.by ?? null,
      reason: data.reason ?? null,
    };
  } catch {
    // An unreadable file still pauses: failing closed is the point of a kill switch.
    return { ...RUNNING, paused: true };
  }
}

// Idempotent: pausing while paused keeps the original time, owner and reason.
export function pause(
  by: string,
  reason?: string,
  now = Date.now(),
): PauseState {
  if (isPaused()) return pauseState();
  const state: PauseState = {
    paused: true,
    since: new Date(now).toISOString(),
    by,
    reason: reason?.slice(0, 200) || null,
  };
  mkdirSync(path.dirname(pauseFile()), { recursive: true });
  writeFileSync(pauseFile(), JSON.stringify(state), { mode: 0o600 });
  return state;
}

export function resume(): PauseState {
  rmSync(pauseFile(), { force: true });
  return RUNNING;
}

export class OceanPausedError extends Error {
  constructor(profile?: string) {
    super(
      profile && !existsSync(pauseFile())
        ? `Profile ${profile} is paused: its spend cap was hit today (lift it with POST /caps/${encodeURIComponent(profile)}/lift)`
        : "Ocean is paused: resume it (POST /resume) before starting a run",
    );
    this.name = "OceanPausedError";
  }
}

export function assertNotPaused(profile?: string): void {
  if (isPaused(profile)) throw new OceanPausedError(profile);
}
