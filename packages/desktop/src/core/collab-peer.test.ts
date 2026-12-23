import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CollabStore,
  createSqliteCollabStore,
  type DeviceKey,
  type GithubClient,
  loadOrCreateDeviceKey,
  type PeerLink,
  type PeerLinksDeps,
  sshMailbox,
} from "@jarvis/platform";
import { parseInviteUri } from "@jarvis/wire";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPartyline } from "@jarvis/partyline-host";
import { type ChatService, type ChatUpdate, createChatService } from "./collab-chat.js";
import {
  type CardPolicy,
  type PeerStatusHooks,
  type FixReply,
  parseCtl,
  type RoomReply,
} from "./collab-peer.js";
import type { ContactStatus } from "./collab-status.js";
import { type CollabService, createCollabService, randomInviteNonce } from "./collab-service.js";
import type { NetworkSettings } from "./collab-relays.js";
import { createRoomsHost } from "./rooms-host.js";
import { createRoomsMember } from "./rooms-member.js";
import { createRoomsRemote, type RoomsRemote } from "./rooms-remote.js";
import { createRoomsTunnelHost } from "./rooms-tunnel-host.js";

// ---- an in-memory network standing in for rendezvous + WebRTC ------------

type Rv = "connecting" | "ready" | "offline";
type End = {
  owner: Node;
  remote: PeerLink["remote"];
  peer?: End;
  closed: boolean;
  handlers: Map<string, (t: string) => void>;
  backlog: Map<string, string[]>;
  closeCbs: (() => void)[];
};
type Node = {
  name: string;
  key: DeviceKey;
  deps: PeerLinksDeps;
  incoming?: (l: PeerLink) => void;
  online: boolean;
  muted: boolean;
  rvState: Rv;
  rvCbs: ((s: Rv, reason?: string) => void)[];
  /** Open links other nodes dialed to this one, by their mailbox. */
  inbound: Map<string, { end: End; link: PeerLink }>;
};

class Net {
  nodes = new Map<string, Node>();
  keys = new Map<string, string[]>();
  gate: Promise<void> = Promise.resolve();
  closes = 0;
  fresh = 0;
  connects = 0;
  /** GitHub lookups fail (rate limit, offline). */
  githubDown = false;
  /** Lookups of this login wait for the gate (a slow network). */
  gateLogin: string | undefined;
  githubGate: Promise<void> = Promise.resolve();
  /** The token each lookup carried. */
  tokens: (string | undefined)[] = [];
  /** Like the real PeerLinks: dialing a peer that already holds an open link to us reuses it. */
  reuse = false;
  /** Every relay socket a node opened (the fake rendezvous), and every signaling send. */
  sockets: { owner: string; url: string; closed: boolean }[] = [];
  sends: { from: string; url: string; to: string }[] = [];
  /** Nodes whose ctl messages lose their `relay` field (a Jarvis from before relays). */
  stripRelay = new Set<string>();
  /** Relays whose sends answer "offline" (the recipient is not there). */
  offlineVia = new Set<string>();
  open?: () => void;
  hold(): void {
    this.gate = new Promise((r) => {
      this.open = r;
    });
  }
  release(): void {
    this.open?.();
  }
}

function deliver(to: End, label: string, text: string): void {
  if (to.closed || to.owner.muted) return;
  const h = to.handlers.get(label);
  if (h) h(text);
  else to.backlog.set(label, [...(to.backlog.get(label) ?? []), text]);
}

function api(end: End, net: Net): PeerLink {
  const close = (): void => {
    for (const e of [end, end.peer]) {
      if (!e || e.closed) continue;
      e.closed = true;
      net.closes++;
      for (const cb of e.closeCbs) cb();
    }
  };
  return {
    remote: end.remote,
    localMbox: end.owner.key.mbox,
    close,
    onClose: (cb) => end.closeCbs.push(cb),
    channel: (label) => ({
      send(text) {
        if (end.closed) throw new Error("closed");
        const to = end.peer as End;
        let out = text;
        if (label === "ctl" && net.stripRelay.has(end.owner.name)) {
          const { relay: _relay, ...rest } = JSON.parse(text) as Record<string, unknown>;
          out = JSON.stringify(rest);
        }
        queueMicrotask(() => deliver(to, label, out));
      },
      onMessage(cb) {
        end.handlers.set(label, cb);
        for (const t of end.backlog.get(label) ?? []) cb(t);
        end.backlog.delete(label);
      },
    }),
  };
}

const newEnd = (owner: Node, remote: PeerLink["remote"]): End => ({
  owner,
  remote,
  closed: false,
  handlers: new Map(),
  backlog: new Map(),
  closeCbs: [],
});

function makeTimers() {
  type H = { fn: () => void; ms: number; on: boolean };
  const hs: H[] = [];
  return {
    timers: {
      setInterval: (fn: () => void, ms: number) => {
        const h = { fn, ms, on: true };
        hs.push(h);
        return h;
      },
      clearInterval: (h: unknown) => {
        (h as H).on = false;
      },
      setTimeout: (fn: () => void, ms: number) => {
        const h = { fn, ms: -ms, on: true };
        hs.push(h);
        return h;
      },
      clearTimeout: (h: unknown) => {
        (h as H).on = false;
      },
    },
    fire(ms: number) {
      for (const h of [...hs]) if (h.on && h.ms === ms) h.fn();
    },
    fireTimeout(ms: number) {
      for (const h of [...hs]) {
        if (h.on && h.ms === -ms) {
          h.on = false;
          h.fn();
        }
      }
    },
  };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r));
};

// ---- harness ----------------------------------------------------------------

const T0 = 1_700_000_000_000;
const FAKE_HOME = "ws://fake/v1/mailbox";
const clock = { t: T0 };
const dirs: string[] = [];
const stores: CollabStore[] = [];

type Svc = {
  name: string;
  svc: CollabService;
  store: CollabStore;
  node: () => Node;
  pushes: unknown[];
  notified: string[];
  timers: ReturnType<typeof makeTimers>;
  links: () => ReturnType<NonNullable<PeerLinksDepsFactory>>;
  home: string;
  dbPath: string;
};
type PeerLinksDepsFactory = (d: PeerLinksDeps) => {
  connect(
    mbox: string,
    hint?: Parameters<PeerLinksDeps["resolveContact"]>[0] | unknown,
  ): Promise<PeerLink>;
};

async function mk(
  net: Net,
  name: string,
  opts: {
    home?: string;
    dbPath?: string;
    start?: boolean;
    homeRelay?: string;
    network?: NetworkSettings;
    tailscaleRelay?: () => { url: string } | undefined;
    onLink?: (l: PeerLink) => void;
    roomsCtl?: NonNullable<Parameters<typeof createCollabService>[0]["roomsCtl"]>;
    cards?: CardPolicy;
    status?: PeerStatusHooks;
  } = {},
): Promise<Svc> {
  const home = opts.home ?? (await mkdtemp(join(tmpdir(), `peer-${name}-`)));
  if (!opts.home) dirs.push(home);
  await writeFile(
    join(home, "github-token.json"),
    JSON.stringify({
      token: "t",
      login: name,
      avatarUrl: "x",
      keyPublished: true,
    }),
  );
  const key = await loadOrCreateDeviceKey(home);
  net.keys.set(name, [key.publicSsh]);
  const dbPath = opts.dbPath ?? ":memory:";
  const store = createSqliteCollabStore(dbPath);
  stores.push(store);
  const github = {
    signingKeysOf: async (login: string, o?: { fresh?: boolean; token?: string }) => {
      net.tokens.push(o?.token);
      if (o?.fresh && net.gateLogin === login.toLowerCase()) await net.githubGate;
      if (net.githubDown) throw new Error("HTTP 403");
      if (o?.fresh) net.fresh++;
      return net.keys.get(login.toLowerCase()) ?? [];
    },
  } as unknown as GithubClient;
  const pushes: unknown[] = [];
  const notified: string[] = [];
  const timers = makeTimers();
  let node: Node | undefined;
  let linksApi: ReturnType<PeerLinksDepsFactory> | undefined;
  const svc = createCollabService({
    ...(opts.onLink ? { onLink: opts.onLink } : {}),
    ...(opts.roomsCtl ? { roomsCtl: opts.roomsCtl } : {}),
    ...(opts.cards ? { cards: opts.cards } : {}),
    ...(opts.status ? { status: opts.status } : {}),
    dir: home,
    store,
    github,
    hostname: () => "h",
    now: () => clock.t,
    randomNonce: randomInviteNonce,
    push: (u) => pushes.push(u),
    network: opts.network ?? { rendezvousUrl: opts.homeRelay ?? FAKE_HOME },
    ...(opts.tailscaleRelay ? { tailscaleRelay: opts.tailscaleRelay } : {}),
    notifyRequest: (l) => notified.push(l),
    peer: {
      timers: timers.timers,
      createRendezvous: ({ url }) => {
        net.sockets.push({ owner: name, url, closed: false });
        const sock = net.sockets[net.sockets.length - 1] as Net["sockets"][number];
        return {
          send: async (to) => {
            net.sends.push({ from: name, url, to });
            return net.offlineVia.has(url) ? "offline" : "sent";
          },
          onDeliver: () => () => undefined,
          onState: (cb) => {
            node?.rvCbs.push(cb);
            return () => undefined;
          },
          iceServers: () => [],
          state: () => ({ state: node?.rvState ?? "connecting" }),
          close: () => {
            sock.closed = true;
          },
        };
      },
      createLinks: (deps) => {
        node = {
          name,
          key: deps.key,
          deps,
          online: true,
          muted: false,
          rvState: "ready",
          rvCbs: [],
          inbound: new Map(),
        };
        net.nodes.set(deps.key.mbox, node);
        const me = node;
        linksApi = {
          async connect(mbox, hint) {
            // Like the real PeerLinks: the contact is resolved when the dial starts.
            const mine =
              me.deps.resolveContact(mbox) ?? (hint as { login: string; fp: string } | undefined);
            const hinted = me.deps.resolveContact(mbox) === undefined;
            await net.gate;
            net.connects++;
            const target = net.nodes.get(mbox);
            if (!target?.online || !me.online) throw new Error("offline");
            if (!mine) throw new Error("unknown");
            const theirs = target.deps.resolveContact(me.key.mbox);
            let theirRemote: PeerLink["remote"];
            if (theirs)
              theirRemote = {
                login: theirs.login,
                fp: theirs.fp,
                mbox: me.key.mbox,
              };
            else {
              // The real PeerLinks drops a stranger's offer without a live invite nonce.
              const nonce = (mine as { nonce?: string }).nonce;
              const login = me.deps.self()?.login ?? "";
              if (nonce === undefined || !(await target.deps.strangerOfferAllowed(nonce, login)))
                throw new Error("rejected");
              const keys = await target.deps.resolveStranger(login);
              if (!keys.some((k) => sshMailbox(k) === me.key.mbox)) throw new Error("rejected");
              theirRemote = {
                login,
                fp: me.key.fp,
                mbox: me.key.mbox,
                stranger: true,
              };
            }
            const held = me.inbound.get(mbox);
            if (net.reuse && held && !held.end.closed) return held.link;
            // Like the real PeerLinks: a link dialled on a hint is a stranger link.
            const a = newEnd(me, {
              login: mine.login,
              fp: mine.fp,
              mbox,
              ...(hinted ? { stranger: true } : {}),
            });
            const b = newEnd(target, theirRemote);
            a.peer = b;
            b.peer = a;
            const bLink = api(b, net);
            target.inbound.set(me.key.mbox, { end: b, link: bLink });
            target.incoming?.(bLink);
            return api(a, net);
          },
        };
        return {
          connect: (m, h) => linksApi?.connect(m, h) as Promise<PeerLink>,
          onIncoming: (cb) => {
            me.incoming = cb;
          },
          promote: (mbox) => {
            const r = me.inbound.get(mbox)?.end.remote;
            if (r && !me.inbound.get(mbox)?.end.closed) delete r.stranger;
          },
          closeAll: () => {
            me.online = false;
          },
        };
      },
    },
  });
  if (opts.start !== false) await svc.start();
  return {
    name,
    svc,
    store,
    node: () => node as Node,
    pushes,
    notified,
    timers,
    links: () => linksApi as ReturnType<PeerLinksDepsFactory>,
    home,
    dbPath,
  };
}

