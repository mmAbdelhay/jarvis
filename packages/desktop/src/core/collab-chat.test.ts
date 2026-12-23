import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Channel,
  type CollabStore,
  createSqliteCollabStore,
  type DeviceKey,
  loadOrCreateDeviceKey,
  type PeerLink,
} from "@jarvis/platform";
import {
  chatOpSigData,
  chatPreview,
  chatThreadSigData,
  formatRoomMarker,
  formatTaskMessage,
  type PrGhPort,
  prStateLine,
  prTrackLine,
} from "@jarvis/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHAT_RATE_MAX,
  type ChatOutboxKind,
  type ChatService,
  type ChatUpdate,
  chatSigData,
  convSigData,
  createChatService,
  directConvId,
} from "./collab-chat.js";
import { createPrsService, type PrsService } from "./collab-prs.js";
import type { TasksService } from "./collab-tasks.js";
import type { FixRoomsService } from "./fix-rooms.js";

// ---- in-memory links: a pair of PeerLink ends per two people -----------------

type End = PeerLink & { closed: boolean; deliver(label: string, text: string): void };
function linkPair(a: Person, b: Person): [End, End] {
  const handlers = [new Map<string, (t: string) => void>(), new Map<string, (t: string) => void>()];
  const mk = (i: 0 | 1, remote: Person, local: Person): End => {
    const end: End = {
      closed: false,
      remote: { login: remote.login, fp: remote.key.fp, mbox: remote.key.mbox },
      localMbox: local.key.mbox,
      channel(label): Channel {
        return {
          send(text) {
            if (end.closed) throw new Error("closed");
            queueMicrotask(() => handlers[1 - i]?.get(label)?.(text));
          },
          onMessage(cb) {
            handlers[i]?.set(label, cb);
          },
        };
      },
      onClose() {},
      close() {
        end.closed = true;
      },
      /** Injects a frame as if the remote had sent it. */
      deliver(label, text) {
        handlers[i]?.get(label)?.(text);
      },
    };
    return end;
  };
  const ab = mk(0, b, a);
  const ba = mk(1, a, b);
  a.links.set(b.login, ab);
  b.links.set(a.login, ba);
  a.chat.attach(ab);
  b.chat.attach(ba);
  return [ab, ba];
}

type Queued = { id: number; toMbox: string; kind: ChatOutboxKind; payload: string };
type Person = {
  login: string;
  key: DeviceKey;
  store: CollabStore;
  chat: ChatService;
  outbox: Queued[];
  pushes: ChatUpdate[];
  notified: string[];
  links: Map<string, End>;
  logs: string[];
  released: string[];
  mentioned: string[];
  typings: { conv: string; from: string; thread?: string }[];
  online: Set<string>;
  hidden?: boolean;
  infos: { name?: string; preview: string; conv?: string; thread?: string }[];
  missed: { from: string; at: number; kind: string }[];
  prs?: PrsService;
  tasks?: Pick<TasksService, "onMessage" | "forConv">;
  fixRooms?: Pick<FixRoomsService, "onMessage" | "isTrusted" | "viewFor">;
  turns: string[];
  activityReads: unknown[];
};

const T0 = 1_700_000_000_000;
const clock = { t: T0 };
const dirs: string[] = [];
let seq = 0;

async function person(login: string, gh?: PrGhPort): Promise<Person> {
  const dir = await mkdtemp(join(tmpdir(), `chat-${login}-`));
  dirs.push(dir);
  const key = await loadOrCreateDeviceKey(dir);
  const store = createSqliteCollabStore(":memory:");
  const p = {
    login,
    key,
    store,
    outbox: [] as Queued[],
    pushes: [] as ChatUpdate[],
    notified: [] as string[],
    links: new Map<string, End>(),
    logs: [] as string[],
    released: [] as string[],
    mentioned: [] as string[],
    typings: [] as { conv: string; from: string; thread?: string }[],
    online: new Set<string>(),
    infos: [] as { name?: string; preview: string }[],
    missed: [] as { from: string; at: number; kind: string }[],
    activityReads: [] as unknown[],
    turns: [] as string[],
  } as Person;
  p.chat = createChatService({
    store,
    self: () => login,
    key: async () => key,
    now: () => clock.t,
    push: (u) => p.pushes.push(u),
    notify: (l, info) => {
      p.notified.push(l);
      if (info) p.infos.push(info);
    },
    notifyMention: (l) => p.mentioned.push(l),
    typing: (u) => p.typings.push(u),
    online: (l) => p.online.has(l),
    appearOffline: () => p.hidden === true,
    missedCall: (from, at, kind) => p.missed.push({ from: from.login, at, kind }),
    log: (l) => p.logs.push(l),
    readActivity: (i) => p.activityReads.push(i),
    prs: {
      forConv: (c) => p.prs?.forConv(c) ?? (() => undefined),
      onMessage: (m) => p.prs?.onMessage(m) ?? false,
      changed: (conv, id) => p.prs?.changed(conv, id),
    },
    tasks: {
      forConv: (c) => p.tasks?.forConv(c) ?? new Map(),
      onMessage: (m) => p.tasks?.onMessage(m) ?? { handled: false, quiet: false },
    },
    fixRooms: {
      onMessage: (m) => p.fixRooms?.onMessage(m) ?? { handled: false, quiet: false },
      isTrusted: (m) => p.fixRooms?.isTrusted(m) ?? false,
      viewFor: (c, r) => p.fixRooms?.viewFor(c, r),
    },
    outbox: {
      enqueue: (toMbox, kind, payload) => p.outbox.push({ id: ++seq, toMbox, kind, payload }),
      drop: (toMbox, kind, match) => {
        p.outbox = p.outbox.filter(
          (e) => !(e.toMbox === toMbox && e.kind === kind && match(e.payload)),
        );
      },
      release: (toMbox) => p.released.push(toMbox),
    },
  });
  if (gh !== undefined) {
    p.prs = createPrsService({
      store,
      self: () => login,
      now: () => clock.t,
      gh,
      push: (u) => p.pushes.push(u),
      send: (i) => p.chat.send(i),
      active: () => true,
      turnToMe: (i) => p.turns.push(`${i.repo}#${i.number}`),
    });
  }
  return p;
}

