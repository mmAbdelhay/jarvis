import type { DeviceKey, RendezvousClient, RendezvousState } from "@jarvis/platform";
import { describe, expect, it } from "vitest";
import {
  createRelayRouter,
  RELAY_GRACE_MS,
  RELAY_IDLE_MS,
  RELAY_READY_WAIT_MS,
  type RelayRouter,
  relayDialAllowed,
  relayKey,
  resolveHomeRelay,
  tailscalePortOf,
} from "./collab-relays.js";

// ---- fake relays: a mailbox per authenticated socket, like the real relay ---------------

class FakeRelay {
  mailboxes = new Map<string, FakeClient>();
  /** Down: sockets to it fail to connect (and back off). */
  up = true;
}

class FakeClient implements RendezvousClient {
  st: RendezvousState = "connecting";
  why: string | undefined;
  closed = false;
  sent: { to: string; env: string }[] = [];
  private stateCbs = new Set<(s: RendezvousState, r?: string) => void>();
  private deliverCbs = new Set<(env: string, from: string) => void>();
  constructor(
    readonly url: string,
    readonly relay: FakeRelay | undefined,
    readonly mbox: string,
  ) {}
  connect(): void {
    if (this.closed) return;
    if (this.relay?.up) {
      this.relay.mailboxes.get(this.mbox)?.set("offline", "replaced");
      this.relay.mailboxes.set(this.mbox, this);
      this.set("ready");
    } else {
      this.set("offline", "connect-failed");
    }
  }
  set(s: RendezvousState, reason?: string): void {
    this.st = s;
    this.why = reason;
    for (const cb of [...this.stateCbs]) cb(s, reason);
  }
  deliver(env: string, from: string): void {
    for (const cb of [...this.deliverCbs]) cb(env, from);
  }
  async send(to: string, env: string): Promise<"sent" | "offline"> {
    if (this.st !== "ready") throw new Error("not-ready");
    this.sent.push({ to, env });
    const target = this.relay?.mailboxes.get(to);
    if (target?.st !== "ready") return "offline";
    target.deliver(env, this.mbox);
    return "sent";
  }
  onDeliver(cb: (env: string, from: string) => void) {
    this.deliverCbs.add(cb);
    return () => this.deliverCbs.delete(cb);
  }
  onState(cb: (s: RendezvousState, r?: string) => void) {
    this.stateCbs.add(cb);
    return () => this.stateCbs.delete(cb);
  }
  iceServers = () => [];
  state = () => ({ state: this.st, ...(this.why ? { reason: this.why } : {}) });
  close(): void {
    this.closed = true;
    if (this.relay?.mailboxes.get(this.mbox) === this) this.relay.mailboxes.delete(this.mbox);
    this.set("offline", "closed");
  }
}

const R1 = "wss://relay-one.example.com/v1/mailbox";
const R2 = "ws://100.64.1.2:8787/v1/mailbox";
const R3 = "wss://relay-three.example.com/v1/mailbox";
const MA = "a".repeat(32);
const MB = "b".repeat(32);
const MC = "c".repeat(32);

function world() {
  const relays = new Map<string, FakeRelay>([
    [R1, new FakeRelay()],
    [R2, new FakeRelay()],
    [R3, new FakeRelay()],
  ]);
  const clients: FakeClient[] = [];
  const clock = { t: 0 };
  const pendingTimers = new Set<{ fn: () => void; ms: number }>();
  const timers = {
    setTimeout: (fn: () => void, ms: number) => {
      const h = { fn, ms };
      pendingTimers.add(h);
      return h;
    },
    clearTimeout: (h: unknown) => {
      pendingTimers.delete(h as { fn: () => void; ms: number });
    },
  };
  /** A socket connects one tick after it is opened, unless `hold` is set. */
  const opts = { hold: false };
  const node = (
    mbox: string,
    home: string,
    relayOf: Record<string, string> = {},
    fallbackOf: Record<string, string> = {},
  ): RelayRouter =>
    createRelayRouter({
      key: { mbox } as DeviceKey,
      home,
      create: ({ url, key }) => {
        const c = new FakeClient(url, relays.get(url), key.mbox);
        clients.push(c);
        if (!opts.hold) queueMicrotask(() => c.connect());
        return c;
      },
      relayOf: (m) => relayOf[m],
      fallbackRelayOf: (m) => fallbackOf[m],
      now: () => clock.t,
      timers,
    });
  const fireTimers = (): void => {
    for (const h of [...pendingTimers]) {
      pendingTimers.delete(h);
      h.fn();
    }
  };
  return { relays, clients, clock, node, opts, fireTimers };
}

