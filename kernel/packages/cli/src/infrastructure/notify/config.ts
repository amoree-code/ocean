import { readFile } from "node:fs/promises";
import type { NotifyConfig } from "@ocean/core/domain/notify/notify.js";
import { oceanPath, SYSTEM_DIR } from "@ocean/core/shared/paths.js";

// bridge/config/notify.json, e.g. {"quietHours": {"start": "22:00", "end": "07:00"},
// "muted": ["client"]}. Absent or unreadable means no quiet hours and nothing muted.
export async function readNotifyConfig(): Promise<NotifyConfig> {
  try {
    const parsed = JSON.parse(
      await readFile(oceanPath(SYSTEM_DIR, "config", "notify.json"), "utf8"),
    ) as NotifyConfig;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
