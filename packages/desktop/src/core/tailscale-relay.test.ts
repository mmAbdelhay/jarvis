import type { NetworkInterfaceInfo } from "node:os";
import { createServer } from "node:net";
import { MAILBOX_PATH, startNodeRendezvous } from "@jarvis/rendezvous/node";
import { describe, expect, it } from "vitest";
import {
  createTailscaleRelay,
  detectTailscaleIp,
  isTailscaleIpv4,
  type NetworkInterfaces,
  type TailscaleRelayDeps,
} from "./tailscale-relay.js";

const info = (address: string, extra: Partial<NetworkInterfaceInfo> = {}): NetworkInterfaceInfo =>
  ({ address, family: "IPv4", internal: false, ...extra }) as NetworkInterfaceInfo;

describe("detectTailscaleIp", () => {
  it("finds none", () => {
    expect(detectTailscaleIp({})).toBeUndefined();
    expect(
      detectTailscaleIp({
        en0: [info("192.168.1.5")],
        lo0: [info("127.0.0.1", { internal: true })],
      }),
    ).toBeUndefined();
  });
  it("finds one, on a utun or tailscale interface", () => {
    expect(
      detectTailscaleIp({ en0: [info("192.168.1.5")], utun4: [info("100.101.102.103")] }),
    ).toBe("100.101.102.103");
    expect(detectTailscaleIp({ tailscale0: [info("100.64.0.1")] })).toBe("100.64.0.1");
  });
  it("ignores the range on other interfaces, IPv6 and addresses outside 100.64/10", () => {
    expect(detectTailscaleIp({ en0: [info("100.100.1.1")] })).toBeUndefined();
    expect(
      detectTailscaleIp({
        utun3: [
          info("fd7a:115c::1", { family: "IPv6" }),
          info("100.128.0.1"),
          info("100.63.255.1"),
        ],
      }),
    ).toBeUndefined();
  });
  it("takes the first of several", () => {
    const ifaces: NetworkInterfaces = {
      utun2: [info("10.0.0.2")],
      utun4: [info("100.90.0.1"), info("100.90.0.2")],
      utun5: [info("100.80.0.1")],
    };
    expect(detectTailscaleIp(ifaces)).toBe("100.90.0.1");
  });
  it("knows the range edges", () => {
    expect(isTailscaleIpv4("100.64.0.0")).toBe(true);
    expect(isTailscaleIpv4("100.127.255.255")).toBe(true);
    expect(isTailscaleIpv4("100.128.0.0")).toBe(false);
    expect(isTailscaleIpv4("0.0.0.0")).toBe(false);
  });
});

function harness(over: Partial<TailscaleRelayDeps> = {}) {
  const h = {
    ifaces: { utun4: [info("100.90.0.1")] } as NetworkInterfaces,
    wanted: true,
    port: 8787 as number | undefined,
    started: [] as { host: string; port: number; publicHost: string }[],
    closed: [] as string[],
    changes: [] as string[],
    failWith: undefined as { code?: string } | undefined,
  };
  const relay = createTailscaleRelay({
    wanted: () => h.wanted,
    port: () => h.port,
    interfaces: () => h.ifaces,
    start: async (opts) => {
      if (h.failWith) throw Object.assign(new Error("listen failed"), h.failWith);
      h.started.push(opts);
      return {
        url: `ws://${opts.host}:${opts.port}${MAILBOX_PATH}`,
        close: async () => void h.closed.push(opts.host),
      };
    },
    hostname: async () => "mac.tail1234.ts.net",
    onChange: () => h.changes.push(relay.current()?.url ?? "none"),
    ...over,
  });
  return { h, relay };
}

