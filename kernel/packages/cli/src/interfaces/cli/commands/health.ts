import { runCuratorCommand } from "../curator-command.js";
import { runFailuresCommand } from "../failures-command.js";
import { runScorecardCommand } from "../scorecard-command.js";
import { runTelemetryCommand } from "../telemetry-command.js";
import { runUpkeepCommand } from "../upkeep-command.js";
import { router } from "./dispatch.js";

const rest = () => process.argv.slice(3);

// What Ocean knows about its own state, one noun: `health` (the scorecard), `health failures`,
// `health telemetry`, `health curator`, `health nightly` (was `upkeep`) and `health scorecard`.
export const commandHealth = router(
  {
    failures: { drop: () => runFailuresCommand(rest()) },
    telemetry: { drop: () => runTelemetryCommand(rest()) },
    curator: { drop: () => runCuratorCommand(rest()) },
    nightly: { drop: () => runUpkeepCommand(rest()) },
    scorecard: { drop: () => runScorecardCommand(rest()) },
  },
  () => runScorecardCommand(rest()),
);
