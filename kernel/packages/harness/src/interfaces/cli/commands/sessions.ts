import { runSessionsCommand } from "../sessions-command.js";
import { router } from "./dispatch.js";
import { commandHandoff } from "./handoff.js";
import { commandSession } from "./session.js";

// One noun for recorded sessions: list, show, summary, events, resume, promote, doctor, compact
// (was `session`), handoff (was `handoff`), relink and cost.
export const commandSessions = router(
  {
    relink: { keep: () => runSessionsCommand(process.argv.slice(3)) },
    cost: { keep: () => runSessionsCommand(process.argv.slice(3)) },
    handoff: { drop: commandHandoff },
  },
  commandSession,
);
