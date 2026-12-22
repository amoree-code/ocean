import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { scanText } from "../security/description-scan.js";

// Where an adopted repository plugs into Ocean (docs/v4-plan.md). `channel` and `surface` have
// no detector yet: such a repo is a `reference` until its adapter exists.
export type Slot =
  | "skill"
  | "mcp"
  | "stt"
  | "tts"
  | "vad"
  | "computer"
  | "reference";

export type Detection = {
  slot: Slot;
  confidence: "high" | "medium" | "low";
  // Why, one line each, drawn from file names and fixed patterns, never from repo prose.
  evidence: string[];
  // Other slots the repo also has strong signs of (the first one wins; the rest are noted).
  also: Slot[];
  // Weak hints that did not decide the slot.
  maybe: string[];
};

export type RepoFacts = {
  name?: string;
  description?: string;
  license?: string;
  // What a person would run: bin names and a few script names. Never executed here.
  commands: string[];
  // Ways a repo can run code when someone installs it, or other things worth knowing first.
  risks: string[];
  readme?: string;
  stats: { files: number; bytes: number; symlinks: number; truncated: boolean };
};

type Entry = { rel: string; abs: string; size: number };

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "vendor",
  "dist",
  "build",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  ".next",
  ".build",
]);
const MAX_DEPTH = 6;
const MAX_FILES = 6000;
const MAX_READ = 200_000;
const BINARY_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".dylib",
  ".so",
  ".node",
  ".jar",
  ".pkg",
  ".dmg",
  ".msi",
  ".app",
  ".bin",
  ".wasm",
]);
const TEXT_EXTENSIONS =
  /\.(md|txt|json|toml|yaml|yml|ts|tsx|js|mjs|cjs|py|rs|go|swift|kt|java|rb|sh|cfg|ini|mod)$/i;

type Walk = {
  files: Entry[];
  symlinks: number;
  bytes: number;
  truncated: boolean;
};

// Lists the repository without following a link: a symlink is counted and skipped, so a link to
// a file outside the clone is never opened.
export function walkRepo(root: string): Walk {
  const walk: Walk = { files: [], symlinks: 0, bytes: 0, truncated: false };
  const visit = (dir: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const abs = path.join(dir, name);
      let info: ReturnType<typeof lstatSync>;
      try {
        info = lstatSync(abs);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) {
        walk.symlinks += 1;
        continue;
      }
      if (info.isDirectory()) {
        if (SKIP_DIRS.has(name) || depth >= MAX_DEPTH) continue;
        visit(abs, depth + 1);
      } else if (info.isFile()) {
        if (walk.files.length >= MAX_FILES) {
          walk.truncated = true;
          return;
        }
        walk.bytes += info.size;
        walk.files.push({
          rel: path.relative(root, abs).split(path.sep).join("/"),
          abs,
          size: info.size,
        });
      }
    }
  };
  visit(root, 0);
  return walk;
}

function readText(entry: Entry): string | undefined {
  if (entry.size > MAX_READ) return undefined;
  try {
    const text = readFileSync(entry.abs, "utf8");
    return text.includes("\u0000") ? undefined : text;
  } catch {
    return undefined;
  }
}

