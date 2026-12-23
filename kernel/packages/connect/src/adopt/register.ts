import { existsSync, lstatSync, readFileSync } from "node:fs";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type CapabilityManifest,
  capabilityManifestSchema,
} from "@ocean/core/domain/capabilities/capability-manifest.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";
import { createMcpAdapter } from "../adapters/mcp-adapter.js";
import {
  expectDirectoryName,
  markdownTexts,
} from "../adapters/owned-directory.js";
import { parseVoiceSpec } from "../adapters/voice-adapter.js";
import { contentDigest } from "../capability/content-digest.js";
import { runnerCommand } from "../mcp/mcp-launch.js";
import { scanText } from "../security/description-scan.js";
import { detectSlot, walkRepo } from "./detect-slot.js";
import { readHeadSha } from "./safe-clone.js";
import { installedVoices } from "./voices.js";

// `ocean adopt register` (T-368 PR 2): turns an adopted copy into a marketplace capability. This
// file only plans: it stages a payload, builds and checks the manifest, scans what a model would
// read, and writes a per-adoption index. Nothing is installed here; installing waits for the
// owner's approval (the CLI routes it through the decision engine).

const SLUG = /^[a-z0-9][a-z0-9-]{0,38}__[a-z0-9._-]{1,100}$/;
const MAX_PAYLOAD_BYTES = 20 * 1024 * 1024;

// `computer` is an MCP server that drives this computer: registered like one, but hidden from
// every client unless it is allowed by name.
export type RegisterKind = "skill" | "mcp" | "computer" | "tts" | "stt";

export type RegisterPlan = {
  slug: string;
  repo: string;
  sha: string;
  // The capability kind that is installed (a computer server is an `mcp` one).
  kind: "skill" | "mcp" | "voice";
  slot?: "computer";
  voice?: PlanOptions["voice"];
  // The launch spec the owner supplied instead of the repository's own server.json.
  serverJson?: string;
  // The skill folder that was registered ("." for the root); absent for an MCP server.
  folder?: string;
  manifest: CapabilityManifest;
  indexFile: string;
  // The name the capability is listed under in a profile: a skill's hub folder, or an MCP
  // server's capability name.
  profileEntry: string;
  profileField: "skills" | "mcp";
  // What the owner is told before approving, one line each.
  summary: string[];
};

export const adoptedCopy = (slug: string) =>
  oceanPath(SYSTEM_DIR, "adopted", slug);
export const registrationDir = (slug: string) =>
  oceanPath(SYSTEM_DIR, "market", "adopted", slug);

export function assertSlug(slug: string): string {
  if (!SLUG.test(slug) || slug.includes(".."))
    throw new Error(
      `${JSON.stringify(slug.slice(0, 60))} is not an adopted repository folder name (owner__repo); see bridge/adopted/`,
    );
  return slug;
}

// Folders that hold a SKILL.md, as paths relative to the copy ("." is the root).
function skillCandidates(copy: string): string[] {
  return walkRepo(copy)
    .files.filter((entry) => /(^|\/)SKILL\.md$/.test(entry.rel))
    .map((entry) => path.posix.dirname(entry.rel))
    .filter((dir) => dir === "." || dir.split("/").length <= 3)
    .sort();
}

const skipGit = (source: string) => path.basename(source) !== ".git";

async function stage(from: string, to: string): Promise<number> {
  await rm(to, { recursive: true, force: true });
  await mkdir(path.dirname(to), { recursive: true });
  await cp(from, to, {
    recursive: true,
    filter: skipGit,
    verbatimSymlinks: true,
  });
  const walked = walkRepo(to);
  if (walked.bytes > MAX_PAYLOAD_BYTES)
    throw new Error(
      `the payload is ${(walked.bytes / 1024 / 1024).toFixed(0)} MB, over the ${MAX_PAYLOAD_BYTES / 1024 / 1024} MB limit for a registered capability`,
    );
  return walked.files.length;
}

const lower = (text: string) => text.toLowerCase();
const part = (text: string) => lower(text).replace(/[^a-z0-9._-]/g, "-");

