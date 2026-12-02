import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";

// T-345 slice 3b: a record operation tells the capture what it is about to overwrite or create,
// so the decision engine can undo it later. Outside a capture the call does nothing, so every
// existing caller of the operations behaves exactly as before.
export type WriteCapture = {
  // Absolute path of the file the operation is about to write.
  path: string;
  // Its content before the write; null when the write creates it.
  before: string | null;
};

const storage = new AsyncLocalStorage<WriteCapture[]>();

export async function captureBeforeWrite(target: string): Promise<void> {
  const captures = storage.getStore();
  if (!captures || captures.some((entry) => entry.path === target)) return;
  let before: string | null = null;
  try {
    before = await readFile(target, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  captures.push({ path: target, before });
}

export async function withWriteCapture<T>(
  run: () => Promise<T>,
): Promise<{ value: T; captures: WriteCapture[] }> {
  const captures: WriteCapture[] = [];
  const value = await storage.run(captures, run);
  return { value, captures };
}
