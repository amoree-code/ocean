import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { resolveWithin } from "@ocean/core/shared/paths.js";
import { checkpointTask } from "./checkpoint-task.js";
import { claimTask, releaseTask } from "./claim-task.js";
import { frontmatter, git, withField } from "./dispatch-task.js";

const exec = promisify(execFile);

export type OpenPr = (input: {
  repo: string;
  branch: string;
  base: string;
  title: string;
  body: string;
}) => Promise<string>;

// `gh`, reusing the branch's open PR so a retry never opens a second one.
export const openPrWithGh: OpenPr = async (pr) => {
  const gh = (...args: string[]) =>
    exec("gh", args, { cwd: pr.repo }).then((r) => r.stdout.trim());
  const open = await gh(
    "pr",
    "list",
    "--head",
    pr.branch,
    "--state",
    "open",
    "--json",
    "url",
    "--jq",
    ".[0].url // empty",
  );
  return (
    open ||
    gh(
      "pr",
      "create",
      "--head",
      pr.branch,
      "--base",
      pr.base,
      "--title",
      pr.title,
      "--body",
      pr.body,
    )
  );
};

// Level 2: publish a dispatched change. Without `yes` it only reports what would be published.
// With it, the reviewed commit and nothing else is pushed, and a PR is opened.
export async function approveDispatch(input: {
  taskId: string;
  tasksRoot: string;
  repo: string;
  yes?: boolean;
  base?: string;
  openPr?: OpenPr;
}): Promise<{
  task: string;
  branch: string;
  base: string;
  verdict: string;
  checks: string;
  cost: string;
  title: string;
  body: string;
  files: string[];
  pushed: boolean;
  pr?: string;
}> {
  const { taskId: id, repo } = input;
  const file = resolveWithin(input.tasksRoot, id, "task.md");
  const fields = frontmatter(await readFile(file, "utf8"));
  if (fields.dispatch !== "awaiting-approval")
    throw new Error(
      `${id} is not awaiting approval (dispatch: ${fields.dispatch ?? "unset"})`,
    );
  const { branch, commit, verdict } = fields;
  if (!branch?.startsWith("agent/") || !commit || !verdict)
    throw new Error(
      `${id} has no recorded agent branch, commit and verdict: dispatch it again`,
    );
  // Absent on a task dispatched before the checks step.
  const checks = fields.checks ?? "none";
  const base = input.base ?? fields.base_branch;
  if (!base) throw new Error(`${id} has no base branch: pass --base <branch>`);
  if (base === "main")
    throw new Error("Agent work never targets main: pass --base <branch>");

  const head = (await git(repo, "rev-parse", `refs/heads/${branch}`)).trim();
  if (head !== commit)
    throw new Error(
      `${branch} moved since the review (${head.slice(0, 8)}, reviewed ${commit.slice(0, 8)})`,
    );
  await git(repo, "fetch", "-q", "origin", `refs/heads/${base}`);
  // The reviewed commit's parent must already be on the remote base, or pushing the branch would
  // publish commits nobody approved.
  await git(
    repo,
    "merge-base",
    "--is-ancestor",
    `${commit}^`,
    "FETCH_HEAD",
  ).catch(() => {
    throw new Error(
      `${branch} sits on commits that are not on origin/${base}: push the base first, or pass --base`,
    );
  });

  // The repository may be public, so nothing from the task file or the review goes in the PR.
  const title = `agent(${id}): ${fields.assignee} change`;
  const body = `Change made for ${id} by the \`${fields.assignee}\` agent. Checks: ${checks}. Review by a different agent: ${verdict}.`;
  // --no-renames and -z: both sides of a move, and no quoting, so the check below sees every path.
  const files = (
    await git(
      repo,
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      `${commit}^`,
      commit,
    )
  )
    .split("\0")
    .filter(Boolean);
  // A pushed workflow runs with the repository's secrets, so CI changes are the owner's own push.
  const ci = files.filter((name) => name.toLowerCase().startsWith(".github/"));
  if (ci.length)
    throw new Error(
      `${branch} changes CI files (${ci.join(", ")}): review and push it yourself`,
    );
  // Absent on a task dispatched before the cost was recorded: never shown as zero.
  // A zero means usage was never reported, so it is also "not recorded".
  const cost =
    /^\d+$/.test(fields.spent_tokens ?? "") && Number(fields.spent_tokens) > 0
      ? `${fields.spent_tokens} tokens`
      : "not recorded";
  const plan = {
    task: id,
    branch,
    base,
    verdict,
    checks,
    cost,
    title,
    body,
    files,
  };
  if (!input.yes) return { ...plan, pushed: false };
  if (checks === "failed" || checks === "blocked")
    throw new Error(
      `${id} cannot be approved: its checks ${checks === "failed" ? "failed" : "did not run"}. The task log says why.`,
    );
  if (checks === "passed" && fields.checked_commit !== commit)
    throw new Error(
      `${id} cannot be approved: the checks ran on another commit. Dispatch it again.`,
    );

  const by = "dispatcher/approve";
  await claimTask(id, input.tasksRoot, { by });
  try {
    // The commit, not the branch name, so a move after the check above cannot slip in. Never
    // forced, and the repo's pre-push hook still runs.
    await git(repo, "push", "origin", `${commit}:refs/heads/${branch}`);
    const pr = await (input.openPr ?? openPrWithGh)({
      repo,
      branch,
      base,
      title,
      body,
    });
    await writeFile(
      file,
      withField(
        withField(await readFile(file, "utf8"), "dispatch", "pushed"),
        "pr",
        pr,
      ),
    );
    await checkpointTask(id, input.tasksRoot, {
      note: `Dispatcher: owner approved; pushed ${branch} and opened ${pr}.`,
      next: `Review and merge ${pr} (the owner's call).`,
    });
    return { ...plan, pushed: true, pr };
  } finally {
    await releaseTask(id, input.tasksRoot, { by });
  }
}