afterEach(async () => {
  clock.t = T0;
  for (const s of stores.splice(0)) {
    try {
      s.close();
    } catch {
      // already closed
    }
  }
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const stateOf = (s: Svc, login: string) => s.store.contact(login)?.state;
const inviteFrom = async (s: Svc): Promise<string> => (await s.svc.createInvite({})).uri;

describe("collab-peer: contact handshake", () => {
  it("request, card, approve, both active", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    const uri = await inviteFrom(a);
    expect((await b.svc.acceptInvite({ uri })).ok).toBe(true);
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const [card] = await a.svc.requests();
    expect(card).toMatchObject({ login: "bob", displayLogin: "bob" });
    expect(a.notified).toEqual(["bob"]);
    expect(a.pushes).toContainEqual({ requests: [card] });
    expect(stateOf(b, "alice")).toBe("pending-outgoing");

    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    expect(stateOf(a, "bob")).toBe("active");
    expect(a.store.contact("bob")?.roles).toEqual({});
    expect(await a.svc.requests()).toEqual([]);
    expect(a.store.outbox()).toEqual([]);
    expect(b.store.outbox()).toEqual([]);
  });

  it("approving an already-known contact keeps their roles", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const card = a.store.pendingRequest("bob");
    a.store.upsertContact({
      login: "bob",
      displayLogin: "bob",
      fp: card?.fp ?? "",
      mbox: card?.mbox ?? "",
      state: "pending-incoming",
      roles: { "github.com/a/b": "agent-chat" },
      addedAt: 1,
    });
    await a.svc.approve({ login: "bob" });
    expect(a.store.contact("bob")?.roles).toEqual({ "github.com/a/b": "agent-chat" });
  });

  it("decline removes both sides' pending contact", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.decline({ login: "bob" });
    await vi.waitFor(() => expect(b.store.contact("alice")).toBeUndefined());
    expect(a.store.contact("bob")).toBeUndefined();
    expect(await a.svc.requests()).toEqual([]);
  });

  it("mutual invites accepted at once: no card, both active", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    const uriA = await inviteFrom(a);
    const uriB = await inviteFrom(b);
    net.hold();
    const pa = a.svc.acceptInvite({ uri: uriB });
    const pb = b.svc.acceptInvite({ uri: uriA });
    await settle();
    expect(stateOf(a, "bob")).toBe("pending-outgoing");
    expect(stateOf(b, "alice")).toBe("pending-outgoing");
    net.release();
    await Promise.all([pa, pb]);
    await vi.waitFor(() => {
      expect(stateOf(a, "bob")).toBe("active");
      expect(stateOf(b, "alice")).toBe("active");
    });
    expect(a.store.pendingRequests()).toEqual([]);
    expect(b.store.pendingRequests()).toEqual([]);
    expect(a.notified).toEqual([]);
    expect(b.notified).toEqual([]);
  });

  it("mutual invites one after the other: accepting their invite approves their request", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const r = await a.svc.acceptInvite({ uri: await inviteFrom(b) });
    expect(r.ok).toBe(true);
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    expect(stateOf(a, "bob")).toBe("active");
    expect(await a.svc.requests()).toEqual([]);
  });

  it("a replayed request creates no second card and costs alice no GitHub lookup", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    const d = await mk(net, "dave");
    const uri = await inviteFrom(a);
    await b.svc.acceptInvite({ uri });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));

    // A spent invite no longer lets a stranger's offer through at all: dave's
    // dial is dropped before alice looks anything up, so she creates no card
    // and answers nothing. His request stays queued (and is given up after 7 days).
    const lookups = net.fresh;
    await d.svc.acceptInvite({ uri });
    await settle();
    expect(net.fresh).toBe(lookups + 1); // dave's own preview of the link; alice made none
    expect(await a.svc.requests()).toEqual([]);
    expect(a.store.contact("dave")).toBeUndefined();
    expect(a.notified).toEqual(["bob"]);
    expect(stateOf(d, "alice")).toBe("pending-outgoing");
    expect(d.store.outbox()).toHaveLength(1);
  });

  it("a request over an expired invite is dropped before any lookup", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const d = await mk(net, "dave");
    const uri = (await a.svc.createInvite({ ttlDays: 1 })).uri;
    net.hold();
    const p = d.svc.acceptInvite({ uri });
    await settle();
    clock.t += 2 * 86_400_000;
    net.release();
    await p;
    await settle();
    expect(await a.svc.requests()).toEqual([]);
    expect(a.store.contact("dave")).toBeUndefined();
    expect(stateOf(d, "alice")).toBe("pending-outgoing");
    clock.t -= 2 * 86_400_000;
  });

  it("a blocked requester is dropped silently", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    const uri = await inviteFrom(a);
    await b.svc.acceptInvite({ uri });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.block({ login: "bob" });
    expect(await a.svc.requests()).toEqual([]);
    expect(stateOf(a, "bob")).toBe("blocked");
    // bob asks again with the same, still valid invite.
    await b.svc.removeContact({ login: "alice" });
    await b.svc.acceptInvite({ uri });
    await settle();
    expect(await a.svc.requests()).toEqual([]);
    expect(a.notified).toEqual(["bob"]);
    expect(stateOf(b, "alice")).toBe("pending-outgoing");
  });

  it("an offline inviter: queued in the outbox, delivered when it comes online", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    const uri = await inviteFrom(a);
    a.node().online = false;
    await b.svc.acceptInvite({ uri });
    await settle();
    expect(b.store.outbox()).toHaveLength(1);
    expect(b.store.outbox()[0]).toMatchObject({ kind: "contact-request" });
    expect(await a.svc.requests()).toEqual([]);

    a.node().online = true;
    // The retry is held back 60 s; the next 60 s pass after that delivers it.
    b.timers.fire(60_000);
    await settle();
    expect(await a.svc.requests()).toEqual([]);
    clock.t += 61_000;
    b.timers.fire(60_000);
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    // Still queued: a request is only done once alice answers it.
    expect(b.store.outbox()).toHaveLength(1);
  });

  it("the outbox also retries when the rendezvous reconnects, and drops after 7 days", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    const uri = await inviteFrom(a);
    a.node().online = false;
    await b.svc.acceptInvite({ uri });
    await settle();
    expect(b.store.outbox()).toHaveLength(1);
    a.node().online = true;
    for (const cb of b.node().rvCbs) cb("ready");
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));

    const c = await mk(net, "carol");
    a.node().online = false;
    await c.svc.acceptInvite({ uri: await inviteFrom(a) });
    await settle();
    expect(c.store.outbox()).toHaveLength(1);
    clock.t += 8 * 86_400_000;
    c.timers.fire(60_000);
    await settle();
    expect(c.store.outbox()).toEqual([]);
    clock.t -= 8 * 86_400_000;
  });

  it("restart keeps request cards", async () => {
    const net = new Net();
    const a = await mk(net, "alice", {
      dbPath: join(await mkdtemp(join(tmpdir(), "peer-db-")), "c.db"),
    });
    dirs.push(join(a.dbPath, ".."));
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    a.svc.stop();
    a.store.close();
    const a2 = await mk(net, "alice", { home: a.home, dbPath: a.dbPath });
    expect((await a2.svc.requests()).map((r) => r.login)).toEqual(["bob"]);
    await a2.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
  });
});

describe("collab-peer: presence", () => {
  it("online after a pong, offline after 50 s without one", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    expect(await a.svc.presence()).toEqual({ bob: "offline" });

    a.timers.fire(20_000);
    await vi.waitFor(async () => expect(await a.svc.presence()).toEqual({ bob: "online" }));
    expect(a.pushes).toContainEqual({ presence: { bob: "online" } });

    b.node().muted = true; // bob stops answering
    clock.t += 51_000;
    a.timers.fire(5_000);
    expect(await a.svc.presence()).toEqual({ bob: "offline" });
    expect(a.pushes).toContainEqual({ presence: { bob: "offline" } });
  });

  it("a closed link marks the contact offline at once", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    a.timers.fire(20_000);
    await vi.waitFor(async () => expect(await a.svc.presence()).toEqual({ bob: "online" }));
    await a.svc.block({ login: "bob" });
    expect(await a.svc.presence()).toEqual({});
  });
});

describe("collab-peer: presence statuses", () => {
  async function pair(aStatus?: PeerStatusHooks, bStatus?: PeerStatusHooks) {
    const net = new Net();
    const a = await mk(net, "alice", aStatus ? { status: aStatus } : {});
    const b = await mk(net, "bob", bStatus ? { status: bStatus } : {});
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    a.timers.fire(20_000);
    b.timers.fire(20_000);
    return { a, b };
  }
  const hooks = (wire: ContactStatus) => {
    const h = { current: wire, changes: 0 };
    return {
      h,
      hooks: {
        wire: () => h.current,
        onChange: () => {
          h.changes++;
        },
      } satisfies PeerStatusHooks,
    };
  };

  it("a contact receives our status and message, and its changes", async () => {
    const alice = hooks({ status: "ooo", message: { emoji: "🌴", text: "Back on Sunday" } });
    const bob = hooks({ status: "available" });
    const { a, b } = await pair(alice.hooks, bob.hooks);
    await vi.waitFor(() =>
      expect(b.svc.contactStatuses()).toEqual({
        alice: { status: "ooo", message: { emoji: "🌴", text: "Back on Sunday" } },
      }),
    );
    expect(bob.h.changes).toBeGreaterThan(0);
    await vi.waitFor(() =>
      expect(a.svc.contactStatuses()).toEqual({ bob: { status: "available" } }),
    );
    alice.h.current = { status: "busy" };
    a.svc.broadcastStatus();
    await vi.waitFor(() => expect(b.svc.contactStatuses()).toEqual({ alice: { status: "busy" } }));
  });

  it("appear offline: a contact sees offline, the link stays reachable", async () => {
    const alice = hooks({ status: "offline" });
    const bob = hooks({ status: "available" });
    const { a, b } = await pair(alice.hooks, bob.hooks);
    await vi.waitFor(async () => expect(await a.svc.presence()).toEqual({ bob: "online" }));
    // Bob's pings get answered (alice knows bob speaks statuses) but he shows her offline.
    b.timers.fire(20_000);
    await vi.waitFor(() => expect(b.svc.reachable("alice")).toBe(true));
    expect(await b.svc.presence()).toEqual({ alice: "offline" });
    expect(b.svc.contactStatuses()).toEqual({});
    // Back to Available: shown online at once.
    alice.h.current = { status: "available" };
    a.svc.broadcastStatus();
    await vi.waitFor(async () => expect(await b.svc.presence()).toEqual({ alice: "online" }));
  });

  it("an older peer (no statuses) is shown plain online, and sees appear offline as offline", async () => {
    const alice = hooks({ status: "available" });
    const { a, b } = await pair(alice.hooks, undefined);
    await vi.waitFor(async () => expect(await a.svc.presence()).toEqual({ bob: "online" }));
    expect(a.svc.contactStatuses()).toEqual({});
    await vi.waitFor(async () => expect(await b.svc.presence()).toEqual({ alice: "online" }));
    // Alice appears offline: bob's Jarvis does not know statuses, so his pings go unanswered.
    alice.h.current = { status: "offline" };
    a.svc.broadcastStatus();
    clock.t += 51_000;
    b.timers.fire(20_000);
    b.timers.fire(5_000);
    await vi.waitFor(async () => expect(await b.svc.presence()).toEqual({ alice: "offline" }));
    // Alice still sees bob.
    a.timers.fire(20_000);
    await vi.waitFor(async () => expect(await a.svc.presence()).toEqual({ bob: "online" }));
  });

  it("a flood of status frames is rate limited; the newest one still lands", async () => {
    const alice = hooks({ status: "available" });
    const bob = hooks({ status: "available" });
    const { a, b } = await pair(alice.hooks, bob.hooks);
    await vi.waitFor(() =>
      expect(b.svc.contactStatuses()).toEqual({ alice: { status: "available" } }),
    );
    const ctl = (await a.svc.link(b.node().key.mbox)).channel("ctl");
    const changesBefore = bob.h.changes;
    // Under the link's own ctl flood limit, well over the status rate.
    for (let n = 0; n < 30; n++) {
      ctl.send(JSON.stringify({ t: "status", status: n % 2 === 0 ? "busy" : "available" }));
    }
    ctl.send(JSON.stringify({ t: "status", status: "ooo" }));
    await settle();
    // A burst of 5 applied at most, the onChange push throttled to one plus a trailing one.
    expect(bob.h.changes - changesBefore).toBeLessThanOrEqual(2);
    expect(b.svc.contactStatuses()).not.toEqual({ alice: { status: "ooo" } });
    b.timers.fireTimeout(1_000);
    expect(b.svc.contactStatuses()).toEqual({ alice: { status: "ooo" } });
  });

  it("a contact's status goes with its last link", async () => {
    const alice = hooks({ status: "busy" });
    const bob = hooks({ status: "available" });
    const { a, b } = await pair(alice.hooks, bob.hooks);
    await vi.waitFor(() => expect(b.svc.contactStatuses()).toEqual({ alice: { status: "busy" } }));
    await b.svc.block({ login: "alice" });
    expect(b.svc.contactStatuses()).toEqual({});
    expect(a).toBeDefined();
  });
});

describe("collab-peer: stranger link promotion", () => {
  it("a request link reused after approval carries presence and is not closed as a stranger link", async () => {
    const net = new Net();
    net.reuse = true;
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    // Alice's accept reused bob's request link, a stranger link on her side.
    a.timers.fire(20_000);
    await vi.waitFor(async () => expect(await a.svc.presence()).toEqual({ bob: "online" }));
    const before = net.closes;
    a.timers.fireTimeout(30_000);
    await settle();
    expect(net.closes).toBe(before);
    expect(await a.svc.presence()).toEqual({ bob: "online" });
  });
});

describe("collab-peer: promotion notifies onLink with a usable link", () => {
  it("a promoted stranger link is announced after its stranger flag is cleared", async () => {
    const net = new Net();
    net.reuse = true;
    const seen: { stranger: boolean | undefined }[] = [];
    const a = await mk(net, "alice", {
      onLink: (l) => seen.push({ stranger: l.remote.stranger }),
    });
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    a.timers.fire(20_000);
    await settle();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((s) => s.stranger === undefined)).toBe(true);
  });
});

