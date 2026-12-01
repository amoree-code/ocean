import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { withFileLock } from "@ocean/core/shared/fs-utils.js";

async function withDir(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ocean-file-lock-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a lock left by a dead process is taken over", async () => {
  await withDir(async (dir) => {
    const target = path.join(dir, "shared.md");
    // A pid far above any real one stands in for a crashed writer.
    await writeFile(`${target}.lock`, "999999999\n");
    const ran = await withFileLock(target, async () => "ran");
    assert.equal(ran, "ran");
    await assert.rejects(stat(`${target}.lock`), { code: "ENOENT" });
  });
});

test("a lock held past the age cap is stale even when its pid is alive", async () => {
  await withDir(async (dir) => {
    const target = path.join(dir, "shared.md");
    const lock = `${target}.lock`;
    // A reused pid looks alive; only the lock's age shows it is abandoned.
    await writeFile(lock, `${process.pid} abandoned`);
    const old = new Date(Date.now() - 120_000);
    await utimes(lock, old, old);
    const ran = await withFileLock(target, async () => "ran");
    assert.equal(ran, "ran");
    await assert.rejects(stat(lock), { code: "ENOENT" });
  });
});

test("withFileLock never removes a lock it no longer owns", async () => {
  await withDir(async (dir) => {
    const target = path.join(dir, "shared.md");
    await withFileLock(target, async () => {
      await writeFile(`${target}.lock`, "1 someone-else");
    });
    assert.equal(await readFile(`${target}.lock`, "utf8"), "1 someone-else");
  });
});
