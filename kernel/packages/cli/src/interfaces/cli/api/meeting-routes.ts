import {
  deleteMeeting,
  listMeetings,
  readMeeting,
  renameMeeting,
} from "@ocean/brain/meetings/meeting-files.js";
import { MemoryContractError } from "@ocean/core/domain/mcp/memory-contract.js";
import type { ApiRoute } from "@ocean/services/api/server.js";

// Meetings (T-355): list, read, rename and delete. Recording is the desktop app's own job,
// because the microphone permission belongs to it and not to this service.

async function meeting(work: () => Promise<unknown>) {
  try {
    return { status: 200, body: await work() };
  } catch (error) {
    if (!(error instanceof MemoryContractError)) throw error;
    return {
      status: error.code === "MISSING" ? 404 : 400,
      body: { error: error.message },
    };
  }
}
const field = (body: unknown, name: string) => {
  const value = (body as Record<string, unknown> | null | undefined)?.[name];
  return typeof value === "string" ? value : "";
};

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
    {
      method: "POST",
      path: "/meetings/rename",
      scope: "act",
      handler: ({ body }) =>
        meeting(() => renameMeeting(field(body, "id"), field(body, "title"))),
    },
    {
      method: "POST",
      path: "/meetings/delete",
      scope: "act",
      handler: ({ body }) => meeting(() => deleteMeeting(field(body, "id"))),
    },
  ];
}