describe("collab-peer: feature channels only for active contacts (Slice-1 I1)", () => {
  it("the link alice dials to deliver a decline is never handed to onLink", async () => {
    const net = new Net();
    const seen: string[] = [];
    const a = await mk(net, "alice", { onLink: (l) => seen.push(l.remote.login) });
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const connects = net.connects;
    await a.svc.decline({ login: "bob" });
    await vi.waitFor(() => expect(b.store.contact("alice")).toBeUndefined());
    expect(net.connects).toBeGreaterThan(connects);
    a.timers.fireTimeout(30_000);
    await settle();
    expect(seen).toEqual([]);
  });

  it("a dial still in flight when the contact is blocked is closed and never announced", async () => {
    const net = new Net();
    const seen: string[] = [];
    const a = await mk(net, "alice", { onLink: (l) => seen.push(l.remote.login) });
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    const mbox = a.store.contact("bob")?.mbox as string;
    // Let the link go idle, so the next use dials again.
    clock.t += 6 * 60_000;
    a.timers.fire(5_000);
    await settle();
    seen.length = 0;
    net.hold();
    const dial = a.svc.link(mbox);
    await settle();
    await a.svc.block({ login: "bob" });
    const closes = net.closes;
    net.release();
    const link = await dial;
    await settle();
    expect(seen).toEqual([]);
    expect(net.closes).toBeGreaterThan(closes);
    expect(() => link.channel("ctl").send("{}")).toThrow("closed");
    clock.t -= 6 * 60_000;
  });

  it("a pending contact's link is announced once they accept", async () => {
    const net = new Net();
    const seen: string[] = [];
    const a = await mk(net, "alice");
    const b = await mk(net, "bob", { onLink: (l) => seen.push(l.remote.login) });
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    expect(seen).toEqual([]);
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    await vi.waitFor(() => expect(seen).toContain("alice"));
  });
});

describe("collab-peer: dialing", () => {
  const activePair = async (net: Net) => {
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    return { a, b };
  };

  it("never dials an offline contact on the ping timer; dials on demand once a minute", async () => {
    const net = new Net();
    const { a } = await activePair(net);
    // Let the link go idle so alice must dial to reach bob again.
    clock.t += 6 * 60_000; // idle > 5 min
    a.timers.fire(5_000);
    await settle();
    const base = net.connects;
    a.timers.fire(20_000);
    a.timers.fire(20_000);
    await settle();
    expect(net.connects).toBe(base);
    await a.svc.presence();
    await settle();
    expect(net.connects).toBe(base + 1);
    await a.svc.presence();
    await settle();
    expect(net.connects).toBe(base + 1);
  });

  it("inbound pings keep the link up on the side that does not poll presence", async () => {
    const net = new Net();
    const { a, b } = await activePair(net);
    clock.t += 4 * 60_000;
    await a.svc.presence();
    a.timers.fire(20_000); // alice pings; bob receives
    await settle();
    clock.t += 2 * 60_000; // 6 min since the link was made
    const before = net.closes;
    b.timers.fire(5_000);
    a.timers.fire(5_000);
    await settle();
    expect(net.closes).toBe(before);
  });

  it("closes a link idle for more than 5 minutes", async () => {
    const net = new Net();
    const { a } = await activePair(net);
    const before = net.closes;
    clock.t += 6 * 60_000;
    a.timers.fire(5_000);
    await settle();
    expect(net.closes).toBeGreaterThan(before);
  });
});

describe("collab-peer: untrusted input", () => {
  it("a stranger link may only carry a contact-request", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const c = await mk(net, "carol");
    const invite = randomInviteNonce();
    a.store.recordIssuedInvite({ nonce: invite, exp: clock.t + 1e6, createdAt: clock.t });
    const link = await c.links().connect(a.node().key.mbox, {
      login: "alice",
      fp: a.node().key.fp,
      publicSshKeys: async () => [a.node().key.publicSsh],
      nonce: invite,
    });
    const got: string[] = [];
    link.channel("ctl").onMessage((t) => got.push(t));
    const ctl = link.channel("ctl");
    ctl.send(JSON.stringify({ t: "ping", n: 1 }));
    ctl.send(JSON.stringify({ t: "contact-accept", nonce: "A".repeat(22) }));
    ctl.send("not json");
    await settle();
    expect(got).toEqual([]); // no pong, no ack, nothing back
    expect(a.store.contacts()).toEqual([]);
    // And it does not outlive 30 s.
    const before = net.closes;
    a.timers.fireTimeout(30_000);
    await settle();
    expect(net.closes).toBeGreaterThan(before);
  });

  it("a request whose identity does not match the link is ignored", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const c = await mk(net, "carol");
    const m = await mk(net, "mallory");
    const nonce = randomInviteNonce();
    a.store.recordIssuedInvite({ nonce, exp: clock.t + 1e6, createdAt: clock.t });
    const link = await c.links().connect(a.node().key.mbox, {
      login: "alice",
      fp: a.node().key.fp,
      publicSshKeys: async () => [a.node().key.publicSsh],
      nonce,
    });
    // carol's link, but mallory's identity inside the request
    link.channel("ctl").send(
      JSON.stringify({
        t: "contact-request",
        nonce,
        inviteFp: a.node().key.fp,
        requester: {
          login: "mallory",
          fp: m.node().key.fp,
          mbox: m.node().key.mbox,
          publicSsh: m.node().key.publicSsh,
        },
      }),
    );
    await settle();
    expect(await a.svc.requests()).toEqual([]);
  });

  it("a request with the wrong inviteFp or an unlisted key is ignored", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const c = await mk(net, "carol");
    const issued = randomInviteNonce();
    a.store.recordIssuedInvite({ nonce: issued, exp: clock.t + 1e6, createdAt: clock.t });
    const open = () =>
      c.links().connect(a.node().key.mbox, {
        login: "alice",
        fp: a.node().key.fp,
        publicSshKeys: async () => [a.node().key.publicSsh],
        nonce: issued,
      });
    const req = (inviteFp: string, nonce = issued) =>
      JSON.stringify({
        t: "contact-request",
        nonce,
        inviteFp,
        requester: {
          login: "carol",
          fp: c.node().key.fp,
          mbox: c.node().key.mbox,
          publicSsh: c.node().key.publicSsh,
        },
      });
    (await open()).channel("ctl").send(req(c.node().key.fp));
    await settle();
    expect(await a.svc.requests()).toEqual([]);

    // A nonce we never issued, or a spent one, never reaches GitHub.
    const before = net.fresh;
    (await open()).channel("ctl").send(req(a.node().key.fp, randomInviteNonce()));
    await settle();
    expect(net.fresh).toBe(before);

    const l2 = await open();
    net.keys.set("carol", []); // key no longer listed on GitHub
    for (let i = 0; i < 3; i++) l2.channel("ctl").send(req(a.node().key.fp));
    await settle();
    expect(await a.svc.requests()).toEqual([]);
    expect(net.fresh).toBe(before + 1); // one lookup per link, however many requests

    net.keys.set("carol", [c.node().key.publicSsh]);
    (await open()).channel("ctl").send(req(a.node().key.fp));
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
  });

  it("caps cards per nonce at 3", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const issued = randomInviteNonce();
    a.store.recordIssuedInvite({ nonce: issued, exp: clock.t + 1e6, createdAt: clock.t });
    for (const name of ["u1", "u2", "u3", "u4"]) {
      const u = await mk(net, name);
      const link = await u.links().connect(a.node().key.mbox, {
        login: "alice",
        fp: a.node().key.fp,
        publicSshKeys: async () => [a.node().key.publicSsh],
        nonce: issued,
      });
      link.channel("ctl").send(
        JSON.stringify({
          t: "contact-request",
          nonce: issued,
          inviteFp: a.node().key.fp,
          requester: {
            login: name,
            fp: u.node().key.fp,
            mbox: u.node().key.mbox,
            publicSsh: u.node().key.publicSsh,
          },
        }),
      );
      await settle();
    }
    expect((await a.svc.requests()).map((r) => r.login)).toEqual(["u1", "u2", "u3"]);
  });

  it("a card disappears once its invite has expired", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: (await a.svc.createInvite({ ttlDays: 1 })).uri });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    clock.t += 2 * 86_400_000;
    try {
      expect(await a.svc.requests()).toEqual([]);
      expect(a.store.contact("bob")).toBeUndefined();
      // bob is told, so his pending contact does not linger.
      await vi.waitFor(() => expect(b.store.contact("alice")).toBeUndefined());
    } finally {
      clock.t -= 2 * 86_400_000;
    }
  });

  it("a contact-accept that does not echo our request nonce is ignored", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const link = await a.links().connect(b.node().key.mbox, {
      login: "bob",
      fp: b.node().key.fp,
      publicSshKeys: async () => [b.node().key.publicSsh],
    });
    link.channel("ctl").send(JSON.stringify({ t: "contact-accept", nonce: randomInviteNonce() }));
    await settle();
    expect(stateOf(b, "alice")).toBe("pending-outgoing");
  });

  it("a stranger link is closed 30 s after its request", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const before = net.closes;
    // The request link is a stranger link on alice's side; its timer closes it.
    a.timers.fireTimeout(30_000);
    await settle();
    expect(net.closes).toBeGreaterThan(before);
  });
});

