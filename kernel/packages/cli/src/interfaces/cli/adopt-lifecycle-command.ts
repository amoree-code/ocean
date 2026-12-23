import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { parseGithubUrl } from "@ocean/connect/adopt/github-url.js";
import {
  adoptedCopy,
  assertSlug,
  registrationDir,
} from "@ocean/connect/adopt/register.js";
import { readHeadSha } from "@ocean/connect/adopt/safe-clone.js";
import {
  refreshAdoptedCopy,
  type TreeDiff,
} from "@ocean/connect/adopt/update.js";
import {
  createDefaultMarketplace,
  marketplacePaths,
} from "@ocean/connect/install/default-marketplace.js";
import { type LockEntry, readLock } from "@ocean/connect/install/lock.js";
import {
  listedInProfiles,
  removeFromProfileList,
} from "@ocean/core/profiles/profile-scope.js";
import {
  printOutcome,
  type RegisterOutcome,
  registerCapability,
  values,
} from "./adopt-register-command.js";

export const updateUsage =
  "Usage: ocean adopt update <owner__repo | github-url> [--json]";
export const removeUsage =
  "Usage: ocean adopt remove <owner__repo | github-url> [--skill <folder> | --all] [--delete-copy] [--json]";

function parse(
  args: string[],
  known: string[],
  valued: string[],
  usage: string,
) {
  const flags = args.filter((arg) => arg.startsWith("--"));
  const positional = args.filter(
    (arg, index) => !arg.startsWith("--") && !valued.includes(args[index - 1]),
  );
  if (flags.some((flag) => !known.includes(flag)) || positional.length !== 1)
    throw new Error(usage);
  const slug = positional[0].includes("/")
    ? parseGithubUrl(positional[0]).slug
    : positional[0];
  assertSlug(slug);
  const [owner, ...rest] = slug.split("__");
  return {
    slug,
    repo: `${owner}/${rest.join("__")}`,
    json: flags.includes("--json"),
  };
}

async function adoptedEntries(repo: string): Promise<[string, LockEntry][]> {
  const lock = await readLock(marketplacePaths().lock);
  return Object.entries(lock.installed).filter(
    ([, entry]) =>
      entry.origin === "adopted" && entry.adoptedFrom?.repo === repo,
  );
}

// A path from the repository is untrusted text: it is shown bounded and without control or
// formatting characters, never as part of a sentence a model could take for an instruction.
const shown = (rel: string) =>
  rel.replace(/[\p{Cc}\p{Cf}]/gu, "?").slice(0, 80);

export function diffLines(diff: TreeDiff): string[] {
  const group = (label: string, files: string[]) =>
    files.length
      ? [
          `  ${label} (${files.length}): ${files.slice(0, 8).map(shown).join(", ")}${files.length > 8 ? ", ..." : ""}`,
        ]
      : [];
  return [
    `  ${diff.added.length} added, ${diff.removed.length} removed, ${diff.changed.length} changed; ${(diff.bytesBefore / 1024).toFixed(0)} KB to ${(diff.bytesAfter / 1024).toFixed(0)} KB`,
    ...group("added", diff.added),
    ...group("removed", diff.removed),
    ...group("changed", diff.changed),
  ];
}