function nameFor(owner: string, repo: string, directory?: string): string {
  const tail = directory ? `${part(repo)}.${part(directory)}` : part(repo);
  return `io.github.${lower(owner)}/${tail}`;
}

export type PlanOptions = {
  kind?: RegisterKind;
  // For a repository with several skills: which folder ("." for the root).
  skill?: string;
  // A registry-format server.json the owner wrote or read, used instead of the repository's own
  // (a repository with none, such as a computer-control app, cannot be registered without it).
  serverJson?: string;
  // For a speech repository (tts or stt): the server the owner already runs from it.
  voice?: {
    url: string;
    protocol: string;
    languages: string[];
    voice?: string;
    model?: string;
  };
  profiles: string[];
};

export async function planRegistration(
  slug: string,
  options: PlanOptions,
): Promise<RegisterPlan> {
  assertSlug(slug);
  const copy = adoptedCopy(slug);
  if (!existsSync(copy))
    throw new Error(`${slug} is not adopted: no folder at ${copy}`);
  const [ownerPart, ...repoParts] = slug.split("__");
  const owner = ownerPart;
  const repo = repoParts.join("__");
  const sha = await readHeadSha(copy);
  const walk = walkRepo(copy);
  const detection = detectSlot(copy, undefined, walk);

  const requested = options.kind ?? detection.slot;
  // Voice activity detection is only ever a weak signal, so such a repository reads as reference.
  if (
    requested === "vad" ||
    (requested === "reference" &&
      detection.maybe.some((line) => line.startsWith("vad:")))
  )
    throw new Error(
      `${owner}/${repo} looks like voice activity detection, and Ocean does not register one: that would hand the always-open microphone to another program. The companion has its own, the "Speech detector" download in Settings > Voice. If it really is something else, say so with --kind skill, mcp, computer, tts or stt.`,
    );
  if (requested === "reference")
    throw new Error(
      `${owner}/${repo} is knowledge only (slot reference): there is nothing to register. Its note is in 05-knowledge/repos/.`,
    );
  const speech =
    requested === "tts" || requested === "stt" ? requested : undefined;
  if (speech) {
    if (!options.voice)
      throw new Error(
        `${owner}/${repo} is a ${speech === "tts" ? "voice" : "speech-to-text server"}: start its server yourself, then pass --url http://127.0.0.1:<port> --protocol ${speech === "tts" ? "openai|piper" : "openai|whisper"} --lang <ar|en|ar,en>. Ocean does not install or start it.`,
      );
    if (options.profiles.length)
      throw new Error(
        "a voice is chosen in the companion's Settings > Voice, not by profile: leave --profile out",
      );
    // Both slots are named after the repository: never let one silently replace the other.
    const taken = (await installedVoices()).find(
      (item) => item.name === nameFor(owner, repo) && item.slot !== speech,
    );
    if (taken)
      throw new Error(
        `${owner}/${repo} is already registered as ${taken.slot}; remove it first (ocean adopt remove ${slug}) to register it as ${speech}`,
      );
  } else if (options.voice)
    throw new Error("--url only applies to a voice (tts or stt)");
  // A repository that looks like it drives the computer is registered as such even when the
  // owner says mcp: the extra gate only ever hides it.
  const computer =
    requested === "computer" ||
    (requested === "mcp" &&
      (detection.slot === "computer" || detection.also.includes("computer")));
  const kind: "skill" | "mcp" | "voice" =
    requested === "skill" ? "skill" : speech ? "voice" : "mcp";
  if (options.serverJson && kind !== "mcp")
    throw new Error("--server-json only applies to an MCP or computer server");

  const outDir = registrationDir(slug);
  const payload = path.join(outDir, "payload");
  let manifestBase: Omit<
    CapabilityManifest,
    "integrity" | "source" | "version" | "engines"
  >;
  let profileEntry: string;
  let summary: string[];
  let skillDirectory: string | undefined;
  let chosenFolder: string | undefined;

  if (kind === "skill") {
    const candidates = skillCandidates(copy);
    if (!candidates.length)
      throw new Error(
        `${owner}/${repo} has no SKILL.md to register as a skill`,
      );
    const chosen =
      options.skill ?? (candidates.length === 1 ? candidates[0] : undefined);
    if (!chosen)
      throw new Error(
        `${owner}/${repo} holds ${candidates.length} skills; pick one with --skill <folder>: ${candidates.join(", ")}`,
      );
    if (!candidates.includes(chosen))
      throw new Error(
        `${chosen} is not a skill folder of ${owner}/${repo}; the choices are ${candidates.join(", ")}`,
      );
    chosenFolder = chosen;
    skillDirectory = chosen === "." ? undefined : chosen;
    const files = await stage(
      chosen === "." ? copy : path.join(copy, chosen),
      payload,
    );
    const hubName = expectDirectoryName(
      part(chosen === "." ? repo : path.posix.basename(chosen)),
      "skill folder name",
    );
    profileEntry = hubName;
    manifestBase = {
      kind: "skill",
      name: nameFor(owner, repo, skillDirectory),
      description: `Skill adopted from github.com/${owner}/${repo} at ${sha.slice(0, 7)}`,
      permissions: {
        filesystem: { read: [], write: [] },
        network: [],
        env: [],
        exec: [],
      },
      spec: { directory: hubName },
    };
    summary = [
      `a skill: ${files} files copied into the skill hub as "${hubName}", from folder ${chosen}`,
      "its instructions will be read by an agent; they were scanned for injected instructions and passed",
    ];
  } else if (kind === "voice") {
    const spec = parseVoiceSpec({ ...options.voice, slot: speech });
    await rm(payload, { recursive: true, force: true });
    await mkdir(payload, { recursive: true });
    // In the payload so the approval is bound to it: another address is a new question.
    await writeFile(
      path.join(payload, "voice.json"),
      `${JSON.stringify({ ...spec, commit: sha }, null, 2)}\n`,
    );
    const name = nameFor(owner, repo);
    profileEntry = name;
    manifestBase = {
      kind: "voice",
      name,
      description: `${spec.slot === "tts" ? "Voice" : "Speech to text"} adopted from github.com/${owner}/${repo} at ${sha.slice(0, 7)}`,
      permissions: {
        filesystem: { read: [], write: [] },
        network: [new URL(spec.url).hostname],
        env: [],
        exec: [],
      },
      spec,
    };
    summary = [
      spec.slot === "tts"
        ? `a voice: everything the eye says in ${spec.languages.join(" and ")} is sent to ${spec.url} once you choose it in Settings > Voice`
        : `speech to text: the recording of what you say to Ocean in ${spec.languages.join(" and ")} is sent to ${spec.url} once you choose it in Settings > Voice`,
      "Ocean did not install or start that server and cannot check which program answers there",
    ];
  } else {
    const supplied = options.serverJson
      ? path.resolve(options.serverJson)
      : undefined;
    const serverFile = supplied ?? path.join(copy, "server.json");
    let raw: unknown;
    try {
      if (supplied) {
        const info = lstatSync(supplied);
        if (!info.isFile() || info.size > 256 * 1024)
          throw new Error("not a regular file of at most 256 KB");
      }
      raw = JSON.parse(readFileSync(serverFile, "utf8"));
    } catch {
      throw new Error(
        supplied
          ? `${supplied} is not a readable server.json (a regular file of at most 256 KB, in the official registry format)`
          : `${owner}/${repo} has no readable server.json at its root. Registering an MCP server needs one in the official registry format (packages or remotes); Ocean does not guess a launch command from a repository, because that would run its code.${
              computer
                ? " For a computer-control app, write one yourself and pass it with --server-json <file>."
                : ""
            }`,
      );
    }
    const spec = createMcpAdapter(() => "").parseSpec(raw);
    const packages = spec.packages ?? [];
    const remotes = spec.remotes ?? [];
    const exec = [
      ...new Set(
        packages.map((item) => runnerCommand(String(item.registryType))),
      ),
    ];
    const network = [
      ...new Set(
        remotes
          .map((item) => new URL(String(item.url)).hostname)
          .concat(
            packages.some((item) => item.registryType === "npm")
              ? ["registry.npmjs.org"]
              : [],
            packages.some((item) => item.registryType === "pypi")
              ? ["pypi.org", "files.pythonhosted.org"]
              : [],
          ),
      ),
    ];
    await rm(payload, { recursive: true, force: true });
    await mkdir(payload, { recursive: true });
    await writeFile(
      path.join(payload, "server.json"),
      `${JSON.stringify(raw, null, 2)}\n`,
    );
    const name = nameFor(owner, repo);
    profileEntry = name;
    manifestBase = {
      kind: "mcp",
      name,
      description: `MCP server adopted from github.com/${owner}/${repo} at ${sha.slice(0, 7)}`,
      permissions: {
        filesystem: { read: [], write: [] },
        network,
        env: [],
        exec,
      },
      spec: {
        ...spec,
        _meta: {
          ...((spec._meta as object | undefined) ?? {}),
          "dev.ocean/adopted": {
            repo: `${owner}/${repo}`,
            sha,
            ...(computer ? { slot: "computer" } : {}),
          },
        },
      },
    };
    summary = [
      ...packages.map(
        (item) =>
          `runs the ${item.registryType} package ${item.identifier}${item.version ? `@${item.version}` : ""}: it is installed from ${item.registryType === "npm" ? "npm" : item.registryType === "pypi" ? "PyPI" : "its registry"}, not from the commit pinned here, so what runs is not the code in the adopted copy`,
      ),
      ...remotes.map((item) => `connects to the remote server ${item.url}`),
      `declared permissions: network ${network.join(", ") || "none"}; run ${exec.join(", ") || "nothing"}`,
      ...(supplied
        ? [
            `the launch spec is the one you supplied (${path.basename(supplied)}); Ocean did not read a command from the repository`,
          ]
        : []),
      ...(computer
        ? [
            "it controls this computer (screen, keyboard, mouse): no client sees it until you allow it by name (ocean clients allow <client> <name>), and it loads only in the profiles listed here",
            "Ocean does not yet check each of its actions against the decision engine (computer control is a later track): approve it only for a Mac you are present at",
          ]
        : []),
    ];
  }

  const manifest = capabilityManifestSchema.parse({
    ...manifestBase,
    version: `0.0.0+g${sha.slice(0, 7)}`,
    engines: { ocean: ">=3.0.0" },
    source: { type: "path", path: "payload" },
    integrity: { sha256: await contentDigest(payload) },
  });

  // What a model will read, checked now, so the owner is not asked to approve something that
  // would be refused. The marketplace scans again at install.
  const texts =
    kind === "skill"
      ? await markdownTexts(payload)
      : [{ source: "server.json", text: JSON.stringify(manifest.spec) }];
  const findings = [
    ...(manifest.description
      ? scanText("manifest.description", manifest.description)
      : []),
    ...texts.flatMap(({ source, text }) => scanText(source, text)),
  ];
  if (findings.length)
    throw new Error(
      `${owner}/${repo} was not registered: its text matches the injection scan (${[
        ...new Set(
          findings.map((finding) => `${finding.rule} in ${finding.source}`),
        ),
      ]
        .slice(0, 6)
        .join("; ")}). Read it in ${copy} first.`,
    );

  const indexFile = path.join(outDir, "ocean-marketplace.json");
  await writeFile(
    indexFile,
    `${JSON.stringify({ schemaVersion: 1, name: `adopted:${slug}`, capabilities: [manifest] }, null, 2)}\n`,
  );
  return {
    slug,
    repo: `${owner}/${repo}`,
    sha,
    kind,
    ...(computer ? { slot: "computer" as const } : {}),
    ...(options.serverJson
      ? { serverJson: path.resolve(options.serverJson) }
      : {}),
    ...(kind === "voice" ? { voice: options.voice } : {}),
    ...(kind === "skill" && chosenFolder ? { folder: chosenFolder } : {}),
    manifest,
    indexFile,
    profileEntry,
    profileField: kind === "skill" ? "skills" : "mcp",
    summary,
  };
}