/** Makes each of `people` an active contact of every other one. */
function befriend(...people: Person[]): void {
  for (const p of people) {
    for (const q of people) {
      if (p === q) continue;
      p.store.upsertContact({
        login: q.login,
        displayLogin: q.login.toUpperCase(),
        fp: q.key.fp,
        mbox: q.key.mbox,
        state: "active",
        roles: {},
        addedAt: 1,
      });
      p.store.setContactKey(q.login, q.key.publicSsh);
    }
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

/** What collab-peer's outbox pass does once: sends every entry on the open link. */
async function flush(p: Person, people: Person[]): Promise<void> {
  for (const e of [...p.outbox]) {
    const to = people.find((q) => q.key.mbox === e.toMbox);
    const link = to && p.links.get(to.login);
    if (!link || link.closed) continue;
    link.channel("chat").send(e.payload);
    if (e.kind === "chat:rcpt") p.outbox = p.outbox.filter((x) => x.id !== e.id);
  }
  await settle();
}

afterEach(async () => {
  clock.t = T0;
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("collab-chat: 1:1", () => {
  it("delivers a message, receipts it delivered then read, and notifies without the text", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    const { conv, id } = await a.chat.send({ to: "bob", text: "hi bob" });
    expect(conv).toBe(directConvId("bob", "alice"));
    expect(a.outbox.map((e) => e.kind)).toEqual(["chat:msg"]);
    await flush(a, [b]);
    expect(b.chat.messages({ conv }).map((m) => [m.from, m.text, m.mine])).toEqual([
      ["alice", "hi bob", false],
    ]);
    expect(b.notified).toEqual(["ALICE"]);
    expect(b.pushes).toContainEqual({ conv });
    expect(b.chat.list()).toMatchObject([{ id: conv, kind: "direct", unread: 1 }]);
    // The delivered receipt cleared alice's outbox.
    expect(a.outbox).toEqual([]);
    expect(a.chat.messages({ conv })[0]).toMatchObject({
      id,
      mine: true,
      delivered: ["bob"],
      read: [],
    });

    b.chat.markRead({ conv });
    expect(b.chat.list()[0]?.unread).toBe(0);
    expect(b.outbox.map((e) => e.kind)).toEqual(["chat:rcpt"]);
    await flush(b, [a]);
    expect(b.outbox).toEqual([]);
    expect(a.chat.messages({ conv })[0]).toMatchObject({ delivered: ["bob"], read: ["bob"] });
  });

  it("keeps messages queued while the link is down and delivers them in order", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    const one = await a.chat.send({ to: "bob", text: "one" });
    clock.t -= 5_000; // a clock step back keeps the order: `at` is monotonic per conversation
    await a.chat.send({ to: "bob", text: "two" });
    await flush(a, [b]); // no link: nothing goes
    expect(a.outbox).toHaveLength(2);
    linkPair(a, b);
    await flush(a, [b]);
    expect(b.chat.messages({ conv: one.conv }).map((m) => m.text)).toEqual(["one", "two"]);
    expect(a.outbox).toEqual([]);
  });

  it("stores a replayed message once and still answers with a receipt", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    await a.chat.send({ to: "bob", text: "once" });
    const frame = a.outbox[0]?.payload as string;
    await flush(a, [b]);
    let receipts = 0;
    // Watch what reaches alice from now on (this replaces her chat handler).
    a.links
      .get("bob")
      ?.channel("chat")
      .onMessage((t) => {
        if (JSON.parse(t).t === "rcpt") receipts++;
      });
    b.links.get("alice")?.deliver("chat", frame);
    b.links.get("alice")?.deliver("chat", frame);
    await settle();
    expect(b.chat.messages({ conv: directConvId("alice", "bob") })).toHaveLength(1);
    expect(b.notified).toEqual(["ALICE"]);
    expect(receipts).toBe(2);
  });
});

describe("collab-chat: untrusted frames", () => {
  async function pair() {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    return { a, b, conv: directConvId("alice", "bob") };
  }
  const frame = (a: Person, conv: string, over: Record<string, unknown> = {}) => {
    const id = `${String(++seq).padStart(22, "x")}`.slice(-22);
    const at = clock.t;
    const text = "hello";
    return JSON.stringify({
      t: "msg",
      id,
      conv,
      from: a.login,
      at,
      text,
      sig: a.key.sign(chatSigData(conv, id, at, text)),
      ...over,
    });
  };

  it("drops a bad signature, a forged from, and a text the signature does not cover", async () => {
    const { a, b, conv } = await pair();
    const inject = (t: string) => b.links.get("alice")?.deliver("chat", t);
    inject(frame(a, conv, { sig: "A".repeat(86) }));
    inject(frame(a, conv, { text: "tampered" }));
    // A valid signature by alice, but claiming to be carol: nobody speaks for someone else.
    inject(frame(a, conv, { from: "carol" }));
    await settle();
    expect(b.chat.messages({ conv })).toEqual([]);
    expect(b.notified).toEqual([]);
    expect(b.logs.some((l) => /bad signature/.test(l))).toBe(true);
  });

  it("a room marker with a bad signature never reaches the fix-room hook", async () => {
    const { a, b, conv } = await pair();
    const seen: string[] = [];
    b.fixRooms = {
      onMessage: (m) => {
        seen.push(m.id);
        return { handled: true, quiet: true };
      },
      isTrusted: () => true,
      viewFor: () => undefined,
    };
    const text = formatRoomMarker(
      { kind: "done", team: "j-0123456789ab", confirmed: 1, total: 1 },
      "en",
    );
    const inject = (t: string) => b.links.get("alice")?.deliver("chat", t);
    inject(frame(a, conv, { text, sig: "A".repeat(86) }));
    inject(frame(a, conv, { text }));
    await settle();
    expect(seen).toEqual([]);
    expect(b.chat.messages({ conv })).toEqual([]);
  });

  it("drops messages from a stranger or a removed contact, and oversize or malformed frames", async () => {
    const { a, b, conv } = await pair();
    const link = b.links.get("alice") as End;
    link.deliver("chat", "not json");
    link.deliver("chat", JSON.stringify({ t: "msg", text: "x".repeat(200_000) }));
    link.deliver("chat", frame(a, "../../etc/passwd"));
    b.store.upsertContact({
      ...(b.store.contact("alice") as NonNullable<ReturnType<CollabStore["contact"]>>),
      state: "blocked",
    });
    link.deliver("chat", frame(a, conv));
    await settle();
    expect(b.chat.messages({ conv })).toEqual([]);
    expect(b.chat.list()).toEqual([]);
  });

  it("rate-limits a contact to 200 frames a minute", async () => {
    const { a, b, conv } = await pair();
    const link = b.links.get("alice") as End;
    for (let i = 0; i < CHAT_RATE_MAX + 20; i++) link.deliver("chat", frame(a, conv));
    await settle();
    expect(b.chat.messages({ conv, limit: 1000 })).toHaveLength(CHAT_RATE_MAX);
    expect(b.logs.some((l) => /rate limit/.test(l))).toBe(true);
    clock.t += 60_000;
    link.deliver("chat", frame(a, conv));
    await settle();
    expect(b.chat.messages({ conv, limit: 1000 })).toHaveLength(CHAT_RATE_MAX + 1);
  });

  it("ignores receipts for messages that are not ours", async () => {
    const { a, b, conv } = await pair();
    await b.chat.send({ to: "alice", text: "mine" });
    await flush(b, [a]);
    const [m] = a.chat.messages({ conv });
    // bob claims alice's view of bob's own message as "read by bob": not alice's message.
    a.links
      .get("bob")
      ?.deliver("chat", JSON.stringify({ t: "rcpt", conv, id: m?.id, kind: "read", at: clock.t }));
    await settle();
    expect(a.store.receipts(conv)).toEqual([]);
  });

  it("rejects a group record that would take over a 1:1 conversation id", async () => {
    const { a, b } = await pair();
    const conv = directConvId("alice", "bob");
    const members = ["alice", "bob"];
    b.links.get("alice")?.deliver(
      "chat",
      JSON.stringify({
        t: "conv",
        conv,
        members,
        title: "evil",
        creator: "alice",
        sig: a.key.sign(convSigData(conv, members, "evil", "alice")),
      }),
    );
    await settle();
    expect(b.store.conversation(conv)).toBeUndefined();
  });

  it("refuses to send empty or over-16-KiB text, or to a non-contact", async () => {
    const { a } = await pair();
    await expect(a.chat.send({ to: "bob", text: "  " })).rejects.toThrow(/empty/);
    await expect(a.chat.send({ to: "bob", text: "é".repeat(8193) })).rejects.toThrow(/too long/);
    await expect(a.chat.send({ to: "mallory", text: "hi" })).rejects.toThrow(/contact/);
  });
});

describe("collab-chat: groups", () => {
  it("creates a group, fans messages out to every member, and acks the record", async () => {
    const a = await person("alice");
    const b = await person("bob");
    const c = await person("carol");
    befriend(a, b, c);
    linkPair(a, b);
    linkPair(a, c);
    linkPair(b, c);
    const { conv } = await a.chat.createGroup({
      members: ["Bob", "carol"],
      title: "team\u202e\u0007 x",
    });
    expect(a.outbox.map((e) => e.kind)).toEqual(["chat:conv", "chat:conv"]);
    await a.chat.send({ conv, text: "hello all" });
    await flush(a, [b, c]);
    expect(a.outbox).toEqual([]); // conv-acks and delivered receipts
    for (const p of [b, c]) {
      expect(p.chat.list()).toMatchObject([
        {
          id: conv,
          kind: "group",
          members: ["alice", "bob", "carol"],
          title: "team x",
          creator: "alice",
        },
      ]);
      expect(p.chat.messages({ conv }).map((m) => m.text)).toEqual(["hello all"]);
    }
    await c.chat.send({ conv, text: "hi from carol" });
    await flush(c, [a, b]);
    expect(b.chat.messages({ conv }).map((m) => [m.from, m.text])).toEqual([
      ["alice", "hello all"],
      ["carol", "hi from carol"],
    ]);
    expect(a.chat.messages({ conv })[0]?.delivered).toEqual(["bob", "carol"]);
  });

  it("caps groups at 4 and lists members we cannot reach", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    await expect(a.chat.createGroup({ members: ["bob", "c", "d", "e"] })).rejects.toThrow(/size/);
    await expect(a.chat.createGroup({ members: ["bob", "dave"] })).rejects.toThrow(/not a contact/);
    // bob's group with someone alice does not know.
    const conv = `g${"G".repeat(21)}`;
    const members = ["alice", "bob", "zed"];
    linkPair(a, b);
    a.links.get("bob")?.deliver(
      "chat",
      JSON.stringify({
        t: "conv",
        conv,
        members,
        title: "",
        creator: "bob",
        sig: b.key.sign(convSigData(conv, members, "", "bob")),
      }),
    );
    await settle();
    expect(a.chat.list()).toMatchObject([{ id: conv, unreachable: ["zed"] }]);
  });

  it("drops a group record not signed by its creator, or announced by someone else", async () => {
    const a = await person("alice");
    const b = await person("bob");
    const c = await person("carol");
    befriend(a, b, c);
    linkPair(a, b);
    const conv = `g${"H".repeat(21)}`;
    const members = ["alice", "bob", "carol"];
    const rec = (creator: string, sig: string) =>
      JSON.stringify({ t: "conv", conv, members, title: "", creator, sig });
    // bob relays a record carol signed: only the creator announces.
    a.links
      .get("bob")
      ?.deliver("chat", rec("carol", c.key.sign(convSigData(conv, members, "", "carol"))));
    a.links
      .get("bob")
      ?.deliver("chat", rec("bob", c.key.sign(convSigData(conv, members, "", "bob"))));
    await settle();
    expect(a.chat.list()).toEqual([]);
  });
});

