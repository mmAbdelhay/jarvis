import { describe, expect, it, vi } from "vitest";
import type { JarvisConfig } from "../config.js";
import {
  CloudflareRelayError,
  type CloudflareSetupOptions,
  type CloudflareSetupResult,
} from "./cloudflare-relay.js";
import {
  type CloudflareMeta,
  type CollabNetworkSettingsDeps,
  type CollabRelayEvent,
  createCollabNetworkSettings,
  type PendingRelay,
} from "./collab-network-settings.js";
import { type NetworkSettings, resolveHomeRelay } from "./collab-relays.js";
import type { NetworkStatus } from "./collab-service.js";
import type { TailscaleRelayStatus } from "./tailscale-relay.js";

const TOKEN = "cf-secret-token-123";
const CF_URL = "wss://jarvis-relay.alice.workers.dev/v1/mailbox";
const OTHER_URL = "wss://jarvis-relay.alice-jarvis.workers.dev/v1/mailbox";

function harness(
  collab: JarvisConfig["collab"] = undefined,
  over: Partial<CollabNetworkSettingsDeps> = {},
) {
  let section = collab;
  let meta: CloudflareMeta | undefined;
  let pending: PendingRelay | undefined;
  const events: CollabRelayEvent[] = [];
  const setNetworkCalls: NetworkSettings[] = [];
  let tsStatus: TailscaleRelayStatus = { state: "not-running" };
  let sockets: NetworkStatus["sockets"] = [];
  const deps: CollabNetworkSettingsDeps = {
    collab: {
      setNetwork: vi.fn(async (next: NetworkSettings) => {
        setNetworkCalls.push(next);
        return { home: "connecting", sockets: [] } as NetworkStatus;
      }),
      networkStatus: () => ({ home: "ready", url: CF_URL, sockets }) as NetworkStatus,
      selfLogin: () => "alice",
      deviceKey: vi.fn(async () => ({}) as never),
    },
    tailscale: {
      status: () => tsStatus,
      ensure: vi.fn(async () => tsStatus),
      release: vi.fn(async () => tsStatus),
    },
    config: () => section,
    writeConfig: vi.fn(async (update) => {
      section = update({ collab: section } as JarvisConfig).collab;
      return { ok: true as const };
    }),
    startedClientId: undefined,
    defaultClientId: undefined,
    workerSource: async () => "export default {}",
    meta: {
      read: async () => meta,
      write: async (m) => {
        meta = m;
      },
    },
    pending: {
      read: async () => pending,
      write: async (p) => {
        pending = p;
      },
    },
    setup: vi.fn(async (opts: CloudflareSetupOptions) => {
      opts.onProgress?.({ step: "checked-key", state: "done", detail: "Alice" });
      return {
        relayUrl: CF_URL,
        latencyMs: 38,
        turn: "on" as const,
        accountId: "acc1",
        subdomain: "alice",
      };
    }),
    remove: vi.fn(async () => ({ scriptRemoved: true, turnKeysRemoved: 1 })),
    testDeployed: vi.fn(async () => ({ latencyMs: 21 })),
    challengeProbe: vi.fn(async () => ({ ok: true as const, latencyMs: 12 })),
    normalizeUrl: (raw) => {
      const u = new URL(raw.trim());
      if (u.pathname === "/" || u.pathname === "") u.pathname = "/v1/mailbox";
      return u.toString();
    },
    push: (e) => events.push(e),
    now: () => 1000,
    ...over,
  };
  const s = createCollabNetworkSettings(deps);
  return {
    s,
    deps,
    events,
    setNetworkCalls,
    section: () => section,
    meta: () => meta,
    pending: () => pending,
    setTs: (v: TailscaleRelayStatus) => {
      tsStatus = v;
    },
    setSockets: (v: NetworkStatus["sockets"]) => {
      sockets = v;
    },
  };
}