function jsonOf(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const LICENSES: [RegExp, string][] = [
  [/\bMIT License\b|Permission is hereby granted, free of charge/i, "MIT"],
  [/Apache License[\s\S]{0,40}Version 2\.0/i, "Apache-2.0"],
  // A GNU text names its sibling licences in its body, so only a title next to a version counts.
  [/GNU AFFERO GENERAL PUBLIC LICENSE[\s\S]{0,40}Version 3/i, "AGPL-3.0"],
  [/GNU LESSER GENERAL PUBLIC LICENSE[\s\S]{0,40}Version/i, "LGPL"],
  [/GNU GENERAL PUBLIC LICENSE[\s\S]{0,40}Version 3/i, "GPL-3.0"],
  [/GNU GENERAL PUBLIC LICENSE[\s\S]{0,40}Version 2/i, "GPL-2.0"],
  [/Mozilla Public License/i, "MPL-2.0"],
  [/\bISC License\b/i, "ISC"],
  [/unlicense\.org|This is free and unencumbered software/i, "Unlicense"],
  [/Redistribution and use in source and binary forms/i, "BSD"],
];
const SAFE_LICENSE = /^[A-Za-z0-9.+() -]{1,40}$/;

function licenseOf(
  declared: string | undefined,
  files: Entry[],
): string | undefined {
  if (declared && SAFE_LICENSE.test(declared.trim())) return declared.trim();
  const file = files.find((entry) =>
    /^(licen[sc]e|copying|unlicense)(\.[a-z]+)?$/i.test(entry.rel),
  );
  const text = file && readText(file);
  if (!text) return undefined;
  return LICENSES.find(([pattern]) => pattern.test(text))?.[1];
}

// What a sentence from the repo may carry into a note: one line, plain characters, bounded.
export function plainText(text: string, max = 280): string {
  return (
    text
      // Control characters become spaces; format characters (zero-width, bidi overrides, Unicode
      // tags) are dropped, as they hide text from a person reading it.
      .replace(/\p{Cc}/gu, " ")
      .replace(/\p{Cf}/gu, "")
      .replace(/[<>`]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max)
  );
}

function firstParagraph(readme: string): string | undefined {
  const paragraph = readme
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split("\n")
        .filter((line) => !/^\s*(#|!\[|\[!\[|<|\||```|---)/.test(line))
        .join(" ")
        .trim(),
    )
    .find((block) => block.length > 30);
  return paragraph;
}

const INSTALL_SCRIPTS = [
  "preinstall",
  "install",
  "postinstall",
  "prepare",
  "prepublish",
];

export function readFacts(
  root: string,
  walk: Walk = walkRepo(root),
): RepoFacts {
  const at = (rel: string) => walk.files.find((entry) => entry.rel === rel);
  const textAt = (rel: string) => {
    const entry = at(rel);
    return entry ? readText(entry) : undefined;
  };
  const pkg = jsonOf(textAt("package.json"));
  const facts: RepoFacts = {
    commands: [],
    risks: [],
    stats: {
      files: walk.files.length,
      bytes: walk.bytes,
      symlinks: walk.symlinks,
      truncated: walk.truncated,
    },
  };
  let declaredLicense = str(pkg?.license);
  facts.name = str(pkg?.name);
  facts.description = str(pkg?.description);
  if (pkg) {
    const bin = pkg.bin;
    if (typeof bin === "string")
      facts.commands.push(`bin: ${facts.name ?? "?"}`);
    else if (bin && typeof bin === "object")
      for (const name of Object.keys(bin)) facts.commands.push(`bin: ${name}`);
    const scripts =
      pkg.scripts && typeof pkg.scripts === "object"
        ? Object.keys(pkg.scripts as object)
        : [];
    for (const name of ["start", "serve", "build"])
      if (scripts.includes(name)) facts.commands.push(`npm run ${name}`);
    const hooks = scripts.filter((name) => INSTALL_SCRIPTS.includes(name));
    if (hooks.length)
      facts.risks.push(
        `package.json runs code on install (${hooks.join(", ")}); Ocean never ran it`,
      );
  }
  const pyproject = textAt("pyproject.toml");
  if (pyproject) {
    facts.name ??= /^\s*name\s*=\s*"([^"]+)"/m.exec(pyproject)?.[1];
    facts.description ??= /^\s*description\s*=\s*"([^"]+)"/m.exec(
      pyproject,
    )?.[1];
    declaredLicense ??=
      /^\s*license\s*=\s*"([^"]+)"/m.exec(pyproject)?.[1] ??
      /^\s*license\s*=\s*\{\s*text\s*=\s*"([^"]+)"/m.exec(pyproject)?.[1];
    const scriptsBlock = /^\[project\.scripts\]\n([\s\S]*?)(?:\n\[|$)/m.exec(
      pyproject,
    )?.[1];
    for (const line of (scriptsBlock ?? "").split("\n")) {
      const name = /^\s*([A-Za-z0-9_.-]+)\s*=/.exec(line)?.[1];
      if (name) facts.commands.push(`console script: ${name}`);
    }
  }
  const setup = textAt("setup.py");
  if (setup) {
    facts.name ??= /^\s*name\s*=\s*["']([^"']+)["']/m.exec(setup)?.[1];
  }
  const cargo = textAt("Cargo.toml");
  if (cargo) {
    facts.name ??= /^\s*name\s*=\s*"([^"]+)"/m.exec(cargo)?.[1];
    facts.description ??= /^\s*description\s*=\s*"([^"]+)"/m.exec(cargo)?.[1];
    declaredLicense ??= /^\s*license\s*=\s*"([^"]+)"/m.exec(cargo)?.[1];
  }
  if (at("setup.py"))
    facts.risks.push(
      "setup.py runs code when the package is installed with pip; Ocean never ran it",
    );
  const readmeEntry = walk.files.find((entry) =>
    /^readme(\.md|\.txt)?$/i.test(entry.rel),
  );
  const readme = readmeEntry && readText(readmeEntry);
  if (readme) {
    facts.readme = readme;
    facts.description ??= firstParagraph(readme);
    if (/\bcurl\b[^\n|]*\|\s*(sudo\s+)?(ba|z)?sh\b/i.test(readme))
      facts.risks.push(
        "the README tells you to pipe a download into a shell (curl | sh); read that script before running it",
      );
  }
  facts.license = licenseOf(declaredLicense, walk.files);
  if (!facts.license)
    facts.risks.push("no licence found: you have no stated right to reuse it");
  else if (/\bA?GPL\b|AGPL|GPL-/i.test(facts.license))
    facts.risks.push(
      `${facts.license} is copyleft: fine to run, check it before bundling or redistributing`,
    );
  const binaries = walk.files.filter((entry) =>
    BINARY_EXTENSIONS.has(path.extname(entry.rel).toLowerCase()),
  );
  if (binaries.length)
    facts.risks.push(
      `${binaries.length} prebuilt binary file(s) committed (${binaries
        .slice(0, 3)
        .map((entry) => entry.rel)
        .join(
          ", ",
        )}${binaries.length > 3 ? ", …" : ""}); they cannot be reviewed as source`,
    );
  if (walk.symlinks)
    facts.risks.push(
      `${walk.symlinks} symlink(s) in the repository; none was followed and none was checked out as a link`,
    );
  if (walk.truncated)
    facts.risks.push(`only the first ${MAX_FILES} files were inspected`);
  // Text a model will read later: the injection scan runs over every skill, the README and the
  // MCP manifest. Only the rule and the file are recorded, never the matched text.
  const findings = new Set<string>();
  for (const entry of walk.files) {
    if (!/(^|\/)(SKILL\.md|README(\.md)?|server\.json)$/i.test(entry.rel))
      continue;
    const text = readText(entry);
    if (!text) continue;
    for (const finding of scanText(entry.rel, text))
      findings.add(`${finding.rule} in ${entry.rel}`);
  }
  if (findings.size)
    facts.risks.push(
      `text a model would read matches the injection scan: ${[...findings].slice(0, 6).join("; ")}`,
    );
  return facts;
}