const tick = () => new Promise((r) => setImmediate(r));

describe("resolveHomeRelay", () => {
  it("resolves by connection method", () => {
    expect(resolveHomeRelay({ network: "cloudflare", relayUrl: R1, rendezvousUrl: R3 })).toEqual({
      url: R1,
    });
    expect(resolveHomeRelay({ network: "custom", relayUrl: R1, rendezvousUrl: R3 })).toEqual({
      url: R3,
    });
    expect(
      resolveHomeRelay({ network: "tailscale", rendezvousUrl: R3 }, () => ({ url: R2 })),
    ).toEqual({ url: R2 });
    // No method: today's behaviour, rendezvousUrl when set.
    expect(resolveHomeRelay({ rendezvousUrl: R3, relayUrl: R1 })).toEqual({ url: R3 });
  });

  it("says why there is none", () => {
    expect(resolveHomeRelay(undefined)).toEqual({ issue: "not-set" });
    expect(resolveHomeRelay({})).toEqual({ issue: "not-set" });
    expect(resolveHomeRelay({ network: "cloudflare", rendezvousUrl: R3 })).toEqual({
      issue: "not-set",
    });
    expect(resolveHomeRelay({ network: "tailscale" })).toEqual({ issue: "tailscale-not-running" });
    expect(resolveHomeRelay({ network: "tailscale" }, () => undefined)).toEqual({
      issue: "tailscale-not-running",
    });
    for (const bad of [
      "ftp://x",
      "wss://r.example.com/other",
      "not a url",
      "ws://u:p@h/v1/mailbox",
    ]) {
      expect(resolveHomeRelay({ network: "custom", rendezvousUrl: bad })).toEqual({
        issue: "invalid",
      });
    }
    expect(resolveHomeRelay({ network: "tailscale" }, () => ({ url: "http://x" }))).toEqual({
      issue: "invalid",
    });
    // A method we do not know, or a port out of range: invalid, never a crash.
    expect(resolveHomeRelay({ network: "wifi", rendezvousUrl: R1 })).toEqual({ issue: "invalid" });
    for (const tailscalePort of [0, 65536, 1.5]) {
      expect(
        resolveHomeRelay({ network: "tailscale", tailscalePort }, () => ({ url: R2 })),
      ).toEqual({ issue: "invalid" });
    }
    expect(tailscalePortOf({})).toBe(8787);
    expect(tailscalePortOf({ tailscalePort: 9000 })).toBe(9000);
    expect(tailscalePortOf({ tailscalePort: 0 })).toBeUndefined();
  });

  it("gives the canonical spelling", () => {
    expect(resolveHomeRelay({ rendezvousUrl: "wss://Relay.Example.com:443/v1/mailbox" })).toEqual({
      url: "wss://relay.example.com/v1/mailbox",
    });
    expect(relayKey("ws://[::1]:80/v1/mailbox")).toBe("ws://[::1]/v1/mailbox");
    expect(relayKey("http://x/v1/mailbox")).toBeUndefined();
  });
});

