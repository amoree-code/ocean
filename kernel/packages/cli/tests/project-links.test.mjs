import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeProjectsFile } from "@ocean/core/shared/project-legacy.js";
import {
  formatProjectLinks,
  projectLinks,
} from "@ocean/services/projects/project-links.js";

// T-367 P1: `ocean project links` lists every place a project is linked, read-only.

async function inWorkspace(run) {
  const previous = process.env.OCEAN_ROOT;
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-links-"));
  process.env.OCEAN_ROOT = root;
  try {
    await run(root);
  } finally {
    if (previous === undefined) delete process.env.OCEAN_ROOT;
    else process.env.OCEAN_ROOT = previous;
  }
}

async function project(root, dir, fields, source) {
  await mkdir(path.join(root, dir), { recursive: true });
  await writeFile(
    path.join(root, dir, "project.json"),
    `${JSON.stringify({ paths: [], created: "2026-12-18T00:00:00.000Z", autoRegistered: false, ...fields })}\n`,
  );
  if (source)
    await writeFile(
      path.join(root, dir, "source.json"),
      JSON.stringify(source),
    );
}

test("folders, Claude projects, tracker and repo are listed; a missing folder is stale", async () => {
  await inWorkspace(async (root) => {
    const here = await mkdtemp(path.join(os.tmpdir(), "ocean-links-repo-"));
    await project(
      root,
      "04-projects/products/shop",
      {
        id: "shop",
        name: "shop",
        paths: [here, "/nonexistent/ocean-links-gone"],
        aliases: ["Shop Chat", "old-shop"],
      },
      {
        tracker: { kind: "jira", board: "https://example.test/board" },
        code: { kind: "github", repo: "acme/shop" },
      },
    );
    const file = claudeProjectsFile();
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ names: ["shop  chat"] }));

    const [row] = await projectLinks("shop");
    assert.equal(row.id, "shop");
    assert.equal(row.folders.length, 2);
    assert.equal(row.folders[0].exists, true);
    assert.equal(row.folders[1].exists, false);
    assert.deepEqual(
      row.claudeProjects.map((link) => link.name),
      ["Shop Chat"],
    );
    assert.deepEqual(row.otherAliases, ["old-shop"]);
    assert.equal(row.tracker.kind, "jira");
    assert.equal(row.code.repo, "acme/shop");
    assert.equal(row.stale.length, 1);
    assert.match(formatProjectLinks([row]), /✗ missing/);
  });
});

test("a project with no links reads as none, and an unknown id returns nothing", async () => {
  await inWorkspace(async (root) => {
    await project(root, "04-projects/personal/goals", {
      id: "goals",
      name: "goals",
    });
    const [row] = await projectLinks("goals");
    assert.deepEqual(row.folders, []);
    assert.deepEqual(row.claudeProjects, []);
    assert.equal(row.tracker, undefined);
    assert.deepEqual(await projectLinks("nope"), []);
    assert.match(formatProjectLinks([row]), /folder {3}none/);
  });
});
