import { writeFile } from "node:fs/promises";
import { syncCoreSkills } from "@ocean/connect/skills/core-skill-sync.js";
import { copyClientSkills } from "@ocean/connect/skills/skill-hub.js";
import { PROJECT_CATEGORIES } from "@ocean/core/domain/context/project-id.js";
import type { ProviderRecord } from "@ocean/core/domain/providers/provider.js";
import {
  type ClaudeAccount,
  claudeAccounts,
  setAccountLabel,
} from "@ocean/core/shared/claude-accounts.js";
import { oceanPath, PERSONAL_DIR } from "@ocean/core/shared/paths.js";
import {
  linkNewProject,
  linkProjectAlias,
} from "@ocean/core/shared/project-register.js";
import {
  ONBOARDING_QUESTIONS,
  type OnboardingAnswers,
  onboard,
} from "@ocean/services/day/onboarding.js";
import { connectObsidianVault } from "@ocean/services/integrations/obsidian/vault-discovery.js";
import {
  type NameWarning,
  projectDoctor,
} from "@ocean/services/projects/project-doctor.js";
import {
  CHAT_PLUGIN_STEPS,
  CHAT_SKILL_ZIP,
  type ChatPluginOpen,
  chatPluginAdded,
  openChatPluginSetup,
} from "../clients/chat-plugin.js";
import type { ClientDetectPlan } from "../clients/client-detect.js";
import type { ClientPlan } from "../clients/clients.js";
import type { HookPlan } from "../clients/hooks.js";
import type { NativePlan } from "../clients/native.js";

// Bump when a step is added; completed steps stay completed, only new ids run.
export const ONBOARDING_VERSION = 6;

export type OnboardingIO = {
  interactive: boolean;
  say(line: string): void;
  ask(question: string, fallback: string): Promise<string>;
};

export type OnboardingStep = {
  id: string;
  title: string;
  // `optional` steps are skipped (not run) when non-interactive.
  optional: boolean;
  run(io: OnboardingIO): Promise<"done" | "skipped">;
  // A completed step whose world changed (a new client) says why it should run again.
  reopen?(): Promise<string | null>;
};

// The wrapper operations the steps run. The CLI passes the wrapper manager's, so this
// application module never imports an infrastructure concrete (T-218).
type OnboardingWrappers = {
  wrapperStatus(): Promise<ProviderRecord[]>;
  setProviderEnabled(id: string, enabled: boolean): Promise<unknown>;
  syncProviderWrappers(): Promise<unknown>;
  installShellIntegration(): Promise<string>;
  wrapperDoctor(): Promise<string[]>;
};

// The client-config operations of `ocean clients` (T-296), passed in like the wrappers.
type OnboardingClients = {
  plan(): Promise<ClientPlan[]>;
  apply(
    clients: string[],
  ): Promise<{ batch: string; results: { client: string; result: string }[] }>;
  verify(client: string): Promise<{ ok: boolean; detail: string }>;
  // Session-start and session-end hooks (P3b), applied under the same batch as the entries.
  hooks(): Promise<HookPlan[]>;
  applyHooks(
    batch: string,
  ): Promise<{ client: string; event: string; result: string }[]>;
  // Native-memory policies (P4), same batch.
  native(): Promise<NativePlan[]>;
  applyNative(batch: string): Promise<{ client: string; result: string }[]>;
  // Clients the owner already approved; a pending change for any other reopens the review.
  approved(): Promise<string[]>;
  // Newest successful Ocean call per client id, from the call ledger (the "live" pillar).
  lastCalls?(): Promise<Record<string, string>>;
  // The new-client detector (T-328 P7): planned, and applied under the batch when there is one.
  detector?(): Promise<ClientDetectPlan[]>;
  applyDetector?(batch?: string): Promise<{ client: string; result: string }[]>;
};

export const DETECTOR_QUESTION =
  "  Watch for AI clients you install later and offer to connect each one? (a macOS notification; nothing is edited without your yes)";

