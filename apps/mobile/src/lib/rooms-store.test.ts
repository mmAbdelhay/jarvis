// Tests for the Rooms store against a real RpcClient driven through a fake transport — same
// infrastructure as collab-store.test.ts.

import { PROTOCOL_VERSION, encodeMessage } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { createFakeClock } from "./clock";
import type { FakeSocket } from "./fake-transport";
import { createFakeTransport } from "./fake-transport";
import { t } from "./i18n";
import type { Credential, Endpoint } from "./rpc-client";
import { createRpcClient } from "./rpc-client";
import {
  createRoomsStore,
  displayName,
  fixSelection,
  parsePeople,
  parseMessagesResult,
  parseRoomsUpdate,
  parseTasksResult,
  POLL_MS,
  type Selected,
} from "./rooms-store";

const ENDPOINT: Endpoint = { host: "192.168.1.5", port: 4317, fingerprint: "a".repeat(64) };
const CREDENTIAL: Credential = { deviceId: "d".repeat(32), token: "T".repeat(43) };
const ROOM = "a".repeat(32);

function createEnv() {
  const transport = createFakeTransport();
  const clock = createFakeClock();
  const client = createRpcClient({
    transport,
    lockedAtWelcome: false,
    clock,
    random: () => 0.5,
    client: "jarvis-mobile-test",
    log: () => {},
  });
  client.connect(ENDPOINT, CREDENTIAL);
  const socket = transport.sockets[transport.sockets.length - 1] as FakeSocket;
  socket.emit({ kind: "open" });
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "welcome", v: PROTOCOL_VERSION, capabilities: ["rooms:update"] }),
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
  if (!req) throw new Error(`no request for ${ch}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "res", id: req.id as number, v: value }),
  });
  await flush();
}

async function fail(socket: FakeSocket, ch: string, text: string, nth = 0): Promise<void> {
  const req = reqs(socket, ch)[nth];
  if (!req) throw new Error(`no request for ${ch}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({
      t: "err",
      id: req.id as number,
      code: "internal",
      text,
      language: "en",
    } as never),
  });
  await flush();
}

let seq = 0;
async function push(socket: FakeSocket, payload: unknown): Promise<void> {
  seq += 1;
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "psh", ch: "rooms:update", seq, p: payload }),
  });
  await flush();
}

function timers() {
  const fns: (() => void)[] = [];
  let cleared = 0;
  return {
    fns,
    cleared: () => cleared,
    setInterval: (fn: () => void) => {
      fns.push(fn);
      return fns.length;
    },
    clearInterval: () => {
      cleared += 1;
    },
  };
}

const LIST = {
  rooms: [
    {
      project: "jarvis",
      key: "github.com/me/jarvis",
      hosted: {
        team: "t",
        members: ["host.user", "me-agent"],
        rooms: [
          {
            id: ROOM,
            opened: "2025-01-01T00:00:00Z",
            closed: null,
            lastActivity: "2025-01-01T00:00:00Z",
            lastSeq: 3,
            title: "Design\u202E review",
          },
        ],
      },
      remote: [
        {
          host: "gaber",
          team: "t2",
          status: "host-offline",
          restartAgents: true,
          me: "me-user",
          rooms: [
            {
              id: "b".repeat(32),
              title: "Theirs",
              lastActivity: "2025-01-01T00:00:00Z",
              lastSeq: 1,
              closed: false,
            },
          ],
        },
      ],
    },
  ],
};

const SEL: Selected = {
  projectKey: "github.com/me/jarvis",
  host: "gaber",
  roomId: "b".repeat(32),
  title: "Theirs",
};

function messages(list: { seq: number; from: string; text: string }[], extra = {}) {
  return {
    messages: list.map((m) => ({ ...m, at: 1 })),
    stale: false,
    status: "ready",
    ...extra,
  };
}

