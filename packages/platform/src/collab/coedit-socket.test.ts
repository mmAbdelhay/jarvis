import { createHmac } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { type CoeditSocket, startCoeditSocket } from "./coedit-socket.js";

let open: CoeditSocket[] = [];
afterEach(async () => {
  for (const s of open) await s.close();
  open = [];
});

async function server(
  opts: { helloTimeoutMs?: number; maxClients?: number; maxPending?: number } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "coedit-sock-"));
  const endpointFile = join(dir, "User", "globalStorage", "jarvis.jarvis-coedit", "endpoint.json");
  const got: string[] = [];
  const clients: { send(t: string): void; close(): void }[] = [];
  let closedCount = 0;
  const s = await startCoeditSocket({
    endpointFile,
    onClient(client) {
      clients.push(client);
      return {
        message: (t) => got.push(t),
        closed: () => {
          closedCount++;
        },
      };
    },
    ...opts,
  });
  open.push(s);
  const endpoint = JSON.parse(readFileSync(endpointFile, "utf8")) as {
    port: number;
    secret: string;
  };
  return { s, endpoint, endpointFile, got, clients, closedCount: () => closedCount };
}

function connect(port: number, headers: Record<string, string> = {}): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
    ws.once("unexpected-response", (_req, res) => reject(new Error(`status ${res.statusCode}`)));
  });
}

const closeOf = (ws: WebSocket): Promise<number> =>
  new Promise((resolve) => ws.once("close", (code) => resolve(code)));
const firstMessage = (ws: WebSocket): Promise<string> =>
  new Promise((resolve) => ws.once("message", (d) => resolve(String(d))));

describe("coedit editor socket", () => {
  it("writes a private endpoint file with the port and a fresh secret", async () => {
    const { s, endpoint, endpointFile } = await server();
    expect(endpoint.port).toBe(s.port);
    expect(endpoint.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    if (process.platform !== "win32") expect(statSync(endpointFile).mode & 0o777).toBe(0o600);
  });

  it("accepts the right secret and passes frames both ways", async () => {
    const { endpoint, got, clients } = await server();
    const ws = await connect(endpoint.port);
    const ready = firstMessage(ws);
    ws.send(JSON.stringify({ t: "hello", secret: endpoint.secret }));
    expect(JSON.parse(await ready)).toEqual({ t: "ready" });
    ws.send('{"t":"sv"}');
    const back = firstMessage(ws);
    clients[0]?.send('{"t":"sessions"}');
    expect(await back).toBe('{"t":"sessions"}');
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toEqual(['{"t":"sv"}']);
    ws.close();
  });

  it("closes at once on a wrong or missing secret", async () => {
    const { endpoint, clients } = await server();
    const ws = await connect(endpoint.port);
    const code = closeOf(ws);
    ws.send(JSON.stringify({ t: "hello", secret: "x".repeat(43) }));
    expect(await code).toBe(4401);
    const ws2 = await connect(endpoint.port);
    const code2 = closeOf(ws2);
    ws2.send(JSON.stringify({ t: "sv", sid: "x" }));
    expect(await code2).toBe(4401);
    expect(clients).toEqual([]);
  });

  it("closes a client that never says hello", async () => {
    const { endpoint } = await server({ helloTimeoutMs: 50 });
    const ws = await connect(endpoint.port);
    expect(await closeOf(ws)).toBe(4401);
  });

  it("proves it holds the secret for a client's nonce, once, before the client sends it", async () => {
    const { endpoint } = await server();
    const ws = await connect(endpoint.port);
    const nonce = "n".repeat(43);
    const proof = firstMessage(ws);
    ws.send(JSON.stringify({ t: "hello", nonce }));
    const mac = createHmac("sha256", endpoint.secret).update(nonce).digest("base64url");
    expect(JSON.parse(await proof)).toEqual({ t: "proof", mac });
    const ready = firstMessage(ws);
    ws.send(JSON.stringify({ t: "hello", secret: endpoint.secret }));
    expect(JSON.parse(await ready)).toEqual({ t: "ready" });
    ws.close();
    // A second nonce is no hello: the socket is closed.
    const ws2 = await connect(endpoint.port);
    const first = firstMessage(ws2);
    ws2.send(JSON.stringify({ t: "hello", nonce }));
    await first;
    const code = closeOf(ws2);
    ws2.send(JSON.stringify({ t: "hello", nonce }));
    expect(await code).toBe(4401);
  });

  it("removes the endpoint file when it stops", async () => {
    const { s, endpointFile } = await server();
    await s.close();
    expect(existsSync(endpointFile)).toBe(false);
  });

  it("keeps unauthenticated sockets out of the editors' seats, under their own cap", async () => {
    const { endpoint } = await server({ maxClients: 1 });
    const idle = [
      await connect(endpoint.port),
      await connect(endpoint.port),
      await connect(endpoint.port),
    ];
    const ws = await connect(endpoint.port);
    const ready = firstMessage(ws);
    ws.send(JSON.stringify({ t: "hello", secret: endpoint.secret }));
    expect(JSON.parse(await ready)).toEqual({ t: "ready" });
    // The only seat is taken: a further editor is told so (4403), only once it gave the secret.
    const more = await connect(endpoint.port);
    const wrong = closeOf(more);
    more.send(JSON.stringify({ t: "hello", secret: "x".repeat(43) }));
    expect(await wrong).toBe(4401);
    const late = await connect(endpoint.port);
    const full = closeOf(late);
    late.send(JSON.stringify({ t: "hello", secret: endpoint.secret }));
    expect(await full).toBe(4403);
    for (const s of idle) s.close();
    ws.close();
  });

  it("refuses a fifth socket that has not said hello yet", async () => {
    const { endpoint } = await server();
    const idle = await Promise.all([1, 2, 3, 4].map(() => connect(endpoint.port)));
    await expect(connect(endpoint.port)).rejects.toThrow(/403/);
    const gone = closeOf(idle[0] as WebSocket);
    idle[0]?.close();
    await gone;
    await new Promise((r) => setTimeout(r, 20));
    const again = await connect(endpoint.port);
    for (const s of [...idle, again]) s.close();
  });

  it("refuses a non-loopback Origin and a foreign Host header", async () => {
    const { endpoint } = await server();
    await expect(connect(endpoint.port, { Origin: "https://evil.example" })).rejects.toThrow(/403/);
    await expect(connect(endpoint.port, { Host: "evil.example" })).rejects.toThrow(/403/);
    const ok = await connect(endpoint.port, { Origin: `http://127.0.0.1:${endpoint.port + 1}` });
    ok.close();
  });

  it("answers plain HTTP with nothing useful", async () => {
    const { endpoint } = await server();
    const status = await new Promise<number>((resolve) => {
      request({ host: "127.0.0.1", port: endpoint.port, path: "/" }, (res) => {
        resolve(res.statusCode ?? 0);
        res.resume();
      }).end();
    });
    expect(status).toBe(426);
  });

  it("listens on loopback only", async () => {
    const { s } = await server();
    expect(s.host).toBe("127.0.0.1");
  });

  it("tells the handler when an authenticated client goes", async () => {
    const { endpoint, closedCount } = await server();
    const ws = await connect(endpoint.port);
    const ready = firstMessage(ws);
    ws.send(JSON.stringify({ t: "hello", secret: endpoint.secret }));
    await ready;
    ws.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(closedCount()).toBe(1);
  });
});
