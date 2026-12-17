import { randomUUID } from "node:crypto";
import { runAgent } from "@ocean/work/runs/run-agent.js";
import { finalText } from "@ocean/work/runs/workflow/execute.js";
import { draftTask } from "@ocean/work/tasks/draft-task.js";
import { listTasks } from "@ocean/work/tasks/list-tasks.js";
import { defaultAgentRuntime } from "../../../composition/runtime.js";

const USAGE =
  'Usage: ocean tasks draft "<one sentence>" [--project <id>] [--go]';

// `ocean tasks draft`: the chief of staff turns one sentence into a task. It only reads; the task
// file is written here. `--go` is the owner's start (assignee + dispatch: ready); without it the
// task waits for `ocean tasks dispatch once` to be armed by hand.
export async function commandDraft(args: string[]): Promise<void> {
  const projectAt = args.indexOf("--project");
  const project = projectAt >= 0 ? (args[projectAt + 1] ?? "ocean") : "ocean";
  const sentence = args.find(
    (arg, index) =>
      !arg.startsWith("--") && (projectAt < 0 || index !== projectAt + 1),
  );
  if (!sentence) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  try {
    const open = (await listTasks("active", project)).map(
      (task) => `${task.id}: ${task.title}`,
    );
    const result = await draftTask({
      project,
      sentence,
      openTasks: open,
      go: args.includes("--go"),
      ask: async (prompt) => {
        const sessionId = randomUUID();
        const session = await runAgent(
          {
            sessionId,
            profileName: "chief-of-staff",
            prompt,
            cwd: process.cwd(),
            lean: true,
            run: { source: "task", label: "draft-task" },
          },
          defaultAgentRuntime,
        );
        const store = await defaultAgentRuntime.openStore();
        return {
          ok: session.status === "completed",
          text: finalText(store, sessionId),
        };
      },
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.drafted) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