async function openLoaded() {
  const env = createEnv();
  const t2 = timers();
  const store = createRoomsStore({ client: env.client, ...t2 });
  store.open();
  await flush();
  await answer(env.socket, "rooms:list", LIST);
  return { ...env, store, t2 };
}

describe("rooms-store", () => {
  it("loads the list and cleans titles", async () => {
    const { store } = await openLoaded();
    const s = store.get();
    expect(s.phase).toBe("ready");
    expect(s.rooms[0]?.hosted?.rooms[0]?.title).toBe("Design review");
    expect(s.rooms[0]?.hosted?.members).toBe(2);
    expect(s.rooms[0]?.remote[0]).toMatchObject({
      host: "gaber",
      status: "host-offline",
      me: "me-user",
    });
  });

  it("a rooms:update push replaces the list; a malformed one is ignored", async () => {
    const { store, socket } = await openLoaded();
    await push(socket, { rooms: [] });
    expect(store.get().rooms).toEqual([]);
    await push(socket, { rooms: [{ project: 1 }] });
    expect(store.get().rooms).toEqual([]);
    await push(socket, LIST);
    expect(store.get().rooms).toHaveLength(1);
  });

  it("a failed list shows the unavailable state", async () => {
    const env = createEnv();
    const store = createRoomsStore({ client: env.client, ...timers() });
    store.open();
    await flush();
    await fail(env.socket, "rooms:list", "rooms are off");
    expect(store.get()).toMatchObject({ unavailable: true, error: "rooms.err.list" });
  });

  it("reads a closed fix room's kept-copy note, and ignores a bad one", () => {
    const base = { messages: [], people: [], stale: false, status: "ready" };
    expect(parseMessagesResult({ ...base, asOf: 1700000000000 })).toMatchObject({
      asOf: 1700000000000,
    });
    expect(parseMessagesResult({ ...base, notKept: true })).toMatchObject({ notKept: true });
    // A round-0 copy has no time, but the room is still closed: keyed on the flag, not asOf.
    expect(parseMessagesResult({ ...base, asOf: 0, closed: true })).toEqual({
      ...base,
      closed: true,
    });
    const plain = parseMessagesResult({ ...base, asOf: "soon", notKept: "yes" });
    expect(plain).toEqual({ messages: [], people: [], stale: false, status: "ready" });
  });

  it("keeps a fix room's human mark on a task and drops anything else untrusted", () => {
    const out = parseTasksResult({
      tasks: [
        { number: 1, status: "open", blocked: false, title: "ask", human: true },
        { number: 2, status: "confirmed", blocked: false, title: "fixed", human: "yes" },
      ],
      people: [],
    });
    expect(out?.tasks.map((t) => t.human)).toEqual([true, undefined]);
  });

  it("select loads messages and tasks; the poll asks only for newer messages, a push for tasks", async () => {
    const { store, socket, t2 } = await openLoaded();
    store.select(SEL);
    await flush();
    expect(reqs(socket, "rooms:messages")[0]?.a).toEqual([
      { projectKey: SEL.projectKey, host: "gaber", roomId: SEL.roomId },
    ]);
    await answer(socket, "rooms:messages", messages([{ seq: 1, from: "gaber-user", text: "hi" }]));
    await answer(socket, "rooms:tasks", {
      tasks: [{ number: 1, status: "open", blocked: false, title: "Do it" }],
      stale: false,
      status: "ready",
    });
    expect(store.get().messages).toHaveLength(1);
    expect(store.get().tasks).toHaveLength(1);

    t2.fns[0]?.();
    await flush();
    expect(reqs(socket, "rooms:messages")[1]?.a).toEqual([
      { projectKey: SEL.projectKey, host: "gaber", roomId: SEL.roomId, since: 1 },
    ]);
    await answer(socket, "rooms:messages", messages([{ seq: 2, from: "me-user", text: "yo" }]), 1);
    expect(store.get().messages.map((m) => m.seq)).toEqual([1, 2]);
    expect(reqs(socket, "rooms:tasks")).toHaveLength(1);
    await push(socket, LIST);
    expect(reqs(socket, "rooms:tasks")).toHaveLength(2);
    await answer(socket, "rooms:tasks", { tasks: [], stale: false, status: "ready" }, 1);
    expect(store.get().tasks).toEqual([]);
  });

  it("keeps a draft per room and clears only the posted room's draft", async () => {
    const { store, socket } = await openLoaded();
    const other: Selected = { ...SEL, roomId: "c".repeat(32) };
    store.select(SEL);
    store.setDraft("for gaber");
    store.select(other);
    expect(store.get().draft).toBe("");
    store.setDraft("for other");
    store.select(SEL);
    expect(store.get().draft).toBe("for gaber");
    await flush();
    const p = store.post("for gaber");
    await flush();
    await answer(socket, "rooms:post", { seq: 1 });
    const reads = reqs(socket, "rooms:messages").length;
    await answer(socket, "rooms:messages", messages([]), reads - 1);
    expect(await p).toBe(true);
    expect(store.get().draft).toBe("");
    store.select(other);
    expect(store.get().draft).toBe("for other");
  });

  it("offline and not-allowed states come from the read", async () => {
    const { store, socket } = await openLoaded();
    store.select(SEL);
    await flush();
    await answer(socket, "rooms:messages", messages([], { stale: true, status: "not-allowed" }));
    await answer(socket, "rooms:tasks", { tasks: [], stale: true, status: "not-allowed" });
    expect(store.get()).toMatchObject({ stale: true, status: "not-allowed" });
  });

  it("post sends rooms:post and refreshes; failure keeps an inline error with the laptop's reason", async () => {
    const { store, socket } = await openLoaded();
    store.select(SEL);
    await flush();
    await answer(socket, "rooms:messages", messages([]));
    await answer(socket, "rooms:tasks", { tasks: [], stale: false, status: "ready" });

    const p = store.post("hello");
    await flush();
    expect(store.get().posting).toBe(true);
    expect(reqs(socket, "rooms:post")[0]?.a).toEqual([
      { projectKey: SEL.projectKey, host: "gaber", roomId: SEL.roomId, text: "hello" },
    ]);
    await fail(socket, "rooms:post", "The host is offline: the message was not sent");
    expect(await p).toBe(false);
    expect(store.get()).toMatchObject({
      posting: false,
      postError: "rooms.err.post",
      postDetail: "The host is offline: the message was not sent",
    });

    const p2 = store.post("again");
    await flush();
    await answer(socket, "rooms:post", { seq: 1 }, 1);
    await answer(
      socket,
      "rooms:messages",
      messages([{ seq: 1, from: "me-user", text: "again" }]),
      1,
    );
    expect(await p2).toBe(true);
    expect(store.get().postError).toBeUndefined();
    expect(store.get().messages).toHaveLength(1);
  });

  it("a host-offline room is read-only: post sends nothing", async () => {
    const { store, socket } = await openLoaded();
    store.select(SEL);
    await flush();
    await answer(socket, "rooms:messages", messages([], { stale: true, status: "host-offline" }));
    await answer(socket, "rooms:tasks", { tasks: [], stale: true, status: "host-offline" });
    store.setDraft("hello");
    expect(await store.post("hello")).toBe(false);
    expect(reqs(socket, "rooms:post")).toHaveLength(0);
    expect(store.get()).toMatchObject({ posting: false, draft: "hello" });
  });

  it("a too-long post is refused locally", async () => {
    const { store, socket } = await openLoaded();
    store.select(SEL);
    expect(await store.post("x".repeat(8001))).toBe(false);
    expect(store.get().postError).toBe("rooms.err.tooLong");
    expect(reqs(socket, "rooms:post")).toHaveLength(0);
  });

  it("background stops the poll and the push; foreground resumes", async () => {
    const env = createEnv();
    const t2 = timers();
    let handler: ((next: string) => void) | undefined;
    const appState = {
      addEventListener: (_: "change", fn: (next: string) => void) => {
        handler = fn;
        return { remove: () => {} };
      },
    };
    const store = createRoomsStore({ client: env.client, appState, ...t2 });
    store.open();
    await flush();
    await answer(env.socket, "rooms:list", LIST);
    handler?.("background");
    expect(t2.cleared()).toBe(1);
    await push(env.socket, { rooms: [] });
    expect(store.get().rooms).toHaveLength(1);
    handler?.("active");
    await flush();
    expect(t2.fns).toHaveLength(2);
    expect(reqs(env.socket, "rooms:list")).toHaveLength(2);
  });

  it("close() ignores later pushes and stops the poll", async () => {
    const { store, socket, t2 } = await openLoaded();
    store.close();
    expect(t2.cleared()).toBe(1);
    await push(socket, { rooms: [] });
    expect(store.get().rooms).toHaveLength(1);
  });

  it("the store has no create, join or leave (R-A2-2)", () => {
    const store = createRoomsStore({ client: createEnv().client, ...timers() }) as Record<
      string,
      unknown
    >;
    expect(store.create).toBeUndefined();
    expect(store.join).toBeUndefined();
    expect(store.leave).toBeUndefined();
    expect(POLL_MS).toBe(5000);
  });
});