describe("collab network settings: switching the method", () => {
  it("custom: normalizes, writes, then switches the service with all four fields", async () => {
    const h = harness({ tailscalePort: 9000 });
    const r = await h.s.setNetwork({ network: "custom", rendezvousUrl: "wss://relay.example.com" });
    expect(r.ok).toBe(true);
    expect(h.section()).toEqual({
      tailscalePort: 9000,
      network: "custom",
      rendezvousUrl: "wss://relay.example.com/v1/mailbox",
    });
    expect(h.setNetworkCalls).toEqual([
      {
        network: "custom",
        rendezvousUrl: "wss://relay.example.com/v1/mailbox",
        tailscalePort: 9000,
      },
    ]);
    expect(h.events).toContainEqual({ type: "changed" });
  });

  it("custom: an address that is not a relay is refused and nothing is written", async () => {
    const h = harness();
    expect(
      await h.s.setNetwork({ network: "custom", rendezvousUrl: "https://x.example.com/other" }),
    ).toMatchObject({ ok: false, code: "invalid-url" });
    expect(h.deps.writeConfig).not.toHaveBeenCalled();
    expect(h.setNetworkCalls).toEqual([]);
  });

  it("cloudflare without a relay set up is not a switch", async () => {
    const h = harness();
    expect(await h.s.setNetwork({ network: "cloudflare" })).toMatchObject({
      ok: false,
      code: "not-set-up",
    });
    expect(h.deps.writeConfig).not.toHaveBeenCalled();
  });

  it("cloudflare with a stored relay switches back to it", async () => {
    const h = harness({ network: "custom", relayUrl: CF_URL, rendezvousUrl: "wss://r/v1/mailbox" });
    const r = await h.s.setNetwork({ network: "cloudflare" });
    expect(r.ok).toBe(true);
    expect(h.setNetworkCalls[0]).toMatchObject({ network: "cloudflare", relayUrl: CF_URL });
  });

  it("tailscale: waits for the relay to run before writing; not running writes nothing", async () => {
    const h = harness({ network: "custom", rendezvousUrl: "wss://r/v1/mailbox" });
    const r = await h.s.setNetwork({ network: "tailscale" });
    expect(r).toMatchObject({ ok: false, code: "tailscale-not-running" });
    expect(h.deps.writeConfig).not.toHaveBeenCalled();

    h.setTs({ state: "port-busy", ip: "100.64.0.1", port: 8787 });
    expect(await h.s.setNetwork({ network: "tailscale" })).toMatchObject({ code: "port-busy" });

    h.setTs({ state: "running", ip: "100.64.0.1", port: 8787 });
    const ok = await h.s.setNetwork({ network: "tailscale" });
    expect(ok.ok).toBe(true);
    expect(h.deps.tailscale.ensure).toHaveBeenCalled();
    const ensureOrder = vi.mocked(h.deps.tailscale.ensure).mock.invocationCallOrder.at(-1) ?? 0;
    const writeOrder = vi.mocked(h.deps.writeConfig).mock.invocationCallOrder[0] ?? 0;
    expect(ensureOrder).toBeLessThan(writeOrder);
    expect(h.setNetworkCalls.at(-1)).toMatchObject({ network: "tailscale" });
  });

  it("leaving tailscale releases the embedded relay after the switch", async () => {
    const h = harness({ network: "tailscale" });
    await h.s.setNetwork({ network: "custom", rendezvousUrl: "wss://r.example.com/v1/mailbox" });
    expect(h.deps.tailscale.release).toHaveBeenCalledOnce();
    const setOrder = vi.mocked(h.deps.collab.setNetwork).mock.invocationCallOrder[0] ?? 0;
    const reconcileOrder = vi.mocked(h.deps.tailscale.release).mock.invocationCallOrder[0] ?? 0;
    expect(setOrder).toBeGreaterThan(0);
    expect(reconcileOrder).toBeGreaterThan(setOrder);
  });

  it("tailscale: a failed write after ensure() stops the relay it started", async () => {
    const h = harness(
      { network: "custom", rendezvousUrl: "wss://r.example.com/v1/mailbox" },
      { writeConfig: vi.fn(async () => ({ ok: false as const, detail: "x" })) },
    );
    h.setTs({ state: "running", ip: "100.64.0.1", port: 8787 });
    expect(await h.s.setNetwork({ network: "tailscale" })).toMatchObject({ code: "write-failed" });
    expect(h.deps.tailscale.release).toHaveBeenCalledOnce();
    expect(h.setNetworkCalls).toEqual([]);
  });

  it("tailscale not running: ensure()'s window is released, so the relay cannot start later", async () => {
    const h = harness({ network: "custom", rendezvousUrl: "wss://r.example.com/v1/mailbox" });
    expect(await h.s.setNetwork({ network: "tailscale" })).toMatchObject({
      code: "tailscale-not-running",
    });
    expect(h.deps.tailscale.release).toHaveBeenCalledOnce();
    // Already in tailscale mode ("Check again"): the relay is wanted anyway, nothing released.
    const t = harness({ network: "tailscale" });
    await t.s.setNetwork({ network: "tailscale" });
    expect(t.deps.tailscale.release).not.toHaveBeenCalled();
  });

  it("a failed write does not switch the service", async () => {
    const h = harness(undefined, { writeConfig: vi.fn(async () => ({ ok: false, detail: "x" })) });
    expect(
      await h.s.setNetwork({ network: "custom", rendezvousUrl: "wss://r.example.com" }),
    ).toMatchObject({ ok: false, code: "write-failed" });
    expect(h.setNetworkCalls).toEqual([]);
  });
});

