import { readFile, rename, writeFile } from "node:fs/promises";
import { isQuiet } from "@ocean/core/domain/notify/notify.js";
import {
  MIN_NIGHT_TOKENS,
  type Profile,
} from "@ocean/core/domain/profiles/profile.js";
import { localDate } from "@ocean/core/shared/local-date.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { withProcessLock } from "@ocean/core/shared/process-lock.js";
import { isPaused } from "../runs/decision/pause.js";
import {
  type AgentRun,
  type DispatchResult,
  dispatchOnce,
  listReadyTasks,
} from "./dispatch-task.js";

// The night loop (v4 track 2): `dispatchOnce` for each task the owner already marked ready, one
// after the other, while its profile allows it. The profile's `autonomy: dispatch` is the
// permission, its window says when a task may start, and its night budget is shared by all of that
// night's tasks. Like one dispatch it only commits to a local branch: every result waits for
// `ocean tasks dispatch approve`.

type NightProfile = Pick<Profile, "autonomy" | "nightBudget" | "nightWindow">;

export type NightTask = {
  id: string;
  profile: string;
  // Why it does not run now; absent when it may.
  held?: string;
  result?: DispatchResult;
};

// The night a moment belongs to, named by the day its window opened: 02:00 in a 22:00-06:00
// window is still the night of the day before.
export function nightOf(now: Date, window: string): string {
  const [start, end] = window.split("-");
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  if (start < end || clock >= start) return localDate(now);
  return localDate(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1),
  );
}

// Whether a night task of this profile may start now, its budget aside: a running task is charged
// its full allowance, so the budget reads as spent while work is still going on.
export function nightWindowOpen(
  name: string,
  { autonomy, nightWindow }: NightProfile,
  now: Date,
): boolean {
  if (autonomy !== "dispatch" || !nightWindow || isPaused(name)) return false;
  const [start, end] = nightWindow.split("-");
  return isQuiet(now, { start, end });
}

type Spend = Record<string, { night: string; tokens: number }>;
const stateFile = () => oceanPath(SYSTEM_DIR, "state", "night-dispatch.json");
const lockFile = () => oceanPath(SYSTEM_DIR, "state", "night-dispatch.lock");

// A spend file that cannot be read is an error: taking it as zero would hand out a new budget.
async function readSpend(): Promise<Spend> {
  try {
    return JSON.parse(await readFile(stateFile(), "utf8")) as Spend;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(
      `The night budget record cannot be read (${stateFile()}); nothing was started`,
    );
  }
}

async function addSpend(
  profile: string,
  night: string,
  tokens: number,
): Promise<void> {
  const spend = await readSpend();
  const before = spend[profile]?.night === night ? spend[profile].tokens : 0;
  spend[profile] = { night, tokens: before + tokens };
  const temporary = `${stateFile()}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(spend, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temporary, stateFile());
}

export class NightBusyError extends Error {}

// One loop at a time, so two cannot spend the same budget.
const withLock = <T>(work: () => Promise<T>): Promise<T> =>
  withProcessLock(
    lockFile(),
    () =>
      new NightBusyError(`A night dispatch is already running (${lockFile()})`),
    work,
  );

export async function dispatchNight(
  input: Omit<Parameters<typeof dispatchOnce>[0], "only" | "maxTokens"> & {
    loadProfile: (name: string) => Promise<NightProfile>;
    // Without it nothing starts: the answer says what would run and what is held, and why.
    yes?: boolean;
    now?: () => Date;
  },
): Promise<NightTask[]> {
  const { loadProfile, yes, now = () => new Date(), ...dispatch } = input;
  const reviewer = input.reviewer ?? "reviewer";

  // Read again before every task: the window closes, a pause lands and the budget goes down
  // while the loop runs.
  const check = async (
    profile: string,
  ): Promise<{ held: string } | { night: string; left: number }> => {
    let settings: NightProfile;
    try {
      settings = await loadProfile(profile);
    } catch (error) {
      return { held: error instanceof Error ? error.message : String(error) };
    }
    const { autonomy = "off", nightBudget, nightWindow } = settings;
    if (autonomy !== "dispatch" || !nightBudget || !nightWindow)
      return { held: `${profile} has autonomy ${autonomy}` };
    if (isPaused()) return { held: "Ocean is paused" };
    for (const name of [profile, reviewer])
      if (isPaused(name)) return { held: `${name} is paused today` };
    const at = now();
    const [start, end] = nightWindow.split("-");
    if (!isQuiet(at, { start, end }))
      return { held: `outside the night window ${nightWindow}` };
    const night = nightOf(at, nightWindow);
    const spent = (await readSpend())[profile];
    const left = nightBudget - (spent?.night === night ? spent.tokens : 0);
    if (left < MIN_NIGHT_TOKENS)
      return {
        held: `${Math.max(0, left)} of ${nightBudget} night tokens left, a task needs ${MIN_NIGHT_TOKENS}`,
      };
    return { night, left };
  };

  const pass = async (): Promise<NightTask[]> => {
    const tasks: NightTask[] = [];
    for (const { id, assignee: profile } of await listReadyTasks(
      input.tasksRoot,
    )) {
      const allowed = await check(profile);
      if ("held" in allowed) {
        tasks.push({ id, profile, held: allowed.held });
        continue;
      }
      if (!yes) {
        tasks.push({ id, profile });
        continue;
      }
      const run: AgentRun = async (request) => {
        // Counted as all it was allowed before it starts and corrected after, so a run that
        // breaks, or whose process is killed, never leaves its spend unrecorded.
        await addSpend(profile, allowed.night, request.maxTokens);
        const done = await input.run(request);
        await addSpend(profile, allowed.night, done.tokens - request.maxTokens);
        return done;
      };
      try {
        const result = await dispatchOnce({
          ...dispatch,
          run,
          only: id,
          maxTokens: allowed.left,
        });
        tasks.push({ id, profile, result });
      } catch (error) {
        // Refused before it started (wrong role, already claimed): the next task still runs.
        tasks.push({
          id,
          profile,
          held: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return tasks;
  };
  return yes ? withLock(pass) : pass();
}