describe("collab-chat: review fixes", () => {
  async function trio() {
    const a = await person("alice");
    const b = await person("bob");
    const c = await person("carol");
    befriend(a, b, c);
    linkPair(a, b);
    linkPair(a, c);
    linkPair(b, c);
    const { conv } = await a.chat.createGroup({ members: ["bob", "carol"] });
    await flush(a, [b, c]);
    return { a, b, c, conv };
  }

  it("unread follows local receive order: a late, older message is unread and read-receipted", async () => {
    const { a, b, c, conv } = await trio();
    // carol writes first (by her clock) but her message is held back.
    await c.chat.send({ conv, text: "older" });
    const held = c.outbox.filter((e) => e.toMbox === b.key.mbox);
    c.outbox = c.outbox.filter((e) => e.toMbox !== b.key.mbox);
    clock.t += 60_000;
    await a.chat.send({ conv, text: "newer" });
    await flush(a, [b, c]);
    b.chat.markRead({ conv });
    expect(b.chat.list()[0]?.unread).toBe(0);
    await flush(b, [a, c]);
    // Now carol's older message arrives.
    c.outbox.push(...held);
    await flush(c, [a, b]);
    expect(b.chat.messages({ conv }).map((m) => m.text)).toEqual(["older", "newer"]);
    expect(b.chat.list()[0]?.unread).toBe(1);
    b.chat.markRead({ conv });
    expect(b.chat.list()[0]?.unread).toBe(0);
    const rcpts = b.outbox
      .filter((e) => e.kind === "chat:rcpt")
      .map((e) => [e.toMbox, JSON.parse(e.payload).kind]);
    expect(rcpts).toEqual([[c.key.mbox, "read"]]);
    await flush(b, [a, c]);
    expect(c.chat.messages({ conv })[0]).toMatchObject({ text: "older", read: ["bob"] });
  });

  it("creates no 1:1 conversation for a message that fails validation or its signature", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    const conv = directConvId("alice", "bob");
    const id = "i".repeat(22);
    const inject = (over: Record<string, unknown>) =>
      b.links
        .get("alice")
        ?.deliver(
          "chat",
          JSON.stringify({ t: "msg", id, conv, from: "alice", at: clock.t, text: "x", ...over }),
        );
    inject({ sig: "A".repeat(86) });
    inject({ at: clock.t + 10 * 60_000, sig: a.key.sign(chatSigData(conv, id, clock.t, "x")) });
    await settle();
    expect(b.store.conversation(conv)).toBeUndefined();
    expect(b.pushes).toEqual([]);
  });

  it("keeps 1:1 and group ids apart, and refuses a group id that is not one", async () => {
    expect(directConvId("alice", "bob")).toMatch(/^d[A-Za-z0-9_-]{21}$/);
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    const { conv } = await a.chat.createGroup({ members: ["bob"] });
    expect(conv).toMatch(/^g[A-Za-z0-9_-]{21}$/);
    // A creator-signed record whose id is a 1:1 id of someone else entirely.
    const other = directConvId("bob", "mallory");
    const members = ["alice", "bob"];
    a.links.get("bob")?.deliver(
      "chat",
      JSON.stringify({
        t: "conv",
        conv: other,
        members,
        title: "",
        creator: "bob",
        sig: b.key.sign(convSigData(other, members, "", "bob")),
      }),
    );
    await settle();
    expect(a.store.conversation(other)).toBeUndefined();
  });

  it("a conv-ack releases what the creator queued for that member", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    await a.chat.createGroup({ members: ["bob"] });
    expect(a.released).toEqual([]);
    await flush(a, [b]);
    expect(a.released).toEqual([b.key.mbox]);
  });

  it('members report who they cannot reach; the creator sees "@x can\'t reach @y"', async () => {
    const a = await person("alice");
    const b = await person("bob");
    const c = await person("carol");
    befriend(a, b);
    befriend(a, c); // bob and carol do not know each other
    linkPair(a, b);
    linkPair(a, c);
    const { conv } = await a.chat.createGroup({ members: ["bob", "carol"] });
    await flush(a, [b, c]);
    expect(a.chat.list()[0]?.cantReach).toEqual([
      { from: "bob", to: "carol" },
      { from: "carol", to: "bob" },
    ]);
    expect(b.chat.list()[0]).toMatchObject({ unreachable: ["carol"], cantReach: [] });
    // A report must be about the group's other members, from a member, to the creator.
    a.links
      .get("bob")
      ?.deliver("chat", JSON.stringify({ t: "conv-reach", conv, missing: ["mallory"] }));
    b.links
      .get("alice")
      ?.deliver("chat", JSON.stringify({ t: "conv-reach", conv, missing: ["carol"] }));
    await settle();
    expect(a.chat.list()[0]?.cantReach).toHaveLength(2);
    expect(b.store.convReach(conv)).toEqual([]);
    // They become contacts; bob's next ack clears it.
    befriend(b, c);
    a.links.get("bob")?.deliver("chat", JSON.stringify({ t: "conv-reach", conv, missing: [] }));
    await settle();
    expect(a.chat.list()[0]?.cantReach).toEqual([{ from: "carol", to: "bob" }]);
  });
});

// ---- beta 2: Slack-style chat ---------------------------------------------------------------

