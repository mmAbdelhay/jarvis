// The shared Inbox badge store against a real RpcClient over a fake transport.

import { encodeMessage, PROTOCOL_VERSION } from "@jarvis/wire";
import { describe, expect, it, vi } from "vitest";
import { createFakeClock } from "./clock";
import type { FakeSocket } from "./fake-transport";
import { createFakeTransport } from "./fake-transport";
import { createInboxStore, inboxStoreFor } from "./inbox-store";
import type { Credential, Endpoint } from "./rpc-client";
import { createRpcClient } from "./rpc-client";

const ENDPOINT: Endpoint = { host: "192.168.1.5", port: 4317, fingerprint: "a".repeat(64) };
const CREDENTIAL: Credential = { deviceId: "d".repeat(32), token: "T".repeat(43) };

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
    text: encodeMessage({
      t: "welcome",
      v: PROTOCOL_VERSION,
      capabilities: ["collab:update", "work:update", "coedit:update", "call:event"],
    }),
  });
  return { client, socket };
}

const frames = (socket: FakeSocket) =>
  socket.sent.map((text) => JSON.parse(text) as { t: string; id?: number; ch?: string });
const reqs = (socket: FakeSocket, ch: string) =>
  frames(socket).filter((f) => f.t === "req" && f.ch === ch);

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}
async function answer(socket: FakeSocket, ch: string, value: unknown, nth = 0): Promise<void> {
  const req = reqs(socket, ch)[nth];
  if (!req) throw new Error(`no request for ${ch}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "res", id: req.id as number, v: value }),
  });
  await flush();
}
let seq = 0;
async function push(socket: FakeSocket, ch: string, payload: unknown): Promise<void> {
  seq += 1;
  socket.emit({ kind: "message", text: encodeMessage({ t: "psh", ch, seq, p: payload }) });
  await flush();
}

const CARD = {
  id: "c1",
  kind: "edit",
  login: "bob",
  projectName: "shared",
  state: "pending",
  at: 1,
  paths: ["README.md"],
};

describe("inboxStoreFor", () => {
  it("is one store per client and reads every source once", () => {
    const { client, socket } = createEnv();
    const store = inboxStoreFor(client);
    expect(inboxStoreFor(client)).toBe(store);
    const offA = store.subscribe(() => {});
    const offB = store.subscribe(() => {});
    for (const ch of ["collab:requests", "work:cards", "coedit:status", "call:status"]) {
      expect(reqs(socket, ch)).toHaveLength(1);
    }
    offA();
    offB();
  });

  it("counts across sources and follows pushes", async () => {
    const { client, socket } = createEnv();
    const store = inboxStoreFor(client);
    const off = store.subscribe(() => {});
    await answer(socket, "collab:requests", [
      { login: "sara", displayLogin: "sara", fp: "f", receivedAt: 1 },
    ]);
    await answer(socket, "work:cards", { cards: [CARD], shares: [], viewing: [] });
    await answer(socket, "coedit:status", {
      owned: [],
      joined: [],
      invitations: [
        {
          sid: "s1",
          owner: "alice",
          projectKey: "p",
          files: [],
          expiresAt: Date.now() + 3_600_000,
        },
      ],
    });
    await answer(socket, "call:status", {
      dnd: false,
      calls: [],
      history: [],
    });
    expect(store.get().count).toBe(3);
    await push(socket, "collab:update", { requests: [] });
    expect(store.get().count).toBe(2);
    await push(socket, "work:update", {
      cards: [{ ...CARD, state: "applied" }],
      shares: [],
      viewing: [],
    });
    expect(store.get().count).toBe(1);
    await push(socket, "call:event", { type: "ended", call: "x", reason: "missed" });
    expect(reqs(socket, "call:status")).toHaveLength(2);
    off();
  });

  it("adds unread Activity to the badge, follows its push and reads lines", async () => {
    const { client, socket } = createEnv();
    const store = inboxStoreFor(client);
    const off = store.subscribe(() => {});
    await answer(socket, "collab:activity", {
      entries: [
        { id: "a", at: 5, kind: "mention", title: "Omar mentioned you", body: "hi", read: false },
        { id: "b", at: 4, kind: "call", title: "Missed call", read: true },
        { id: "bad" },
      ],
      unread: 1,
    });
    expect(store.get().activity.map((e) => e.id)).toEqual(["a", "b"]);
    expect(store.get().activityUnread).toBe(1);
    expect(store.get().waiting).toBe(0);
    expect(store.get().count).toBe(1);
    await push(socket, "collab:activityUpdate", { unread: 4 });
    expect(store.get().count).toBe(4);
    expect(reqs(socket, "collab:activity")).toHaveLength(2);
    const done = store.readActivity("a");
    await answer(socket, "collab:activityRead", { unread: 3 });
    expect(await done).toBe(true);
    expect(store.get().activity[0]?.read).toBe(true);
    expect(store.get().activityUnread).toBe(0);
    const all = store.readAllActivity();
    await answer(socket, "collab:activityRead", { unread: 0 }, 1);
    expect(await all).toBe(true);
    expect(store.get().count).toBe(0);
    off();
  });

  it("an invitation drops out of the count when it expires", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let at = 1_000;
      const { client, socket } = createEnv();
      const store = createInboxStore({ client, now: () => at });
      const off = store.subscribe(() => {});
      await answer(socket, "coedit:status", {
        owned: [],
        joined: [],
        invitations: [
          { sid: "s1", owner: "alice", projectKey: "p", files: [], expiresAt: 2_000 },
          { sid: "s2", owner: "bob", projectKey: "p", files: [], expiresAt: 500 },
        ],
      });
      expect(store.get().count).toBe(1);
      at = 2_000;
      vi.advanceTimersByTime(1_001);
      expect(store.get().count).toBe(0);
      off();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("missed calls dismissed", () => {
  it("reads the dismissed list, dismisses one, and re-reads it on a history push", async () => {
    const { client, socket } = createEnv();
    const store = createInboxStore({ client });
    const off = store.subscribe(() => {});
    await answer(socket, "inbox:dismissedCalls", ["alice:c0"]);
    expect(store.get().dismissed).toEqual(["alice:c0"]);
    const done = store.dismissCall("alice:c1");
    await flush();
    expect(reqs(socket, "inbox:dismissCall")[0]).toMatchObject({ a: [{ key: "alice:c1" }] });
    await answer(socket, "inbox:dismissCall", ["alice:c0", "alice:c1"]);
    expect(await done).toBe(true);
    expect(store.get().dismissed).toEqual(["alice:c0", "alice:c1"]);
    await push(socket, "call:event", { type: "history" });
    expect(reqs(socket, "inbox:dismissedCalls")).toHaveLength(2);
    off();
  });
});
