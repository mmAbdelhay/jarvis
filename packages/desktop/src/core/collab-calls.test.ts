import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fingerprintSigningInput,
  HANDOFF_PER_CALL_MAX,
  HANDOFF_PER_MEMBER_MAX,
  HANDOFF_TIMEOUT_MS,
  RING_TIMEOUT_MS,
} from "@jarvis/core";
import {
  type CollabStore,
  createSqliteCollabStore,
  type DeviceKey,
  loadOrCreateDeviceKey,
  type PeerLink,
} from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CALL_LIVENESS_MS,
  CALL_RATE_MAX,
  type CallEvent,
  type CollabCalls,
  createCollabCalls,
  RING_RATE_MAX,
  SCREEN_BRIDGE_MAX_MS,
  SHARE_GRANT_TIMEOUT_MS,
} from "./collab-calls.js";

// ---- a tiny in-memory network of daemons ---------------------------------

type Timer = { fn: () => void; at: number; on: boolean };
type Node = {
  login: string;
  key: DeviceKey;
  store: CollabStore;
  calls: CollabCalls;
  events: CallEvent[];
  notes: string[];
  rings: ({ call: string; video: boolean } | undefined)[];
  missedFrom: string[];
  links: Map<string, PeerLink>;
  /** Raw frames this node received, per sender. */
  inbox: { from: string; text: string }[];
};

let dir: string;
let clock = 0;
let timers: Timer[] = [];
let ids = 0;
const nodes = new Map<string, Node>();
/** Device origins whose authenticated bridge socket is up (the remote bridge's view). */
const bridgeUp = new Set<string>();

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
const advance = async (ms: number): Promise<void> => {
  clock += ms;
  for (const t of timers) {
    if (t.on && t.at <= clock) {
      t.on = false;
      t.fn();
    }
  }
  await flush();
};

/** One direction of a link: `owner` holds it, frames go to `peer`'s handler. */
function makeLink(owner: Node, peer: Node): PeerLink {
  const handlers = new Map<string, (t: string) => void>();
  const link: PeerLink & { handlers: typeof handlers } = {
    handlers,
    remote: { login: peer.login, fp: peer.key.fp, mbox: peer.key.mbox },
    localMbox: owner.key.mbox,
    close() {},
    onClose() {},
    channel: (label) => ({
      send(text) {
        const other = peer.links.get(owner.login) as PeerLink & { handlers: typeof handlers };
        queueMicrotask(() => {
          peer.inbox.push({ from: owner.login, text });
          other.handlers.get(label)?.(text);
        });
      },
      onMessage(cb) {
        handlers.set(label, cb);
      },
    }),
  };
  return link;
}

function linkBetween(a: Node, b: Node): void {
  if (a.links.has(b.login)) return;
  a.links.set(b.login, makeLink(a, b));
  b.links.set(a.login, makeLink(b, a));
  // collab-peer's onLink on both ends.
  a.calls.attach(a.links.get(b.login) as PeerLink);
  b.calls.attach(b.links.get(a.login) as PeerLink);
}

async function node(login: string): Promise<Node> {
  const key = await loadOrCreateDeviceKey(join(dir, login));
  const store = createSqliteCollabStore(":memory:");
  const n = {
    login,
    key,
    store,
    events: [],
    notes: [],
    rings: [],
    missedFrom: [],
    links: new Map(),
    inbox: [],
  } as unknown as Node;
  n.calls = createCollabCalls({
    store,
    identity: async () => ({ login, sign: (d) => key.sign(d) }),
    link: async (mbox) => {
      const peer = [...nodes.values()].find((x) => x.key.mbox === mbox);
      if (!peer) throw new Error("offline");
      linkBetween(n, peer);
      return n.links.get(peer.login) as PeerLink;
    },
    iceServers: () => [{ urls: "stun:stun.example" }],
    push: (e) => n.events.push(e),
    notify: (body, ring) => {
      n.notes.push(body);
      n.rings.push(ring);
    },
    missed: (from, kind) => n.missedFrom.push(`${from}:${kind}`),
    now: () => clock,
    ownerConnected: (origin) => bridgeUp.has(origin),
    randomId: () => String(++ids).padStart(22, "0"),
    timers: {
      setTimeout: (fn, ms) => {
        const t = { fn, at: clock + ms, on: true };
        timers.push(t);
        return t;
      },
      clearTimeout: (h) => {
        (h as Timer).on = false;
      },
    },
  });
  nodes.set(login, n);
  return n;
}

function befriend(a: Node, b: Node, state: "active" | "blocked" = "active"): void {
  a.store.upsertContact({
    login: b.login,
    displayLogin: b.login.toUpperCase(),
    fp: b.key.fp,
    mbox: b.key.mbox,
    state,
    roles: {},
    addedAt: 1,
  });
  a.store.setContactKey(b.login, b.key.publicSsh);
}
const mutual = (...ns: Node[]): void => {
  for (const a of ns) for (const b of ns) if (a !== b) befriend(a, b);
};

const of = <T extends CallEvent["type"]>(n: Node, type: T) =>
  n.events.filter((e): e is Extract<CallEvent, { type: T }> => e.type === type);
const lastUpdate = (n: Node) => of(n, "update").at(-1)?.call;

function sdp(key: string): string {
  const fp = Array.from({ length: 32 }, (_, i) =>
    ((i + key.length * 7) % 256).toString(16).padStart(2, "0"),
  )
    .join(":")
    .toUpperCase();
  return `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=fingerprint:sha-256 ${fp}\r\n`;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "collab-calls-"));
  clock = 1_000_000;
  timers = [];
  ids = 0;
  nodes.clear();
  bridgeUp.clear();
});
afterEach(async () => {
  for (const n of nodes.values()) {
    n.calls.close();
    n.store.close();
  }
  await rm(dir, { recursive: true, force: true });
});