describe("collab-chat: reactions, edits, deletes, threads, pins (beta 2)", () => {
  async function dm() {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    const { conv, id } = await a.chat.send({ to: "bob", text: "hello" });
    await flush(a, [b]);
    return { a, b, conv, id };
  }
  const op = async (from: Person, o: Record<string, unknown>) => {
    const full = {
      id: `op${String(++seq).padStart(20, "0")}`,
      from: from.login,
      at: clock.t,
      ...o,
    };
    const sig = from.key.sign(
      chatOpSigData(full as unknown as Parameters<typeof chatOpSigData>[0]),
    );
    return JSON.stringify({ t: "op", ...full, sig });
  };

  it("syncs a reaction both ways, toggles it, and counts who reacted", async () => {
    const { a, b, conv, id } = await dm();
    await b.chat.react({ conv, id, emoji: "👍", on: true });
    expect(b.outbox.map((e) => e.kind)).toEqual(["chat:op"]);
    await flush(b, [a]);
    // Acked: the op left bob's outbox.
    expect(b.outbox).toEqual([]);
    await a.chat.react({ conv, id, emoji: "👍", on: true });
    await flush(a, [b]);
    expect(a.chat.messages({ conv })[0]?.reactions).toEqual([
      { emoji: "👍", count: 2, mine: true, by: ["alice", "bob"] },
    ]);
    expect(b.chat.messages({ conv })[0]?.reactions[0]).toMatchObject({ count: 2, mine: true });
    await b.chat.react({ conv, id, emoji: "👍", on: false });
    await flush(b, [a]);
    expect(a.chat.messages({ conv })[0]?.reactions).toEqual([
      { emoji: "👍", count: 1, mine: true, by: ["alice"] },
    ]);
    await expect(b.chat.react({ conv, id, emoji: "<b>hi</b>", on: true })).rejects.toThrow();
  });

  it("caps one person's distinct reactions on one message", async () => {
    const { a, b, conv, id } = await dm();
    const many = [..."😀😃😄😁😆😅🤣😂🙂🙃😉😊😇🥰😍🤩😘😋😛😜"];
    for (const emoji of many) await b.chat.react({ conv, id, emoji, on: true });
    await expect(b.chat.react({ conv, id, emoji: "🔥", on: true })).rejects.toThrow(/Too many/);
    await flush(b, [a]);
    // A peer that ignores the cap: the 21st is acked and not applied.
    a.links
      .get("bob")
      ?.deliver("chat", await op(b, { conv, op: "react", target: id, value: "🔥" }));
    await settle();
    const mine = a.chat.messages({ conv })[0]?.reactions ?? [];
    expect(mine).toHaveLength(20);
    expect(mine.some((r) => r.emoji === "🔥")).toBe(false);
  });

  it("syncs an edit by the author and a delete as a tombstone", async () => {
    const { a, b, conv, id } = await dm();
    clock.t += 1_000;
    await a.chat.edit({ conv, id, text: "hello, edited" });
    await flush(a, [b]);
    expect(b.chat.messages({ conv })[0]).toMatchObject({ text: "hello, edited", edited: true });
    await a.chat.remove({ conv, id });
    await flush(a, [b]);
    expect(b.chat.messages({ conv })[0]).toMatchObject({ text: "", deleted: true, edited: false });
    expect(a.chat.messages({ conv })[0]).toMatchObject({ text: "", deleted: true });
    await expect(a.chat.edit({ conv, id, text: "back" })).rejects.toThrow();
  });

  it("refuses an edit or delete of someone else's message, locally and from a peer", async () => {
    const { a, b, conv, id } = await dm();
    await expect(b.chat.edit({ conv, id, text: "mine now" })).rejects.toThrow(/author/);
    await expect(b.chat.remove({ conv, id })).rejects.toThrow(/author/);
    // A hand-made, correctly signed op from bob editing alice's message.
    a.links.get("bob")?.deliver("chat", await op(b, { conv, op: "edit", target: id, value: "x" }));
    a.links.get("bob")?.deliver("chat", await op(b, { conv, op: "delete", target: id, value: "" }));
    await settle();
    expect(a.chat.messages({ conv })[0]).toMatchObject({
      text: "hello",
      edited: false,
      deleted: false,
    });
  });

  it("drops an op with a bad signature or a forged from, and ops from non-members", async () => {
    const { a, conv, id } = await dm();
    const c = await person("carol");
    befriend(a, c);
    const [ac] = linkPair(a, c);
    // carol is a contact of alice but not in the alice–bob conversation.
    ac.deliver("chat", await op(c, { conv, op: "react", target: id, value: "🔥" }));
    // bob's op signed by carol's key.
    const forged = JSON.parse(await op(c, { conv, op: "react", target: id, value: "🔥" }));
    forged.from = "bob";
    a.links.get("bob")?.deliver("chat", JSON.stringify(forged));
    // carol claiming to be bob on her own link.
    ac.deliver("chat", JSON.stringify(forged));
    await settle();
    expect(a.chat.messages({ conv })[0]?.reactions).toEqual([]);
    expect(a.logs.some((l) => /bad signature/.test(l))).toBe(true);
  });

  it("waits for a message an op names: no ack, so the op comes again", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    const { conv, id } = await a.chat.send({ to: "bob", text: "first" });
    // bob has the conversation already (his own message), not alice's.
    linkPair(a, b);
    await b.chat.send({ to: "alice", text: "hi" });
    await a.chat.react({ conv, id, emoji: "🎉", on: true });
    // Only the op goes first.
    const msgFrame = a.outbox.find((e) => e.kind === "chat:msg");
    a.outbox = a.outbox.filter((e) => e.kind === "chat:op");
    await flush(a, [b]);
    expect(a.outbox.map((e) => e.kind)).toEqual(["chat:op"]);
    if (msgFrame) a.outbox.unshift(msgFrame);
    await flush(a, [b]);
    expect(a.outbox).toEqual([]);
    expect(b.chat.messages({ conv }).find((m) => m.id === id)?.reactions).toMatchObject([
      { emoji: "🎉", count: 1 },
    ]);
  });

  it("carries a thread reply's parent (signed), flattens a reply to a reply, counts replies", async () => {
    const { a, b, conv, id } = await dm();
    clock.t += 60_000;
    const r1 = await b.chat.send({ conv, text: "in thread", thread: id });
    await flush(b, [a]);
    const r2 = await a.chat.send({ conv, text: "reply to reply", thread: r1.id });
    await flush(a, [b]);
    const view = b.chat.messages({ conv });
    expect(view.find((m) => m.id === r1.id)?.thread).toBe(id);
    expect(view.find((m) => m.id === r2.id)?.thread).toBe(id);
    expect(view.find((m) => m.id === id)).toMatchObject({
      replies: 2,
      lastReplyAt: view.find((m) => m.id === r2.id)?.at,
      repliers: ["bob", "alice"],
    });
    await expect(
      a.chat.send({ conv, text: "x", thread: "nopenopenopenopenopeno" }),
    ).rejects.toThrow();
  });

  it("drops a message whose thread parent is not covered by its signature", async () => {
    const { a, b, conv, id } = await dm();
    const msgId = "MMMMMMMMMMMMMMMMMMMMMM";
    const at = clock.t + 5;
    const frame = {
      t: "msg",
      id: msgId,
      conv,
      from: "bob",
      at,
      text: "sneaky",
      sig: b.key.sign(chatSigData(conv, msgId, at, "sneaky")),
      thread: id,
      tsig: b.key.sign(chatThreadSigData(conv, msgId, "OTHEROTHEROTHEROTHEROT")),
    };
    a.links.get("bob")?.deliver("chat", JSON.stringify(frame));
    await settle();
    expect(a.chat.messages({ conv }).map((m) => m.text)).toEqual(["hello"]);
  });

  it("pins in a group: every member sees it, and an unpin", async () => {
    const a = await person("alice");
    const b = await person("bob");
    const c = await person("carol");
    befriend(a, b, c);
    linkPair(a, b);
    linkPair(a, c);
    linkPair(b, c);
    const { conv } = await a.chat.createGroup({ members: ["bob", "carol"] });
    await flush(a, [b, c]);
    const { id } = await b.chat.send({ conv, text: "pin me" });
    await flush(b, [a, c]);
    await c.chat.pin({ conv, id, on: true });
    await flush(c, [a, b]);
    for (const p of [a, b, c]) expect(p.chat.messages({ conv })[0]?.pinned).toBe(true);
    await a.chat.pin({ conv, id, on: false });
    await flush(a, [b, c]);
    for (const p of [a, b, c]) expect(p.chat.messages({ conv })[0]?.pinned).toBe(false);
  });

  it("sends typing only on live links, throttled, and never stores it", async () => {
    const { a, b, conv } = await dm();
    a.chat.typing({ conv });
    a.chat.typing({ conv });
    await settle();
    expect(b.typings).toEqual([{ conv, from: "alice" }]);
    expect(a.outbox).toEqual([]);
    clock.t += 3_000;
    a.chat.typing({ conv });
    await settle();
    expect(b.typings).toHaveLength(2);
  });

  it("carries the thread root on a typing frame, throttled apart from the main chat", async () => {
    const { a, b, conv, id } = await dm();
    a.chat.typing({ conv });
    a.chat.typing({ conv, thread: id });
    a.chat.typing({ conv, thread: id });
    await settle();
    expect(b.typings).toEqual([
      { conv, from: "alice" },
      { conv, from: "alice", thread: id },
    ]);
    // A thread id that is not an id is never sent.
    a.chat.typing({ conv, thread: "not an id!" });
    await settle();
    expect(b.typings).toHaveLength(2);
  });

  it("drops typing for a thread it does not hold", async () => {
    const { a, conv } = await dm();
    a.links
      .get("bob")
      ?.deliver("chat", JSON.stringify({ t: "typing", conv, thread: "z".repeat(22) }));
    await settle();
    expect(a.typings).toEqual([]);
  });

  it("ignores a malformed thread on a received typing frame and keeps the rest", async () => {
    const { a, conv, id } = await dm();
    const deliver = (extra: object) =>
      a.links.get("bob")?.deliver("chat", JSON.stringify({ t: "typing", conv, ...extra }));
    deliver({ thread: id });
    deliver({ thread: 5 });
    await settle();
    expect(a.typings).toEqual([
      { conv, from: "bob", thread: id },
      { conv, from: "bob" },
    ]);
  });

  it("notifies a mention as a mention, without the text", async () => {
    const { a, b, conv } = await dm();
    await a.chat.send({ conv, text: "hey @Bob look" });
    await flush(a, [b]);
    expect(b.mentioned).toEqual(["ALICE"]);
    await a.chat.send({ conv, text: "`@bob` in code is not a mention" });
    await flush(a, [b]);
    expect(b.mentioned).toEqual(["ALICE"]);
  });

  it("hands the notifier a plain preview, and none for an attachment's message", async () => {
    const { a, b, conv } = await dm();
    clock.t += 20_000;
    await a.chat.send({ conv, text: "**see** [docs](https://x.dev)" });
    await flush(a, [b]);
    expect(b.infos.at(-1)).toEqual({ preview: "see docs", conv });
    clock.t += 20_000;
    const before = b.notified.length;
    await a.chat.send({ conv, text: `📎 a.pdf [att:${"b".repeat(64)}]` });
    await flush(a, [b]);
    expect(b.notified).toHaveLength(before);
  });

  it("sends no typing while we appear offline", async () => {
    const { a, b, conv } = await dm();
    a.hidden = true;
    a.chat.typing({ conv });
    await settle();
    expect(b.typings).toEqual([]);
  });

  it("limits mention notifications to 3 a minute per contact", async () => {
    const { a, b, conv } = await dm();
    for (let n = 0; n < 5; n++) {
      clock.t += 1;
      await a.chat.send({ conv, text: `@bob ping ${n}` });
    }
    await flush(a, [b]);
    expect(b.mentioned).toEqual(["ALICE", "ALICE", "ALICE"]);
    clock.t += 60_000;
    await a.chat.send({ conv, text: "@bob again" });
    await flush(a, [b]);
    expect(b.mentioned).toHaveLength(4);
  });

  it("shows a contact's typing at most every 2 s per conversation, whatever they send", async () => {
    const { a, b, conv } = await dm();
    for (let n = 0; n < 5; n++)
      a.links.get("bob")?.deliver("chat", JSON.stringify({ t: "typing", conv }));
    await settle();
    expect(a.typings).toHaveLength(1);
    clock.t += 2_000;
    a.links.get("bob")?.deliver("chat", JSON.stringify({ t: "typing", conv }));
    await settle();
    expect(a.typings).toHaveLength(2);
    void b;
  });

  it("marks unread from a message, locally", async () => {
    const { b, conv, id } = await dm();
    b.chat.markRead({ conv });
    expect(b.chat.list()[0]?.unread).toBe(0);
    b.chat.markUnread({ conv, id });
    expect(b.chat.list()[0]?.unread).toBe(1);
    expect(b.chat.messages({ conv })[0]?.unread).toBe(true);
  });
});

