import { afterEach, describe, expect, it, vi } from "vitest";
import { type SocketLike, startClient } from "./client.js";

const SECRET = "s".repeat(43);

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed = false;
  private ls = new Map<string, ((e: { data?: unknown }) => void)[]>();
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  addEventListener(type: string, l: (e: { data?: unknown }) => void): void {
    this.ls.set(type, [...(this.ls.get(type) ?? []), l]);
  }
  send(d: string): void {
    this.sent.push(d);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.fire("close");
  }
  fire(type: string, data?: unknown): void {
    if (type === "open") this.readyState = 1;
    for (const l of this.ls.get(type) ?? []) l({ data });
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function setup(endpoint: () => string) {
  FakeSocket.all = [];
  const events: string[] = [];
  const client = startClient({
    endpointFile: "/g/endpoint.json",
    readFile: async () => endpoint(),
    WebSocket: FakeSocket,
    controller: {
      connected: () => events.push("connected"),
      disconnected: () => events.push("disconnected"),
      message: (t) => events.push(`msg:${t}`),
    },
  });
  return { client, events };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("startClient", () => {
  it("dials loopback, says hello with the secret, and passes frames on after ready", async () => {
    const { client, events } = setup(() => JSON.stringify({ port: 4321, secret: SECRET }));
    await flush();
    const ws = FakeSocket.all[0];
    if (!ws) throw new Error("no socket");
    expect(ws.url).toBe("ws://127.0.0.1:4321");
    ws.fire("open");
    expect(JSON.parse(ws.sent[0] ?? "")).toEqual({ t: "hello", secret: SECRET });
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
    expect(client.send("x")).toBe(false);
    FakeSocket.all[0]?.fire("message", '{"t":"sessions","sessions":[]}');
    expect(FakeSocket.all[0]?.closed).toBe(true);
    expect(events).toEqual([]);
    client.dispose();
  });
});
