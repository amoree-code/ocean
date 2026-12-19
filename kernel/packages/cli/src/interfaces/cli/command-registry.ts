import { commandAdopt } from "./commands/adopt.js";
import { commandBrowser } from "./commands/browser.js";
import { commandCapture } from "./commands/capture.js";
import { commandClients } from "./commands/clients.js";
import { commandConnectors } from "./commands/connectors.js";
import { commandContext } from "./commands/context.js";
import { commandCost } from "./commands/cost.js";
import { commandDay } from "./commands/day.js";
import type { CommandHandler } from "./commands/dispatch.js";
import { commandDoctor } from "./commands/doctor.js";
import { commandHealth } from "./commands/health.js";
import { commandHook } from "./commands/hook.js";
import { commandIntercept } from "./commands/intercept.js";
import { commandLayout } from "./commands/layout.js";
import { commandMcp } from "./commands/mcp.js";
import { commandMemory } from "./commands/memory.js";
import { commandMigrate } from "./commands/migrate.js";
import { commandObsidian } from "./commands/obsidian.js";
import { commandPolicy } from "./commands/policy.js";
import { commandProject } from "./commands/project.js";
import { commandRun } from "./commands/run.js";
import { commandSchedule } from "./commands/schedule.js";
import { commandService } from "./commands/service.js";
import { commandSessions } from "./commands/sessions.js";
import { commandSetup } from "./commands/setup.js";
import { commandSkill } from "./commands/skill.js";
import { commandTasks } from "./commands/tasks.js";
import { commandWorkflows } from "./commands/workflows.js";
import { runProfilesCommand } from "./profiles-command.js";
import { runUninstallCommand } from "./uninstall-command.js";

export type { CommandHandler };

// The commands `ocean --help` lists, one noun each (T-343), then the hidden ones the AI clients,
// shims and migrations call. The names that used to be commands of their own are in
// command-aliases.ts and still work.
export const commandRegistry: Record<string, CommandHandler> = {
  setup: commandSetup,
  uninstall: () => runUninstallCommand(process.argv.slice(3)),
  doctor: commandDoctor,
  policy: commandPolicy,
  context: commandContext,
  project: commandProject,
  tasks: commandTasks,
  sessions: commandSessions,
  run: commandRun,
  profiles: () => runProfilesCommand(process.argv.slice(3)),
  schedule: commandSchedule,
  workflows: commandWorkflows,
  service: commandService,
  cost: commandCost,
  clients: commandClients,
  connectors: commandConnectors,
  adopt: commandAdopt,
  mcp: commandMcp,
  skills: commandSkill,
  browser: commandBrowser,
  memory: commandMemory,
  capture: commandCapture,
  day: commandDay,
  health: commandHealth,
  obsidian: commandObsidian,
  hook: commandHook,
  migrate: commandMigrate,
  intercept: commandIntercept,
  layout: commandLayout,
};