async function ringBob() {
  const alice = await node("alice");
  const bob = await node("bob");
  mutual(alice, bob);
  const r = await alice.calls.start("desktop", { logins: ["bob"], kind: "video" });
  await flush();
  if (!r.ok) throw new Error(r.error);
  return { alice, bob, call: r.call, owner: r.owner };
}

describe("collab-calls", () => {
  it("rings a contact, notifies with the push text, and pairs on accept", async () => {
    const { alice, bob, call } = await ringBob();
    expect(lastUpdate(bob)).toMatchObject({
      call,
      direction: "in",
      caller: "alice",
      phase: "ringing",
    });
    // The normalized login, never the contact's chosen display casing.
    expect(bob.notes).toEqual(["@alice is calling"]);
    // The ring itself names the call and its kind, for the phone's ring screen.
    expect(bob.rings).toEqual([{ call, video: true }]);
    const acc = await bob.calls.accept("remote:phone1", call);
    expect(acc.ok).toBe(true);
    await flush();
    const bp = of(bob, "pair")[0];
    const ap = of(alice, "pair")[0];
    // "alice" < "bob": alice offers, with a session id; bob waits for the offer.
    expect(ap).toMatchObject({
      with: "bob",
      offerer: true,
      iceServers: [{ urls: "stun:stun.example" }],
    });
    expect(ap?.sess).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(bp).toMatchObject({ with: "alice", offerer: false });
    expect(bp?.owner).toBe(acc.ok ? acc.owner : "");
    expect(lastUpdate(alice)?.phase).toBe("connected");
  });

  it("relays a signed offer and answer, and ICE, to the owning device", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("remote:phone1", call);
    await flush();
    const sess = of(alice, "pair")[0]?.sess as string;
    expect(
      await alice.calls.signal("desktop", call, sess, { type: "offer", sdp: sdp("a") }),
    ).toEqual({ ok: true });
    await flush();
    expect(of(bob, "signal")[0]).toMatchObject({
      from: "alice",
      sess,
      signal: { type: "offer", sdp: sdp("a") },
    });
    expect(
      await bob.calls.signal("remote:phone1", call, sess, { type: "answer", sdp: sdp("bb") }),
    ).toEqual({ ok: true });
    const cand = {
      candidate: "candidate:1 1 udp 1 10.0.0.1 9 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
    };
    await bob.calls.signal("remote:phone1", call, sess, { type: "ice", candidate: cand });
    await flush();
    expect(of(alice, "signal").map((s) => s.signal.type)).toEqual(["answer", "ice"]);
    // Only the device that accepted may signal.
    expect(await bob.calls.signal("desktop", call, sess, { type: "ice", candidate: cand })).toEqual(
      {
        ok: false,
        error: "not-owner",
      },
    );
    expect(
      await alice.calls.signal("desktop", call, "z".repeat(22), { type: "ice", candidate: cand }),
    ).toEqual({
      ok: false,
      error: "unknown-session",
    });
  });

  it("re-pushes a missed pair and what was sent since when the device asks (repair)", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("remote:phone1", call);
    await flush();
    const sess = of(alice, "pair")[0]?.sess as string;
    await alice.calls.signal("desktop", call, sess, { type: "offer", sdp: sdp("a") });
    await flush();
    const before = bob.events.length;
    // The phone missed bob's pair and alice's offer: it asks for alice to be re-pushed.
    const media = { mic: true, cam: false, screen: false };
    expect(await bob.calls.state("remote:phone1", call, media, ["alice"])).toEqual({ ok: true });
    const again = bob.events.slice(before);
    expect(again.map((e) => e.type)).toEqual(["pair", "signal"]);
    expect(again[0]).toMatchObject({ with: "alice", offerer: false, repair: true });
    expect(again[1]).toMatchObject({ sess, signal: { type: "offer" } });
    // The offerer's re-push carries its own session id.
    const n = alice.events.length;
    await alice.calls.state("desktop", call, media, ["bob"]);
    expect(alice.events.slice(n)[0]).toMatchObject({ type: "pair", sess, repair: true });
    // Capped per session; unknown or non-joined members are ignored; other devices can't ask.
    clock += 1_000;
    await bob.calls.state("remote:phone1", call, media, ["alice", "carol"]);
    const m = bob.events.length;
    clock += 1_000;
    await bob.calls.state("remote:phone1", call, media, ["alice"]);
    expect(bob.events.slice(m).filter((e) => e.type === "pair")).toEqual([]);
    expect(await bob.calls.state("desktop", call, media, ["alice"])).toEqual({
      ok: false,
      error: "not-owner",
    });
  });

  it("drops an offer whose fingerprint signature does not verify, and fails the call cleanly", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    await flush();
    const sess = of(alice, "pair")[0]?.sess as string;
    // A relay swapping the fingerprint: the SDP says one thing, the signature covers another.
    const realDtls = `sha-256 ${sdp("a")
      .match(/sha-256 (\S+)/)?.[1]
      ?.toLowerCase()}`;
    const sig = alice.key.sign(
      fingerprintSigningInput({ t: "offer", call, sess, dtls: realDtls, from: "alice", to: "bob" }),
    );
    const forged = sdp("evil");
    const forgedDtls = `sha-256 ${forged.match(/sha-256 (\S+)/)?.[1]?.toLowerCase()}`;
    const link = alice.links.get("bob") as PeerLink;
    link
      .channel("call")
      .send(JSON.stringify({ t: "offer", call, sess, sdp: forged, dtls: forgedDtls, sig }));
    await flush();
    expect(of(bob, "signal")).toEqual([]);
    // Even though the call had connected, a verification failure is "failed".
    expect(of(bob, "ended")[0]).toMatchObject({ call, reason: "failed" });
    // Bob told alice it is over: her side ends too.
    expect(of(alice, "ended")[0]?.call).toBe(call);
  });

  it("drops an offer signed by a different key", async () => {
    const { alice, bob, call } = await ringBob();
    const mallory = await loadOrCreateDeviceKey(join(dir, "mallory"));
    await bob.calls.accept("desktop", call);
    await flush();
    const sess = of(alice, "pair")[0]?.sess as string;
    const s = sdp("a");
    const dtls = `sha-256 ${s.match(/sha-256 (\S+)/)?.[1]?.toLowerCase()}`;
    const sig = mallory.sign(
      fingerprintSigningInput({ t: "offer", call, sess, dtls, from: "alice", to: "bob" }),
    );
    (alice.links.get("bob") as PeerLink)
      .channel("call")
      .send(JSON.stringify({ t: "offer", call, sess, sdp: s, dtls, sig }));
    await flush();
    expect(of(bob, "signal")).toEqual([]);
  });

  it("drops a ring from a non-contact or a blocked contact silently", async () => {
    const alice = await node("alice");
    const bob = await node("bob");
    befriend(alice, bob);
    // bob does not know alice.
    await alice.calls.start("desktop", { logins: ["bob"], kind: "audio" });
    await flush();
    expect(bob.events).toEqual([]);
    expect(bob.notes).toEqual([]);
    befriend(bob, alice, "blocked");
    await alice.calls.hangup("desktop", (await alice.calls.status()).calls[0]?.call as string);
    await alice.calls.start("desktop", { logins: ["bob"], kind: "audio" });
    await flush();
    expect(bob.events).toEqual([]);
    // Nothing went back to alice either (no decline that would reveal the block).
    expect(alice.inbox).toEqual([]);
  });

  it("refuses to call someone who is not an active contact", async () => {
    const alice = await node("alice");
    await node("bob");
    expect(await alice.calls.start("desktop", { logins: ["bob"], kind: "audio" })).toEqual({
      ok: false,
      error: "not-a-contact",
    });
  });

  it("decline ends both sides and records history", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.decline("desktop", call);
    await flush();
    expect(of(alice, "ended")[0]).toEqual({ type: "ended", call, reason: "declined" });
    expect(of(bob, "ended")[0]).toEqual({ type: "ended", call, reason: "declined" });
    expect(alice.calls.status().history[0]).toMatchObject({
      call,
      direction: "out",
      peer: "bob",
      outcome: "declined",
    });
    expect(bob.calls.status().history[0]).toMatchObject({
      call,
      caller: "alice",
      direction: "in",
      peer: "alice",
      outcome: "declined",
    });
    expect(alice.calls.status().calls).toEqual([]);
  });

  it("an unanswered ring times out at 45 s: a missed call for the callee", async () => {
    const { alice, bob, call } = await ringBob();
    await advance(RING_TIMEOUT_MS - 1);
    expect(of(bob, "ended")).toEqual([]);
    await advance(1);
    expect(of(bob, "ended")[0]?.reason).toBe("missed");
    expect(of(alice, "ended")[0]?.reason).toBe("no-answer");
    expect(bob.calls.status().history[0]).toMatchObject({ call, outcome: "missed" });
    // A replayed ring of the same call does not ring again.
    const ring = bob.inbox.find((m) => m.text.includes('"ring"'))?.text;
    (alice.links.get("bob") as PeerLink).channel("call").send(ring as string);
    await flush();
    expect(bob.notes).toHaveLength(1);
  });

  it("does not ring while Do Not Disturb is on: declines as unavailable and records it", async () => {
    const alice = await node("alice");
    const bob = await node("bob");
    mutual(alice, bob);
    expect(bob.calls.setDnd(true).dnd).toBe(true);
    const r = await alice.calls.start("desktop", { logins: ["bob"], kind: "audio" });
    await flush();
    expect(bob.notes).toEqual([]);
    expect(of(bob, "update")).toEqual([]);
    expect(bob.calls.status().history[0]).toMatchObject({ outcome: "missed" });
    expect(of(alice, "ended")[0]).toMatchObject({ call: r.ok ? r.call : "", reason: "declined" });
    // It never rang, so the Activity log (through `missed`) is the only place it is noticed.
    expect(bob.missedFrom).toEqual(["alice:audio"]);
  });

  it("answers busy while already in a call", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    const carol = await node("carol");
    mutual(alice, bob, carol);
    const r = await carol.calls.start("desktop", { logins: ["bob"], kind: "audio" });
    await flush();
    expect(of(carol, "ended")[0]).toMatchObject({ call: r.ok ? r.call : "", reason: "busy" });
    expect(bob.notes).toHaveLength(1);
    expect(bob.missedFrom).toEqual(["carol:audio"]);
    expect(await alice.calls.start("desktop", { logins: ["carol"], kind: "audio" })).toEqual({
      ok: false,
      error: "busy",
    });
  });

  it("glare: two 1:1 calls crossing keep the smaller id on both ends", async () => {
    const alice = await node("alice");
    const bob = await node("bob");
    mutual(alice, bob);
    // Both start before either ring lands.
    const [a, b] = await Promise.all([
      alice.calls.start("desktop", { logins: ["bob"], kind: "audio" }),
      bob.calls.start("desktop", { logins: ["alice"], kind: "audio" }),
    ]);
    await flush();
    const small = a.ok && b.ok ? (a.call < b.call ? a.call : b.call) : "";
    const aliceCalls = alice.calls.status().calls.map((c) => c.call);
    const bobCalls = bob.calls.status().calls.map((c) => c.call);
    expect(aliceCalls).toEqual([small]);
    expect(bobCalls).toEqual([small]);
    // Nobody auto-answers: the loser of the glare now rings.
    const loser = a.ok && a.call === small ? bob : alice;
    expect(lastUpdate(loser)).toMatchObject({ call: small, phase: "ringing", direction: "in" });
  });

  it("group of 4: members pair pairwise; one leaving keeps the others connected", async () => {
    const [a, b, c, d] = await Promise.all(["alice", "bob", "carol", "dave"].map(node));
    mutual(a as Node, b as Node, c as Node, d as Node);
    const r = await (a as Node).calls.start("desktop", {
      logins: ["bob", "carol", "dave"],
      kind: "video",
    });
    await flush();
    const call = r.ok ? r.call : "";
    for (const n of [b, c, d] as Node[]) {
      await n.calls.accept("desktop", call);
      await flush();
    }
    const pairs = (n: Node) =>
      of(n, "pair")
        .map((p) => p.with)
        .sort();
    expect(pairs(a as Node)).toEqual(["bob", "carol", "dave"]);
    expect(pairs(b as Node)).toEqual(["alice", "carol", "dave"]);
    expect(pairs(d as Node)).toEqual(["alice", "bob", "carol"]);
    // The 3rd peer to join a device learns it has 3 peers (the mesh downgrades to 360p).
    expect(Math.max(...of(d as Node, "pair").map((p) => p.peers))).toBe(3);
    await (c as Node).calls.hangup("desktop", call);
    await flush();
    for (const n of [a, b, d] as Node[]) {
      expect(of(n, "unpair").map((u) => u.with)).toEqual(["carol"]);
      expect(lastUpdate(n)?.phase).toBe("connected");
    }
  });

  it("caps ICE at 64 per session in each direction", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    await flush();
    const sess = of(alice, "pair")[0]?.sess as string;
    await alice.calls.signal("desktop", call, sess, { type: "offer", sdp: sdp("a") });
    await flush();
    const cand = { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 };
    for (let i = 0; i < 64; i++) {
      expect(
        await alice.calls.signal("desktop", call, sess, { type: "ice", candidate: cand }),
      ).toEqual({ ok: true });
    }
    expect(
      await alice.calls.signal("desktop", call, sess, { type: "ice", candidate: cand }),
    ).toEqual({
      ok: false,
      error: "ice-limit",
    });
    // A peer that ignores the cap gets only 64 through.
    const raw = (alice.links.get("bob") as PeerLink).channel("call");
    for (let i = 0; i < 10; i++)
      raw.send(JSON.stringify({ t: "ice", call, sess, candidate: cand }));
    await flush();
    expect(of(bob, "signal").filter((s) => s.signal.type === "ice")).toHaveLength(64);
  });

  it("rate-limits frames and rings per contact, and drops oversize frames", async () => {
    const { alice, bob, call } = await ringBob();
    const raw = (alice.links.get("bob") as PeerLink).channel("call");
    const before = of(bob, "update").length;
    for (let i = 0; i < CALL_RATE_MAX + 50; i++) {
      raw.send(JSON.stringify({ t: "state", call, mic: true, cam: true, screen: false }));
    }
    raw.send(JSON.stringify({ t: "hangup", call }));
    await flush();
    // Over the cap, even the hangup was dropped: bob still rings.
    expect(lastUpdate(bob)?.phase).toBe("ringing");
    expect(of(bob, "update").length).toBe(before);
    await advance(10_000);
    raw.send(`{"t":"hangup","call":"${call}","pad":"${"x".repeat(80_000)}"}`);
    await flush();
    expect(lastUpdate(bob)?.phase).toBe("ringing");
    // Ring spam: at most RING_RATE_MAX rings a minute from one contact.
    await bob.calls.decline("desktop", call);
    await advance(10_000);
    let rang = 0;
    for (let i = 0; i < RING_RATE_MAX + 3; i++) {
      const id = `R${String(i).padStart(21, "0")}`;
      raw.send(
        JSON.stringify({
          t: "ring",
          call: id,
          from: "alice",
          kind: "audio",
          members: ["alice", "bob"],
        }),
      );
      await flush();
      if (bob.calls.status().calls.some((c) => c.call === id)) {
        rang++;
        await bob.calls.decline("desktop", id);
      }
    }
    expect(rang).toBe(RING_RATE_MAX - 1);
  });

  it("a ring whose sender is not the link's contact is dropped", async () => {
    const alice = await node("alice");
    const bob = await node("bob");
    mutual(alice, bob);
    linkBetween(alice, bob);
    const raw = (alice.links.get("bob") as PeerLink).channel("call");
    raw.send(
      JSON.stringify({
        t: "ring",
        call: "Q".repeat(22),
        from: "carol",
        kind: "audio",
        members: ["carol", "bob"],
      }),
    );
    await flush();
    expect(bob.events).toEqual([]);
  });

  it("allows one screen share per call, granted by the call creator", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    await flush();
    expect(await bob.calls.state("desktop", call, { mic: true, cam: false, screen: true })).toEqual(
      { ok: true },
    );
    await flush();
    expect(lastUpdate(alice)?.media.bob).toEqual({ mic: true, cam: false, screen: true });
    expect(
      await alice.calls.state("desktop", call, { mic: true, cam: true, screen: true }),
    ).toEqual({
      ok: false,
      error: "screen-busy",
    });
    // Bob stops: the slot is free again.
    await bob.calls.state("desktop", call, { mic: true, cam: false, screen: false });
    await flush();
    expect(
      await alice.calls.state("desktop", call, { mic: true, cam: true, screen: true }),
    ).toEqual({ ok: true });
  });

  it("serializes simultaneous share requests through the creator's daemon", async () => {
    const { a, b, c, call } = await threeWay();
    const on = { mic: true, cam: true, screen: true };
    const [rb, rc] = await Promise.all([
      b.calls.state("desktop", call, on),
      c.calls.state("desktop", call, on),
    ]);
    expect([rb.ok, rc.ok].filter(Boolean)).toHaveLength(1);
    expect(await a.calls.state("desktop", call, on)).toEqual({ ok: false, error: "screen-busy" });
    // The sharer leaving frees the slot.
    const sharer = rb.ok ? b : c;
    const other = rb.ok ? c : b;
    await sharer.calls.hangup("desktop", call);
    await flush();
    expect(await other.calls.state("desktop", call, on)).toEqual({ ok: true });
    // The history of whoever shared says a screen was shared.
    expect(sharer.store.callHistory(1)[0]).toMatchObject({ call, screen: true });
  });

  it("a share request the call host never answers fails as unreachable, not busy", async () => {
    const { b, c, call } = await threeWay();
    // alice (the host) drops off the network: her links swallow frames.
    for (const n of [b, c]) {
      const link = n.links.get("alice") as PeerLink;
      link.channel = () => ({ send() {}, onMessage() {} });
    }
    const claim = b.calls.state("desktop", call, { mic: true, cam: true, screen: true });
    await flush();
    await advance(SHARE_GRANT_TIMEOUT_MS);
    expect(await claim).toEqual({ ok: false, error: "share-unreachable" });
  });

  it("only the arbiter's word on the sharer counts", async () => {
    const { b, c, call } = await threeWay();
    // carol is not the creator: her sharer frame is ignored.
    (c.links.get("bob") as PeerLink)
      .channel("call")
      .send(JSON.stringify({ t: "sharer", call, login: "carol" }));
    await flush();
    expect(await b.calls.state("desktop", call, { mic: true, cam: true, screen: true })).toEqual({
      ok: true,
    });
  });

  it("ends the call when the owning device stops sending heartbeats", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    await flush();
    const beat = { mic: true, cam: true, screen: false };
    for (let i = 0; i < 6; i++) {
      await advance(10_000);
      expect(await alice.calls.state("desktop", call, beat)).toEqual({ ok: true });
      expect(await bob.calls.state("desktop", call, beat)).toEqual({ ok: true });
    }
    expect(of(alice, "ended")).toEqual([]);
    // Bob's device goes silent; alice keeps beating.
    for (let i = 0; i < 3; i++) {
      await advance(10_000);
      await alice.calls.state("desktop", call, beat);
    }
    await advance(CALL_LIVENESS_MS);
    expect(of(bob, "ended")[0]).toMatchObject({ call, reason: "completed" });
    expect(of(alice, "ended")[0]).toMatchObject({ call });
    expect(bob.calls.status().calls).toEqual([]);
  });

  it("a phone sharing its screen with its bridge up stays in the call without heartbeats, up to 2 h", async () => {
    const { alice, bob, call } = await ringBob();
    const phone = "remote:p1";
    await bob.calls.accept(phone, call);
    await flush();
    bridgeUp.add(phone);
    expect(await bob.calls.state(phone, call, { mic: true, cam: false, screen: true })).toEqual({
      ok: true,
    });
    // Android pauses JS timers in the background: no more heartbeats from the phone.
    for (let i = 0; i < 10; i++) {
      await beatFor(alice, call, CALL_LIVENESS_MS);
    }
    expect(of(bob, "ended")).toEqual([]);
    // ...but never past the cap.
    while (of(bob, "ended").length === 0 && clock < 1_000_000 + SCREEN_BRIDGE_MAX_MS + 120_000) {
      await beatFor(alice, call, CALL_LIVENESS_MS);
    }
    expect(of(bob, "ended")[0]).toMatchObject({ call });
    expect(clock - 1_000_000).toBeGreaterThanOrEqual(SCREEN_BRIDGE_MAX_MS);
  });

  it("the bridge going down ends a silent screen-sharing call at once", async () => {
    const { alice, bob, call } = await ringBob();
    const phone = "remote:p1";
    await bob.calls.accept(phone, call);
    await flush();
    bridgeUp.add(phone);
    await bob.calls.state(phone, call, { mic: true, cam: false, screen: true });
    await beatFor(alice, call, CALL_LIVENESS_MS * 3);
    expect(of(bob, "ended")).toEqual([]);
    // Another device dropping changes nothing.
    bob.calls.ownerDisconnected("remote:other");
    await flush();
    expect(of(bob, "ended")).toEqual([]);
    bridgeUp.delete(phone);
    bob.calls.ownerDisconnected(phone);
    await flush();
    expect(of(bob, "ended")[0]).toMatchObject({ call });
  });

  it("a locked bridge no longer keeps a silent screen-sharing call alive", async () => {
    const { alice, bob, call } = await ringBob();
    const phone = "remote:p1";
    await bob.calls.accept(phone, call);
    await flush();
    bridgeUp.add(phone);
    await bob.calls.state(phone, call, { mic: true, cam: false, screen: true });
    await beatFor(alice, call, CALL_LIVENESS_MS * 3);
    expect(of(bob, "ended")).toEqual([]);
    // The socket stays open but the device locked: the screen keep-alive ends now.
    bob.calls.ownerLocked(phone);
    await flush();
    expect(of(bob, "ended")[0]).toMatchObject({ call });
  });

  it("a sharer frame naming someone else ends the owner's screen keep-alive", async () => {
    const { alice, bob, call } = await ringBob();
    const phone = "remote:p1";
    await bob.calls.accept(phone, call);
    await flush();
    bridgeUp.add(phone);
    await bob.calls.state(phone, call, { mic: true, cam: false, screen: true });
    // The arbiter (alice, the creator) hands the slot to herself.
    (alice.links.get("bob") as PeerLink)
      .channel("call")
      .send(JSON.stringify({ t: "sharer", call, login: "alice" }));
    await flush();
    await beatFor(alice, call, CALL_LIVENESS_MS * 2);
    expect(of(bob, "ended")[0]).toMatchObject({ call });
  });

  it("the bridge alone does not keep a call alive without a screen share", async () => {
    const { bob, call } = await ringBob();
    const phone = "remote:p1";
    await bob.calls.accept(phone, call);
    await flush();
    bridgeUp.add(phone);
    await bob.calls.state(phone, call, { mic: true, cam: false, screen: true });
    await bob.calls.state(phone, call, { mic: true, cam: false, screen: false });
    await advance(CALL_LIVENESS_MS);
    await advance(CALL_LIVENESS_MS);
    expect(of(bob, "ended")[0]).toMatchObject({ call });
  });

  it("a fingerprint failure in a group drops only that member", async () => {
    const { a, b, c, call } = await threeWay();
    const sess = of(b, "pair").find((p) => p.with === "carol")?.sess as string;
    const forged = sdp("evil");
    const dtls = `sha-256 ${forged.match(/sha-256 (\S+)/)?.[1]?.toLowerCase()}`;
    const sig = c.key.sign(
      fingerprintSigningInput({
        t: "offer",
        call,
        sess,
        dtls: "sha-256 00",
        from: "carol",
        to: "bob",
      }),
    );
    (c.links.get("bob") as PeerLink)
      .channel("call")
      .send(JSON.stringify({ t: "offer", call, sess, sdp: forged, dtls, sig }));
    await flush();
    expect(of(b, "ended")).toEqual([]);
    expect(lastUpdate(b)?.status.carol).toBe("left");
    expect(lastUpdate(b)?.phase).toBe("connected");
    expect(of(b, "unpair").map((u) => u.with)).toEqual(["carol"]);
    expect(lastUpdate(a)?.phase).toBe("connected");
  });

  it("a group fingerprint drop tells the others, so they agree on the share arbiter", async () => {
    const { a, b, c, call } = await threeWay();
    // alice (the creator, so the arbiter) sends carol an offer with a forged fingerprint.
    const sess = of(a, "pair").find((p) => p.with === "carol")?.sess as string;
    const forged = sdp("evil");
    const dtls = `sha-256 ${forged.match(/sha-256 (\S+)/)?.[1]?.toLowerCase()}`;
    const sig = a.key.sign(
      fingerprintSigningInput({
        t: "offer",
        call,
        sess,
        dtls: "sha-256 00",
        from: "alice",
        to: "carol",
      }),
    );
    (a.links.get("carol") as PeerLink)
      .channel("call")
      .send(JSON.stringify({ t: "offer", call, sess, sdp: forged, dtls, sig }));
    await flush();
    expect(lastUpdate(c)?.status.alice).toBe("left");
    expect(b.inbox.map((m) => JSON.parse(m.text))).toContainEqual({
      t: "left",
      call,
      login: "alice",
    });
    // carol and bob now both pick bob as the arbiter: carol's share request is granted.
    expect(await c.calls.state("desktop", call, { mic: true, cam: true, screen: true })).toEqual({
      ok: true,
    });
  });

  it("ignores a left notice about the sender itself or a non-member", async () => {
    const { b, c, call } = await threeWay();
    const send = (login: string) =>
      (c.links.get("bob") as PeerLink)
        .channel("call")
        .send(JSON.stringify({ t: "left", call, login }));
    send("carol");
    send("zed");
    await flush();
    // Nothing changed for bob: alice is still in and grants his share.
    expect(await b.calls.state("desktop", call, { mic: true, cam: true, screen: true })).toEqual({
      ok: true,
    });
    expect(lastUpdate(b)?.status.alice).toBe("joined");
  });

  it("a device reporting its peer connection failed unpairs that peer and ends a 1:1", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    await flush();
    const sess = of(alice, "pair")[0]?.sess as string;
    expect(
      await alice.calls.signal("desktop", call, sess, { type: "state", state: "failed" }),
    ).toEqual({ ok: true });
    await flush();
    expect(of(alice, "unpair").map((u) => u.with)).toEqual(["bob"]);
    expect(of(alice, "ended")[0]?.call).toBe(call);
    expect(of(bob, "ended")[0]?.call).toBe(call);
    // The report is never relayed to the peer.
    expect(bob.inbox.some((m) => m.text.includes('"failed"'))).toBe(false);
  });

  it("a failed peer connection in a group drops only that peer", async () => {
    const { a, b, c, call } = await threeWay();
    const sess = of(a, "pair").find((p) => p.with === "carol")?.sess as string;
    await a.calls.signal("desktop", call, sess, { type: "state", state: "closed" });
    await flush();
    expect(lastUpdate(a)?.status.carol).toBe("left");
    expect(lastUpdate(a)?.phase).toBe("connected");
    expect(lastUpdate(b)?.phase).toBe("connected");
    expect(of(c, "unpair").map((u) => u.with)).toContain("alice");
  });

  it("blocking or removing a contact mid-call ends the call with them", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    await flush();
    befriend(alice, bob, "blocked");
    alice.calls.reconcile();
    await flush();
    expect(of(alice, "ended")[0]?.call).toBe(call);
    expect(alice.calls.status().calls).toEqual([]);
  });

  it("close() tells the devices the call ended and records it", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    await flush();
    alice.calls.close();
    await flush();
    expect(of(alice, "ended")[0]).toMatchObject({ call, reason: "completed" });
    expect(alice.store.callHistory(1)[0]).toMatchObject({ call, caller: "alice" });
    // Answered: the history knows when (the Calls page shows the talk time from it).
    expect(alice.store.callHistory(1)[0]?.answeredAt).toEqual(expect.any(Number));
    expect(alice.store.callHistory(1)[0]?.screen).toBeUndefined();
    expect(of(bob, "ended")[0]?.call).toBe(call);
  });

  it("caps offers and answers at 2 per session in each direction", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    await flush();
    const sess = of(alice, "pair")[0]?.sess as string;
    const offer = { type: "offer" as const, sdp: sdp("a") };
    expect(await alice.calls.signal("desktop", call, sess, offer)).toEqual({ ok: true });
    expect(await alice.calls.signal("desktop", call, sess, offer)).toEqual({ ok: true });
    expect(await alice.calls.signal("desktop", call, sess, offer)).toEqual({
      ok: false,
      error: "rate-limited",
    });
    await flush();
    expect(of(bob, "signal")).toHaveLength(2);
    // A peer replaying signed offers past the cap: dropped.
    const sent = bob.inbox.filter((m) => m.text.includes('"offer"'));
    const raw = (alice.links.get("bob") as PeerLink).channel("call");
    raw.send(sent[0]?.text as string);
    await flush();
    expect(of(bob, "signal")).toHaveLength(2);
  });

  it("caps media-state frames at 5 a second per session in each direction", async () => {
    const { alice, bob, call } = await ringBob();
    await bob.calls.accept("desktop", call);
    await flush();
    const raw = (alice.links.get("bob") as PeerLink).channel("call");
    const before = of(bob, "update").length;
    for (let i = 0; i < 9; i++) {
      raw.send(JSON.stringify({ t: "state", call, mic: i % 2 === 0, cam: true, screen: false }));
    }
    await flush();
    expect(of(bob, "update").length - before).toBe(5);
    await advance(1_000);
    raw.send(JSON.stringify({ t: "state", call, mic: false, cam: false, screen: false }));
    await flush();
    expect(lastUpdate(bob)?.media.alice).toEqual({ mic: false, cam: false, screen: false });
    const m = { mic: true, cam: true, screen: false };
    for (let i = 0; i < 5; i++) {
      expect(await bob.calls.state("desktop", call, m)).toEqual({ ok: true });
    }
    expect(await bob.calls.state("desktop", call, m)).toEqual({
      ok: false,
      error: "rate-limited",
    });
  });

  it("a ring lists only the members who are our own contacts, and accepts go only to them", async () => {
    const [a, b, c] = (await Promise.all(["alice", "bob", "carol"].map(node))) as Node[];
    mutual(a as Node, b as Node);
    mutual(a as Node, c as Node);
    // bob and carol do not know each other.
    const r = await (a as Node).calls.start("desktop", { logins: ["bob", "carol"], kind: "audio" });
    await flush();
    const call = r.ok ? r.call : "";
    expect(lastUpdate(b as Node)?.members).toEqual(["alice", "bob"]);
    await (b as Node).calls.accept("desktop", call);
    await flush();
    expect((c as Node).inbox.filter((m) => m.from === "bob")).toEqual([]);
  });
});

