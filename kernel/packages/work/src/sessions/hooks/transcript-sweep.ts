import { mkdir, open, readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  bumpRetry,
  type RetryState,
  retryGate,
} from "@ocean/brain/memory/extraction-retry.js";
import { sessionFactsEnabled } from "@ocean/brain/memory/memory-audit.js";
import type { SessionStoreFactory } from "@ocean/core/domain/ports/session-store-port.js";
import { atomicWrite, safeJsonParse } from "@ocean/core/shared/fs-utils.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import type { SessionEndClient } from "./session-end-hook.js";
import { type FactsCompleter, runSessionFacts } from "./session-facts-hook.js";

// Capture that depends on no hook. Claude Code and Codex keep every conversation in a file; an
// hourly run reads the ones that have gone quiet and still hold unread turns, with the same
// cursor the hooks use, so a turn is read once whoever gets to it first. Hooks make capture
// quick; this makes it certain: in December 2026 a renamed folder silenced the SessionEnd hook
// for a month and nobody was told. The state holds paths, sizes, times and counts, never text.

const QUIET_MS = 10 * 60_000;
// Conversations per run, so a backlog is worked off over hours instead of in one long burst.
const MAX_PER_RUN = 25;
const HEAD_BYTES = 256 * 1024;
// Capture is late when unread conversations have waited this long, or no run was recorded.
const LATE_MS = 60 * 60_000;
export const STALE_RUN_MS = 3 * 60 * 60_000;
const ALARM_AFTER_MS = 24 * 60 * 60_000;

type FileState = { size: number; retry?: RetryState };

export type SweepRun = {
  at: string;
  // Conversations found, read now, still being written, and left unread for a later run.
  found: number;
  read: number;
  open: number;
  unread: number;
  // Since when conversations have been waiting because reading them fails, and why.
  failingSince?: string;
  reason?: string;
};

type SweepState = {
  files: Record<string, FileState>;
  last?: SweepRun;
  alertedAt?: string;
};

function sweepStateFile(): string {
  return oceanPath(
    SYSTEM_DIR,
    "state",
    "memory",
    "transcripts",
    "capture.json",
  );
}

async function readState(): Promise<SweepState> {
  try {
    const state = JSON.parse(await readFile(sweepStateFile(), "utf8"));
    if (state && typeof state.files === "object" && state.files) return state;
  } catch {
    // no state yet, or unreadable: the session cursors still keep a turn from being read twice
  }
  return { files: {} };
}

async function writeState(state: SweepState): Promise<void> {
  await mkdir(path.dirname(sweepStateFile()), { recursive: true, mode: 0o700 });
  await atomicWrite(
    sweepStateFile(),
    `${JSON.stringify(state, null, 2)}\n`,
    0o600,
  );
}

type Transcript = {
  file: string;
  client: SessionEndClient;
  sessionId: string;
  size: number;
  changed: number;
};

const names = (dir: string) => readdir(dir).catch(() => [] as string[]);

// Claude Code: projects/<folder>/<session>.jsonl (its subagents' files sit deeper and are not
// the user's words). Codex: sessions/<year>/<month>/<day>/rollout-<time>-<session>.jsonl.
async function findTranscripts(home = os.homedir()): Promise<Transcript[]> {
  const candidates: Omit<Transcript, "size" | "changed">[] = [];
  const claude = path.join(home, ".claude", "projects");
  for (const folder of await names(claude))
    for (const name of await names(path.join(claude, folder)))
      if (name.endsWith(".jsonl"))
        candidates.push({
          file: path.join(claude, folder, name),
          client: "claude",
          sessionId: name.slice(0, -".jsonl".length),
        });
  const codex = path.join(home, ".codex", "sessions");
  for (const name of await readdir(codex, { recursive: true }).catch(
    () => [] as string[],
  )) {
    const id =
      /rollout-.*-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/;
    const sessionId = id.exec(name)?.[1];
    if (sessionId)
      candidates.push({
        file: path.join(codex, name),
        client: "codex",
        sessionId,
      });
  }
  const found: Transcript[] = [];
  for (const candidate of candidates) {
    const info = await stat(candidate.file).catch(() => null);
    if (info?.isFile())
      found.push({ ...candidate, size: info.size, changed: info.mtimeMs });
  }
  return found.sort((a, b) => a.changed - b.changed);
}

