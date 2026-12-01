import { runBriefCommand } from "../brief-command.js";
import { runDistillCommand } from "../distill-command.js";
import { runExpressCommand } from "../express-command.js";
import { runHarvestCommand } from "../harvest-command.js";
import { runInterestsCommand } from "../interests-command.js";
import { runRhythmCommand } from "../rhythm-command.js";
import { commandDaily } from "./daily.js";
import { type CommandHandler, router } from "./dispatch.js";

const rest = () => process.argv.slice(3);

// A flag the distill command takes first, kept as its own word: `day week`, `day month`.
const distill =
  (flag: "--week" | "--month"): CommandHandler =>
  () =>
    runDistillCommand([flag, ...rest()]);

// One daily pipeline: `day start [--apply]` (was `daily start`), `day end` (was `harvest`),
// `day week` / `day month` (was `distill --week|--month`), `day brief`, `day interests`,
// `day express`, `day auto` (was `rhythm`, run once a period by the service).
export const commandDay = router(
  {
    start: { keep: commandDaily },
    end: { drop: () => runHarvestCommand(rest()) },
    week: { drop: distill("--week") },
    month: { drop: distill("--month") },
    brief: { drop: () => runBriefCommand(rest()) },
    interests: { drop: () => runInterestsCommand(rest()) },
    express: { drop: () => runExpressCommand(rest()) },
    auto: { drop: () => runRhythmCommand(rest()) },
  },
  commandDaily,
);
