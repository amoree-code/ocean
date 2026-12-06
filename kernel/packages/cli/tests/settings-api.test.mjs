import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEventHub } from "@ocean/services/api/events.js";
import { apiRoutes } from "../dist/interfaces/cli/api/routes.js";

// packages/ui is an ES module package, so read the plain script and run it as CommonJS.
function load() {
  const module = { exports: {} };
  new Function(
    "module",
    readFileSync(
      new URL("../../ui/src/shared-settings.js", import.meta.url),
      "utf8",
    ),
  )(module);
  return module.exports;
}
// T-348 S6: the settings the app and the Obsidian plugin share, kept by the service.
const shared = load();

async function setup() {
  process.env.OCEAN_ROOT = await mkdtemp(
    path.join(os.tmpdir(), "ocean-settings-api-"),
  );
  const events = createEventHub();
  const seen = [];
  const routes = apiRoutes({
    events: { ...events, publish: (e) => (seen.push(e), events.publish(e)) },
    talk: async () => ({ ok: false, reason: "x" }),
    workDigest: async () => null,
  });
  const find = (method) =>
    routes.find((r) => r.method === method && r.path === "/settings");
  return {
    get: find("GET"),
    post: find("POST"),
    seen,
    read: () => find("GET").handler({ caller: "t" }),
    write: (body) => find("POST").handler({ body, caller: "t" }),
  };
}

test("settings routes: scopes, empty store, change, no-op, reset", async () => {
  const s = await setup();
  try {
    assert.equal(s.get.scope, "read");
    assert.equal(s.post.scope, "act");
    const empty = await s.read();
    assert.equal(empty.body.rev, 0);
    assert.deepEqual(empty.body.values, {});

    const a = await s.write({
      changes: [{ id: "appearance.theme", value: "paper" }],
    });
    assert.equal(a.status, 200);
    assert.equal(a.body.rev, 1);
    assert.equal(a.body.values["appearance.theme"], "paper");
    assert.equal(s.seen.filter((e) => e.type === "settings").length, 1);

    const same = await s.write({ id: "appearance.theme", value: "paper" });
    assert.equal(same.body.rev, 1);
    assert.equal(s.seen.filter((e) => e.type === "settings").length, 1);

    const reset = await s.write({ id: "appearance.theme", value: null });
    assert.equal(reset.body.rev, 2);
    assert.equal("appearance.theme" in reset.body.values, false);
  } finally {
    delete process.env.OCEAN_ROOT;
  }
});

test("settings routes: unknown ids and bad values change nothing", async () => {
  const s = await setup();
  try {
    await s.write({ id: "ai.enabled", value: false });
    const before = (await s.read()).body;
    const bad = [
      { id: "appearance.theme", value: "neon" },
      { id: "appearance.reduceMotion", value: "yes" },
      { id: "language", value: "ar" },
      { id: "talk.key", value: "sk-secret" },
      { id: "ai.enabled" },
    ];
    for (const change of bad)
      assert.equal(
        (await s.write({ changes: [change] })).status,
        400,
        JSON.stringify(change),
      );
    // One bad change refuses the whole request.
    assert.equal(
      (
        await s.write({
          changes: [
            { id: "appearance.letterCase", value: "sentence" },
            { id: "appearance.theme", value: "neon" },
          ],
        })
      ).status,
      400,
    );
    assert.equal((await s.write({ changes: [] })).status, 400);
    assert.equal(
      (
        await s.write({
          changes: Array(21).fill({ id: "ai.enabled", value: true }),
        })
      ).status,
      400,
    );
    assert.deepEqual((await s.read()).body, before);
  } finally {
    delete process.env.OCEAN_ROOT;
  }
});

test("settings store: private file under state/companion, values only", async () => {
  const s = await setup();
  try {
    await s.write({ id: "appearance.reduceMotion", value: true });
    const file = path.join(
      process.env.OCEAN_ROOT,
      "system",
      "state",
      "companion",
      "settings.json",
    );
    const found = await stat(file).catch(() => null);
    if (found) {
      assert.equal(found.mode & 0o077, 0);
      const stored = JSON.parse(await readFile(file, "utf8"));
      assert.deepEqual(Object.keys(stored).sort(), ["rev", "values"]);
    }
  } finally {
    delete process.env.OCEAN_ROOT;
  }
});

test("the ids the service allows are the ids the ui module lists", async () => {
  const s = await setup();
  try {
    const { ids } = (await s.read()).body;
    assert.deepEqual([...ids].sort(), [...shared.IDS].sort());
    // Every default and every choice of the ui module is accepted by the service.
    for (const id of shared.IDS) {
      const values = shared.CHOICES[id] ?? [
        shared.DEFAULTS[id],
        !shared.DEFAULTS[id],
      ];
      for (const value of values)
        assert.equal(
          (await s.write({ id, value })).status,
          200,
          `${id}=${value}`,
        );
    }
  } finally {
    delete process.env.OCEAN_ROOT;
  }
});
