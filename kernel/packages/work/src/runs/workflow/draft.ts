import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "@ocean/core/shared/fs-utils.js";
import {
  parseWorkflow,
  type Workflow,
  withEnabled,
  workflowsDir,
} from "./workflow.js";

// T-346 (Phase 4b, increment 5): create by talking. The owner says what they want, the chat
// agent drafts the workflow file, and Ocean checks it, shows the preview, and saves it only
// when the owner approves. A saved draft is always switched off: turning it on is its own step
// (`ocean workflows enable`), so approving the text never starts anything.

export type DraftResult =
  | { ok: false; problems: string[] }
  | { ok: true; saved: boolean; workflow: Workflow };

export async function draftWorkflow(
  id: string,
  content: string,
  options: { save: boolean },
  dir: string = workflowsDir(),
): Promise<DraftResult> {
  const entry = parseWorkflow(id, content);
  if (!entry.workflow) return { ok: false, problems: entry.problems };
  const file = path.join(dir, `${id}.md`);
  if (!options.save)
    return { ok: true, saved: false, workflow: entry.workflow };
  if (existsSync(file))
    return {
      ok: false,
      problems: [`a workflow named ${id} already exists; nothing was changed`],
    };
  const off = withEnabled(content, false);
  if (off === null) return { ok: false, problems: ["no frontmatter"] };
  await mkdir(dir, { recursive: true });
  await atomicWrite(file, off);
  return {
    ok: true,
    saved: true,
    workflow: { ...entry.workflow, enabled: false },
  };
}
