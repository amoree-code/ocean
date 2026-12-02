import { type FailureRecord, openFailure } from "./failures.js";
import { errorShape, type TelemetryFinding } from "./telemetry.js";

// A recurring error nobody has a record for becomes an open failure record on its own (T-344,
// 3b), so the owner finds it in `ocean health` instead of having to notice it and type
// `ocean failures open`. The mechanism is a placeholder that says so: triage replaces it.

const ID_FROM_SIGNATURE = /[^a-z0-9]+/g;

// `run/TypeError/1a2b3c4d` → `auto-run-typeerror-1a2b3c4d`
export const failureIdFor = (signature: string) =>
  `auto-${signature.toLowerCase().replace(ID_FROM_SIGNATURE, "-")}`;

export async function openRecurringFailures(
  findings: TelemetryFinding[],
  tracked: Set<string>,
  now: Date = new Date(),
): Promise<FailureRecord[]> {
  const opened: FailureRecord[] = [];
  for (const finding of findings) {
    const { signature } = finding;
    if (!signature || tracked.has(signature)) continue;
    const shape = errorShape(finding.line.replace(/^.*\]: /, ""));
    opened.push(
      await openFailure(
        {
          id: failureIdFor(signature),
          title: `Recurring error ${signature}`,
          signature,
          mechanism: `Not triaged yet: opened automatically because this error appeared in ${finding.sessions} sessions (${shape}). Replace this with why it happens.`,
        },
        now,
      ),
    );
    tracked.add(signature);
  }
  return opened;
}