describe("collab-peer: reliability", () => {
  const activePair = async (net: Net) => {
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    return { a, b };
  };
  const advance = (ms: number): void => {
    clock.t += ms;
  };

  it("an accept lost on a link that looked open is redelivered, then acked and dropped", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    b.node().muted = true; // bob restarted: the link looks open but nothing arrives
    await a.svc.approve({ login: "bob" });
    await settle();
    expect(stateOf(b, "alice")).toBe("pending-outgoing");
    expect(a.store.outbox()).toHaveLength(1); // sent is not delivered: kept
    b.node().muted = false;
    advance(61_000);
    a.timers.fire(60_000);
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    await vi.waitFor(() => expect(a.store.outbox()).toEqual([]));
  });

  it("a repeated accept is acked again without changing anything", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    a.node().muted = true; // alice never hears bob's ack
    await settle();
    expect(stateOf(b, "alice")).toBe("active");
    expect(a.store.outbox()).toHaveLength(1);
    a.node().muted = false;
    advance(61_000);
    a.timers.fire(60_000);
    await vi.waitFor(() => expect(a.store.outbox()).toEqual([]));
    expect(stateOf(b, "alice")).toBe("active");
  });

  it("a contact-request stays queued until answered and re-sends with growing back-off", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    a.node().muted = true; // the request is dropped on arrival
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await settle();
    const [first] = b.store.outbox();
    expect(first).toMatchObject({ kind: "contact-request", attempts: 1 });
    expect(first?.nextAttemptAt).toBe(clock.t + 60_000);
    advance(61_000);
    b.timers.fire(60_000);
    await settle();
    expect(b.store.outbox()[0]).toMatchObject({ attempts: 2 });
    expect(b.store.outbox()[0]?.nextAttemptAt).toBe(clock.t + 120_000);
    // Not due yet: another pass sends nothing.
    b.timers.fire(60_000);
    await settle();
    expect(b.store.outbox()[0]).toMatchObject({ attempts: 2 });
    a.node().muted = false;
    advance(121_000);
    b.timers.fire(60_000);
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    // Repeats of an answered-later request create one card, one notification.
    advance(300_000);
    b.timers.fire(60_000);
    await settle();
    expect(await a.svc.requests()).toHaveLength(1);
    expect(a.notified).toEqual(["bob"]);
  });

  it("back-off never exceeds 30 minutes", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    a.node().muted = true;
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    for (let i = 0; i < 9; i++) {
      advance(31 * 60_000);
      b.timers.fire(60_000);
      await settle();
    }
    const [e] = b.store.outbox();
    expect((e?.nextAttemptAt ?? 0) - clock.t).toBeLessThanOrEqual(30 * 60_000);
    expect((e?.nextAttemptAt ?? 0) - clock.t).toBeGreaterThan(29 * 60_000);
  });

  it("a rendezvous reconnect releases entries waiting out a back-off", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    a.node().muted = true;
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await settle();
    a.node().muted = false;
    for (const cb of b.node().rvCbs) cb("ready");
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
  });

  it("stores each contact's key when it becomes a contact and verifies from it", async () => {
    const net = new Net();
    const { a, b } = await activePair(net);
    expect(a.store.contactKey("bob")).toBe(b.node().key.publicSsh);
    // Bob's side learns alice's key on first use.
    await b.node().deps.resolveContact(a.node().key.mbox)?.publicSshKeys();
    expect(b.store.contactKey("alice")).toBe(a.node().key.publicSsh);
  });

  it("verifies from the stored key without asking GitHub again within 10 minutes", async () => {
    const net = new Net();
    const { a, b } = await activePair(net);
    const ref = () => a.node().deps.resolveContact(b.node().key.mbox);
    await ref()?.publicSshKeys();
    const before = net.tokens.length;
    for (let i = 0; i < 5; i++)
      expect(await ref()?.publicSshKeys()).toEqual([b.node().key.publicSsh]);
    expect(net.tokens.length).toBe(before);
  });

  it("keeps the stored key when GitHub fails or rate limits", async () => {
    const net = new Net();
    const { a, b } = await activePair(net);
    advance(11 * 60_000);
    net.githubDown = true;
    const keys = await a.node().deps.resolveContact(b.node().key.mbox)?.publicSshKeys();
    expect(keys).toEqual([b.node().key.publicSsh]);
    expect(a.store.contactKey("bob")).toBe(b.node().key.publicSsh);
  });

  it("closes a live link when the contact's key disappears from GitHub (revocation)", async () => {
    const net = new Net();
    const { a } = await activePair(net);
    await a.svc.presence();
    await settle();
    net.keys.set("bob", []); // bob removed the key from GitHub
    advance(11 * 60_000);
    const before = net.closes;
    a.timers.fire(600_000);
    await settle();
    expect(net.closes).toBeGreaterThan(before);
    expect(a.store.contactKey("bob")).toBeUndefined();
    const bobMbox = [...net.nodes.values()].find((n) => n.name === "bob")?.key.mbox ?? "";
    expect(await a.node().deps.resolveContact(bobMbox)?.publicSshKeys()).toEqual([]);
  });

  it("a GitHub failure at the refresh does not close the link", async () => {
    const net = new Net();
    const { a } = await activePair(net);
    await a.svc.presence();
    await settle();
    net.githubDown = true;
    advance(11 * 60_000);
    const before = net.closes;
    a.timers.fire(600_000);
    await settle();
    expect(net.closes).toBe(before);
  });

  it("sends the OAuth token on key lookups", async () => {
    const net = new Net();
    await activePair(net);
    expect(net.tokens.length).toBeGreaterThan(0);
    expect(net.tokens.every((t) => t === "t")).toBe(true);
  });

  it("reports a replaced rendezvous session as its own status", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    for (const cb of a.node().rvCbs) cb("offline", "replaced");
    await vi.waitFor(async () =>
      expect(await a.svc.status()).toMatchObject({ rendezvous: "replaced" }),
    );
  });

  it("stop() waits for in-flight request handling before the store may close", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    let open!: () => void;
    const uri = await inviteFrom(a);
    // bob's own preview is fast; alice's verification of bob is slow.
    net.gateLogin = "bob";
    net.githubGate = new Promise<void>((r) => {
      open = r;
    });
    void b.svc.acceptInvite({ uri }).catch(() => undefined);
    await settle();
    let stopped = false;
    const stopping = a.svc.stop().then(() => {
      stopped = true;
    });
    await settle();
    expect(stopped).toBe(false);
    open();
    await stopping;
    expect(stopped).toBe(true);
  });

  it("accepting a request answers only the device that sent the card", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    const cardMbox = "c".repeat(32);
    // bob's card came from another device (mailbox c...c); his invite names b's mailbox.
    const issued = randomInviteNonce();
    a.store.recordIssuedInvite({ nonce: issued, exp: clock.t + 1e6, createdAt: clock.t });
    a.store.upsertContact({
      login: "bob",
      displayLogin: "bob",
      fp: "SHA256:x",
      mbox: cardMbox,
      state: "pending-incoming",
      roles: {},
      addedAt: clock.t,
    });
    a.store.putPendingRequest({
      login: "bob",
      displayLogin: "bob",
      fp: "SHA256:x",
      mbox: cardMbox,
      publicSsh: "ssh-ed25519 AAAA",
      nonce: issued,
      receivedAt: clock.t,
    });
    const r = await a.svc.acceptInvite({ uri: await inviteFrom(b) });
    expect(r.ok).toBe(true);
    const targets = a.store.outbox().map((e) => e.toMbox);
    expect(targets).toEqual([cardMbox]);
    expect(targets).not.toContain(b.node().key.mbox);
    // The contact now names the card's device, not the invite's.
    expect(a.store.contact("bob")).toMatchObject({
      mbox: cardMbox,
      fp: "SHA256:x",
      state: "active",
    });
  });

  it("approving a request whose invite was spent meanwhile declines it as a replay", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const card = a.store.pendingRequest("bob");
    a.store.consumeIssuedInvite(card?.nonce ?? "", clock.t); // spent by someone else
    await a.svc.approve({ login: "bob" });
    expect(stateOf(a, "bob")).toBeUndefined();
    await vi.waitFor(() => expect(b.store.contact("alice")).toBeUndefined());
  });

  it("approving after the invite expired declines it as expired", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: (await a.svc.createInvite({ ttlDays: 1 })).uri });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    advance(2 * 86_400_000);
    try {
      await a.svc.approve({ login: "bob" });
      expect(stateOf(a, "bob")).toBeUndefined();
      await vi.waitFor(() => expect(b.store.contact("alice")).toBeUndefined());
    } finally {
      advance(-2 * 86_400_000);
    }
  });

  it("accepting their invite fails (and removes the contact) when their request used a spent invite", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const card = a.store.pendingRequest("bob");
    a.store.consumeIssuedInvite(card?.nonce ?? "", clock.t);
    const r = await a.svc.acceptInvite({ uri: await inviteFrom(b) });
    expect(r).toEqual({ ok: false, reason: "expired" });
    expect(a.store.contact("bob")).toBeUndefined();
  });
});

describe("collab-peer carry-overs", () => {
  it("a blocked login with a live invite is turned away before any answer", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const live = randomInviteNonce();
    a.store.recordIssuedInvite({ nonce: live, exp: clock.t + 1e6, createdAt: clock.t });
    a.store.upsertContact({
      login: "bob",
      displayLogin: "bob",
      fp: "SHA256:x",
      mbox: "b".repeat(32),
      state: "blocked",
      roles: {},
      addedAt: clock.t,
    });
    const allowed = a.node().deps.strangerOfferAllowed;
    expect(await allowed(live, "bob")).toBe(false);
    expect(await allowed(live, "carol")).toBe(true);
  });

  it("a repeated decline after the contact is gone is still acked", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    a.node().muted = true; // alice never hears bob's ack
    await a.svc.decline({ login: "bob" });
    await vi.waitFor(() => expect(b.store.contact("alice")).toBeUndefined());
    await settle();
    expect(a.store.outbox()).toHaveLength(1);
    a.node().muted = false;
    clock.t += 61_000;
    a.timers.fire(60_000);
    await vi.waitFor(() => expect(a.store.outbox()).toEqual([]));
    expect(b.store.contact("alice")).toBeUndefined();
  });
});

describe("parseCtl", () => {
  const nonce = "A".repeat(22);
  it("accepts the five message shapes and rejects anything else", () => {
    expect(parseCtl(JSON.stringify({ t: "ping", n: 3 }))).toEqual({
      t: "ping",
      n: 3,
    });
    expect(parseCtl(JSON.stringify({ t: "pong", n: 3 }))).toEqual({
      t: "pong",
      n: 3,
    });
    expect(parseCtl(JSON.stringify({ t: "contact-accept", nonce }))).toEqual({
      t: "contact-accept",
      nonce,
    });
    expect(
      parseCtl(JSON.stringify({ t: "contact-decline", nonce, reason: "replay" })),
    ).toBeDefined();
    expect(parseCtl(JSON.stringify({ t: "contact-decline", nonce, reason: "x" }))).toBeUndefined();
    expect(parseCtl(JSON.stringify({ t: "ping", n: -1 }))).toBeUndefined();
    expect(parseCtl(JSON.stringify({ t: "ping", n: 1, extra: 1 }))).toBeUndefined();
    expect(parseCtl(JSON.stringify({ t: "nope" }))).toBeUndefined();
    const named = parseCtl(
      JSON.stringify({
        t: "contact-request",
        nonce,
        inviteFp: `SHA256:${"A".repeat(43)}`,
        requester: {
          login: "bob",
          name: "Bo\u202eb\u0007\u200f",
          fp: `SHA256:${"A".repeat(43)}`,
          mbox: "0".repeat(32),
          publicSsh: "ssh-ed25519 AAAA",
        },
      }),
    );
    expect(named?.t === "contact-request" && named.requester.name).toBe("Bob");
    expect(parseCtl("[]")).toBeUndefined();
    expect(parseCtl("{")).toBeUndefined();
    expect(parseCtl(JSON.stringify({ t: "ping", n: 1, pad: "x".repeat(17_000) }))).toBeUndefined();
  });

  it("accepts a strict status frame", () => {
    expect(parseCtl(JSON.stringify({ t: "status", status: "brb" }))).toEqual({
      t: "status",
      status: "brb",
    });
    expect(
      parseCtl(JSON.stringify({ t: "status", status: "busy", message: { text: "x" }, until: 9 })),
    ).toEqual({ t: "status", status: "busy", message: { text: "x" }, until: 9 });
    expect(parseCtl(JSON.stringify({ t: "status", status: "busy", n: 1 }))).toBeUndefined();
    expect(parseCtl(JSON.stringify({ t: "status", status: "asleep" }))).toBeUndefined();
    expect(
      parseCtl(JSON.stringify({ t: "status", status: "busy", message: { text: "y".repeat(900) } })),
    ).toBeUndefined();
  });
});

