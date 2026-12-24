import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { brainIndexPort } from "@ocean/brain/brain-index.js";
import { reindexBrain } from "@ocean/brain/brain-reindex.js";
import { brainIndexState } from "@ocean/brain/brain-service.js";
import type { EmbedderPort } from "@ocean/core/domain/ports/embedder-port.js";
import { loadObsidianConnection } from "@ocean/services/integrations/obsidian/vault-discovery.js";
import { watchObsidianVault } from "@ocean/services/integrations/obsidian/vault-sync.js";
import { refreshClaudeProjects } from "../../application/pull/server-capture.js";
import { checkSpendCaps } from "../../application/spend/spend-caps.js";
import { defaultNotify } from "../../composition/notify.js";
import { createOllamaEmbedder } from "../providers/ollama-embedder.js";
import { keepAwakeAtNight, NIGHT_MS } from "./keep-awake.js";

const HOUR_MS = 60 * 60 * 1000;
const REINDEX_CHECK_MS = 2 * 60 * 1000;
const CLAUDE_PROJECTS_MS = 15 * 60 * 1000;
const SPEND_CAPS_MS = 5 * 60 * 1000;

let reindexing = false;

// Keeps the brain index current (T-307): a record written over MCP, an approval or a hand edit is
// searchable within minutes, without `ocean memory reindex`. The build goes to a temp file renamed
// into place, so a search never reads half an index. Vectors when the local embedder answers;
// without one, an index that has vectors waits for it rather than losing them, and one without is
// rebuilt as full text. OCEAN_NO_AUTO_REINDEX=1 turns it off.
export async function reindexWhenStale(
  options: {
    root?: string;
    embedder?: () => Promise<EmbedderPort | null>;
  } = {},
): Promise<"rebuilt" | "fresh" | "waiting" | "busy" | "off"> {
  if (process.env.OCEAN_NO_AUTO_REINDEX === "1") return "off";
  if (reindexing) return "busy";
  reindexing = true;
  try {
    const state = await brainIndexState({
      root: options.root,
      indexPort: brainIndexPort,
    });
    if (!state.stale) return "fresh";
    const embedder = await (
      options.embedder ?? (() => createOllamaEmbedder())
    )().catch(() => null);
    if (!embedder && state.hasVectors) return "waiting";
    await reindexBrain({
      root: options.root,
      embedder,
      indexPort: brainIndexPort,
    });
    return "rebuilt";
  } finally {
    reindexing = false;
  }
}