// The working folder a transcript names, and whether a script ran it: Claude Code stamps the
// entry point on each line, `sdk-…` for a headless run (`claude -p`, the SDK).
async function transcriptOrigin(
  file: string,
): Promise<{ cwd?: string; headless: boolean }> {
  const buffer = Buffer.alloc(HEAD_BYTES);
  const handle = await open(file, "r");
  let length = 0;
  try {
    length = (await handle.read(buffer, 0, HEAD_BYTES, 0)).bytesRead;
  } finally {
    await handle.close();
  }
  let cwd: string | undefined;
  let headless = false;
  for (const line of buffer.toString("utf8", 0, length).split("\n")) {
    const record = safeJsonParse(line);
    const payload = record?.payload as { cwd?: unknown } | undefined;
    const named = record?.cwd ?? payload?.cwd;
    if (!cwd && typeof named === "string") cwd = named;
    if (typeof record?.entrypoint === "string")
      headless ||= record.entrypoint.startsWith("sdk");
  }
  return { ...(cwd ? { cwd } : {}), headless };
}

export async function sweepTranscripts(options: {
  openStore: SessionStoreFactory;
  completer: FactsCompleter;
  enabled?: () => Promise<boolean>;
  home?: string;
  now?: Date;
  limit?: number;
}): Promise<SweepRun | null> {
  if (!(await (options.enabled ?? sessionFactsEnabled)())) return null;
  const now = (options.now ?? new Date()).getTime();
  const state = await readState();
  const transcripts = await findTranscripts(options.home);
  const files: Record<string, FileState> = {};
  const run: SweepRun = {
    at: new Date(now).toISOString(),
    found: transcripts.length,
    read: 0,
    open: 0,
    unread: 0,
  };
  let failed: string | undefined;
  let stopped = false;
  for (const transcript of transcripts) {
    const { file, client, sessionId, size } = transcript;
    const known = state.files[file];
    if (known) files[file] = known;
    if (known?.size === size) continue;
    if (now - transcript.changed < QUIET_MS) {
      run.open++;
      continue;
    }
    const key = String(size);
    const gate = retryGate(known?.retry, key, now);
    if (
      stopped ||
      gate !== "go" ||
      run.read >= (options.limit ?? MAX_PER_RUN)
    ) {
      run.unread++;
      // One conversation parked after its last try is counted, not alarmed about for ever.
      if (gate === "wait") failed ??= known?.retry?.reason;
      continue;
    }
    const origin = await transcriptOrigin(file).catch(() => null);
    if (!origin) continue;
    if (origin.headless) {
      files[file] = { size };
      continue;
    }
    const facts = await runSessionFacts(
      { session_id: sessionId, transcript_path: file, cwd: origin.cwd },
      options.openStore,
      client,
      options.completer,
      { enabled: async () => true, digest: true },
    ).catch(() => ({ status: "failed" as const, reason: "exit" as const }));
    if (facts.status === "busy") run.unread++;
    else if (facts.status === "no-provider") {
      run.unread++;
      failed ??= "no-provider";
      stopped = true;
    } else if (facts.status === "failed") {
      const paused = "paused" in facts && facts.paused;
      const reason = facts.reason ?? "no-answer";
      run.unread++;
      failed ??= reason;
      // A signed-out client fails for every conversation; none of them is to blame.
      if (paused || reason === "auth") stopped = true;
      else
        files[file] = {
          size: known?.size ?? 0,
          retry: bumpRetry(known?.retry, key, reason, now),
        };
    } else {
      files[file] = { size };
      if (facts.status === "done") run.read++;
    }
    // Kept after each one: a run cut short does not read the finished ones' files again.
    await writeState({ ...state, files: { ...state.files, ...files } });
  }
  if (failed) {
    run.failingSince = state.last?.failingSince ?? run.at;
    run.reason = failed;
  }
  await writeState({
    files,
    last: run,
    ...(failed && state.alertedAt ? { alertedAt: state.alertedAt } : {}),
  });
  return run;
}

export async function lastSweep(): Promise<SweepRun | null> {
  return (await readState()).last ?? null;
}

// One sentence when conversations are not being saved, else null. Read at every session start
// and by `ocean doctor`: neither depends on the job it reports on.
export async function captureAlarm(now = Date.now()): Promise<string | null> {
  const last = await lastSweep();
  if (!last || !(await sessionFactsEnabled())) return null;
  if (last.failingSince && now - Date.parse(last.failingSince) > LATE_MS)
    return `Memory is not being saved: ${last.unread} conversation(s) unread since ${last.failingSince} (${last.reason}).`;
  if (now - Date.parse(last.at) > ALARM_AFTER_MS)
    return `Memory is not being saved: the hourly reader last ran at ${last.at}.`;
  return null;
}

// Tells the owner once a day while the alarm holds.
export async function announceAlarm(
  send: (message: string) => Promise<unknown>,
  now = Date.now(),
): Promise<void> {
  const message = await captureAlarm(now);
  const state = await readState();
  if (!message) return;
  if (state.alertedAt && now - Date.parse(state.alertedAt) < ALARM_AFTER_MS)
    return;
  await send(message);
  await writeState({ ...state, alertedAt: new Date(now).toISOString() });
}