describe("relayDialAllowed", () => {
  it("wss anywhere; ws only on this machine, the LAN or the tailnet, or our own relay", () => {
    const yes = [
      "wss://relay.example.com/v1/mailbox",
      "ws://localhost:8787/v1/mailbox",
      "ws://127.0.0.1:8787/v1/mailbox",
      "ws://10.1.2.3/v1/mailbox",
      "ws://172.16.0.1/v1/mailbox",
      "ws://172.31.255.255/v1/mailbox",
      "ws://192.168.1.10/v1/mailbox",
      "ws://169.254.1.1/v1/mailbox",
      "ws://100.64.0.1/v1/mailbox",
      "ws://100.127.255.255/v1/mailbox",
      "ws://[::1]/v1/mailbox",
      "ws://[fd7a:115c:a1e0::1]/v1/mailbox",
      "ws://[fc00::1]/v1/mailbox",
      "ws://[fe80::1]/v1/mailbox",
      // A numeric trick the URL parser normalises to loopback.
      "ws://0x7f000001/v1/mailbox",
    ];
    const no = [
      "ws://relay.example.com/v1/mailbox",
      "ws://8.8.8.8/v1/mailbox",
      "ws://172.32.0.1/v1/mailbox",
      "ws://100.128.0.1/v1/mailbox",
      "ws://100.63.255.255/v1/mailbox",
      "ws://0.0.0.0/v1/mailbox",
      "ws://[2001:db8::1]/v1/mailbox",
      "ws://[fe00::1]/v1/mailbox",
      "ws://localhost.evil.example/v1/mailbox",
      "wss://relay.example.com/other",
      "http://127.0.0.1/v1/mailbox",
    ];
    for (const u of yes) expect([u, relayDialAllowed(u, R1)]).toEqual([u, true]);
    for (const u of no) expect([u, relayDialAllowed(u, R1)]).toEqual([u, false]);
    // Our own home relay is always allowed, in any spelling.
    expect(
      relayDialAllowed("ws://Relay.Example.com:80/v1/mailbox", "ws://relay.example.com/v1/mailbox"),
    ).toBe(true);
  });
});