// The owner's Claude project names, so a conversation in a new Claude project can register it
// (T-307). Reading the caches takes tens of seconds, so it runs here, never in a tool call.
function startClaudeProjectsRefresh(): void {
  if (process.env.OCEAN_NO_PULL_ON_START === "1") return;
  refreshClaudeProjects(os.homedir()).catch((error) => {
    console.error(
      `Claude project names not refreshed: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

function startAutoReindex(): void {
  reindexWhenStale().catch((error) => {
    console.error(
      `brain reindex failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

// The daily `ocean pull --yes` (T-305) in a detached child; it returns at once when the last pull
// is under a day old. Session starts run it, and so does the always-on service, so a user who only
// opens Claude Desktop is pulled too. OCEAN_NO_PULL_ON_START=1 turns both off.
export function startBackgroundPull(): void {
  if (process.env.OCEAN_NO_PULL_ON_START === "1") return;
  try {
    spawn(
      process.execPath,
      [process.argv[1], "capture", "import", "--yes", "--daily"],
      {
        detached: true,
        stdio: "ignore",
      },
    )
      .on("error", () => {})
      .unref();
  } catch {
    // no pull this time; the next try runs it
  }
}

// The day's rhythm (T-314) — morning note, harvest, archive, weekly and monthly reviews — each
// at most once per period, with no model. Session starts and ends run it; so does the service.
export function startBackgroundRhythm(): void {
  if (process.env.OCEAN_NO_PULL_ON_START === "1") return;
  try {
    spawn(process.execPath, [process.argv[1], "day", "auto", "--yes"], {
      detached: true,
      stdio: "ignore",
    })
      .on("error", () => {})
      .unref();
  } catch {
    // the next start runs it
  }
}

// Scheduled agent runs (T-322): each guarded schedule that is due, at most hourly. Schedules
// without a guard never run (local-scheduler.ts).
function startBackgroundSchedules(): void {
  if (process.env.OCEAN_NO_PULL_ON_START === "1") return;
  try {
    spawn(process.execPath, [process.argv[1], "schedule", "run-due"], {
      detached: true,
      stdio: "ignore",
    })
      .on("error", () => {})
      .unref();
  } catch {
    // the next tick runs it
  }
}

// The night loop (v4 track 2): the tasks the owner marked ready, for profiles with
// `autonomy: dispatch`, inside their night window and budget. Most passes find nothing to start.
function startBackgroundNight(): void {
  if (process.env.OCEAN_NO_PULL_ON_START === "1") return;
  keepAwakeAtNight().catch((error) => {
    console.error(
      `Not kept awake for the night window: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  try {
    spawn(
      process.execPath,
      [process.argv[1], "tasks", "dispatch", "night", "--all", "--yes"],
      { detached: true, stdio: "ignore" },
    )
      .on("error", () => {})
      .unref();
  } catch {
    // the next tick runs it
  }
}

// The daily health check (T-344): telemetry over the sessions, a failure record for each new
// recurring error, and the saved report. It returns at once when today's check has run.
function startBackgroundHealth(): void {
  if (process.env.OCEAN_NO_PULL_ON_START === "1") return;
  try {
    spawn(process.execPath, [process.argv[1], "health", "check", "--if-due"], {
      detached: true,
      stdio: "ignore",
    })
      .on("error", () => {})
      .unref();
  } catch {
    // the next tick runs it
  }
}

// Sessions whose process was killed (crash, kill -9, power loss) never record an exit, so they
// stay "running" for good. Each tick closes the ones idle for a day as cancelled.
function startBackgroundSessionDoctor(): void {
  if (process.env.OCEAN_NO_PULL_ON_START === "1") return;
  try {
    spawn(
      process.execPath,
      [process.argv[1], "sessions", "doctor", "24", "--apply"],
      { detached: true, stdio: "ignore" },
    )
      .on("error", () => {})
      .unref();
  } catch {
    // the next tick runs it
  }
}

// Task state follows linked GitHub PRs (open → in-qa, merged → done via the completion gate).
// Session starts run it in the background; it needs `gh` and never blocks the session.
export function startBackgroundTaskSync(): void {
  if (process.env.OCEAN_NO_PULL_ON_START === "1") return;
  try {
    spawn(process.execPath, [process.argv[1], "tasks", "sync", "--all"], {
      detached: true,
      stdio: "ignore",
    })
      .on("error", () => {})
      .unref();
  } catch {
    // the next session start runs it
  }
}

export type ServiceRestart =
  | "restarted"
  | "not-installed"
  | "next-login"
  | { failed: string };

type Run = (command: string, args: string[]) => Promise<unknown>;

const runCommand: Run = (command, args) => promisify(execFile)(command, args);

type ServiceOptions = {
  home?: string;
  platform?: NodeJS.Platform;
  run?: Run;
  wait?: (ms: number) => Promise<void>;
};

function serviceContext(options: ServiceOptions) {
  const home = options.home ?? os.homedir();
  const domain = `gui/${process.getuid?.() ?? ""}`;
  return {
    home,
    platform: options.platform ?? process.platform,
    run: options.run ?? runCommand,
    wait:
      options.wait ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    plist: path.join(
      home,
      "Library",
      "LaunchAgents",
      "com.ocean.runtime.plist",
    ),
    unit: path.join(home, ".config", "systemd", "user", "ocean.service"),
    domain,
    label: `${domain}/com.ocean.runtime`,
  };
}

type ServiceContext = ReturnType<typeof serviceContext>;

const loaded = (context: ServiceContext) =>
  context.run("launchctl", ["print", context.label]).then(
    () => true,
    () => false,
  );

// Loads the launchd job: three tries a second apart, then the error names the command that
// starts it, since nothing else would retry it.
async function bootstrap(context: ServiceContext): Promise<void> {
  let failure: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) await context.wait(1000);
    try {
      await context.run("launchctl", [
        "bootstrap",
        context.domain,
        context.plist,
      ]);
      return;
    } catch (error) {
      failure = error;
    }
  }
  throw new Error(
    `${failure instanceof Error ? failure.message : String(failure)} — the service is stopped; start it with: launchctl bootstrap ${context.domain} ${context.plist}`,
  );
}

// A running service keeps the engine it started with, whatever `current` or its start file now
// say (T-305), so a new build or a repointed start file restarts it. With the start file
// unchanged (`reload: false`), launchd's kickstart restarts the process while the job stays
// loaded, so KeepAlive covers it throughout (T-307). A changed file needs the job unloaded and
// loaded again: bootout returns before launchd has removed the job, and a bootstrap while it is
// still there fails ("Bootstrap failed: 5: Input/output error"), so it waits until `print` no
// longer finds it (up to 5 s) and retries. systemd re-reads the unit on reload; the Windows
// startup script has no manager and takes effect at next login. Never throws: it runs inside
// session starts, which must not fail on it.
export async function restartService(
  options: ServiceOptions & { reload?: boolean } = {},
): Promise<ServiceRestart> {
  const context = serviceContext(options);
  const { run, wait } = context;
  try {
    if (context.platform === "darwin") {
      if (!existsSync(context.plist)) return "not-installed";
      if (options.reload === false) {
        const kicked = await run("launchctl", [
          "kickstart",
          "-k",
          context.label,
        ]).then(
          () => true,
          () => false,
        );
        if (!kicked) await bootstrap(context);
        return "restarted";
      }
      await run("launchctl", ["bootout", context.label]).catch(() => {});
      for (let poll = 0; poll < 20 && (await loaded(context)); poll += 1)
        await wait(250);
      await bootstrap(context);
      return "restarted";
    }
    if (context.platform === "linux") {
      if (!existsSync(context.unit)) return "not-installed";
      await run("systemctl", ["--user", "daemon-reload"]);
      await run("systemctl", ["--user", "try-restart", "ocean.service"]);
      return "restarted";
    }
    const startup = path.join(
      process.env.APPDATA ?? path.join(context.home, "AppData", "Roaming"),
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Startup",
      "ocean.cmd",
    );
    return context.platform === "win32" && existsSync(startup)
      ? "next-login"
      : "not-installed";
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}

export type ServiceCheck =
  | "running"
  | "started"
  | "not-installed"
  | "unchecked"
  | { failed: string };

// The safety net (T-307): every session start makes sure an installed service is loaded and
// running, so nothing — a failed restart, a manual bootout — leaves it stopped past the next
// session. Windows has no service manager to ask. Never throws.
export async function ensureService(
  options: ServiceOptions = {},
): Promise<ServiceCheck> {
  const context = serviceContext(options);
  try {
    if (context.platform === "darwin") {
      if (!existsSync(context.plist)) return "not-installed";
      if (await loaded(context)) return "running";
      await bootstrap(context);
      return "started";
    }
    if (context.platform === "linux") {
      if (!existsSync(context.unit)) return "not-installed";
      const active = await context
        .run("systemctl", ["--user", "is-active", "--quiet", "ocean.service"])
        .then(
          () => true,
          () => false,
        );
      if (active) return "running";
      await context.run("systemctl", ["--user", "start", "ocean.service"]);
      return "started";
    }
    return "unchecked";
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}

export type ServiceStatus = {
  platform: NodeJS.Platform;
  installed: boolean;
  running: boolean | null;
  pid: number | null;
};

// What the service manager says about the installed service, without starting anything (T-344:
// `ocean service status` used to fall through to `runService` and became a second runtime).
// `running` is null where there is no manager to ask (Windows). Never throws.
export async function serviceStatus(
  options: ServiceOptions = {},
): Promise<ServiceStatus> {
  const context = serviceContext(options);
  const { platform } = context;
  const answer = (command: string, args: string[]) =>
    context.run(command, args).then(
      (result) => (result as { stdout?: string } | undefined)?.stdout ?? "",
      () => null,
    );
  if (platform === "darwin") {
    if (!existsSync(context.plist))
      return { platform, installed: false, running: false, pid: null };
    const printed = await answer("launchctl", ["print", context.label]);
    const pid = Number(/\bpid = (\d+)/.exec(printed ?? "")?.[1]);
    return {
      platform,
      installed: true,
      running: printed !== null && Number.isFinite(pid),
      pid: Number.isFinite(pid) ? pid : null,
    };
  }
  if (platform === "linux") {
    if (!existsSync(context.unit))
      return { platform, installed: false, running: false, pid: null };
    const shown = await answer("systemctl", [
      "--user",
      "show",
      "ocean.service",
      "--property=ActiveState,MainPID",
    ]);
    const pid = Number(/MainPID=(\d+)/.exec(shown ?? "")?.[1]);
    return {
      platform,
      installed: true,
      running: /ActiveState=active/.test(shown ?? ""),
      pid: pid > 0 ? pid : null,
    };
  }
  return { platform, installed: false, running: null, pid: null };
}

// `extras.startApi` lets the interface layer serve the local API from the service process; it
// returns how to stop it, or null when it did not start.
export async function runService(
  shutdownAfterMs?: number,
  extras: { startApi?: () => Promise<(() => Promise<void>) | null> } = {},
): Promise<void> {
  const controller = new AbortController();
  let stopApi: (() => Promise<void>) | null = null;
  try {
    stopApi = (await extras.startApi?.()) ?? null;
  } catch (error) {
    console.error(
      `Local API unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let watcher: Promise<void> | undefined;
  try {
    const connection = await loadObsidianConnection();
    watcher = watchObsidianVault(
      connection,
      undefined,
      controller.signal,
    ).catch((error) => {
      console.error(
        `Obsidian watcher stopped: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    console.log(`Obsidian watcher enabled: ${connection.vaultPath}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(
        `Obsidian watcher unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const heartbeat = setInterval(() => undefined, 60_000);
  startBackgroundPull();
  startBackgroundRhythm();
  startBackgroundSchedules();
  startBackgroundHealth();
  startBackgroundSessionDoctor();
  const dailyPull = setInterval(() => {
    startBackgroundPull();
    startBackgroundRhythm();
    startBackgroundSchedules();
    startBackgroundHealth();
    startBackgroundSessionDoctor();
  }, HOUR_MS);
  startBackgroundNight();
  const nightLoop = setInterval(startBackgroundNight, NIGHT_MS);
  startAutoReindex();
  const autoReindex = setInterval(startAutoReindex, REINDEX_CHECK_MS);
  startClaudeProjectsRefresh();
  const claudeProjects = setInterval(
    startClaudeProjectsRefresh,
    CLAUDE_PROJECTS_MS,
  );
  // T-345 slice 6: a profile over its daily spend cap is paused and the owner told.
  const checkCaps = () => void checkSpendCaps(defaultNotify);
  checkCaps();
  const spendCaps = setInterval(checkCaps, SPEND_CAPS_MS);
  await new Promise<void>((resolve) => {
    let testShutdown: NodeJS.Timeout | undefined;
    const shutdown = (signal: string) => {
      console.log(`Ocean runtime received ${signal}, shutting down.`);
      clearInterval(heartbeat);
      clearInterval(dailyPull);
      clearInterval(nightLoop);
      clearInterval(autoReindex);
      clearInterval(claudeProjects);
      clearInterval(spendCaps);
      controller.abort();
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      process.off("message", onMessage);
      if (testShutdown) clearTimeout(testShutdown);
      resolve();
    };
    const onMessage = (message: unknown): void => {
      if (message === "shutdown") shutdown("IPC");
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    process.on("message", onMessage);
    // Only now is a SIGTERM handled gracefully; announcing earlier lets a signal that
    // arrives during startup kill the process before it can shut down cleanly.
    console.log("Ocean runtime is running.");
    if (shutdownAfterMs !== undefined)
      testShutdown = setTimeout(() => shutdown("timer"), shutdownAfterMs);
  });
  await stopApi?.();
  await watcher;
  console.log("Ocean runtime stopped.");
}