describe("room join over ctl", () => {
  const project = "github.com/acme/app";
  const team = "j-0123456789ab";
  const token = "a".repeat(64);
  const joined = { t: "room-joined", project, team, members: [{ name: "bob-agent", token }] };

  const befriend = async (a: Svc, b: Svc): Promise<void> => {
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
  };

  it("parses both reply shapes and rejects each malformed field", () => {
    const ok = JSON.stringify(joined);
    expect(parseCtl(ok)).toEqual(joined);
    const two = {
      ...joined,
      members: [...joined.members, { name: "bob-user", token: "b".repeat(64) }],
    };
    expect(parseCtl(JSON.stringify(two))).toEqual(two);
    expect(parseCtl(JSON.stringify({ t: "room-join", project }))).toEqual({
      t: "room-join",
      project,
    });
    expect(parseCtl(JSON.stringify({ t: "room-denied", project, reason: "no-role" }))).toEqual({
      t: "room-denied",
      project,
      reason: "no-role",
    });
    const bad = (over: Record<string, unknown>, drop?: string): string | undefined => {
      const j: Record<string, unknown> = { ...joined, ...over };
      if (drop !== undefined) delete j[drop];
      return JSON.stringify(j);
    };
    const m = (over: Record<string, unknown>) => [{ name: "bob-agent", token, ...over }];
    for (const text of [
      bad({ project: "x".repeat(201) }),
      bad({ project: "Github.com/a/b" }),
      bad({ project: "github.com/a/../b" }),
      bad({ project: "nope" }),
      bad({ project: 5 }),
      bad({ team: "j-123" }),
      bad({ team: "k-0123456789ab" }),
      bad({ team: "j-0123456789AB" }),
      bad({ members: [] }),
      bad({ members: "x" }),
      // Distinct tokens, but more than the agent and the person.
      bad({
        members: Array.from({ length: 3 }, (_, i) => ({ name: `m${i}`, token: `${i}`.repeat(64) })),
      }),
      // Two members sharing a name or a token.
      bad({ members: [...m({}), ...m({})] }),
      bad({ members: [...m({}), ...m({ name: "bob-user" })] }),
      bad({ members: [...m({}), ...m({ name: "bob-agent", token: "b".repeat(64) })] }),
      bad({ members: m({ name: "Bob" }) }),
      bad({ members: m({ name: "-bob" }) }),
      bad({ members: m({ name: "a".repeat(41) }) }),
      bad({ members: m({ token: "a".repeat(63) }) }),
      bad({ members: m({ token: "A".repeat(64) }) }),
      bad({ members: m({ extra: 1 }) }),
      bad({ extra: 1 }),
      bad({}, "team"),
      bad({}, "members"),
      JSON.stringify({ t: "room-denied", project, reason: "other" }),
      JSON.stringify({ t: "room-denied", project, reason: "no-role", extra: 1 }),
      JSON.stringify({ t: "room-denied", project }),
      JSON.stringify({ t: "room-join", project, extra: 1 }),
      JSON.stringify({ t: "room-join" }),
    ]) {
      expect(parseCtl(text as string)).toBeUndefined();
    }
  });

  it("parses room-list and room-rooms strictly", () => {
    const id = "ab".repeat(16);
    const entry = { id, lastSeq: 3, closed: false, lastActivity: "2026-11-29T10:00:00.000Z" };
    const rooms = { t: "room-rooms", project, rooms: [entry] };
    expect(parseCtl(JSON.stringify({ t: "room-list", project }))).toEqual({
      t: "room-list",
      project,
    });
    expect(parseCtl(JSON.stringify(rooms))).toEqual(rooms);
    expect(parseCtl(JSON.stringify({ ...rooms, rooms: [] }))).toBeDefined();
    const many = Array.from({ length: 51 }, () => entry);
    const badRooms = (over: Record<string, unknown>) => ({
      ...rooms,
      rooms: [{ ...entry, ...over }],
    });
    for (const j of [
      { t: "room-list", project, extra: 1 },
      { t: "room-list", project: "nope" },
      { ...rooms, rooms: many },
      { ...rooms, rooms: "x" },
      { ...rooms, extra: 1 },
      badRooms({ id: "AB".repeat(16) }),
      badRooms({ id: "ab" }),
      badRooms({ lastSeq: -1 }),
      badRooms({ lastSeq: 1.5 }),
      badRooms({ lastSeq: "1" }),
      badRooms({ closed: 0 }),
      badRooms({ lastActivity: "x".repeat(41) }),
      badRooms({ lastActivity: "not a date" }),
      badRooms({ extra: 1 }),
      { ...rooms, project: "x".repeat(201) },
    ]) {
      expect(parseCtl(JSON.stringify(j))).toBeUndefined();
    }
    expect(parseCtl(JSON.stringify({ ...rooms, rooms: many.slice(0, 50) }))).toBeDefined();
    // A2: an optional title, at most 80 characters, controls stripped; empty is dropped.
    const titled = (title: unknown) =>
      parseCtl(JSON.stringify({ ...rooms, rooms: [{ ...entry, title }] }));
    expect(titled("design")).toEqual({ ...rooms, rooms: [{ ...entry, title: "design" }] });
    expect(titled(" a\u202eb\u0000c ")).toEqual({ ...rooms, rooms: [{ ...entry, title: "abc" }] });
    expect(titled("\u200b")).toEqual(rooms);
    expect(titled("x".repeat(80))).toBeDefined();
    expect(titled("x".repeat(81))).toBeUndefined();
    expect(titled(5)).toBeUndefined();
    expect(titled(null)).toBeUndefined();
  });

  it("carries room-join to the host and the reply back; a denial too", async () => {
    const net = new Net();
    const replies: RoomReply[] = [];
    const asked: string[] = [];
    const a = await mk(net, "alice", {
      roomsCtl: {
        join: async (c, p) => {
          asked.push(`${c.login}:${p}`);
          return c.login === "bob" && p === project
            ? { ok: true, team, members: [{ name: "bob-agent", token }] }
            : { ok: false, reason: "no-role" };
        },
      },
    });
    const b = await mk(net, "bob", { roomsCtl: { reply: (_c, msg) => replies.push(msg) } });
    await befriend(a, b);
    await b.svc.requestRoomJoin(a.node().key.mbox, project);
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toEqual(joined);
    await b.svc.requestRoomJoin(a.node().key.mbox, "github.com/acme/other");
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    expect(replies[1]).toEqual({
      t: "room-denied",
      project: "github.com/acme/other",
      reason: "no-role",
    });
    expect(asked).toEqual([`bob:${project}`, "bob:github.com/acme/other"]);
  });

  it("takes a room-joined only with our own `<login>-agent` first and optionally `<login>-user`", async () => {
    const net = new Net();
    const replies: RoomReply[] = [];
    let members: { name: string; token: string }[] = [];
    const a = await mk(net, "alice", {
      roomsCtl: { join: async () => ({ ok: true, team, members }) },
    });
    const b = await mk(net, "bob", { roomsCtl: { reply: (_c, msg) => replies.push(msg) } });
    await befriend(a, b);
    const user = { name: "bob-user", token: "b".repeat(64) };
    const ask = async (m: { name: string; token: string }[]): Promise<void> => {
      members = m;
      await b.svc.requestRoomJoin(a.node().key.mbox, project);
      await settle();
    };
    await ask([{ name: "bob-agent", token }, user]);
    await ask([{ name: "eve-agent", token }]);
    await ask([user, { name: "bob-agent", token }]);
    await ask([
      { name: "bob-agent", token },
      { name: "bob-extra", token: "b".repeat(64) },
    ]);
    await ask([{ name: "bob-agent", token }]);
    expect(replies).toEqual([{ ...joined, members: [{ name: "bob-agent", token }, user] }, joined]);
  });

  it("answers a failing rooms host with no-project, never with the error", async () => {
    const net = new Net();
    const replies: RoomReply[] = [];
    const a = await mk(net, "alice", {
      roomsCtl: {
        join: async () => {
          throw new Error(`secret ${token}`);
        },
      },
    });
    const b = await mk(net, "bob", { roomsCtl: { reply: (_c, msg) => replies.push(msg) } });
    await befriend(a, b);
    await b.svc.requestRoomJoin(a.node().key.mbox, project);
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toEqual({ t: "room-denied", project, reason: "no-project" });
  });

  it("limits room-join to 10 per minute per contact", async () => {
    const net = new Net();
    let asked = 0;
    const a = await mk(net, "alice", {
      roomsCtl: {
        join: async () => {
          asked++;
          return { ok: false, reason: "no-role" };
        },
      },
    });
    const b = await mk(net, "bob");
    await befriend(a, b);
    for (let i = 0; i < 12; i++) await b.svc.requestRoomJoin(a.node().key.mbox, project);
    await settle();
    expect(asked).toBe(10);
    clock.t += 61_000;
    await b.svc.requestRoomJoin(a.node().key.mbox, project);
    await vi.waitFor(() => expect(asked).toBe(11));
  });

  it("limits room-list to 10 per minute per contact and project, on a budget separate from room-join", async () => {
    const net = new Net();
    let joins = 0;
    let lists = 0;
    const a = await mk(net, "alice", {
      roomsCtl: {
        join: async () => {
          joins++;
          return { ok: false, reason: "no-role" };
        },
        list: async () => {
          lists++;
          return { ok: false, reason: "no-role" };
        },
      },
    });
    const b = await mk(net, "bob");
    await befriend(a, b);
    for (let i = 0; i < 12; i++) await b.svc.requestRoomList(a.node().key.mbox, project);
    await settle();
    expect(lists).toBe(10);
    // Lists used up their own budget, not the join budget.
    for (let i = 0; i < 10; i++) await b.svc.requestRoomJoin(a.node().key.mbox, project);
    await vi.waitFor(() => expect(joins).toBe(10));
    await b.svc.requestRoomJoin(a.node().key.mbox, project);
    await settle();
    expect(joins).toBe(10);
    // The budget is per (contact, project): another project still gets an answer.
    await b.svc.requestRoomList(a.node().key.mbox, "github.com/acme/other");
    await vi.waitFor(() => expect(lists).toBe(11));
    clock.t += 61_000;
    await b.svc.requestRoomList(a.node().key.mbox, project);
    await vi.waitFor(() => expect(lists).toBe(12));
  });

  it("a refused room-list spends none of the contact-wide room-list budget", async () => {
    const net = new Net();
    let lists = 0;
    const a = await mk(net, "alice", {
      roomsCtl: {
        join: async () => ({ ok: false, reason: "no-role" }),
        list: async () => {
          lists++;
          return { ok: false, reason: "no-role" };
        },
      },
    });
    const b = await mk(net, "bob");
    await befriend(a, b);
    const mbox = a.node().key.mbox;
    // 10 answered, 30 refused per project: the refusals must not use up the 30 total.
    for (let i = 0; i < 40; i++) await b.svc.requestRoomList(mbox, project);
    await settle();
    expect(lists).toBe(10);
    clock.t += 11_000; // past the link's own 10 s message-rate window, inside the 1 min budget
    for (const other of ["github.com/acme/b", "github.com/acme/c"]) {
      for (let i = 0; i < 10; i++) await b.svc.requestRoomList(mbox, other);
    }
    await vi.waitFor(() => expect(lists).toBe(30));
    // The contact-wide cap still holds, and its refusal gives back the per-project slot.
    for (let i = 0; i < 3; i++) await b.svc.requestRoomList(mbox, "github.com/acme/d");
    await settle();
    expect(lists).toBe(30);
  });

  it("ignores room-join on a stranger link and replies from a non-contact", async () => {
    const net = new Net();
    let asked = 0;
    const replies: RoomReply[] = [];
    const a = await mk(net, "alice", {
      roomsCtl: {
        join: async () => {
          asked++;
          return { ok: false, reason: "no-role" };
        },
        reply: (_c, msg) => replies.push(msg),
      },
    });
    const c = await mk(net, "carol");
    const invite = randomInviteNonce();
    a.store.recordIssuedInvite({ nonce: invite, exp: clock.t + 1e6, createdAt: clock.t });
    const link = await c.links().connect(a.node().key.mbox, {
      login: "alice",
      fp: a.node().key.fp,
      publicSshKeys: async () => [a.node().key.publicSsh],
      nonce: invite,
    });
    const got: string[] = [];
    link.channel("ctl").onMessage((t) => got.push(t));
    link.channel("ctl").send(JSON.stringify({ t: "room-join", project }));
    link.channel("ctl").send(JSON.stringify(joined));
    await settle();
    expect(asked).toBe(0);
    expect(replies).toEqual([]);
    expect(got).toEqual([]);
  });
});

describe("fix join over ctl", () => {
  const team = "j-0123456789ab";
  const token = "a".repeat(64);
  const fixJoined = { t: "fix-joined", team, members: [{ name: "bob-agent", token }] };

  const befriend = async (a: Svc, b: Svc): Promise<void> => {
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
  };

  it("parseCtl accepts the three fix frames and rejects an extra key", () => {
    const join = { t: "fix-join", team };
    const denied = { t: "fix-denied", team, reason: "removed" };
    expect(parseCtl(JSON.stringify(join))).toEqual(join);
    expect(parseCtl(JSON.stringify(fixJoined))).toEqual(fixJoined);
    expect(parseCtl(JSON.stringify(denied))).toEqual(denied);
    for (const reason of ["not-member", "no-role", "closed", "removed"]) {
      expect(parseCtl(JSON.stringify({ ...denied, reason }))).toBeDefined();
    }
    for (const j of [
      { ...join, project: "github.com/acme/app" },
      { ...join, team: "j-nothex" },
      { t: "fix-join" },
      { ...fixJoined, project: "github.com/acme/app" },
      { ...fixJoined, members: "x" },
      { ...fixJoined, team: "nope" },
      { t: "fix-joined", team },
      { ...denied, extra: 1 },
      { ...denied, reason: "no-project" },
      { ...denied, team: "x" },
      { t: "fix-denied", team },
    ]) {
      expect(parseCtl(JSON.stringify(j))).toBeUndefined();
    }
  });

  it("parseCtl drops an unknown t", () => {
    expect(parseCtl(JSON.stringify({ t: "fix-nope", team }))).toBeUndefined();
    expect(parseCtl(JSON.stringify({ t: "fix-join ", team }))).toBeUndefined();
  });

  it("fix-join from a contact not chosen answers fix-denied not-member; a chosen one gets fix-joined", async () => {
    const net = new Net();
    const replies: FixReply[] = [];
    const a = await mk(net, "alice", {
      roomsCtl: {
        fixJoin: async (c, t) =>
          c.login === "bob" && t === team
            ? { ok: true, team, members: [{ name: "bob-agent", token }] }
            : { ok: false, reason: "not-member" },
      },
    });
    const b = await mk(net, "bob", { roomsCtl: { fixReply: (_c, msg) => replies.push(msg) } });
    await befriend(a, b);
    await b.svc.requestFixJoin(a.node().key.mbox, team);
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toEqual(fixJoined);
    await b.svc.requestFixJoin(a.node().key.mbox, "j-ffffffffffff");
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    expect(replies[1]).toEqual({ t: "fix-denied", team: "j-ffffffffffff", reason: "not-member" });
  });

  it("fix-joined whose members are not exactly <self>-agent[,<self>-user] is ignored", async () => {
    const net = new Net();
    const replies: FixReply[] = [];
    let members: { name: string; token: string }[] = [];
    const a = await mk(net, "alice", {
      roomsCtl: { fixJoin: async () => ({ ok: true, team, members }) },
    });
    const b = await mk(net, "bob", { roomsCtl: { fixReply: (_c, msg) => replies.push(msg) } });
    await befriend(a, b);
    const user = { name: "bob-user", token: "b".repeat(64) };
    const ask = async (m: { name: string; token: string }[]): Promise<void> => {
      members = m;
      await b.svc.requestFixJoin(a.node().key.mbox, team);
      await settle();
    };
    await ask([{ name: "bob-agent", token }, user]);
    await ask([{ name: "eve-agent", token }]);
    await ask([user, { name: "bob-agent", token }]);
    await ask([
      { name: "bob-agent", token },
      { name: "bob-extra", token: "b".repeat(64) },
    ]);
    await ask([{ name: "bob-agent", token }]);
    expect(replies).toEqual([
      { ...fixJoined, members: [{ name: "bob-agent", token }, user] },
      fixJoined,
    ]);
  });

  it("answers a failing rooms host with fix-denied closed, never with the error", async () => {
    const net = new Net();
    const replies: FixReply[] = [];
    const a = await mk(net, "alice", {
      roomsCtl: {
        fixJoin: async () => {
          throw new Error(`secret ${token}`);
        },
      },
    });
    const b = await mk(net, "bob", { roomsCtl: { fixReply: (_c, msg) => replies.push(msg) } });
    await befriend(a, b);
    await b.svc.requestFixJoin(a.node().key.mbox, team);
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toEqual({ t: "fix-denied", team, reason: "closed" });
  });

  it("shares the 10-per-minute join budget with room-join", async () => {
    const net = new Net();
    let fixes = 0;
    let joins = 0;
    const a = await mk(net, "alice", {
      roomsCtl: {
        fixJoin: async () => {
          fixes++;
          return { ok: false, reason: "not-member" };
        },
        join: async () => {
          joins++;
          return { ok: false, reason: "no-role" };
        },
      },
    });
    const b = await mk(net, "bob");
    await befriend(a, b);
    for (let i = 0; i < 6; i++) await b.svc.requestFixJoin(a.node().key.mbox, team);
    for (let i = 0; i < 6; i++) {
      await b.svc.requestRoomJoin(a.node().key.mbox, "github.com/acme/app");
    }
    await settle();
    expect(fixes + joins).toBe(10);
  });

  it("queues fix-denied while offline, sends it once, and never retries it", async () => {
    const net = new Net();
    const replies: FixReply[] = [];
    const a = await mk(net, "alice");
    const b = await mk(net, "bob", { roomsCtl: { fixReply: (_c, msg) => replies.push(msg) } });
    await befriend(a, b);
    a.svc.notifyFixDenied(b.node().key.mbox, team, "removed");
    await vi.waitFor(() => expect(replies).toEqual([{ t: "fix-denied", team, reason: "removed" }]));
    await settle();
    expect(replies).toHaveLength(1);
    expect(a.store.outbox().filter((e) => e.kind === "fix-denied")).toEqual([]);
  });
});

