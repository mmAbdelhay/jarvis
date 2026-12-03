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
    expect(reqs(socket, "chat:markRead")[0]?.a).toEqual([{ conv: CONV }]);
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
    expect(changed).not.toHaveProperty("reactions");
    expect(rich?.text).toBe("**bold**");
    const [att] =
      parseMessages([
        { ...MESSAGE, text: `📎 voice-message-20261203-140000.webm [att:${"d".repeat(64)}]` },
      ]) ?? [];
    expect(att?.text).toBe("📎 voice-message-20261203-140000.webm");
  });

  it("receipts count everyone else in the conversation", () => {
    const mine = { ...MESSAGE, mine: true, from: "me" };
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