// Claude chat's Ocean plugin (T-328); the real ones unless a test passes its own.
type OnboardingChatPlugin = {
  added(): boolean | undefined;
  open(): ChatPluginOpen;
};

// What the projects step reads and writes (T-367); the real ones unless a test passes its own.
type OnboardingProjects = {
  accounts(): Promise<{ accounts: ClaudeAccount[]; active?: ClaudeAccount }>;
  labelAccount(account: ClaudeAccount, label: string): Promise<void>;
  warnings(): Promise<NameWarning[]>;
  link(
    name: string,
    id: string,
    account?: ClaudeAccount,
  ): Promise<{ conflict?: string }>;
  linkNew(
    name: string,
    category: string,
    account?: ClaudeAccount,
  ): Promise<unknown>;
};

export type StepDependencies = {
  setup(): Promise<void>;
  wrappers: OnboardingWrappers;
  clients: OnboardingClients;
  chatPlugin?: OnboardingChatPlugin;
  projects?: OnboardingProjects;
};

async function yes(io: OnboardingIO, question: string): Promise<boolean> {
  return (await io.ask(`${question} [Y/n] `, "y")).trim().toLowerCase() !== "n";
}

function describeClient(plan: ClientPlan): string {
  if (plan.status === "current") return "connected";
  if (plan.status === "change")
    return `will ${plan.ops.map((op) => `${op.kind} ${op.key}`).join(", ")} in ${plan.file}`;
  if (plan.status === "manual") return `hand edit needed (${plan.reason})`;
  if (plan.status === "unknown") return `unknown: ${plan.reason}`;
  return `${plan.status}: ${plan.reason}; fallback: ${plan.fallback}`;
}

// What each hook event does for the owner: the first two make the client call Ocean, the
// last two put what happened in a session into Ocean.
const HOOK_ROLE: Record<
  HookPlan["event"],
  { pillar: "trigger" | "capture"; does: string }
> = {
  SessionStart: {
    pillar: "trigger",
    does: "session-start hook loads Ocean's context",
  },
  UserPromptSubmit: {
    pillar: "trigger",
    does: "prompt hook routes each prompt to a skill",
  },
  SessionEnd: {
    pillar: "capture",
    does: "session-end hook records each finished session",
  },
  PreCompact: {
    pillar: "capture",
    does: "pre-compact hook keeps facts before a long chat is compacted",
  },
};

function hookLine(hook: HookPlan): string {
  const role = HOOK_ROLE[hook.event].does;
  if (hook.status === "current") return role;
  if (hook.status === "change") return `${role} (will add in ${hook.file})`;
  return `${role} (hand edit needed: ${hook.reason}${hook.snippet ? `; add ${hook.snippet}` : ""})`;
}

function nativeLine(item: NativePlan): string {
  if (item.status === "current") return `own memory governed: ${item.setting}`;
  if (item.status === "change")
    return `own memory: will set ${item.setting} in ${item.file}`;
  if (item.status === "manual")
    return `own memory: hand edit ${item.setting} in ${item.file} (${item.reason})`;
  if (item.status === "capture") return `own memory captured: ${item.reason}`;
  if (item.status === "harvest") return `own memory harvested: ${item.reason}`;
  return `own memory NOT captured (${item.reason})`;
}