/** Advances the clock in 10 s steps with `n`'s desktop beating, as a live renderer does. */
async function beatFor(n: Node, call: string, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 10_000) {
    await advance(10_000);
    await n.calls.state("desktop", call, { mic: true, cam: true, screen: false });
  }
}

async function threeWay() {
  const [a, b, c] = (await Promise.all(["alice", "bob", "carol"].map(node))) as [Node, Node, Node];
  mutual(a, b, c);
  const r = await a.calls.start("desktop", { logins: ["bob", "carol"], kind: "video" });
  await flush();
  const call = r.ok ? r.call : "";
  await b.calls.accept("desktop", call);
  await flush();
  await c.calls.accept("desktop", call);
  await flush();
  return { a, b, c, call };
}

describe("moving a call between my own devices (handoff)", () => {
  /** alice (desktop) and bob (phone1) in a connected call; alice's phone is connected too. */
  async function connected() {
    const { alice, bob, call, owner } = await ringBob();
    await bob.calls.accept("remote:phone1", call);
    await flush();
    bridgeUp.add("remote:alicePhone");
    return { alice, bob, call, owner };
  }

  it("moves the call: new pairs for the new device, a handoff frame to the peer, no ring, one history row", async () => {
    const { alice, bob, call, owner } = await connected();
    await alice.calls.state("desktop", call, { mic: false, cam: true, screen: false });
    const r = await alice.calls.handoff("remote:alicePhone", call);
    await flush();
    if (!r.ok) throw new Error(r.error);
    // The state to carry over; a candidate token, not yet the owner.
    expect(r).toMatchObject({ kind: "video", media: { mic: false, cam: true, screen: false } });
    expect(r.owner).not.toBe(owner);
    expect(lastUpdate(alice)).toMatchObject({ owner, device: "desktop", handoff: true });
    const pair = of(alice, "pair").at(-1);
    expect(pair).toMatchObject({ owner: r.owner, with: "bob", offerer: true, handoff: true });
    expect(pair?.sess).not.toBe(of(alice, "pair")[0]?.sess);
    // Bob's daemon was told, reset its session and pushed a replacement pair, with no ring.
    expect(bob.inbox.some((m) => JSON.parse(m.text).t === "handoff")).toBe(true);
    expect(of(bob, "pair").at(-1)).toMatchObject({ with: "alice", offerer: false, handoff: true });
    expect(bob.notes).toEqual(["@alice is calling"]);
    // The new device signals; the offer reaches bob signed as before.
    expect(
      await alice.calls.signal("remote:alicePhone", call, pair?.sess as string, {
        type: "offer",
        sdp: sdp("new"),
      }),
    ).toEqual({ ok: true });
    await flush();
    expect(of(bob, "signal").at(-1)).toMatchObject({ from: "alice", signal: { type: "offer" } });
    // Done: the owner token moves, the old device hears "moved", the view says phone.
    expect(await alice.calls.handoffDone("remote:alicePhone", call, true)).toEqual({ ok: true });
    expect(of(alice, "moved")).toEqual([{ type: "moved", call, owner, to: "phone" }]);
    expect(lastUpdate(alice)).toMatchObject({ owner: r.owner, device: "phone" });
    expect(lastUpdate(alice)?.handoff).toBeUndefined();
    // The old device may no longer signal; the new one may.
    expect(
      await alice.calls.signal("desktop", call, pair?.sess as string, {
        type: "ice",
        candidate: {
          candidate: "candidate:1 1 udp 1 10.0.0.1 9 typ host",
          sdpMid: "0",
          sdpMLineIndex: 0,
        },
      }),
    ).toEqual({ ok: false, error: "not-owner" });
    // One history row only, written when the call ends.
    await alice.calls.hangup("remote:alicePhone", call);
    await flush();
    expect(alice.store.callHistory(10).filter((h) => h.call === call)).toHaveLength(1);
  });

  it("refuses a device that is not connected, the current holder, and a call that is not connected", async () => {
    const { alice, call } = await connected();
    expect(await alice.calls.handoff("remote:stranger", call)).toEqual({
      ok: false,
      error: "not-owner",
    });
    expect(await alice.calls.handoff("desktop", call)).toEqual({ ok: false, error: "bad-state" });
    expect(await alice.calls.handoff("remote:alicePhone", "z".repeat(22))).toEqual({
      ok: false,
      error: "unknown-call",
    });
    const ringing = await alice.calls.start("desktop", { logins: ["bob"], kind: "audio" });
    expect(ringing).toMatchObject({ ok: false, error: "busy" });
  });

  it("refuses a second handoff while one is pending, and caps handoffs per call", async () => {
    const { alice, call } = await connected();
    bridgeUp.add("remote:other");
    const first = await alice.calls.handoff("remote:alicePhone", call);
    expect(first.ok).toBe(true);
    expect(await alice.calls.handoff("remote:other", call)).toEqual({ ok: false, error: "busy" });
    await alice.calls.handoffDone("remote:alicePhone", call, true);
    // Ping-pong is capped.
    let result = first;
    for (let i = 1; i < HANDOFF_PER_CALL_MAX + 1; i++) {
      const from = i % 2 === 1 ? "desktop" : "remote:alicePhone";
      result = await alice.calls.handoff(from, call);
      if (!result.ok) break;
      await alice.calls.handoffDone(from, call, true);
    }
    expect(result).toEqual({ ok: false, error: "rate-limited" });
  });

  it("only the pending device may finish the handoff", async () => {
    const { alice, call } = await connected();
    await alice.calls.handoff("remote:alicePhone", call);
    expect(await alice.calls.handoffDone("desktop", call, true)).toEqual({
      ok: false,
      error: "bad-state",
    });
    expect(of(alice, "moved")).toEqual([]);
  });

  it("falls back to the old device when the new one does not connect within the timeout", async () => {
    const { alice, bob, call, owner } = await connected();
    const r = await alice.calls.handoff("remote:alicePhone", call);
    await flush();
    const pairsBefore = of(alice, "pair").length;
    await advance(HANDOFF_TIMEOUT_MS + 1);
    expect(of(alice, "handoff-failed")).toEqual([
      { type: "handoff-failed", call, owner: r.ok ? r.owner : "" },
    ]);
    // The old device gets fresh legs back under its own token; the call is still its own.
    const back = of(alice, "pair").slice(pairsBefore).at(-1);
    expect(back).toMatchObject({ owner, with: "bob", handoff: true });
    expect(of(bob, "pair").at(-1)).toMatchObject({ with: "alice", handoff: true });
    expect(lastUpdate(alice)).toMatchObject({ owner, device: "desktop" });
    expect(lastUpdate(alice)?.handoff).toBeUndefined();
    expect(lastUpdate(alice)?.phase).toBe("connected");
    // The late "done" of the failed device changes nothing.
    expect(await alice.calls.handoffDone("remote:alicePhone", call, true)).toEqual({
      ok: false,
      error: "bad-state",
    });
  });

  it("falls back at once when the new device says it failed or its bridge goes away", async () => {
    const { alice, call, owner } = await connected();
    await alice.calls.handoff("remote:alicePhone", call);
    expect(await alice.calls.handoffDone("remote:alicePhone", call, false)).toEqual({ ok: true });
    expect(of(alice, "handoff-failed")).toHaveLength(1);
    await alice.calls.handoff("remote:alicePhone", call);
    alice.calls.ownerDisconnected("remote:alicePhone");
    expect(of(alice, "handoff-failed")).toHaveLength(2);
    expect(lastUpdate(alice)).toMatchObject({ owner });
  });

  it("ignores the old device's failed-connection reports while the legs are being swapped", async () => {
    const { alice, call } = await connected();
    const sess = of(alice, "pair")[0]?.sess as string;
    await alice.calls.handoff("remote:alicePhone", call);
    expect(
      await alice.calls.signal("desktop", call, sess, { type: "state", state: "failed" }),
    ).toEqual({ ok: true });
    expect(lastUpdate(alice)?.phase).toBe("connected");
  });

  it("a handoff frame from a non-member, an unjoined member or past the cap is ignored", async () => {
    const { alice, bob, call } = await connected();
    const pairs = of(bob, "pair").length;
    const frame = JSON.stringify({ t: "handoff", call });
    const link = alice.links.get("bob") as PeerLink;
    for (let i = 0; i < HANDOFF_PER_MEMBER_MAX + 3; i++) link.channel("call").send(frame);
    await flush();
    expect(of(bob, "pair").length - pairs).toBe(HANDOFF_PER_MEMBER_MAX);
  });

  it("swaps every leg in a group call", async () => {
    const alice = await node("alice");
    const bob = await node("bob");
    const carol = await node("carol");
    mutual(alice, bob, carol);
    const r = await alice.calls.start("desktop", { logins: ["bob", "carol"], kind: "audio" });
    await flush();
    if (!r.ok) throw new Error(r.error);
    await bob.calls.accept("remote:b", r.call);
    await carol.calls.accept("remote:c", r.call);
    await flush();
    bridgeUp.add("remote:alicePhone");
    const h = await alice.calls.handoff("remote:alicePhone", r.call);
    await flush();
    if (!h.ok) throw new Error(h.error);
    const fresh = of(alice, "pair").filter((p) => p.owner === h.owner);
    expect(fresh.map((p) => p.with).sort()).toEqual(["bob", "carol"]);
    expect(of(bob, "pair").at(-1)).toMatchObject({ with: "alice", handoff: true });
    expect(of(carol, "pair").at(-1)).toMatchObject({ with: "alice", handoff: true });
  });

  it("move-request asks the other kind of device: a push for the phone, an event for the laptop", async () => {
    const { alice, call } = await connected();
    expect(await alice.calls.moveRequest("desktop", call)).toEqual({ ok: true });
    expect(of(alice, "move-request")).toEqual([{ type: "move-request", call, to: "phone" }]);
    expect(alice.notes.at(-1)).toMatch(/tap to join/i);
    // The handoff note is not a ring.
    expect(alice.rings.at(-1)).toBeUndefined();
    expect(await alice.calls.moveRequest("remote:alicePhone", call)).toEqual({
      ok: false,
      error: "not-owner",
    });
  });
});