describe("room list over ctl", () => {
  const project = "github.com/acme/app";
  const id = "0123456789abcdef0123456789abcdef";
  const room = {
    id,
    lastSeq: 3,
    closed: false,
    lastActivity: "2026-01-01T00:00:00.000Z",
    title: "design",
  };
  const listed = { t: "room-rooms", project, rooms: [room] };

  const befriend = async (a: Svc, b: Svc): Promise<void> => {
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
  };

  it("carries room-list to the host and its titled rooms back; a denial too", async () => {
    const net = new Net();
    const replies: RoomReply[] = [];
    const asked: string[] = [];
    const a = await mk(net, "alice", {
      roomsCtl: {
        list: async (c, p) => {
          asked.push(`${c.login}:${p}`);
          return p === project ? { ok: true, rooms: [room] } : { ok: false, reason: "no-role" };
        },
      },
    });
    const b = await mk(net, "bob", { roomsCtl: { reply: (_c, msg) => replies.push(msg) } });
    await befriend(a, b);
    await b.svc.requestRoomList(a.node().key.mbox, project);
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toEqual(listed);
    await b.svc.requestRoomList(a.node().key.mbox, "github.com/acme/other");
    await vi.waitFor(() => expect(replies).toHaveLength(2));
    expect(replies[1]).toEqual({
      t: "room-denied",
      project: "github.com/acme/other",
      reason: "no-role",
    });
    expect(asked).toEqual([`bob:${project}`, "bob:github.com/acme/other"]);
  });

  it("limits room-list to 10 per minute per contact, apart from room-join; a throw is no-project", async () => {
    const net = new Net();
    let asked = 0;
    let joins = 0;
    const replies: RoomReply[] = [];
    const a = await mk(net, "alice", {
      roomsCtl: {
        list: async () => {
          asked++;
          throw new Error("secret");
        },
        join: async () => {
          joins++;
          return { ok: false, reason: "no-role" };
        },
      },
    });
    const b = await mk(net, "bob", { roomsCtl: { reply: (_c, msg) => replies.push(msg) } });
    await befriend(a, b);
    for (let i = 0; i < 12; i++) await b.svc.requestRoomList(a.node().key.mbox, project);
    await b.svc.requestRoomJoin(a.node().key.mbox, project);
    await settle();
    expect(asked).toBe(10);
    expect(joins).toBe(1);
    expect(replies[0]).toEqual({ t: "room-denied", project, reason: "no-project" });
    clock.t += 61_000;
    await b.svc.requestRoomList(a.node().key.mbox, project);
    await vi.waitFor(() => expect(asked).toBe(11));
  });
});

describe("room join end to end over real ctl and the tunnel", () => {
  const project = "github.com/acme/app";

  it("room-join over a PeerLink pair gives a usable member proxy (initialize 200), and a role-less contact is denied", async () => {
    const net = new Net();
    const dir = await mkdtemp(join(tmpdir(), "rooms-e2e-"));
    dirs.push(dir);
    const projects = async () => [{ name: "app", key: project }];
    let hostStore: CollabStore | undefined;
    const rooms = () => {
      if (!hostStore) throw new Error("no store");
      return createRoomsHost({
        store: hostStore,
        dbPath: join(dir, "rooms.db"),
        load: async () => ({ createPartyline }),
        projects,
        now: () => clock.t,
      });
    };
    let host: ReturnType<typeof createRoomsHost> | undefined;
    let tunnel: ReturnType<typeof createRoomsTunnelHost> | undefined;
    let remote: RoomsRemote | undefined;
    const a = await mk(net, "alice", {
      onLink: (l) => tunnel?.attach(l),
      roomsCtl: {
        join: (c, p) => (host as NonNullable<typeof host>).handleJoin(c, p),
        list: (c, p) => (host as NonNullable<typeof host>).roomsFor(c, p),
      },
    });
    hostStore = a.store;
    host = rooms();
    tunnel = createRoomsTunnelHost({
      store: a.store,
      rooms: host,
      fixTeams: (l) => host.fixTeamsFor(l),
      projects,
    });
    const b = await mk(net, "bob", {
      roomsCtl: { reply: (c, m) => remote?.onReply(c, m) },
    });
    const member = createRoomsMember({
      store: b.store,
      link: (mbox) => b.svc.link(mbox),
      isOnline: (l) => b.svc.isOnline(l),
    });
    const added: { name: string; url: string; token: string }[] = [];
    remote = createRoomsRemote({
      store: b.store,
      projects: async () => [{ name: "app", path: "/p/app", key: project }],
      member,
      agents: {
        eligibility: () => ({ eligible: true, configDir: "/x" }),
        addServer: (_k, name, url, token) => added.push({ name, url, token }),
        removeServer: () => undefined,
        prepareAgent: async () => undefined,
      },
      agentList: () => [{ id: "claude", command: "claude" }],
      isLive: () => false,
      requestJoin: (mbox, p) => b.svc.requestRoomJoin(mbox, p),
      requestList: (mbox, p) => b.svc.requestRoomList(mbox, p),
      online: async () => true,
      local: {
        hosted: async () => undefined,
        viewerToken: async () => "",
        userToken: async () => "",
        port: () => undefined,
      },
      push: () => undefined,
      now: () => clock.t,
      joinTimeoutMs: 5000,
    });
    try {
      await b.svc.acceptInvite({ uri: await inviteFrom(a) });
      await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
      await a.svc.approve({ login: "bob" });
      await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));

      // No role yet: denied through the real ctl.
      expect(await remote.join({ projectKey: project, host: "alice" })).toEqual({
        ok: false,
        reason: "no-role",
      });
      expect(added).toEqual([]);

      a.store.setRole("bob", project, "agent-chat");
      expect(await remote.join({ projectKey: project, host: "alice" })).toEqual({ ok: true });
      expect(added).toHaveLength(1);
      expect(added[0]?.token).toMatch(/^[0-9a-f]{64}$/);
      const res = await fetch(added[0]?.url as string, {
        method: "POST",
        headers: {
          authorization: `Bearer ${added[0]?.token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "t", version: "0" },
          },
        }),
      });
      expect(res.status).toBe(200);
      await res.text();

      // The host's rooms arrive over room-list/room-rooms.
      const created = await fetch(`http://127.0.0.1:${host.port()}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${added[0]?.token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "create_room", arguments: {} },
        }),
      });
      const roomId = /[0-9a-f]{32}/.exec(await created.text())?.[0];
      clock.t += 31_000;
      remote.refresh();
      await vi.waitFor(async () =>
        expect((await remote?.list())?.rooms[0]?.remote[0]?.rooms.map((r) => r.id)).toEqual([
          roomId,
        ]),
      );

      // Lowering the role: the host tells the member, whose status turns not-allowed.
      host.onRevoked((login, key) => {
        const c = a.store.contact(login);
        if (c) a.svc.notifyRoomDenied(c.mbox, key, "no-role");
      });
      a.store.setRole("bob", project, undefined);
      await host.reconcile();
      await vi.waitFor(async () =>
        expect((await remote?.list())?.rooms[0]?.remote[0]?.status).toBe("not-allowed"),
      );
    } finally {
      remote.close();
      await member.close();
      tunnel.close();
      await host.close();
    }
  });
});

