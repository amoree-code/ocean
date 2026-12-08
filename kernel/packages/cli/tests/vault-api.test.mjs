import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEventHub } from "@ocean/services/api/events.js";
import { createApiServer } from "@ocean/services/api/server.js";
import { vaultRoutes } from "../dist/interfaces/cli/api/vault-routes.js";

// T-355: the app's Files page reads and writes notes through these routes, on a synthetic vault.

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "ocean-vault-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "ocean-outside-"));
  process.env.OCEAN_ROOT = root;
  const put = async (relative, content) => {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), content);
  };
  const server = createApiServer({
    events: createEventHub(),
    tokens: "t",
    limits: { read: 100, act: 100 },
    routes: vaultRoutes(),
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
  const q = encodeURIComponent;
  return {
    root,
    outside,
    put,
    call,
    list: (dir = "") => call(`/vault?dir=${q(dir)}`),
    open: (file) => call(`/vault/file?path=${q(file)}`),
    links: (file) => call(`/vault/links?path=${q(file)}`),
    save: (file, content, expectedHash = "") =>
      call("/vault/file", { path: file, content, expectedHash }),
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test("vault: a folder lists its folders and notes, never engine or hidden ones", async () => {
  const api = await setup();
  try {
    await api.put("Home.md", "# Home\n");
    await api.put("photo.png", "x");
    await api.put("notes/b.md", "b");
    await api.put("kernel/README.md", "engine");
    await api.put("bridge/state.md", "state");
    await api.put(".hidden/a.md", "a");
    await writeFile(path.join(api.outside, "private.md"), "private");
    await symlink(api.outside, path.join(api.root, "linked"));
    assert.deepEqual((await api.list()).body, {
      dir: "",
      folders: ["notes"],
      files: ["Home.md"],
    });
    assert.deepEqual((await api.list("notes")).body.files, ["b.md"]);
    for (const dir of ["kernel", ".hidden", "..", "linked", "/etc"])
      assert.equal((await api.list(dir)).status, 400, dir);
    for (const file of [
      "../private.md",
      "linked/private.md",
      "kernel/README.md",
      "photo.png",
    ]) {
      assert.equal((await api.open(file)).status, 400, file);
      assert.equal((await api.save(file, "new")).status, 400, file);
    }
    assert.equal(
      await readFile(path.join(api.outside, "private.md"), "utf8"),
      "private",
    );
  } finally {
    await api.close();
  }
});

test("vault: create, open and save; a stale save is refused and old text is kept", async () => {
  const api = await setup();
  try {
    const made = await api.save("notes/drafts/idea.md", "# idea\n");
    assert.equal(made.status, 200);
    assert.equal((await api.save("notes/drafts/idea.md", "x")).status, 409);

    const opened = (await api.open("notes/drafts/idea.md")).body;
    assert.equal(opened.content, "# idea\n");
    // Longer than the server's usual body cap, with no newline added.
    const long = "سطر ".repeat(8_000);
    assert.equal(
      (await api.save(opened.path, long, opened.sha256)).status,
      200,
    );
    assert.equal(
      await readFile(path.join(api.root, opened.path), "utf8"),
      long,
    );
    const stale = await api.save(opened.path, "lost", opened.sha256);
    assert.equal(stale.status, 409);
    assert.match(stale.body.error, /changed on disk/);

    const versions = path.join(api.root, "bridge/state/memory/versions");
    const [id] = await readdir(versions);
    assert.equal(
      await readFile(path.join(versions, id, opened.path), "utf8"),
      "# idea\n",
    );
    // A workspace with no memory index yet still saves under 02-personal/.
    for (const file of ["02-personal/notes/a.md", "02-personal/b.md"])
      assert.equal((await api.save(file, "x")).status, 200, file);
    assert.equal((await api.open("missing.md")).status, 404);
    assert.equal((await api.save("big.md", "x".repeat(200_001))).status, 413);
    const secret = `token ghp_${"a1B2".repeat(9)}`;
    assert.equal((await api.save("secret.md", secret)).status, 400);
  } finally {
    await api.close();
  }
});

test("vault: the notes that link to a note, by wiki link or relative link", async () => {
  const api = await setup();
  try {
    await api.put("projects/plan.md", "# Plan\n");
    await api.put("daily/today.md", "[[plan]] and [[projects/plan|the plan]]");
    await api.put("projects/other.md", "see [it](plan.md), not [[planet]]");
    assert.deepEqual((await api.links("projects/plan.md")).body, {
      links: [
        { path: "daily/today.md", mentions: 2 },
        { path: "projects/other.md", mentions: 1 },
      ],
      total: 2,
    });
  } finally {
    await api.close();
  }
});
