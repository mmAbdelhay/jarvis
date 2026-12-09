import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeEnvelopeBody,
  envelopeSigningInput,
  formatEnvelope,
  parseEnvelope,
} from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RTCPeerConnection } from "werift";
import { type DeviceKey, loadOrCreateDeviceKey } from "./device-key.js";
import { createPeerLinks, nodeIceServers, type PeerLink, type PeerLinks } from "./peer-link.js";
import { createRendezvousClient, type RendezvousClient } from "./rendezvous-client.js";

// Tests only: see rendezvous-client.test.ts for why the relay import is computed.
type Relay = { url: string; close(): Promise<void> };
type StartRelay = (o: { host: string; port: number; iceServers: unknown[] }) => Promise<Relay>;
const specifier = "@jarvis/rendezvous/node";
const startRelay = async (): Promise<Relay> => {
  const mod = (await import(/* @vite-ignore */ specifier)) as { startNodeRendezvous: StartRelay };
  return mod.startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
};

const until = async (cond: () => boolean, ms = 8000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const waitReady = (c: RendezvousClient): Promise<void> =>
  c.state().state === "ready"
    ? Promise.resolve()
    : new Promise((resolve) => {
        c.onState((s) => s === "ready" && resolve());
      });

type Rewrite = (envText: string, from: string) => string[];
/** A malicious relay: rewrites or multiplies what the receiver is delivered. */
const tamperDeliver = (inner: RendezvousClient, rewrite: Rewrite): RendezvousClient => ({
  ...inner,
  send: (to, t) => inner.send(to, t),
  onDeliver: (cb) =>
    inner.onDeliver((t, f) => {
      for (const x of rewrite(t, f)) cb(x, f);
    }),
  onState: (cb) => inner.onState(cb),
  iceServers: () => inner.iceServers(),
  state: () => inner.state(),
  close: () => inner.close(),
});

/** Records what a client sends and delivers, and lets a test inject deliveries. */
const spy = (inner: RendezvousClient) => {
  const sent: string[] = [];
  const cbs: ((t: string, f: string) => void)[] = [];
  inner.onDeliver((t, f) => {
    for (const cb of cbs) cb(t, f);
  });
  const client: RendezvousClient = {
    ...inner,
    send: (to, t) => {
      sent.push(t);
      return inner.send(to, t);
    },
    onDeliver: (cb) => {
      cbs.push(cb);
      return () => {};
    },
  };
  return {
    client,
    sent,
    deliver: (t: string, from: string) => {
      for (const cb of cbs) cb(t, from);
    },
  };
};
const signedEnv = (
  key: DeviceKey,
  login: string,
  to: string,
  kind: "ice" | "bye" | "offer",
  body: Record<string, unknown>,
): string => {
  const env = {
    v: 1 as const,
    kind,
    from: { login, fp: key.fp, mbox: key.mbox },
    to,
    id: Math.random().toString(36).slice(2).padEnd(22, "x").slice(0, 22),
    ts: Date.now(),
    body,
  };
  const b64 = encodeEnvelopeBody(env);
  return formatEnvelope(b64, key.sign(envelopeSigningInput(b64)));
};
const kindsOf = (texts: string[]): string[] => texts.map((t) => parseEnvelope(t)?.env.kind ?? "?");

describe("peer links", () => {
  let dir: string;
  let relay: Relay;
  let a: DeviceKey;
  let b: DeviceKey;
  let evil: DeviceKey;
  const clients: RendezvousClient[] = [];
  const peers: PeerLinks[] = [];

  const mkClient = (key: DeviceKey): RendezvousClient => {
    const c = createRendezvousClient({ url: relay.url, key });
    clients.push(c);
    return c;
  };

  type Opts = {
    key: DeviceKey;
    login: string;
    other?: { key: DeviceKey; login: string };
    /** Keys the resolver reports for the other side (defaults to its real key). */
    otherKeys?: string[];
    stranger?: boolean;
    wrap?: (c: RendezvousClient) => RendezvousClient;
    now?: () => number;
    timeout?: number;
    strangerKeys?: string[];
    maxMessageBytes?: number;
    resolverCalls?: string[];
    resolver?: (login: string) => Promise<string[]>;
    login2?: string;
    /** Nonce this side presents when it dials (default "testnonce"). */
    nonce?: string;
    strangerOfferAllowed?: (nonce: string, login: string) => boolean;
    log?: (line: string) => void;
  };
  const mkPeer = async (o: Opts): Promise<PeerLinks> => {
    const base = mkClient(o.key);
    await waitReady(base);
    const rv = o.wrap ? o.wrap(base) : base;
    const other = o.other;
    const p = createPeerLinks({
      key: o.key,
      self: () => ({ login: o.login }),
      rendezvous: rv,
      resolveContact: (mbox) =>
        other && !o.stranger && mbox === other.key.mbox
          ? {
              login: other.login,
              fp: other.key.fp,
              publicSshKeys: async () => o.otherKeys ?? [other.key.publicSsh],
              nonce: o.nonce ?? "testnonce",
            }
          : undefined,
      strangerOfferAllowed: o.strangerOfferAllowed ?? ((n) => n === "testnonce"),
      ...(o.log ? { log: o.log } : {}),
      resolveStranger: async (login) => {
        o.resolverCalls?.push(login);
        if (o.resolver) return o.resolver(login);
        return o.strangerKeys ?? [];
      },
      now: o.now ?? Date.now,
      connectTimeoutMs: o.timeout ?? 8000,
      maxMessageBytes: o.maxMessageBytes,
      // Same-host peers cannot reliably reach each other through LAN addresses.
      rtcConfig: { iceUseIpv6: false, iceInterfaceAddresses: { udp4: "127.0.0.1" } },
    });
    peers.push(p);
    return p;
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "peer-link-"));
    a = await loadOrCreateDeviceKey(join(dir, "a"));
    b = await loadOrCreateDeviceKey(join(dir, "b"));
    evil = await loadOrCreateDeviceKey(join(dir, "e"));
    relay = await startRelay();
  });
  afterEach(async () => {
    for (const p of peers.splice(0)) p.closeAll();
    for (const c of clients.splice(0)) c.close();
    await relay.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const echoPair = async (
    ao: Partial<Opts> = {},
    bo: Partial<Opts> = {},
  ): Promise<{ pa: PeerLinks; pb: PeerLinks; incoming: PeerLink[] }> => {
    const pa = await mkPeer({ key: a, login: "alice", other: { key: b, login: "bob" }, ...ao });
    const pb = await mkPeer({ key: b, login: "bob", other: { key: a, login: "alice" }, ...bo });
    const incoming: PeerLink[] = [];
    pb.onIncoming((l) => incoming.push(l));
    return { pa, pb, incoming };
  };

  it("connects and echoes on ctl in both directions", async () => {
    const { pa, incoming } = await echoPair();
    const link = await pa.connect(b.mbox);
    expect(link.remote).toEqual({ login: "bob", fp: b.fp, mbox: b.mbox });
    await until(() => incoming.length === 1);
    const inc = incoming[0]!;
    expect(inc.remote.stranger).toBeUndefined();
    expect(inc.remote.login).toBe("alice");

    const gotB: string[] = [];
    const gotA: string[] = [];
    inc.channel("ctl").onMessage((t) => {
      gotB.push(t);
      inc.channel("ctl").send(`echo:${t}`);
    });
    link.channel("ctl").onMessage((t) => gotA.push(t));
    link.channel("ctl").send("hello");
    await until(() => gotA.length === 1);
    expect(gotB).toEqual(["hello"]);
    expect(gotA).toEqual(["echo:hello"]);
    // connect() on an open link returns the same link
    expect(await pa.connect(b.mbox)).toBe(link);
  }, 20000);

  it("closes the link on an oversized inbound message", async () => {
    const { pa, incoming } = await echoPair({}, { maxMessageBytes: 1000 });
    const link = await pa.connect(b.mbox);
    await until(() => incoming.length === 1);
    let closed = false;
    incoming[0]!.onClose(() => (closed = true));
    link.channel("ctl").send("x".repeat(2000));
    await until(() => closed);
  }, 20000);

  describe("tampered signaling never connects", () => {
    const rewriteOffer =
      (mut: (body: Record<string, unknown>) => void, resign: DeviceKey | undefined): Rewrite =>
      (text) => {
        const p = parseEnvelope(text);
        if (p?.env.kind !== "offer") return [text];
        const env = structuredClone(p.env);
        mut(env.body);
        const b64 = encodeEnvelopeBody(env);
        const sig = resign ? resign.sign(envelopeSigningInput(b64)) : p.sig;
        return [formatEnvelope(b64, sig)];
      };
    const FAKE = `sha-256 ${Array.from({ length: 32 }, () => "AB").join(":")}`;
    const swapFp = (sdp: string): string =>
      sdp.replace(/^a=fingerprint:.*$/gim, `a=fingerprint:${FAKE}`);

    const expectNoLink = async (wrap: (c: RendezvousClient) => RendezvousClient): Promise<void> => {
      const { pa, incoming } = await echoPair({ timeout: 2500 }, { wrap, timeout: 2500 });
      await expect(pa.connect(b.mbox)).rejects.toThrow("connect-timeout");
      expect(incoming).toHaveLength(0);
    };

    it("signed offer whose sdp fingerprint disagrees with the signed dtls", async () => {
      // The test re-signs with a's key (a relay cannot) to isolate the dtls-vs-sdp check.
      await expectNoLink((c) =>
        tamperDeliver(
          c,
          rewriteOffer((body) => (body.sdp = swapFp(body.sdp as string)), a),
        ),
      );
    }, 20000);

    it("a second, mismatched a=fingerprint line is rejected", async () => {
      await expectNoLink((c) =>
        tamperDeliver(
          c,
          rewriteOffer((body) => {
            body.sdp = `${body.sdp as string}\r\na=fingerprint:${FAKE}\r\n`;
          }, a),
        ),
      );
    }, 20000);

    it("a malformed a=fingerprint line is rejected even next to a correct one", async () => {
      // If the malformed line were ignored, the remaining (genuine) fingerprint would match.
      await expectNoLink((c) =>
        tamperDeliver(
          c,
          rewriteOffer((body) => {
            body.sdp = `${body.sdp as string}\r\na=fingerprint:sha-256 not-hex-at-all\r\n`;
          }, a),
        ),
      );
    }, 20000);

    it("sdp and dtls both rewritten without a valid signature", async () => {
      await expectNoLink((c) =>
        tamperDeliver(
          c,
          rewriteOffer((body) => {
            body.sdp = swapFp(body.sdp as string);
            body.dtls = FAKE;
          }, undefined),
        ),
      );
    }, 20000);

    it("a signing peer that lies about its fingerprint fails the DTLS handshake", async () => {
      // Consistent sdp+dtls, validly signed, but the cert does not match: werift's own check.
      const { pa, incoming } = await echoPair(
        { timeout: 4000 },
        {
          timeout: 4000,
          wrap: (c) =>
            tamperDeliver(
              c,
              rewriteOffer((body) => {
                body.sdp = swapFp(body.sdp as string);
                body.dtls = FAKE;
              }, a),
            ),
        },
      );
      await expect(pa.connect(b.mbox)).rejects.toThrow();
      expect(incoming).toHaveLength(0);
    }, 20000);
  });

  it("drops an envelope signed by a key not listed for the login", async () => {
    const lines: string[] = [];
    const { pa, incoming } = await echoPair(
      { timeout: 1500 },
      { timeout: 1500, otherKeys: [evil.publicSsh], log: (l) => lines.push(l) },
    );
    await expect(pa.connect(b.mbox)).rejects.toThrow("connect-timeout");
    expect(incoming).toHaveLength(0);
    // Logged once (rate limited), naming the login but no key material.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/alice.*not the one on record/);
  }, 20000);

  it("drops a stale ts", async () => {
    const lines: string[] = [];
    const { pa, incoming } = await echoPair(
      { timeout: 1500, now: () => Date.now() - 300_000 },
      {
        timeout: 1500,
        log: (l) => lines.push(l),
      },
    );
    await expect(pa.connect(b.mbox)).rejects.toThrow("connect-timeout");
    expect(incoming).toHaveLength(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("clock skew");
  }, 20000);

  it("drops a duplicate id (replayed delivery)", async () => {
    let bSpy: ReturnType<typeof spy> | undefined;
    const { pa, incoming } = await echoPair(
      {},
      {
        wrap: (c) => {
          bSpy = spy(tamperDeliver(c, (t) => [t, t]));
          return bSpy.client;
        },
      },
    );
    const link = await pa.connect(b.mbox);
    await until(() => incoming.length === 1);
    await sleep(500);
    expect(incoming).toHaveLength(1);
    expect(kindsOf(bSpy!.sent).filter((k) => k === "answer")).toHaveLength(1);
    expect(link.remote.mbox).toBe(b.mbox);
  }, 20000);

  it("a stranger offer reaches onIncoming flagged stranger", async () => {
    const pa = await mkPeer({ key: a, login: "alice", other: { key: b, login: "bob" } });
    const pb = await mkPeer({
      key: b,
      login: "bob",
      stranger: true,
      other: { key: a, login: "alice" },
      strangerKeys: [a.publicSsh],
    });
    const incoming: PeerLink[] = [];
    pb.onIncoming((l) => incoming.push(l));
    await pa.connect(b.mbox);
    await until(() => incoming.length === 1);
    expect(incoming[0]!.remote).toEqual({
      login: "alice",
      fp: a.fp,
      mbox: a.mbox,
      stranger: true,
    });
  }, 20000);

  it("promote clears the stranger flag so the link carries other channels", async () => {
    const pa = await mkPeer({ key: a, login: "alice", other: { key: b, login: "bob" } });
    const pb = await mkPeer({
      key: b,
      login: "bob",
      stranger: true,
      other: { key: a, login: "alice" },
      strangerKeys: [a.publicSsh],
    });
    const incoming: PeerLink[] = [];
    pb.onIncoming((l) => incoming.push(l));
    const la = await pa.connect(b.mbox);
    await until(() => incoming.length === 1);
    const lb = incoming[0]!;
    expect(() => lb.channel("x")).toThrow("stranger-link");
    pb.promote(a.mbox);
    pb.promote(a.mbox);
    expect(lb.remote.stranger).toBeUndefined();
    const got: string[] = [];
    lb.channel("x").onMessage((t) => got.push(t));
    la.channel("x").send("hi");
    await until(() => got.length === 1);
    expect(got).toEqual(["hi"]);
    expect(lb.localMbox).toBe(b.mbox);
  }, 20000);

  it("a stranger offer without a live invite nonce is dropped before any lookup", async () => {
    const calls: string[] = [];
    const pa = await mkPeer({
      key: a,
      login: "alice",
      other: { key: b, login: "bob" },
      timeout: 1200,
    });
    const pb = await mkPeer({
      key: b,
      login: "bob",
      stranger: true,
      other: { key: a, login: "alice" },
      strangerKeys: [a.publicSsh],
      resolverCalls: calls,
      strangerOfferAllowed: () => false, // no outstanding invites
      timeout: 1200,
    });
    const incoming: PeerLink[] = [];
    pb.onIncoming((l) => incoming.push(l));
    await expect(pa.connect(b.mbox)).rejects.toThrow("connect-timeout");
    expect(incoming).toHaveLength(0);
    expect(calls).toEqual([]); // GitHub was never asked
  }, 20000);

  it("a stranger offer carrying no nonce at all is dropped before any lookup", async () => {
    const calls: string[] = [];
    const pa = await mkPeer({ key: a, login: "alice", timeout: 1200 });
    const pb = await mkPeer({
      key: b,
      login: "bob",
      stranger: true,
      strangerKeys: [a.publicSsh],
      resolverCalls: calls,
      timeout: 1200,
    });
    pb.onIncoming(() => undefined);
    await expect(
      pa.connect(b.mbox, { login: "bob", fp: b.fp, publicSshKeys: async () => [b.publicSsh] }),
    ).rejects.toThrow("connect-timeout");
    expect(calls).toEqual([]);
  }, 20000);

  it("a timed-out dial with no answer re-offers once and never sends a bye", async () => {
    const sent: string[] = [];
    const pa = await mkPeer({
      key: a,
      login: "alice",
      other: { key: b, login: "bob" },
      timeout: 2400,
      wrap: (c) => ({
        ...c,
        send: (to, t) => {
          sent.push(t);
          return c.send(to, t);
        },
      }),
    });
    // bob is connected but every delivery to it is dropped: no answer, ever.
    const pb = await mkPeer({
      key: b,
      login: "bob",
      other: { key: a, login: "alice" },
      wrap: (c) => tamperDeliver(c, () => []),
    });
    pb.onIncoming(() => undefined);
    await expect(pa.connect(b.mbox)).rejects.toThrow("connect-timeout");
    const kinds = kindsOf(sent);
    expect(kinds.filter((k) => k === "offer")).toHaveLength(2);
    expect(kinds).not.toContain("bye");
  }, 20000);

  describe("signaling budget", () => {
    const fakeRv = (sent: string[]): RendezvousClient => ({
      send: async (_to, t) => {
        sent.push(t);
        return "offline";
      },
      onDeliver: () => () => undefined,
      onState: () => () => undefined,
      iceServers: () => [],
      state: () => ({ state: "ready" }),
      close: () => undefined,
    });
    const mk = (sent: string[], clock: { t: number }) =>
      createPeerLinks({
        key: a,
        self: () => ({ login: "alice" }),
        rendezvous: fakeRv(sent),
        resolveContact: (mbox) => ({
          login: "bob",
          fp: b.fp,
          publicSshKeys: async () => [],
          nonce: mbox,
        }),
        resolveStranger: async () => [],
        strangerOfferAllowed: () => false,
        now: () => clock.t,
        connectTimeoutMs: 600,
        rtcConfig: { iceUseIpv6: false, iceInterfaceAddresses: { udp4: "127.0.0.1" } },
      });

    it("never sends more than 24 signaling envelopes in a minute", async () => {
      const sent: string[] = [];
      const clock = { t: 1_000_000 };
      const pa = mk(sent, clock);
      peers.push(pa);
      for (let i = 0; i < 40; i++) {
        await pa.connect(`${String(i).padStart(2, "0")}`.padEnd(32, "m")).catch(() => undefined);
      }
      expect(sent.length).toBe(24);
      clock.t += 61_000;
      await pa.connect("zz".padEnd(32, "m")).catch(() => undefined);
      expect(sent.length).toBe(25);
    }, 30000);

    it("backs off a contact that just failed to dial, with growing delays", async () => {
      const sent: string[] = [];
      const clock = { t: 1_000_000 };
      const pa = mk(sent, clock);
      peers.push(pa);
      const mbox = "q".repeat(32);
      await expect(pa.connect(mbox)).rejects.toThrow("peer-offline");
      await expect(pa.connect(mbox)).rejects.toThrow("backoff");
      expect(sent).toHaveLength(1);
      clock.t += 10_001; // first back-off: 10 s
      await expect(pa.connect(mbox)).rejects.toThrow("peer-offline");
      clock.t += 10_001; // second back-off: 20 s
      await expect(pa.connect(mbox)).rejects.toThrow("backoff");
      clock.t += 10_000;
      await expect(pa.connect(mbox)).rejects.toThrow("peer-offline");
      expect(sent).toHaveLength(3);
    }, 30000);
  });

  it("a stranger whose keys do not match is dropped", async () => {
    const pa = await mkPeer({
      key: a,
      login: "alice",
      other: { key: b, login: "bob" },
      timeout: 1500,
    });
    const pb = await mkPeer({
      key: b,
      login: "bob",
      stranger: true,
      other: { key: a, login: "alice" },
      strangerKeys: [evil.publicSsh],
      timeout: 1500,
    });
    const incoming: PeerLink[] = [];
    pb.onIncoming((l) => incoming.push(l));
    await expect(pa.connect(b.mbox)).rejects.toThrow("connect-timeout");
    expect(incoming).toHaveLength(0);
  }, 20000);

  it("glare resolves to one link", async () => {
    const pa = await mkPeer({ key: a, login: "alice", other: { key: b, login: "bob" } });
    const pb = await mkPeer({ key: b, login: "bob", other: { key: a, login: "alice" } });
    const inA: PeerLink[] = [];
    const inB: PeerLink[] = [];
    pa.onIncoming((l) => inA.push(l));
    pb.onIncoming((l) => inB.push(l));
    const [la, lb] = await Promise.allSettled([pa.connect(b.mbox), pb.connect(a.mbox)]);
    // The side with the smaller mbox keeps its offer; the other answers.
    const smaller = a.mbox < b.mbox ? "a" : "b";
    if (smaller === "a") {
      expect(la!.status).toBe("fulfilled");
      expect(inB).toHaveLength(1);
      expect(inA).toHaveLength(0);
    } else {
      expect(lb!.status).toBe("fulfilled");
      expect(inA).toHaveLength(1);
      expect(inB).toHaveLength(0);
    }
    // the loser's connect() resolves with the link it answered
    const winner = smaller === "a" ? la : lb;
    const loser = smaller === "a" ? lb : la;
    const wl = (winner as PromiseFulfilledResult<PeerLink>).value;
    const got: string[] = [];
    const other = smaller === "a" ? inB[0]! : inA[0]!;
    other.channel("ctl").onMessage((t) => got.push(t));
    wl.channel("ctl").send("one-link");
    await until(() => got.length === 1);
    // the loser's connect() resolves with the link it answered
    expect(loser!.status).toBe("fulfilled");
  }, 20000);

  const mkKeys = async (n: number): Promise<DeviceKey[]> => {
    const out: DeviceKey[] = [];
    for (let i = 0; i < n; i++) out.push(await loadOrCreateDeviceKey(join(dir, `k${i}`)));
    return out;
  };

  it("a hinted connect still works on attempt 2 (hint survives a failed attempt)", async () => {
    let dropped = false;
    const pa = await mkPeer({
      key: a,
      login: "alice",
      stranger: true,
      other: { key: b, login: "bob" },
      timeout: 4500,
      wrap: (c) =>
        tamperDeliver(c, (t) => {
          if (!dropped && parseEnvelope(t)?.env.kind === "answer") {
            dropped = true;
            return [];
          }
          return [t];
        }),
    });
    const pb = await mkPeer({ key: b, login: "bob", other: { key: a, login: "alice" } });
    const incoming: PeerLink[] = [];
    pb.onIncoming((l) => incoming.push(l));
    const link = await pa.connect(b.mbox, {
      login: "bob",
      fp: b.fp,
      publicSshKeys: async () => [b.publicSsh],
    });
    expect(dropped).toBe(true);
    expect(link.remote.mbox).toBe(b.mbox);
    await until(() => incoming.length >= 1);
  }, 30000);

  it("a link dialled on a hint is a stranger link: ctl only until promote (Slice-1 I1)", async () => {
    const pa = await mkPeer({
      key: a,
      login: "alice",
      stranger: true,
      other: { key: b, login: "bob" },
    });
    await mkPeer({ key: b, login: "bob", other: { key: a, login: "alice" } });
    const link = await pa.connect(b.mbox, {
      login: "bob",
      fp: b.fp,
      publicSshKeys: async () => [b.publicSsh],
    });
    expect(link.remote.stranger).toBe(true);
    expect(() => link.channel("x")).toThrow("stranger-link");
    expect(() => link.channel("ctl")).not.toThrow();
    pa.promote(b.mbox);
    expect(link.remote.stranger).toBeUndefined();
  }, 20000);

  describe("replayed signaling cannot kill a live link", () => {
    it("an older offer and a bye of another session leave the link open", async () => {
      let bSpy: ReturnType<typeof spy> | undefined;
      const { pa, incoming } = await echoPair(
        {},
        {
          wrap: (c) => {
            bSpy = spy(c);
            return bSpy.client;
          },
        },
      );
      const link = await pa.connect(b.mbox);
      await until(() => incoming.length === 1);
      const got: string[] = [];
      incoming[0]!.channel("ctl").onMessage((t) => got.push(t));
      const sign = (kind: "offer" | "bye", ts: number, body: Record<string, unknown>): string => {
        const env = {
          v: 1 as const,
          kind,
          from: { login: "alice", fp: a.fp, mbox: a.mbox },
          to: b.mbox,
          id: Math.random().toString(36).slice(2).padEnd(22, "x").slice(0, 22),
          ts,
          body,
        };
        const b64 = encodeEnvelopeBody(env);
        return formatEnvelope(b64, a.sign(envelopeSigningInput(b64)));
      };
      // bye for some other session
      bSpy!.deliver(sign("bye", Date.now(), { session: "not-the-session" }), a.mbox);
      // bye without a session
      bSpy!.deliver(sign("bye", Date.now(), {}), a.mbox);
      // an older offer (valid shape; fingerprint check happens after the ts rule)
      const fake = `sha-256 ${Array.from({ length: 32 }, () => "AB").join(":")}`;
      bSpy!.deliver(
        sign("offer", Date.now() - 60_000, {
          sdp: `v=0\r\na=fingerprint:${fake}\r\n`,
          dtls: fake,
        }),
        a.mbox,
      );
      await sleep(300);
      link.channel("ctl").send("still-open");
      await until(() => got.length === 1);
      expect(got).toEqual(["still-open"]);
    }, 20000);
  });

  describe("resource caps", () => {
    it("at most 2 stranger links per login", async () => {
      const [k1, k2, k3] = await mkKeys(3);
      const pb = await mkPeer({
        key: b,
        login: "bob",
        stranger: true,
        other: { key: a, login: "alice" },
        strangerKeys: [k1!.publicSsh, k2!.publicSsh, k3!.publicSsh],
      });
      const incoming: PeerLink[] = [];
      pb.onIncoming((l) => incoming.push(l));
      const mk = (k: DeviceKey, t = 8000): Promise<PeerLinks> =>
        mkPeer({ key: k, login: "alice", other: { key: b, login: "bob" }, timeout: t });
      await (await mk(k1!)).connect(b.mbox);
      await (await mk(k2!)).connect(b.mbox);
      await expect((await mk(k3!, 1500)).connect(b.mbox)).rejects.toThrow("connect-timeout");
      expect(incoming).toHaveLength(2);
    }, 30000);

    it("at most 4 stranger links in total", async () => {
      const ks = await mkKeys(5);
      const pb = await mkPeer({
        key: b,
        login: "bob",
        stranger: true,
        other: { key: a, login: "alice" },
        strangerKeys: ks.map((k) => k.publicSsh),
      });
      const incoming: PeerLink[] = [];
      pb.onIncoming((l) => incoming.push(l));
      for (let i = 0; i < 5; i++) {
        const p = await mkPeer({
          key: ks[i]!,
          login: `user${i}`,
          other: { key: b, login: "bob" },
          timeout: i < 4 ? 8000 : 1500,
        });
        if (i < 4) await p.connect(b.mbox);
        else await expect(p.connect(b.mbox)).rejects.toThrow("connect-timeout");
      }
      expect(incoming).toHaveLength(4);
    }, 40000);

    it("rejects the 9th concurrent connecting link", async () => {
      const ks = await mkKeys(9);
      const base = mkClient(a);
      await waitReady(base);
      const p = createPeerLinks({
        key: a,
        self: () => ({ login: "alice" }),
        // offers go nowhere but are reported as sent, so links stay half-open
        rendezvous: { ...base, send: async () => "sent" },
        resolveContact: (mbox) => {
          const k = ks.find((x) => x.mbox === mbox);
          return k
            ? { login: "bob", fp: k.fp, publicSshKeys: async () => [k.publicSsh] }
            : undefined;
        },
        resolveStranger: async () => [],
        strangerOfferAllowed: () => false,
        now: Date.now,
        connectTimeoutMs: 20000,
        rtcConfig: { iceUseIpv6: false, iceInterfaceAddresses: { udp4: "127.0.0.1" } },
      });
      peers.push(p);
      const pending = ks.slice(0, 8).map((k) => p.connect(k.mbox));
      for (const x of pending) x.catch(() => {});
      await sleep(200);
      await expect(p.connect(ks[8]!.mbox)).rejects.toThrow("too-many-connecting");
      p.closeAll();
    }, 20000);

    it("negatively caches a failed stranger lookup for the login", async () => {
      const calls: string[] = [];
      await mkPeer({
        key: b,
        login: "bob",
        stranger: true,
        other: { key: a, login: "alice" },
        strangerKeys: [],
        resolverCalls: calls,
      });
      const pa = await mkPeer({
        key: a,
        login: "alice",
        other: { key: b, login: "bob" },
        timeout: 2400,
      });
      await expect(pa.connect(b.mbox)).rejects.toThrow("connect-timeout");
      expect(calls).toEqual(["alice"]);
    }, 20000);
  });

  describe("inbound memory limits", () => {
    it("closes an unregistered remote-opened label and delivers a registered one", async () => {
      const { pa, incoming } = await echoPair();
      const link = await pa.connect(b.mbox);
      await until(() => incoming.length === 1);
      const inc = incoming[0]!;
      const got: string[] = [];
      inc.channel("chat").onMessage((t) => got.push(t));
      link.channel("chat").send("hi");
      await until(() => got.length === 1);
      expect(got).toEqual(["hi"]);
      // "evil" is not registered on b: its channel is closed, nothing is delivered, and
      // (closing any channel closes the link) a's link goes down.
      let aClosed = false;
      link.onClose(() => (aClosed = true));
      link.channel("evil").send("x");
      await until(() => aClosed);
      expect(got).toEqual(["hi"]);
    }, 20000);

    it("closes the link when an unread backlog grows past 1000 messages", async () => {
      const { pa, incoming } = await echoPair();
      const link = await pa.connect(b.mbox);
      await until(() => incoming.length === 1);
      let closed = false;
      incoming[0]!.onClose(() => (closed = true));
      for (let i = 0; i < 1200; i++) link.channel("ctl").send("m");
      await until(() => closed);
    }, 20000);

    it("stranger links only accept ctl", async () => {
      const pa = await mkPeer({ key: a, login: "alice", other: { key: b, login: "bob" } });
      const pb = await mkPeer({
        key: b,
        login: "bob",
        stranger: true,
        other: { key: a, login: "alice" },
        strangerKeys: [a.publicSsh],
      });
      const incoming: PeerLink[] = [];
      pb.onIncoming((l) => incoming.push(l));
      await pa.connect(b.mbox);
      await until(() => incoming.length === 1);
      expect(() => incoming[0]!.channel("chat")).toThrow("stranger-link");
      expect(() => incoming[0]!.channel("ctl")).not.toThrow();
    }, 20000);
  });

  it("glare with a slow key lookup still ends in one working link", async () => {
    const slow = (c: DeviceKey, login: string) => ({
      login,
      fp: c.fp,
      publicSshKeys: async () => {
        await sleep(300);
        return [c.publicSsh];
      },
    });
    const mkSlow = async (key: DeviceKey, login: string, other: DeviceKey, ol: string) => {
      const base = mkClient(key);
      await waitReady(base);
      const p = createPeerLinks({
        key,
        self: () => ({ login }),
        rendezvous: base,
        resolveContact: (m) => (m === other.mbox ? slow(other, ol) : undefined),
        resolveStranger: async () => [],
        strangerOfferAllowed: () => false,
        now: Date.now,
        connectTimeoutMs: 8000,
        rtcConfig: { iceUseIpv6: false, iceInterfaceAddresses: { udp4: "127.0.0.1" } },
      });
      peers.push(p);
      return p;
    };
    const pa = await mkSlow(a, "alice", b, "bob");
    const pb = await mkSlow(b, "bob", a, "alice");
    const [ra, rb] = await Promise.all([pa.connect(b.mbox), pb.connect(a.mbox)]);
    const got: string[] = [];
    rb.channel("ctl").onMessage((t) => got.push(t));
    ra.channel("ctl").send("x");
    await until(() => got.length === 1);
  }, 20000);

  it("a bogus offer claiming a login does not block that login's real offer", async () => {
    const [mallory] = await mkKeys(1);
    const pb = await mkPeer({
      key: b,
      login: "bob",
      stranger: true,
      other: { key: a, login: "alice" },
      strangerKeys: [a.publicSsh],
    });
    const incoming: PeerLink[] = [];
    pb.onIncoming((l) => incoming.push(l));
    const pm = await mkPeer({
      key: mallory!,
      login: "alice",
      other: { key: b, login: "bob" },
      timeout: 1200,
    });
    await expect(pm.connect(b.mbox)).rejects.toThrow("connect-timeout");
    const pa = await mkPeer({ key: a, login: "alice", other: { key: b, login: "bob" } });
    await pa.connect(b.mbox);
    await until(() => incoming.length === 1);
    expect(incoming[0]!.remote.mbox).toBe(a.mbox);
  }, 30000);

  it("saturated stranger lookups drop the envelope without caching a failure", async () => {
    const ks = await mkKeys(4);
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const pb = await mkPeer({
      key: b,
      login: "bob",
      stranger: true,
      other: { key: a, login: "alice" },
      resolver: async (login) => {
        if (login.startsWith("slow")) await gate;
        return [a.publicSsh];
      },
    });
    const incoming: PeerLink[] = [];
    pb.onIncoming((l) => incoming.push(l));
    for (let i = 0; i < 4; i++) {
      const p = await mkPeer({
        key: ks[i]!,
        login: `slow${i}`,
        other: { key: b, login: "bob" },
        timeout: 1500,
      });
      p.connect(b.mbox).catch(() => {});
    }
    await sleep(400); // four lookups are in flight; alice's is skipped
    const pa = await mkPeer({
      key: a,
      login: "alice",
      other: { key: b, login: "bob" },
      timeout: 9000,
    });
    const connected = pa.connect(b.mbox);
    await sleep(600);
    release();
    await connected;
    expect(incoming.some((l) => l.remote.mbox === a.mbox)).toBe(true);
  }, 30000);

  it("both sides opening the same new label at once keeps the link and delivers both ways", async () => {
    const { pa, incoming } = await echoPair();
    const link = await pa.connect(b.mbox);
    await until(() => incoming.length === 1);
    const inc = incoming[0]!;
    const gotA: string[] = [];
    const gotB: string[] = [];
    link.channel("chat").onMessage((t) => gotA.push(t));
    inc.channel("chat").onMessage((t) => gotB.push(t));
    let closed = false;
    link.onClose(() => (closed = true));
    inc.onClose(() => (closed = true));
    link.channel("chat").send("from-a");
    inc.channel("chat").send("from-b");
    await until(() => gotA.length === 1 && gotB.length === 1);
    expect(gotA).toEqual(["from-b"]);
    expect(gotB).toEqual(["from-a"]);
    await sleep(300);
    link.channel("chat").send("again-a");
    inc.channel("chat").send("again-b");
    await until(() => gotA.length === 2 && gotB.length === 2);
    expect(closed).toBe(false);
  }, 20000);

  it("caps accepted ICE candidates per session and their length", async () => {
    let aSpy: ReturnType<typeof spy> | undefined;
    let bSpy: ReturnType<typeof spy> | undefined;
    const { pa, incoming } = await echoPair(
      {
        wrap: (c) => {
          aSpy = spy(c);
          return aSpy.client;
        },
      },
      {
        wrap: (c) => {
          bSpy = spy(c);
          return bSpy.client;
        },
      },
    );
    await pa.connect(b.mbox);
    await until(() => incoming.length === 1);
    const offers = aSpy!.sent.map((t) => parseEnvelope(t)).filter((p) => p?.env.kind === "offer");
    const session = offers[offers.length - 1]!.env.id;
    const calls = vi.spyOn(RTCPeerConnection.prototype, "addIceCandidate");
    try {
      const cand = (c: string): string =>
        signedEnv(a, "alice", b.mbox, "ice", {
          session,
          candidate: { candidate: c, sdpMid: "0", sdpMLineIndex: 0 },
        });
      const good = "candidate:1 1 udp 2113937151 127.0.0.1 9 typ host";
      bSpy!.deliver(cand(`${good} ${"x".repeat(1100)}`), a.mbox);
      await sleep(200);
      expect(calls).toHaveBeenCalledTimes(0);
      for (let i = 0; i < 40; i++) bSpy!.deliver(cand(good), a.mbox);
      await sleep(500);
      expect(calls.mock.calls.length).toBeGreaterThan(0);
      expect(calls.mock.calls.length).toBeLessThanOrEqual(32); // the other 8+ were rejected
    } finally {
      calls.mockRestore();
    }
  }, 20000);

  it("keeps at most one duplicate channel per label however many the peer opens", async () => {
    const created = vi.spyOn(RTCPeerConnection.prototype, "createDataChannel");
    try {
      const { pa, incoming } = await echoPair();
      const link = await pa.connect(b.mbox);
      await until(() => incoming.length === 1);
      const inc = incoming[0]!;
      const pcA = created.mock.contexts[0] as RTCPeerConnection; // a created "ctl"
      const gotB: string[] = [];
      inc.channel("ctl").onMessage((t) => gotB.push(t));
      inc.channel("chat").onMessage((t) => gotB.push(t));
      const extras = [
        ...Array.from({ length: 6 }, () => pcA.createDataChannel("ctl")),
        ...Array.from({ length: 7 }, () => pcA.createDataChannel("chat")),
      ];
      await sleep(1500);
      const closedCtl = extras.filter((d) => d.label === "ctl" && d.readyState === "closed");
      const closedChat = extras.filter((d) => d.label === "chat" && d.readyState === "closed");
      // ctl: 6 extras, one duplicate kept -> 5 closed. chat: first is the primary, one
      // duplicate kept -> 5 of 7 closed.
      expect(closedCtl.length).toBeGreaterThanOrEqual(5);
      expect(closedChat.length).toBeGreaterThanOrEqual(5);
      let closed = false;
      inc.onClose(() => (closed = true));
      link.channel("ctl").send("still-works");
      await until(() => gotB.includes("still-works"));
      expect(closed).toBe(false);
    } finally {
      created.mockRestore();
    }
  }, 20000);

  it("survives hostile SCTP input from an established peer (patched werift)", async () => {
    // werift's SCTP/DCEP handlers used to throw inside async code nobody awaits
    // (unhandled rejections, fatal in Node): ACK for an unknown stream, unknown PPID,
    // and malformed packets. Vitest fails this test on any unhandled rejection.
    const remote = vi.spyOn(RTCPeerConnection.prototype, "setRemoteDescription");
    try {
      const { pa, incoming } = await echoPair();
      const link = await pa.connect(b.mbox);
      await until(() => incoming.length === 1);
      const pcB = remote.mock.contexts[0] as RTCPeerConnection; // b applied the offer first
      const pcA = remote.mock.contexts[1] as RTCPeerConnection;
      type Sctp = {
        send(stream: number, ppid: number, data: Buffer): Promise<void>;
        onReceive: { execute(s: number, p: number, d: Buffer): void };
      };
      const sA = pcA.sctpTransport!.sctp as unknown as Sctp;
      const sB = pcB.sctpTransport!.sctp as unknown as Sctp;
      // (a) DCEP ACK for an unused stream, (b) unknown PPID, over the real wire
      await sA.send(900, 50, Buffer.from([2])).catch(() => {});
      await sA.send(0, 77, Buffer.from("x")).catch(() => {});
      const deliverRaw = (buf: Buffer): void =>
        (pcB.dtlsTransports[0] as unknown as { dataReceiver(b: Buffer): void }).dataReceiver(buf);
      // the same two straight into the receiver's handler, and (c) garbage packets
      sB.onReceive.execute(901, 50, Buffer.from([2]));
      sB.onReceive.execute(0, 78, Buffer.from("y"));
      deliverRaw(Buffer.from("garbage"));
      deliverRaw(Buffer.alloc(0));
      deliverRaw(Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 37) & 0xff)));
      await sleep(500);
      const got: string[] = [];
      incoming[0]!.channel("ctl").onMessage((t) => got.push(t));
      link.channel("ctl").send("alive");
      await until(() => got.length === 1);
    } finally {
      remote.mockRestore();
    }
  }, 20000);
});

