import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import { dailyLifeRoutes } from "../dist/interfaces/cli/api/daily-life-routes.js";

// T-352: the day and memory routes, on a synthetic workspace.

const morning = `<!-- ocean:day:start -->
## Today

### Focus

- T-1 — Sample task

### Open loops

- [ ] Water the plant. ([A session](sessions/a.md)) _(from 2026-01-01)_
- [x] Done already.

### Your hours

- 09:00 to 17:00.
<!-- ocean:day:end -->
`;

const evening = `<!-- ocean:harvest:start -->
## Day summary

2 session(s): claude 2.

## Journal

### 18:44 · claude · Built the sample page
<!-- ocean:harvest:end -->
`;

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-daily-"));
  process.env.OCEAN_ROOT = root;
  const put = async (relative, content) => {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), content);
  };
  const server = createApiServer({
    events: createEventHub(),
    tokens: "t",
    limits: { read: 100, act: 100 },
    routes: dailyLifeRoutes(() => new Date("2026-03-10T12:00:00")),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const call = async (route, body) => {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}${route}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: "Bearer t" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    return { status: response.status, body: await response.json() };
  };
  return {
    root,
    put,
    call,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test("daily life: the morning is today's, the evening falls back to yesterday's", async () => {
  const api = await setup();
  try {
    assert.deepEqual((await api.call("/day")).body, {
      date: "2026-03-10",
      morning: null,
      evening: null,
    });
    await api.put("01-daily/2026-03-10.md", morning);
    await api.put("01-daily/2026-03-09.md", evening);
    const { body } = await api.call("/day");
    assert.deepEqual(body.morning, [
      { title: "Focus", items: ["T-1 — Sample task"], total: 1 },
      { title: "Open loops", items: ["Water the plant."], total: 1 },
    ]);
    assert.deepEqual(body.evening, {
      date: "2026-03-09",
      summary: "2 session(s): claude 2.",
      journal: ["Built the sample page"],
    });
  } finally {
    await api.close();
  }
});

test("daily life: a memory record is listed, edited, forgotten and put back", async () => {
  const api = await setup();
  const relative = "02-personal/sample.md";
  const file = path.join(api.root, relative);
  try {
    await api.put(relative, "# Sample fact\n\nGreen.\n");
    await api.put("02-personal/MEMORY.md", "# Index\n");
    await api.put("05-knowledge/KNOWLEDGE.md", "# Index\n");
    const list = (await api.call("/memory")).body.records;
    assert.deepEqual(
      list.map((item) => [item.path, item.title]),
      [[relative, "Sample fact"]],
    );
    const read = (await api.call(`/memory/record?path=${relative}`)).body;
    const stale = await api.call("/memory/record", {
      path: relative,
      content: "# Sample fact\n\nRed.\n",
      expectedHash: "0".repeat(64),
    });
    assert.equal(stale.status, 409);
    const saved = await api.call("/memory/record", {
      path: relative,
      content: "# Sample fact\n\nBlue.\n",
      expectedHash: read.sha256,
    });
    assert.equal(saved.status, 200);
    assert.match(await readFile(file, "utf8"), /Blue/);

    const now = (await api.call(`/memory/record?path=${relative}`)).body;
    const ask = await api.call("/memory/forget", {
      path: relative,
      expectedHash: now.sha256,
    });
    assert.equal(ask.status, 428);
    const forgot = await api.call("/memory/forget", {
      path: relative,
      expectedHash: now.sha256,
      confirmed: true,
    });
    assert.equal(forgot.status, 200);
    await assert.rejects(readFile(file));
    const back = await api.call("/memory/restore", { id: forgot.body.auditId });
    assert.equal(back.status, 200);
    assert.match(await readFile(file, "utf8"), /Blue/);
    for (const outside of ["../secret.md", "01-daily/2026-03-10.md"])
      assert.equal(
        (await api.call(`/memory/record?path=${outside}`)).status,
        400,
      );
  } finally {
    await api.close();
  }
});
