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
}): Promise<{ url: string; close(): Promise<void> }> {
  const core = createRendezvousCore({
    now: () => Date.now(),
    random: (n) => randomFillSync(new Uint8Array(n)),
    verify: verifySshEd25519,
    mailboxOf: sshMailbox,
    iceServers: async () => opts.iceServers,
  });
  const http = createServer((_req, res) => {
    res.writeHead(404).end();
  });
  // maxPayload is deliberately above the cap: the core measures the frame and
  // closes with 4009; ws would otherwise close with its own 1009.
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES + 1024 });
  http.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path !== MAILBOX_PATH) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) =>
      core.open(wrap(ws), { host: req.headers.host ?? "" }),
    );
  });

  const pings = new Set<WebSocket>();
  const timer = setInterval(() => {
    for (const ws of pings) if (ws.readyState === ws.OPEN) ws.ping();
  }, PING_MS);
  timer.unref();

  function wrap(ws: WebSocket): Conn {
    pings.add(ws);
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
  return {
    url: `ws://${opts.host}:${port}${MAILBOX_PATH}`,
    close: async () => {
      clearInterval(timer);
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
