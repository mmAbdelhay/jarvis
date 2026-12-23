import { describe, expect, it } from "vitest";
import {
  type CallNote,
  type LocalNote,
  createConnectedNotifier,
  messageBody,
  type NoteVolume,
  type NotifySink,
} from "./connected-notifier";
import { createFakeRpc, flush } from "./fake-rpc";

const CALL = "C".repeat(22);
const C1 = "a".repeat(22);
const C2 = "b".repeat(22);

function setup(
  over: { volume?: NoteVolume; previews?: boolean; viewing?: string; viewingThread?: string } = {},
) {
  const rpc = createFakeRpc();
  const shown: LocalNote[] = [];
  const calls: CallNote[] = [];
  const cancelled: string[] = [];
  const sink: NotifySink = {
    show: async (n) => void shown.push(n),
    cancel: async () => undefined,
    showCall: async (n) => void calls.push(n),
    cancelCall: async (id) => void cancelled.push(id),
  };
  const state = {
    volume: over.volume ?? "normal",
    previews: over.previews ?? true,
    viewing: over.viewing,
    viewingThread: over.viewingThread,
    foreground: true,
  };
  let conversations: unknown[] = [conv(C1, 0)];
  let threads: unknown[] = [];
  rpc.answer("collab:status", () => ({ state: "signed-in", login: "Me" }));
  rpc.answer("chat:list", () => conversations);
  rpc.answer("chat:threads", () => threads);
  rpc.answer("collab:requests", () => []);
  rpc.answer("work:cards", () => ({ cards: [], shares: [], viewing: [], grants: [], sent: [] }));
  const notifier = createConnectedNotifier({
    client: rpc.client,
    sink,
    language: () => "en",
    previews: () => state.previews,
    volume: () => state.volume as NoteVolume,
    foreground: () => state.foreground,
    viewing: () => state.viewing,
    viewingThread: () => state.viewingThread,
    nameOf: (login) => (login === "alice" ? "Alice A." : undefined),
    log: () => undefined,
  });
  return {
    rpc,
    shown,
    calls,
    cancelled,
    notifier,
    state,
    setConversations: (c: unknown[]) => {
      conversations = c;
    },
    setThreads: (x: unknown[]) => {
      threads = x;
    },
  };
}

function conv(id: string, unread: number, from = "alice", text = "hi there", threadUnread = 0) {
  return {
    threadUnread,
    id,
    kind: "direct",
    members: ["alice", "me"],
    unread,
    last: { from, at: 1, text },
    unreachable: [],
    cantReach: [],
  };
}
const view = (over: Record<string, unknown> = {}) => ({
  call: CALL,
  kind: "video",
  direction: "in",
  self: "me",
  caller: "alice",
  members: ["alice", "me"],
  status: { alice: "joined", me: "ringing" },
  phase: "ringing",
  startedAt: 1,
  media: {},
  ...over,
});

describe("messageBody markers", () => {
  it("never reads a marker line out; nothing left is the fixed line", () => {
    expect(messageBody("en", "alice", "Alice", "Shared a todo\njarvis-todo:x1", true)).toBe(
      "Alice: Shared a todo",
    );
    expect(messageBody("en", "alice", "Alice", "jarvis-todo:x1", true)).toBe(
      messageBody("en", "alice", "Alice", "", true),
    );
  });
});

describe("messageBody", () => {
  it("is Name: preview, @login when the name is unknown, and the fixed line with previews off", () => {
    expect(messageBody("en", "alice", "Alice A.", "see you", true)).toBe("Alice A.: see you");
    expect(messageBody("en", "alice", undefined, "see you", true)).toBe("@alice: see you");
    expect(messageBody("en", "alice", "Alice A.", "secret plan", false)).toBe(
      "@alice sent you a message",
    );
    expect(messageBody("en", "alice", "Alice", "   ", true)).toBe("@alice sent you a message");
    expect(messageBody("en", "alice", "A", "x".repeat(300), true).length).toBeLessThan(150);
  });
});

