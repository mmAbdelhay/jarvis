// The loopback WebSocket the jarvis-coedit extension (inside Jarvis's code-server) connects to.
// It listens on 127.0.0.1 only, on a fresh port each start, and refuses any upgrade whose Host is
// not that address or whose Origin (when a browser sends one) is not loopback. The client may
// first check it reached this daemon: `{t:"hello", nonce}` is answered `{t:"proof", mac}` with
// mac = HMAC-SHA256(secret, nonce), base64url (once per socket). Then `{t:"hello", secret}` with
// the secret written next to it in the extension's own storage (0600, atomically); a wrong or
// missing secret closes the socket at once (4401). With every seat taken a right secret is
// closed with 4403, so only a client that knows the secret learns it. Only then are frames
// passed to `onClient`'s handler. The endpoint file is removed on close. No Electron imports.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import { writePrivateFileAtomic } from "./private-file.js";

export type CoeditSocketClient = { send(text: string): void; close(): void };
export type CoeditSocketHandler = { message(text: string): void; closed(): void };

export type CoeditSocketDeps = {
  /** Where `{port, secret}` is written for the extension (its globalStorage). */
  endpointFile: string;
  onClient(client: CoeditSocketClient): CoeditSocketHandler;
  helloTimeoutMs?: number;
  /** Largest frame accepted from an editor (default 300 KiB: a 256 KiB frame plus slack). */
  maxPayload?: number;
  /** Authenticated editors at once (default 32). */
  maxClients?: number;
  /** Sockets still waiting for their hello (default 4); they never count toward maxClients. */
  maxPending?: number;
  log?(line: string): void;
};

export type CoeditSocket = { host: string; port: number; close(): Promise<void> };

const HOST = "127.0.0.1";
const UNAUTHORIZED = 4401;
const FULL = 4403;
const NONCE = /^[A-Za-z0-9_-]{22,128}$/;
const LOOPBACK_ADDR = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

const digest = (s: string): Buffer => createHash("sha256").update(s).digest();

function loopbackOrigin(origin: string | undefined): boolean {
  if (origin === undefined) return true;
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export async function startCoeditSocket(deps: CoeditSocketDeps): Promise<CoeditSocket> {
  const secret = randomBytes(32).toString("base64url");
  const want = digest(secret);
  const http = createServer((_req, res) => {
    res.writeHead(426, { "content-type": "text/plain" });
    res.end();
  });
  let port = 0;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: deps.maxPayload ?? 300 * 1024,
  });
  const live = new Set<import("ws").WebSocket>();
  const pending = new Set<import("ws").WebSocket>();
  let authed = 0;
  const maxClients = deps.maxClients ?? 32;

  const allowed = (req: IncomingMessage): boolean =>
    LOOPBACK_ADDR.has(req.socket.remoteAddress ?? "") &&
    (req.headers.host === `${HOST}:${port}` || req.headers.host === `localhost:${port}`) &&
    loopbackOrigin(req.headers.origin);

  http.on("upgrade", (req, socket, head) => {
    if (!allowed(req) || pending.size >= (deps.maxPending ?? 4)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      live.add(ws);
      pending.add(ws);
      let handler: CoeditSocketHandler | undefined;
      let proved = false;
      const timer = setTimeout(() => ws.close(UNAUTHORIZED), deps.helloTimeoutMs ?? 5_000);
      timer.unref();
      ws.on("message", (data, isBinary) => {
        if (isBinary) return void ws.close(UNAUTHORIZED);
        const text = String(data);
        if (handler !== undefined) {
          handler.message(text);
          return;
        }
        let hello: unknown;
        try {
          hello = JSON.parse(text);
        } catch {
          hello = undefined;
        }
        const nonce =
          typeof hello === "object" &&
          hello !== null &&
          (hello as { t?: unknown }).t === "hello" &&
          typeof (hello as { nonce?: unknown }).nonce === "string"
            ? (hello as { nonce: string }).nonce
            : undefined;
        if (nonce !== undefined && !proved && NONCE.test(nonce)) {
          // The daemon proves it holds the secret before the client sends it.
          proved = true;
          const mac = createHmac("sha256", secret).update(nonce).digest("base64url");
          ws.send(JSON.stringify({ t: "proof", mac }));
          return;
        }
        clearTimeout(timer);
        const given =
          typeof hello === "object" &&
          hello !== null &&
          (hello as { t?: unknown }).t === "hello" &&
          typeof (hello as { secret?: unknown }).secret === "string"
            ? (hello as { secret: string }).secret
            : undefined;
        pending.delete(ws);
        if (given === undefined || !timingSafeEqual(digest(given), want)) {
          deps.log?.("coedit socket: refused a client with a wrong secret");
          ws.close(UNAUTHORIZED);
          return;
        }
        if (authed >= maxClients) {
          deps.log?.("coedit socket: refused an editor, every seat is taken");
          ws.close(FULL);
          return;
        }
        authed++;
        ws.send(JSON.stringify({ t: "ready" }));
        handler = deps.onClient({
          send: (t) => {
            if (ws.readyState === ws.OPEN) ws.send(t);
          },
          close: () => ws.close(),
        });
      });
      ws.on("close", () => {
        clearTimeout(timer);
        live.delete(ws);
        pending.delete(ws);
        if (handler !== undefined) authed--;
        handler?.closed();
        handler = undefined;
      });
      ws.on("error", () => ws.terminate());
    });
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, HOST, () => resolve());
  });
  port = (http.address() as AddressInfo).port;
  try {
    await writePrivateFileAtomic(deps.endpointFile, JSON.stringify({ port, secret }));
  } catch (e) {
    http.close();
    throw e;
  }
  return {
    host: HOST,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const ws of live) ws.terminate();
        wss.close();
        http.close(() => resolve());
        http.closeAllConnections();
      }).then(() =>
        // A stale port and secret would send the extension to whatever listens there next.
        rm(deps.endpointFile, { force: true }).catch(() => undefined),
      ),
  };
}
