import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { TabId } from "@jarvis/core";
import type { DebugSession } from "./browser-host.js";

/**
 * A debug tab's bridge: one page's DevTools Protocol session, served over
 * loopback HTTP so a local tool (Claude Code, a script) can drive that page
 * and nothing else.
 *
 * Electron cannot open a remote-debugging port after launch, and one opened
 * at launch would expose every tab and Jarvis's own renderer. This attaches
 * webContents.debugger to the one page instead, and filters what crosses.
 *
 * HTTP rather than a WebSocket: no new dependency, and curl can drive it.
 *   POST /<token>/send    {"method": "Runtime.evaluate", "params": {...}}
 *   GET  /<token>/events?after=<seq>&wait=<ms>   long-polls the page's events
 *   GET  /<token>/info
 */

/** Every debug tab shares one partition: signed in once, kept across tabs,
 *  and never a project's own cookie jar. */
export const DEBUG_PARTITION = "persist:jarvis-debug";

/** Page-scoped domains only. Target and Browser would reach past the page. */
const ALLOWED_DOMAINS: ReadonlySet<string> = new Set([
  "Accessibility",
  "CSS",
  "DOM",
  "DOMSnapshot",
  "DOMStorage",
  "Emulation",
  "Fetch",
  "Input",
  "Log",
  "Network",
  "Overlay",
  "Page",
  "Runtime",
]);

const METHOD_PATTERN = /^([A-Z][A-Za-z]*)\.([a-zA-Z]+)$/;
const EVENT_BUFFER = 500;
const MAX_WAIT_MS = 25_000;
/** Some input never answers on a hidden page (a mouse wheel waits for a
 *  compositor frame that never comes); a caller must not hang with it. */
const COMMAND_TIMEOUT_MS = 30_000;

export type BridgeRequest = {
  method: string;
  /** Path and query, as the request line carries it. */
  url: string;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: string;
};

export type BridgeResponse = { status: number; body: unknown };

export type BridgeServer = { port: number; close(): void };

export type DebugTabInfo = { tabId: TabId; port: number; token: string; url: string };

export type DebugEvent = { seq: number; method: string; params: unknown };

export type DebugBridgeDeps = {
  listen(handle: (request: BridgeRequest) => Promise<BridgeResponse>): Promise<BridgeServer>;
  /** A fresh unguessable token. */
  token(): string;
  /** Where a local tool finds the port and token: a file only the user can read. */
  writeInfo(info: DebugTabInfo): void;
  removeInfo(tabId: TabId): void;
  log(line: string): void;
};

export type DebugBridge = {
  start(tabId: TabId, session: DebugSession): Promise<void>;
  stop(tabId: TabId): void;
  stopAll(): void;
  has(tabId: TabId): boolean;
};

type Live = {
  session: DebugSession;
  server: BridgeServer | undefined;
  token: string;
  events: DebugEvent[];
  seq: number;
  waiters: Set<() => void>;
  stopped: boolean;
};

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function header(request: BridgeRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Method and params picked field by field; anything else is refused. */
function parseCommand(
  body: string,
): { method: string; params: Record<string, unknown> | undefined } | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "body is not JSON";
  }
  if (typeof parsed !== "object" || parsed === null) return "body is not an object";
  const { method, params } = parsed as { method?: unknown; params?: unknown };
  if (typeof method !== "string") return "method is required";
  const match = METHOD_PATTERN.exec(method);
  if (match === null) return "method is malformed";
  if (!ALLOWED_DOMAINS.has(match[1] as string)) return `domain ${match[1]} is not allowed`;
  if (params === undefined) return { method, params: undefined };
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return "params must be an object";
  }
  return { method, params: params as Record<string, unknown> };
}