describe("collab network settings: Cloudflare", () => {
  it("setup hands the key straight to the service, stores display facts, then switches", async () => {
    const h = harness({ network: "custom", rendezvousUrl: "wss://r/v1/mailbox" });
    const r = await h.s.cloudflareSetup({ token: TOKEN });
    expect(r.ok).toBe(true);
    const opts = vi.mocked(h.deps.setup).mock.calls[0]?.[0];
    expect(opts?.token).toBe(TOKEN);
    expect(opts?.login).toBe("alice");
    expect(h.section()).toMatchObject({ network: "cloudflare", relayUrl: CF_URL });
    expect(h.setNetworkCalls.at(-1)).toMatchObject({ network: "cloudflare", relayUrl: CF_URL });
    expect(h.meta()).toEqual({
      relayUrl: CF_URL,
      accountId: "acc1",
      setupAt: 1000,
      latencyMs: 38,
      turn: "on",
    });
    expect(r.ok && r.info.cloudflare?.latencyMs).toBe(38);
    expect(h.events).toContainEqual({
      type: "setup",
      progress: { step: "checked-key", state: "done", detail: "Alice" },
    });
    // The key is in no event, no result and no stored fact.
    expect(JSON.stringify([h.events, r, h.meta(), h.section()])).not.toContain(TOKEN);
  });

  it("a Cloudflare failure comes back structured, scrubbed, and nothing is written", async () => {
    const h = harness(undefined, {
      setup: vi.fn(async () => {
        throw new CloudflareRelayError("deployed", "no-permission", "msg", {
          detail: "10000: denied",
          partial: { scriptUploaded: false },
        });
      }),
    });
    const r = await h.s.cloudflareSetup({ token: TOKEN });
    expect(r).toEqual({
      ok: false,
      code: "no-permission",
      step: "deployed",
      detail: "10000: denied",
      partial: { scriptUploaded: false },
    });
    expect(h.deps.writeConfig).not.toHaveBeenCalled();
  });

  it("an unexpected error never carries its text (it may hold the key)", async () => {
    const h = harness(undefined, {
      setup: vi.fn(async () => {
        throw new Error(`boom ${TOKEN}`);
      }),
    });
    const r = await h.s.cloudflareSetup({ token: TOKEN });
    expect(r).toEqual({ ok: false, code: "unknown" });
  });

  it("the relay refusing our sign-in at the test step has its own code, not Cloudflare's text", async () => {
    const h = harness(undefined, {
      setup: vi.fn(async () => {
        throw new CloudflareRelayError("tested", "unreachable", "msg", {
          detail: "auth-refused",
          partial: { scriptUploaded: true, relayUrl: CF_URL },
        });
      }),
    });
    expect(await h.s.cloudflareSetup({ token: TOKEN })).toEqual({
      ok: false,
      code: "relay-refused",
      step: "tested",
      partial: { scriptUploaded: true, relayUrl: CF_URL },
    });
    expect(h.deps.writeConfig).not.toHaveBeenCalled();
  });

  it("a failed connection test keeps the deployed relay's address and account as pending", async () => {
    const h = harness(
      { network: "custom", rendezvousUrl: "wss://r/v1/mailbox" },
      {
        setup: vi.fn(async () => {
          throw new CloudflareRelayError("tested", "dns-not-ready", "msg", {
            partial: {
              scriptUploaded: true,
              relayUrl: CF_URL,
              accountId: "acc1",
              turn: { off: "no-permission" },
            },
          });
        }),
      },
    );
    const r = await h.s.cloudflareSetup({ token: TOKEN });
    expect(r).toMatchObject({ ok: false, code: "dns-not-ready", step: "tested" });
    expect(h.deps.writeConfig).not.toHaveBeenCalled();
    expect(h.pending()).toEqual({
      relayUrl: CF_URL,
      accountId: "acc1",
      setupAt: 1000,
      turn: { off: "no-permission" },
    });
    expect(h.meta()).toBeUndefined();
    const info = await h.s.info();
    expect(info.cloudflare).toBeUndefined();
    expect(info.cloudflarePending).toEqual({ relayUrl: CF_URL });
    expect(JSON.stringify(h.pending())).not.toContain(TOKEN);
  });

  it("a failed test of a new relay leaves the relay in use and its meta alone", async () => {
    const h = harness(
      { network: "cloudflare", relayUrl: CF_URL },
      {
        setup: vi.fn(async () => {
          throw new CloudflareRelayError("tested", "unreachable", "msg", {
            detail: "no answer: timeout",
            partial: { scriptUploaded: true, relayUrl: OTHER_URL, accountId: "acc2", turn: "on" },
          });
        }),
      },
    );
    const inUse: CloudflareMeta = { relayUrl: CF_URL, accountId: "acc1", setupAt: 5, turn: "on" };
    await h.deps.meta.write(inUse);
    await h.s.cloudflareSetup({ token: TOKEN });
    expect(h.meta()).toEqual(inUse);
    expect(h.section()).toEqual({ network: "cloudflare", relayUrl: CF_URL });
    expect(h.pending()).toMatchObject({ relayUrl: OTHER_URL, accountId: "acc2" });
    const info = await h.s.info();
    expect(info.cloudflare).toEqual(inUse);
    expect(info.cloudflarePending).toEqual({ relayUrl: OTHER_URL });
    // Removal still targets the relay in use (A's account) and keeps the other account's pending.
    expect((await h.s.cloudflareRemove({ token: TOKEN })).ok).toBe(true);
    expect(vi.mocked(h.deps.remove).mock.calls[0]?.[0].accountId).toBe("acc1");
    expect(h.pending()).toMatchObject({ relayUrl: OTHER_URL });
  });

  it("Try again adopts the pending relay over the one in use, then forgets it as pending", async () => {
    const h = harness({ network: "cloudflare", relayUrl: CF_URL });
    await h.deps.meta.write({ relayUrl: CF_URL, accountId: "acc1", setupAt: 5, turn: "on" });
    await h.deps.pending.write({ relayUrl: OTHER_URL, accountId: "acc2", setupAt: 9, turn: "on" });
    expect((await h.s.cloudflareRetest()).ok).toBe(true);
    expect(vi.mocked(h.deps.testDeployed).mock.calls[0]?.[0]).toBe(OTHER_URL);
    expect(h.section()).toMatchObject({ relayUrl: OTHER_URL });
    expect(h.meta()).toMatchObject({ relayUrl: OTHER_URL, accountId: "acc2", latencyMs: 21 });
    expect(h.pending()).toBeUndefined();
  });

  it("Try again re-runs only the test, with no key, then writes the relay and switches", async () => {
    const h = harness({ network: "custom", rendezvousUrl: "wss://r/v1/mailbox" });
    await h.deps.pending.write({ relayUrl: CF_URL, accountId: "acc1", setupAt: 500, turn: "on" });
    const r = await h.s.cloudflareRetest();
    expect(r.ok).toBe(true);
    expect(h.deps.setup).not.toHaveBeenCalled();
    const call = vi.mocked(h.deps.testDeployed).mock.calls[0];
    expect(call?.[0]).toBe(CF_URL);
    expect(call?.[2].partial).toMatchObject({ relayUrl: CF_URL, accountId: "acc1" });
    expect(h.section()).toMatchObject({ network: "cloudflare", relayUrl: CF_URL });
    expect(h.setNetworkCalls.at(-1)).toMatchObject({ network: "cloudflare", relayUrl: CF_URL });
    expect(h.meta()).toEqual({
      relayUrl: CF_URL,
      accountId: "acc1",
      setupAt: 500,
      latencyMs: 21,
      turn: "on",
    });
    expect(r.ok && r.info.cloudflare?.latencyMs).toBe(21);
    expect(h.pending()).toBeUndefined();
    expect(h.events).toContainEqual({
      type: "setup",
      progress: { step: "tested", state: "working" },
    });
    expect(h.events).toContainEqual({
      type: "setup",
      progress: { step: "tested", state: "done", detail: "21 ms" },
    });
  });

  it("Try again that fails again writes nothing and keeps the relay for the next try", async () => {
    const h = harness(
      { network: "custom", rendezvousUrl: "wss://r/v1/mailbox" },
      {
        testDeployed: vi.fn(async (_u, _k, opts) => {
          throw new CloudflareRelayError("tested", "dns-not-ready", "msg", {
            ...(opts.partial === undefined ? {} : { partial: opts.partial }),
          });
        }),
      },
    );
    await h.deps.pending.write({ relayUrl: CF_URL, setupAt: 500, turn: "on" });
    const r = await h.s.cloudflareRetest();
    expect(r).toMatchObject({
      ok: false,
      code: "dns-not-ready",
      step: "tested",
      partial: { relayUrl: CF_URL },
    });
    expect(h.deps.writeConfig).not.toHaveBeenCalled();
    expect(h.pending()).toMatchObject({ relayUrl: CF_URL });
    expect(h.meta()).toBeUndefined();
    expect((await h.s.info()).running).toBeUndefined();
  });

  it("Try again while a setup runs is busy, and a setup cannot start during a re-test", async () => {
    let release: (v: { latencyMs: number }) => void = () => undefined;
    const h = harness(undefined, {
      testDeployed: vi.fn(
        () =>
          new Promise<{ latencyMs: number }>((r) => {
            release = r;
          }),
      ),
    });
    await h.deps.pending.write({ relayUrl: CF_URL, setupAt: 500, turn: "on" });
    const retest = h.s.cloudflareRetest();
    expect(await h.s.cloudflareSetup({ token: TOKEN })).toEqual({ ok: false, code: "busy" });
    expect(await h.s.cloudflareRetest()).toEqual({ ok: false, code: "busy" });
    await vi.waitFor(() => expect(h.deps.testDeployed).toHaveBeenCalled());
    release({ latencyMs: 3 });
    expect((await retest).ok).toBe(true);
    expect(h.deps.setup).not.toHaveBeenCalled();
  });

  it("Try again with nothing pending re-tests only the relay in use", async () => {
    const h = harness({ network: "cloudflare", relayUrl: CF_URL });
    await h.deps.meta.write({ relayUrl: CF_URL, accountId: "acc1", setupAt: 5, turn: "on" });
    expect((await h.s.cloudflareRetest()).ok).toBe(true);
    expect(vi.mocked(h.deps.testDeployed).mock.calls[0]?.[0]).toBe(CF_URL);
    expect(h.meta()).toMatchObject({ relayUrl: CF_URL, setupAt: 5, latencyMs: 21 });
  });

  it("Try again with no deployed relay is not set up", async () => {
    const h = harness();
    expect(await h.s.cloudflareRetest()).toEqual({ ok: false, code: "not-set-up" });
    expect(h.deps.testDeployed).not.toHaveBeenCalled();
  });

  it("a key that sees no account vs one that cannot see the chosen account", async () => {
    const none = harness(undefined, {
      setup: vi.fn(async () => {
        throw new CloudflareRelayError("checked-key", "no-account", "msg");
      }),
    });
    expect(await none.s.cloudflareSetup({ token: TOKEN })).toMatchObject({ code: "no-account" });
    const accounts = [{ id: "acc2", name: "Other" }];
    const other = harness(undefined, {
      setup: vi.fn(async () => {
        throw new CloudflareRelayError("checked-key", "no-account", "msg", { accounts });
      }),
    });
    expect(await other.s.cloudflareSetup({ token: TOKEN, accountId: "acc1" })).toMatchObject({
      code: "wrong-account",
      step: "checked-key",
    });
  });

  it("removal with a key that cannot see the relay's account keeps the relay", async () => {
    const h = harness(
      { network: "cloudflare", relayUrl: CF_URL },
      {
        remove: vi.fn(async () => {
          throw new CloudflareRelayError("checked-key", "no-account", "x");
        }),
      },
    );
    await h.deps.meta.write({ relayUrl: CF_URL, accountId: "acc9", setupAt: 1, turn: "on" });
    expect(await h.s.cloudflareRemove({ token: TOKEN })).toMatchObject({
      ok: false,
      code: "wrong-account",
      step: "checked-key",
    });
    expect(h.section()).toEqual({ network: "cloudflare", relayUrl: CF_URL });
    expect(h.meta()).toMatchObject({ accountId: "acc9" });
  });

  it("a pasted key is trimmed before it reaches the service", async () => {
    const h = harness();
    await h.s.cloudflareSetup({ token: `  ${TOKEN}\n` });
    expect(vi.mocked(h.deps.setup).mock.calls[0]?.[0].token).toBe(TOKEN);
    expect(await h.s.cloudflareSetup({ token: "   " })).toMatchObject({ code: "bad-key" });
  });

  it("signed out: refused before anything runs", async () => {
    const h = harness();
    h.deps.collab.selfLogin = () => undefined;
    expect(await h.s.cloudflareSetup({ token: TOKEN })).toEqual({ ok: false, code: "signed-out" });
    expect(h.deps.setup).not.toHaveBeenCalled();
  });

  it("an empty key is refused", async () => {
    const h = harness();
    expect(await h.s.cloudflareSetup({ token: "" })).toMatchObject({ code: "bad-key" });
  });

  it("several accounts: asks the page, and the answer reaches the service", async () => {
    const h = harness(undefined, {
      setup: vi.fn(async (opts: CloudflareSetupOptions) => {
        const id = await opts.chooseAccount?.([
          { id: "a", name: "A" },
          { id: "b", name: "B" },
        ]);
        expect(id).toBe("b");
        return {
          relayUrl: CF_URL,
          latencyMs: 1,
          turn: "on" as const,
          accountId: "b",
          subdomain: "s",
        };
      }),
    });
    const run = h.s.cloudflareSetup({ token: TOKEN });
    await vi.waitFor(() => expect(h.events.some((e) => e.type === "choose-account")).toBe(true));
    h.s.cloudflareChooseAccount({ accountId: "b" });
    expect((await run).ok).toBe(true);
  });

  it("one run at a time", async () => {
    let release: () => void = () => undefined;
    const h = harness(undefined, {
      setup: vi.fn(
        () =>
          new Promise<CloudflareSetupResult>((resolve) => {
            release = () =>
              resolve({
                relayUrl: CF_URL,
                latencyMs: 1,
                turn: "on",
                accountId: "a",
                subdomain: "s",
              });
          }),
      ),
    });
    const first = h.s.cloudflareSetup({ token: TOKEN });
    await vi.waitFor(() => expect(h.deps.setup).toHaveBeenCalled());
    expect(await h.s.cloudflareSetup({ token: TOKEN })).toEqual({ ok: false, code: "busy" });
    expect(await h.s.setNetwork({ network: "custom", rendezvousUrl: "wss://r.x" })).toEqual({
      ok: false,
      code: "busy",
    });
    expect((await h.s.info()).running).toBe("setup");
    release();
    expect((await first).ok).toBe(true);
  });

  it("a setup result that is not a relay URL is never written", async () => {
    const h = harness(undefined, {
      setup: vi.fn(async () => ({
        relayUrl: "https://not-a-relay.example.com/x",
        latencyMs: 1,
        turn: "on" as const,
        accountId: "a",
        subdomain: "s",
      })),
    });
    expect(await h.s.cloudflareSetup({ token: TOKEN })).toMatchObject({
      ok: false,
      code: "invalid-url",
    });
    expect(h.deps.writeConfig).not.toHaveBeenCalled();
    expect(h.meta()).toBeUndefined();
  });

  it("display facts are written only after jarvis.yaml took the relay", async () => {
    const h = harness(undefined, {
      writeConfig: vi.fn(async () => ({ ok: false as const, detail: "x" })),
    });
    expect(await h.s.cloudflareSetup({ token: TOKEN })).toMatchObject({ code: "write-failed" });
    expect(h.meta()).toBeUndefined();
  });

  it("removal leaves no home relay, even with an old custom address in the file", async () => {
    const h = harness({ network: "custom", rendezvousUrl: "wss://old.example.com/v1/mailbox" });
    expect((await h.s.cloudflareSetup({ token: TOKEN })).ok).toBe(true);
    expect((await h.s.cloudflareRemove({ token: TOKEN })).ok).toBe(true);
    const settings = h.setNetworkCalls.at(-1);
    expect(settings).toMatchObject({ network: "cloudflare" });
    expect(resolveHomeRelay(settings).url).toBeUndefined();
    expect(resolveHomeRelay(settings).issue).toBe("not-set");
  });

  it("TURN refused: stored as off with the reason", async () => {
    const h = harness(undefined, {
      setup: vi.fn(async () => ({
        relayUrl: CF_URL,
        latencyMs: 5,
        turn: { off: "no-permission" as const, detail: "403" },
        accountId: "a",
        subdomain: "s",
      })),
    });
    const r = await h.s.cloudflareSetup({ token: TOKEN });
    expect(r.ok && r.info.cloudflare?.turn).toEqual({ off: "no-permission" });
  });

  it("a re-run on a relay we hold a socket on tests without signing in", async () => {
    const auth = vi.fn(async () => ({ latencyMs: 1 }));
    const h = harness(
      { network: "cloudflare", relayUrl: CF_URL },
      {
        authProbe: auth,
        setup: vi.fn(async (opts: CloudflareSetupOptions) => {
          const { latencyMs } = await (opts.probe as NonNullable<CloudflareSetupOptions["probe"]>)(
            CF_URL,
            {} as never,
          );
          return {
            relayUrl: CF_URL,
            latencyMs,
            turn: "on" as const,
            accountId: "a",
            subdomain: "s",
          };
        }),
      },
    );
    h.setSockets([{ url: CF_URL, role: "home", state: "ready" }] as NetworkStatus["sockets"]);
    const r = await h.s.cloudflareSetup({ token: TOKEN });
    expect(r.ok && r.info.cloudflare?.latencyMs).toBe(12);
    expect(auth).not.toHaveBeenCalled();
    expect(h.deps.challengeProbe).toHaveBeenCalled();
  });

  it("a new relay is tested by signing in", async () => {
    const auth = vi.fn(async () => ({ latencyMs: 7 }));
    const h = harness(undefined, {
      authProbe: auth,
      setup: vi.fn(async (opts: CloudflareSetupOptions) => {
        const { latencyMs } = await (opts.probe as NonNullable<CloudflareSetupOptions["probe"]>)(
          CF_URL,
          {} as never,
        );
        return { relayUrl: CF_URL, latencyMs, turn: "on" as const, accountId: "a", subdomain: "s" };
      }),
    });
    await h.s.cloudflareSetup({ token: TOKEN });
    expect(auth).toHaveBeenCalledOnce();
  });

  it("removal clears the relay and the method, with the stored account", async () => {
    const h = harness({ network: "cloudflare", relayUrl: CF_URL, githubClientId: "Iv1.x" });
    await h.deps.meta.write({ relayUrl: CF_URL, accountId: "acc9", setupAt: 1, turn: "on" });
    const r = await h.s.cloudflareRemove({ token: TOKEN });
    expect(r.ok).toBe(true);
    expect(vi.mocked(h.deps.remove).mock.calls[0]?.[0]).toMatchObject({
      token: TOKEN,
      accountId: "acc9",
    });
    expect(h.section()).toEqual({ githubClientId: "Iv1.x", network: "cloudflare" });
    expect(h.meta()).toBeUndefined();
    expect(h.setNetworkCalls.at(-1)).toEqual({ network: "cloudflare" });
  });

  it("a failed removal keeps the relay", async () => {
    const h = harness(
      { network: "cloudflare", relayUrl: CF_URL },
      {
        remove: vi.fn(async () => {
          throw new CloudflareRelayError("removed", "remove-failed", "x");
        }),
      },
    );
    expect(await h.s.cloudflareRemove({ token: TOKEN })).toMatchObject({
      ok: false,
      code: "remove-failed",
    });
    expect(h.section()).toEqual({ network: "cloudflare", relayUrl: CF_URL });
  });
});

