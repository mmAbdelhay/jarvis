// Tests for the people-chat store against a real RpcClient driven through a fake transport —
// same infrastructure as collab-store.test.ts.

import { PROTOCOL_VERSION, encodeMessage } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import {
  cleanText,
  conversationName,
  createChatStore,
  parseConversations,
  parseMessages,
  parseTransfers,
  receiptOf,
} from "./chat-store";
import { createFakeClock } from "./clock";
import { t } from "./i18n";
import type { FakeSocket } from "./fake-transport";
import { createFakeTransport } from "./fake-transport";
import type { Credential, Endpoint } from "./rpc-client";
import { createRpcClient } from "./rpc-client";

const ENDPOINT: Endpoint = { host: "192.168.1.5", port: 4317, fingerprint: "a".repeat(64) };
const CREDENTIAL: Credential = { deviceId: "d".repeat(32), token: "T".repeat(43) };
const CONV = "c".repeat(22);
const XFER = "x".repeat(22);

function createEnv() {
  const transport = createFakeTransport();
  const client = createRpcClient({
    transport,
    lockedAtWelcome: false,
    clock: createFakeClock(),
    random: () => 0.5,
    client: "jarvis-mobile-test",
    log: () => {},
  });
  client.connect(ENDPOINT, CREDENTIAL);
  const socket = transport.sockets[transport.sockets.length - 1] as FakeSocket;
  socket.emit({ kind: "open" });
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "welcome", v: PROTOCOL_VERSION, capabilities: ["chat:update"] }),
  });
  return { client, socket };
}