describe("collab-chat: send later (beta 2)", () => {
  it("sends a scheduled message at its time, once", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    const { sid, conv } = await a.chat.schedule({
      to: "bob",
      text: "later",
      sendAt: clock.t + 60_000,
    });
    expect(a.chat.scheduledList({ conv })).toMatchObject([{ sid, text: "later" }]);
    await a.chat.tick();
    expect(a.chat.messages({ conv })).toEqual([]);
    clock.t += 60_000;
    await a.chat.tick();
    await a.chat.tick();
    await flush(a, [b]);
    expect(b.chat.messages({ conv }).map((m) => m.text)).toEqual(["later"]);
    expect(a.chat.scheduledList({ conv })).toEqual([]);
  });

  it("sends when the contact comes online, and can be cancelled", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    const one = await a.chat.schedule({ to: "bob", text: "when online", whenOnline: true });
    const two = await a.chat.schedule({ to: "bob", text: "cancelled", whenOnline: true });
    a.chat.cancelScheduled({ sid: two.sid });
    await a.chat.tick();
    expect(a.chat.messages({ conv: one.conv })).toEqual([]);
    a.online.add("bob");
    await a.chat.tick();
    expect(a.chat.messages({ conv: one.conv }).map((m) => m.text)).toEqual(["when online"]);
  });

  it("refuses a schedule without exactly one of a time or online, and online in a group", async () => {
    const a = await person("alice");
    const b = await person("bob");
    const c = await person("carol");
    befriend(a, b, c);
    await expect(a.chat.schedule({ to: "bob", text: "x" })).rejects.toThrow();
    await expect(
      a.chat.schedule({ to: "bob", text: "x", sendAt: clock.t, whenOnline: true }),
    ).rejects.toThrow();
    const { conv } = await a.chat.createGroup({ members: ["bob", "carol"] });
    await expect(a.chat.schedule({ conv, text: "x", whenOnline: true })).rejects.toThrow(/1:1/);
  });
});

describe("collab-chat: calling someone offline (beta 5)", () => {
  it("queues a signed missed call, delivered when they are back, recorded once on each side", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    const { id } = await a.chat.offlineCall({ to: "bob", kind: "video" });
    expect(a.store.callHistory(10)[0]).toMatchObject({
      call: id,
      direction: "out",
      peer: "bob",
      outcome: "no-answer",
      kind: "video",
    });
    expect(a.outbox.map((e) => e.kind)).toEqual(["chat:missed"]);
    await flush(a, [b]); // bob is offline: nothing goes
    expect(b.missed).toEqual([]);
    linkPair(a, b);
    await flush(a, [b]);
    expect(b.missed).toEqual([{ from: "alice", at: clock.t, kind: "video" }]);
    expect(b.store.callHistory(10)[0]).toMatchObject({
      call: id,
      caller: "alice",
      direction: "in",
      outcome: "missed",
    });
    // Acked: it left alice's outbox; a replay records and notifies nothing more.
    expect(a.outbox).toEqual([]);
    const frame = JSON.stringify({
      t: "missed",
      id,
      from: "alice",
      to: "bob",
      at: clock.t,
      kind: "video",
      sig: "x",
    });
    b.links.get("alice")?.deliver("chat", frame);
    await settle();
    expect(b.missed).toHaveLength(1);
    expect(b.store.callHistory(10)).toHaveLength(1);
  });

  it("drops a forged or unsigned missed call, and refuses one to a non-contact", async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    b.links.get("alice")?.deliver(
      "chat",
      JSON.stringify({
        t: "missed",
        id: "MMMMMMMMMMMMMMMMMMMMMM",
        from: "alice",
        to: "bob",
        at: clock.t,
        kind: "audio",
        sig: "bad",
      }),
    );
    await settle();
    expect(b.missed).toEqual([]);
    await expect(a.chat.offlineCall({ to: "zed", kind: "audio" })).rejects.toThrow();
  });
});

describe("collab-chat: per-thread read state and the Threads list", () => {
  async function dm() {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    const { conv, id } = await a.chat.send({ to: "bob", text: "hello" });
    await flush(a, [b]);
    return { a, b, conv, id };
  }
  const reply = async (
    from: Person,
    to: Person | Person[],
    conv: string,
    thread: string,
    text = "re",
  ) => {
    clock.t += 1000;
    const r = await from.chat.send({ conv, text, thread });
    await flush(from, Array.isArray(to) ? to : [to]);
    return r;
  };

  it("opening the conversation leaves thread replies unread until the thread is opened", async () => {
    const { a, b, conv, id } = await dm();
    const r = await reply(a, b, conv, id);
    expect(b.chat.list()[0]).toMatchObject({ unread: 2, threadUnread: 1 });
    b.chat.markRead({ conv, scope: "main" });
    expect(b.chat.list()[0]).toMatchObject({ unread: 1, threadUnread: 1 });
    const view = b.chat.messages({ conv });
    expect(view.find((m) => m.id === id)).toMatchObject({ replies: 1, threadUnread: 1 });
    expect(view.find((m) => m.id === r.id)?.unread).toBe(true);
    b.chat.markThreadRead({ conv, root: id });
    expect(b.chat.list()[0]).toMatchObject({ unread: 0, threadUnread: 0 });
    expect(b.chat.messages({ conv }).find((m) => m.id === id)?.threadUnread).toBeUndefined();
    // A later reply is unread again, and the sender is told the first one was read.
    await flush(b, [a]);
    expect(a.chat.messages({ conv }).find((m) => m.id === r.id)).toMatchObject({ read: ["bob"] });
    await reply(a, b, conv, id, "again");
    expect(b.chat.list()[0]).toMatchObject({ unread: 1, threadUnread: 1 });
  });

  it("read receipts stay inside their scope: the main chat's does not read a thread reply", async () => {
    const { a, b, conv, id } = await dm();
    const r = await reply(a, b, conv, id);
    clock.t += 1000;
    const m2 = await a.chat.send({ conv, text: "main again" });
    await flush(a, [b]);
    // Bob reads the main chat only.
    b.chat.markRead({ conv, scope: "main" });
    await flush(b, [a]);
    const view = a.chat.messages({ conv });
    expect(view.find((m) => m.id === m2.id)?.read).toEqual(["bob"]);
    expect(view.find((m) => m.id === r.id)?.read).toEqual([]);
    // Then he opens the thread.
    b.chat.markThreadRead({ conv, root: id });
    await flush(b, [a]);
    expect(a.chat.messages({ conv }).find((m) => m.id === r.id)?.read).toEqual(["bob"]);
  });

  it("an older client's markRead (no scope) reads the conversation's threads too", async () => {
    const { a, b, conv, id } = await dm();
    await reply(a, b, conv, id);
    b.chat.markRead({ conv });
    expect(b.chat.list()[0]).toMatchObject({ unread: 0, threadUnread: 0 });
  });

  it("markThreadsRead reads every thread, of one conversation or all", async () => {
    const { a, b, conv, id } = await dm();
    await reply(a, b, conv, id);
    b.chat.markRead({ conv, scope: "main" });
    expect(b.chat.list()[0]?.threadUnread).toBe(1);
    b.chat.markThreadsRead({});
    expect(b.chat.list()[0]).toMatchObject({ unread: 0, threadUnread: 0 });
    expect(() => b.chat.markThreadsRead({ conv: "nope" })).toThrow();
  });

  it("every read mark that moves reads the matching Activity lines, with the canonical root", async () => {
    const { a, b, conv, id } = await dm();
    const r = await reply(a, b, conv, id);
    b.activityReads.length = 0;
    b.chat.markRead({ conv, scope: "main" });
    b.chat.markRead({ conv });
    b.chat.markThreadsRead({ conv });
    b.chat.markThreadsRead({});
    // A reply's id stands for its thread; nothing unread still reads the lines.
    b.chat.markThreadRead({ conv, root: r.id });
    b.chat.markThreadRead({ conv, root: id });
    expect(b.activityReads).toEqual([
      { conv, thread: "" },
      { conv },
      { threads: true, conv },
      { threads: true },
      { conv, thread: id },
      { conv, thread: id },
    ]);
    b.activityReads.length = 0;
    await b.chat.send({ conv, text: "mine", thread: id });
    expect(b.activityReads).toEqual([{ conv, thread: id }]);
  });

  it("markThreadRead given a reply's id reads that reply's thread", async () => {
    const { a, b, conv, id } = await dm();
    const r = await reply(a, b, conv, id);
    b.chat.markThreadRead({ conv, root: r.id });
    expect(b.chat.list()[0]?.threadUnread).toBe(0);
    expect(b.store.threadReads(conv)[r.id]).toBeUndefined();
  });

  it("a reply from me marks my side of the thread read", async () => {
    const { a, b, conv, id } = await dm();
    await reply(a, b, conv, id);
    expect(b.chat.list()[0]?.threadUnread).toBe(1);
    await reply(b, a, conv, id, "answer");
    expect(b.chat.list()[0]?.threadUnread).toBe(0);
  });

  it("lists threads I am in, newest activity first, with their unread counts", async () => {
    const { a, b, conv, id } = await dm();
    expect(b.chat.threads({})).toEqual([]);
    await reply(a, b, conv, id, "first reply");
    clock.t += 1000;
    const other = await b.chat.send({ conv, text: "second root" });
    await flush(b, [a]);
    await reply(a, b, conv, other.id, "on the second");
    const list = b.chat.threads({});
    expect(list.map((t) => t.root)).toEqual([other.id, id]);
    expect(list[1]).toMatchObject({
      conv,
      root: id,
      from: "alice",
      text: "hello",
      replies: 1,
      unread: 1,
      last: { from: "alice", text: "first reply" },
      repliers: ["alice"],
    });
    b.chat.markThreadRead({ conv, root: id });
    expect(b.chat.threads({}).map((t) => t.unread)).toEqual([1, 0]);
    expect(b.chat.threads({ conv: "x".repeat(22) })).toEqual([]);
  });

  it("a group thread I am not in does not count as unread; a mention or a reply brings me in", async () => {
    const a = await person("alice");
    const b = await person("bob");
    const c = await person("carol");
    befriend(a, b, c);
    linkPair(a, b);
    linkPair(a, c);
    linkPair(b, c);
    const { conv } = await a.chat.createGroup({ members: ["bob", "carol"] });
    await flush(a, [b, c]);
    clock.t += 1000;
    const root = await a.chat.send({ conv, text: "plans" });
    await flush(a, [b, c]);
    await reply(a, [b, c], conv, root.id, "just between us");
    // carol never wrote, never replied and is not mentioned: nothing to read.
    expect(c.chat.list().find((x) => x.id === conv)?.threadUnread).toBe(0);
    expect(c.chat.threads({})).toEqual([]);
    // ...and carol was not told about it either (only about the first message).
    expect(c.infos.map((i) => i.preview)).toEqual(["plans"]);
    expect(b.chat.threads({}).map((t) => t.root)).toEqual([]);
    // bob replies: he is in it now.
    await reply(b, [a, c], conv, root.id, "bob here");
    expect(b.chat.threads({}).map((t) => t.root)).toEqual([root.id]);
    // a mention of carol brings her in, with the earlier replies unread.
    await reply(a, [b, c], conv, root.id, "hey @carol");
    expect(c.chat.threads({}).map((t) => [t.root, t.unread])).toEqual([[root.id, 3]]);
    expect(c.chat.list().find((x) => x.id === conv)?.threadUnread).toBe(3);
  });

  it("a notification for a reply carries its thread", async () => {
    const { a, b, conv, id } = await dm();
    clock.t += 11_000;
    await reply(a, b, conv, id, "ping");
    expect(b.infos.at(-1)).toMatchObject({ conv, thread: id });
    clock.t += 11_000;
    await a.chat.send({ conv, text: "plain" });
    await flush(a, [b]);
    expect(b.infos.at(-1)).toMatchObject({ preview: "plain" });
    expect(b.infos.at(-1)?.thread).toBeUndefined();
  });

  it("messages({thread}) also returns an old thread that fell out of the window", async () => {
    const { a, b, conv, id } = await dm();
    await reply(a, b, conv, id, "old reply");
    for (let i = 0; i < 5; i++) {
      clock.t += 1000;
      await a.chat.send({ conv, text: `filler ${i}` });
    }
    await flush(a, [b]);
    expect(b.chat.messages({ conv, limit: 3 }).some((m) => m.id === id)).toBe(false);
    const view = b.chat.messages({ conv, limit: 3, thread: id });
    expect(view.some((m) => m.id === id)).toBe(true);
    expect(view.find((m) => m.id === id)).toMatchObject({ replies: 1, threadUnread: 1 });
  });
});