// `ocean adopt update <repo>`: fetch the repository's newest commit; when it moved, show which
// files changed (names and sizes, never the text) and make it the adopted copy, then ask for
// approval of the new content like a first registration. The installed version keeps running
// until that approval. Run it again after approving.
export async function runUpdateCommand(args: string[]): Promise<void> {
  const { slug, repo, json } = parse(args, ["--json"], [], updateUsage);
  const entries = await adoptedEntries(repo);
  if (!entries.length)
    throw new Error(
      `nothing adopted from ${repo} is installed; register it first: ocean adopt register ${slug} --profile <name>`,
    );
  const copy = adoptedCopy(slug);
  if (!existsSync(copy))
    throw new Error(`${slug} is not adopted: no folder at ${copy}`);
  const lines: string[] = [];
  const copySha = await readHeadSha(copy);
  // A copy already ahead of what is installed is an update waiting for approval: do not fetch
  // again, go on to the approval.
  if (entries.every(([, entry]) => entry.adoptedFrom?.sha === copySha)) {
    const refreshed = await refreshAdoptedCopy(slug);
    if (refreshed.status === "unchanged") {
      console.log(
        json
          ? JSON.stringify({ ok: true, status: "up-to-date", sha: copySha })
          : `${repo} is up to date at ${copySha.slice(0, 7)}`,
      );
      return;
    }
    lines.push(
      `${repo}: ${refreshed.from.slice(0, 7)} to ${refreshed.to.slice(0, 7)}`,
      ...diffLines(refreshed.diff),
      ...(refreshed.slotBefore !== refreshed.slotAfter
        ? [
            `  the slot it looks like changed: ${refreshed.slotBefore} to ${refreshed.slotAfter}`,
          ]
        : []),
      `  the previous copy is kept in ${refreshed.previousCopy}`,
      "  the repository note in 05-knowledge/repos/ was not changed",
    );
  }
  const outcomes: RegisterOutcome[] = [];
  for (const [, entry] of entries) {
    if (entry.adoptedFrom?.sha === (await readHeadSha(copy))) continue;
    const kind =
      entry.manifest.kind === "voice"
        ? (entry.manifest.spec as { slot?: string }).slot === "stt"
          ? "stt"
          : "tts"
        : entry.adoptedFrom?.slot === "computer"
          ? "computer"
          : entry.manifest.kind === "mcp"
            ? "mcp"
            : "skill";
    if (kind === "skill" && !entry.adoptedFrom?.folder)
      throw new Error(
        `${entry.manifest.name} was registered without a recorded skill folder; remove it and register it again`,
      );
    outcomes.push(
      await registerCapability(
        slug,
        {
          kind,
          profiles: entry.profiles ?? [],
          ...(entry.adoptedFrom?.folder
            ? { skill: entry.adoptedFrom.folder }
            : {}),
          ...(entry.adoptedFrom?.serverJson
            ? { serverJson: entry.adoptedFrom.serverJson }
            : {}),
          ...(entry.adoptedFrom?.voice
            ? { voice: entry.adoptedFrom.voice }
            : {}),
        },
        { fromVersion: entry.manifest.version },
      ),
    );
  }
  if (json) {
    for (const outcome of outcomes) printOutcome(outcome, true);
  } else {
    if (lines.length) console.log(lines.join("\n"), "\n");
    for (const outcome of outcomes) printOutcome(outcome, false);
  }
  if (outcomes.some((outcome) => outcome.queued)) process.exitCode = 2;
}

// `ocean adopt remove <repo>`: uninstall what was registered from it and take it out of every
// profile that lists it, including a profile the owner edited by hand. The adopted copy and the
// repository note stay unless --delete-copy; the note always stays.
export async function runRemoveCommand(args: string[]): Promise<void> {
  const { slug, repo, json } = parse(
    args,
    ["--skill", "--all", "--delete-copy", "--json"],
    ["--skill"],
    removeUsage,
  );
  const entries = await adoptedEntries(repo);
  if (!entries.length)
    throw new Error(`nothing adopted from ${repo} is installed`);
  const folder = values(args, "--skill")[0];
  const all = args.includes("--all");
  const chosen = folder
    ? entries.filter(([, entry]) => entry.adoptedFrom?.folder === folder)
    : entries;
  if (folder && !chosen.length)
    throw new Error(
      `no registered skill folder ${folder}; installed from ${repo}: ${entries.map(([name]) => name).join(", ")}`,
    );
  if (!folder && entries.length > 1 && !all)
    throw new Error(
      `${repo} has ${entries.length} registered capabilities (${entries.map(([name]) => name).join(", ")}); pick one with --skill <folder> or remove them all with --all`,
    );
  const deleteCopy = args.includes("--delete-copy");
  if (deleteCopy && chosen.length !== entries.length)
    throw new Error(
      "--delete-copy needs every capability of the repository removed too: add --all",
    );

  const marketplace = createDefaultMarketplace({ consent: async () => true });
  const removed: { name: string; profiles: string[] }[] = [];
  for (const [name, entry] of chosen) {
    const field = entry.manifest.kind === "mcp" ? "mcp" : "skills";
    const value =
      field === "mcp"
        ? entry.manifest.name
        : String((entry.manifest.spec as { directory?: unknown }).directory);
    await marketplace.uninstall(name);
    // Every profile that lists it, not only the ones the lock remembers.
    // A voice is in no profile: removing it from the lock takes it out of Settings > Voice.
    const profiles =
      entry.manifest.kind === "voice"
        ? []
        : ((await listedInProfiles(field)).get(value) ?? []);
    for (const profile of profiles)
      await removeFromProfileList(profile, field, value);
    removed.push({ name, profiles });
  }
  const left = await adoptedEntries(repo);
  if (!left.length)
    await rm(registrationDir(slug), { recursive: true, force: true });
  if (deleteCopy) await rm(adoptedCopy(slug), { recursive: true, force: true });

  if (json)
    console.log(JSON.stringify({ ok: true, removed, copyDeleted: deleteCopy }));
  else
    console.log(
      [
        ...removed.map(
          (item) =>
            `removed ${item.name}${item.profiles.length ? `; taken out of profile ${item.profiles.join(", ")}` : ""}`,
        ),
        deleteCopy
          ? `deleted the adopted copy; the note in 05-knowledge/repos/ stays`
          : `the adopted copy (${adoptedCopy(slug)}) and the repository note stay`,
      ].join("\n"),
    );
}
