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
};

const T0 = 1_700_000_000_000;
const clock = { t: T0 };
const dirs: string[] = [];
let seq = 0;

async function person(login: string): Promise<Person> {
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
  } as Person;
  p.chat = createChatService({
    store,
    self: () => login,
    key: async () => key,
    now: () => clock.t,
    push: (u) => p.pushes.push(u),
    notify: (l) => p.notified.push(l),
    log: (l) => p.logs.push(l),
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
