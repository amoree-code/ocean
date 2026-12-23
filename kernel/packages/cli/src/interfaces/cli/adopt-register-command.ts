import { parseGithubUrl } from "@ocean/connect/adopt/github-url.js";
import {
  type PlanOptions,
  planRegistration,
  type RegisterKind,
  type RegisterPlan,
} from "@ocean/connect/adopt/register.js";
import { createDefaultMarketplace } from "@ocean/connect/install/default-marketplace.js";
import {
  addToProfileList,
  editableProfile,
} from "@ocean/core/profiles/profile-scope.js";
import { oceanRoot } from "@ocean/core/shared/paths.js";
import { isPaused } from "@ocean/work/runs/decision/pause.js";
import { routeAction } from "@ocean/work/runs/decision/route.js";
import { loadAcceptedRules } from "@ocean/work/runs/decision/rules.js";
import { openSessionStore } from "@ocean/work/sessions/session-store.js";

export const registerUsage =
  "Usage: ocean adopt register <owner__repo | github-url> --profile <name>[,<name>...] [--skill <folder>] [--kind skill|mcp|computer|tts|stt] [--server-json <file>] [--json]\n       ocean adopt register <owner__repo> --url http://127.0.0.1:<port> --protocol openai|piper|whisper --lang <ar|en|ar,en> [--voice <name>] [--model <name>] [--json]";

const SESSION = "cli-adopt";

export function values(args: string[], flag: string): string[] {
  return args.flatMap((arg, index) =>
    arg === flag && args[index + 1] ? [args[index + 1]] : [],
  );
}

export type RegisterOutcome = {
  plan: RegisterPlan;
  description: string[];
  profiles: string[];
} & (
  | { queued: true; actionId: string; reasons: string[] }
  | {
      queued: false;
      status: string;
      previous?: string;
      listed: { profile: string; added: boolean }[];
    }
);

// Plans a registration, asks the decision engine, and installs once the owner has approved. The
// approval item is bound to the exact content digest, so a changed payload is a new question.
// `update` only changes the wording of the item: it is the same operation.
export async function registerCapability(
  slug: string,
  options: PlanOptions,
  update?: { fromVersion: string },
): Promise<RegisterOutcome> {
  const { profiles } = options;
  // Every profile must be editable before anything is staged, queued or installed.
  for (const profile of profiles) await editableProfile(profile);
  const plan = await planRegistration(slug, options);
  const { manifest } = plan;

  const store = await openSessionStore();
  let routed: ReturnType<typeof routeAction>;
  try {
    routed = routeAction(
      store,
      SESSION,
      {
        profile: SESSION,
        op: "capability.install",
        target: `${update ? `update ${update.fromVersion} to ` : ""}${manifest.name}@${manifest.version} ${plan.voice ? `${plan.kind === "voice" && (plan.manifest.spec as { slot?: string }).slot === "stt" ? "transcribing" : "speaking"} through ${plan.voice.url}` : `for profiles ${profiles.join(", ")}`}`,
        identifier: manifest.integrity.sha256,
        projectId: null,
        confidence: "high",
      },
      {
        rules: loadAcceptedRules(),
        paused: isPaused(SESSION),
        cwd: oceanRoot(),
      },
    );
  } finally {
    store.close();
  }

  const description = [
    ...(update ? [`update from ${update.fromVersion}`] : []),
    `${plan.repo} @ ${plan.sha.slice(0, 7)}: ${plan.kind} ${manifest.name}`,
    ...plan.summary.map((line) => `  - ${line}`),
    plan.kind === "voice"
      ? "  - offered in the companion's Settings > Voice; nothing uses it until you choose it there"
      : `  - listed in the profile(s): ${profiles.join(", ")} (${plan.profileField})`,
  ];
  if (routed.kind === "queued")
    return {
      plan,
      description,
      profiles,
      queued: true,
      actionId: routed.decision.action.id,
      reasons: routed.decision.reasons,
    };

  const marketplace = createDefaultMarketplace({
    indexFiles: [plan.indexFile],
    // The owner's approval above was the consent; the marketplace still scans, verifies the
    // digest and refuses flagged text.
    consent: async () => true,
  });
  const installed = await marketplace.install(manifest.name, manifest.version, {
    origin: "adopted",
    adoptedFrom: {
      repo: plan.repo,
      sha: plan.sha,
      ...(plan.folder ? { folder: plan.folder } : {}),
      ...(plan.slot ? { slot: plan.slot } : {}),
      ...(plan.serverJson ? { serverJson: plan.serverJson } : {}),
      ...(plan.voice ? { voice: plan.voice } : {}),
    },
    profiles,
  });
  const listed: { profile: string; added: boolean }[] = [];
  for (const profile of profiles) {
    const { added } = await addToProfileList(
      profile,
      plan.profileField,
      plan.profileEntry,
    );
    listed.push({ profile, added });
  }
  return {
    plan,
    description,
    profiles,
    queued: false,
    status: installed.status,
    ...("previous" in installed && installed.previous
      ? { previous: installed.previous }
      : {}),
    listed,
  };
}

