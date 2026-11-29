// Node adapter: a `ws` server on /v1/mailbox. Used by tests, e2e and
// self-hosting. This is the only file in the package that imports `ws`.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomFillSync } from "node:crypto";
import { type WebSocket, WebSocketServer } from "ws";
import { type Conn, createRendezvousCore, type IceServer, MAX_FRAME_BYTES } from "./core.js";
import { sshMailbox, verifySshEd25519 } from "./verify.js";

export const MAILBOX_PATH = "/v1/mailbox";
const PING_MS = 30_000;

export async function startNodeRendezvous(opts: {
  host: string;
  port: number;
  iceServers: IceServer[];
  /** The host[:port] clients dial; signatures bind to it. Default: the bound host:port. */
  publicHost?: string;
  /** Ping cadence; a socket that misses one pong round is terminated. Tests only. */
  pingMs?: number;
}): Promise<{ url: string; close(): Promise<void> }> {
  let core: ReturnType<typeof createRendezvousCore> | undefined;
  let publicHost = opts.publicHost ?? "";
  const http = createServer((_req, res) => {
    res.writeHead(404).end();
  });
  // maxPayload is the cap plus a small margin: a frame within the margin is
  // measured by the core and closed with 4009; anything larger is rejected by
  // ws itself (close 1009) before the core sees it.
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES + 1024 });
  http.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path !== MAILBOX_PATH) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    // Signatures bind to the configured public host, never to what the client
    // claims. A missing or different Host header is refused outright (a
    // relaying peer could otherwise present the honest relay's challenge
    // under its own name).
    if (!core || req.headers.host?.toLowerCase() !== publicHost) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const active = core;
    wss.handleUpgrade(req, socket, head, (ws) => active.open(wrap(ws), { host: publicHost }));
  });

  // The standard ws liveness pattern: a socket that has not answered the
  // previous ping by the next round is dead (a NAT dropped it, the laptop slept)
  // and is terminated so its mailbox is released.
  const pings = new Map<WebSocket, boolean>();
  const timer = setInterval(() => {
    for (const [ws, alive] of pings) {
      if (ws.readyState !== ws.OPEN) continue;
      if (!alive) {
        ws.terminate();
        continue;
      }
      pings.set(ws, false);
      ws.ping();
    }
  }, opts.pingMs ?? PING_MS);
  timer.unref();

  function wrap(ws: WebSocket): Conn {
    pings.set(ws, true);
    ws.on("pong", () => pings.set(ws, true));
    // ws emits "error" for oversize, bad UTF-8, bad opcodes...; unhandled it would
    // crash the whole relay. Drop just that socket.
    ws.on("error", () => ws.terminate());
    ws.on("close", () => pings.delete(ws));
    return {
      send: (text) => ws.send(text),
      close: (code, reason) => ws.close(code, reason),
      onMessage: (cb) => ws.on("message", (data) => cb(data.toString())),
      onClose: (cb) => ws.on("close", () => cb()),
    };
  }

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(opts.port, opts.host, resolve);
  });
  const { port } = http.address() as AddressInfo;
  if (publicHost) publicHost = publicHost.toLowerCase();
  else
    publicHost = `${opts.host.includes(":") ? `[${opts.host}]` : opts.host}:${port}`.toLowerCase();
  core = createRendezvousCore({
    now: () => Date.now(),
    random: (n) => randomFillSync(new Uint8Array(n)),
    verify: verifySshEd25519,
    mailboxOf: sshMailbox,
    iceServers: async () => opts.iceServers,
  });
  return {
    url: `ws://${opts.host}:${port}${MAILBOX_PATH}`,
    close: async () => {
      clearInterval(timer);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
