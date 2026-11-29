import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";

// Failure handling for session fact capture. A model call that fails must not be retried
// forever: Desktop capture runs every quarter hour and on every change of the app's store, and
// the turns of a failed call are handed back, so without a limit the same conversation is
// re-sent for as long as the failure lasts. Two limits, both holding ids, times and counts only:
//
//  - per stretch of a conversation: three tries, spaced one hour, six hours, a day apart, then
//    it is parked until the conversation gets a new message (a new `key`);
//  - for the whole provider: a sign-in failure pauses every call for half an hour, so a logged
//    out client costs one failed call per pause, not one per conversation per run.

export type FailureReason =
  | "auth"
  | "timeout"
  | "exit"
  | "no-answer"
  | "bad-answer";

export const BACKOFF_MS = [60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000];
export const MAX_FAILURES = BACKOFF_MS.length;
export const PAUSE_MS = 30 * 60_000;

export type RetryState = {
  failures: number;
  // When the next try is allowed (ISO).
  nextAt: string;
  reason: FailureReason;
  // The newest message the failures were about; a newer one starts again from zero.
  key: string;
};

export type RetryGate = "go" | "wait" | "parked";

export function retryGate(
  retry: RetryState | undefined,
  key: string,
  now: number,
): RetryGate {
  if (!retry || retry.key !== key) return "go";
  if (retry.failures >= MAX_FAILURES) return "parked";
  return now < Date.parse(retry.nextAt) ? "wait" : "go";
}

export function bumpRetry(
  prev: RetryState | undefined,
  key: string,
  reason: FailureReason,
  now: number,
): RetryState {
  const failures = prev && prev.key === key ? prev.failures + 1 : 1;
  const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1];
  return {
    failures,
    nextAt: new Date(now + wait).toISOString(),
    reason,
    key,
  };
}

export type ExtractionPause = { until: string; reason: FailureReason };

export function extractionPauseFile(): string {
  return oceanPath(SYSTEM_DIR, "state", "memory", "extraction-pause.json");
}

// The active pause, or null when there is none or it has run out.
export async function readExtractionPause(
  now = Date.now(),
): Promise<ExtractionPause | null> {
  try {
    const parsed = JSON.parse(await readFile(extractionPauseFile(), "utf8"));
    if (
      typeof parsed?.until === "string" &&
      typeof parsed?.reason === "string" &&
      Date.parse(parsed.until) > now
    )
      return parsed as ExtractionPause;
  } catch {
    // no pause file, or unreadable: no pause
  }
  return null;
}

export async function setExtractionPause(
  reason: FailureReason,
  now = Date.now(),
): Promise<ExtractionPause> {
  const pause: ExtractionPause = {
    until: new Date(now + PAUSE_MS).toISOString(),
    reason,
  };
  const file = extractionPauseFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, `${JSON.stringify(pause)}\n`, { mode: 0o600 });
  return pause;
}

export async function clearExtractionPause(): Promise<void> {
  await rm(extractionPauseFile(), { force: true });
}