describe("collab-chat: PR review threads", () => {
  const URL = "https://github.com/acme/api/pull/412";
  const noGh: PrGhPort = {
    prState: async () => ({ kind: "unavailable" }),
    submitReview: async () => ({ ok: true }),
  };

  it("tracks a PR link on one side and offers it on the other, in plain signed messages", async () => {
    const a = await person("alice", noGh);
    const b = await person("bob", noGh);
    befriend(a, b);
    linkPair(a, b);
    const root = await a.chat.send({ to: "bob", text: URL });
    await flush(a, [b]);
    expect(b.chat.messages({ conv: root.conv })[0]?.pr).toMatchObject({
      mode: "none",
      number: 412,
    });
    await a.prs?.track({ conv: root.conv, root: root.id, on: true });
    // The announcement is a normal thread reply: no new frame or op kind.
    expect(a.outbox.map((e) => e.kind)).toEqual(["chat:msg"]);
    await flush(a, [b]);
    await b.prs?.settle();
    const seen = b.chat.messages({ conv: root.conv });
    expect(seen[0]?.pr).toMatchObject({ mode: "offered", offeredBy: "alice" });
    expect(seen[1]).toMatchObject({ thread: root.id, prMarker: { kind: "track" } });
    expect(seen[1]?.text).toBe(prTrackLine({ repo: "acme/api", number: 412 }).split("\n")[0]);
    // Accepting tracks without announcing again.
    await b.prs?.track({ conv: root.conv, root: root.id, on: true });
    expect(b.outbox).toEqual([]);
    await a.prs?.setState({ conv: root.conv, root: root.id, state: "fixed" });
    await flush(a, [b]);
    const view = b.chat.threads({})[0];
    expect(view?.pr).toMatchObject({ mode: "tracking", status: "re-review", turn: "me" });
    expect(b.chat.prThreads({ filter: "me" }).map((t) => t.root)).toEqual([root.id]);
    expect(b.chat.prThreads({ filter: "them" })).toEqual([]);
    expect(b.chat.threads({})[0]?.last?.text).toBe("● Fixed · ready for re-review");
  });

  it("one alert for a marker that makes it my turn, not two", async () => {
    const a = await person("alice", noGh);
    const b = await person("bob", noGh);
    befriend(a, b);
    linkPair(a, b);
    const root = await b.chat.send({ to: "alice", text: URL });
    await flush(b, [a]);
    await b.prs?.track({ conv: root.conv, root: root.id, on: true });
    await flush(b, [a]);
    await a.prs?.track({ conv: root.conv, root: root.id, on: true });
    a.notified.length = 0;
    // Alice reviews: changes requested. Bob (the author) now has the turn.
    await a.prs?.setState({ conv: root.conv, root: root.id, state: "changes-requested" });
    b.notified.length = 0;
    await flush(a, [b]);
    expect(b.turns).toEqual(["acme/api#412"]);
    expect(b.notified).toEqual([]);
    // A marker that does not change my turn is an ordinary message notification.
    await a.prs?.setState({ conv: root.conv, root: root.id, state: "approved" });
    await flush(a, [b]);
    expect(b.turns).toEqual(["acme/api#412"]);
    expect(b.notified).toEqual(["ALICE"]);
  });

  it("deleting a marker takes its state back", async () => {
    const a = await person("alice", noGh);
    const b = await person("bob", noGh);
    befriend(a, b);
    linkPair(a, b);
    const root = await a.chat.send({ to: "bob", text: URL });
    await a.prs?.track({ conv: root.conv, root: root.id, on: true });
    await b.prs?.settle();
    await flush(a, [b]);
    await b.prs?.track({ conv: root.conv, root: root.id, on: true });
    await b.prs?.setState({ conv: root.conv, root: root.id, state: "merged" });
    await flush(b, [a]);
    expect(a.chat.threads({})[0]?.pr?.status).toBe("merged");
    const marker = b.chat
      .messages({ conv: root.conv })
      .find((m) => m.prMarker?.kind === "merged") as { id: string };
    await b.chat.remove({ conv: root.conv, id: marker.id });
    expect(b.chat.threads({})[0]?.pr?.status).toBe("waiting-review");
    await flush(b, [a]);
    expect(a.chat.threads({})[0]?.pr?.status).toBe("waiting-review");
  });

  it("a tracked PR thread in a group is mine even if I never wrote in it", async () => {
    const a = await person("alice", noGh);
    const b = await person("bob", noGh);
    const c = await person("carol", noGh);
    befriend(a, b, c);
    linkPair(a, b);
    linkPair(a, c);
    linkPair(b, c);
    const { conv } = await a.chat.createGroup({ members: ["bob", "carol"], title: "Team" });
    await flush(a, [b, c]);
    const root = await a.chat.send({ conv, text: URL });
    await a.prs?.track({ conv, root: root.id, on: true });
    await flush(a, [b, c]);
    // Bob accepts the offer without ever writing in the thread.
    expect(b.chat.threads({})).toEqual([]);
    await b.prs?.track({ conv, root: root.id, on: true });
    expect(b.chat.prThreads({ filter: "me" }).map((t) => t.root)).toEqual([root.id]);
    expect(b.chat.threads({}).map((t) => t.root)).toEqual([root.id]);
    // Carol did not track it: it is not hers.
    expect(c.chat.prThreads({})).toEqual([]);
  });

  it("previews a marker as its readable line", () => {
    expect(chatPreview(prStateLine("approved"))).toBe("● Approved");
  });

  it("an older peer shows the marker message as readable text and acks it", async () => {
    // A peer without PR support stores the text unchanged: two lines, the marker last.
    const a = await person("alice", noGh);
    const b = await person("bob"); // no PR service
    befriend(a, b);
    linkPair(a, b);
    const root = await a.chat.send({ to: "bob", text: URL });
    await a.prs?.track({ conv: root.conv, root: root.id, on: true });
    await flush(a, [b]);
    const texts = b.chat.messages({ conv: root.conv }).map((m) => m.text);
    expect(texts[1]).toContain("Tracking PR review: acme/api#412");
    // It was delivered and acked: nothing stays queued for a retry.
    expect(a.outbox).toEqual([]);
  });
});