describe("nodeIceServers", () => {
  it("drops TURN over UDP on non-standard ports, keeps everything else", () => {
    const out = nodeIceServers([
      { urls: "stun:stun.cloudflare.com:3478" },
      {
        urls: [
          "turn:turn.cloudflare.com:3478?transport=udp",
          "turn:turn.cloudflare.com:3478?transport=tcp",
          "turns:turn.cloudflare.com:5349?transport=tcp",
          "turn:turn.cloudflare.com:443?transport=udp",
          "turn:turn.cloudflare.com:80?transport=tcp",
          "turns:turn.cloudflare.com:443?transport=tcp",
        ],
        username: "u",
        credential: "c",
      },
    ]);
    expect(out).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"] },
      {
        urls: [
          "turn:turn.cloudflare.com:3478?transport=udp",
          "turn:turn.cloudflare.com:3478?transport=tcp",
          "turns:turn.cloudflare.com:5349?transport=tcp",
          "turn:turn.cloudflare.com:80?transport=tcp",
          "turns:turn.cloudflare.com:443?transport=tcp",
        ],
        username: "u",
        credential: "c",
      },
    ]);
  });

  it("treats a TURN URL with no transport as UDP", () => {
    expect(nodeIceServers([{ urls: "turn:t.example:443" }])).toEqual([]);
    expect(nodeIceServers([{ urls: "turn:t.example:3478" }])).toEqual([
      { urls: ["turn:t.example:3478"] },
    ]);
  });
});