describe("connected notifier: messages", () => {
  it("stays silent on the first read, then notifies a new unread message", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    expect(t.shown).toEqual([]);
    t.setConversations([conv(C1, 1, "alice", "are you there?")]);
    t.rpc.pushTo("chat:update", { conv: C1 });
    await flush();
    expect(t.shown).toHaveLength(1);
    expect(t.shown[0]).toMatchObject({
      id: `chat:${C1}`,
      channel: "messages",
      title: "Jarvis",
      body: "Alice A.: are you there?",
      data: { kind: "chat", conv: C1 },
    });
    // The same unread count again is not a new message.
    t.rpc.pushTo("chat:update", { conv: C1 });
    await flush();
    expect(t.shown).toHaveLength(1);
    t.notifier.stop();
  });

  it("respects the preview-off switch", async () => {
    const t = setup({ previews: false });
    t.notifier.start();
    await flush();
    t.setConversations([conv(C1, 1, "alice", "private words")]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown[0]?.body).toBe("@alice sent you a message");
    expect(JSON.stringify(t.shown[0])).not.toContain("private words");
  });

  it("never notifies for my own message, or the conversation on screen", async () => {
    const t = setup({ viewing: C1 });
    t.notifier.start();
    await flush();
    t.setConversations([conv(C1, 1, "alice", "on screen"), conv(C2, 1, "Me", "mine")]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown).toEqual([]);
  });

  const ROOT = "r".repeat(22);
  const thread = (unread: number) => ({
    conv: C1,
    root: ROOT,
    from: "me",
    at: 1,
    text: "first",
    mine: true,
    replies: 1,
    unread,
    lastReplyAt: 5,
    last: { from: "alice", at: 5, text: "a reply" },
    repliers: ["alice"],
  });

  it("a thread reply's note carries the thread, and replaces nothing in the main chat", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    t.setConversations([conv(C1, 1, "alice", "a reply", 1)]);
    t.setThreads([thread(1)]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown).toHaveLength(1);
    expect(t.shown[0]).toMatchObject({
      id: `chat:${C1}:${ROOT}`,
      data: { kind: "chat", conv: C1, thread: ROOT },
    });
  });

  it("a reply in a thread I read earlier is not missed behind its stale unread count", async () => {
    const OTHER = "o".repeat(22);
    const mk = (root: string, unread: number, lastAt: number, text: string) => ({
      ...thread(unread),
      root,
      lastReplyAt: lastAt,
      last: { from: "alice", at: lastAt, text },
    });
    const t = setup();
    t.notifier.start();
    await flush();
    // One reply each in two threads.
    t.setConversations([conv(C1, 2, "alice", "x", 2)]);
    t.setThreads([mk(ROOT, 1, 5, "first A"), mk(OTHER, 1, 6, "first B")]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown).toHaveLength(1);
    // I read thread A: the conversation's thread part goes down, the list is not read again.
    t.setConversations([conv(C1, 1, "alice", "x", 1)]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    // A new reply in A brings its unread count back to what it was.
    t.setConversations([conv(C1, 2, "alice", "again A", 2)]);
    t.setThreads([mk(ROOT, 1, 9, "again A"), mk(OTHER, 1, 6, "first B")]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown).toHaveLength(2);
    expect(t.shown[1]).toMatchObject({
      id: `chat:${C1}:${ROOT}`,
      data: { kind: "chat", conv: C1, thread: ROOT },
    });
  });

  it("reads the thread list only when thread replies grew, not for a main-chat message", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    const before = t.rpc.calls.filter((c) => c.channel === "chat:threads").length;
    t.setConversations([conv(C1, 1, "alice", "plain")]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown).toHaveLength(1);
    expect(t.rpc.calls.filter((c) => c.channel === "chat:threads").length).toBe(before);
  });

  it("a thread reply is silent only while that thread is on screen", async () => {
    const t = setup({ viewing: C1, viewingThread: ROOT });
    t.notifier.start();
    await flush();
    t.setConversations([conv(C1, 1, "alice", "a reply", 1)]);
    t.setThreads([thread(1)]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown).toEqual([]);
    const main = setup({ viewing: C1 });
    main.notifier.start();
    await flush();
    main.setConversations([conv(C1, 1, "alice", "a reply", 1)]);
    main.setThreads([thread(1)]);
    main.rpc.pushTo("chat:update", {});
    await flush();
    expect(main.shown).toHaveLength(1);
  });

  it("a conversation left open in a backgrounded app still notifies", async () => {
    const t = setup({ viewing: C1 });
    t.state.foreground = false;
    t.notifier.start();
    await flush();
    t.setConversations([conv(C1, 1)]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown).toHaveLength(1);
  });

  it("Busy is silent (quiet channel), Do not disturb shows nothing", async () => {
    const t = setup({ volume: "silent" });
    t.notifier.start();
    await flush();
    t.setConversations([conv(C1, 1)]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown[0]?.channel).toBe("quiet");
    t.state.volume = "none";
    t.setConversations([conv(C1, 2)]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown).toHaveLength(1);
  });

  it("stops listening when stopped", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    t.notifier.stop();
    expect(t.rpc.subscribed.size).toBe(0);
    t.setConversations([conv(C1, 3)]);
    t.rpc.pushTo("chat:update", {});
    await flush();
    expect(t.shown).toEqual([]);
  });
});

