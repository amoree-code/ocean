import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { resolveOriginalExecutable } from "./provider-registry.js";

// Which model answers a spoken turn (T-348 S1). The choice is one small file under the system
// state, written by the owner through the API; it names a provider and, optionally, a model, and
// never a key: an HTTP provider reads its key from the service's own environment, a client
// (claude, codex) uses its own sign-in. Providers outside this list are not offered for talk.

const TALK_PROVIDERS = ["claude", "codex", "deepseek", "openrouter"] as const;
export type TalkProvider = (typeof TALK_PROVIDERS)[number];

export type TalkChoice = { provider: TalkProvider; model?: string };

const DEFAULT_CHOICE: TalkChoice = { provider: "claude" };

// What each provider is and what it needs to be usable. `key` names an environment variable of the
// service, never its value.
const KIND: Record<TalkProvider, { kind: "client" | "api"; key?: string }> = {
  claude: { kind: "client" },
  codex: { kind: "client" },
  deepseek: { kind: "api", key: "DEEPSEEK_API_KEY" },
  openrouter: { kind: "api", key: "OPENROUTER_API_KEY" },
};

export function isTalkProvider(value: unknown): value is TalkProvider {
  return (
    typeof value === "string" &&
    (TALK_PROVIDERS as readonly string[]).includes(value)
  );
}

// A model name as a provider writes it ("haiku", "deepseek-chat", "vendor/model:free").
export function validModel(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(value)
  );
}

export function talkChoicePath(): string {
  return path.join(oceanPath(SYSTEM_DIR, "state", "talk"), "provider.json");
}

export async function readTalkChoice(): Promise<TalkChoice> {
  try {
    const data = JSON.parse(await readFile(talkChoicePath(), "utf8")) as {
      provider?: unknown;
      model?: unknown;
    };
    if (!isTalkProvider(data.provider)) return DEFAULT_CHOICE;
    return validModel(data.model)
      ? { provider: data.provider, model: data.model }
      : { provider: data.provider };
  } catch {
    // No file, or one that does not parse: the default keeps talk working.
    return DEFAULT_CHOICE;
  }
}

export async function writeTalkChoice(choice: TalkChoice): Promise<void> {
  const file = talkChoicePath();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(choice)}\n`, { mode: 0o600 });
  await rename(tmp, file);
}

export function providerAvailable(
  provider: TalkProvider,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const need = KIND[provider];
  if (need.key) return Boolean(env[need.key]?.trim());
  try {
    resolveOriginalExecutable(provider, env);
    return true;
  } catch {
    return false;
  }
}

export type TalkProviderInfo = {
  id: TalkProvider;
  kind: "client" | "api";
  available: boolean;
  selected: boolean;
  model: string | null;
  // The service's environment variable an API provider needs, so the owner knows what to set.
  needs: string | null;
};

export async function describeTalkProviders(
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ selected: TalkChoice; providers: TalkProviderInfo[] }> {
  const selected = await readTalkChoice();
  return {
    selected,
    providers: TALK_PROVIDERS.map((id) => ({
      id,
      kind: KIND[id].kind,
      available: providerAvailable(id, env),
      selected: id === selected.provider,
      model: id === selected.provider ? (selected.model ?? null) : null,
      needs: KIND[id].key ?? null,
    })),
  };
}
