import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";

// The settings the Companion app and the Obsidian plugin share (T-348 S6): one small file in the
// system state, behind `GET/POST /settings`. Only the ids below are accepted, each with the values
// it can take, so a client cannot park anything else here. A key (a secret) has no place in it.
// packages/ui/src/shared-settings.js lists the same ids for the two faces; a test keeps them equal.

type Check = (value: unknown) => boolean;
const oneOf =
  (...allowed: string[]): Check =>
  (value) =>
    typeof value === "string" && allowed.includes(value);

export const SHARED_SETTINGS: Readonly<Record<string, Check>> = {
  "appearance.theme": oneOf("auto", "dark", "paper", "contrast"),
  "appearance.letterCase": oneOf("upper", "sentence"),
  "appearance.reduceMotion": (value) => typeof value === "boolean",
  "ai.enabled": (value) => typeof value === "boolean",
};

type SharedValues = Record<string, unknown>;
export type SharedState = { rev: number; values: SharedValues };
export type SharedChange = { id: string; value: unknown };

function sharedSettingsPath(): string {
  return path.join(
    oceanPath(SYSTEM_DIR, "state", "companion"),
    "settings.json",
  );
}

// A file that is missing or does not parse is an empty store; unknown ids or bad values in it are
// dropped, so a hand-edited file cannot feed a face something it does not expect.
export async function readSharedSettings(): Promise<SharedState> {
  try {
    const data = JSON.parse(await readFile(sharedSettingsPath(), "utf8")) as {
      rev?: unknown;
      values?: unknown;
    };
    const values: SharedValues = {};
    if (data.values && typeof data.values === "object")
      for (const [id, value] of Object.entries(data.values))
        if (SHARED_SETTINGS[id]?.(value)) values[id] = value;
    const rev =
      typeof data.rev === "number" &&
      Number.isInteger(data.rev) &&
      data.rev >= 0
        ? data.rev
        : 0;
    return { rev, values };
  } catch {
    return { rev: 0, values: {} };
  }
}

// Why a change is refused, or null when it can be applied. `value: null` resets to the default.
export function refuseChange(change: SharedChange): string | null {
  const check = SHARED_SETTINGS[change.id];
  if (!check) return `${String(change.id)} is not a shared setting`;
  if (change.value === null) return null;
  return check(change.value) ? null : `${change.id} does not accept that value`;
}

// Writes run one at a time: two faces saving together must not lose one change.
let queue: Promise<unknown> = Promise.resolve();

// Applies the changes (all or none). The revision moves only when a value really changed, so a
// face that saves what it just read does not wake the other.
export function writeSharedSettings(
  changes: SharedChange[],
): Promise<SharedState> {
  const run = async (): Promise<SharedState> => {
    const current = await readSharedSettings();
    const values = { ...current.values };
    let changed = false;
    for (const { id, value } of changes) {
      const same =
        JSON.stringify(values[id]) === JSON.stringify(value ?? undefined);
      if (same) continue;
      changed = true;
      if (value === null) delete values[id];
      else values[id] = value;
    }
    if (!changed) return current;
    const next = { rev: current.rev + 1, values };
    const file = sharedSettingsPath();
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    await rename(tmp, file);
    return next;
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}
