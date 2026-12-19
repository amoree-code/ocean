import { readFile } from "node:fs/promises";
import path from "node:path";
import { oceanEnv, oceanPath, SYSTEM_DIR } from "./paths.js";

// Offline mode (T-341 phase 10): one switch that stops Ocean from reaching out. The setting
// `network.offline` is shared by the app and the Obsidian plugin (the file `sharedSettingsPath()`
// holds it); `OCEAN_OFFLINE=1` forces it on for one process. Offline blocks what leaves this
// machine: a model on a remote host, feed fetches, URL checks. A model on this machine
// (Ollama), the queue, approvals, tasks and memory keep working.

export const OFFLINE_SETTING = "network.offline";

export function sharedSettingsPath(): string {
  return path.join(
    oceanPath(SYSTEM_DIR, "state", "companion"),
    "settings.json",
  );
}

export async function isOffline(
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const forced = oceanEnv("OFFLINE", env);
  if (forced && /^(1|true|yes|on)$/i.test(forced.trim())) return true;
  try {
    const data = JSON.parse(await readFile(sharedSettingsPath(), "utf8")) as {
      values?: Record<string, unknown>;
    };
    return data.values?.[OFFLINE_SETTING] === true;
  } catch {
    return false;
  }
}

// An address that never leaves this machine.
export function isLocalUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "::1" || /^127\./.test(host);
  } catch {
    return false;
  }
}

export const OFFLINE_MESSAGE =
  "Offline mode is on: nothing is sent to another machine. Turn it off in the app or Obsidian settings (Work offline).";
