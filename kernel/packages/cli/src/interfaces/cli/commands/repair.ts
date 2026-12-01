import {
  hasFailures,
  repairWorkspace,
  workspaceReport,
} from "@ocean/services/health/workspace-doctor.js";
import { defaultWrapperManager } from "../../../composition/runtime.js";

export async function commandRepair(): Promise<void> {
  const apply = process.argv.includes("--apply");
  if (!apply) {
    const report = await workspaceReport(defaultWrapperManager);
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          fixable: report.findings.filter((finding) => finding.fixable),
          findings: report.findings,
        },
        null,
        2,
      ),
    );
  } else {
    const result = await repairWorkspace(defaultWrapperManager);
    console.log(
      JSON.stringify(
        { applied: result.changes, findings: result.findings },
        null,
        2,
      ),
    );
    if (hasFailures(result.findings)) process.exitCode = 1;
  }
}
