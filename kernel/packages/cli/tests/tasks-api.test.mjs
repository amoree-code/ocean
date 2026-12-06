import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEventHub } from "@ocean/services/api/events.js";
import { apiRoutes } from "../dist/interfaces/cli/api/routes.js";

// T-348 S4: POST /tasks creates a task only after the caller confirms it.
const record = (id) =>
  `---\nid: ${id}\ntitle: t\nstate: active\nproject: lab\nopened: 2026-10-07\nupdated: 2026-10-07\nartifacts: []\n---\n\n## Objective\n\n## Definition of done\n\n## Next action\n\n## Verification\n\n## Blockers\n\n## Log\n`;

async function workspace() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-tasks-api-"));
  const folder = path.join(root, "04-projects", "lab");
  await mkdir(path.join(folder, "tasks", "LB-4"), { recursive: true });
  await writeFile(
    path.join(folder, "tasks", "LB-4", "task.md"),
    record("LB-4"),
  );
  await writeFile(
    path.join(folder, "project.json"),
    JSON.stringify({
      id: "lab",
      name: "lab",
      paths: [root],
      prefix: "LB",
      nextTask: 2,
    }),
  );
  process.env.OCEAN_ROOT = root;
  return { root, folder };
}

const exists = (file) =>
  access(file).then(
    () => true,
    () => false,
  );

test("POST /tasks: the first call only previews, a confirmed call creates", async () => {
  const { root, folder } = await workspace();
  try {
    const routes = apiRoutes({
      events: createEventHub(),
      talk: async () => ({ ok: false, reason: "x" }),
      workDigest: async () => null,
    });
    const route = routes.find(
      (r) => r.method === "POST" && r.path === "/tasks",
    );
    assert.equal(route.scope, "act");
    const call = (body) => route.handler({ body, caller: "t" });

    const preview = await call({ title: "  Ship it  ", project: "lab" });
    assert.equal(preview.status, 428);
    assert.equal(preview.body.title, "Ship it");
    assert.equal(preview.body.project, "lab");
    assert.equal(preview.body.nextId, "LB-005");
    // Nothing was written, and asking twice gives the same id.
    assert.equal(await exists(path.join(folder, "tasks", "LB-005")), false);
    assert.equal(
      (await call({ title: "Ship it", project: "lab" })).body.nextId,
      "LB-005",
    );

    // `confirmed` must be exactly true.
    assert.equal(
      (await call({ title: "Ship it", project: "lab", confirmed: "yes" }))
        .status,
      428,
    );
    assert.equal(await exists(path.join(folder, "tasks", "LB-005")), false);

    const made = await call({
      title: "Ship it",
      project: "lab",
      confirmed: true,
    });
    assert.equal(made.status, 200);
    assert.equal(made.body.id, "LB-005");
    assert.equal(made.body.title, "Ship it");
    const file = path.join(root, made.body.file);
    assert.match(await readFile(file, "utf8"), /title: "Ship it"/);
  } finally {
    delete process.env.OCEAN_ROOT;
  }
});

test("POST /tasks: bad titles, bad projects and a missing project create nothing", async () => {
  const { folder } = await workspace();
  try {
    const routes = apiRoutes({
      events: createEventHub(),
      talk: async () => ({ ok: false, reason: "x" }),
      workDigest: async () => null,
    });
    const route = routes.find(
      (r) => r.method === "POST" && r.path === "/tasks",
    );
    const call = (body) => route.handler({ body, caller: "t" });
    for (const title of [undefined, "", "   ", "a\nb", "x".repeat(201), 5]) {
      assert.equal(
        (await call({ title, project: "lab", confirmed: true })).status,
        400,
        String(title),
      );
    }
    for (const project of ["../etc", "a/b", "-x", "x".repeat(65)]) {
      assert.equal(
        (await call({ title: "ok", project, confirmed: true })).status,
        400,
        project,
      );
    }
    assert.equal(
      (await call({ title: "ok", project: "nope", confirmed: true })).status,
      404,
    );
    // The default project is the workspace one, which this sandbox does not have.
    assert.equal((await call({ title: "ok", confirmed: true })).status, 404);
    assert.equal(await exists(path.join(folder, "tasks", "LB-005")), false);
  } finally {
    delete process.env.OCEAN_ROOT;
  }
});