function ago(ts: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(ts)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

// T-328 P5: one card per detected client — connect → trigger → capture → live. The capture
// lines are the consent: they say what flows into Ocean before the one question that allows it.
function clientCards(
  plans: ClientPlan[],
  hooks: HookPlan[],
  native: NativePlan[],
  lastCalls: Record<string, string>,
): string[] {
  const ids = [
    ...new Set([
      ...plans.map((plan) => plan.client),
      ...hooks.map((hook) => hook.client),
      ...native.map((item) => item.client),
    ]),
  ];
  const lines: string[] = [];
  const row = (pillar: string, items: string[]) =>
    items.forEach((item, index) => {
      lines.push(`    ${(index ? "" : pillar).padEnd(8)} ${item}`);
    });
  for (const id of ids) {
    const plan = plans.find((item) => item.client === id);
    const own = hooks.filter((hook) => hook.client === id);
    const memory = native.filter((item) => item.client === id);
    lines.push(`  ${plan?.label ?? id}`);
    row("connect", [plan ? describeClient(plan) : "n/a"]);
    const triggers = own
      .filter((hook) => HOOK_ROLE[hook.event].pillar === "trigger")
      .map(hookLine);
    if (!triggers.length && plan && ["current", "change"].includes(plan.status))
      triggers.push(
        "server instructions: the model calls Ocean when your work comes up",
      );
    row("trigger", triggers.length ? triggers : ["none"]);
    const captures = [
      ...own
        .filter((hook) => HOOK_ROLE[hook.event].pillar === "capture")
        .map(hookLine),
      ...memory.map(nativeLine),
    ];
    if (!memory.length && plan?.nativeMemory === "none")
      captures.push("it keeps no memory of its own");
    row("capture", captures.length ? captures : ["nothing"]);
    row("live", [
      lastCalls[id]
        ? `last Ocean call ${ago(lastCalls[id])} ago`
        : "no Ocean call recorded yet",
    ]);
  }
  return lines;
}

// T-296 §3.7: one consolidated review of every detected client (MCP entry, session hooks and
// native memory), one confirmation for all of them. Without a terminal nothing is written:
// client configs change only on an explicit yes.
function connectStep(clients: OnboardingClients): OnboardingStep {
  return {
    id: "connect",
    title: "Connect AI clients to Ocean (one review, one apply)",
    optional: false,
    // Drift of an approved client is repaired by `client sync`; only a new one needs a review.
    async reopen() {
      const approved = new Set(await clients.approved());
      const fresh = (await clients.plan())
        .filter(
          (plan) =>
            plan.installed &&
            plan.status === "change" &&
            !approved.has(plan.client),
        )
        .map((plan) => plan.client);
      return fresh.length
        ? `new client(s) to connect: ${fresh.join(", ")}`
        : null;
    },
    async run(io) {
      const plans = (await clients.plan()).filter((plan) => plan.installed);
      const hooks = await clients.hooks();
      const native = await clients.native();
      io.say(
        "  Per client: connect → trigger → capture → live. What is captured stays in ~/ocean on this machine.",
      );
      for (const line of clientCards(
        plans,
        hooks,
        native,
        (await clients.lastCalls?.()) ?? {},
      ))
        io.say(line);
      for (const plan of plans.filter((item) => item.status === "manual"))
        io.say(
          `  Hand edit for ${plan.label} (${plan.file}): add ${plan.snippet}`,
        );
      const pending = plans.filter((plan) => plan.status === "change");
      const pendingHooks = hooks.filter((hook) => hook.status === "change");
      const pendingNative = native.filter((item) => item.status === "change");
      const detectorPending = (await clients.detector?.())?.some(
        (plan) => plan.status === "change",
      );
      // Asked on its own, after the client changes, so declining it never blocks them.
      const offerDetector = async (batch?: string) => {
        if (!detectorPending || !clients.applyDetector) return;
        if (!io.interactive || !(await yes(io, DETECTOR_QUESTION))) return;
        for (const { result } of await clients.applyDetector(batch))
          io.say(`  client detector: ${result}`);
      };
      if (pending.length + pendingHooks.length + pendingNative.length === 0) {
        io.say("  Every client Ocean can wire is already connected.");
        await offerDetector();
        return "done";
      }
      if (!io.interactive) {
        io.say(
          "  Review: ocean clients plan   Apply: ocean clients apply --yes",
        );
        return "skipped";
      }
      io.say(
        "  Before each edit the whole config is saved next to it as <file>.ocean-backup-<batch>; `ocean uninstall` puts everything back.",
      );
      if (
        !(await yes(
          io,
          `  Apply these changes and allow the capture above (${pending.length} MCP entries, ${pendingHooks.length} session hooks, ${pendingNative.length} native-memory settings)?`,
        ))
      )
        return "skipped";
      const { batch, results } = await clients.apply(
        pending.map((plan) => plan.client),
      );
      for (const { client, event, result } of await clients.applyHooks(batch))
        io.say(`  ${client} ${event} hook: ${result}`);
      for (const { client, result } of await clients.applyNative(batch))
        io.say(`  ${client} native memory: ${result}`);
      await offerDetector(batch);
      io.say(`  Undo with: ocean clients restore --batch ${batch}`);
      for (const { client, result } of results) {
        if (result !== "written") {
          io.say(`  ${client}: ${result}`);
          continue;
        }
        const check = await clients.verify(client);
        io.say(
          `  ${client}: ${check.ok ? "PROVEN" : "NOT READY"} — ${check.detail}`,
        );
      }
      io.say(
        '  In-app check (you): restart each client, then ask it to call `ocean_ping` and `brain_search` for "Ocean".',
      );
      return "done";
    },
  };
}

// Claude chat (Desktop, claude.ai, phone) runs no hooks and drops MCP instructions, so Ocean's
// rule reaches it as a skill uploaded to the account (T-328). Uploading has no API: the one step
// left to the owner is an upload and a few clicks, set up here.
const realProjects: OnboardingProjects = {
  accounts: () => claudeAccounts(),
  labelAccount: (account, label) => setAccountLabel(account, label),
  warnings: () => projectDoctor(),
  link: (name, id, account) => linkProjectAlias(name, id, account),
  linkNew: (name, category, account) => linkNewProject(name, category, account),
};

const accountShort = (account: ClaudeAccount) =>
  `${account.id.slice(0, 8)} (org ${account.org.slice(0, 8)})`;

// T-367 P4: name the Claude accounts signed in here, then link each Claude project Ocean has
// no project for. Folder links need nothing from this step: they live in the registry on this
// Mac and every account sees them. Non-interactive runs only print the fixes.
function projectsStep(
  projects: OnboardingProjects = realProjects,
): OnboardingStep {
  const unlinked = async () =>
    (await projects.warnings()).filter(
      (warning) => warning.code === "UNLINKED_CLAUDE_PROJECT",
    );
  return {
    id: "projects",
    title:
      "Projects (which Claude account and which Ocean project each Claude project belongs to)",
    optional: false,
    async reopen() {
      const open = await unlinked();
      return open.length
        ? `${open.length} Claude project(s) are linked to no Ocean project`
        : null;
    },
    async run(io) {
      const view = await projects.accounts();
      if (!view.accounts.length)
        io.say("  No Claude Desktop account found; folder links need none.");
      for (const account of view.accounts) {
        io.say(
          `  Claude account ${accountShort(account)}  ${account.label ?? "(no label)"}${account.active ? "  ← signed in now" : ""}`,
        );
        if (account.label || !io.interactive) continue;
        const label = (
          await io.ask(
            "    Name this account (personal, org; blank to skip): ",
            "",
          )
        ).trim();
        if (label)
          await projects.labelAccount(account, label).catch((error) => {
            io.say(
              `    ${error instanceof Error ? error.message : String(error)}`,
            );
          });
      }
      const open = await unlinked();
      if (!open.length) {
        io.say("  Every Claude project is linked to an Ocean project.");
        return "done";
      }
      io.say(
        `  ${open.length} Claude project(s) are linked to no Ocean project:`,
      );
      if (!io.interactive) {
        for (const warning of open)
          io.say(`    ${warning.subject}: ${warning.fix}`);
        io.say("  Run: ocean onboard --reset projects");
        return "skipped";
      }
      let left = 0;
      for (const warning of open) {
        const answer = (
          await io.ask(
            `    "${warning.subject}": an Ocean project id to link it to, "new" to make one, blank to skip: `,
            "",
          )
        ).trim();
        if (!answer) {
          left += 1;
          continue;
        }
        try {
          if (answer === "new") {
            const category = (
              await io.ask(
                `    Category (${PROJECT_CATEGORIES.join("/")}): `,
                "",
              )
            ).trim();
            await projects.linkNew(warning.subject, category, view.active);
          } else {
            const result = await projects.link(
              warning.subject,
              answer,
              view.active,
            );
            if (result.conflict) {
              io.say(`    already belongs to project ${result.conflict}`);
              left += 1;
              continue;
            }
          }
          io.say("    linked.");
        } catch (error) {
          io.say(
            `    ${error instanceof Error ? error.message : String(error)}`,
          );
          left += 1;
        }
      }
      return left ? "skipped" : "done";
    },
  };
}

function chatPluginStep(
  chat: OnboardingChatPlugin = {
    added: () => chatPluginAdded(),
    open: () => openChatPluginSetup(),
  },
): OnboardingStep {
  return {
    id: "chat-plugin",
    title: "Claude chat (the ocean-memory skill in your Claude account)",
    optional: false,
    async reopen() {
      return chat.added() === false
        ? "the ocean-memory skill is not in your Claude account"
        : null;
    },
    async run(io) {
      if (chat.added() === true) {
        io.say(
          "  The ocean-memory skill is in your Claude account: every Claude chat asks Ocean first.",
        );
        return "done";
      }
      io.say(
        "  Claude chat runs on Anthropic's servers, so one step is yours: upload Ocean's skill to your Claude account.",
      );
      if (!io.interactive) {
        for (const step of CHAT_PLUGIN_STEPS) io.say(`    ${step}`);
        io.say("  Or run: ocean clients chat-plugin");
        return "skipped";
      }
      const opened = chat.open();
      if (opened.zip) io.say(`  Saved ${opened.zip}.`);
      if (opened.opened) io.say("  Claude is open.");
      for (const step of CHAT_PLUGIN_STEPS) io.say(`    ${step}`);
      if (!(await yes(io, `  Uploaded ${CHAT_SKILL_ZIP}?`))) return "skipped";
      if (chat.added() === false)
        io.say(
          "  Claude has not listed it yet; `ocean clients status` shows it once it has.",
        );
      return "done";
    },
  };
}

// A guided step prints the exact command instead of running it: these touch client
// configs, credentials or the user's own settings, which Ocean must not edit unasked.
function guided(
  id: string,
  title: string,
  lines: string[],
  optional = true,
): OnboardingStep {
  return {
    id,
    title,
    optional,
    async run(io) {
      lines.forEach((line) => {
        io.say(`    ${line}`);
      });
      return (await yes(io, "  Done, or will do it later?"))
        ? "done"
        : "skipped";
    },
  };
}

export function buildSteps(deps: StepDependencies): OnboardingStep[] {
  return [
    {
      id: "workspace",
      title: "Workspace (folders, default profile, permissions)",
      optional: false,
      async run() {
        await deps.setup();
        return "done";
      },
    },
    {
      id: "identity",
      title: "Identity (who Ocean works for)",
      optional: true,
      async run(io) {
        const name = (await io.ask("  Your name: ", "")).trim();
        const role = (await io.ask("  Your role: ", "")).trim();
        const language = (await io.ask("  Preferred language: ", "")).trim();
        if (!name && !role && !language) return "skipped";
        await writeFile(
          oceanPath(PERSONAL_DIR, "identity.md"),
          `# Identity\n\n- Name: ${name}\n- Role: ${role}\n- Language: ${language}\n`,
          { flag: "wx" },
        ).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
          io.say("  identity.md already exists; left unchanged.");
        });
        return "done";
      },
    },
    {
      id: "interests",
      title: "Goals and interests (proposed for your review)",
      optional: true,
      async run(io) {
        const answers: OnboardingAnswers = {};
        for (const { key, question } of ONBOARDING_QUESTIONS)
          answers[key] = (await io.ask(`  ${question} `, "")).trim();
        if (!Object.values(answers).some(Boolean)) return "skipped";
        const result = await onboard(answers);
        const count = result.facts.length + result.interests.proposed.length;
        io.say(
          count
            ? `  ${count} proposal(s) wait for review: ocean memory review`
            : "  Nothing new to propose.",
        );
        return "done";
      },
    },
    {
      id: "clients",
      title: "AI clients (which CLIs Ocean observes)",
      optional: false,
      async run(io) {
        for (const client of await deps.wrappers.wrapperStatus()) {
          const state = client.enabled ? "enabled" : "disabled";
          io.say(`  ${client.id.padEnd(12)} ${state}`);
          if (!io.interactive) continue;
          const enable = await yes(io, `  Observe ${client.id}?`);
          if (enable !== client.enabled)
            await deps.wrappers.setProviderEnabled(client.id, enable);
        }
        await deps.wrappers.syncProviderWrappers();
        return "done";
      },
    },
    {
      id: "skills",
      title: "Skills (one store in Ocean, clients hold copies)",
      optional: false,
      async run(io) {
        const core = await syncCoreSkills(undefined, { keepNewer: true });
        io.say(
          `  Core skills: ${core.flatMap((item) => item.copied).length} copied to clients.`,
        );
        const plan = await copyClientSkills({});
        const pending = plan.actions.filter((a) => a.action !== "synchronized");
        if (pending.length === 0) {
          io.say("  Clients already hold a copy of every hub skill.");
          return "done";
        }
        io.say(
          `  ${pending.length} client skill copies are out of date (originals are backed up).`,
        );
        if (!io.interactive) {
          io.say("  Run: ocean skill copy --apply");
          return "skipped";
        }
        if (!(await yes(io, "  Apply now?"))) return "skipped";
        const applied = await copyClientSkills({ apply: true });
        io.say(`  Copied. Backup: ${applied.backup ?? "none needed"}`);
        return "done";
      },
    },
    {
      id: "shell",
      title: "Shell integration",
      optional: false,
      async run(io) {
        io.say(
          `  Shim directory on PATH via ${await deps.wrappers.installShellIntegration()}`,
        );
        return "done";
      },
    },
    connectStep(deps.clients),
    chatPluginStep(deps.chatPlugin),
    projectsStep(deps.projects),
    guided("auth", "Provider authentication", [
      "Run: ocean auth",
      "Credentials stay in the OS keychain or environment, never in files.",
    ]),
    guided("browser", "Browser capability", ["Run: ocean browser"]),
    {
      id: "obsidian",
      title: "Obsidian vault",
      optional: true,
      async run(io) {
        const vault = (
          await io.ask("  Vault path (blank to skip): ", "")
        ).trim();
        if (!vault) return "skipped";
        const result = await connectObsidianVault(vault, "read-only");
        io.say(`  Connected ${result.vaultPath} (${result.noteCount} notes)`);
        return "done";
      },
    },
    guided("hooks", "SessionStart auto-sync hook", [
      "Add before the exec in your session-bootstrap hook:",
      'node "$HOME/ocean/kernel/packages/cli/dist/main.js" client sync >/dev/null 2>&1 &',
    ]),
    guided("service", "Background service and schedules", [
      "Run: ocean service   (and ocean schedule for recurring jobs)",
    ]),
    {
      id: "verify",
      title: "Verify",
      optional: false,
      async run(io) {
        const findings = await deps.wrappers.wrapperDoctor();
        // PATH is read from this process, which predates the profile edit made in the
        // shell step, so that one finding only means "open a new terminal".
        const pathNote = findings.filter((finding) =>
          finding.includes("not on PATH"),
        );
        const blocking = findings.filter(
          (finding) => !pathNote.includes(finding),
        );
        pathNote.forEach(() => {
          io.say("  Open a new terminal so the shim directory is on PATH.");
        });
        blocking.forEach((finding) => {
          io.say(`  NOT READY: ${finding}`);
        });
        if (findings.length === 0)
          io.say(
            "  PROVEN: wrappers configured, binaries resolve outside the shim directory.",
          );
        if (blocking.length > 0) {
          io.say("  Fix the above, then run: ocean onboard --reset verify");
          return "skipped";
        }
        io.say("  Also run: ocean doctor");
        return "done";
      },
    },
  ];
}
