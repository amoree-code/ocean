import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { authorize, parseCredentials, type Scope } from "./auth.js";
import type { EventHub } from "./events.js";
import { createRateLimiter } from "./rate-limit.js";

// The local API server (T-344, 3d): localhost only, bearer tokens with scopes, a rate limit per
// token, a body cap, JSON in and out, and one server-sent-events stream. It knows nothing about
// Ocean's data: callers hand it routes.

type ApiRequest = {
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  // The bearer token as sent, for a route that does its own auth.
  token: string | undefined;
  // Who the token belongs to (`own` routes: "").
  caller: string;
};

type ApiResult = {
  status: number;
  body: unknown;
  contentType?: string;
  // A streamed answer: each value goes out as one line of JSON (NDJSON) as soon as it comes,
  // and `body` is ignored. Stops early when the caller hangs up.
  lines?: AsyncIterable<unknown>;
};

export type ApiRoute = {
  method: "GET" | "POST";
  // "/profiles/:id" — a `:name` segment matches one path segment.
  path: string;
  // `own`: the route checks the token itself (the webhook gateway keeps its own tokens).
  scope: Scope | "own";
  // A larger body cap than the server's, for the one route that needs it.
  maxBodyBytes?: number;
  handler: (request: ApiRequest) => Promise<ApiResult> | ApiResult;
};

type ApiServerOptions = {
  // Token spec, see auth.ts. Empty: nothing is served but 401.
  tokens: string;
  routes: ApiRoute[];
  events: EventHub;
  // Hits per minute per token.
  limits?: { read: number; act: number };
  maxBodyBytes?: number;
  heartbeatMs?: number;
};

const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

function matchPath(
  pattern: string,
  actual: string,
): Record<string, string> | null {
  const want = pattern.split("/");
  const have = actual.split("/");
  if (want.length !== have.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < want.length; index += 1) {
    if (want[index].startsWith(":")) {
      if (!have[index]) return null;
      try {
        params[want[index].slice(1)] = decodeURIComponent(have[index]);
      } catch {
        return null;
      }
    } else if (want[index] !== have[index]) return null;
  }
  return params;
}

async function sendLines(
  response: ServerResponse,
  status: number,
  lines: AsyncIterable<unknown>,
): Promise<void> {
  response.writeHead(status, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-store",
  });
  for await (const line of lines) {
    if (response.destroyed) break;
    response.write(`${JSON.stringify(line)}\n`);
  }
  response.end();
}

function send(
  response: ServerResponse,
  result: ApiResult,
): void | Promise<void> {
  if (result.lines) return sendLines(response, result.status, result.lines);
  const text = typeof result.body === "string";
  response.writeHead(result.status, {
    "content-type":
      result.contentType ??
      (text ? "text/plain; charset=utf-8" : "application/json"),
    "cache-control": "no-store",
  });
  response.end(text ? (result.body as string) : JSON.stringify(result.body));
}

const fail = (status: number, error: string): ApiResult => ({
  status,
  body: { error },
});

// null when the body went over the cap (the connection is cut), undefined when there was none.
// Answer 413 first, then drop the connection: destroying it before the reply reaches the client
// turns a clean refusal into a reset.
function tooLarge(request: IncomingMessage, response: ServerResponse): void {
  response.setHeader("connection", "close");
  response.once("finish", () => request.destroy());
  send(response, fail(413, "Request too large"));
}

function readBody(
  request: IncomingMessage,
  cap: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > cap) {
        request.removeAllListeners("data");
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => resolve(null));
  });
}

function stream(
  request: IncomingMessage,
  response: ServerResponse,
  events: EventHub,
  heartbeatMs: number,
): void {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  const write = (type: string, data: unknown) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
  write("ready", { at: new Date().toISOString() });
  const unsubscribe = events.subscribe((event) =>
    write(event.type, event.data),
  );
  const beat = setInterval(
    () => response.write(": keep-alive\n\n"),
    heartbeatMs,
  );
  request.on("close", () => {
    clearInterval(beat);
    unsubscribe();
  });
}

export function createApiServer(options: ApiServerOptions): Server {
  const credentials = parseCredentials(options.tokens);
  const limits = options.limits ?? { read: 120, act: 10 };
  const allowRead = createRateLimiter(limits.read, 60_000);
  const allowAct = createRateLimiter(limits.act, 60_000);
  const cap = options.maxBodyBytes ?? 16_000;

  return createServer(async (request, response) => {
    try {
      // A page in the owner's browser must not reach this through DNS rebinding.
      if (!LOCAL_HOST.test(request.headers.host ?? ""))
        return send(response, fail(403, "Forbidden host"));
      const url = new URL(request.url ?? "/", "http://localhost");
      const method = request.method ?? "GET";
      const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");

      const isStream = url.pathname === "/events" && method === "GET";
      let route: ApiRoute | undefined;
      let params: Record<string, string> = {};
      let pathKnown = false;
      for (const candidate of options.routes) {
        const found = matchPath(candidate.path, url.pathname);
        if (!found) continue;
        pathKnown = true;
        if (candidate.method !== method) continue;
        route = candidate;
        params = found;
        break;
      }

      if (route?.scope === "own") {
        const body = await readBody(request, cap);
        if (body === null) {
          return tooLarge(request, response);
        }
        let parsed: unknown;
        try {
          parsed = body ? JSON.parse(body) : undefined;
        } catch {
          return send(response, fail(400, "Invalid JSON"));
        }
        return send(
          response,
          await route.handler({
            params,
            query: url.searchParams,
            body: parsed,
            token,
            caller: "",
          }),
        );
      }

      const scope: Scope | undefined = isStream
        ? "read"
        : (route?.scope as Scope | undefined);
      const auth = authorize(credentials, token, scope);
      if (!auth.ok)
        return send(
          response,
          fail(auth.status, auth.status === 401 ? "Unauthorized" : "Forbidden"),
        );
      if (!isStream && !route)
        return send(
          response,
          pathKnown ? fail(405, "Method not allowed") : fail(404, "Not found"),
        );
      const allowed = (scope === "act" ? allowAct : allowRead)(
        `${auth.id}:${scope ?? "read"}`,
      );
      if (!allowed) return send(response, fail(429, "Rate limit exceeded"));
      if (isStream)
        return stream(
          request,
          response,
          options.events,
          options.heartbeatMs ?? 25_000,
        );

      let parsed: unknown;
      if (method === "POST") {
        const body = await readBody(request, route?.maxBodyBytes ?? cap);
        if (body === null) {
          return tooLarge(request, response);
        }
        try {
          parsed = body ? JSON.parse(body) : undefined;
        } catch {
          return send(response, fail(400, "Invalid JSON"));
        }
      }
      // awaited here, so a stream that fails part-way lands in the catch below
      return await send(
        response,
        await (route as ApiRoute).handler({
          params,
          query: url.searchParams,
          body: parsed,
          token,
          caller: auth.id,
        }),
      );
    } catch {
      if (!response.headersSent) send(response, fail(500, "Internal error"));
      else response.end();
    }
  });
}
