import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeEnvelopeBody,
  envelopeSigningInput,
  formatEnvelope,
  parseEnvelope,
} from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DeviceKey, loadOrCreateDeviceKey } from "./device-key.js";
import { createPeerLinks, type PeerLink, type PeerLinks } from "./peer-link.js";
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
            }
          : undefined,
      resolveStranger: async () => o.strangerKeys ?? [],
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

    it("sdp fingerprint rewritten, signed dtls kept (re-signed by the relay's stand-in)", async () => {
      // Re-signing with a's key isolates the dtls-vs-sdp binding check.
      await expectNoLink((c) =>
        tamperDeliver(
          c,
          rewriteOffer((body) => (body.sdp = swapFp(body.sdp as string)), a),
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
    const { pa, incoming } = await echoPair(
      { timeout: 1500 },
      { timeout: 1500, otherKeys: [evil.publicSsh] },
    );
    await expect(pa.connect(b.mbox)).rejects.toThrow("connect-timeout");
    expect(incoming).toHaveLength(0);
  }, 20000);

  it("drops a stale ts", async () => {
    const { pa, incoming } = await echoPair(
      { timeout: 1500, now: () => Date.now() - 300_000 },
      {
        timeout: 1500,
      },
    );
    await expect(pa.connect(b.mbox)).rejects.toThrow("connect-timeout");
    expect(incoming).toHaveLength(0);
  }, 20000);

  it("drops a duplicate id (replayed delivery)", async () => {
    const { pa, incoming } = await echoPair({}, { wrap: (c) => tamperDeliver(c, (t) => [t, t]) });
    const link = await pa.connect(b.mbox);
    await until(() => incoming.length === 1);
    await sleep(500);
    expect(incoming).toHaveLength(1);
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
    // the losing connect() either rejected (glare) or is the same link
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
});
