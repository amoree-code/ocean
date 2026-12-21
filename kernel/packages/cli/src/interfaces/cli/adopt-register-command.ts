import { parseGithubUrl } from "@ocean/connect/adopt/github-url.js";
import {
  type PlanOptions,
  planRegistration,
  type RegisterKind,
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
  "Usage: ocean adopt register <owner__repo | github-url> --profile <name>[,<name>...] [--skill <folder>] [--kind skill|mcp] [--json]";

const SESSION = "cli-adopt";

function values(args: string[], flag: string): string[] {
  return args.flatMap((arg, index) =>
    arg === flag && args[index + 1] ? [args[index + 1]] : [],
  );
}

// `ocean adopt register`: puts an adopted repository into the marketplace pipeline and into the
// profiles the owner names. The install needs the owner's approval (one queue item, bound to the
// exact content digest and the profile list): the first run queues it and stops, the second, after
// approval, installs. Nothing is installed or listed before then.
export async function runRegisterCommand(args: string[]): Promise<void> {
  const known = ["--profile", "--skill", "--kind", "--json"];
  const flags = args.filter((arg) => arg.startsWith("--"));
  const positional = args.filter(
    (arg, index) =>
      !arg.startsWith("--") &&
      !["--profile", "--skill", "--kind"].includes(args[index - 1]),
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
  if (!profiles.length)
    throw new Error(
      `name the profile(s) that may use it: --profile <name>. An adopted capability loads only where a profile lists it.\n${registerUsage}`,
    );
  const kindFlag = values(args, "--kind")[0];
  if (kindFlag && kindFlag !== "skill" && kindFlag !== "mcp")
    throw new Error("--kind must be skill or mcp");
  const slug = positional[0].includes("/")
    ? parseGithubUrl(positional[0]).slug
    : positional[0];

  // Every profile must be editable before anything is staged, queued or installed.
  for (const profile of profiles) await editableProfile(profile);

  const options: PlanOptions = {
    profiles,
    ...(kindFlag ? { kind: kindFlag as RegisterKind } : {}),
    ...(values(args, "--skill")[0]
      ? { skill: values(args, "--skill")[0] }
      : {}),
  };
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
        target: `${manifest.name}@${manifest.version} for profiles ${profiles.join(", ")}`,
        // The approval covers this exact content: a changed payload is a new question.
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
    `${plan.repo} @ ${plan.sha.slice(0, 7)}: ${plan.kind} ${manifest.name}`,
    ...plan.summary.map((line) => `  - ${line}`),
    `  - listed in the profile(s): ${profiles.join(", ")} (${plan.profileField})`,
  ];

  if (routed.kind === "queued") {
    if (args.includes("--json"))
      console.log(
        JSON.stringify({
          ok: false,
          queued: true,
          actionId: routed.decision.action.id,
          reasons: routed.decision.reasons,
          capability: manifest.name,
          summary: plan.summary,
        }),
      );
    else
      console.log(
        [
          ...description,
          "",
          `Waiting for your approval (${routed.decision.action.id}). Approve it in the Ocean app, then run the same command again.`,
        ].join("\n"),
      );
    process.exitCode = 2;
    return;
  }

  const marketplace = createDefaultMarketplace({
    indexFiles: [plan.indexFile],
    // The owner's approval above was the consent; the marketplace still scans, verifies the
    // digest and refuses flagged text.
    consent: async () => true,
  });
  const installed = await marketplace.install(manifest.name, manifest.version, {
    origin: "adopted",
    adoptedFrom: { repo: plan.repo, sha: plan.sha },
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
  if (args.includes("--json"))
    console.log(
      JSON.stringify({ ok: true, ...installed, kind: plan.kind, listed }),
    );
  else
    console.log(
      [
        ...description,
        "",
        `${installed.status}: ${manifest.name}@${manifest.version}`,
        ...listed.map(
          (item) =>
            `${item.added ? "listed in" : "already listed in"} profile ${item.profile}`,
        ),
      ].join("\n"),
    );
}