describe("rooms parsing", () => {
  it("rejects a bad room id and drops controls from message text", () => {
    expect(
      parseRoomsUpdate({
        rooms: [
          {
            project: "p",
            key: "k",
            remote: [{ host: "x", status: "ready", rooms: [{ id: "nope", lastSeq: 1 }] }],
          },
        ],
      }),
    ).toBeUndefined();
    expect(
      parseRoomsUpdate({
        rooms: [{ project: "p", key: "k", remote: [{ host: "x", status: "weird" }] }],
      }),
    ).toBeUndefined();
    const parsed = parseMessagesResult(
      messages([{ seq: 1, from: "a\u200Fb", text: "x\u0007y\nz\u2066" }]),
    );
    expect(parsed?.messages[0]).toMatchObject({ from: "ab", text: "xy\nz" });
  });

  it("displayName mirrors the desktop rule: people come from the laptop, never a suffix", () => {
    const me = t("en", "rooms.me");
    const people = [
      { name: "sara-user", login: "Sara", kind: "user" as const },
      { name: "sara-agent-1a2b3c", login: "Sara", kind: "agent" as const },
    ];
    const agent = t("ar", "rooms.agent");
    expect(displayName("host.user", undefined, undefined, me)).toBe("me");
    expect(displayName("host.user", "gaber", "me-user", me)).toBe("@gaber");
    expect(displayName("host.claude", "gaber", "me-user", me)).toBe("@gaber's agent");
    expect(
      displayName("host.claude", "gaber", "me-user", me, people, agent, (login) =>
        t("ar", "rooms.hostAgent", { login }),
      ),
    ).toBe(t("ar", "rooms.hostAgent", { login: "gaber" }));
    expect(displayName("host.claude", undefined, undefined, me)).toBe("host.claude");
    expect(displayName("me-user", "gaber", "me-user", me)).toBe("me");
    expect(displayName("sara-user", "gaber", "me-user", me, people)).toBe("@Sara");
    expect(displayName("sara-agent-1a2b3c", "gaber", "me-user", me, people, agent)).toBe(
      `@Sara (${agent})`,
    );
    expect(displayName("evil-user", "gaber", "me-user", me, people)).toBe("evil-user");
    expect(displayName("partyline", undefined, undefined, me)).toBe("partyline");
  });

  it("people are validated strictly; absent means none", () => {
    expect(parsePeople(undefined)).toEqual([]);
    expect(parsePeople([{ name: "a-user", login: "A", kind: "user" }])).toHaveLength(1);
    expect(parsePeople([{ name: "a-user", login: "A b", kind: "user" }])).toBeUndefined();
    expect(parsePeople([{ name: "A-user", login: "A", kind: "user" }])).toBeUndefined();
    expect(parsePeople([{ name: "a-user", login: "A", kind: "admin" }])).toBeUndefined();
    expect(parsePeople(Array(101).fill({ name: "a", login: "a", kind: "user" }))).toBeUndefined();
    expect(parseMessagesResult({ ...messages([]), people: "x" })).toBeUndefined();
  });

  it("the banners are the plan's fixed copy in en and ar", () => {
    expect(t("en", "rooms.banner.offline")).toBe("Host offline — showing saved history");
    expect(t("en", "rooms.banner.notAllowed", { host: "gaber" })).toBe(
      "You no longer have access to @gaber's rooms for this project",
    );
    expect(t("ar", "rooms.banner.notAllowed", { host: "gaber" })).toContain("\u2066@gaber\u2069");
  });
});

