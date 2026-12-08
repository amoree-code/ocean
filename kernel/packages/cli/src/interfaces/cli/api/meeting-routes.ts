import {
  listMeetings,
  readMeeting,
} from "@ocean/brain/meetings/meeting-files.js";
import { MemoryContractError } from "@ocean/core/domain/mcp/memory-contract.js";
import type { ApiRoute } from "@ocean/services/api/server.js";

// Meetings (T-355): read-only. Recording is the desktop app's own job, because the microphone
// permission belongs to it and not to this service.

export function meetingRoutes(): ApiRoute[] {
  return [
    {
      method: "GET",
      path: "/meetings",
      scope: "read",
      handler: async () => ({ status: 200, body: await listMeetings() }),
    },
    {
      method: "GET",
      path: "/meetings/file",
      scope: "read",
      handler: async ({ query }) => {
        try {
          return {
            status: 200,
            body: await readMeeting(query.get("id") ?? ""),
          };
        } catch (error) {
          if (!(error instanceof MemoryContractError)) throw error;
          return {
            status: error.code === "MISSING" ? 404 : 400,
            body: { error: error.message },
          };
        }
      },
    },
  ];
}
