import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import { meetingRoutes } from "../dist/interfaces/cli/api/meeting-routes.js";

// T-355: the app's Meetings page reads the Markdown files `minutes` writes, on synthetic ones.

const FULL = `---
title: Design review
type: meeting
date: 2026-12-08T16:00:00+03:00
duration: 19m
decisions:
  - text: Ocean stays hidden until called
action_items:
  - assignee: Sam
    task: Draw the icons
    status: open
---

## Summary

Not the transcript.

## Transcript

[0:00] Plain line
[SPEAKER_1 0:05] Labelled line
**Sam**: Named line
`;

async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ocean-meetings-"));
  process.env.OCEAN_MEETINGS_DIR = dir;
  const put = async (name, content) => {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), content);
  };
  const server = createApiServer({
    events: createEventHub(),
    tokens: "t",
    limits: { read: 100, act: 100 },
    routes: meetingRoutes(),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const call = async (route) => {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}${route}`,
      { headers: { authorization: "Bearer t" } },
    );
    return { status: response.status, body: await response.json() };
  };
  return {
    put,
    list: () => call("/meetings"),
    open: (id) => call(`/meetings/file?id=${encodeURIComponent(id)}`),
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test("meetings: newest first, memos included, restricted ones never shown", async () => {
  const api = await setup();
  try {
    await api.put("2026-12-08-design.md", FULL);
    await api.put(
      "memos/idea.md",
      "---\ntitle: Idea\ndate: 2026-12-09T10:00:00+03:00\n---\n",
    );
    await api.put(
      "secret.md",
      "---\ntitle: Secret\nsensitivity: restricted\n---\n",
    );
    await api.put("notes.txt", "x");
    const { meetings } = (await api.list()).body;
    assert.deepEqual(
      meetings.map((m) => m.id),
      ["memos/idea.md", "2026-12-08-design.md"],
    );
    assert.equal((await api.open("secret.md")).status, 404);
  } finally {
    await api.close();
  }
});

test("meetings: one opens with its transcript, decisions and actions", async () => {
  const api = await setup();
  try {
    await api.put("design.md", FULL);
    const { body } = await api.open("design.md");
    assert.equal(body.title, "Design review");
    assert.deepEqual(body.transcript, [
      { speaker: "", time: "0:00", text: "Plain line" },
      { speaker: "SPEAKER_1", time: "0:05", text: "Labelled line" },
      { speaker: "Sam", time: "", text: "Named line" },
    ]);
    assert.deepEqual(body.decisions, ["Ocean stays hidden until called"]);
    assert.deepEqual(body.actions, [
      { task: "Draw the icons", assignee: "Sam", due: "", done: false },
    ]);
    for (const id of ["../design.md", "a/b.md", ".hidden.md", "/etc/x.md"])
      assert.equal((await api.open(id)).status, 400, id);
    assert.equal((await api.open("gone.md")).status, 404);
  } finally {
    await api.close();
  }
});
