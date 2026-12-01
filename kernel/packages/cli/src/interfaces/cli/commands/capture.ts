import { runCaptureCommand } from "../capture-command.js";
import { runDesktopCommand } from "../desktop-command.js";
import { runNoteCommand } from "../note-command.js";
import { runPullCommand } from "../pull-command.js";
import { router } from "./dispatch.js";
import { commandIdea } from "./idea.js";
import { commandObserve } from "./observe.js";

// One inbox: `capture add|scan|list|promote|discard` as before, plus note, idea, observe,
// import (was `pull`) and desktop.
export const commandCapture = router(
  {
    note: { drop: () => runNoteCommand(process.argv.slice(3)) },
    idea: { drop: commandIdea },
    observe: { drop: commandObserve },
    import: { drop: () => runPullCommand(process.argv.slice(3)) },
    desktop: { drop: () => runDesktopCommand(process.argv.slice(3)) },
  },
  async () => {
    await runCaptureCommand(process.argv[3] ?? "", process.argv.slice(4));
  },
);
