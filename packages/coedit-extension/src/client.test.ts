import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FULL_WARNING, type SocketLike, startClient } from "./client.js";

const SECRET = "s".repeat(43);

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed = false;
  private ls = new Map<string, ((e: { data?: unknown; code?: number }) => void)[]>();
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  addEventListener(type: string, l: (e: { data?: unknown; code?: number }) => void): void {
    this.ls.set(type, [...(this.ls.get(type) ?? []), l]);
  }
  send(d: string): void {
    this.sent.push(d);
  }
  close(code?: number): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    for (const l of this.ls.get("close") ?? []) l({ code });
  }
  fire(type: string, data?: unknown): void {
    if (type === "open") this.readyState = 1;
    for (const l of this.ls.get(type) ?? []) l({ data });
  }
  /** Plays the daemon's side of the hello: the proof for the client's nonce. */
  prove(secret = SECRET): void {
    const { nonce } = JSON.parse(this.sent[0] ?? "{}") as { nonce: string };
    const mac = createHmac("sha256", secret).update(nonce).digest("base64url");
    this.fire("message", JSON.stringify({ t: "proof", mac }));
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function setup(endpoint: () => string) {
  FakeSocket.all = [];
  const events: string[] = [];
  const warnings: string[] = [];
  const client = startClient({
    warn: (t) => warnings.push(t),
    endpointFile: "/g/endpoint.json",
    readFile: async () => endpoint(),
    WebSocket: FakeSocket,
    controller: {
      connected: () => events.push("connected"),
      disconnected: () => events.push("disconnected"),
      message: (t) => events.push(`msg:${t}`),
    },
  });
  return { client, events, warnings };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("startClient", () => {
  it("dials loopback, checks the daemon's proof, says hello with the secret, then passes frames", async () => {
    const { client, events } = setup(() => JSON.stringify({ port: 4321, secret: SECRET }));
    await flush();
    const ws = FakeSocket.all[0];
    if (!ws) throw new Error("no socket");
    expect(ws.url).toBe("ws://127.0.0.1:4321");
    ws.fire("open");
    const hello = JSON.parse(ws.sent[0] ?? "") as { t: string; nonce: string };
    expect(hello).toEqual({ t: "hello", nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(ws.sent.join()).not.toContain(SECRET);
    ws.prove();
    expect(JSON.parse(ws.sent[1] ?? "")).toEqual({ t: "hello", secret: SECRET });
    ws.fire("message", '{"t":"ready"}');
    ws.fire("message", '{"t":"sessions","sessions":[]}');
    expect(events).toEqual(["connected", 'msg:{"t":"sessions","sessions":[]}']);
    expect(client.send("x")).toBe(true);
    client.dispose();
    expect(events.at(-1)).toBe("disconnected");
  });

  it("reconnects with backoff after a close, re-reading the endpoint", async () => {
    vi.useFakeTimers();
    let port = 1000;
    const { client, events } = setup(() => JSON.stringify({ port, secret: SECRET }));
    await vi.advanceTimersByTimeAsync(0);
    const first = FakeSocket.all[0];
    first?.fire("open");
    first?.prove();
    first?.fire("message", '{"t":"ready"}');
    port = 2000;
    first?.close();
    expect(events).toEqual(["connected", "disconnected"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.all.at(-1)?.url).toBe("ws://127.0.0.1:2000");
    client.dispose();
  });

  it.each([
    [
      "a missing file",
      () => {
        throw new Error("ENOENT");
      },
    ],
    ["non-JSON", () => "{"],
    ["a bad port", () => JSON.stringify({ port: 70000, secret: SECRET })],
    ["a short secret", () => JSON.stringify({ port: 1, secret: "abc" })],
  ])("does not dial with %s, and keeps retrying", async (_, read) => {
    vi.useFakeTimers();
    const { client } = setup(read);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(FakeSocket.all).toHaveLength(0);
    client.dispose();
  });

  it("does not send before ready, and hangs up on any other first frame", async () => {
    const { client, events } = setup(() => JSON.stringify({ port: 1, secret: SECRET }));
    await flush();
    FakeSocket.all[0]?.fire("open");
    FakeSocket.all[0]?.prove();
    expect(client.send("x")).toBe(false);
    FakeSocket.all[0]?.fire("message", '{"t":"sessions","sessions":[]}');
    expect(FakeSocket.all[0]?.closed).toBe(true);
    expect(events).toEqual([]);
    client.dispose();
  });

  it.each([
    ["a proof made with another secret", (ws: FakeSocket) => ws.prove("t".repeat(43))],
    ["no proof (ready at once)", (ws: FakeSocket) => ws.fire("message", '{"t":"ready"}')],
    ["a frame", (ws: FakeSocket) => ws.fire("message", '{"t":"sessions","sessions":[]}')],
  ])("never sends the secret to a listener answering with %s", async (_, answer) => {
    const { client, events } = setup(() => JSON.stringify({ port: 1, secret: SECRET }));
    await flush();
    const ws = FakeSocket.all[0] as FakeSocket;
    ws.fire("open");
    answer(ws);
    expect(ws.closed).toBe(true);
    expect(ws.sent.join()).not.toContain(SECRET);
    expect(events).toEqual([]);
    client.dispose();
  });

  it("tells the user once when every editor seat is taken, and again after a connection", async () => {
    vi.useFakeTimers();
    const { client, warnings } = setup(() => JSON.stringify({ port: 1, secret: SECRET }));
    const full = async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      const ws = FakeSocket.all.at(-1) as FakeSocket;
      ws.fire("open");
      ws.prove();
      ws.close(4403);
    };
    await full();
    await full();
    expect(warnings).toEqual([FULL_WARNING]);
    await vi.advanceTimersByTimeAsync(10_000);
    const ok = FakeSocket.all.at(-1) as FakeSocket;
    ok.fire("open");
    ok.prove();
    ok.fire("message", '{"t":"ready"}');
    ok.close();
    await full();
    expect(warnings).toEqual([FULL_WARNING, FULL_WARNING]);
    client.dispose();
  });

  it("ignores a 4403 from a listener that did not prove it is the daemon", async () => {
    const { client, warnings } = setup(() => JSON.stringify({ port: 1, secret: SECRET }));
    await flush();
    const ws = FakeSocket.all[0] as FakeSocket;
    ws.fire("open");
    ws.close(4403);
    expect(warnings).toEqual([]);
    client.dispose();
  });
});
