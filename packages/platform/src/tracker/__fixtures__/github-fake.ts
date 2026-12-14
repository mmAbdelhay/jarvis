import { createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeResponse {
  /** Defaults to 200. */
  status?: number;
  /** Sent as JSON. Ignored when `rawBody` is set. */
  body?: unknown;
  /** Sent as-is, e.g. to test malformed JSON. */
  rawBody?: string;
  headers?: Record<string, string>;
  /** Wait this long before answering, e.g. to trigger a client timeout. */
  delayMilliseconds?: number;
  /** Send the headers and half the body, then wait this long before the rest (a stalled stream). */
  stallAfterHeadersMilliseconds?: number;
}

export interface RecordedRequest {
  method: string;
  /** Path with query string, as received. */
  path: string;
  /** Lower-cased header names, as Node parses them. */
  headers: IncomingHttpHeaders;
  body: string;
}

/** A fixed answer, or one computed per request (e.g. to change between calls or honour `if-none-match`). */
export type FakeRoute =
  | FakeResponse
  | ((request: RecordedRequest) => FakeResponse | Promise<FakeResponse>);

export interface FakeHttpServer {
  /** Base URL without a trailing slash, e.g. `http://127.0.0.1:43210`. */
  readonly url: string;
  /** Every request received, in order. */
  readonly requests: readonly RecordedRequest[];
  /** Answers `method path` with `route`. `path` matches with its query string first, then without. */
  respond(method: string, path: string, route: FakeRoute): void;
  close(): Promise<void>;
}

const NOT_FOUND: FakeResponse = { status: 404, body: { message: "Not Found" } };

const routeKey = (method: string, path: string) => `${method.toUpperCase()} ${path}`;

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
};

/** A local HTTP server with canned JSON answers, for testing API clients without the network. */
export const startFakeHttpServer = async (): Promise<FakeHttpServer> => {
  const routes = new Map<string, FakeRoute>();
  const requests: RecordedRequest[] = [];
  const timers = new Set<NodeJS.Timeout>();

  const later = (milliseconds: number, action: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      action();
    }, milliseconds);
    timers.add(timer);
  };

  const send = (response: ServerResponse, canned: FakeResponse) => {
    if (response.destroyed) {
      return;
    }
    const payload = canned.rawBody ?? JSON.stringify(canned.body ?? {});
    response.writeHead(canned.status ?? 200, {
      "content-type": "application/json; charset=utf-8",
      ...canned.headers,
    });
    if (canned.stallAfterHeadersMilliseconds === undefined) {
      response.end(payload);
      return;
    }
    const half = Math.floor(payload.length / 2);
    response.write(payload.slice(0, half));
    later(canned.stallAfterHeadersMilliseconds, () => {
      if (!response.destroyed) {
        response.end(payload.slice(half));
      }
    });
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const method = request.method ?? "GET";
    const path = request.url ?? "/";
    const recorded: RecordedRequest = {
      method,
      path,
      headers: request.headers,
      body: await readBody(request),
    };
    requests.push(recorded);

    const pathname = path.split("?")[0] ?? path;
    const route = routes.get(routeKey(method, path)) ?? routes.get(routeKey(method, pathname));
    const canned = typeof route === "function" ? await route(recorded) : (route ?? NOT_FOUND);

    if (canned.delayMilliseconds === undefined) {
      send(response, canned);
    } else {
      later(canned.delayMilliseconds, () => {
        send(response, canned);
      });
    }
  };

  const server = createServer((request, response) => {
    // A client hanging up mid-body or a throwing route handler must not become an unhandled rejection.
    handle(request, response).catch(() => response.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    requests,
    respond: (method, path, route) => {
      routes.set(routeKey(method, path), route);
    },
    close: async () => {
      for (const timer of timers) {
        clearTimeout(timer);
      }
      timers.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      });
    },
  };
};