describe("collab-peer: chat outbox", () => {
  const withChat = async (net: Net, name: string) => {
    let chat: ChatService | undefined;
    const s = await mk(net, name, { onLink: (l) => chat?.attach(l) });
    const got: ChatUpdate[] = [];
    chat = createChatService({
      store: s.store,
      self: () => s.svc.selfLogin(),
      key: () => s.svc.deviceKey(),
      now: () => clock.t,
      push: (u) => got.push(u),
      notify: () => undefined,
      contactKey: (c) => s.svc.contactKey(c),
      outbox: {
        enqueue: s.svc.enqueueChat,
        drop: s.svc.dropChat,
        release: s.svc.releaseChat,
      },
    });
    await s.svc.status(); // loads the profile (selfLogin)
    return { ...s, chat, got };
  };

  it("holds chat for an offline contact and delivers it, in order, once a link opens", async () => {
    const net = new Net();
    const a = await withChat(net, "alice");
    const b = await withChat(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    // The handshake link goes idle and closes; bob goes offline.
    clock.t += 6 * 60_000;
    a.timers.fire(5_000);
    b.timers.fire(5_000);
    b.node().online = false;
    await settle();

    const { conv } = await a.chat.send({ to: "bob", text: "first" });
    await a.chat.send({ to: "bob", text: "second" });
    await settle();
    expect(a.store.outbox().map((e) => e.kind)).toEqual(["chat:msg", "chat:msg"]);
    expect(b.chat.messages({ conv })).toEqual([]);

    // bob is back: his rendezvous turns ready and he offers alice a link, which releases
    // her queue at once (no waiting out the back-off).
    b.node().online = true;
    for (const cb of b.node().rvCbs) cb("ready");
    await vi.waitFor(() =>
      expect(b.chat.messages({ conv }).map((m) => m.text)).toEqual(["first", "second"]),
    );
    await vi.waitFor(() => expect(a.store.outbox()).toEqual([]));
    expect(a.chat.messages({ conv }).map((m) => m.delivered)).toEqual([["bob"], ["bob"]]);

    // A read receipt is sent once and never queued for retry.
    b.chat.markRead({ conv });
    await vi.waitFor(() => expect(a.chat.messages({ conv })[1]?.read).toEqual(["bob"]));
    expect(b.store.outbox()).toEqual([]);
  });

  // A stress test of the outbox: many sends a few microtasks apart all arrive in order. It does not
  // reproduce the lost flush wake-up by itself (the timing it needs is not reachable from here);
  // the shared-todos e2e (daemon/shared-todos.e2e.test.ts) is the real regression coverage of it.
  it("outbox stress: sends a few microtasks apart all arrive, in order, without waiting for the back-off", async () => {
    const net = new Net();
    const a = await withChat(net, "alice");
    const b = await withChat(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    // Two sends a few microtasks apart, for every gap width: the second must not wait for the
    // 60 s retry (the clock never moves here) when it lands as the first pass is finishing.
    const texts: string[] = [];
    let conv = "";
    for (let gap = 0; gap < 90; gap++) {
      const first = a.chat.send({ to: "bob", text: `m${gap}` });
      for (let i = 0; i < gap * 3; i++) await Promise.resolve();
      const second = a.chat.send({ to: "bob", text: `n${gap}` });
      conv = (await first).conv;
      await second;
      texts.push(`m${gap}`, `n${gap}`);
    }
    await vi.waitFor(() =>
      expect(b.chat.messages({ conv, limit: 500 }).map((m) => m.text)).toEqual(texts),
    );
  });

  it("drops queued chat for someone who is no longer an active contact", async () => {
    const net = new Net();
    const a = await withChat(net, "alice");
    const b = await withChat(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    b.node().online = false;
    clock.t += 6 * 60_000;
    a.timers.fire(5_000);
    await settle();
    await a.chat.send({ to: "bob", text: "x" });
    await settle();
    expect(a.store.outbox()).toHaveLength(1);
    await a.svc.block({ login: "bob" });
    clock.t += 31 * 60_000;
    a.timers.fire(60_000);
    await settle();
    expect(a.store.outbox()).toEqual([]);
  });
});

describe("relay address in the handshake", () => {
  const RA = "wss://relay-a.example.com/v1/mailbox";
  const RB = "ws://100.64.1.2:8787/v1/mailbox";

  it("invite relay is saved on accept, requester relay on approval, accept carries the inviter's", async () => {
    const net = new Net();
    const a = await mk(net, "alice", { homeRelay: RA });
    const b = await mk(net, "bob", { homeRelay: RB });
    const uri = await inviteFrom(a);
    const res = await b.svc.acceptInvite({ uri });
    expect(res.ok && res.contact.relay).toBe(RA);
    expect(b.store.contact("alice")?.relay).toBe(RA);
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    expect(a.store.pendingRequest("bob")?.relay).toBe(RB);
    expect(a.store.contact("bob")?.relay).toBe(RB);
    await a.svc.approve({ login: "bob" });
    expect(a.store.contact("bob")?.relay).toBe(RB);
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    expect(b.store.contact("alice")?.relay).toBe(RA);
  });

  it("a Jarvis from before relays: nothing stored, and it is reached through our home relay", async () => {
    const net = new Net();
    const a = await mk(net, "alice", { homeRelay: RA });
    const b = await mk(net, "bob", { homeRelay: RB });
    net.stripRelay.add("bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    expect(a.store.contact("bob")?.relay).toBeUndefined();
    // Signaling to bob goes out on alice's own home socket: no socket to any other relay.
    await a.node().deps.rendezvous.send(b.node().key.mbox, "env");
    expect(net.sends.filter((x) => x.from === "alice")).toEqual([
      { from: "alice", url: RA, to: b.node().key.mbox },
    ]);
    expect(net.sockets.filter((x) => x.owner === "alice").map((x) => x.url)).toEqual([RA]);
  });

  it("a stranger's ws:// relay is never dialled; wss:// is, and an approved contact's ws:// is", async () => {
    const net = new Net();
    const a = await mk(net, "alice", { homeRelay: RA });
    const b = await mk(net, "bob", { homeRelay: RB });
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    expect(a.store.pendingRequest("bob")?.relay).toBe(RB);
    // Bob is not on alice's relay: the card's ws:// relay is the only other route, and refused.
    net.offlineVia.add(RA);
    const bMbox = b.node().key.mbox;
    expect(await a.node().deps.rendezvous.send(bMbox, "env")).toBe("offline");
    expect(net.sockets.filter((x) => x.owner === "alice").map((x) => x.url)).toEqual([RA]);
    // Once approved, bob is an active contact and his tailnet relay is dialled first.
    net.offlineVia.delete(RA);
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    await a.node().deps.rendezvous.send(bMbox, "env2");
    expect(net.sends.filter((x) => x.from === "alice").at(-1)).toEqual({
      from: "alice",
      url: RB,
      to: bMbox,
    });

    // A stranger on a wss:// relay is tried there after our home relay.
    const RC = "wss://relay-c.example.com/v1/mailbox";
    const c = await mk(net, "carol", { homeRelay: RC });
    await c.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    net.offlineVia.add(RA);
    expect(await a.node().deps.rendezvous.send(c.node().key.mbox, "env3")).toBe("sent");
    expect(net.sends.filter((x) => x.from === "alice").at(-1)?.url).toBe(RC);
  });

  async function connected() {
    const net = new Net();
    const a = await mk(net, "alice", { homeRelay: RA });
    const b = await mk(net, "bob", { homeRelay: RB });
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    return { net, a, b };
  }

  it("a relay ctl from a contact updates the stored relay", async () => {
    const { a, b } = await connected();
    const link = await a.svc.link(b.node().key.mbox);
    link
      .channel("ctl")
      .send(JSON.stringify({ t: "relay", relay: "wss://new.example.com/v1/mailbox" }));
    await vi.waitFor(() =>
      expect(b.store.contact("alice")?.relay).toBe("wss://new.example.com/v1/mailbox"),
    );
  });

  it("announceRelay sends our relay to connected contacts", async () => {
    const net = new Net();
    const a = await mk(net, "alice", { homeRelay: RA });
    const b = await mk(net, "bob", { homeRelay: RB });
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    // Corrupt what bob stored, then announce: bob hears alice's relay again.
    const alice = b.store.contact("alice");
    if (alice) b.store.upsertContact({ ...alice, relay: "wss://stale.example.com/v1/mailbox" });
    await a.svc.link(b.node().key.mbox);
    a.svc.announceRelay();
    await vi.waitFor(() => expect(b.store.contact("alice")?.relay).toBe(RA));
  });

  it("invalid or oversize relay ctl is ignored", async () => {
    const { a, b } = await connected();
    const link = await a.svc.link(b.node().key.mbox);
    for (const relay of [
      "http://x.example.com/v1/mailbox",
      "wss://x.example.com/other",
      `wss://${"a".repeat(300)}.com/v1/mailbox`,
      7,
    ]) {
      link.channel("ctl").send(JSON.stringify({ t: "relay", relay }));
    }
    // Positive control: a valid one sent last is stored, so the invalid ones were processed first.
    const good = "wss://good.example.com/v1/mailbox";
    link.channel("ctl").send(JSON.stringify({ t: "relay", relay: good }));
    await vi.waitFor(() => expect(b.store.contact("alice")?.relay).toBe(good));
  });

  it("a relay ctl from a non-contact is ignored", async () => {
    const { a, b } = await connected();
    const link = await a.svc.link(b.node().key.mbox);
    const alice = b.store.contact("alice");
    if (!alice) throw new Error("setup");
    b.store.removeContact("alice");
    link
      .channel("ctl")
      .send(JSON.stringify({ t: "relay", relay: "wss://evil.example.com/v1/mailbox" }));
    await settle();
    expect(b.store.contact("alice")).toBeUndefined();
    // Positive control: once they are a contact again, the same message is stored.
    b.store.upsertContact({ ...alice, relay: RA });
    const good = "wss://good.example.com/v1/mailbox";
    link.channel("ctl").send(JSON.stringify({ t: "relay", relay: good }));
    await vi.waitFor(() => expect(b.store.contact("alice")?.relay).toBe(good));
  });

  it("a relay ctl from a blocked contact is ignored", async () => {
    const { a, b } = await connected();
    const link = await a.svc.link(b.node().key.mbox);
    const alice = b.store.contact("alice");
    if (!alice) throw new Error("setup");
    b.store.upsertContact({ ...alice, state: "blocked", blockedFrom: "active" });
    link
      .channel("ctl")
      .send(JSON.stringify({ t: "relay", relay: "wss://evil.example.com/v1/mailbox" }));
    await settle();
    expect(b.store.contact("alice")?.relay).toBe(RA);
    b.store.upsertContact({ ...alice, state: "active" });
    const good = "wss://good.example.com/v1/mailbox";
    link.channel("ctl").send(JSON.stringify({ t: "relay", relay: good }));
    await vi.waitFor(() => expect(b.store.contact("alice")?.relay).toBe(good));
  });

  it("approve takes the card's relay, else keeps the contact's own", async () => {
    const net = new Net();
    const a = await mk(net, "alice", { homeRelay: RA });
    const b = await mk(net, "bob", { homeRelay: RB });
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    // The contact row lost its relay: approve restores it from the card alone.
    const row = a.store.contact("bob");
    const card = a.store.pendingRequest("bob");
    if (!row || !card) throw new Error("setup");
    const { relay: _r, ...bare } = row;
    a.store.upsertContact(bare);
    expect(a.store.contact("bob")?.relay).toBeUndefined();
    await a.svc.approve({ login: "bob" });
    expect(a.store.contact("bob")?.relay).toBe(RB);

    // The card carries no relay: the contact's stored one is kept.
    const c = await mk(net, "carol");
    await c.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const crow = a.store.contact("carol");
    const ccard = a.store.pendingRequest("carol");
    if (!crow || !ccard) throw new Error("setup");
    const { relay: _c, ...cbare } = ccard;
    a.store.putPendingRequest(cbare);
    a.store.upsertContact({ ...crow, relay: RB });
    await a.svc.approve({ login: "carol" });
    expect(a.store.contact("carol")?.relay).toBe(RB);
  });

  it("accepting an invite without a relay keeps the contact's existing relay", async () => {
    const net = new Net();
    // No home relay: alice's invite carries none.
    const a = await mk(net, "alice", { network: {} });
    const b = await mk(net, "bob");
    const uri = await inviteFrom(a);
    const aKey = await a.svc.deviceKey();
    b.store.upsertContact({
      login: "alice",
      displayLogin: "alice",
      fp: aKey.fp,
      mbox: aKey.mbox,
      relay: RA,
      state: "pending-incoming",
      roles: {},
      addedAt: 1,
    });
    const res = await b.svc.acceptInvite({ uri });
    expect(res.ok).toBe(true);
    expect(b.store.contact("alice")?.relay).toBe(RA);
  });
});

describe("parseCtl relay", () => {
  const RELAY = "wss://r.example.com/v1/mailbox";
  it("accepts relay on accept and the relay message, strictly", () => {
    const nonce = "abcdefghijklmnopqrstuv";
    expect(parseCtl(JSON.stringify({ t: "contact-accept", nonce, relay: RELAY }))).toEqual({
      t: "contact-accept",
      nonce,
      relay: RELAY,
    });
    expect(parseCtl(JSON.stringify({ t: "contact-accept", nonce }))).toEqual({
      t: "contact-accept",
      nonce,
    });
    expect(parseCtl(JSON.stringify({ t: "contact-accept", nonce, relay: "x" }))).toBeUndefined();
    expect(parseCtl(JSON.stringify({ t: "relay", relay: RELAY }))).toEqual({
      t: "relay",
      relay: RELAY,
    });
    expect(parseCtl(JSON.stringify({ t: "relay", relay: RELAY, x: 1 }))).toBeUndefined();
    expect(parseCtl(JSON.stringify({ t: "relay" }))).toBeUndefined();
  });
});

describe("home relay and contact relays", () => {
  const R1 = "wss://relay-one.example.com/v1/mailbox";
  const R2 = "ws://100.64.1.2:8787/v1/mailbox";

  async function pair() {
    const net = new Net();
    const a = await mk(net, "alice", { homeRelay: R1 });
    const b = await mk(net, "bob", { homeRelay: R2 });
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    return { net, a, b };
  }

  it("signaling to a contact goes through the contact's relay, the answer through ours", async () => {
    const { net, a, b } = await pair();
    const aMbox = a.node().key.mbox;
    const bMbox = b.node().key.mbox;
    await a.node().deps.rendezvous.send(bMbox, "offer");
    await b.node().deps.rendezvous.send(aMbox, "answer");
    expect(net.sends).toEqual([
      { from: "alice", url: R2, to: bMbox },
      { from: "bob", url: R1, to: aMbox },
    ]);
    expect(a.svc.networkStatus().sockets).toEqual([
      { url: R1, role: "home", state: "ready" },
      { url: R2, role: "contact", state: "ready" },
    ]);
  });

  it("status names the home relay; an unusable one is unconfigured with its reason", async () => {
    const net = new Net();
    const a = await mk(net, "alice", { homeRelay: R1 });
    expect(await a.svc.status()).toMatchObject({ rendezvous: "ready", homeRelay: R1 });
    expect(a.svc.networkStatus()).toMatchObject({ home: "ready", url: R1 });

    const bad = await mk(net, "bob", { network: { network: "custom", rendezvousUrl: "ftp://x" } });
    expect(await bad.svc.status()).toMatchObject({
      rendezvous: "unconfigured",
      homeRelayIssue: "invalid",
    });
    const ts = await mk(net, "carol", { network: { network: "tailscale" } });
    expect(ts.svc.networkStatus()).toMatchObject({
      network: "tailscale",
      home: "unconfigured",
      issue: "tailscale-not-running",
      sockets: [],
    });
    // An unknown method or an out-of-range port is reported, not a failure.
    const odd = await mk(net, "dave", { network: { network: "wifi", rendezvousUrl: R1 } });
    expect(odd.svc.networkStatus()).toMatchObject({ network: "wifi", issue: "invalid" });
    const port = await mk(net, "erin", { network: { network: "tailscale", tailscalePort: 0 } });
    expect(await port.svc.status()).toMatchObject({
      rendezvous: "unconfigured",
      homeRelayIssue: "invalid",
    });
    expect(net.sockets.filter((s) => s.owner !== "alice")).toEqual([]);
  });

  it("switching the connection method moves the sockets and tells contacts, links stay up", async () => {
    const { net, a, b } = await pair();
    const link = await a.svc.link(b.node().key.mbox);
    const closesBefore = net.closes;
    const R3 = "wss://jarvis-relay.alice.workers.dev/v1/mailbox";
    const status = await a.svc.setNetwork({ network: "cloudflare", relayUrl: R3 });
    expect(status).toMatchObject({ network: "cloudflare", home: "ready", url: R3 });
    const mine = net.sockets.filter((s) => s.owner === "alice");
    // The old home keeps receiving for the grace period.
    expect(mine.map((s) => [s.url, s.closed])).toEqual([
      [R1, false],
      [R3, false],
    ]);
    expect(a.svc.networkStatus().sockets.map((s) => [s.url, s.role])).toEqual([
      [R3, "home"],
      [R1, "previous-home"],
    ]);
    await vi.waitFor(() => expect(b.store.contact("alice")?.relay).toBe(R3));
    expect(net.closes).toBe(closesBefore);
    expect(a.svc.isOnline(link)).toBe(true);
    clock.t += 10 * 60_000 + 1;
    a.timers.fire(5_000);
    expect(mine.map((s) => [s.url, s.closed])).toEqual([
      [R1, true],
      [R3, false],
    ]);
    // New invites carry the new relay.
    expect(parseInviteUri(await inviteFrom(a))?.payload.relay).toBe(R3);
    // The same settings again change nothing.
    await a.svc.setNetwork({ network: "cloudflare", relayUrl: R3 });
    expect(net.sockets.filter((s) => s.owner === "alice")).toHaveLength(2);
  });

  it("a method with no relay closes the relay sockets but keeps links; switching back announces", async () => {
    const { net, a, b } = await pair();
    const link = await a.svc.link(b.node().key.mbox);
    const closesBefore = net.closes;
    const off = await a.svc.setNetwork({ network: "tailscale" });
    expect(off).toMatchObject({
      home: "unconfigured",
      issue: "tailscale-not-running",
      sockets: [],
    });
    expect(net.sockets.filter((s) => s.owner === "alice").every((s) => s.closed)).toBe(true);
    expect(await a.svc.status()).toMatchObject({ rendezvous: "unconfigured" });
    // Calls, rooms and co-editing ride the PeerLink: it is still up and still answers.
    expect(net.closes).toBe(closesBefore);
    expect(a.svc.isOnline(link)).toBe(true);
    expect(stateOf(a, "bob")).toBe("active");
    const R4 = "wss://r4.example.com/v1/mailbox";
    const on = await a.svc.setNetwork({ network: "custom", rendezvousUrl: R4 });
    expect(on).toMatchObject({ home: "ready", url: R4 });
    expect(net.sockets.filter((s) => s.owner === "alice" && !s.closed).map((s) => s.url)).toEqual([
      R4,
    ]);
    await vi.waitFor(() => expect(b.store.contact("alice")?.relay).toBe(R4));
    expect(net.closes).toBe(closesBefore);
  });

  it("leaving our Tailscale relay: its socket closes once the relay stops, not after 10 minutes", async () => {
    const net = new Net();
    const TS1 = "ws://100.90.0.1:8787/v1/mailbox";
    const TS2 = "ws://100.90.0.7:8787/v1/mailbox";
    let running: string | undefined = TS1;
    const a = await mk(net, "alice", {
      network: { network: "tailscale" },
      tailscaleRelay: () => (running === undefined ? undefined : { url: running }),
    });
    const open = () =>
      net.sockets.filter((s) => s.owner === "alice" && !s.closed).map((s) => s.url);
    expect(open()).toEqual([TS1]);
    // Settings switches first; the relay is still up for a moment: the socket stays.
    const R4 = "wss://r4.example.com/v1/mailbox";
    await a.svc.setNetwork({ network: "custom", rendezvousUrl: R4 });
    expect(open()).toEqual([TS1, R4]);
    // The relay stops (Settings released it) and tells collab: the old socket closes now.
    running = undefined;
    await a.svc.refreshNetwork();
    expect(open()).toEqual([R4]);
    expect(a.svc.networkStatus().sockets.map((s) => s.role)).toEqual(["home"]);

    // In tailscale mode, the relay moving to a new address drops the old one at once.
    running = TS1;
    await a.svc.setNetwork({ network: "tailscale" });
    expect(open()).toEqual([R4, TS1]);
    running = TS2;
    await a.svc.refreshNetwork();
    expect(open()).toEqual([R4, TS2]);
    expect(a.svc.networkStatus().sockets.map((s) => [s.url, s.role])).toEqual([
      [TS2, "home"],
      [R4, "previous-home"],
    ]);
  });
});

describe("collab-peer: card requests (Let people find me on GitHub)", () => {
  /** Alice's card as bob's lookup would verify it. */
  const cardOf = (s: Svc) => {
    const key = s.node().key;
    return { login: s.name, fp: key.fp, mbox: key.mbox, relay: FAKE_HOME };
  };
  const policy = (on: { enabled: boolean; related: Set<string>; asked: string[] }): CardPolicy => ({
    enabled: () => on.enabled,
    related: async (login) => {
      on.asked.push(login);
      return on.related.has(login.toLowerCase());
    },
  });

  it("a verified follower's card request lands in the Inbox; approving connects both", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const b = await mk(net, "bob");
    const r = await b.svc.connectFromCard(cardOf(a));
    expect(r.ok).toBe(true);
    expect(stateOf(b, "alice")).toBe("pending-outgoing");
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    expect(a.store.pendingRequest("bob")?.source).toBe("github-card");
    // Asked before answering the offer, and again (cached by the caller) for the request.
    expect(on.asked).toEqual(["bob", "bob"]);
    expect(a.notified).toEqual(["bob"]);
    expect(stateOf(a, "bob")).toBe("pending-incoming");
    // No invite behind it: the request does not lapse as an "expired invite".
    expect(await a.svc.requests()).toHaveLength(1);

    await a.svc.approve({ login: "bob" });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    expect(stateOf(a, "bob")).toBe("active");
    expect(a.store.outbox()).toEqual([]);
    expect(b.store.outbox()).toEqual([]);
  });

  it("is ignored while discoverable is off", async () => {
    const net = new Net();
    const on = { enabled: false, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const b = await mk(net, "bob");
    await b.svc.connectFromCard(cardOf(a));
    await settle();
    expect(await a.svc.requests()).toEqual([]);
    expect(a.store.contact("bob")).toBeUndefined();
    expect(on.asked).toEqual([]);
    // Nothing reached alice's GitHub lookups: the offer was dropped at the gate.
    expect(stateOf(b, "alice")).toBe("pending-outgoing");
  });

  it("is ignored from someone who neither follows alice nor is followed by her", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set<string>(), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const m = await mk(net, "mallory");
    await m.svc.connectFromCard(cardOf(a));
    await vi.waitFor(() => expect(on.asked).toEqual(["mallory"]));
    await settle();
    expect(await a.svc.requests()).toEqual([]);
    expect(a.store.contact("mallory")).toBeUndefined();
    expect(a.notified).toEqual([]);
  });

  it("is ignored when the requester's key is not on their GitHub account", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const b = await mk(net, "bob");
    // The link itself is verified with a cached key; the request re-checks GitHub fresh.
    const keys = net.keys.get("bob") ?? [];
    net.gateLogin = "bob";
    let open!: () => void;
    net.githubGate = new Promise((r) => {
      open = r;
    });
    await b.svc.connectFromCard(cardOf(a));
    await settle();
    net.keys.set("bob", []);
    open();
    await settle();
    expect(await a.svc.requests()).toEqual([]);
    // Only the offer's check ran: the request stopped at the key, before its own.
    expect(on.asked).toEqual(["bob"]);
    net.keys.set("bob", keys);
  });

  it("a declined card request keeps that sender out for a day", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const b = await mk(net, "bob");
    await b.svc.connectFromCard(cardOf(a));
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.decline({ login: "bob" });
    await vi.waitFor(() => expect(b.store.contact("alice")).toBeUndefined());

    await b.svc.connectFromCard(cardOf(a));
    await settle();
    expect(await a.svc.requests()).toEqual([]);
    expect(await a.node().deps.strangerOfferAllowed("zzzzzzzzzzzzzzzzzzzzzz", "bob")).toBe(false);
    clock.t += 24 * 60 * 60_000 + 1;
    expect(await a.node().deps.strangerOfferAllowed("zzzzzzzzzzzzzzzzzzzzzz", "bob")).toBe(true);
  });

  it("forged offers under other logins never block a real follower; unknown lookups are capped", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const known = new Map<string, boolean>([["bob", true]]);
    const a = await mk(net, "alice", {
      cards: { ...policy(on), relatedCached: (login) => known.get(login.toLowerCase()) },
    });
    const allowed = (login: string) =>
      a.node().deps.strangerOfferAllowed("zzzzzzzzzzzzzzzzzzzzzz", login);
    // Forged offers naming bob, and many made-up logins: none of them uses up anything of bob's.
    for (let i = 0; i < 100; i++) expect(await allowed("bob")).toBe(true);
    for (let i = 0; i < 30; i++) await allowed(`x${i}`);
    expect(on.asked.length).toBe(20);
    expect(await allowed("bob")).toBe(true);
    expect(await allowed("carol")).toBe(false);
    clock.t += 10 * 60_000 + 1;
    on.related.add("carol");
    expect(await allowed("carol")).toBe(true);
    expect(await allowed("alice")).toBe(false);
    on.enabled = false;
    expect(await allowed("bob")).toBe(false);
  });

  it("answers no offer from someone unrelated: our addresses go only to followers and followed", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const allowed = (login: string) =>
      a.node().deps.strangerOfferAllowed("zzzzzzzzzzzzzzzzzzzzzz", login);
    expect(await allowed("mallory")).toBe(false);
    expect(await allowed("bob")).toBe(true);
    expect(on.asked).toEqual(["mallory", "bob"]);
  });

  it("both pressed Connect: the requests cross and both become active, no Inbox card", async () => {
    const net = new Net();
    const onA = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const onB = { enabled: true, related: new Set(["alice"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(onA) });
    const b = await mk(net, "bob", { cards: policy(onB) });
    net.hold();
    const pa = a.svc.connectFromCard(cardOf(b));
    const pb = b.svc.connectFromCard(cardOf(a));
    await settle();
    net.release();
    await Promise.all([pa, pb]);
    await vi.waitFor(() => {
      expect(stateOf(a, "bob")).toBe("active");
      expect(stateOf(b, "alice")).toBe("active");
    });
    expect(a.notified).toEqual([]);
    expect(b.notified).toEqual([]);
  });

  it("Connect on someone who already asked us approves their request", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const b = await mk(net, "bob");
    await b.svc.connectFromCard(cardOf(a));
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const r = await a.svc.connectFromCard(cardOf(b));
    expect(r).toMatchObject({ ok: true, contact: { state: "active" } });
    await vi.waitFor(() => expect(stateOf(b, "alice")).toBe("active"));
    expect(await a.svc.connectFromCard(cardOf(b))).toEqual({
      ok: false,
      reason: "already-contact",
    });
    expect(await a.svc.connectFromCard(cardOf(a))).toEqual({ ok: false, reason: "self" });
  });

  it("the Inbox card says it came from GitHub", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const b = await mk(net, "bob");
    await b.svc.connectFromCard(cardOf(a));
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    expect((await a.svc.requests())[0]).toMatchObject({ login: "bob", source: "github-card" });
  });

  it("a card request never replaces a waiting invite request", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const b = await mk(net, "bob");
    await b.svc.acceptInvite({ uri: await inviteFrom(a) });
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    const before = a.store.pendingRequest("bob");
    expect(before?.source).toBeUndefined();
    // Bob also presses Connect from GitHub (his contact is reset to send it).
    b.store.removeContact("alice");
    await b.svc.connectFromCard(cardOf(a));
    await settle();
    expect(a.store.pendingRequest("bob")).toEqual(before);
    // Approving it still spends the invite as before.
    await a.svc.approve({ login: "bob" });
    expect(a.store.contact("bob")?.state).toBe("active");
  });

  it("a declined sender stays out after a restart", async () => {
    const net = new Net();
    const dir = await mkdtemp(join(tmpdir(), "peer-decl-"));
    dirs.push(dir);
    const dbPath = join(dir, "collab.db");
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on), dbPath });
    const b = await mk(net, "bob");
    await b.svc.connectFromCard(cardOf(a));
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    await a.svc.decline({ login: "bob" });
    a.svc.stop();
    const a2 = await mk(net, "alice", { cards: policy(on), dbPath, home: a.home });
    expect(await a2.node().deps.strangerOfferAllowed("zzzzzzzzzzzzzzzzzzzzzz", "bob")).toBe(false);
    clock.t += 24 * 60 * 60_000 + 1;
    expect(await a2.node().deps.strangerOfferAllowed("zzzzzzzzzzzzzzzzzzzzzz", "bob")).toBe(true);
  });

  it("a card's ws:// relay is not dialled until they accept; wss:// is", async () => {
    const net = new Net();
    const a = await mk(net, "alice");
    const b = await mk(net, "bob");
    const key = a.node().key;
    const card = (relay: string) => ({ login: "alice", fp: key.fp, mbox: key.mbox, relay });
    await b.svc.connectFromCard(card("ws://10.0.0.9:8787/v1/mailbox"));
    await b.node().deps.rendezvous.send(key.mbox, "env");
    expect(net.sends.filter((x) => x.from === "bob").at(-1)?.url).toBe(FAKE_HOME);
    expect(net.sockets.some((x) => x.owner === "bob" && x.url.includes("10.0.0.9"))).toBe(false);
    b.store.removeContact("alice");
    await b.svc.connectFromCard(card("wss://relay.example.com/v1/mailbox"));
    await b.node().deps.rendezvous.send(key.mbox, "env2");
    expect(net.sends.filter((x) => x.from === "bob").at(-1)?.url).toBe(
      "wss://relay.example.com/v1/mailbox",
    );
  });

  it("an unanswered card request lapses after 7 days and the sender is told", async () => {
    const net = new Net();
    const on = { enabled: true, related: new Set(["bob"]), asked: [] as string[] };
    const a = await mk(net, "alice", { cards: policy(on) });
    const b = await mk(net, "bob");
    await b.svc.connectFromCard(cardOf(a));
    await vi.waitFor(async () => expect(await a.svc.requests()).toHaveLength(1));
    clock.t += 7 * 86_400_000 + 1;
    expect(await a.svc.requests()).toEqual([]);
    await vi.waitFor(() => expect(b.store.contact("alice")).toBeUndefined());
  });

  it("a card request is strict on the wire: an unknown source is dropped", () => {
    const base = {
      t: "contact-request",
      nonce: "AAAAAAAAAAAAAAAAAAAAAA",
      inviteFp: `SHA256:${"a".repeat(43)}`,
      requester: {
        login: "bob",
        fp: `SHA256:${"b".repeat(43)}`,
        mbox: "0".repeat(32),
        publicSsh: "ssh-ed25519 AAAA",
      },
    };
    expect(parseCtl(JSON.stringify({ ...base, source: "github-card" }))).toMatchObject({
      source: "github-card",
    });
    expect(parseCtl(JSON.stringify({ ...base, source: "other" }))).toBeUndefined();
    expect(parseCtl(JSON.stringify(base))).not.toHaveProperty("source");
  });
});
