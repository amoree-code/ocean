import {
  runConnectorsCommand,
  runScoutCommand,
} from "../connectors-command.js";
import { router } from "./dispatch.js";
import { commandMarket } from "./market.js";

// One noun for outside apps and tools: `connectors list|doctor|add|remove|auth`, `market ...`
// (was `market`) and `scout <profile>` (was `scout`).
export const commandConnectors = router(
  {
    market: { drop: commandMarket },
    scout: {
      drop: async () => {
        await runScoutCommand(process.argv.slice(3));
      },
    },
  },
  () => runConnectorsCommand(process.argv.slice(3)),
);