export function printOutcome(outcome: RegisterOutcome, json: boolean): void {
  const { manifest } = outcome.plan;
  if (outcome.queued) {
    if (json)
      console.log(
        JSON.stringify({
          ok: false,
          queued: true,
          actionId: outcome.actionId,
          reasons: outcome.reasons,
          capability: manifest.name,
          summary: outcome.plan.summary,
        }),
      );
    else
      console.log(
        [
          ...outcome.description,
          "",
          `Waiting for your approval (${outcome.actionId}). Approve it in the Ocean app, then run the same command again.`,
        ].join("\n"),
      );
    return;
  }
  if (json)
    console.log(
      JSON.stringify({
        ok: true,
        name: manifest.name,
        version: manifest.version,
        status: outcome.status,
        kind: outcome.plan.kind,
        listed: outcome.listed,
      }),
    );
  else
    console.log(
      [
        ...outcome.description,
        "",
        `${outcome.status}: ${manifest.name}@${manifest.version}${outcome.previous ? ` (was ${outcome.previous})` : ""}`,
        ...outcome.listed.map(
          (item) =>
            `${item.added ? "listed in" : "already listed in"} profile ${item.profile}`,
        ),
      ].join("\n"),
    );
}

// `ocean adopt register`: puts an adopted repository into the marketplace pipeline and into the
// profiles the owner names. The install needs the owner's approval (one queue item, bound to the
// exact content digest): the first run queues it and stops, the second, after approval, installs.
// Nothing is installed or listed before then.
export async function runRegisterCommand(args: string[]): Promise<void> {
  const valued = [
    "--profile",
    "--skill",
    "--kind",
    "--server-json",
    "--url",
    "--protocol",
    "--lang",
    "--voice",
    "--model",
  ];
  const known = [...valued, "--json"];
  const flags = args.filter((arg) => arg.startsWith("--"));
  const positional = args.filter(
    (arg, index) => !arg.startsWith("--") && !valued.includes(args[index - 1]),
  );
  if (flags.some((flag) => !known.includes(flag)) || positional.length !== 1)
    throw new Error(registerUsage);
  const profiles = [
    ...new Set(
      values(args, "--profile").flatMap((value) =>
        value.split(",").filter(Boolean),
      ),
    ),
  ];
  const [url, protocol, lang, voice, model] = [
    "--url",
    "--protocol",
    "--lang",
    "--voice",
    "--model",
  ].map((flag) => values(args, flag)[0]);
  const speaks = Boolean(url || protocol || lang || voice || model);
  if (!profiles.length && !speaks)
    throw new Error(
      `name the profile(s) that may use it: --profile <name>. An adopted capability loads only where a profile lists it.\n${registerUsage}`,
    );
  const kindFlag = values(args, "--kind")[0];
  if (
    kindFlag &&
    kindFlag !== "skill" &&
    kindFlag !== "mcp" &&
    kindFlag !== "computer" &&
    kindFlag !== "tts" &&
    kindFlag !== "stt"
  )
    throw new Error("--kind must be skill, mcp, computer, tts or stt");
  const slug = positional[0].includes("/")
    ? parseGithubUrl(positional[0]).slug
    : positional[0];
  const outcome = await registerCapability(slug, {
    profiles,
    ...(speaks
      ? {
          voice: {
            url: url ?? "",
            protocol: protocol ?? "",
            languages: (lang ?? "").split(",").filter(Boolean),
            ...(voice ? { voice } : {}),
            ...(model ? { model } : {}),
          },
        }
      : {}),
    ...(kindFlag ? { kind: kindFlag as RegisterKind } : {}),
    ...(values(args, "--skill")[0]
      ? { skill: values(args, "--skill")[0] }
      : {}),
    ...(values(args, "--server-json")[0]
      ? { serverJson: values(args, "--server-json")[0] }
      : {}),
  });
  printOutcome(outcome, args.includes("--json"));
  if (outcome.queued) process.exitCode = 2;
}