function reqs(socket: FakeSocket, ch?: string) {
  return socket.sent
    .map((text) => JSON.parse(text) as { t: string; id?: number; ch?: string; a?: unknown[] })
    .filter((f) => f.t === "req" && (ch === undefined || f.ch === ch));
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

async function answer(socket: FakeSocket, ch: string, value: unknown, nth = 0): Promise<void> {
  const req = reqs(socket, ch)[nth];
  if (!req) throw new Error(`no request for ${ch} #${nth}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "res", id: req.id as number, v: value }),
  });
  await flush();
}

let seq = 0;
async function push(socket: FakeSocket, payload: unknown): Promise<void> {
  seq += 1;
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "psh", ch: "chat:update", seq, p: payload }),
  });
  await flush();
}

const SUMMARY = {
  id: CONV,
  kind: "direct",
  members: ["me", "bob"],
  creator: "me",
  unread: 1,
  last: { from: "bob", at: 5, text: "hi" },
  unreachable: [],
};
const MESSAGE = {
  id: "m".repeat(22),
  from: "bob",
  at: 5,
  text: "hi",
  mine: false,
  delivered: [],
  read: [],
};
const OFFER = {
  xfer: XFER,
  conv: CONV,
  peer: "bob",
  direction: "in",
  name: "notes.txt",
  size: 2048,
  sha256: "0".repeat(64),
  state: "offered",
  received: 0,
  createdAt: 1,
  updatedAt: 1,
};

async function openLoaded() {
  const env = createEnv();
  const store = createChatStore({ client: env.client });
  store.open();
  await flush();
  await answer(env.socket, "collab:status", { state: "signed-in", login: "me" });
  await answer(env.socket, "chat:list", [SUMMARY]);
  return { ...env, store };
}

describe("createChatStore", () => {
  it("subscribes to chat:update and loads the list on open", async () => {
    const { store, socket } = await openLoaded();
    expect(socket.sent.some((s) => s.includes('"chat:update"'))).toBe(true);
    const s = store.get();
    expect(s.phase).toBe("ready");
    expect(s.self).toBe("me");
    expect(s.conversations.map((c) => conversationName(c, s.self))).toEqual(["@bob"]);
  });

  it("opening a conversation reads messages and files, then marks it read", async () => {
    const { store, socket } = await openLoaded();
    store.select(CONV);
    await flush();
    expect(reqs(socket, "chat:messages")[0]?.a).toEqual([{ conv: CONV }]);
    await answer(socket, "chat:messages", [MESSAGE]);
    await answer(socket, "files:list", [OFFER]);
    expect(store.get().messages.map((m) => m.text)).toEqual(["hi"]);
    expect(store.get().transfers.map((x) => x.name)).toEqual(["notes.txt"]);
    // Main chat only: thread replies keep their own marks (an unscoped call reads them too).
    expect(reqs(socket, "chat:markRead")[0]?.a).toEqual([{ conv: CONV, scope: "main" }]);
    await answer(socket, "chat:markRead", null);
    expect(store.get().conversations[0]?.unread).toBe(0);
  });

  it("send posts to the open conversation and refetches", async () => {
    const { store, socket } = await openLoaded();
    store.select(CONV);
    await flush();
    const sending = store.send("hello");
    await flush();
    expect(reqs(socket, "chat:send")[0]?.a).toEqual([{ conv: CONV, text: "hello" }]);
    await answer(socket, "chat:send", { conv: CONV, id: "n".repeat(22) });
    expect(await sending).toBe(true);
    expect(reqs(socket, "chat:list")).toHaveLength(2);
  });

  it("refuses an empty or over-16 KB message without calling the laptop", async () => {
    const { store, socket } = await openLoaded();
    store.select(CONV);
    expect(await store.send("   ")).toBe(false);
    expect(await store.send("x".repeat(16 * 1024 + 1))).toBe(false);
    expect(store.get().error).toBe("chat.err.tooLong");
    expect(reqs(socket, "chat:send")).toHaveLength(0);
  });

  it("startDirect opens the existing 1:1 or drafts one to a new login (sent with `to`)", async () => {
    const { store, socket } = await openLoaded();
    store.startDirect("@Bob");
    expect(store.get().open).toEqual({ conv: CONV });
    store.back();
    store.startDirect("carol");
    expect(store.get().open).toEqual({ to: "carol" });
    void store.send("yo");
    await flush();
    expect(reqs(socket, "chat:send")[0]?.a).toEqual([{ to: "carol", text: "yo" }]);
    store.back();
    store.startDirect("../etc");
    expect(store.get().error).toBe("chat.err.login");
  });

  it("accept and decline answer a file offer by xfer", async () => {
    const { store, socket } = await openLoaded();
    void store.accept(XFER);
    await flush();
    expect(reqs(socket, "files:accept")[0]?.a).toEqual([{ xfer: XFER }]);
    expect(store.get().busy).toEqual([XFER]);
    await answer(socket, "files:accept", null);
    expect(store.get().busy).toEqual([]);
    void store.decline(XFER);
    await flush();
    expect(reqs(socket, "files:decline")[0]?.a).toEqual([{ xfer: XFER }]);
  });

  it("a chat:update for the open conversation refetches it; another only the list", async () => {
    const { store, socket } = await openLoaded();
    store.select(CONV);
    await flush();
    await push(socket, { conv: "o".repeat(22) });
    await answer(socket, "chat:list", [SUMMARY], 1);
    expect(reqs(socket, "chat:messages")).toHaveLength(1);
    await push(socket, { conv: CONV });
    await answer(socket, "chat:list", [SUMMARY], 2);
    expect(reqs(socket, "chat:messages")).toHaveLength(2);
  });

  it("stops listening when the app is backgrounded and resumes on return", async () => {
    const env = createEnv();
    let handler: ((next: string) => void) | undefined;
    const store = createChatStore({
      client: env.client,
      appState: {
        addEventListener: (_type, h) => {
          handler = h;
          return { remove: () => {} };
        },
      },
    });
    store.open();
    await flush();
    handler?.("background");
    expect(env.socket.sent.some((s) => s.includes('"drop"') && s.includes("chat:update"))).toBe(
      true,
    );
    const before = reqs(env.socket, "chat:list").length;
    handler?.("active");
    await flush();
    await answer(env.socket, "collab:status", { state: "signed-in", login: "me" }, 1);
    expect(reqs(env.socket, "chat:list").length).toBe(before + 1);
    store.close();
  });
});

describe("chat parsers", () => {
  it("rejects malformed rows and cleans a contact's text", () => {
    expect(parseConversations([{ ...SUMMARY, id: "short" }])).toBeUndefined();
    expect(
      parseConversations([{ ...SUMMARY, members: ["a", "b", "c", "d", "e"] }]),
    ).toBeUndefined();
    expect(parseConversations([{ ...SUMMARY, members: ["../x"] }])).toBeUndefined();
    expect(parseConversations({})).toBeUndefined();
    const [c] = parseConversations([{ ...SUMMARY, title: "\u202Egnp.exe" }]) ?? [];
    expect(c?.title).toBe("gnp.exe");
    expect(parseMessages([{ ...MESSAGE, from: 3 }])).toBeUndefined();
    const [m] = parseMessages([{ ...MESSAGE, text: "a\u200Fb\x07\nc" }]) ?? [];
    expect(m?.text).toBe("ab\nc");
    expect(parseTransfers([{ ...OFFER, state: "weird" }])).toBeUndefined();
    expect(parseTransfers([{ ...OFFER, size: -1 }])).toBeUndefined();
    expect(parseTransfers([{ ...OFFER, name: "\u202E" }])?.[0]?.name).toBe("file");
    expect(cleanText("x".repeat(20), 5)).toBe("xxxxx");
  });

  it("keeps a desktop beta 2 message readable: deleted and edited flags, extra fields ignored", () => {
    const [gone, changed, rich] =
      parseMessages([
        { ...MESSAGE, id: "a".repeat(22), text: "", deleted: true, edited: false },
        { ...MESSAGE, id: "b".repeat(22), edited: true, reactions: [{ emoji: "👍" }] },
        { ...MESSAGE, id: "c".repeat(22), text: "**bold**", thread: "a".repeat(22) },
      ]) ?? [];
    expect(gone).toMatchObject({ text: "", deleted: true });
    expect(gone).not.toHaveProperty("edited");
    expect(changed).toMatchObject({ edited: true });
    // A reaction row without a count is not a reaction.
    expect(changed?.reactions).toEqual([]);
    expect(rich?.text).toBe("**bold**");
    expect(rich?.thread).toBe("a".repeat(22));
    const [att] =
      parseMessages([
        { ...MESSAGE, text: `📎 voice-message-20261203-140000.webm [att:${"d".repeat(64)}]` },
      ]) ?? [];
    expect(att?.text).toBe("📎 voice-message-20261203-140000.webm");
    // The file's hash is kept apart, to find its transfer.
    expect(att?.att).toEqual({
      name: "voice-message-20261203-140000.webm",
      sha256: "d".repeat(64),
    });
  });

  it("keeps reactions, pins, threads and replies from the laptop, and cleans them", () => {
    const root = "r".repeat(22);
    const [m] =
      parseMessages([
        {
          ...MESSAGE,
          id: root,
          pinned: true,
          replies: 3,
          lastReplyAt: 99,
          repliers: ["bob", "../x"],
          reactions: [
            { emoji: "👍", count: 2, mine: true, by: ["me", "bob", "../x"] },
            { emoji: "", count: 1 },
            { emoji: "x", count: -1 },
          ],
        },
      ]) ?? [];
    expect(m?.pinned).toBe(true);
    expect(m).toMatchObject({ replies: 3, lastReplyAt: 99, repliers: ["bob"] });
    expect(m?.reactions).toEqual([{ emoji: "👍", count: 2, mine: true, by: ["me", "bob"] }]);
    const [deleted] = parseMessages([{ ...MESSAGE, text: "", deleted: true, pinned: true }]) ?? [];
    expect(deleted).not.toHaveProperty("pinned");
  });

  it("keeps a transfer's hash and time so an attachment can find it", () => {
    const [x] = parseTransfers([OFFER]) ?? [];
    expect(x).toMatchObject({ sha256: "0".repeat(64), createdAt: 1 });
  });

  it("receipts count everyone else in the conversation", () => {
    const mine = { ...MESSAGE, mine: true, from: "me", reactions: [] };
    expect(receiptOf({ ...mine, delivered: [], read: [] }, 2)).toBe("sent");
    expect(receiptOf({ ...mine, delivered: ["bob"], read: [] }, 2)).toBe("delivered");
    expect(receiptOf({ ...mine, delivered: ["bob"], read: ["bob"] }, 2)).toBe("read");
    expect(receiptOf({ ...mine, delivered: ["bob"], read: ["bob"] }, 3)).toBe("sent");
  });

  it("has chat copy in English and Arabic", () => {
    expect(t("en", "chat.file.offer", { name: "a.txt", size: "1 KB", login: "bob" })).toBe(
      "Accept a.txt (1 KB) from @bob?",
    );
    expect(t("ar", "chat.file.offer", { name: "a.txt", size: "1 KB", login: "bob" })).toContain(
      "a.txt",
    );
    expect(t("ar", "chat.title")).not.toBe(t("en", "chat.title"));
  });
});

describe("chat store: beta 2 actions", () => {
  async function opened() {
    const env = await openLoaded();
    env.store.select(CONV);
    await flush();
    await answer(env.socket, "chat:messages", [MESSAGE]);
    await answer(env.socket, "files:list", []);
    return env;
  }
  const ID = "m".repeat(22);

  it("react, edit, delete and pin go to the laptop for the open conversation", async () => {
    const { store, socket } = await opened();
    void store.react(ID, "👍", true);
    await flush();
    expect(reqs(socket, "chat:react")[0]?.a).toEqual([
      { conv: CONV, id: ID, emoji: "👍", on: true },
    ]);
    await answer(socket, "chat:react", null);
    void store.edit(ID, "new");
    await flush();
    expect(reqs(socket, "chat:edit")[0]?.a).toEqual([{ conv: CONV, id: ID, text: "new" }]);
    await answer(socket, "chat:edit", null);
    void store.remove(ID);
    await flush();
    expect(reqs(socket, "chat:delete")[0]?.a).toEqual([{ conv: CONV, id: ID }]);
    await answer(socket, "chat:delete", null);
    void store.pin(ID, false);
    await flush();
    expect(reqs(socket, "chat:pin")[0]?.a).toEqual([{ conv: CONV, id: ID, on: false }]);
  });

  it("track and PR states go to the laptop as markers for the open conversation", async () => {
    const { store, socket } = await opened();
    void store.prTrack(ID, true);
    await flush();
    expect(reqs(socket, "chat:prTrack")[0]?.a).toEqual([{ conv: CONV, root: ID, on: true }]);
    await answer(socket, "chat:prTrack", null);
    void store.prSetState(ID, "approved");
    await flush();
    expect(reqs(socket, "chat:prSetState")[0]?.a).toEqual([
      { conv: CONV, root: ID, state: "approved" },
    ]);
  });

  it("an action the laptop refuses says so and changes nothing", async () => {
    const { store, socket } = await opened();
    const done = store.edit(ID, "x");
    await flush();
    socket.emit({
      kind: "message",
      text: encodeMessage({
        t: "err",
        id: reqs(socket, "chat:edit")[0]?.id as number,
        code: "internal",
        text: "no",
        language: "en",
      } as never),
    });
    await flush();
    expect(await done).toBe(false);
    expect(store.get().error).toBe("chat.err.action");
  });

  it("a reply in a thread is sent with the thread's first message", async () => {
    const { store, socket } = await opened();
    void store.send("in thread", { thread: ID });
    await flush();
    expect(reqs(socket, "chat:send")[0]?.a).toEqual([
      { conv: CONV, text: "in thread", thread: ID },
    ]);
  });

  it("send later sends the time (or when online) and lists what is scheduled", async () => {
    const { store, socket } = await opened();
    const p = store.schedule({ text: "later", sendAt: 5000 });
    await flush();
    expect(reqs(socket, "chat:schedule")[0]?.a).toEqual([
      { conv: CONV, text: "later", sendAt: 5000 },
    ]);
    await answer(socket, "chat:schedule", { sid: "s1", conv: CONV });
    await answer(socket, "chat:scheduled", [
      { sid: "s1", conv: CONV, text: "later", sendAt: 5000, createdAt: 1 },
    ]);
    expect(await p).toBe(true);
    expect(store.get().scheduled.map((x) => x.sid)).toEqual(["s1"]);
    void store.cancelScheduled("s1");
    await flush();
    expect(reqs(socket, "chat:cancelScheduled")[0]?.a).toEqual([{ sid: "s1" }]);
    void store.schedule({ text: "x", whenOnline: true });
    await flush();
    expect(reqs(socket, "chat:schedule")[1]?.a).toEqual([
      { conv: CONV, text: "x", whenOnline: true },
    ]);
  });

  it("GIF search asks the laptop (it holds the key) and keeps only GIPHY results", async () => {
    const { store, socket } = await opened();
    const status = store.gifStatus();
    await flush();
    await answer(socket, "chat:gifStatus", { configured: true });
    expect(await status).toBe(true);
    const search = store.gifSearch("cat", 24);
    await flush();
    expect(reqs(socket, "chat:gifSearch")[0]?.a).toEqual([{ query: "cat", offset: 24 }]);
    await answer(socket, "chat:gifSearch", {
      ok: true,
      results: [
        {
          id: "1",
          title: "cat",
          url: "https://media2.giphy.com/a.gif",
          width: 100,
          height: 80,
          preview: "https://media2.giphy.com/p.gif",
        },
        {
          id: "2",
          title: "evil",
          url: "https://evil.example/a.gif",
          width: 100,
          height: 80,
          preview: "https://media2.giphy.com/p.gif",
        },
      ],
    });
    expect(await search).toMatchObject({ ok: true, results: [{ id: "1" }] });
    const none = store.gifSearch("x");
    await flush();
    await answer(socket, "chat:gifSearch", { ok: false, reason: "no-key" }, 1);
    expect(await none).toEqual({ ok: false, reason: "no-key" });
  });

  it("files:offerUpload offers a staged file to the open conversation", async () => {
    const { store, socket } = await opened();
    const p = store.offerUpload("a".repeat(32), true);
    await flush();
    expect(reqs(socket, "files:offerUpload")[0]?.a).toEqual([
      { conv: CONV, uploadId: "a".repeat(32), voice: true },
    ]);
    await answer(socket, "files:offerUpload", { xfers: ["x"] });
    expect(await p).toBe(true);
  });

  it("files:offerUpload carries the thread of a thread screen", async () => {
    const { store, socket } = await opened();
    const p = store.offerUpload("a".repeat(32), false, "m1");
    await flush();
    expect(reqs(socket, "files:offerUpload")[0]?.a).toEqual([
      { conv: CONV, uploadId: "a".repeat(32), thread: "m1" },
    ]);
    await answer(socket, "files:offerUpload", { xfers: ["x"] });
    expect(await p).toBe(true);
  });

  it("reads a clip's bytes in ranges and joins them", async () => {
    const { store, socket } = await opened();
    const p = store.media(XFER);
    await flush();
    const first = reqs(socket, "files:media")[0]?.a as { offset: number; length: number }[];
    expect(first[0]).toMatchObject({ xfer: XFER, offset: 0 });
    const b64 = (n: number) => btoa("\u0007".repeat(n));
    await answer(socket, "files:media", { mime: "audio/mp4", data: b64(300), size: 301 });
    await flush();
    const second = reqs(socket, "files:media")[1]?.a as { offset: number }[] | undefined;
    expect(second?.[0]?.offset).toBe(300);
    await answer(socket, "files:media", { mime: "audio/mp4", data: b64(1), size: 301 }, 1);
    const got = await p;
    expect(got?.mime).toBe("audio/mp4");
    expect(atob(got?.data ?? "").length).toBe(301);
  });

  it("shows who is typing in the open conversation, for a few seconds", async () => {
    const { store, socket } = await opened();
    seq += 1;
    socket.emit({
      kind: "message",
      text: encodeMessage({
        t: "psh",
        ch: "chat:typingUpdate",
        seq,
        p: { conv: CONV, from: "bob" },
      }),
    });
    await flush();
    expect(store.get().typing).toEqual(["bob"]);
    // Another conversation's typing, and mine, are ignored.
    seq += 1;
    socket.emit({
      kind: "message",
      text: encodeMessage({
        t: "psh",
        ch: "chat:typingUpdate",
        seq,
        p: { conv: "o".repeat(22), from: "carol" },
      }),
    });
    await flush();
    expect(store.get().typing).toEqual(["bob"]);
    store.close();
  });

  it("keeps thread typing apart from the main chat, and tells the laptop which thread", async () => {
    const { store, socket } = await opened();
    const typed = async (p: Record<string, unknown>) => {
      seq += 1;
      socket.emit({
        kind: "message",
        text: encodeMessage({ t: "psh", ch: "chat:typingUpdate", seq, p }),
      });
      await flush();
    };
    await typed({ conv: CONV, from: "bob", thread: "t".repeat(22) });
    expect(store.get().typing).toEqual([]);
    expect(store.get().threadTyping).toEqual({ ["t".repeat(22)]: ["bob"] });
    await typed({ conv: CONV, from: "carol" });
    expect(store.get().typing).toEqual(["carol"]);
    store.typing("t".repeat(22));
    store.typing();
    await flush();
    const sent = reqs(socket, "chat:typing").map((r) => r.a);
    expect(sent).toContainEqual([{ conv: CONV, thread: "t".repeat(22) }]);
    expect(sent).toContainEqual([{ conv: CONV }]);
    store.close();
    expect(store.get().threadTyping).toEqual({});
  });

  it("reads contacts' chosen statuses when the laptop lets the phone", async () => {
    const { store, socket } = await openLoaded();
    await answer(socket, "status:get", {
      mine: {},
      contacts: {
        bob: { status: "ooo", message: { emoji: "🏝", text: "Out until Sun" }, until: 9 },
      },
    });
    expect(store.get().statuses.bob).toEqual({
      status: "ooo",
      emoji: "🏝",
      text: "Out until Sun",
      until: 9,
    });
  });

  describe("threads", () => {
    it("does not fetch the Threads list until something asks for it", async () => {
      const { socket } = await openLoaded();
      await flush();
      expect(reqs(socket, "chat:threads")).toHaveLength(0);
    });

    const ROOT = "r".repeat(22);
    const THREAD = {
      conv: CONV,
      root: ROOT,
      from: "bob",
      at: 5,
      text: "first",
      mine: false,
      replies: 2,
      unread: 2,
      lastReplyAt: 9,
      last: { from: "bob", at: 9, text: "later" },
      repliers: ["bob"],
    };

    it("parses a root's unread replies and clears them when the thread is read", async () => {
      const env = createEnv();
      const store = createChatStore({ client: env.client });
      store.open();
      await flush();
      await answer(env.socket, "collab:status", { state: "signed-in", login: "me" });
      await answer(env.socket, "chat:list", [{ ...SUMMARY, unread: 3, threadUnread: 2 }]);
      void store.loadThreads();
      await flush();
      await answer(env.socket, "chat:threads", [THREAD]);
      store.select(CONV);
      await flush();
      await answer(env.socket, "chat:messages", [
        { ...MESSAGE, id: ROOT, replies: 2, threadUnread: 2 },
      ]);
      await answer(env.socket, "files:list", []);
      await answer(env.socket, "chat:markRead", null);
      expect(store.get().messages[0]?.threadUnread).toBe(2);
      const done = store.markThreadRead(CONV, ROOT);
      await flush();
      await answer(env.socket, "chat:markThreadRead", null);
      await done;
      expect(store.get().messages[0]?.threadUnread).toBe(0);
    });

    it("opening a thread asks for its root and replies too", async () => {
      const { store, socket } = await openLoaded();
      store.select(CONV, "r".repeat(22));
      await flush();
      expect(reqs(socket, "chat:messages")[0]?.a).toEqual([{ conv: CONV, thread: "r".repeat(22) }]);
    });

    it("loads the Threads list with the conversation list, and parses threadUnread", async () => {
      const env = createEnv();
      const store = createChatStore({ client: env.client });
      store.open();
      await flush();
      await answer(env.socket, "collab:status", { state: "signed-in", login: "me" });
      await answer(env.socket, "chat:list", [{ ...SUMMARY, unread: 3, threadUnread: 2 }]);
      void store.loadThreads();
      await flush();
      await answer(env.socket, "chat:threads", [THREAD]);
      expect(store.get().conversations[0]?.threadUnread).toBe(2);
      expect(store.get().threads.map((t) => [t.root, t.unread, t.replies])).toEqual([[ROOT, 2, 2]]);
    });

    it("opening the conversation reads the main chat only and keeps the thread part", async () => {
      const env = createEnv();
      const store = createChatStore({ client: env.client });
      store.open();
      await flush();
      await answer(env.socket, "collab:status", { state: "signed-in", login: "me" });
      await answer(env.socket, "chat:list", [{ ...SUMMARY, unread: 3, threadUnread: 2 }]);
      store.select(CONV);
      await flush();
      await answer(env.socket, "chat:messages", [MESSAGE]);
      await answer(env.socket, "files:list", []);
      expect(reqs(env.socket, "chat:markRead")).toHaveLength(1);
      await answer(env.socket, "chat:markRead", null);
      expect(store.get().conversations[0]).toMatchObject({ unread: 2, threadUnread: 2 });
    });

    it("does not mark the conversation read when only thread replies are unread", async () => {
      const env = createEnv();
      const store = createChatStore({ client: env.client });
      store.open();
      await flush();
      await answer(env.socket, "collab:status", { state: "signed-in", login: "me" });
      await answer(env.socket, "chat:list", [{ ...SUMMARY, unread: 2, threadUnread: 2 }]);
      store.select(CONV);
      await flush();
      await answer(env.socket, "chat:messages", [MESSAGE]);
      await answer(env.socket, "files:list", []);
      expect(reqs(env.socket, "chat:markRead")).toHaveLength(0);
    });

    it("markThreadRead clears that thread and takes its replies off the totals", async () => {
      const env = createEnv();
      const store = createChatStore({ client: env.client });
      store.open();
      await flush();
      await answer(env.socket, "collab:status", { state: "signed-in", login: "me" });
      await answer(env.socket, "chat:list", [{ ...SUMMARY, unread: 3, threadUnread: 2 }]);
      void store.loadThreads();
      await flush();
      await answer(env.socket, "chat:threads", [THREAD]);
      const done = store.markThreadRead(CONV, ROOT);
      await flush();
      expect(reqs(env.socket, "chat:markThreadRead")[0]?.a).toEqual([{ conv: CONV, root: ROOT }]);
      await answer(env.socket, "chat:markThreadRead", null);
      await done;
      expect(store.get().threads[0]?.unread).toBe(0);
      expect(store.get().conversations[0]).toMatchObject({ unread: 1, threadUnread: 0 });
    });
  });
});

describe("shared tasks in messages", () => {
  const task = {
    taskId: "t1",
    conv: "c1",
    root: "m1",
    title: "Fix login",
    status: "doing",
    owner: "gaber",
    subtasks: { done: 1, total: 2 },
    waiting: "me",
    pending: 0,
    state: "active",
    unreachable: [],
    role: "mirror",
  };
  it("keeps a task card and a task line, and drops a malformed card", () => {
    const [card, line, bad, plain] =
      parseMessages([
        { ...MESSAGE, id: "a".repeat(22), task },
        { ...MESSAGE, id: "b".repeat(22), taskLine: { quiet: true, extra: 1 } },
        { ...MESSAGE, id: "c".repeat(22), task: { ...task, status: "weird" } },
        { ...MESSAGE, id: "d".repeat(22) },
      ]) ?? [];
    expect(card?.task?.title).toBe("Fix login");
    expect(card?.task?.waiting).toBe("me");
    expect(line?.taskLine).toEqual({ quiet: true });
    expect(bad?.task).toBeUndefined();
    expect(plain?.task).toBeUndefined();
    expect(plain?.taskLine).toBeUndefined();
  });
  it("a deleted message keeps no task", () => {
    const [m] = parseMessages([{ ...MESSAGE, deleted: true, text: "", task }]) ?? [];
    expect(m?.task).toBeUndefined();
  });
});
