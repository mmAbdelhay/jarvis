import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { type WebSocket, WebSocketServer } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DeviceKey, loadOrCreateDeviceKey } from "./device-key.js";
import { createRendezvousClient, type RendezvousClient } from "./rendezvous-client.js";

// Tests only: production src never imports the relay. A computed specifier
// keeps platform free of a tsc project cycle (rendezvous depends on platform);
// vitest resolves it through the alias in vitest.config.ts.
type Relay = { url: string; close(): Promise<void> };
type StartRelay = (o: { host: string; port: number; iceServers: unknown[] }) => Promise<Relay>;
const specifier = "@jarvis/rendezvous/node";
const startRelay = async (port = 0): Promise<Relay> => {
  const mod = (await import(/* @vite-ignore */ specifier)) as { startNodeRendezvous: StartRelay };
  return mod.startNodeRendezvous({
    host: "127.0.0.1",
    port,
    iceServers: [{ urls: "stun:stun.test:3478" }],
  });
};

const until = async (cond: () => boolean, ms = 4000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const waitReady = (c: RendezvousClient): Promise<void> =>
  new Promise((resolve) => {
    c.onState((s) => {
      if (s === "ready") resolve();
    });
  });

const fast = { minMs: 10, maxMs: 50 };

describe("rendezvous client", () => {
  let dir: string;
  let relay: Relay;
  let a: DeviceKey;
  let b: DeviceKey;
  const clients: RendezvousClient[] = [];
  const mk = (url: string, key: DeviceKey, extra: object = {}): RendezvousClient => {
    const c = createRendezvousClient({ url, key, backoff: fast, random: () => 0.5, ...extra });
    clients.push(c);
    return c;
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rdv-client-"));
    a = await loadOrCreateDeviceKey(join(dir, "a"));
    b = await loadOrCreateDeviceKey(join(dir, "b"));
    relay = await startRelay();
  });
  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    await relay.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("connects, goes ready and exposes ice servers", async () => {
    const c = mk(relay.url, a);
    const states: string[] = [];
    c.onState((s) => states.push(s));
    await until(() => states.includes("ready"));
    expect(states).toEqual(["ready"]);
    expect(c.iceServers()).toEqual([{ urls: "stun:stun.test:3478" }]);
  });

  it("two clients exchange an envelope with fromMbox", async () => {
    const ca = mk(relay.url, a);
    const cb = mk(relay.url, b);
    const got: [string, string][] = [];
    cb.onDeliver((env, from) => got.push([env, from]));
    let ra = false;
    let rb = false;
    ca.onState((s) => {
      if (s === "ready") ra = true;
    });
    cb.onState((s) => {
      if (s === "ready") rb = true;
    });
    await until(() => ra && rb);
    expect(await ca.send(b.mbox, "hello.sig")).toBe("sent");
    await until(() => got.length === 1);
    expect(got[0]).toEqual(["hello.sig", a.mbox]);
  });

  it("resolves offline when the target is not connected", async () => {
    const ca = mk(relay.url, a);
    await waitReady(ca);
    expect(await ca.send(b.mbox, "x")).toBe("offline");
  });

  it("send rejects not-ready before connecting", async () => {
    const c = mk("ws://127.0.0.1:1/v1/mailbox", a);
    await expect(c.send(b.mbox, "x")).rejects.toThrow("not-ready");
  });

  it("send times out to offline when the relay never answers", async () => {
    const silent = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise((r) => silent.once("listening", r));
    silent.on("connection", (ws) => {
      ws.send(JSON.stringify({ t: "challenge", nonce: "n" }));
      ws.on("message", () => ws.send(JSON.stringify({ t: "ready", mbox: a.mbox, iceServers: [] })));
    });
    const { port } = silent.address() as AddressInfo;
    const c = mk(`ws://127.0.0.1:${port}/v1/mailbox`, a, { sendTimeoutMs: 50 });
    await waitReady(c);
    expect(await c.send(b.mbox, "x")).toBe("offline");
    c.close();
    for (const ws of silent.clients) ws.terminate();
    silent.close();
  });

  // A scripted relay: answers auth with ready, then `onFrame` decides.
  async function scripted(
    onFrame: (ws: import("ws").WebSocket, msg: Record<string, unknown>) => void,
  ) {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0, autoPong: false });
    await new Promise((r) => server.once("listening", r));
    let connections = 0;
    const raw: string[] = [];
    server.on("connection", (ws) => {
      connections++;
      ws.send(JSON.stringify({ t: "challenge", nonce: "n" }));
      ws.on("message", (data) => {
        raw.push(data.toString());
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        if (msg.t === "auth") ws.send(JSON.stringify({ t: "ready", mbox: a.mbox, iceServers: [] }));
        else onFrame(ws, msg);
      });
    });
    const { port } = server.address() as AddressInfo;
    return {
      url: `ws://127.0.0.1:${port}/v1/mailbox`,
      connections: () => connections,
      raw: () => raw,
      close: () => {
        for (const ws of server.clients) ws.terminate();
        server.close();
      },
    };
  }

  it("terminates and reconnects a socket that goes silent (inbound liveness)", async () => {
    const srv = await scripted(() => undefined);
    const c = mk(srv.url, a, { livenessMs: 80 });
    await waitReady(c);
    await until(() => srv.connections() >= 2);
    srv.close();
  });

  it("sends the exact keepalive ping when quiet, and stays connected while pongs come back", async () => {
    const srv = await scripted((ws, msg) => {
      if (msg.t === "ping") ws.send('{"t":"pong"}');
    });
    // The raw text matters: the Worker's runtime matches it byte for byte.
    const c = mk(srv.url, a, { keepaliveMs: 100, livenessMs: 1_500 });
    await waitReady(c);
    // Longer than the liveness limit, which a busy machine must not reach between two pongs.
    await new Promise((r) => setTimeout(r, 2_000));
    expect(srv.connections()).toBe(1);
    expect(c.state().state).toBe("ready");
    expect(srv.raw().filter((t) => t === '{"t":"ping"}').length).toBeGreaterThanOrEqual(5);
    expect(srv.raw().every((t) => t === '{"t":"ping"}' || t.startsWith('{"t":"auth"'))).toBe(true);
    srv.close();
  });

  it("still reconnects when pings go unanswered", async () => {
    const srv = await scripted(() => undefined);
    const c = mk(srv.url, a, { keepaliveMs: 20, livenessMs: 100 });
    await waitReady(c);
    await until(() => srv.connections() >= 2);
    expect(srv.raw()).toContain('{"t":"ping"}');
    srv.close();
  });

  it("a send that times out drops the socket and reconnects", async () => {
    const srv = await scripted(() => undefined);
    const c = mk(srv.url, a, { sendTimeoutMs: 40 });
    await waitReady(c);
    expect(await c.send(b.mbox, "x")).toBe("offline");
    await until(() => srv.connections() >= 2);
    srv.close();
  });

  it("`limited` resolves that send offline without reconnecting", async () => {
    const srv = await scripted((ws, msg) => {
      if (msg.t === "send") ws.send(JSON.stringify({ t: "limited", id: msg.id }));
    });
    const c = mk(srv.url, a);
    await waitReady(c);
    expect(await c.send(b.mbox, "x")).toBe("offline");
    await new Promise((r) => setTimeout(r, 150));
    expect(srv.connections()).toBe(1);
    expect(c.state().state).toBe("ready");
    srv.close();
  });

  it("drops a relay frame over 128 KiB (maxPayload) and reconnects", async () => {
    const srv = await scripted((ws, msg) => {
      if (msg.t === "send") ws.send("x".repeat(200 * 1024));
    });
    const c = mk(srv.url, a);
    await waitReady(c);
    void c.send(b.mbox, "x");
    await until(() => srv.connections() >= 2);
    srv.close();
  });

  it("reconnects after a server restart", async () => {
    const port = Number(new URL(relay.url).port);
    const c = mk(relay.url, a);
    const states: string[] = [];
    c.onState((s) => states.push(s));
    await until(() => states.includes("ready"));
    await relay.close();
    await until(() => states.includes("offline"));
    relay = await startRelay(port);
    await until(() => states.filter((s) => s === "ready").length === 2);
  });

  it("close stops reconnecting", async () => {
    const c = mk(relay.url, a);
    const states: string[] = [];
    c.onState((s) => states.push(s));
    await until(() => states.includes("ready"));
    c.close();
    const n = states.length;
    await new Promise((r) => setTimeout(r, 200));
    expect(states.length).toBe(n);
    expect(states.at(-1)).toBe("offline");
  });

  it("goes offline (replaced) on 4001 and does not reconnect", async () => {
    const c1 = mk(relay.url, a);
    const reasons: (string | undefined)[] = [];
    const states: string[] = [];
    c1.onState((s, r) => {
      states.push(s);
      reasons.push(r);
    });
    await until(() => states.includes("ready"));
    const c2 = mk(relay.url, a);
    await until(() => reasons.includes("replaced"));
    const n = states.length;
    await new Promise((r) => setTimeout(r, 300));
    expect(states.length).toBe(n);
    expect(states.at(-1)).toBe("offline");
    void c2;
  });

  it("backs off with full jitter capped at maxMs", async () => {
    const delays: number[] = [];
    const c = createRendezvousClient({
      url: "ws://127.0.0.1:1/v1/mailbox",
      key: a,
      backoff: { minMs: 10, maxMs: 40 },
      random: () => 0.999,
      setTimer: (fn, ms) => {
        delays.push(ms);
        return setTimeout(fn, 1);
      },
    });
    clients.push(c);
    await until(() => delays.filter((d) => d !== 0).length >= 4);
    const nonzero = delays.filter((d) => d > 0 && d < 1000);
    expect(nonzero[0]).toBeLessThanOrEqual(10);
    expect(nonzero[1]).toBeLessThanOrEqual(20);
    expect(Math.max(...nonzero)).toBeLessThanOrEqual(40);
    expect(nonzero[3]).toBeGreaterThan(30);
  });

  it("a host that does not resolve yet (ENOTFOUND) is retried with the normal backoff", async () => {
    // A brand-new workers.dev name: the lookup fails a few times, then the relay answers.
    let dials = 0;
    const delays: number[] = [];
    class NotFoundYet extends EventEmitter {
      readyState = 0;
      constructor() {
        super();
        dials += 1;
        setTimeout(() => {
          this.emit(
            "error",
            Object.assign(new Error("getaddrinfo ENOTFOUND jarvis-relay.alice.workers.dev"), {
              code: "ENOTFOUND",
            }),
          );
          this.emit("close", 1006);
        }, 1);
      }
      send(): void {}
      terminate(): void {}
      close(): void {}
    }
    const reasons: (string | undefined)[] = [];
    const c = createRendezvousClient({
      url: "wss://jarvis-relay.alice.workers.dev/v1/mailbox",
      key: a,
      WebSocketImpl: NotFoundYet as unknown as typeof WebSocket,
      backoff: fast,
      random: () => 0.5,
      setTimer: (fn, ms) => {
        delays.push(ms);
        return setTimeout(fn, 1);
      },
    });
    clients.push(c);
    c.onState((_s, reason) => reasons.push(reason));
    await until(() => dials >= 4);
    expect(reasons).toContain("connect-failed");
    expect(delays.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...delays)).toBeLessThanOrEqual(fast.maxMs);
    c.close();
    expect(c.state()).toMatchObject({ state: "offline" });
  });

  it("exposes state() with reason", async () => {
    const c = mk(relay.url, a);
    await waitReady(c);
    expect(c.state().state).toBe("ready");
    c.close();
    expect(c.state()).toEqual({ state: "offline", reason: "closed" });
  });

  it("a throwing onState still reconnects; a throwing onDeliver does not crash", async () => {
    const port = Number(new URL(relay.url).port);
    const c = mk(relay.url, a);
    const cb = mk(relay.url, b);
    let readies = 0;
    c.onState((s) => {
      if (s === "ready") readies++;
      throw new Error("boom");
    });
    cb.onDeliver(() => {
      throw new Error("boom");
    });
    await waitReady(cb);
    await until(() => readies === 1);
    expect(await c.send(b.mbox, "x")).toBe("sent");
    await relay.close();
    relay = await startRelay(port);
    await until(() => readies === 2);
  });

  it("slow-close backoff never jitters below maxMs/2", async () => {
    const silent = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise((r) => silent.once("listening", r));
    silent.on("connection", (ws) => ws.close(4003, "bad"));
    const { port } = silent.address() as AddressInfo;
    const delays: number[] = [];
    const c = createRendezvousClient({
      url: `ws://127.0.0.1:${port}/v1/mailbox`,
      key: a,
      backoff: { minMs: 10, maxMs: 40 },
      random: () => 0,
      setTimer: (fn, ms) => {
        delays.push(ms);
        return setTimeout(fn, 1);
      },
    });
    clients.push(c);
    const reasons: string[] = [];
    c.onState((_s, r) => {
      if (r) reasons.push(r);
    });
    await until(() => delays.length >= 2);
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(20);
    expect(reasons).toContain("auth-refused");
    expect(reasons).not.toContain("connect-failed");
    c.close();
    for (const ws of silent.clients) ws.terminate();
    silent.close();
  });

  it("rejects oversize envelopes locally and bad urls at construction", async () => {
    const c = mk(relay.url, a);
    await waitReady(c);
    await expect(c.send(b.mbox, "é".repeat(40000))).rejects.toThrow("too-large");
    expect(() => createRendezvousClient({ url: "http://x/v1", key: a })).toThrow("bad-url");
    expect(() => createRendezvousClient({ url: "nonsense", key: a })).toThrow("bad-url");
  });
});