export function createDebugBridge(deps: DebugBridgeDeps): DebugBridge {
  const live = new Map<TabId, Live>();

  const stop = (tabId: TabId, detach: boolean): void => {
    const entry = live.get(tabId);
    if (entry === undefined) return;
    live.delete(tabId);
    entry.stopped = true;
    for (const wake of entry.waiters) wake();
    entry.waiters.clear();
    entry.server?.close();
    deps.removeInfo(tabId);
    if (detach) {
      try {
        entry.session.detach();
      } catch {
        // The page is already gone.
      }
    }
  };

  const handle = async (
    tabId: TabId,
    entry: Live,
    request: BridgeRequest,
  ): Promise<BridgeResponse> => {
    const port = entry.server?.port;
    // A browser page sends Origin; a local tool does not. Refusing it shuts
    // out any website that finds the port.
    if (header(request, "origin") !== undefined) return { status: 403, body: { error: "origin" } };
    // DNS rebinding: a hostile name resolving to 127.0.0.1 carries its own Host.
    const host = header(request, "host");
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      return { status: 403, body: { error: "host" } };
    }
    const url = new URL(request.url, "http://127.0.0.1");
    const [, token = "", action = ""] = url.pathname.split("/");
    if (!sameToken(token, entry.token)) return { status: 404, body: { error: "not found" } };
    if (entry.stopped) return { status: 410, body: { error: "stopped" } };

    if (request.method === "GET" && action === "info") {
      return { status: 200, body: { tabId } };
    }

    if (request.method === "GET" && action === "events") {
      const after = Number(url.searchParams.get("after") ?? "0");
      const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? "0"), 0), MAX_WAIT_MS);
      const pending = (): DebugEvent[] =>
        entry.events.filter((event) => event.seq > (Number.isFinite(after) ? after : 0));
      if (pending().length === 0 && Number.isFinite(wait) && wait > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(done, wait);
          function done(): void {
            clearTimeout(timer);
            entry.waiters.delete(done);
            resolve();
          }
          entry.waiters.add(done);
        });
      }
      return { status: 200, body: { events: pending(), next: entry.seq } };
    }

    if (request.method === "POST" && action === "send") {
      if (!(header(request, "content-type") ?? "").startsWith("application/json")) {
        return { status: 415, body: { error: "content-type must be application/json" } };
      }
      const command = parseCommand(request.body);
      if (typeof command === "string") return { status: 400, body: { error: command } };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          entry.session.send(command.method, command.params),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error(`${command.method} timed out`)),
              COMMAND_TIMEOUT_MS,
            );
          }),
        ]);
        return { status: 200, body: { result } };
      } catch (error) {
        return {
          status: 502,
          body: { error: error instanceof Error ? error.message : String(error) },
        };
      } finally {
        clearTimeout(timer);
      }
    }

    return { status: 404, body: { error: "not found" } };
  };

  return {
    async start(tabId, session) {
      if (live.has(tabId)) return;
      try {
        session.attach();
      } catch (error) {
        deps.log(
          `debug tab ${tabId}: could not attach: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
      const entry: Live = {
        session,
        server: undefined,
        token: deps.token(),
        events: [],
        seq: 0,
        waiters: new Set(),
        stopped: false,
      };
      live.set(tabId, entry);
      session.onEvent((method, params) => {
        if (entry.stopped) return;
        entry.seq += 1;
        entry.events.push({ seq: entry.seq, method, params });
        if (entry.events.length > EVENT_BUFFER) entry.events.shift();
        for (const wake of [...entry.waiters]) wake();
      });
      session.onDetach(() => stop(tabId, false));

      let server: BridgeServer;
      try {
        server = await deps.listen((request) => handle(tabId, entry, request));
      } catch (error) {
        deps.log(
          `debug tab ${tabId}: could not listen: ${error instanceof Error ? error.message : String(error)}`,
        );
        stop(tabId, true);
        return;
      }
      // Closed, or the page detached, while the port was being opened.
      if (entry.stopped) {
        server.close();
        return;
      }
      entry.server = server;
      deps.writeInfo({
        tabId,
        port: server.port,
        token: entry.token,
        url: `http://127.0.0.1:${server.port}/${entry.token}/`,
      });
    },
    stop: (tabId) => stop(tabId, true),
    stopAll() {
      for (const tabId of [...live.keys()]) stop(tabId, true);
    },
    has: (tabId) => live.has(tabId),
  };
}

const MAX_BODY_BYTES = 1024 * 1024;

/** The real listener: 127.0.0.1 only, on a port the OS picks. */
export function listenLoopback(
  handle: (request: BridgeRequest) => Promise<BridgeResponse>,
): Promise<BridgeServer> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        res.writeHead(413).end();
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (res.writableEnded) return;
      void handle({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      })
        .then(({ status, body }) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        })
        .catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("no port"));
        return;
      }
      resolve({
        port: address.port,
        // A long-poll in flight would otherwise hold the port open.
        close: () => {
          server.close();
          server.closeAllConnections();
        },
      });
    });
  });
}