describe("fix rooms", () => {
  it("rooms-store reads a fix room by team", async () => {
    const { store, socket } = await openLoaded();
    const sel = fixSelection("j-0123456789ab", "Fix room");
    expect(sel).toBeDefined();
    store.select(sel);
    await flush();
    expect(reqs(socket, "rooms:messages")[0]?.a).toEqual([{ fix: "j-0123456789ab" }]);
    expect(reqs(socket, "rooms:tasks")[0]?.a).toEqual([{ fix: "j-0123456789ab" }]);
    await answer(socket, "rooms:messages", messages([{ seq: 1, from: "gaber-user", text: "hi" }]));
    expect(store.get().messages.map((m) => m.text)).toEqual(["hi"]);
    const done = store.post("looks good");
    await flush();
    expect(reqs(socket, "rooms:post")[0]?.a).toEqual([
      { fix: "j-0123456789ab", text: "looks good" },
    ]);
    await answer(socket, "rooms:post", { seq: 2 });
    await answer(
      socket,
      "rooms:messages",
      messages([{ seq: 2, from: "me-user", text: "looks good" }]),
      1,
    );
    expect(await done).toBe(true);
  });

  it("reads the room's own title, state and members, and refuses a malformed one", () => {
    const base = { messages: [], people: [], stale: false, status: "ready" };
    const fix = {
      title: "Fix · you/fixroom-sim#9",
      state: "open",
      host: "you",
      members: ["you", "sim-gaber"],
      hosted: true,
      total: 3,
    };
    expect(parseMessagesResult({ ...base, fix })).toMatchObject({ fix });
    expect(parseMessagesResult({ ...base, fix: { ...fix, state: "weird" } })?.fix).toBeUndefined();
    // One odd login or an empty host is skipped; the title and live state survive.
    expect(
      parseMessagesResult({ ...base, fix: { ...fix, members: ["a b", "ok"], host: "" } })?.fix,
    ).toMatchObject({ title: fix.title, state: "open", host: "", members: ["ok"] });
    expect(parseMessagesResult({ ...base, fix: "x" })?.fix).toBeUndefined();
  });

  it("keeps the fix room's meta in state and clears it when another room opens", async () => {
    const { store, socket } = await openLoaded();
    store.select(fixSelection("j-0123456789ab", "Fix room"));
    await flush();
    const fix = {
      title: "Fix · you/r#9",
      state: "closed",
      host: "you",
      members: ["you"],
      hosted: true,
      total: 1,
    };
    await answer(socket, "rooms:messages", { ...messages([]), fix });
    expect(store.get().fix).toEqual(fix);
    store.select(undefined);
    expect(store.get().fix).toBeUndefined();
  });

  it("only a well-formed team names a fix room", () => {
    expect(fixSelection(undefined, "x")).toBeUndefined();
    expect(fixSelection("../etc", "x")).toBeUndefined();
    expect(fixSelection("j-0123456789AB", "x")).toBeUndefined();
  });
});