const SERVER_HINT =
  /\b(fastapi|flask|express|aiohttp|uvicorn|hono|fastify|koa|axum|actix|gin|http\.ListenAndServe|HandleFunc|app\.(post|get)|router\.(post|get)|@app\.route|Vapor)\b/i;
const COMPUTER_TERMS: [string, RegExp][] = [
  ["screenshot", /screenshot|screen_capture|capture_screen/i],
  ["click", /\bleft_click\b|\bclick\b|mouse_click/i],
  ["mouse move", /mouse_move|move_mouse|mouse_position/i],
  ["typing", /type_text|key_press|press_key|\bkeystroke/i],
  ["accessibility", /accessibility|AXUIElement|ax_tree/i],
  ["computer use", /computer[_ -]use/i],
];

type Signal = { slot: Slot; strong: boolean; evidence: string };

const PRIORITY: Slot[] = [
  "computer",
  "mcp",
  "stt",
  "tts",
  "vad",
  "skill",
  "reference",
];

export function detectSlot(
  root: string,
  facts: RepoFacts = readFacts(root),
  walk: Walk = walkRepo(root),
): Detection {
  const signals: Signal[] = [];
  const add = (slot: Slot, strong: boolean, evidence: string) =>
    signals.push({ slot, strong, evidence });
  const sources = walk.files.filter((entry) => TEXT_EXTENSIONS.test(entry.rel));
  const texts = new Map<string, string>();
  for (const entry of sources) {
    const text = readText(entry);
    if (text) texts.set(entry.rel, text);
  }

  // skill: a SKILL.md at the root or in a folder up to three deep.
  for (const entry of walk.files)
    if (/(^|\/)SKILL\.md$/.test(entry.rel) && entry.rel.split("/").length <= 4)
      add("skill", true, `SKILL.md at ${entry.rel}`);

  // mcp: the registry manifest, or a dependency on an MCP SDK.
  const server = jsonOf(texts.get("server.json"));
  if (
    server &&
    (String(server.$schema ?? "").includes("modelcontextprotocol") ||
      Array.isArray(server.packages) ||
      Array.isArray(server.remotes))
  )
    add("mcp", true, "server.json in the MCP registry format");
  const pkg = jsonOf(texts.get("package.json"));
  const deps = {
    ...((pkg?.dependencies as object) ?? {}),
    ...((pkg?.devDependencies as object) ?? {}),
  };
  for (const name of ["@modelcontextprotocol/sdk", "fastmcp", "mcp-framework"])
    if (name in deps) add("mcp", true, `package.json depends on ${name}`);
  for (const file of ["pyproject.toml", "requirements.txt", "setup.py"]) {
    const text = texts.get(file);
    if (
      text &&
      /(^|["'\s])(mcp|fastmcp)(\[[^\]]*\])?\s*([<>=~!,"']|$)/im.test(text)
    )
      add("mcp", true, `${file} depends on an MCP package`);
  }
  for (const file of ["go.mod", "Cargo.toml", "Package.swift"]) {
    const text = texts.get(file);
    if (text && /modelcontextprotocol|mcp-go|\brmcp\b|\bmcp-swift/i.test(text))
      add("mcp", true, `${file} depends on an MCP library`);
  }

  // computer: an MCP server whose source names screen and input tools.
  const mcpSeen = signals.some((signal) => signal.slot === "mcp");
  const matched = new Set<string>();
  for (const [rel, text] of texts) {
    if (/(^|\/)(test|tests|docs?|examples?)\//i.test(rel)) continue;
    for (const [label, pattern] of COMPUTER_TERMS)
      if (pattern.test(text)) matched.add(label);
  }
  const sees = matched.has("screenshot") || matched.has("accessibility");
  if (mcpSeen && sees && matched.has("click") && matched.size >= 3)
    add(
      "computer",
      true,
      `an MCP server whose source names screen and input tools (${[...matched].join(", ")})`,
    );

  // stt / tts / vad: a local audio server, not a client of one.
  for (const [rel, text] of texts) {
    const server = SERVER_HINT.test(text);
    if (text.includes("/v1/audio/transcriptions"))
      add(
        "stt",
        server,
        server
          ? `${rel} serves /v1/audio/transcriptions`
          : `${rel} mentions /v1/audio/transcriptions`,
      );
    if (text.includes("/v1/audio/speech"))
      add(
        "tts",
        server,
        server
          ? `${rel} serves /v1/audio/speech`
          : `${rel} mentions /v1/audio/speech`,
      );
  }
  const joined = [...texts.values()].join("\n");
  if (/whisper[-_.]?server/i.test(joined))
    add("stt", true, "a whisper server (whisper-server)");
  if (/piper/i.test(facts.name ?? "") || /piper/i.test(facts.description ?? ""))
    if (/http_server|--http|\bpiper\.http/i.test(joined))
      add("tts", true, "Piper with an HTTP server");
  if (
    !mcpSeen &&
    (/(^|[-_])vad($|[-_])/i.test(facts.name ?? "") ||
      /voice activity detect/i.test(facts.description ?? ""))
  )
    add("vad", false, "named or described as voice activity detection");

  const strong = signals.filter((signal) => signal.strong);
  const slots = PRIORITY.filter((slot) =>
    strong.some((signal) => signal.slot === slot),
  );
  const maybe = [
    ...new Set(
      signals
        .filter((signal) => !signal.strong)
        .map((signal) => `${signal.slot}: ${signal.evidence}`),
    ),
  ];
  if (!slots.length)
    return {
      slot: "reference",
      confidence: "high",
      evidence: ["no skill, MCP, voice or computer-control signal found"],
      also: [],
      maybe,
    };
  const slot = slots[0];
  const evidence = [
    ...new Set(
      strong
        .filter((signal) => signal.slot === slot)
        .map((signal) => signal.evidence),
    ),
  ];
  const manifest = evidence.some((line) =>
    /^(SKILL\.md|server\.json)/.test(line),
  );
  return {
    slot,
    confidence: manifest || evidence.length > 1 ? "high" : "medium",
    evidence,
    also: slots.slice(1),
    maybe,
  };
}
