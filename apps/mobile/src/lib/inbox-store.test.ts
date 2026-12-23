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
      capabilities: [
        "collab:update",
        "work:update",
        "coedit:update",
        "call:event",
        "fixroom:update",
      ],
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

  it("counts only the Activity nothing else counts: no double count with chat unread or requests", async () => {
    const { client, socket } = createEnv();
    const store = inboxStoreFor(client);
    const off = store.subscribe(() => {});
    await answer(socket, "collab:requests", [
      { login: "sara", displayLogin: "sara", fp: "f", receivedAt: 1 },
    ]);
    // Four unread lines: a message, a mention and the request's line are already counted
    // elsewhere (chat unread, `waiting`); only the PR turn and the missed call add.
    await answer(socket, "collab:activity", {
      entries: [{ id: "a", at: 5, kind: "pr", title: "Your turn", read: false }],
      unread: 4,
      extra: 2,
    });
    expect(store.get().activityUnread).toBe(4);
    expect(store.get().waiting).toBe(1);
    // The Inbox badge: one pending request plus its line gives 1, plus the 2 that only Activity has.
    expect(store.get().count).toBe(3);
    // The list itself is not read for the badge: one `limit: 1` call.
    expect(reqs(socket, "collab:activity")).toHaveLength(1);
    expect(
      (frames(socket).find((f) => f.ch === "collab:activity") as unknown as { a: unknown }).a,
    ).toEqual([{ limit: 1 }]);
    off();
  });

  it("follows the Activity push, pages, and reads a thread's lines", async () => {
    const { client, socket } = createEnv();
    const store = inboxStoreFor(client);
    const off = store.subscribe(() => {});
    await answer(socket, "collab:activity", { entries: [], unread: 0, extra: 0 });
    await push(socket, "collab:activityUpdate", { unread: 4, extra: 1 });
    expect(store.get()).toMatchObject({ activityUnread: 4, activityExtra: 1, activityTick: 1 });
    expect(store.get().count).toBe(1);
    expect(reqs(socket, "collab:activity")).toHaveLength(1);
    const page = store.fetchActivity({ filter: "pr", limit: 50, before: "x" });
    await answer(
      socket,
      "collab:activity",
      {
        entries: [{ id: "a", at: 5, kind: "pr", title: "t", read: false }],
        unread: 3,
        extra: 1,
      },
      1,
    );
    expect((await page)?.entries.map((e) => e.id)).toEqual(["a"]);
    const done = store.readActivityThread("c1", "r1");
    await answer(socket, "collab:activityRead", { unread: 2 });
    expect(await done).toBe(true);
    const all = store.readAllActivity();
    await answer(socket, "collab:activityRead", { unread: 0 }, 1);
    expect(await all).toBe(true);
    expect(store.get()).toMatchObject({ activityUnread: 0, count: 0 });
    off();
  });

  it("an older laptop without the Activity log is marked unsupported", async () => {
    const { client, socket } = createEnv();
    const store = inboxStoreFor(client);
    const off = store.subscribe(() => {});
    const req = reqs(socket, "collab:activity")[0];
    socket.emit({
      kind: "message",
      text: encodeMessage({
        t: "err",
        id: req?.id as number,
        code: "internal",
        text: "unknown channel",
        language: "en",
      }),
    });
    await flush();
    expect(store.get().activitySupported).toBe(false);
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

describe("fix-room pushes", () => {
  const PID = "P".repeat(22);
  const req = {
    id: PID,
    team: "j-0123456789ab",
    agent: "bob-agent",
    branch: "fix/x",
    head: "abcdef1234",
    commits: 2,
    tasks: [3],
    at: 7,
    sessionId: "s",
    text: "pushed abcdef1",
  };

  it("push item appears from pending and leaves after update", async () => {
    const { client, socket } = createEnv();
    const store = createInboxStore({ client });
    const off = store.subscribe(() => {});
    await answer(socket, "fixroom:pending", [req, { id: "bad" }]);
    expect(store.get().pushes.map((p) => p.id)).toEqual([PID]);
    expect(store.get().count).toBe(1);
    await push(socket, "fixroom:update", { pending: [] });
    expect(store.get().pushes).toEqual([]);
    expect(store.get().count).toBe(0);
    await push(socket, "fixroom:update", { pending: [req], connect: { sessionId: "s" } });
    expect(store.get().pushes).toHaveLength(1);
    // A payload that is not a pending list changes nothing.
    await push(socket, "fixroom:update", { nope: 1 });
    expect(store.get().pushes).toHaveLength(1);
    off();
  });

  it("decide calls fixroom:decidePush with id and push; the item stays until update", async () => {
    const { client, socket } = createEnv();
    const store = createInboxStore({ client });
    const off = store.subscribe(() => {});
    await answer(socket, "fixroom:pending", [req]);
    const done = store.decidePush(PID, true);
    await flush();
    expect(reqs(socket, "fixroom:decidePush")[0]).toMatchObject({ a: [{ id: PID, push: true }] });
    expect(store.get().pushResults[PID]).toBe("busy");
    await answer(socket, "fixroom:decidePush", { ok: true });
    expect(await done).toBe("pushed");
    expect(store.get().pushes).toHaveLength(1);
    await push(socket, "fixroom:update", { pending: [] });
    expect(store.get().pushes).toEqual([]);
    expect(store.get().pushResults[PID]).toBe("pushed");
    const no = store.decidePush(PID, false);
    await flush();
    await answer(socket, "fixroom:decidePush", { error: "unknown" }, 1);
    expect(await no).toBe("unknown");
    off();
  });

  it("keeps the commit of a decided request after it leaves the list", async () => {
    const { client, socket } = createEnv();
    const store = createInboxStore({ client });
    const off = store.subscribe(() => {});
    await answer(socket, "fixroom:pending", [req]);
    const done = store.decidePush(PID, true);
    await flush();
    await answer(socket, "fixroom:decidePush", { ok: true });
    await done;
    await push(socket, "fixroom:update", { pending: [] });
    expect(store.get().pushHeads[PID]).toBe("abcdef1234");
    off();
  });
});