describe("collab-chat: shared task lines", () => {
  const TID = "T".repeat(22);
  const LINE = formatTaskMessage({
    readable: "@alice set the task to doing",
    taskId: TID,
    set: { v: 2, fields: { status: "doing" } },
  });

  const pair = async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    return { a, b };
  };

  it("a quiet task line is stored quiet and not notified", async () => {
    const { a, b } = await pair();
    const seen: string[] = [];
    b.tasks = {
      // Stored first: the ownership replay re-reads the thread.
      onMessage: (m) => {
        seen.push(b.store.chatMessage(m.conv, m.id) === undefined ? "missing" : "stored");
        return { handled: true, quiet: true };
      },
      forConv: () => new Map(),
    };
    const root = await a.chat.send({ to: "bob", text: "plain" });
    await flush(a, [b]);
    // Past the 10 s per-contact throttle: only the task-line skip can keep it quiet.
    clock.t += 11_000;
    const line = await a.chat.send({ conv: root.conv, text: LINE, thread: root.id });
    await flush(a, [b]);
    expect(seen).toEqual(["stored"]);
    expect(b.store.chatMessage(root.conv, line.id)?.quiet).toBe(true);
    expect(b.notified).toHaveLength(1); // the plain root only
    const view = b.chat.messages({ conv: root.conv }).find((m) => m.id === line.id);
    expect(view).toMatchObject({ taskLine: { quiet: true }, text: "@alice set the task to doing" });
    // A quiet line is never the conversation's preview.
    expect(b.chat.list()[0]?.last?.text).toBe("plain");
  });

  it("a loud one notifies once, through the tasks service and not the message path", async () => {
    const { a, b } = await pair();
    const calls: string[] = [];
    b.tasks = {
      onMessage: (m) => {
        calls.push(m.id);
        return { handled: true, quiet: false };
      },
      forConv: () => new Map(),
    };
    const root = await a.chat.send({ to: "bob", text: "plain" });
    await flush(a, [b]);
    clock.t += 11_000;
    const line = await a.chat.send({ conv: root.conv, text: LINE, thread: root.id });
    await flush(a, [b]);
    expect(calls).toEqual([line.id]);
    expect(b.store.chatMessage(root.conv, line.id)?.quiet).toBeUndefined();
    expect(b.notified).toHaveLength(1); // only the plain root
    expect(b.chat.messages({ conv: root.conv }).find((m) => m.id === line.id)?.taskLine).toEqual({
      quiet: false,
    });
  });

  it("control: a task line the service does not handle notifies like any message", async () => {
    const { a, b } = await pair();
    b.tasks = { onMessage: () => ({ handled: false, quiet: false }), forConv: () => new Map() };
    const root = await a.chat.send({ to: "bob", text: "plain" });
    await flush(a, [b]);
    clock.t += 11_000;
    await a.chat.send({ conv: root.conv, text: LINE, thread: root.id });
    await flush(a, [b]);
    expect(b.notified).toHaveLength(2);
  });

  it("a member's edit op on a task-marker message (or into one) is refused on arrival", async () => {
    const { a, b } = await pair();
    const op = async (from: Person, o: Record<string, unknown>) => {
      const full = {
        id: `op${String(++seq).padStart(20, "0")}`,
        from: from.login,
        at: clock.t,
        ...o,
      };
      const sig = from.key.sign(
        chatOpSigData(full as unknown as Parameters<typeof chatOpSigData>[0]),
      );
      return JSON.stringify({ t: "op", ...full, sig });
    };
    const marker = await a.chat.send({ to: "bob", text: LINE });
    const plain = await a.chat.send({ conv: marker.conv, text: "plain" });
    await flush(a, [b]);
    clock.t += 1_000;
    // alice (the author) edits with a modified client: the receiving bob must not apply it.
    b.links
      .get("alice")
      ?.deliver(
        "chat",
        await op(a, { conv: marker.conv, op: "edit", target: marker.id, value: "x" }),
      );
    b.links
      .get("alice")
      ?.deliver(
        "chat",
        await op(a, { conv: marker.conv, op: "edit", target: plain.id, value: LINE }),
      );
    await settle();
    expect(b.store.chatMessage(marker.conv, marker.id)?.text).toBe(LINE);
    expect(b.store.chatMessage(marker.conv, plain.id)?.text).toBe("plain");
    expect(b.store.chatMessage(marker.conv, marker.id)?.editedAt).toBeUndefined();
    // Control: an ordinary edit from the same author still applies.
    b.links
      .get("alice")
      ?.deliver(
        "chat",
        await op(a, { conv: marker.conv, op: "edit", target: plain.id, value: "ok" }),
      );
    await settle();
    expect(b.store.chatMessage(marker.conv, plain.id)?.text).toBe("ok");
  });

  it("a task root carries its task view; an unhandled line keeps the normal notify", async () => {
    const { a, b } = await pair();
    const root = await a.chat.send({
      to: "bob",
      text: formatTaskMessage({ readable: "Shared: Ship it", taskId: TID }),
    });
    b.tasks = {
      onMessage: () => ({ handled: false, quiet: false }),
      forConv: () => new Map([[root.id, { taskId: "t1", title: "Ship it" } as never]]),
    };
    await flush(a, [b]);
    expect(b.notified).toHaveLength(1);
    expect(b.chat.messages({ conv: root.conv })[0]).toMatchObject({
      text: "Shared: Ship it",
      task: { taskId: "t1" },
    });
  });

  it("prose that merely starts with jarvis-task is an ordinary, loud, editable message shown whole", async () => {
    const { a, b } = await pair();
    let hooked = 0;
    b.tasks = {
      onMessage: () => {
        hooked++;
        return { handled: true, quiet: true };
      },
      forConv: () => new Map(),
    };
    const text = "have a look\njarvis-tasks.ts is broken\nand jarvis-task-share branch is merged";
    const sent = await a.chat.send({ to: "bob", text });
    await flush(a, [b]);
    expect(hooked).toBe(0);
    expect(b.notified).toHaveLength(1);
    expect(b.store.chatMessage(sent.conv, sent.id)?.quiet).toBeUndefined();
    const view = b.chat.messages({ conv: sent.conv }).find((m) => m.id === sent.id);
    expect(view?.text).toBe(text);
    expect(view?.taskLine).toBeUndefined();
    await a.chat.edit({ conv: sent.conv, id: sent.id, text: "fixed it" });
  });

  it("a marker-shaped line that does not parse stays quiet and is not cut to its first line", async () => {
    const { a, b } = await pair();
    b.tasks = {
      onMessage: () => ({ handled: true, quiet: true }),
      forConv: () => new Map(),
    };
    const text = "hello\njarvis-task-set:!!!";
    const root = await a.chat.send({ to: "bob", text: "plain" });
    const sent = await a.chat.send({ conv: root.conv, text, thread: root.id });
    await flush(a, [b]);
    expect(b.store.chatMessage(sent.conv, sent.id)?.quiet).toBe(true);
    const view = b.chat.messages({ conv: sent.conv }).find((m) => m.id === sent.id);
    expect(view?.taskLine).toBeUndefined();
    expect(view?.text).toBe(text);
  });

  it("allowPrunedRoot lets the tasks service reply to a thread id whose root is gone", async () => {
    const { a, b } = await pair();
    const root = await a.chat.send({ to: "bob", text: "plain" });
    const gone = "G".repeat(22);
    await expect(a.chat.send({ conv: root.conv, text: "x", thread: gone })).rejects.toThrow(
      /No such thread/,
    );
    const sent = await a.chat.send({
      conv: root.conv,
      text: "reply",
      thread: gone,
      allowPrunedRoot: true,
    });
    expect(a.store.chatMessage(root.conv, sent.id)?.thread).toBe(gone);
    await flush(a, [b]);
    expect(b.store.chatMessage(root.conv, sent.id)?.thread).toBe(gone);
    // Every other check stays: the conversation must exist and the id must be well formed.
    await expect(
      a.chat.send({ conv: "nope".padEnd(22, "x"), text: "x", thread: gone, allowPrunedRoot: true }),
    ).rejects.toThrow(/No such conversation/);
    await expect(
      a.chat.send({ conv: root.conv, text: "x", thread: "short", allowPrunedRoot: true }),
    ).rejects.toThrow(/No such thread/);
  });

  it("a throwing tasks hook never blocks the message", async () => {
    const { a, b } = await pair();
    b.tasks = {
      onMessage: () => {
        throw new Error("boom");
      },
      forConv: () => new Map(),
    };
    const root = await a.chat.send({ to: "bob", text: LINE });
    await flush(a, [b]);
    expect(b.store.chatMessage(root.conv, root.id)).toBeDefined();
    expect(b.logs.some((l) => l.includes("task hook failed"))).toBe(true);
    // The line is sync noise even though the service broke: stored quiet, no notification.
    expect(b.store.chatMessage(root.conv, root.id)?.quiet).toBe(true);
    expect(b.notified).toHaveLength(0);
  });

  it("a PR marker cannot be edited into or out of, locally or on arrival", async () => {
    const { a, b } = await pair();
    const TRACK = prTrackLine({ repo: "acme/api", number: 7 });
    const root = await a.chat.send({ to: "bob", text: "plain" });
    const line = await a.chat.send({ conv: root.conv, text: TRACK, thread: root.id });
    const reply = await a.chat.send({ conv: root.conv, text: "hi", thread: root.id });
    await expect(a.chat.edit({ conv: root.conv, id: line.id, text: "x" })).rejects.toThrow(
      /cannot be edited/,
    );
    await expect(a.chat.edit({ conv: root.conv, id: reply.id, text: TRACK })).rejects.toThrow(
      /cannot be edited/,
    );
    await flush(a, [b]);
    clock.t += 1_000;
    const full = {
      id: `op${String(++seq).padStart(20, "0")}`,
      from: a.login,
      at: clock.t,
      conv: root.conv,
      op: "edit",
      target: reply.id,
      value: TRACK,
    };
    const sig = a.key.sign(chatOpSigData(full as unknown as Parameters<typeof chatOpSigData>[0]));
    b.links.get("alice")?.deliver("chat", JSON.stringify({ t: "op", ...full, sig }));
    await settle();
    expect(b.store.chatMessage(root.conv, reply.id)?.text).toBe("hi");
    expect(b.store.chatMessage(root.conv, reply.id)?.editedAt).toBeUndefined();
  });

  it("an edit op on a task-marker message is refused", async () => {
    const { a, b } = await pair();
    const root = await a.chat.send({ to: "bob", text: "plain" });
    const line = await a.chat.send({ conv: root.conv, text: LINE, thread: root.id });
    await expect(a.chat.edit({ conv: root.conv, id: line.id, text: "now plain" })).rejects.toThrow(
      /cannot be edited/,
    );
    // Nor can a plain message become one.
    await expect(a.chat.edit({ conv: root.conv, id: root.id, text: LINE })).rejects.toThrow(
      /cannot be edited/,
    );
    await flush(a, [b]);
    expect(a.store.chatMessage(root.conv, line.id)?.text).toBe(LINE);
    expect(b.store.chatMessage(root.conv, line.id)?.text).toBe(LINE);
  });
});