describe("collab network settings: tests, GitHub app, guard", () => {
  it("Test on the home relay never signs in", async () => {
    const h = harness({ network: "cloudflare", relayUrl: CF_URL });
    await h.deps.meta.write({ relayUrl: CF_URL, setupAt: 1, turn: "on" });
    expect(await h.s.testRelay({})).toEqual({ ok: true, latencyMs: 12 });
    expect(h.deps.challengeProbe).toHaveBeenCalledWith(CF_URL, expect.anything());
    expect(h.meta()?.latencyMs).toBe(12);
  });

  it("Test of a typed address validates it first", async () => {
    const h = harness();
    expect(await h.s.testRelay({ url: "https://x/y" })).toEqual({
      ok: false,
      reason: "invalid-url",
    });
    expect(await h.s.testRelay({ url: "wss://relay.example.com" })).toEqual({
      ok: true,
      latencyMs: 12,
    });
  });

  it("GitHub app: a valid id is written and asks for a restart; clearing removes it", async () => {
    const h = harness();
    const r = await h.s.setGithubClientId({ clientId: " Ov23liABC " });
    expect(r.ok && r.info.githubApp).toEqual({
      custom: "Ov23liABC",
      builtIn: false,
      restartNeeded: true,
    });
    expect(h.setNetworkCalls).toEqual([]);
    const cleared = await h.s.setGithubClientId({ clientId: null });
    expect(cleared.ok && cleared.info.githubApp.restartNeeded).toBe(false);
    expect(h.section()).toBeUndefined();
    expect(await h.s.setGithubClientId({ clientId: "bad id!" })).toMatchObject({
      code: "invalid-client-id",
    });
  });

  it("guard toggle writes and clears the opt-in", async () => {
    const h = harness();
    const on = await h.s.setAllowGuard({ on: true });
    expect(on.ok && on.info.allowGuard).toBe(true);
    expect(h.section()).toEqual({ allowGuardInDefaultClaudeDir: true });
    await h.s.setAllowGuard({ on: false });
    expect(h.section()).toBeUndefined();
  });

  it("info names the permission to add by hand and the token page", async () => {
    const h = harness();
    const info = await h.s.info();
    expect(info.token.addByHand).toEqual(["Realtime: Edit"]);
    expect(info.token.url).toContain("dash.cloudflare.com");
  });
});
