import { describe, expect, it } from "vitest";
import { type Conn, createRendezvousCore, memoryRegistry } from "./core.js";

function fakeConn() {
  const sent: string[] = [];
  let onMsg: (t: string) => void = () => undefined;
  let closed: { code: number; reason: string } | undefined;
  const conn: Conn = {
    send: (t) => sent.push(t),
    close: (code, reason) => {
      closed = { code, reason };
    },
    onMessage: (cb) => {
      onMsg = cb;
    },
    onClose: () => undefined,
  };
  return { conn, sent, msg: (t: string) => onMsg(t), closed: () => closed };
}

const MBOX = "a".repeat(32);
const flush = () => new Promise((r) => setTimeout(r, 0));

function makeCore(clock: { t: number }) {
  return createRendezvousCore({
    now: () => clock.t,
    random: (n) => new Uint8Array(n).fill(7),
    verify: async (_k, _d, sig) => sig === "good",
    mailboxOf: (k) => (k === "key" ? MBOX : undefined),
    iceServers: async () => [],
  });
}

describe("rendezvous core", () => {
  it("answers the exact keepalive ping with pong, before and after auth, outside the budget", async () => {
    const registry = memoryRegistry();
    const core = createRendezvousCore({
      now: () => 0,
      random: (n) => new Uint8Array(n),
      verify: async (_k, _d, sig) => sig === "good",
      mailboxOf: () => MBOX,
      iceServers: async () => [],
      registry,
    });
    const c = fakeConn();
    core.open(c.conn, { host: "h" });
    c.msg('{"t":"ping"}');
    expect(c.sent.at(-1)).toBe('{"t":"pong"}');
    expect(c.closed()).toBeUndefined();
    c.msg(JSON.stringify({ t: "auth", publicSsh: "key", sig: "good" }));
    await flush();
    expect(JSON.parse(c.sent.at(-1) ?? "{}").t).toBe("ready");
    for (let i = 0; i < 100; i++) c.msg('{"t":"ping"}');
    expect(c.sent.at(-1)).toBe('{"t":"pong"}');
    expect(c.closed()).toBeUndefined();
    // Sends still have their full budget of 30.
    registry.claim("b".repeat(32), fakeConn().conn);
    for (let i = 0; i < 30; i++)
      c.msg(JSON.stringify({ t: "send", to: "b".repeat(32), id: `${i}`.padEnd(22, "x"), env: 1 }));
    await flush();
    expect(c.sent.filter((t) => JSON.parse(t).t === "sent")).toHaveLength(30);
    // Anything else is still a protocol error: a ping with other spacing is a bad frame.
    c.msg('{ "t": "ping" }');
    expect(c.closed()?.code).toBe(4400);
  });

  it("resume: no challenge, no auth timer, sends straight away, refuses a second auth", async () => {
    const registry = memoryRegistry();
    const core = createRendezvousCore({
      now: () => 0,
      random: (n) => new Uint8Array(n),
      verify: async () => true,
      mailboxOf: () => MBOX,
      iceServers: async () => [],
      registry,
      authTimeoutMs: 5,
    });
    const target = fakeConn();
    registry.claim("b".repeat(32), target.conn);
    const c = fakeConn();
    core.open(c.conn, { host: "h", resume: { mbox: MBOX } });
    expect(c.sent).toEqual([]);
    await new Promise((r) => setTimeout(r, 20));
    expect(c.closed()).toBeUndefined();
    c.msg(JSON.stringify({ t: "send", to: "b".repeat(32), id: "r".repeat(22), env: "e" }));
    await flush();
    expect(JSON.parse(c.sent[0] ?? "{}")).toEqual({ t: "sent", id: "r".repeat(22) });
    expect(JSON.parse(target.sent[0] ?? "{}")).toEqual({ t: "deliver", env: "e", fromMbox: MBOX });
    c.msg(JSON.stringify({ t: "auth", publicSsh: "key", sig: "good" }));
    expect(c.closed()?.code).toBe(4400);
  });

  it("rate limit window resets after 60 s of injected time", async () => {
    const clock = { t: 1000 };
    const core = makeCore(clock);
    const c = fakeConn();
    core.open(c.conn, { host: "h" });
    c.msg(JSON.stringify({ t: "auth", publicSsh: "key", sig: "good" }));
    await flush();
    const send = () =>
      c.msg(JSON.stringify({ t: "send", to: "b".repeat(32), id: "i".repeat(22), env: "e" }));
    for (let i = 0; i < 30; i++) send();
    await flush();
    expect(c.closed()).toBeUndefined();
    clock.t += 60_000;
    for (let i = 0; i < 30; i++) send();
    await flush();
    expect(c.closed()).toBeUndefined();
    send();
    await flush();
    // Over budget: a `limited` reply with the same id, not a close.
    expect(c.closed()).toBeUndefined();
    expect(JSON.parse(c.sent[c.sent.length - 1] ?? "{}")).toEqual({
      t: "limited",
      id: "i".repeat(22),
    });
  });

  it("a sender that ignores `limited` is closed with 4029 after 60 of them", async () => {
    const core = makeCore({ t: 1000 });
    const c = fakeConn();
    core.open(c.conn, { host: "h" });
    c.msg(JSON.stringify({ t: "auth", publicSsh: "key", sig: "good" }));
    await flush();
    for (let i = 0; i < 30 + 61; i++)
      c.msg(JSON.stringify({ t: "send", to: "b".repeat(32), id: "i".repeat(22), env: "e" }));
    await flush();
    expect(c.closed()?.code).toBe(4029);
  });

  it("closes 4008 when no auth arrives in time", async () => {
    const core = createRendezvousCore({
      now: () => 0,
      random: (n) => new Uint8Array(n),
      verify: async () => true,
      mailboxOf: () => MBOX,
      iceServers: async () => [],
      authTimeoutMs: 20,
    });
    const c = fakeConn();
    core.open(c.conn, { host: "h" });
    await new Promise((r) => setTimeout(r, 60));
    expect(c.closed()?.code).toBe(4008);
  });

  it("rejects an unparseable public key with 4003", async () => {
    const core = makeCore({ t: 0 });
    const c = fakeConn();
    core.open(c.conn, { host: "h" });
    c.msg(JSON.stringify({ t: "auth", publicSsh: "garbage", sig: "good" }));
    await flush();
    expect(c.closed()?.code).toBe(4003);
  });

  it("prunes expired rate-limit windows so memory stays bounded", () => {
    const clock = { t: 0 };
    const reg = memoryRegistry(() => clock.t);
    for (let i = 0; i < 1500; i++) reg.rateLimit(`m${i}`);
    expect(reg.windowCount()).toBe(1500);
    clock.t += 61_000;
    reg.rateLimit("fresh");
    expect(reg.windowCount()).toBe(1);
  });

  it("closes 1011 when the registry claim fails", async () => {
    const reg = memoryRegistry();
    reg.claim = async () => {
      throw new Error("boom");
    };
    const core = createRendezvousCore({
      now: () => 0,
      random: (n) => new Uint8Array(n),
      verify: async () => true,
      mailboxOf: () => MBOX,
      iceServers: async () => [],
      registry: reg,
    });
    const c = fakeConn();
    core.open(c.conn, { host: "h" });
    c.msg(JSON.stringify({ t: "auth", publicSsh: "key", sig: "good" }));
    await flush();
    expect(c.closed()?.code).toBe(1011);
  });

  it("sweeps at most once per window", () => {
    const clock = { t: 0 };
    const reg = memoryRegistry(() => clock.t);
    for (let i = 0; i < 1500; i++) reg.rateLimit(`a${i}`);
    clock.t = 30_000;
    for (let i = 0; i < 1100; i++) reg.rateLimit(`c${i}`);
    clock.t = 61_000;
    reg.rateLimit("trigger");
    expect(reg.windowCount()).toBe(1101);
    clock.t = 95_000;
    reg.rateLimit("z");
    expect(reg.windowCount()).toBe(1102);
    clock.t = 121_000;
    reg.rateLimit("y");
    expect(reg.windowCount()).toBeLessThan(5);
  });
});
