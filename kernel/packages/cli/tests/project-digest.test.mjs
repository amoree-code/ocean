import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setProjectGoal } from "@ocean/core/shared/project-register.js";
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

async function seed(root, { goal, memory }) {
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
      ...(goal ? { goal } : {}),
    }),
  );
  await mkdir(path.join(dir, "memory"), { recursive: true });
  for (const [name, text] of Object.entries(memory ?? {}))
    await writeFile(path.join(dir, "memory", `${name}.md`), text);
}

const GOAL = "Ship  alpha\nto the first ten customers.";
const MEMORY = {
  decision: "---\ndescription: Why we chose X\n---\n\nBody.\n",
  tutor: "# The tutor brief\n\nBody.\n",
  bare: "no heading, no frontmatter\n",
};

test("digest carries the project goal and its linked memory entries", async () => {
  await withRoot(async (root) => {
    await seed(root, { goal: GOAL, memory: MEMORY });
    const text = await projectDigest("alpha");
    assert.match(
      text,
      /Project goal \(alpha\): Ship alpha to the first ten customers\./,
    );
    assert.match(
      text,
      /Project memory \(alpha, 3 records, newest \d{4}-\d{2}-\d{2}/,
    );
    assert.match(text, /- decision \(\d{4}-\d{2}-\d{2}\) — Why we chose X/);
    assert.match(text, /- tutor \(\d{4}-\d{2}-\d{2}\) — The tutor brief/);
    assert.match(text, /- bare \(\d{4}-\d{2}-\d{2}\) — bare/);
  });
});

test("digest is bounded, and empty or missing files give null", async () => {
  await withRoot(async (root) => {
    assert.equal(await projectDigest("alpha"), null);
    const many = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [
        `r${i}`,
        `---\ndescription: ${"detail ".repeat(40)}\n---\n`,
      ]),
    );
    await seed(root, { goal: GOAL, memory: many });
    const text = await projectDigest("alpha");
    assert.ok(Buffer.byteLength(text, "utf8") <= PROJECT_DIGEST_MAX_BYTES);
    assert.match(text, /60 records/);
    assert.match(text, /52 older/);
  });
});

test("ocean_context with a project carries the digest, a cwd call does not", async () => {
  await withRoot(async (root) => {
    await seed(root, { goal: GOAL, memory: MEMORY });
    const named = await oceanContext(os.tmpdir(), "alpha");
    assert.match(named, /Project goal \(alpha\)/);
    assert.match(named, /Project memory \(alpha/);
    const byCwd = await oceanContext(os.tmpdir());
    assert.doesNotMatch(byCwd, /Project goal/);
  });
});

test("setProjectGoal writes, bounds and clears the goal; other fields stay", async () => {
  await withRoot(async (root) => {
    await seed(root, { memory: MEMORY });
    const set = await setProjectGoal("alpha", "  Ship alpha  fast ");
    assert.equal(set.goal, "Ship alpha fast");
    const file = path.join(
      root,
      "04-projects",
      "personal",
      "alpha",
      "project.json",
    );
    const written = JSON.parse(await readFile(file, "utf8"));
    assert.equal(written.goal, "Ship alpha fast");
    assert.equal(written.name, "Alpha");
    await assert.rejects(
      setProjectGoal("alpha", "x".repeat(401)),
      /at most 400/,
    );
    await assert.rejects(
      setProjectGoal("alpha", "bad\u0000goal"),
      /control characters/,
    );
    await assert.rejects(setProjectGoal("nope", "x"), /No project\.json/);
    await setProjectGoal("alpha", "");
    assert.equal(JSON.parse(await readFile(file, "utf8")).goal, undefined);
  });
});

test("record dates are the owner's local day, not UTC", async () => {
  const saved = process.env.TZ;
  process.env.TZ = "Asia/Baghdad";
  try {
    await withRoot(async (root) => {
      await seed(root, { memory: { late: "# Late record\n" } });
      // 22:30 UTC is 01:30 the next day in Baghdad (UTC+3).
      const when = new Date("2026-12-18T22:30:00Z");
      await utimes(
        path.join(
          root,
          "04-projects",
          "personal",
          "alpha",
          "memory",
          "late.md",
        ),
        when,
        when,
      );
      const text = await projectDigest("alpha");
      assert.match(text, /newest 2026-12-19/);
      assert.match(text, /- late \(2026-12-19\)/);
    });
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});
