import { homedir } from "node:os";
import path from "node:path";

// Where the Claude clients keep transcripts. Can be moved for a test or another machine.
export const transcriptsRoot = () =>
  process.env.OCEAN_CLAUDE_PROJECTS ??
  path.join(homedir(), ".claude", "projects");
