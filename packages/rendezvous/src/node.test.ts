import { connect as connectTcp } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeviceKey, loadOrCreateDeviceKey } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startNodeRendezvous } from "./node.js";

type Frame = Record<string, unknown>;
const ID = (n: string) => n.padEnd(22, "_");
const ICE = [{ urls: "stun:stun.example:3478" }];

class Client {
  frames: Frame[] = [];
  closed?: { code: number };
  private waiters: (() => void)[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => {
      this.frames.push(JSON.parse(data.toString()) as Frame);
      this.wake();
    });
    ws.on("close", (code) => {
      this.closed = { code };
      this.wake();
    });
  }
  private wake() {
    for (const w of this.waiters.splice(0)) w();
  }
  async until<T>(pick: () => T | undefined): Promise<T> {
    for (let i = 0; i < 200; i++) {
      const v = pick();
      if (v !== undefined) return v;
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 25);
      });
    }
    throw new Error("timeout");
  }
  frame(t: string): Promise<Frame> {
    return this.until(() => this.frames.find((f) => f.t === t));
  }
  close(): Promise<number> {
    return this.until(() => this.closed?.code);
  }
}

describe("node rendezvous", () => {
  let dir: string;
  let url: string;
  let stop: () => Promise<void>;
  const HOST = () => new URL(url).host;
  let keyA: DeviceKey;
  let keyB: DeviceKey;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rdv-"));
    keyA = await loadOrCreateDeviceKey(join(dir, "a"));
    keyB = await loadOrCreateDeviceKey(join(dir, "b"));
    const server = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: ICE });
    url = server.url;
    stop = server.close;
  });
  afterEach(async () => {
    for (const s of sockets) s.terminate();
    sockets.length = 0;
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });

  async function connect(): Promise<Client> {
    const ws = new WebSocket(url);
    sockets.push(ws);
    const c = new Client(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    return c;
  }
  async function login(key: DeviceKey): Promise<Client> {
    const c = await connect();
    const ch = await c.frame("challenge");
    c.ws.send(
      JSON.stringify({
        t: "auth",
        publicSsh: key.publicSsh,
        sig: key.sign(`jarvis-rdv-v1\n${HOST()}\n${ch.nonce as string}`),
      }),
    );
    await c.frame("ready");
    return c;
  }

  it("auth happy path: challenge then ready with mbox and iceServers", async () => {
    const c = await login(keyA);
    const ready = c.frames.find((f) => f.t === "ready");
    expect(ready).toEqual({ t: "ready", mbox: keyA.mbox, iceServers: ICE });
    expect(String(c.frames[0]?.nonce)).toHaveLength(43);
  });

  it("a wrong signature closes with 4003", async () => {
    const c = await connect();
    const ch = await c.frame("challenge");
    c.ws.send(
      JSON.stringify({
        t: "auth",
        publicSsh: keyA.publicSsh,
        sig: keyB.sign(`jarvis-rdv-v1\n${HOST()}\n${ch.nonce as string}`),
      }),
    );
    expect(await c.close()).toBe(4003);
  });

  it("send to an online peer delivers and acks sent", async () => {
    const a = await login(keyA);
    const b = await login(keyB);
    a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: ID("x1"), env: "opaque.sig" }));
    expect(await a.frame("sent")).toEqual({ t: "sent", id: ID("x1") });
    expect(await b.frame("deliver")).toEqual({
      t: "deliver",
      env: "opaque.sig",
      fromMbox: keyA.mbox,
    });
  });

  it("send to an offline peer answers offline", async () => {
    const a = await login(keyA);
    a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: ID("x2"), env: "e" }));
    expect(await a.frame("offline")).toEqual({ t: "offline", id: ID("x2") });
  });

  it("the 31st send in a minute is answered `limited`, the socket stays open", async () => {
    const a = await login(keyA);
    for (let i = 0; i < 31; i++) {
      a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: ID(`i${i}`), env: "e" }));
    }
    expect(await a.frame("limited")).toEqual({ t: "limited", id: ID("i30") });
    expect(a.closed).toBeUndefined();
  });

  it("a socket that never answers a ping is terminated (dead-socket detection)", async () => {
    await stop();
    const server = await startNodeRendezvous({
      host: "127.0.0.1",
      port: 0,
      iceServers: ICE,
      pingMs: 40,
    });
    url = server.url;
    stop = server.close;
    const ws = new WebSocket(url, { autoPong: false });
    sockets.push(ws);
    const c = new Client(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    // Two intervals: the first ping goes unanswered, the second round kills it.
    await c.until(() => (c.closed ? true : undefined));
    expect(c.closed).toBeDefined();
  });

  it("a socket that answers pings stays open", async () => {
    await stop();
    const server = await startNodeRendezvous({
      host: "127.0.0.1",
      port: 0,
      iceServers: ICE,
      pingMs: 40,
    });
    url = server.url;
    stop = server.close;
    const a = await login(keyA);
    await new Promise((r) => setTimeout(r, 250));
    expect(a.closed).toBeUndefined();
  });

  async function restart(caps: { maxUnauthenticated?: number; maxUnauthenticatedPerIp?: number }) {
    await stop();
    const server = await startNodeRendezvous({
      host: "127.0.0.1",
      port: 0,
      iceServers: ICE,
      ...caps,
    });
    url = server.url;
    stop = server.close;
  }
  async function refused(): Promise<string> {
    const ws = new WebSocket(url);
    sockets.push(ws);
    return (await new Promise<Error>((resolve) => ws.once("error", resolve))).message;
  }
  async function authenticate(c: Client, key: DeviceKey): Promise<void> {
    const ch = await c.frame("challenge");
    c.ws.send(
      JSON.stringify({
        t: "auth",
        publicSsh: key.publicSsh,
        sig: key.sign(`jarvis-rdv-v1\n${HOST()}\n${ch.nonce as string}`),
      }),
    );
    await c.frame("ready");
  }

  it("caps unauthenticated sockets per address; authenticating or closing frees a slot", async () => {
    await restart({ maxUnauthenticatedPerIp: 2 });
    const one = await connect();
    const two = await connect();
    expect(await refused()).toContain("503");
    await authenticate(one, keyA);
    const three = await connect();
    expect(await refused()).toContain("503");
    two.ws.close();
    await two.close();
    await new Promise((r) => setTimeout(r, 50));
    await authenticate(await connect(), keyB);
    expect(three.closed).toBeUndefined();
  });

  it("caps unauthenticated sockets in total", async () => {
    await restart({ maxUnauthenticated: 1 });
    await connect();
    expect(await refused()).toContain("503");
  });

  it("a frame over 64 KiB closes with 4009", async () => {
    const a = await login(keyA);
    a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: ID("big"), env: "x".repeat(65536) }));
    expect(await a.close()).toBe(4009);
  });

  it("a second auth for the same mailbox closes the first with 4001", async () => {
    const first = await login(keyA);
    const second = await login(keyA);
    expect(await first.close()).toBe(4001);
    expect(second.closed).toBeUndefined();
  });

  it("never inspects env beyond to and the size cap", async () => {
    const a = await login(keyA);
    const b = await login(keyB);
    const env = { anything: [1, { goes: null }], v: 99 };
    a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: ID("o"), env }));
    expect(await b.frame("deliver")).toEqual({ t: "deliver", env, fromMbox: keyA.mbox });
    a.ws.send(JSON.stringify({ t: "send", to: "NOT-A-MAILBOX", id: ID("p"), env }));
    expect(await a.close()).toBe(4400);
  });

  it("a signature over a different host closes with 4003", async () => {
    const c = await connect();
    const ch = await c.frame("challenge");
    c.ws.send(
      JSON.stringify({
        t: "auth",
        publicSsh: keyA.publicSsh,
        sig: keyA.sign(`jarvis-rdv-v1\nevil.example\n${ch.nonce as string}`),
      }),
    );
    expect(await c.close()).toBe(4003);
  });

  it("refuses a mismatching or absent Host header, accepts the right one", async () => {
    const evil = new WebSocket(url, { headers: { Host: "evil.example" } });
    sockets.push(evil);
    const err = await new Promise<Error>((resolve) => evil.once("error", resolve));
    expect(err.message).toContain("403");
    const port = Number(new URL(url).port);
    const raw = await new Promise<string>((resolve) => {
      const sock = connectTcp(port, "127.0.0.1", () =>
        sock.write(
          "GET /v1/mailbox HTTP/1.0\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
        ),
      );
      let out = "";
      sock.on("data", (d) => {
        out += d.toString();
      });
      sock.on("close", () => resolve(out));
    });
    expect(raw).toContain("403");
    const ok = await login(keyA);
    expect(ok.frames.some((f) => f.t === "ready")).toBe(true);
  });

  it("accepts a case-insensitively equal Host", async () => {
    const ws = new WebSocket(url, { headers: { Host: new URL(url).host.toUpperCase() } });
    sockets.push(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
  });

  it("a malformed send id closes with 4400", async () => {
    const a = await login(keyA);
    a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: "short", env: "e" }));
    expect(await a.close()).toBe(4400);
  });

  it("survives a >256 KiB frame and invalid UTF-8, and still serves new clients", async () => {
    const big = await login(keyA);
    big.ws.send("x".repeat(300 * 1024));
    await big.close();
    const bad = await connect();
    await bad.frame("challenge");
    bad.ws.send(Buffer.from([0xff, 0xfe, 0xfd]), { binary: false });
    await bad.close();
    const ok = await login(keyB);
    expect(ok.frames.some((f) => f.t === "ready")).toBe(true);
  });

  it("unknown frames close with 4400, other paths 404", async () => {
    const a = await login(keyA);
    a.ws.send(JSON.stringify({ t: "wat" }));
    expect(await a.close()).toBe(4400);
    const res = await fetch(url.replace("ws:", "http:").replace("/v1/mailbox", "/other"));
    expect(res.status).toBe(404);
  });
});
