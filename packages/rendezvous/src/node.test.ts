import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeviceKey, loadOrCreateDeviceKey } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startNodeRendezvous } from "./node.js";

type Frame = Record<string, unknown>;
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
        sig: key.sign(`jarvis-rdv-v1\n${ch.nonce as string}`),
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
        sig: keyB.sign(`jarvis-rdv-v1\n${ch.nonce as string}`),
      }),
    );
    expect(await c.close()).toBe(4003);
  });

  it("send to an online peer delivers and acks sent", async () => {
    const a = await login(keyA);
    const b = await login(keyB);
    a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: "x1", env: "opaque.sig" }));
    expect(await a.frame("sent")).toEqual({ t: "sent", id: "x1" });
    expect(await b.frame("deliver")).toEqual({ t: "deliver", env: "opaque.sig" });
  });

  it("send to an offline peer answers offline", async () => {
    const a = await login(keyA);
    a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: "x2", env: "e" }));
    expect(await a.frame("offline")).toEqual({ t: "offline", id: "x2" });
  });

  it("the 31st send in a minute closes with 4029", async () => {
    const a = await login(keyA);
    for (let i = 0; i < 31; i++) {
      a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: `i${i}`, env: "e" }));
    }
    expect(await a.close()).toBe(4029);
  });

  it("a frame over 64 KiB closes with 4009", async () => {
    const a = await login(keyA);
    a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: "big", env: "x".repeat(65536) }));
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
    a.ws.send(JSON.stringify({ t: "send", to: keyB.mbox, id: "o", env }));
    expect(await b.frame("deliver")).toEqual({ t: "deliver", env });
    a.ws.send(JSON.stringify({ t: "send", to: "NOT-A-MAILBOX", id: "p", env }));
    expect(await a.close()).toBe(4400);
  });

  it("unknown frames close with 4400, other paths 404", async () => {
    const a = await login(keyA);
    a.ws.send(JSON.stringify({ t: "wat" }));
    expect(await a.close()).toBe(4400);
    const res = await fetch(url.replace("ws:", "http:").replace("/v1/mailbox", "/other"));
    expect(res.status).toBe(404);
  });
});