describe("createTailscaleRelay", () => {
  it("binds the Tailscale address only, with ip:port as the public host, then notifies", async () => {
    const { h, relay } = harness();
    await relay.reconcile();
    await new Promise((r) => setTimeout(r, 0));
    const status = relay.status();
    expect(status).toEqual({
      state: "running",
      ip: "100.90.0.1",
      port: 8787,
      hostname: "mac.tail1234.ts.net",
    });
    expect(h.started).toEqual([{ host: "100.90.0.1", port: 8787, publicHost: "100.90.0.1:8787" }]);
    expect(h.started.every((s) => s.host !== "0.0.0.0" && s.host !== "")).toBe(true);
    expect(relay.current()).toEqual({ url: "ws://100.90.0.1:8787/v1/mailbox" });
    // notified after it was bound
    expect(h.changes).toEqual(["ws://100.90.0.1:8787/v1/mailbox"]);
  });

  it("does not run, bind or notify when the mode is not tailscale", async () => {
    const { h, relay } = harness();
    h.wanted = false;
    expect(await relay.reconcile()).toEqual({ state: "not-running" });
    expect(h.started).toEqual([]);
    expect(h.changes).toEqual([]);
  });

  it("stops when the mode leaves tailscale", async () => {
    const { h, relay } = harness();
    await relay.reconcile();
    h.wanted = false;
    expect(await relay.reconcile()).toEqual({ state: "not-running" });
    expect(h.closed).toEqual(["100.90.0.1"]);
    expect(h.changes).toEqual(["ws://100.90.0.1:8787/v1/mailbox", "none"]);
  });

  it("is not running without a Tailscale address or with an invalid port", async () => {
    const { h, relay } = harness();
    h.ifaces = { en0: [info("192.168.1.5")] };
    expect((await relay.reconcile()).state).toBe("not-running");
    h.ifaces = { utun4: [info("100.90.0.1")] };
    h.port = undefined;
    expect((await relay.reconcile()).state).toBe("not-running");
    expect(h.started).toEqual([]);
  });

  it("rebinds once, and notifies once, when the address changes", async () => {
    const { h, relay } = harness();
    await relay.reconcile();
    h.ifaces = { utun4: [info("100.90.0.9")] };
    const status = await relay.reconcile();
    expect(status).toMatchObject({ state: "running", ip: "100.90.0.9" });
    expect(h.closed).toEqual(["100.90.0.1"]);
    expect(h.started.map((s) => s.host)).toEqual(["100.90.0.1", "100.90.0.9"]);
    expect(h.changes).toEqual([
      "ws://100.90.0.1:8787/v1/mailbox",
      "ws://100.90.0.9:8787/v1/mailbox",
    ]);
  });

  it("rebinds when the port changes", async () => {
    const { h, relay } = harness();
    await relay.reconcile();
    h.port = 9000;
    await relay.reconcile();
    expect(h.started.map((s) => s.port)).toEqual([8787, 9000]);
    expect(h.changes).toHaveLength(2);
  });

  it("does nothing on an unchanged address", async () => {
    const { h, relay } = harness();
    await relay.reconcile();
    await relay.reconcile();
    await relay.reconcile();
    expect(h.started).toHaveLength(1);
    expect(h.changes).toHaveLength(1);
  });

  it("keeps the relay through one missed check and stops only after two in a row", async () => {
    const { h, relay } = harness();
    await relay.reconcile();
    h.ifaces = {};
    expect((await relay.reconcile()).state).toBe("running");
    expect(h.changes).toHaveLength(1);
    // the address comes back: the count resets
    h.ifaces = { utun4: [info("100.90.0.1")] };
    await relay.reconcile();
    h.ifaces = {};
    expect((await relay.reconcile()).state).toBe("running");
    expect((await relay.reconcile()).state).toBe("not-running");
    expect(h.closed).toEqual(["100.90.0.1"]);
    expect(h.changes).toEqual(["ws://100.90.0.1:8787/v1/mailbox", "none"]);
  });

  it("reports port-busy and tries again on the next check", async () => {
    const { h, relay } = harness();
    h.failWith = { code: "EADDRINUSE" };
    expect(await relay.reconcile()).toEqual({ state: "port-busy", ip: "100.90.0.1", port: 8787 });
    expect(relay.current()).toBeUndefined();
    expect(h.changes).toEqual([]);
    h.failWith = undefined;
    expect((await relay.reconcile()).state).toBe("running");
  });

  it("ensure starts and waits for the bind before the mode is tailscale, and the next check stops it", async () => {
    let t = 0;
    const { h, relay } = harness({ now: () => t });
    h.wanted = false;
    expect((await relay.ensure()).state).toBe("running");
    expect(relay.current()).toBeDefined();
    t = 30_000;
    expect((await relay.reconcile()).state).toBe("running");
    t = 61_000;
    expect((await relay.reconcile()).state).toBe("not-running");
    expect(h.closed).toEqual(["100.90.0.1"]);
  });

  it("release() ends ensure()'s window: the relay stops now, not 60 s later", async () => {
    let t = 0;
    const { h, relay } = harness({ now: () => t });
    h.wanted = false;
    expect((await relay.ensure()).state).toBe("running");
    t = 1_000;
    expect((await relay.release()).state).toBe("not-running");
    expect(h.closed).toEqual(["100.90.0.1"]);
    // Nor does a later check inside the old window bring it back.
    expect((await relay.reconcile()).state).toBe("not-running");
    expect(h.started).toHaveLength(1);
    // In tailscale mode release() keeps it.
    h.wanted = true;
    expect((await relay.reconcile()).state).toBe("running");
    expect((await relay.release()).state).toBe("running");
  });

  it("does not wait for the hostname, then fills it in with one more status event", async () => {
    let resolveName: (n: string) => void = () => undefined;
    const { h, relay } = harness({ hostname: () => new Promise((r) => (resolveName = r)) });
    const seen: string[] = [];
    relay.onStatus((s) => seen.push(JSON.stringify(s)));
    const status = await relay.ensure();
    expect(status).toEqual({ state: "running", ip: "100.90.0.1", port: 8787 });
    expect(h.changes).toHaveLength(1);
    resolveName("mac.ts.net");
    await new Promise((r) => setTimeout(r, 0));
    expect(relay.status()).toMatchObject({ hostname: "mac.ts.net" });
    expect(seen).toHaveLength(2);
    expect(h.changes).toHaveLength(1);
  });

  it("does not tell listeners about an unchanged status", async () => {
    const { relay } = harness();
    await relay.reconcile();
    const seen: unknown[] = [];
    relay.onStatus((s) => seen.push(s));
    await relay.reconcile();
    await relay.reconcile();
    expect(seen).toEqual([]);
  });

  it("logs port-busy once, not on every check", async () => {
    const lines: string[] = [];
    const { h, relay } = harness({ log: (l) => lines.push(l) });
    h.failWith = { code: "EADDRINUSE" };
    await relay.reconcile();
    await relay.reconcile();
    await relay.reconcile();
    expect(lines).toHaveLength(1);
  });

  it("close sets not-running and tells listeners; a bind in flight at close does not notify", async () => {
    const { h, relay } = harness();
    await relay.reconcile();
    const seen: string[] = [];
    relay.onStatus((s) => seen.push(s.state));
    await relay.close();
    expect(seen).toEqual(["not-running"]);
    expect(h.changes).toHaveLength(1);

    let release: () => void = () => undefined;
    const slow = harness({
      start: () =>
        new Promise((r) => {
          release = () => r({ url: "ws://x/v1/mailbox", close: async () => undefined });
        }),
    });
    const pending = slow.relay.reconcile();
    const closing = slow.relay.close();
    release();
    await pending;
    await closing;
    expect(slow.h.changes).toEqual([]);
    expect(slow.relay.current()).toBeUndefined();
  });

  it("serialises overlapping checks", async () => {
    const { h, relay } = harness();
    await Promise.all([relay.reconcile(), relay.reconcile(), relay.ensure()]);
    expect(h.started).toHaveLength(1);
  });

  it("polls on the timer and closes cleanly", async () => {
    const ticks: (() => void)[] = [];
    const { h, relay } = harness({
      setInterval: (fn) => ticks.push(fn),
      clearInterval: () => undefined,
    });
    relay.start();
    await relay.reconcile();
    h.ifaces = { utun4: [info("100.90.0.7")] };
    ticks[0]!();
    await relay.reconcile();
    expect(relay.status()).toMatchObject({ ip: "100.90.0.7" });
    await relay.close();
    expect(relay.current()).toBeUndefined();
    expect(h.closed).toContain("100.90.0.7");
  });
});