describe("collab-chat: fix-room markers", () => {
  const MARKER = formatRoomMarker(
    { kind: "done", team: "j-0123456789ab", confirmed: 2, total: 2 },
    "en",
  );
  const TASK = formatRoomMarker(
    {
      kind: "task",
      team: "j-0123456789ab",
      changes: [{ n: 1, to: "done", by: "bob" }],
      confirmed: 1,
      total: 2,
    },
    "en",
  );
  const pair = async () => {
    const a = await person("alice");
    const b = await person("bob");
    befriend(a, b);
    linkPair(a, b);
    return { a, b };
  };

  it("a quiet marker is stored quiet and not notified; a handled one skips the message path", async () => {
    const { a, b } = await pair();
    const seen: string[] = [];
    b.fixRooms = {
      onMessage: (m) => {
        seen.push(m.text === TASK ? "task" : "done");
        return { handled: true, quiet: m.text === TASK };
      },
      isTrusted: () => true,
      viewFor: () => undefined,
    };
    const root = await a.chat.send({ to: "bob", text: "plain" });
    await flush(a, [b]);
    clock.t += 11_000;
    const quiet = await a.chat.send({ conv: root.conv, text: TASK, thread: root.id });
    clock.t += 11_000;
    const loud = await a.chat.send({ conv: root.conv, text: MARKER, thread: root.id });
    await flush(a, [b]);
    expect(seen).toEqual(["task", "done"]);
    expect(b.store.chatMessage(root.conv, quiet.id)?.quiet).toBe(true);
    expect(b.store.chatMessage(root.conv, loud.id)?.quiet).toBeUndefined();
    // Only the plain root: the service raises its own milestone alert.
    expect(b.notified).toHaveLength(1);
    const view = b.chat.messages({ conv: root.conv });
    expect(view.find((m) => m.id === quiet.id)).toMatchObject({
      roomMarker: { kind: "task", quiet: true },
      text: expect.not.stringContaining("jarvis-room-"),
    });
    expect(view.find((m) => m.id === loud.id)?.roomMarker).toEqual({ kind: "done", quiet: false });
    // The quiet line is no unread reply: only the milestone counts on the thread.
    expect(view.find((m) => m.id === root.id)?.threadUnread).toBe(1);
  });

  it("a push marker carries the request id its buttons match against", async () => {
    const { a, b } = await pair();
    b.fixRooms = {
      onMessage: () => ({ handled: true, quiet: false }),
      isTrusted: () => true,
      viewFor: () => undefined,
    };
    const PUSH = formatRoomMarker(
      {
        kind: "push",
        team: "j-0123456789ab",
        id: "pushreq1pushreq1pushrr",
        agent: "you-agent",
        branch: "fix/a",
        commits: 2,
        tasks: [1],
      },
      "en",
    );
    const root = await a.chat.send({ to: "bob", text: "plain" });
    await flush(a, [b]);
    clock.t += 11_000;
    const line = await a.chat.send({ conv: root.conv, text: PUSH, thread: root.id });
    await flush(a, [b]);
    expect(b.chat.messages({ conv: root.conv }).find((m) => m.id === line.id)?.roomMarker).toEqual({
      kind: "push",
      quiet: false,
      pushId: "pushreq1pushreq1pushrr",
    });
  });

  it("a marker the service does not trust is plain text and notifies like any message", async () => {
    const { a, b } = await pair();
    const root = await a.chat.send({ to: "bob", text: "plain" });
    await flush(a, [b]);
    clock.t += 11_000;
    const line = await a.chat.send({ conv: root.conv, text: MARKER, thread: root.id });
    await flush(a, [b]);
    expect(b.notified).toHaveLength(2);
    const view = b.chat.messages({ conv: root.conv }).find((m) => m.id === line.id);
    expect(view?.roomMarker).toBeUndefined();
    expect(view?.text).toBe(MARKER);
  });

  it("a throwing hook never blocks the message", async () => {
    const { a, b } = await pair();
    b.fixRooms = {
      onMessage: () => {
        throw new Error("boom");
      },
      isTrusted: () => false,
      viewFor: () => undefined,
    };
    const root = await a.chat.send({ to: "bob", text: "plain" });
    await flush(a, [b]);
    await a.chat.send({ conv: root.conv, text: MARKER, thread: root.id });
    await flush(a, [b]);
    expect(b.logs.some((l) => l.includes("fix-room hook failed"))).toBe(true);
    expect(b.chat.messages({ conv: root.conv })).toHaveLength(2);
    // A throwing hook fails closed: the marker is stored quiet and never notifies.
    const marker = b.chat.messages({ conv: root.conv }).find((m) => m.text !== "plain");
    expect(b.store.chatMessage(root.conv, marker?.id ?? "")?.quiet).toBe(true);
    expect(b.notified).toHaveLength(1);
  });

  it("our own marker reaches the hook too (the host's own milestones)", async () => {
    const { a, b } = await pair();
    const seen: string[] = [];
    a.fixRooms = {
      onMessage: (m) => {
        seen.push(m.sender);
        return { handled: true, quiet: true };
      },
      isTrusted: () => true,
      viewFor: () => undefined,
    };
    const root = await a.chat.send({ to: "bob", text: "plain" });
    const line = await a.chat.send({ conv: root.conv, text: TASK, thread: root.id });
    await flush(a, [b]);
    expect(seen).toEqual(["alice"]);
    expect(a.store.chatMessage(root.conv, line.id)?.quiet).toBe(true);
  });

  it("the thread root's PR view carries the room", async () => {
    const { a, b } = await pair();
    const room = { team: "j-0123456789ab", confirmed: 1, total: 2 } as never;
    b.fixRooms = {
      onMessage: () => ({ handled: false, quiet: false }),
      isTrusted: () => false,
      viewFor: () => room,
    };
    b.prs = createPrsService({
      store: b.store,
      self: () => "bob",
      now: () => clock.t,
      gh: { prState: async () => ({ kind: "unavailable" }) } as never,
      push: () => undefined,
      send: async () => undefined,
      active: () => true,
    });
    const root = await a.chat.send({ to: "bob", text: "https://github.com/acme/api/pull/7" });
    await flush(a, [b]);
    expect(b.chat.messages({ conv: root.conv }).find((m) => m.id === root.id)?.pr?.fixRoom).toBe(
      room,
    );
  });

  it("a room marker cannot be edited, nor a message become one", async () => {
    const { a } = await pair();
    const root = await a.chat.send({ to: "bob", text: "plain" });
    const line = await a.chat.send({ conv: root.conv, text: MARKER, thread: root.id });
    await expect(a.chat.edit({ conv: root.conv, id: line.id, text: "now plain" })).rejects.toThrow(
      /cannot be edited/,
    );
    await expect(a.chat.edit({ conv: root.conv, id: root.id, text: MARKER })).rejects.toThrow(
      /cannot be edited/,
    );
  });
});
