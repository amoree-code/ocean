import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  PROJECT_DIGEST_MAX_BYTES,
  projectDigest,
} from "@ocean/work/sessions/hooks/project-digest.js";
import { oceanContext } from "@ocean/work/sessions/hooks/session-start-hook.js";

async function withRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-digest-"));
  const saved = process.env.OCEAN_ROOT;
  process.env.OCEAN_ROOT = root;
  try {
    await run(root);
  } finally {
    if (saved === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = saved;
  }
}

async function seed(root, { goals, memory }) {
  const dir = path.join(root, "04-projects", "personal", "alpha");
  await mkdir(dir, { recursive: true });
  await mkdir(path.join(root, "02-personal"), { recursive: true });
  await writeFile(
    path.join(dir, "project.json"),
    JSON.stringify({
      id: "alpha",
      name: "Alpha",
      paths: [],
      created: "2026-12-18T00:00:00.000Z",
      autoRegistered: false,
    }),
  );
  if (goals) await writeFile(path.join(root, "02-personal", "goals.md"), goals);
  if (memory) await writeFile(path.join(dir, "MEMORY.md"), memory);
}

const GOALS =
  "---\nname: goals\n---\n\n# Goals\n\n- **Ship alpha.** Wrapped\n  over two lines.\n- Learn Rust.\n\n## Set aside\n\n- Not this one.\n";
const MEMORY =
  "# alpha — memory\n\nLayout:\n- Lessons go in `memory/`.\n\n## Index\n\n- [[memory/decision|Decision]] — why we chose X\n- [tutor](memory/tutor.md) — the tutor brief\n";

test("digest carries goals above 'set aside' and linked memory entries", async () => {
  await withRoot(async (root) => {
    await seed(root, { goals: GOALS, memory: MEMORY });
    const text = await projectDigest("alpha");
    assert.match(text, /Owner goals/);
    assert.match(text, /- Ship alpha\. Wrapped over two lines\./);
    assert.match(text, /- Learn Rust\./);
    assert.doesNotMatch(text, /Not this one/);
    assert.match(text, /- Decision — why we chose X/);
    assert.match(text, /- tutor — the tutor brief/);
    assert.doesNotMatch(text, /Lessons go in/);
  });
});

test("digest is bounded, and empty or missing files give null", async () => {
  await withRoot(async (root) => {
    assert.equal(await projectDigest("alpha"), null);
    const many = Array.from(
      { length: 60 },
      (_, i) => `- [[memory/r${i}|Record ${i}]] — ${"detail ".repeat(20)}`,
    ).join("\n");
    await seed(root, { goals: GOALS, memory: `## Index\n\n${many}\n` });
    const text = await projectDigest("alpha");
    assert.ok(Buffer.byteLength(text, "utf8") <= PROJECT_DIGEST_MAX_BYTES);
  });
});

test("ocean_context with a project carries the digest, a cwd call does not", async () => {
  await withRoot(async (root) => {
    await seed(root, { goals: GOALS, memory: MEMORY });
    const named = await oceanContext(os.tmpdir(), "alpha");
    assert.match(named, /Owner goals/);
    assert.match(named, /Project memory \(alpha/);
    const byCwd = await oceanContext(os.tmpdir());
    assert.doesNotMatch(byCwd, /Owner goals/);
  });
});
