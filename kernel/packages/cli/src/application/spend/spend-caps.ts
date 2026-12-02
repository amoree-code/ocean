import { readFile } from "node:fs/promises";
import type {
  Notification,
  NotifyResult,
} from "@ocean/core/domain/notify/notify.js";
import { localDate } from "@ocean/core/shared/local-date.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import {
  type ProfilePause,
  pauseProfile,
  profilePause,
} from "@ocean/work/runs/decision/pause.js";
import { openSessionStoreReadOnly } from "@ocean/work/sessions/session-store.js";
import { type SpendRecord, scanTranscripts } from "./claude-spend.js";
import { transcriptsRoot } from "./spend-sources.js";

// T-345 slice 6: a USD cap per profile per local day, read from the same transcripts as
// `ocean cost`. A profile at or over its cap is paused for the rest of the day and the owner is
// told once. Cost is read after the fact, so a cap blocks new runs, not one already running.
// Only a Claude session Ocean started can be tied to a profile (its provider session id is the
// transcript's session id); other clients' spend belongs to no profile and is never capped here.

type SpendCaps = {
  defaultUsd?: number;
  profiles?: Record<string, number>;
};

const validCap = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

// bridge/config/spend-caps.json, e.g. {"defaultUsd": 5, "profiles": {"ocean-ops": 2}}.
// Absent or unreadable means no caps; a value that is not a positive number is ignored.
async function readSpendCaps(): Promise<SpendCaps> {
  let parsed: SpendCaps;
  try {
    parsed = JSON.parse(
      await readFile(
        oceanPath(SYSTEM_DIR, "config", "spend-caps.json"),
        "utf8",
      ),
    ) as SpendCaps;
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object") return {};
  const profiles: Record<string, number> = {};
  for (const [name, usd] of Object.entries(parsed.profiles ?? {}))
    if (validCap(usd)) profiles[name] = usd;
  return {
    ...(validCap(parsed.defaultUsd) ? { defaultUsd: parsed.defaultUsd } : {}),
    profiles,
  };
}

const capFor = (caps: SpendCaps, profile: string): number | null =>
  caps.profiles?.[profile] ?? caps.defaultUsd ?? null;

type SessionRef = { profile: string; providerSessionId: string | null };

// USD spent since `since` by each profile, through the sessions Ocean started.
function spendByProfile(
  records: SpendRecord[],
  sessions: SessionRef[],
  since: number,
): Record<string, number> {
  const owner = new Map<string, string>();
  for (const session of sessions)
    if (session.providerSessionId)
      owner.set(session.providerSessionId, session.profile);
  const spent: Record<string, number> = {};
  for (const record of records) {
    const profile = owner.get(record.session);
    if (profile && record.at >= since)
      spent[profile] = (spent[profile] ?? 0) + record.cost;
  }
  return spent;
}

const startOfDay = (now: number) => {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};

type CapInputs = {
  now?: number;
  records?: SpendRecord[];
  sessions?: SessionRef[];
  caps?: SpendCaps;
};

async function load(inputs: CapInputs) {
  const now = inputs.now ?? Date.now();
  const caps = inputs.caps ?? (await readSpendCaps());
  if (caps.defaultUsd === undefined && !Object.keys(caps.profiles ?? {}).length)
    return { now, caps, spent: {} as Record<string, number> };
  const since = startOfDay(now);
  const records =
    inputs.records ?? (await scanTranscripts(transcriptsRoot(), since));
  let sessions = inputs.sessions;
  if (!sessions) {
    try {
      const store = await openSessionStoreReadOnly();
      try {
        sessions = store.list();
      } finally {
        store.close();
      }
    } catch {
      sessions = [];
    }
  }
  return { now, caps, spent: spendByProfile(records, sessions, since) };
}

export type CapStatus = {
  profile: string;
  capUsd: number | null;
  spentUsd: number;
  state: "ok" | "paused" | "lifted";
};

// Today's spend against each cap, for the API and `ocean cost --caps`.
export async function spendCapStatus(
  inputs: CapInputs = {},
): Promise<{ day: string; items: CapStatus[] }> {
  const { now, caps, spent } = await load(inputs);
  const names = new Set([
    ...Object.keys(caps.profiles ?? {}),
    ...Object.keys(spent),
  ]);
  const items: CapStatus[] = [...names].sort().map((profile) => ({
    profile,
    capUsd: capFor(caps, profile),
    spentUsd: spent[profile] ?? 0,
    state: profilePause(profile, now)?.status ?? "ok",
  }));
  return { day: localDate(new Date(now)), items };
}

const usd = (value: number) => `$${value.toFixed(2)}`;

// Pauses every profile at or over its cap and tells the owner once per profile per day (a
// profile already paused, or lifted by the owner, today is left alone). Returns the profiles
// paused by this call. Never throws: it runs on a timer.
export async function checkSpendCaps(
  notify: (notification: Notification) => Promise<NotifyResult>,
  inputs: CapInputs = {},
): Promise<ProfilePause[]> {
  const paused: ProfilePause[] = [];
  try {
    const { now, caps, spent } = await load(inputs);
    for (const [profile, total] of Object.entries(spent)) {
      const cap = capFor(caps, profile);
      if (cap === null || total < cap) continue;
      const { changed, state } = pauseProfile(
        profile,
        {
          reason: `spend cap ${usd(cap)} per day reached (${usd(total)})`,
          spent: total,
          cap,
        },
        now,
      );
      if (!changed) continue;
      paused.push(state);
      await notify({
        kind: "spend-cap",
        title: `Profile ${profile} paused`,
        body: `${usd(total)} spent today against a ${usd(cap)} cap. It runs again tomorrow, or lift it from the queue.`,
      }).catch(() => "failed");
    }
  } catch {
    // the next tick checks again
  }
  return paused;
}
