import {
  access,
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { profileSkills } from "@ocean/connect/skills/skill-hub.js";
import { listProfileNames } from "@ocean/core/profiles/profile-files.js";
import { registryFile } from "@ocean/core/shared/fs-utils.js";
import {
  DAILY_DIR,
  INBOX_DIR,
  KNOWLEDGE_DIR,
  LEGACY_NOTES_DIR,
  liveEngineEntry,
  NOTES_DIR,
  oceanPath,
  oceanRoot,
  PERSONAL_DIR,
  projectDir,
  REGISTRY_DIR,
  REPORT_KINDS,
  REPORTS_DIR,
  SYSTEM_DIR,
  TEMPLATES_DIR,
  WORKSPACE_PROJECT_ID,
} from "@ocean/core/shared/paths.js";
import { connectObsidianVault } from "@ocean/services/integrations/obsidian/vault-discovery.js";
import { seedWorkspaceTemplate } from "../../application/layout/workspace-template.js";
import {
  installShellIntegration,
  syncProviderWrappers,
} from "../../infrastructure/wrappers/wrapper-manager.js";

const personalDirectories = [
  PERSONAL_DIR,
  KNOWLEDGE_DIR,
  DAILY_DIR,
  INBOX_DIR,
  TEMPLATES_DIR,
  NOTES_DIR,
];

const REGISTRY_FILES = [
  "providers.json",
  "installations.json",
  "project-bindings.json",
];

const stateDirectories = [
  `${SYSTEM_DIR}/config/startup`,
  `${SYSTEM_DIR}/profiles`,
  `${SYSTEM_DIR}/sessions`,
  REGISTRY_DIR,
  `${SYSTEM_DIR}/integrations`,
  `${SYSTEM_DIR}/archive`,
  `${SYSTEM_DIR}/runtime/shims`,
  `${SYSTEM_DIR}/runtime/temporary`,
];

async function ensureFile(file: string, contents: string): Promise<void> {
  try {
    await writeFile(file, contents, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

async function restrictDirectories(directory: string): Promise<void> {
  await chmod(directory, 0o700);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory())
      await restrictDirectories(path.join(directory, entry.name));
  }
}

// The PATH the background service runs with. launchd starts it with only /usr/bin:/bin:..., so
// without this it cannot find the model CLIs (Claude Code lives in ~/.local/bin) and every run
// it starts, and every spoken answer, fails with "not installed". The installing shell's PATH
// (minus per-shell temporary folders) plus the usual install folders. macOS path rules on every
// OS: the result only ever goes into a launchd plist.
export function servicePathDirs(
  pathValue: string | undefined,
  home: string,
): string[] {
  const own = (pathValue ?? "")
    .split(":")
    .filter(
      (dir) => dir && path.posix.isAbsolute(dir) && !dir.includes("multishell"),
    );
  return [
    ...new Set([
      ...own,
      "/opt/homebrew/bin",
      "/usr/local/bin",
      path.posix.join(home, ".local", "bin"),
      path.posix.join(home, ".bun", "bin"),
      path.posix.join(home, ".npm-global", "bin"),
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ]),
  ];
}

const xmlText = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function macStartupPlist(
  label: string,
  node: string,
  entry: string,
  root: string,
  pathDirs: string[],
): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${node}</string><string>${entry}</string><string>service</string></array>
<key>WorkingDirectory</key><string>${root}</string>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xmlText(pathDirs.join(":"))}</string></dict>
</dict></plist>
`;
}

async function installMacStartup(): Promise<void> {
  const launchAgents = path.join(os.homedir(), "Library", "LaunchAgents");
  const label = "com.ocean.runtime";
  const plist = path.join(launchAgents, `${label}.plist`);
  const contents = macStartupPlist(
    label,
    process.execPath,
    liveEngineEntry(),
    oceanRoot(),
    servicePathDirs(process.env.PATH, os.homedir()),
  );
  await mkdir(launchAgents, { recursive: true });
  await writeFile(plist, contents);
}

async function installLinuxStartup(): Promise<void> {
  const systemdUser = path.join(os.homedir(), ".config", "systemd", "user");
  const unit = path.join(systemdUser, "ocean.service");
  const contents = `[Unit]
Description=Ocean local runtime

[Service]
Type=simple
WorkingDirectory=${oceanRoot()}
ExecStart=${process.execPath} ${liveEngineEntry()} service
Restart=on-failure

[Install]
WantedBy=default.target
`;
  await mkdir(systemdUser, { recursive: true });
  await writeFile(unit, contents);
}

async function installWindowsStartup(): Promise<void> {
  const startup = path.join(
    process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"),
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
    "Startup",
  );
  const launcher = path.join(startup, "ocean.cmd");
  const contents = `@echo off\ncd /d "${oceanRoot()}"\n"${process.execPath}" "${liveEngineEntry()}" service\n`;
  await mkdir(startup, { recursive: true });
  await writeFile(launcher, contents);
}

export const SETUP_USAGE =
  "Usage: ocean setup [--obsidian <vault-path>] [--read-write]";

// `setup` writes shims, the shell profile and the startup entry, so anything it does not
// understand — `--help` included — must stop it before it writes (T-307).
export function parseSetupArgs(
  args: string[],
):
  | { kind: "run"; options: SetupOptions }
  | { kind: "help" }
  | { kind: "error"; message: string } {
  const options: SetupOptions = { obsidianMode: "read-only" };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h" || arg === "help")
      return { kind: "help" };
    if (arg === "--read-write") options.obsidianMode = "read-write";
    else if (arg === "--obsidian") {
      const value = args[index + 1];
      if (!value || value.startsWith("-"))
        return { kind: "error", message: "--obsidian needs a vault path" };
      options.obsidianPath = value;
      index += 1;
    } else return { kind: "error", message: `Unknown setup argument: ${arg}` };
  }
  return { kind: "run", options };
}

export type SetupOptions = {
  obsidianPath?: string;
  obsidianMode?: "read-only" | "read-write";
};

// The notes moved from 07-notes into 02-personal/notes. An older workspace's folder moves once,
// whole; when both exist nothing is touched (the doctor names the leftover for the owner).
const present = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

export async function moveLegacyNotes(): Promise<"moved" | "kept" | "none"> {
  const from = oceanPath(LEGACY_NOTES_DIR);
  const to = oceanPath(NOTES_DIR);
  if (!(await present(from))) return "none";
  if (await present(to)) return "kept";
  await mkdir(path.dirname(to), { recursive: true });
  await rename(from, to);
  return "moved";
}

// The generated reports moved from 01-daily/<kind>/ into 01-daily/reports/<kind>/. Each folder
// moves once, whole; one that already exists at the new place is left for the owner.
export async function moveReportFolders(): Promise<string[]> {
  const moved: string[] = [];
  for (const kind of REPORT_KINDS) {
    const from = oceanPath(DAILY_DIR, kind);
    const to = oceanPath(REPORTS_DIR, kind);
    if (!(await present(from)) || (await present(to))) continue;
    await mkdir(path.dirname(to), { recursive: true });
    await rename(from, to);
    moved.push(kind);
  }
  return moved;
}

export async function setup(options: SetupOptions = {}): Promise<void> {
  if ((await moveLegacyNotes()) === "moved")
    console.log(`Moved your notes: ${LEGACY_NOTES_DIR}/ → ${NOTES_DIR}/`);
  const reports = await moveReportFolders();
  if (reports.length)
    console.log(`Moved reports into ${REPORTS_DIR}/: ${reports.join(", ")}`);
  await Promise.all(
    [...personalDirectories, `${projectDir(WORKSPACE_PROJECT_ID)}/tasks`].map(
      (directory) => mkdir(oceanPath(directory), { recursive: true }),
    ),
  );
  // T-296: charter, policies, templates and indexes for a new workspace; existing files are kept.
  await seedWorkspaceTemplate();
  for (const file of REGISTRY_FILES) registryFile(file);
  await Promise.all(
    stateDirectories.map((directory) =>
      mkdir(oceanPath(directory), { recursive: true }),
    ),
  );
  await ensureFile(
    oceanPath(PERSONAL_DIR, "MEMORY.md"),
    "# Memory\n\n## Records (generated)\n",
  );
  await ensureFile(
    oceanPath(KNOWLEDGE_DIR, "KNOWLEDGE.md"),
    "# Knowledge\n\n## Records (generated)\n",
  );
  // T-338: profiles ship as Markdown; a default kept in any form (an older `default.json`
  // too) is never joined by a second copy.
  if (!(await listProfileNames()).includes("default"))
    await ensureFile(
      oceanPath(SYSTEM_DIR, "profiles", "default.md"),
      await readFile(
        new URL("../../../templates/profiles/default.md", import.meta.url),
        "utf8",
      ),
    );
  // T-338 P2: the domain profiles (base, frontend, ...) the resolver chooses from. A profile
  // already present, or edited by the owner, is never replaced.
  const bundles = new URL("../../../templates/profiles-v3/", import.meta.url);
  const present = new Set(await listProfileNames());
  for (const file of (await readdir(bundles)).sort()) {
    const name = file.replace(/\.md$/, "");
    if (file.endsWith(".md") && !present.has(name))
      await ensureFile(
        oceanPath(SYSTEM_DIR, "profiles", file),
        await readFile(new URL(file, bundles), "utf8"),
      );
  }
  // The skills those profiles list, copied from this computer's clients where one is missing.
  try {
    const added = await profileSkills({ install: true });
    const names = added
      .filter(({ status }) => status === "installed")
      .map(({ skill }) => skill);
    if (names.length) console.log(`Profile skills added: ${names.join(", ")}`);
  } catch (error) {
    console.error(
      `Profile skills not installed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  // T-245: the runtime config names the default profile, so `ocean run` without --profile
  // no longer depends on the historical fallback. An existing file is never replaced.
  await ensureFile(
    oceanPath(SYSTEM_DIR, "config", "runtime.json"),
    `${JSON.stringify({ schemaVersion: 1, defaultProfile: "default" }, null, 2)}\n`,
  );
  await ensureFile(
    oceanPath(SYSTEM_DIR, "config", "startup", "STARTUP.md"),
    "# Ocean startup\n\nManaged by `ocean setup`.\n",
  );
  await syncProviderWrappers();
  const shellProfile = await installShellIntegration();

  if (process.platform === "darwin") await installMacStartup();
  if (process.platform === "linux") await installLinuxStartup();
  if (process.platform === "win32") await installWindowsStartup();
  await restrictDirectories(oceanPath(SYSTEM_DIR));
  if (options.obsidianPath) {
    const result = await connectObsidianVault(
      options.obsidianPath,
      options.obsidianMode ?? "read-only",
    );
    console.log(
      `Obsidian connected: ${result.vaultPath} (${result.noteCount} Markdown notes)`,
    );
  }
  console.log(
    `Ocean setup complete: ${oceanRoot()} (AI CLI interception enabled in ${shellProfile})`,
  );
}