describe("against the real node relay", () => {
  it("answers EADDRINUSE as port-busy", async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
    const port = (blocker.address() as { port: number }).port;
    try {
      const { relay } = harness({
        port: () => port,
        start: (opts) => startNodeRendezvous({ ...opts, host: "127.0.0.1", iceServers: [] }),
      });
      expect(await relay.reconcile()).toEqual({ state: "port-busy", ip: "100.90.0.1", port });
    } finally {
      await new Promise<void>((r) => blocker.close(() => r()));
    }
  });

  it("serves on the address and port it binds, takes its URL from the relay, and frees the port on close", async () => {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((r) => probe.close(() => r()));
    const { relay } = harness({
      port: () => port,
      // 100.x is not assignable here: the test binds the loopback and checks it is used as given.
      start: (opts) =>
        startNodeRendezvous({
          ...opts,
          host: "127.0.0.1",
          publicHost: `127.0.0.1:${opts.port}`,
          iceServers: [],
        }),
    });
    expect((await relay.reconcile()).state).toBe("running");
    expect(relay.current()).toEqual({ url: `ws://127.0.0.1:${port}${MAILBOX_PATH}` });
    await relay.close();
    expect(relay.status()).toEqual({ state: "not-running" });
    const again = createServer();
    await new Promise<void>((r) => again.listen(port, "127.0.0.1", r));
    await new Promise<void>((r) => again.close(() => r()));
  });
});