describe("connected notifier: calls", () => {
  it("rings an incoming call with Accept and Decline, and stops when it is answered", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    t.rpc.pushTo("call:event", { type: "update", call: view() });
    await flush();
    expect(t.calls).toEqual([
      {
        id: CALL,
        title: "Alice A.",
        body: "Incoming video call",
        video: true,
        acceptLabel: "Accept",
        declineLabel: "Decline",
        caller: "alice",
        rtl: false,
      },
    ]);
    // The same ring again is not a second notification.
    t.rpc.pushTo("call:event", { type: "update", call: view() });
    await flush();
    expect(t.calls).toHaveLength(1);
    // Answered on this or another device: the ring is cancelled.
    t.rpc.pushTo("call:event", {
      type: "update",
      call: view({ phase: "connected", status: { alice: "joined", me: "joined" } }),
    });
    await flush();
    expect(t.cancelled).toContain(CALL);
  });

  it("does not ring for an outgoing call or one another device owns", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    t.rpc.pushTo("call:event", { type: "update", call: view({ direction: "out" }) });
    t.rpc.pushTo("call:event", { type: "update", call: view({ owner: "O".repeat(22) }) });
    await flush();
    expect(t.calls).toEqual([]);
  });

  it("a call that ends unanswered becomes a missed-call notification", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    t.rpc.pushTo("call:event", { type: "update", call: view({ kind: "audio" }) });
    t.rpc.pushTo("call:event", { type: "ended", call: CALL, reason: "missed" });
    await flush();
    expect(t.cancelled).toContain(CALL);
    expect(t.shown).toHaveLength(1);
    expect(t.shown[0]).toMatchObject({
      channel: "missed",
      title: "Missed call",
      body: "Missed voice call from Alice A.",
      data: { kind: "inbox" },
    });
  });

  it("a declined call is not reported as missed", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    t.rpc.pushTo("call:event", { type: "update", call: view() });
    t.rpc.pushTo("call:event", { type: "ended", call: CALL, reason: "declined" });
    await flush();
    expect(t.shown).toEqual([]);
  });
});

describe("connected notifier: requests", () => {
  it("a new connect request notifies; the ones already waiting do not", async () => {
    const t = setup();
    t.rpc.answer("collab:requests", () => [
      { login: "old", displayLogin: "old", fp: "f", receivedAt: 1 },
    ]);
    t.notifier.start();
    await flush();
    t.rpc.pushTo("collab:update", {
      requests: [
        { login: "old", displayLogin: "old", fp: "f", receivedAt: 1 },
        { login: "newbie", displayLogin: "Newbie", fp: "g", receivedAt: 2 },
      ],
    });
    await flush();
    expect(t.shown.map((n) => n.id)).toEqual(["req:newbie"]);
    expect(t.shown[0]).toMatchObject({ channel: "requests", body: "@Newbie wants to connect" });
  });

  it("a new request card waiting for approval notifies once", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    const snapshot = {
      cards: [
        { id: "w1", kind: "request", login: "bob", projectName: "p", state: "pending", at: 5 },
      ],
      shares: [],
      viewing: [],
      grants: [],
      sent: [],
    };
    t.rpc.pushTo("work:update", snapshot);
    t.rpc.pushTo("work:update", snapshot);
    await flush();
    expect(t.shown).toHaveLength(1);
    expect(t.shown[0]).toMatchObject({ id: "work:w1", channel: "requests" });
    expect(t.shown[0]?.body).toContain("@bob");
  });
});

describe("connected notifier: fix-room pushes", () => {
  const req = (id: string) => ({
    id,
    team: "j-0123456789ab",
    agent: "bob-agent",
    branch: "fix/x",
    head: "abcdef1234",
    commits: 2,
    tasks: [3],
    at: 1,
  });

  it("connected notifier alerts on a new pending push, once", async () => {
    const t = setup();
    t.rpc.answer("fixroom:pending", () => [req("A".repeat(22))]);
    t.notifier.start();
    await flush();
    // Already waiting when we connected: silent.
    expect(t.rpc.subscribed.has("fixroom:update")).toBe(true);
    expect(t.shown).toEqual([]);
    const update = { pending: [req("A".repeat(22)), req("B".repeat(22))] };
    t.rpc.pushTo("fixroom:update", update);
    t.rpc.pushTo("fixroom:update", update);
    await flush();
    expect(t.shown).toHaveLength(1);
    expect(t.shown[0]).toMatchObject({
      id: `push:${"B".repeat(22)}`,
      channel: "requests",
      title: "Fix room push request",
      data: { kind: "inbox" },
    });
    expect(t.shown[0]?.body).toBe("bob-agent wants to push 2 commits to fix/x (fixes #3)");
  });

  it("shows no request detail with previews off", async () => {
    const t = setup({ previews: false });
    t.notifier.start();
    await flush();
    t.rpc.pushTo("fixroom:update", { pending: [] });
    t.rpc.pushTo("fixroom:update", { pending: [req("C".repeat(22))] });
    await flush();
    expect(t.shown[0]?.body).toBe("only you can approve");
  });
});

describe("connected notifier: failed pending baseline", () => {
  it("treats the baseline as empty after a failed read: the first real request alerts", async () => {
    const t = setup();
    // fixroom:pending is not answered (an older laptop): the read fails.
    t.notifier.start();
    await flush();
    t.rpc.pushTo("fixroom:update", {
      pending: [
        {
          id: "A".repeat(22),
          team: "j-0123456789ab",
          agent: "bob-agent",
          branch: "fix/x",
          head: "abcdef1234",
          commits: 1,
          tasks: [],
          at: 1,
        },
      ],
    });
    await flush();
    expect(t.shown.map((n) => n.id)).toEqual([`push:${"A".repeat(22)}`]);
  });
});
