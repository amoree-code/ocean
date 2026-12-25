import { mkdir, open, readFile, rm } from "node:fs/promises";
import path from "node:path";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

// One process at a time for work that takes minutes; a second one is refused with `busy`, it does
// not wait. A lock whose process is gone is taken over. Not withFileLock: that one is for quick
// writes and takes over any lock older than a minute.
export async function withProcessLock<T>(
  lock: string,
  busy: () => Error,
  work: () => Promise<T>,
): Promise<T> {
  await mkdir(path.dirname(lock), { recursive: true });
  for (let attempt = 0; ; attempt += 1) {
    try {
      const handle = await open(lock, "wx", 0o600);
      await handle.writeFile(String(process.pid));
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number(await readFile(lock, "utf8").catch(() => ""));
      if (attempt > 0 || !(pid > 0) || alive(pid)) throw busy();
      await rm(lock, { force: true });
    }
  }
  try {
    return await work();
  } finally {
    await rm(lock, { force: true });
  }
}
