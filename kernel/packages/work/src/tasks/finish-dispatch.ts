import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { resolveWithin } from "@ocean/core/shared/paths.js";
import { tickCriteria, uncheckedCriteria } from "./archive-tasks.js";
import { checkpointTask } from "./checkpoint-task.js";
import { frontmatter, git, withField } from "./dispatch-task.js";

const exec = promisify(execFile);

// Whether a PR has been merged, by its URL; `gh` unless a test passes its own.
export type PrMerged = (pr: string, repo: string) => Promise<boolean>;

export const prMergedWithGh: PrMerged = async (pr, repo) => {
  const { stdout } = await exec(
    "gh",
    ["pr", "view", pr, "--json", "state", "--jq", ".state"],
    { cwd: repo },
  );
  return stdout.trim() === "MERGED";
};

export type FinishResult = {
  task: string;
  pr: string;
  worktree: string | null;
  branch: string;
  // Whether the task itself was closed; when not, `why` says what it still needs.
  closed: boolean;
  why?: string;
  // Definition-of-done items nobody has ticked; `--done` is the owner confirming them.
  unconfirmed?: string[];
};

// Follow-up commits (a changelog line, a CI fix) are safe to drop once the whole branch is in the
// remote base and the reviewed commit is still under them. A squash merge or a rewritten branch
// fails the check, so it is kept for the owner to look at.
async function followUpsMerged(
  repo: string,
  head: string,
  commit: string,
  base: string | undefined,
): Promise<boolean> {
  if (!base) return false;
  try {
    await git(repo, "fetch", "--quiet", "origin", base);
    await git(repo, "merge-base", "--is-ancestor", commit, head);
    await git(repo, "merge-base", "--is-ancestor", head, `origin/${base}`);
    return true;
  } catch {
    return false;
  }
}

// After the owner merged the PR: remove the agent's worktree and local branch and close the task,
// so nothing is left behind. It changes nothing until the PR is merged on the remote, removes only
// a branch that is still at the reviewed commit or whose later commits are already in the base, and never touches the remote (no push, no delete).
// A task it cleaned up but could not close can be finished again.
export async function finishDispatch(input: {
  taskId: string;
  tasksRoot: string;
  repo: string;
  prMerged?: PrMerged;
  // The owner confirms the Definition of done; the developer cannot write the task file.
  done?: boolean;
  // Closes the task (`tasks complete`); its refusal leaves the task open and is reported.
  complete?: (id: string) => Promise<void>;
}): Promise<FinishResult> {
  const { taskId: id, repo } = input;
  const file = resolveWithin(input.tasksRoot, id, "task.md");
  const fields = frontmatter(await readFile(file, "utf8"));
  if (
    (fields.dispatch !== "pushed" && fields.dispatch !== "merged") ||
    !fields.pr ||
    !fields.branch ||
    !fields.commit
  )
    throw new Error(
      `${id} has no pushed dispatch to finish (dispatch: ${fields.dispatch ?? "unset"})`,
    );
  const { branch, commit, pr } = fields;
  if (!branch.startsWith("agent/"))
    throw new Error(`${id} names ${branch}, which is not an agent branch`);
  if (!(await (input.prMerged ?? prMergedWithGh)(pr, repo)))
    throw new Error(`${pr} is not merged yet: nothing was removed`);

  // The worktree that has the branch checked out, found by git rather than a recorded path.
  const listing = await git(repo, "worktree", "list", "--porcelain");
  let worktree: string | null = null;
  for (const block of listing.split("\n\n")) {
    if (block.includes(`branch refs/heads/${branch}`))
      worktree = /^worktree (.+)$/m.exec(block)?.[1] ?? null;
  }
  const head = await git(
    repo,
    "rev-parse",
    "--verify",
    `refs/heads/${branch}`,
  ).then(
    (out) => out.trim(),
    () => null,
  );
  // Work added after the reviewed commit is kept, unless it is already in the remote base.
  if (
    head &&
    head !== commit &&
    !(await followUpsMerged(repo, head, commit, fields.base_branch))
  )
    throw new Error(
      `${branch} has moved since the reviewed commit and the new work is not in ${fields.base_branch || "its base"} yet: left in place, remove it by hand`,
    );
  if (worktree) await git(repo, "worktree", "remove", "--force", worktree);
  if (head) await git(repo, "branch", "-D", branch);
  await git(repo, "worktree", "prune");

  if (fields.dispatch === "pushed") {
    await writeFile(
      file,
      withField(await readFile(file, "utf8"), "dispatch", "merged"),
    );
    await checkpointTask(id, input.tasksRoot, {
      note: `Dispatcher: ${pr} is merged; removed ${worktree ?? "no worktree"} and ${branch}.`,
    });
  }
  const source = await readFile(file, "utf8");
  let unconfirmed = uncheckedCriteria(source);
  if (input.done && unconfirmed.length) {
    await writeFile(file, tickCriteria(source));
    await checkpointTask(id, input.tasksRoot, {
      note: `Dispatcher: owner confirmed the definition of done (${unconfirmed.length} items).`,
    });
    unconfirmed = [];
  }
  let closed = false;
  let why: string | undefined;
  if (input.complete) {
    try {
      await input.complete(id);
      closed = true;
    } catch (error) {
      why = error instanceof Error ? error.message : String(error);
    }
  } else why = "no completion step given";
  return {
    task: id,
    pr,
    worktree,
    branch,
    closed,
    ...(why ? { why } : {}),
    ...(!closed && unconfirmed.length ? { unconfirmed } : {}),
  };
}