describe("relay router", () => {
  it("A on R1 and B on R2: A→B goes via R2, B→A via R1, and both arrive", async () => {
    const w = world();
    const a = w.node(MA, R1, { [MB]: R2 });
    const b = w.node(MB, R2, { [MA]: R1 });
    const atA: [string, string][] = [];
    const atB: [string, string][] = [];
    a.onDeliver((env, from) => atA.push([env, from]));
    b.onDeliver((env, from) => atB.push([env, from]));
    await tick();
    expect(await a.send(MB, "offer")).toBe("sent");
    expect(await b.send(MA, "answer")).toBe("sent");
    expect(atB).toEqual([["offer", MA]]);
    expect(atA).toEqual([["answer", MB]]);
    const sentOn = (mbox: string) =>
      w.clients.filter((c) => c.mbox === mbox && c.sent.length > 0).map((c) => c.url);
    expect(sentOn(MA)).toEqual([R2]);
    expect(sentOn(MB)).toEqual([R1]);
    expect(a.sockets()).toEqual([
      { url: R1, role: "home", state: "ready" },
      { url: R2, role: "contact", state: "ready" },
    ]);
  });

  it("a contact without a relay, or on our own relay in another spelling, uses the home socket", async () => {
    const w = world();
    const a = w.node(MA, R1, { [MC]: "wss://RELAY-ONE.example.com:443/v1/mailbox" });
    w.node(MB, R1);
    w.node(MC, R1);
    await tick();
    expect(await a.send(MB, "x")).toBe("sent");
    expect(await a.send(MC, "y")).toBe("sent");
    expect(w.clients.filter((c) => c.mbox === MA).map((c) => c.url)).toEqual([R1]);
  });

  it("contacts on the same relay share one socket", async () => {
    const w = world();
    const a = w.node(MA, R1, { [MB]: R3, [MC]: R3 });
    w.node(MB, R3);
    w.node(MC, R3);
    await tick();
    await a.send(MB, "x");
    await a.send(MC, "y");
    expect(w.clients.filter((c) => c.mbox === MA).map((c) => c.url)).toEqual([R1, R3]);
  });

  it("a ws:// relay on a public host is never dialled: the contact is tried through our relay", async () => {
    const w = world();
    const evil = "ws://relay.example.net/v1/mailbox";
    w.relays.set(evil, new FakeRelay());
    const a = w.node(MA, R1, { [MB]: evil });
    w.node(MB, R1);
    await tick();
    expect(await a.send(MB, "x")).toBe("sent");
    expect(w.clients.map((c) => c.url)).not.toContain(evil);
  });

  it("an unreachable contact relay fails fast, is not re-opened per send, and leaves the rest alone", async () => {
    const w = world();
    (w.relays.get(R3) as FakeRelay).up = false;
    const a = w.node(MA, R1, { [MB]: R3, [MC]: R2 });
    w.node(MC, R2);
    await tick();
    // First send waits for the new socket, which fails to connect.
    await expect(a.send(MB, "x")).rejects.toThrow("not-ready");
    // Backing off: further sends fail at once on the same socket.
    for (let i = 0; i < 5; i++) await expect(a.send(MB, "x")).rejects.toThrow("not-ready");
    expect(w.clients.filter((c) => c.url === R3)).toHaveLength(1);
    // Home and another contact's relay are fine.
    expect(a.state().state).toBe("ready");
    expect(await a.send(MC, "y")).toBe("sent");
    expect(a.sockets().map((s) => [s.url, s.state])).toEqual([
      [R1, "ready"],
      [R3, "offline"],
      [R2, "ready"],
    ]);
  });

  it("a send waits for a socket that is still connecting, bounded", async () => {
    const w = world();
    w.opts.hold = true;
    const a = w.node(MA, R1, { [MB]: R2 });
    const b = w.node(MB, R2);
    for (const c of w.clients) c.connect();
    const got: string[] = [];
    b.onDeliver((env) => got.push(env));
    const p = a.send(MB, "offer");
    await tick();
    const r2 = w.clients.find((c) => c.mbox === MA && c.url === R2) as FakeClient;
    expect(r2.st).toBe("connecting");
    r2.connect();
    expect(await p).toBe("sent");
    expect(got).toEqual(["offer"]);

    // One that never connects gives up after the wait (RELAY_READY_WAIT_MS).
    const c = w.node(MC, R1, { [MB]: R3 });
    (w.clients.at(-1) as FakeClient).connect();
    const late = c.send(MB, "x");
    await tick();
    expect(w.clients.at(-1)?.url).toBe(R3);
    w.fireTimers();
    await expect(late).rejects.toThrow("not-ready");
    expect(RELAY_READY_WAIT_MS).toBe(15_000);
  });

  it("a stranger is answered on the socket it reached us on", async () => {
    const w = world();
    // B dialled A's home R1 from an invite; A knows nothing about B yet.
    const a = w.node(MA, R1);
    const b = w.node(MB, R2, { [MA]: R1 });
    const atB: string[] = [];
    b.onDeliver((env) => atB.push(env));
    a.onDeliver(() => undefined);
    await tick();
    await b.send(MA, "offer");
    expect(await a.send(MB, "answer")).toBe("sent");
    expect(atB).toEqual(["answer"]);
    expect(w.clients.filter((c) => c.mbox === MA).map((c) => c.url)).toEqual([R1]);
  });

  it("a relay claiming a relay-less contact's mailbox does not take its route from home", async () => {
    const w = world();
    // Alice holds a socket to R3 (for carol); R3 delivers a frame claiming to be from bob, a
    // contact from before relays (no stored relay) who lives on alice's home R1.
    const a = w.node(MA, R1, { [MC]: R3 });
    w.node(MC, R3);
    const b = w.node(MB, R1);
    const atB: string[] = [];
    b.onDeliver((env) => atB.push(env));
    a.onDeliver(() => undefined);
    await tick();
    await a.send(MC, "x");
    const r3 = w.clients.find((c) => c.mbox === MA && c.url === R3) as FakeClient;
    r3.deliver("forged", MB);
    expect(await a.send(MB, "offer")).toBe("sent");
    expect(atB).toEqual(["offer"]);
    expect(r3.sent.map((x) => x.to)).toEqual([MC]);
  });

  it("a stored relay that does not take it falls back to where they last reached us", async () => {
    const w = world();
    // Bob moved to R2 but alice still has R3 stored; bob reaches alice on her home R1.
    const a = w.node(MA, R1, { [MB]: R3 });
    const b = w.node(MB, R2, { [MA]: R1 });
    const atB: string[] = [];
    b.onDeliver((env) => atB.push(env));
    a.onDeliver(() => undefined);
    await tick();
    await b.send(MA, "hello");
    expect(await a.send(MB, "answer")).toBe("sent");
    expect(atB).toEqual(["answer"]);
  });

  it("closes contact-relay sockets idle for 5 minutes, never the home socket", async () => {
    const w = world();
    const a = w.node(MA, R1, { [MB]: R2 });
    w.node(MB, R2);
    await tick();
    await a.send(MB, "x");
    w.clock.t += RELAY_IDLE_MS;
    a.sweep();
    expect(a.sockets().map((s) => s.url)).toEqual([R1, R2]);
    w.clock.t += 1;
    a.sweep();
    expect(a.sockets().map((s) => s.url)).toEqual([R1]);
    expect(w.clients.find((c) => c.mbox === MA && c.url === R2)?.closed).toBe(true);
    // Needed again: a new socket.
    await a.send(MB, "y");
    expect(w.clients.filter((c) => c.mbox === MA && c.url === R2)).toHaveLength(2);
  });

  it("setHome moves home; the old home keeps receiving for 10 minutes, then closes", async () => {
    const w = world();
    const a = w.node(MA, R1, { [MB]: R2 });
    const b = w.node(MB, R2, { [MA]: R1 });
    const states: string[] = [];
    const got: string[] = [];
    a.onState((s) => states.push(s));
    a.onDeliver((env) => got.push(env));
    await tick();
    await a.send(MB, "x");
    expect(a.setHome(R1)).toBe(false);
    expect(a.setHome(R3)).toBe(true);
    // The contact-relay socket closes; the old home stays open, receive-only.
    expect(w.clients.filter((c) => c.mbox === MA).map((c) => [c.url, c.closed])).toEqual([
      [R1, false],
      [R2, true],
      [R3, false],
    ]);
    await tick();
    expect(a.home()).toBe(R3);
    expect(a.state().state).toBe("ready");
    expect(states).toEqual(["ready", "connecting", "ready"]);
    expect(a.sockets()).toEqual([
      { url: R3, role: "home", state: "ready" },
      { url: R1, role: "previous-home", state: "ready" },
    ]);
    // Bob was offline during the switch and still has R1: alice hears him there.
    expect(await b.send(MA, "late offer")).toBe("sent");
    expect(got).toEqual(["late offer"]);
    // The old home's state no longer drives ours.
    const old = w.clients[0] as FakeClient;
    old.set("connecting");
    expect(states).toHaveLength(3);
    // Grace over: closed.
    w.clock.t += RELAY_GRACE_MS;
    a.sweep();
    expect(old.closed).toBe(false);
    w.clock.t += 1;
    a.sweep();
    expect(old.closed).toBe(true);
    expect(a.sockets().map((s) => s.role)).toEqual(["home"]);
  });

  it("after a home switch, a contact with no stored relay is still reached on the old home", async () => {
    const w = world();
    // A and B both on R1, neither has a relay stored for the other (contacts from before relays).
    const a = w.node(MA, R1);
    const b = w.node(MB, R1);
    const atA: string[] = [];
    const atB: string[] = [];
    a.onDeliver((env) => atA.push(env));
    b.onDeliver((env) => atB.push(env));
    await tick();
    a.setHome(R3);
    await tick();
    // A's next send (a presence dial's offer): R3 says offline, R1 still has B.
    expect(await a.send(MB, "offer")).toBe("sent");
    expect(atB).toEqual(["offer"]);
    const r1 = w.clients.find((c) => c.mbox === MA && c.url === R1) as FakeClient;
    expect(r1.sent.map((x) => x.env)).toEqual(["offer"]);
    // B answers on its home R1, where A's old socket still receives: the PeerLink can come up
    // and tell B the new relay.
    expect(await b.send(MA, "answer")).toBe("sent");
    expect(atA).toEqual(["answer"]);
    // Sending there did not make the old home a contact socket: its grace is unchanged.
    expect(a.sockets().map((s) => [s.url, s.role])).toEqual([
      [R3, "home"],
      [R1, "previous-home"],
    ]);
    expect(await a.send(MB, "again")).toBe("sent");
    // Grace over: B is unreachable until it learns the new relay.
    w.clock.t += RELAY_GRACE_MS + 1;
    a.sweep();
    expect(await a.send(MB, "late")).toBe("offline");
  });

  it("an old home that is not ready is skipped, never waited on", async () => {
    const w = world();
    const a = w.node(MA, R1);
    w.node(MB, R1);
    await tick();
    a.setHome(R3);
    await tick();
    (w.clients.find((c) => c.mbox === MA && c.url === R1) as FakeClient).set("connecting");
    expect(await a.send(MB, "x")).toBe("offline");
  });

  it("dropPrevious closes the old home now", async () => {
    const w = world();
    const a = w.node(MA, R1);
    await tick();
    a.setHome(R3);
    expect(a.dropPrevious("wss://RELAY-ONE.example.com/v1/mailbox")).toBe(true);
    expect(w.clients.find((c) => c.mbox === MA && c.url === R1)?.closed).toBe(true);
    expect(a.sockets().map((s) => s.role)).toEqual(["home"]);
    expect(a.dropPrevious(R1)).toBe(false);
    expect(a.dropPrevious(R3)).toBe(false);
    expect(a.home()).toBe(R3);
  });

  it("switching back within the grace period reuses the old home socket", async () => {
    const w = world();
    const a = w.node(MA, R1);
    await tick();
    a.setHome(R3);
    a.setHome(R1);
    expect(w.clients.filter((c) => c.mbox === MA).map((c) => [c.url, c.closed])).toEqual([
      [R1, false],
      [R3, false],
    ]);
    expect(a.sockets().map((s) => [s.url, s.role])).toEqual([
      [R1, "home"],
      [R3, "previous-home"],
    ]);
  });

  it("no home: every socket closes, sends are refused, state says unconfigured; a home again reopens", async () => {
    const w = world();
    const a = w.node(MA, R1, { [MB]: R2 });
    w.node(MB, R2);
    const states: [string, string | undefined][] = [];
    a.onState((s, r) => states.push([s, r]));
    await tick();
    await a.send(MB, "x");
    a.setHome(R3);
    expect(a.setHome(undefined)).toBe(true);
    expect(w.clients.filter((c) => c.mbox === MA).every((c) => c.closed)).toBe(true);
    expect(a.home()).toBeUndefined();
    expect(a.sockets()).toEqual([]);
    expect(a.state()).toEqual({ state: "offline", reason: "unconfigured" });
    expect(states.at(-1)).toEqual(["offline", "unconfigured"]);
    await expect(a.send(MB, "x")).rejects.toThrow("not-ready");
    expect(a.setHome(undefined)).toBe(false);
    expect(a.setHome(R1)).toBe(true);
    await tick();
    expect(a.state().state).toBe("ready");
    expect(await a.send(MB, "y")).toBe("sent");
  });

  it("someone only asking us is answered on our home relay first, the relay they named after", async () => {
    const w = world();
    // Bob's offer came in on alice's home R1 (bob dialled it from the invite).
    const a = w.node(MA, R1, {}, { [MB]: R2 });
    const b = w.node(MB, R2, { [MA]: R1 });
    const atB: string[] = [];
    b.onDeliver((env) => atB.push(env));
    await tick();
    await b.send(MA, "offer");
    expect(await a.send(MB, "answer")).toBe("sent");
    expect(w.clients.filter((c) => c.mbox === MA).map((c) => c.url)).toEqual([R1]);
    // Bob's socket on R1 has gone (idle): the relay bob named takes it.
    (w.clients.find((c) => c.mbox === MB && c.url === R1) as FakeClient).close();
    expect(await a.send(MB, "decline")).toBe("sent");
    expect(atB).toEqual(["answer", "decline"]);
    expect(w.clients.filter((c) => c.mbox === MA).map((c) => c.url)).toEqual([R1, R2]);
  });

  it("close() closes everything and refuses sends", async () => {
    const w = world();
    const a = w.node(MA, R1, { [MB]: R2 });
    w.node(MB, R2);
    await tick();
    await a.send(MB, "x");
    a.close();
    expect(w.clients.filter((c) => c.mbox === MA).every((c) => c.closed)).toBe(true);
    await expect(a.send(MB, "x")).rejects.toThrow("not-ready");
  });
});
