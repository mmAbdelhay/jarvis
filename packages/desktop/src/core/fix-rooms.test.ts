import {
  type Contact,
  formatRoomMarker,
  parseRoomMarker,
  prTrackLine,
  type Role,
  type RoomMarker,
} from "@jarvis/core";
import { type CollabStore, createSqliteCollabStore } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFixRoomsService,
  diffTasks,
  type FixRoomAlert,
  type FixRoomsService,
} from "./fix-rooms.js";
import { createFixRoomApi } from "./fix-room-api.js";
import type { RoomTask } from "./rooms-api.js";
import { fixTeamName } from "./rooms-host.js";

const KEY = "github.com/acme/api";
const CONV = "conv".padEnd(22, "x");
const ROOT = "root".padEnd(22, "x");
const ROOM_ID = "ab".repeat(16);

const contact = (login: string, role?: Role, over: Partial<Contact> = {}): Contact => ({
  login,
  displayLogin: login,
  fp: "SHA256:abc",
  mbox: `${login}`.padEnd(32, "0"),
  state: "active",
  roles: role === undefined ? {} : { [KEY]: role },
  addedAt: 1,
  ...over,
});

/** "me" tracked this repository's PR first (so a changed repo keeps the host's right to open). */
const trackedFirst = (store: CollabStore, repo: string): void => {
  store.putChatMessage({
    conv: CONV,
    id: "trk2".padEnd(22, "x"),
    sender: "me",
    at: 1,
    text: prTrackLine({ repo, number: 7 }),
    sig: "s",
    receivedAt: 1,
    thread: ROOT,
  });
};

function harness(opts: { postEvents?: boolean; hasPostEvents?: boolean } = {}) {
  const store: CollabStore = createSqliteCollabStore(":memory:");
  const sent: { text: string; thread: string }[] = [];
  const denied: string[] = [];
  const closed: string[] = [];
  const listeners = new Set<(login: string, team: string) => void>();
  let at = 10;
  let closeFails = false;
  let sendFails = false;
  let board: RoomTask[] = [];
  /** The board's structured waits: the numbers some task waits for. */
  let waits: number[] = [];
  let boardFails = false;
  const postListeners = new Set<(team: string, roomId: string) => void>();
  const tasksCalls: unknown[][] = [];
  const pushes: string[] = [];
  let membersFail = false;
  const dropped: string[] = [];
  store.putConversation({
    id: CONV,
    kind: "group",
    members: ["me", "gaber", "sara", "omar", "lina"],
    creator: "me",
    createdAt: 1,
    readSeq: 0,
  });
  const put = (sender: string, text: string, thread?: string): void => {
    at += 1;
    store.putChatMessage({
      conv: CONV,
      id: `m${at}`.padEnd(22, "x"),
      sender,
      at,
      text,
      sig: "s",
      receivedAt: at,
      ...(thread === undefined ? {} : { thread }),
    });
  };
  put("gaber", "https://github.com/acme/api/pull/7");
  store.putChatMessage({
    conv: CONV,
    id: ROOT,
    sender: "gaber",
    at: 1,
    text: "https://github.com/acme/api/pull/7",
    sig: "s",
    receivedAt: 1,
  });
  store.putPrThread({
    conv: CONV,
    root: ROOT,
    repo: "acme/api",
    number: 7,
    title: "T",
    mode: "tracking",
    offeredBy: "",
    gh: JSON.stringify({
      state: "OPEN",
      isDraft: false,
      title: "T",
      author: "gaber",
      reviews: [],
      reviewRequests: ["sara", "stranger"],
      commits: [],
    }),
    ghState: "ok",
    checkedAt: 1,
    status: "waiting-review",
    turn: "me",
    round: 1,
    author: "gaber",
    manual: "",
    events: "[]",
  });
  // "me" tracked the PR first: the host's right to open a room.
  store.putChatMessage({
    conv: CONV,
    id: "trk".padEnd(22, "x"),
    sender: "me",
    at: 2,
    text: prTrackLine({ repo: "acme/api", number: 7 }),
    sig: "s",
    receivedAt: 2,
    thread: ROOT,
  });
  put("omar", "looks off", ROOT);
  for (const [l, r] of [
    ["gaber", "agent-chat"],
    ["sara", "chat"],
    ["omar", "live-edit"],
    ["lina", "agent-chat"],
  ] as const) {
    store.upsertContact(contact(l, r));
  }
  const rooms = {
    async ensureFixTeam(i: { projectKey: string; ref: { repo: string; number: number } }) {
      return fixTeamName(i.projectKey, i.ref);
    },
    async fixUser() {
      return "tok";
    },
    async fixViewer() {
      return "view-tok";
    },
    async fixTaskWaits() {
      return waits;
    },
    port: () => 4321,
    async dropFixTeam(team: string) {
      dropped.push(team);
      store.deleteFixRoom(team);
    },
    async setFixMembers(team: string, logins: string[]) {
      if (membersFail) throw new Error("boom");
      const dropped = store.fixRoomMembers(team).filter((l) => !logins.includes(l));
      store.setFixRoomMembers(team, logins);
      for (const l of dropped) for (const f of [...listeners]) f(l, team);
    },
    async closeFixRoom(team: string) {
      if (closeFails) throw new Error("no closeRoom");
      closed.push(team);
    },
    onFixRevoked(l: (login: string, team: string) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    ...(opts.postEvents === false
      ? {}
      : {
          hasPostEvents: () => opts.hasPostEvents ?? true,
          onFixPost(l: (team: string, roomId: string) => void) {
            postListeners.add(l);
            return () => postListeners.delete(l);
          },
        }),
  };
  const svc: FixRoomsService = createFixRoomsService({
    store,
    rooms,
    api: {
      createRoom: async () => ({ kind: "ok", value: ROOM_ID }),
      tasks: async (...args: unknown[]) => {
        tasksCalls.push(args);
        return boardFails ? { kind: "unreachable" } : { kind: "ok", value: board };
      },
    },
    self: () => "me",
    now: () => 99,
    send: async ({ text, thread }) => {
      if (sendFails) throw new Error("offline");
      sent.push({ text, thread });
    },
    projectKeyOf: async (repo) => (repo === "acme/api" ? KEY : undefined),
    push: ({ conv }) => pushes.push(conv),
    notifyFixDenied: (mbox, team, reason) => denied.push(`${mbox.slice(0, 5)}:${team}:${reason}`),
  });
  return {
    store,
    svc,
    sent,
    denied,
    closed,
    listeners,
    rooms,
    setCloseFails: (v: boolean) => {
      closeFails = v;
    },
    dropped,
    setMembersFail: (v: boolean) => {
      membersFail = v;
    },
    setSendFails: (v: boolean) => {
      sendFails = v;
    },
    setBoard: (v: RoomTask[]) => {
      board = v;
    },
    setWaits: (v: number[]) => {
      waits = v;
    },
    setBoardFails: (v: boolean) => {
      boardFails = v;
    },
    post: (team: string) => {
      for (const l of [...postListeners]) l(team, ROOM_ID);
    },
    tasksCalls,
    pushes,
  };
}

const logins = (r: Awaited<ReturnType<FixRoomsService["openOptions"]>>): string[] =>
  "members" in r ? r.members.map((m) => m.login) : [];

describe("fix rooms, host side", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  it("openOptions defaults to author, requested reviewers who are contacts, and thread participants, minus self", async () => {
    const r = await h.svc.openOptions({ conv: CONV, root: ROOT });
    expect("members" in r && r.members.map((m) => [m.login, m.reason])).toEqual([
      ["gaber", "author"],
      ["sara", "reviewer"],
      ["omar", "in-thread"],
      ["lina", "added"],
    ]);
    expect(logins(r)).not.toContain("me");
    expect(logins(r)).not.toContain("stranger");
  });

  it("openOptions says we host as the first tracker unless our gh data names us the author", async () => {
    const r = await h.svc.openOptions({ conv: CONV, root: ROOT });
    expect("self" in r && r.self).toBe("first-tracker");
    const row = h.store.prThread(CONV, ROOT);
    if (row === undefined) throw new Error("no thread");
    h.store.putPrThread({ ...row, gh: JSON.stringify({ author: "Me" }) });
    const mine = await h.svc.openOptions({ conv: CONV, root: ROOT });
    expect("self" in mine && mine.self).toBe("author");
  });

  it("payload rule: openOptions, open, the view and the endpoint-free results carry no token or URL", async () => {
    const options = await h.svc.openOptions({ conv: CONV, root: ROOT });
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] });
    const view = h.svc.viewFor(CONV, ROOT);
    expect(view?.hosted).toBe(true);
    const json = JSON.stringify([options, out, view]);
    for (const needle of ["tok", "view-tok", "4321", "127.0.0.1", "http", "/Users/", "mcp"]) {
      expect(json, needle).not.toContain(needle);
    }
  });

  it("openOptions marks a contact below agent-chat needs-agent-chat and unchecked", async () => {
    const r = await h.svc.openOptions({ conv: CONV, root: ROOT });
    const m = "members" in r ? r.members : [];
    expect(m.find((x) => x.login === "sara")).toMatchObject({
      role: "needs-agent-chat",
      checked: false,
    });
    expect(m.find((x) => x.login === "gaber")).toMatchObject({ role: "ok", checked: true });
    expect(m.find((x) => x.login === "lina")).toMatchObject({ role: "ok", checked: false });
  });

  it("openOptions marks a contact who is not in the conversation not-in-chat", async () => {
    h.store.upsertContact(contact("zed", "agent-chat"));
    h.store.putChatMessage({
      conv: CONV,
      id: "zz".padEnd(22, "x"),
      sender: "zed",
      at: 50,
      text: "hi",
      sig: "s",
      receivedAt: 50,
      thread: ROOT,
    });
    const r = await h.svc.openOptions({ conv: CONV, root: ROOT });
    const zed = ("members" in r ? r.members : []).find((x) => x.login === "zed");
    expect(zed).toMatchObject({ role: "not-in-chat", checked: false });
  });

  it("openOptions answers not-tracked and no-project", async () => {
    expect(await h.svc.openOptions({ conv: CONV, root: "nope".padEnd(22, "x") })).toEqual({
      error: "not-tracked",
    });
    const pr = h.store.prThread(CONV, ROOT);
    if (pr) h.store.putPrThread({ ...pr, repo: "acme/other" });
    trackedFirst(h.store, "acme/other");
    expect(await h.svc.openOptions({ conv: CONV, root: ROOT })).toEqual({ error: "no-project" });
  });

  it("only the PR's author or its first tracker may open a room (not-host otherwise)", async () => {
    const as = (self: string) =>
      createFixRoomsService({
        store: h.store,
        rooms: h.rooms,
        api: {
          createRoom: async () => ({ kind: "ok", value: ROOM_ID }),
          tasks: async () => ({ kind: "ok", value: [] }),
        },
        self: () => self,
        now: () => 1,
        send: async () => undefined,
        projectKeyOf: async () => KEY,
        notifyFixDenied: () => {},
      });
    const lina = as("lina");
    expect(lina.canOpen(CONV, ROOT)).toBe(false);
    expect(await lina.openOptions({ conv: CONV, root: ROOT })).toEqual({ error: "not-host" });
    expect(await lina.open({ conv: CONV, root: ROOT, members: [] })).toEqual({ error: "not-host" });
    expect(h.sent).toHaveLength(0);
    // The author (our gh snapshot) and the first tracker may.
    expect(as("gaber").canOpen(CONV, ROOT)).toBe(true);
    expect(h.svc.canOpen(CONV, ROOT)).toBe(true);
  });

  it("open posts exactly one open marker naming self as host and the chosen members", async () => {
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber", "omar", "me"] });
    expect("team" in out).toBe(true);
    expect(h.sent).toHaveLength(1);
    const m = parseRoomMarker((h.sent[0] as { text: string }).text);
    expect(m).toMatchObject({
      kind: "open",
      host: "me",
      room: ROOM_ID,
      pr: "acme/api#7",
      members: ["gaber", "omar"],
    });
    expect(h.sent[0]?.thread).toBe(ROOT);
    const row = h.store.fixRoomFor(CONV, ROOT);
    expect(row).toMatchObject({ hosted: true, state: "open", author: "gaber", roomId: ROOM_ID });
    expect(h.store.fixRoomMembers(row?.team ?? "")).toEqual(["gaber", "omar"]);
  });

  it("open is refused when a member was downgraded after openOptions", async () => {
    await h.svc.openOptions({ conv: CONV, root: ROOT });
    h.store.upsertContact(contact("omar", "chat"));
    expect(await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber", "omar"] })).toEqual({
      error: "members-changed",
    });
    expect(h.sent).toHaveLength(0);
    expect(h.store.fixRoomFor(CONV, ROOT)).toBeUndefined();
  });

  it("a second open on the same thread gives exists, for options too when not the host", async () => {
    await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] });
    expect(await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] })).toEqual({
      error: "exists",
    });
    expect(h.sent).toHaveLength(1);
    // The host still gets the options, current members checked (F16).
    const r = await h.svc.openOptions({ conv: CONV, root: ROOT });
    const m = "members" in r ? r.members : [];
    expect(m.filter((x) => x.checked).map((x) => x.login)).toEqual(["gaber"]);
    const row = h.store.fixRoomFor(CONV, ROOT);
    if (row) h.store.putFixRoom({ ...row, hosted: false });
    expect(await h.svc.openOptions({ conv: CONV, root: ROOT })).toEqual({ error: "exists" });
  });

  it("open rolls back through the rooms host when the marker cannot be posted, and a retry works", async () => {
    h.setSendFails(true);
    expect(await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] })).toEqual({
      error: "open-failed",
    });
    expect(h.store.fixRoomFor(CONV, ROOT)).toBeUndefined();
    expect(h.dropped).toHaveLength(1);
    h.setSendFails(false);
    expect("team" in (await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] }))).toBe(true);
  });

  it("open rolls back when setFixMembers throws, and a retry is not exists", async () => {
    h.setMembersFail(true);
    expect(await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] })).toEqual({
      error: "open-failed",
    });
    expect(h.store.fixRoomFor(CONV, ROOT)).toBeUndefined();
    expect(h.dropped).toHaveLength(1);
    expect(h.sent).toHaveLength(0);
    h.setMembersFail(false);
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] });
    expect("team" in out).toBe(true);
    expect(h.store.fixRoomMembers("team" in out ? out.team : "")).toEqual(["gaber"]);
  });

  it("a long repository name keeps the title within ROOM_TITLE_MAX and open works", async () => {
    const repo = `${"o".repeat(39)}/${"r".repeat(100)}`;
    const pr = h.store.prThread(CONV, ROOT);
    if (pr) h.store.putPrThread({ ...pr, repo });
    trackedFirst(h.store, repo);
    const svc = createFixRoomsService({
      store: h.store,
      rooms: h.rooms,
      api: {
        createRoom: async () => ({ kind: "ok", value: ROOM_ID }),
        tasks: async () => ({ kind: "ok", value: [] }),
      },
      self: () => "me",
      now: () => 1,
      send: async ({ text }) => {
        h.sent.push({ text, thread: ROOT });
      },
      projectKeyOf: async () => KEY,
      notifyFixDenied: () => {},
    });
    const out = await svc.open({ conv: CONV, root: ROOT, members: [] });
    expect("team" in out).toBe(true);
    const title = svc.viewFor(CONV, ROOT)?.title ?? "";
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);
    const m = parseRoomMarker((h.sent[0] as { text: string }).text);
    expect(m).toMatchObject({ kind: "open" });
    expect(
      ((h.sent[0] as { text: string }).text.split("\n")[0] as string).length,
    ).toBeLessThanOrEqual(200);
  });

  it("setMembers leaves the ledger alone when setFixMembers throws", async () => {
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber", "omar"] });
    const team = "team" in out ? out.team : "";
    const before = h.store.fixRoom(team)?.members;
    h.setMembersFail(true);
    await expect(h.svc.setMembers({ team, members: ["gaber"] })).rejects.toThrow("boom");
    expect(h.store.fixRoom(team)?.members).toBe(before);
  });

  it("openOptions without a signed-in login throws instead of saying not-tracked", async () => {
    const svc = createFixRoomsService({
      store: h.store,
      rooms: h.rooms,
      api: {
        createRoom: async () => ({ kind: "ok", value: ROOM_ID }),
        tasks: async () => ({ kind: "ok", value: [] }),
      },
      self: () => undefined,
      now: () => 1,
      send: async () => {},
      projectKeyOf: async () => KEY,
      notifyFixDenied: () => {},
    });
    await expect(svc.openOptions({ conv: CONV, root: ROOT })).rejects.toThrow("Sign in");
  });

  it("setMembers re-checks added logins, posts one members marker and queues fix-denied", async () => {
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber", "omar"] });
    const team = "team" in out ? out.team : "";
    h.sent.length = 0;
    await expect(h.svc.setMembers({ team, members: ["gaber", "sara"] })).rejects.toThrow(
      "members-changed",
    );
    await h.svc.setMembers({ team, members: ["gaber", "lina"] });
    expect(h.sent).toHaveLength(1);
    expect(parseRoomMarker((h.sent[0] as { text: string }).text)).toMatchObject({
      kind: "members",
      members: ["gaber", "lina"],
      added: ["lina"],
      removed: ["omar"],
    });
    expect(h.denied).toEqual([`omar0:${team}:removed`]);
    expect(h.store.fixRoomMembers(team)).toEqual(["gaber", "lina"]);
  });

  it("merged closes the room and posts a quiet closed marker; the team row stays", async () => {
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] });
    const team = "team" in out ? out.team : "";
    h.sent.length = 0;
    h.svc.onPrStatus(CONV, ROOT, "merged");
    await new Promise((r) => setTimeout(r, 0));
    expect(h.closed).toEqual([team]);
    expect(h.store.fixRoom(team)?.state).toBe("closed");
    expect(h.sent.map((s) => parseRoomMarker(s.text))).toEqual([
      { kind: "closed", team, reason: "merged" },
    ]);
    h.svc.onPrStatus(CONV, ROOT, "closed");
    await new Promise((r) => setTimeout(r, 0));
    expect(h.sent).toHaveLength(1);
  });

  it("a close that the bundle cannot do still closes the room here", async () => {
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: [] });
    h.setCloseFails(true);
    h.svc.onPrStatus(CONV, ROOT, "closed");
    await new Promise((r) => setTimeout(r, 0));
    expect(h.store.fixRoom("team" in out ? out.team : "")?.state).toBe("closed");
  });

  it("an open PR does not close the room", async () => {
    await h.svc.open({ conv: CONV, root: ROOT, members: [] });
    h.svc.onPrStatus(CONV, ROOT, "waiting-review");
    expect(h.store.fixRoomFor(CONV, ROOT)?.state).toBe("open");
  });

  it("lowering a member below agent-chat drops them from every fix room of that project and queues fix-denied removed", async () => {
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber", "omar"] });
    const team = "team" in out ? out.team : "";
    h.sent.length = 0;
    h.store.upsertContact(contact("omar", "chat"));
    await h.svc.onRoleChanged("omar", KEY);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.store.fixRoomMembers(team)).toEqual(["gaber"]);
    expect(h.denied).toEqual([`omar0:${team}:removed`]);
    expect(h.sent).toHaveLength(1);
    expect(parseRoomMarker((h.sent[0] as { text: string }).text)).toMatchObject({
      kind: "members",
      removed: ["omar"],
    });
    // A later raise does not put them back.
    h.store.upsertContact(contact("omar", "live-edit"));
    await h.svc.onRoleChanged("omar", KEY);
    expect(h.store.fixRoomMembers(team)).toEqual(["gaber"]);
  });

  it("a revoke from the rooms host (role path) announces once; setMembers' own removal is not repeated", async () => {
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber", "omar"] });
    const team = "team" in out ? out.team : "";
    h.sent.length = 0;
    for (const l of h.listeners) l("omar", team);
    for (const l of h.listeners) l("omar", team);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.sent).toHaveLength(1);
    expect(h.denied).toHaveLength(1);
  });

  it("viewFor folds the room into a view", async () => {
    const out = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] });
    expect(h.svc.viewFor(CONV, ROOT)).toMatchObject({
      team: "team" in out ? out.team : "",
      title: "Fix · acme/api#7",
      host: "me",
      hosted: true,
      state: "open",
      members: ["gaber"],
      agents: [],
    });
    expect(h.svc.viewFor(CONV, "other".padEnd(22, "x"))).toBeUndefined();
  });
});

describe("fix rooms, fixEndpoint on the host", () => {
  it("is the local partyline URL with the viewer or own-person token, none for a closed or unknown room", async () => {
    const h = harness();
    const r = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] });
    const team = "team" in r ? r.team : "";
    expect(await h.svc.fixEndpoint(team, "view")).toEqual({
      url: "http://127.0.0.1:4321/mcp",
      bearer: "view-tok",
    });
    expect(await h.svc.fixEndpoint(team, "user")).toEqual({
      url: "http://127.0.0.1:4321/mcp",
      bearer: "tok",
    });
    expect(await h.svc.fixEndpoint("nope", "view")).toBeUndefined();
    h.svc.onPrStatus(CONV, ROOT, "merged");
    // A closed room keeps its history readable, and refuses anything posted as the person.
    expect(await h.svc.fixEndpoint(team, "view")).toEqual({
      url: "http://127.0.0.1:4321/mcp",
      bearer: "view-tok",
    });
    expect(await h.svc.fixEndpoint(team, "user")).toBeUndefined();
  });
});

describe("fix rooms, member side", () => {
  const HOST = "gaber";
  const TEAM = fixTeamName(KEY, { repo: "acme/api", number: 7 });
  const TOKEN = "f".repeat(64);
  const USER_TOKEN = "e".repeat(64);
  const join = { team: TEAM };

  function member(withProject = true, slowProxy?: { gate: Promise<void>; fail?: boolean }) {
    const store: CollabStore = createSqliteCollabStore(":memory:");
    store.upsertContact(contact(HOST, "agent-chat"));
    const requests: string[] = [];
    const proxies: string[] = [];
    const closedProxies: string[] = [];
    const disconnected: string[] = [];
    /** What the host's room holds, as a read through the proxy answers. */
    const room = {
      messages: [] as { seq: number; from: string; text: string; at: number }[],
      tasks: [] as RoomTask[],
    };
    const svc = createFixRoomsService({
      store,
      rooms: {
        onFixRevoked: () => () => undefined,
      } as never,
      api: {
        createRoom: async () => ({ kind: "ok", value: ROOM_ID }),
        tasks: async () => ({ kind: "ok", value: room.tasks }),
        read: async () => ({ kind: "ok", value: room.messages }),
      },
      self: () => "me",
      now: () => 50,
      send: async () => undefined,
      projectKeyOf: async () => (withProject ? KEY : undefined),
      notifyFixDenied: () => undefined,
      requestFixJoin: async (mbox, team) => {
        requests.push(`${mbox.slice(0, 5)}:${team}`);
      },
      member: {
        ensureProxy: async (h) => {
          proxies.push(h);
          if (slowProxy !== undefined) {
            await slowProxy.gate;
            if (slowProxy.fail) throw new Error("proxy down");
          }
          return { url: "http://127.0.0.1:1/mcp", port: 1 };
        },
        closeProxy: async (h) => {
          closedProxies.push(h);
        },
      },
      sessions: { disconnectAll: async (t) => void disconnected.push(t) },
    });
    const marker = {
      kind: "open" as const,
      team: TEAM,
      room: ROOM_ID,
      host: HOST,
      pr: "acme/api#7",
      members: ["me", "sara"],
      title: "Fix · acme/api#7",
    };
    const offer = () => svc.offer({ conv: CONV, root: ROOT, host: HOST, marker });
    const reply = (login = HOST) =>
      contact(login, "agent-chat") as Parameters<typeof svc.onFixReply>[0];
    const joined = {
      t: "fix-joined" as const,
      team: TEAM,
      members: [
        { name: "me-agent", token: TOKEN },
        { name: "me-user", token: USER_TOKEN },
      ],
    };
    return {
      room,
      store,
      svc,
      requests,
      proxies,
      closedProxies,
      disconnected,
      offer,
      reply,
      joined,
      marker,
    };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("an offer needs us in the members; it starts offered", async () => {
    const m = member();
    await m.svc.offer({
      conv: CONV,
      root: ROOT,
      host: HOST,
      marker: { ...m.marker, members: ["sara"] },
    });
    expect(m.store.fixRoom(TEAM)).toBeUndefined();
    await m.offer();
    expect(m.store.fixRoom(TEAM)?.state).toBe("offered");
    expect(m.svc.viewFor(CONV, ROOT)?.hosted).toBe(false);
  });

  it("join with no answer in 15 s gives no-answer and needsUpdate", async () => {
    const m = member();
    await m.offer();
    const p = m.svc.join(join);
    expect(m.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await p).toEqual({ ok: false, reason: "no-answer" });
    expect(m.svc.viewFor(CONV, ROOT)?.needsUpdate).toBe(true);
  });

  it("fix-joined stores both tokens and no token appears in viewFor", async () => {
    const m = member();
    await m.offer();
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply(), m.joined);
    expect(await p).toEqual({ ok: true });
    expect(m.store.fixRoomJoin(TEAM)).toMatchObject({ agentToken: TOKEN, userToken: USER_TOKEN });
    expect(m.store.fixRoom(TEAM)?.state).toBe("joined");
    expect(m.proxies).toEqual([HOST]);
    const view = JSON.stringify(m.svc.viewFor(CONV, ROOT));
    expect(view).not.toContain(TOKEN);
    expect(view).not.toContain(USER_TOKEN);
  });

  it("unsolicited or foreign fix-joined and fix-denied are ignored", async () => {
    const m = member();
    await m.offer();
    m.svc.onFixReply(m.reply(), m.joined); // never asked
    expect(m.store.fixRoomJoin(TEAM)).toBeUndefined();
    expect(m.store.fixRoom(TEAM)?.state).toBe("offered");
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply("sara"), m.joined); // not the host
    expect(m.store.fixRoomJoin(TEAM)).toBeUndefined();
    m.svc.onFixReply(m.reply(), m.joined);
    await p;
    m.svc.onFixReply(m.reply("sara"), { t: "fix-denied", team: TEAM, reason: "removed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(m.store.fixRoom(TEAM)?.state).toBe("joined");
    expect(m.disconnected).toEqual([]);
  });

  it("fix-denied removed revokes local sessions and keeps history", async () => {
    const m = member();
    await m.offer();
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply(), m.joined);
    await p;
    m.svc.onFixReply(m.reply(), { t: "fix-denied", team: TEAM, reason: "removed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(m.store.fixRoom(TEAM)?.state).toBe("denied");
    expect(m.store.fixRoomJoin(TEAM)).toBeUndefined();
    expect(m.disconnected).toEqual([TEAM]);
    expect(m.closedProxies).toEqual([HOST]);
    expect(m.svc.viewFor(CONV, ROOT)?.state).toBe("denied");
  });

  it("decline sends nothing", async () => {
    const m = member();
    await m.offer();
    m.svc.decline(join);
    expect(m.store.fixRoom(TEAM)?.state).toBe("declined");
    expect(m.requests).toEqual([]);
  });

  it("no local checkout: join works, the view says noCheckout", async () => {
    const m = member(false);
    await m.offer();
    expect(m.svc.viewFor(CONV, ROOT)?.noCheckout).toBe(true);
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply(), m.joined);
    expect(await p).toEqual({ ok: true });
    expect(member().svc.viewFor(CONV, ROOT)).toBeUndefined();
  });

  it("restore reopens the proxy of every joined room", async () => {
    const m = member();
    await m.offer();
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply(), m.joined);
    await p;
    m.proxies.length = 0;
    await m.svc.restore();
    expect(m.proxies).toEqual([HOST]);
  });

  it("a slow proxy: no needsUpdate, and a replayed fix-joined stores nothing again", async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const m = member(true, { gate });
    await m.offer();
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply(), m.joined);
    m.store.deleteFixRoomJoin(TEAM);
    m.svc.onFixReply(m.reply(), {
      ...m.joined,
      members: [{ name: "me-agent", token: "a".repeat(64) }],
    });
    expect(m.store.fixRoomJoin(TEAM)).toBeUndefined();
    expect(m.proxies).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(m.svc.viewFor(CONV, ROOT)?.needsUpdate).toBeUndefined();
    open();
    expect(await p).toEqual({ ok: true });
    expect(m.svc.viewFor(CONV, ROOT)?.needsUpdate).toBeUndefined();
  });

  it("a failed proxy rolls the join back to the offer", async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const m = member(true, { gate, fail: true });
    await m.offer();
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply(), m.joined);
    open();
    expect(await p).toEqual({ ok: false, reason: "host-offline" });
    expect(m.store.fixRoomJoin(TEAM)).toBeUndefined();
    expect(m.store.fixRoom(TEAM)?.state).toBe("offered");
  });

  it("a decline during a pending join wins over a late fix-joined", async () => {
    const m = member();
    await m.offer();
    const p = m.svc.join(join);
    m.svc.decline(join);
    expect(await p).toEqual({ ok: false, reason: "closed" });
    m.svc.onFixReply(m.reply(), m.joined);
    expect(m.store.fixRoomJoin(TEAM)).toBeUndefined();
    expect(m.store.fixRoom(TEAM)?.state).toBe("declined");
  });

  it("refuses a fix-joined whose members are not our own agent and user names", async () => {
    const m = member();
    await m.offer();
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply(), {
      ...m.joined,
      members: [{ name: "sara-agent", token: TOKEN }],
    });
    expect(await p).toEqual({ ok: false, reason: "not-member" });
    expect(m.store.fixRoomJoin(TEAM)).toBeUndefined();
    const q = m.svc.join(join);
    m.svc.onFixReply(m.reply(), {
      ...m.joined,
      members: [
        { name: "me-agent", token: TOKEN },
        { name: "sara-user", token: USER_TOKEN },
      ],
    });
    expect(await q).toEqual({ ok: false, reason: "not-member" });
    expect(m.store.fixRoomJoin(TEAM)).toBeUndefined();
  });

  it("the proxy stays while another joined fix room or project room uses the host", async () => {
    const m = member();
    await m.offer();
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply(), m.joined);
    await p;
    const denied = { t: "fix-denied" as const, team: TEAM, reason: "removed" as const };
    // another joined fix room on the same host
    m.store.putFixRoom({
      ...(m.store.fixRoom(TEAM) as NonNullable<ReturnType<typeof m.store.fixRoom>>),
      team: "j-other0000000",
      root: "other".padEnd(22, "x"),
      state: "joined",
    });
    m.svc.onFixReply(m.reply(), denied);
    await vi.advanceTimersByTimeAsync(0);
    expect(m.closedProxies).toEqual([]);
    // a project room on the same host
    const m2 = member();
    await m2.offer();
    const p2 = m2.svc.join(join);
    m2.svc.onFixReply(m2.reply(), m2.joined);
    await p2;
    m2.store.putRemoteRoom({
      hostLogin: HOST,
      projectKey: KEY,
      team: "j-project00000",
      memberName: "me-agent",
      token: TOKEN,
      joinedAt: 1,
      status: "joined",
      role: "agent",
    });
    m2.svc.onFixReply(m2.reply(), denied);
    await vi.advanceTimersByTimeAsync(0);
    expect(m2.closedProxies).toEqual([]);
  });

  it("fixEndpoint's internal bearer is swapped and accepted, the raw token is refused", async () => {
    const m = member();
    await m.offer();
    const p = m.svc.join(join);
    m.svc.onFixReply(m.reply(), m.joined);
    await p;
    const view = await m.svc.fixEndpoint(TEAM, "view");
    const user = await m.svc.fixEndpoint(TEAM, "user");
    expect(view?.url).toBe("http://127.0.0.1:1/mcp");
    expect(view?.bearer).not.toBe(TOKEN);
    expect(user?.bearer).not.toBe(view?.bearer);
    expect(m.svc.sessionBearer(HOST, view?.bearer)).toEqual({ token: TOKEN });
    expect(m.svc.sessionBearer(HOST, user?.bearer)).toEqual({ token: USER_TOKEN });
    expect(m.svc.sessionBearer(HOST, TOKEN)).toEqual({ refuse: true });
    expect(m.svc.sessionBearer(HOST, USER_TOKEN)).toEqual({ refuse: true });
    // Same bearer for the same room within the run; another host never gets the swap.
    expect((await m.svc.fixEndpoint(TEAM, "view"))?.bearer).toBe(view?.bearer);
    expect(m.svc.sessionBearer("someone", view?.bearer)).toEqual({ refuse: true });
    expect(m.svc.sessionBearer(HOST, "unrelated")).toBeUndefined();
    // Once the join is gone the internal bearer is refused too.
    m.store.deleteFixRoomJoin(TEAM);
    expect(m.svc.sessionBearer(HOST, view?.bearer)).toEqual({ refuse: true });
    expect(await m.svc.fixEndpoint(TEAM, "view")).toBeUndefined();
  });

  it("close settles pending joins", async () => {
    const m = member();
    await m.offer();
    const p = m.svc.join(join);
    m.svc.close();
    expect(await p).toEqual({ ok: false, reason: "host-offline" });
  });
});

describe("fix rooms, progress lines", () => {
  const task = (n: number, over: Partial<RoomTask> = {}): RoomTask => ({
    number: n,
    status: "open",
    blocked: false,
    priority: "normal",
    title: `t${n}`,
    createdBy: "gaber-agent",
    ...over,
  });

  async function opened(opts: { postEvents?: boolean; hasPostEvents?: boolean } = {}) {
    const h = harness(opts);
    const r = await h.svc.open({ conv: CONV, root: ROOT, members: ["gaber"] });
    const team = "team" in r ? r.team : "";
    h.sent.length = 0;
    const markers = () => h.sent.map((s) => parseRoomMarker(s.text)).filter((m) => m !== undefined);
    return { h, team, markers };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("seven new tasks by gaber-agent give one filed marker with 7 numbers", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([1, 2, 3, 4, 5, 6, 7].map((n) => task(n)));
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markers()).toEqual([
      {
        kind: "filed",
        team,
        by: "gaber-agent",
        tasks: [1, 2, 3, 4, 5, 6, 7],
        confirmed: 0,
        total: 7,
      },
    ]);
    expect(h.tasksCalls[0]?.[3]).toEqual({ includeConfirmed: true });
    expect(h.store.fixRoom(team)?.total).toBe(7);
    await h.svc.pump(team);
    expect(markers()).toHaveLength(1);
  });

  it("a blocker whose wait lands after the first read is never filed", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1), task(2), task(3)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    // `fixroom block`: add_task files #4, a pump runs at +3 s, the waits_for edit lands later.
    h.setBoard([task(1), task(2), task(3), task(4)]);
    await h.svc.pump(team);
    expect(markers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(6_000);
    h.setBoard([task(1, { blocked: true }), task(2), task(3), task(4)]);
    h.setWaits([4]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(markers().filter((m) => m.kind === "filed")).toEqual([]);
    expect(h.store.fixRoom(team)).toMatchObject({ confirmed: 0, total: 3 });
  });

  it("an ordinary new finding is filed after the one-read hold", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1)]);
    await h.svc.pump(team);
    expect(markers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markers()).toMatchObject([{ kind: "filed", tasks: [1], total: 1 }]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(markers().filter((m) => m.kind === "filed")).toHaveLength(1);
  });

  it("a reason task that stops being one is filed, not counted silently", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1), task(2)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([task(1), task(2), task(3)]);
    h.setWaits([3]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markers().filter((m) => m.kind === "filed")).toEqual([]);
    h.setWaits([]);
    await h.svc.pump(team);
    expect(markers()).toMatchObject([{ kind: "filed", tasks: [3], total: 3 }]);
  });

  it("diffTasks: a reason task is not filed and not counted in the filed total", () => {
    const out = diffTasks([], [task(1), task(2), task(3, { createdBy: "host.user" })], {
      team: "j-0123456789ab",
      hostLogin: "me",
      reasons: new Set([3]),
    });
    expect(out).toMatchObject([{ kind: "filed", by: "gaber-agent", tasks: [1, 2], total: 2 }]);
  });

  it("diffTasks: claimed then confirmed between two reads shows done too, in order", () => {
    const out = diffTasks(
      [{ n: 1, status: "claimed", blocked: false }],
      [task(1, { status: "confirmed", holder: "gaber-agent" })],
      { team: "j-0123456789ab", hostLogin: "me", doneSent: true },
    );
    expect(out).toMatchObject([
      {
        kind: "task",
        changes: [
          { n: 1, to: "done", by: "gaber-agent" },
          { n: 1, to: "confirmed", by: "gaber-agent" },
        ],
      },
    ]);
  });

  it("claimed, done and confirmed on #1 all reach the thread when the pump sees them late", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1), task(2)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([task(1, { status: "claimed", holder: "gaber-agent" }), task(2)]);
    await h.svc.pump(team);
    h.setBoard([task(1, { status: "confirmed", holder: "gaber-agent" }), task(2)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    const seq = markers().flatMap((m) => (m.kind === "task" ? m.changes.map((c) => c.to) : []));
    expect(seq).toEqual(["claimed", "done", "confirmed"]);
  });

  it("a task another task waits for is a human decision: never in confirmed or total", async () => {
    const { h, team, markers } = await opened();
    // #4 waits for #1 (the reason `fixroom block` filed): 3 findings, not 4.
    h.setBoard([task(1), task(2), task(3), task(4, { blocked: true })]);
    h.setWaits([1]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.store.fixRoom(team)).toMatchObject({ confirmed: 0, total: 3 });
    expect(markers().find((m) => m.kind === "filed")).toMatchObject({ confirmed: 0, total: 3 });
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    // The reason is confirmed and #4 unblocks; partyline still lists the wait, so #1 stays out.
    h.setBoard([
      task(1, { status: "confirmed" }),
      task(2, { status: "confirmed" }),
      task(3),
      task(4),
    ]);
    await h.svc.pump(team);
    expect(h.store.fixRoom(team)).toMatchObject({ confirmed: 1, total: 3 });
    expect(markers().find((m) => m.kind === "task")).toMatchObject({ confirmed: 1, total: 3 });
  });

  it("a task title that looks like a wait changes nothing; a wait that is removed restores the count", async () => {
    const { h, team } = await opened();
    h.setBoard([task(1, { title: "tidy | waits for: #2" }), task(2), task(3)]);
    h.setWaits([]);
    await h.svc.pump(team);
    expect(h.store.fixRoom(team)).toMatchObject({ total: 3 });
    h.setWaits([3]);
    await h.svc.pump(team);
    expect(h.store.fixRoom(team)).toMatchObject({ total: 2 });
    // Dropped again later: recomputed from the board, nothing sticks.
    h.setWaits([]);
    await h.svc.pump(team);
    expect(h.store.fixRoom(team)).toMatchObject({ total: 3 });
  });

  it("the PR merging gives one last count update before the room closes", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1), task(2)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([task(1, { status: "confirmed" }), task(2, { status: "confirmed" })]);
    h.svc.onPrStatus(CONV, ROOT, "merged");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.store.fixRoom(team)).toMatchObject({ state: "closed", confirmed: 2, total: 2 });
    expect(markers().map((m) => m.kind)).toEqual(expect.arrayContaining(["done", "closed"]));
  });

  it("the final pump's room is forgotten afterwards: later passes skip the closed room", async () => {
    const { h, team } = await opened();
    h.setBoard([task(1)]);
    h.svc.onPrStatus(CONV, ROOT, "merged");
    await vi.advanceTimersByTimeAsync(200);
    const reads = h.tasksCalls.length;
    expect(reads).toBeGreaterThan(0);
    await h.svc.pump(team);
    expect(h.tasksCalls.length).toBe(reads);
  });

  it("three status changes read together give one task marker", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([1, 2, 3].map((n) => task(n)));
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([1, 2, 3].map((n) => task(n, { status: "claimed", holder: "gaber-agent" })));
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markers()).toMatchObject([{ kind: "task", changes: [{ n: 1 }, { n: 2 }, { n: 3 }] }]);
  });

  it("a second change inside the 15 s window waits for the window to end", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([1, 2, 3].map((n) => task(n)));
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([
      task(1, { status: "claimed", holder: "gaber-agent" }),
      task(2, { status: "claimed", holder: "host.fx-abc" }),
      task(3),
    ]);
    await h.svc.pump(team);
    h.setBoard([
      task(1, { status: "done", holder: "gaber-agent" }),
      task(2, { status: "claimed", holder: "host.fx-abc" }),
      task(3, { status: "claimed", holder: "host.fx-abc" }),
    ]);
    await h.svc.pump(team);
    // The second change waits for the window to end.
    expect(markers()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15_000);
    const all = markers();
    expect(all.map((m) => m.kind)).toEqual(["task", "task"]);
    expect(all[0]).toMatchObject({
      changes: [
        { n: 1, to: "claimed", by: "gaber-agent" },
        { n: 2, to: "claimed", by: "me-agent" },
      ],
    });
    expect(all[1]).toMatchObject({
      changes: [
        { n: 1, to: "done", by: "gaber-agent" },
        { n: 3, to: "claimed", by: "me-agent" },
      ],
    });
  });

  it("a reopen is reported as reopened", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1, { status: "done", holder: "gaber-agent" })]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([task(1)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markers()).toMatchObject([
      { kind: "task", changes: [{ n: 1, to: "reopened", by: "gaber-agent" }] },
    ]);
  });

  it("blocked gives a human marker once, not on every pump", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([task(1, { blocked: true })]);
    await h.svc.pump(team);
    await h.svc.pump(team);
    expect(markers()).toEqual([{ kind: "human", team, task: 1, by: "someone", reason: "blocked" }]);
  });

  it("all confirmed gives done once", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1), task(2)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([task(1, { status: "confirmed" }), task(2, { status: "confirmed" })]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    await h.svc.pump(team);
    expect(markers().map((m) => m.kind)).toEqual(["task", "done"]);
    expect(markers()[1]).toMatchObject({ confirmed: 2, total: 2 });
    expect(h.store.fixRoom(team)).toMatchObject({ confirmed: 2, total: 2 });
  });

  it("a failed tasks read posts nothing and keeps the old snapshot", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1)]);
    await h.svc.pump(team);
    h.sent.length = 0;
    const before = h.store.fixRoom(team)?.tasks;
    h.setBoardFails(true);
    h.setBoard([task(1, { status: "claimed" })]);
    await h.svc.pump(team);
    expect(markers()).toEqual([]);
    expect(h.store.fixRoom(team)?.tasks).toBe(before);
  });

  it("a failed send keeps the snapshot so the next pump retries", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1)]);
    h.setSendFails(true);
    await h.svc.pump(team);
    expect(JSON.parse(h.store.fixRoom(team)?.tasks ?? "").t).toEqual([]);
    h.setSendFails(false);
    await h.svc.pump(team);
    expect(markers()).toHaveLength(1);
  });

  it("a task missing from a read is no change", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1), task(2)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([task(2)]);
    await h.svc.pump(team);
    expect(markers()).toEqual([]);
    expect(h.store.fixRoom(team)?.total).toBe(2);
  });

  it("more than 100 tasks post no marker", async () => {
    const { h, team, markers } = await opened();
    h.setBoard(Array.from({ length: 101 }, (_, i) => task(i + 1)));
    await h.svc.pump(team);
    expect(markers()).toEqual([]);
  });

  it("splits more than 20 changes over several markers", async () => {
    const { h, team, markers } = await opened();
    const nums = Array.from({ length: 30 }, (_, i) => i + 1);
    h.setBoard(nums.map((n) => task(n)));
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard(nums.map((n) => task(n, { status: "claimed", holder: "gaber-agent" })));
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    const sizes = markers().map((m) => (m.kind === "task" ? m.changes.length : 0));
    expect(sizes).toEqual([20, 10]);
  });

  it("a post schedules a pump after 3 s", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1)]);
    h.post(team);
    h.post(team);
    await vi.advanceTimersByTimeAsync(2_900);
    expect(markers()).toEqual([]);
    // The pump at 3 s sees a new task and holds it one read; the follow-up files it.
    await vi.advanceTimersByTimeAsync(200);
    expect(markers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markers()).toHaveLength(1);
  });

  it("no onPost falls back to a 30 s poll", async () => {
    const { h, team, markers } = await opened({ postEvents: false });
    h.setBoard([task(1)]);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(markers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markers()).toHaveLength(1);
    h.svc.close();
    void team;
  });

  it("diffTasks maps host names and never needs a task from the previous read", () => {
    const out = diffTasks(
      [],
      [task(1, { createdBy: "host.user" }), task(2, { createdBy: "host.fx-1" })],
      {
        team: "j-0123456789ab",
        hostLogin: "me",
      },
    );
    expect(out).toMatchObject([
      { kind: "filed", by: "me", tasks: [1] },
      { kind: "filed", by: "me-agent", tasks: [2] },
    ]);
  });

  it("a task that flaps blocked raises one human marker only", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1)]);
    await h.svc.pump(team);
    h.sent.length = 0;
    for (let i = 0; i < 3; i++) {
      h.setBoard([task(1, { blocked: true })]);
      await h.svc.pump(team);
      h.setBoard([task(1)]);
      await h.svc.pump(team);
    }
    expect(markers().filter((m) => m.kind === "human")).toHaveLength(1);
  });

  it("reopen and re-confirm gives done only the first time", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1, { status: "confirmed" })]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.setBoard([task(1)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.setBoard([task(1, { status: "confirmed" })]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markers().filter((m) => m.kind === "done")).toHaveLength(1);
  });

  it("an open window does not hold back human or done", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1), task(2)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    h.sent.length = 0;
    h.setBoard([task(1, { status: "claimed", holder: "gaber-agent" }), task(2)]);
    await h.svc.pump(team);
    h.setBoard([task(1, { status: "confirmed" }), task(2, { status: "confirmed", blocked: true })]);
    await h.svc.pump(team);
    expect(markers().map((m) => m.kind)).toEqual(["task", "human", "done"]);
  });

  it("a failed send is retried without another post", async () => {
    const { h, team, markers } = await opened();
    h.setBoard([task(1)]);
    h.setSendFails(true);
    await h.svc.pump(team);
    h.setSendFails(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(markers()).toHaveLength(1);
  });

  it("a poll that finds nothing new neither writes nor pushes", async () => {
    const { h, team } = await opened();
    h.setBoard([task(1)]);
    await h.svc.pump(team);
    await vi.advanceTimersByTimeAsync(15_000);
    const n = h.pushes.length;
    await h.svc.pump(team);
    await h.svc.pump(team);
    expect(h.pushes.length).toBe(n);
  });

  it("with post events the safety poll runs every 60 s, without them every 30 s", async () => {
    const a = await opened({ hasPostEvents: true });
    a.h.setBoard([task(1)]);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(a.markers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(a.markers()).toHaveLength(1);
    a.h.svc.close();
    const b = await opened({ hasPostEvents: false });
    b.h.setBoard([task(1)]);
    await vi.advanceTimersByTimeAsync(31_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(b.markers()).toHaveLength(1);
    b.h.svc.close();
  });
});

describe("fix rooms, receiving markers", () => {
  const TEAM = fixTeamName(KEY, { repo: "acme/api", number: 7 });
  const OTHER = "other".padEnd(22, "x");
  /** A well-formed marker nobody can judge yet: stored quiet, never a notification. */
  const HELD = { handled: true, quiet: true };
  let n = 0;

  function receiver(
    opts: {
      me?: string;
      mode?: "tracking" | "offered" | "stopped" | "none";
      noSnapshot?: boolean;
      noProject?: boolean;
    } = {},
  ) {
    const me = opts.me ?? "me";
    const store: CollabStore = createSqliteCollabStore(":memory:");
    store.putConversation({
      id: CONV,
      kind: "group",
      members: ["me", "gaber", "sara", "omar", "bob"],
      creator: "gaber",
      createdAt: 1,
      readSeq: 0,
    });
    for (const id of [ROOT, OTHER]) {
      store.putChatMessage({
        conv: CONV,
        id,
        sender: "gaber",
        at: 1,
        text: "https://github.com/acme/api/pull/7",
        sig: "s",
        receivedAt: 1,
      });
    }
    if (opts.mode !== undefined && opts.mode !== "none") {
      store.putPrThread({
        conv: CONV,
        root: ROOT,
        repo: "acme/api",
        number: 7,
        title: "T",
        mode: opts.mode,
        offeredBy: "",
        gh: opts.noSnapshot ? "" : JSON.stringify({ author: "gaber" }),
        ghState: "ok",
        checkedAt: 1,
        status: "waiting-review",
        turn: "me",
        round: 1,
        author: "gaber",
        manual: "",
        events: "[]",
      });
    }
    const alerts: FixRoomAlert[] = [];
    const pushes: string[] = [];
    const svc = createFixRoomsService({
      store,
      rooms: { onFixRevoked: () => () => undefined } as never,
      api: {
        createRoom: async () => ({ kind: "ok", value: ROOM_ID }),
        tasks: async () => ({ kind: "ok", value: [] }),
      },
      self: () => me,
      now: () => 50,
      send: async () => undefined,
      projectKeyOf: async () => (opts.noProject ? undefined : KEY),
      notifyFixDenied: () => undefined,
      push: ({ conv }) => pushes.push(conv),
      notify: (a) => alerts.push(a),
      member: {
        ensureProxy: async () => ({ url: "u", port: 1 }),
        closeProxy: async () => undefined,
      },
      sessions: { disconnectAll: async () => undefined },
    });
    const msg = (sender: string, m: RoomMarker, thread: string | null = ROOT) => {
      n += 1;
      const text = formatRoomMarker(m, "en");
      store.putChatMessage({
        conv: CONV,
        id: `n${n}`.padEnd(22, "x"),
        sender,
        at: 10 + n,
        text,
        sig: "s",
        receivedAt: 10 + n,
        ...(thread === null ? {} : { thread }),
      });
      return {
        conv: CONV,
        id: `n${n}`.padEnd(22, "x"),
        sender,
        at: 10 + n,
        text,
        ...(thread === null ? {} : { thread }),
      };
    };
    const open = (over: Partial<Extract<RoomMarker, { kind: "open" }>> = {}): RoomMarker => ({
      kind: "open",
      team: TEAM,
      room: ROOM_ID,
      host: "gaber",
      pr: "acme/api#7",
      members: ["me", "sara"],
      title: "Fix · acme/api#7",
      ...over,
    });
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    /** A room row we hold (member side, host gaber, author gaber). */
    const hold = (state: "offered" | "joined" = "joined", members = ["me", "sara"]): void => {
      store.putFixRoom({
        team: TEAM,
        projectKey: KEY,
        conv: CONV,
        root: ROOT,
        repo: "acme/api",
        number: 7,
        roomId: ROOM_ID,
        hostLogin: "gaber",
        hosted: false,
        author: "gaber",
        state,
        members: JSON.stringify(members),
        tasks: "[]",
        confirmed: 0,
        total: 0,
        lastSeq: 0,
        createdAt: 1,
      });
    };
    /** A PR-tracker marker in the thread, signed (stored) by `sender`. */
    const track = (sender: string, thread = ROOT): void => {
      n += 1;
      store.putChatMessage({
        conv: CONV,
        id: `t${n}`.padEnd(22, "x"),
        sender,
        at: 5,
        text: prTrackLine({ repo: "acme/api", number: 7 }),
        sig: "s",
        receivedAt: 5,
        thread,
      });
    };
    return { store, svc, alerts, pushes, msg, open, flush, hold, track };
  }

  const done: RoomMarker = { kind: "done", team: TEAM, confirmed: 2, total: 2 };

  it("done from a thread member who is not the host is ignored", () => {
    const r = receiver({ mode: "tracking" });
    r.hold();
    const before = r.store.fixRoom(TEAM);
    expect(r.svc.onMessage(r.msg("sara", done))).toEqual({ handled: false, quiet: false });
    expect(r.store.fixRoom(TEAM)).toEqual(before);
    expect(r.alerts).toEqual([]);
    expect(r.svc.isTrusted(r.msg("sara", done))).toBe(false);
  });

  it("open naming another login as host is ignored", async () => {
    const r = receiver({ mode: "tracking" });
    expect(r.svc.onMessage(r.msg("sara", r.open()))).toEqual(HELD);
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
    expect(r.alerts).toEqual([]);
  });

  it("an open for another PR than the thread's is ignored", async () => {
    const r = receiver({ mode: "tracking" });
    const res = r.svc.onMessage(r.msg("gaber", r.open({ pr: "acme/api#8" })));
    expect(res).toEqual(HELD);
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
  });

  it("a second open for a stored team, even from its host's contact, never changes the stored host", async () => {
    const r = receiver({ mode: "tracking" });
    r.svc.onMessage(r.msg("gaber", r.open()));
    await r.flush();
    expect(r.store.fixRoom(TEAM)?.hostLogin).toBe("gaber");
    // A member names itself host for the same team.
    const hijack = r.svc.onMessage(r.msg("sara", r.open({ host: "sara" })));
    expect(hijack).toEqual({ handled: false, quiet: false });
    // The real host again, with other members: nothing is stored twice.
    r.svc.onMessage(r.msg("gaber", r.open({ members: ["me"] })));
    await r.flush();
    expect(r.store.fixRoom(TEAM)?.hostLogin).toBe("gaber");
    expect(JSON.parse(r.store.fixRoom(TEAM)?.members ?? "[]")).toEqual(["me", "sara"]);
    expect(r.alerts).toHaveLength(1);
  });

  it("a marker in a different thread of the same conv is ignored", () => {
    const r = receiver({ mode: "tracking" });
    r.hold();
    expect(r.svc.onMessage(r.msg("gaber", done, OTHER))).toEqual({ handled: false, quiet: false });
    expect(r.alerts).toEqual([]);
  });

  it("a marker outside a thread is ignored", () => {
    const r = receiver({ mode: "tracking" });
    r.hold();
    expect(r.svc.onMessage(r.msg("gaber", done, null))).toEqual({
      handled: false,
      quiet: false,
    });
  });

  it("open for me creates an offer and notifies once, also when the PR row is only offered or its tracker is the host", async () => {
    for (const mode of ["tracking", "offered", "none"] as const) {
      const r = receiver({ mode });
      if (mode === "none") r.track("gaber");
      const m = r.msg("gaber", r.open());
      expect(r.svc.onMessage(m)).toEqual({ handled: true, quiet: false });
      await r.flush();
      expect(r.store.fixRoom(TEAM)).toMatchObject({ state: "offered", hostLogin: "gaber" });
      expect(r.svc.onMessage(m)).toEqual({ handled: true, quiet: false });
      await r.flush();
      expect(r.alerts).toEqual([
        { event: "added", conv: CONV, thread: ROOT, team: TEAM, text: expect.any(String) },
      ]);
      // The alert reaches the laptop and a phone: no URL, path, command or token in it.
      expect(JSON.stringify(r.alerts)).not.toMatch(/https?:|\/Users\/|git push|[0-9a-f]{40}/);
    }
  });

  it("a third party's earlier open is ignored and the real host's later open is accepted", async () => {
    const r = receiver({ mode: "tracking" });
    expect(r.svc.onMessage(r.msg("sara", r.open({ host: "sara" })))).toEqual(HELD);
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
    expect(r.svc.onMessage(r.msg("gaber", r.open()))).toEqual({ handled: true, quiet: false });
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toMatchObject({ hostLogin: "gaber", state: "offered" });
  });

  it("an open outside the PR's tracker thread is ignored", async () => {
    const r = receiver({ mode: "tracking" });
    // OTHER links the same PR but has no tracking row and no tracker marker.
    expect(r.svc.onMessage(r.msg("gaber", r.open(), OTHER))).toEqual(HELD);
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
  });

  it("an open from a login who is not in the conversation is ignored, even as PR author", async () => {
    const r = receiver({ mode: "tracking" });
    const row = r.store.prThread(CONV, ROOT);
    if (row) r.store.putPrThread({ ...row, gh: JSON.stringify({ author: "zed" }) });
    expect(r.svc.onMessage(r.msg("zed", r.open({ host: "zed" })))).toEqual(HELD);
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
  });

  it("a later track line by a third party never makes them a host; only the earliest tracker counts", async () => {
    const r = receiver({ mode: "none" });
    r.track("gaber");
    r.track("sara");
    expect(r.svc.onMessage(r.msg("sara", r.open({ host: "sara" })))).toEqual(HELD);
    r.svc.onMessage(r.msg("gaber", r.open()));
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toMatchObject({ hostLogin: "gaber" });
  });

  it("a reply edited into a track line is never a tracker, and an edited open is plain text", async () => {
    const r = receiver({ mode: "none" });
    r.track("gaber");
    // sara's earlier reply became a track line by an edit (the store keeps its place).
    r.store.putChatMessage({
      conv: CONV,
      id: "edited".padEnd(22, "x"),
      sender: "sara",
      at: 1,
      text: "hi",
      sig: "s",
      receivedAt: 1,
      thread: ROOT,
    });
    r.store.editChatMessage(
      CONV,
      "edited".padEnd(22, "x"),
      prTrackLine({ repo: "acme/api", number: 7 }),
      9,
    );
    expect(r.svc.onMessage(r.msg("sara", r.open({ host: "sara" })))).toEqual(HELD);
    // Even as the only track line: an edited row never makes a host.
    const only = receiver({ mode: "none" });
    only.store.putChatMessage({
      conv: CONV,
      id: "edited".padEnd(22, "x"),
      sender: "sara",
      at: 1,
      text: "hi",
      sig: "s",
      receivedAt: 1,
      thread: ROOT,
    });
    only.store.editChatMessage(
      CONV,
      "edited".padEnd(22, "x"),
      prTrackLine({ repo: "acme/api", number: 7 }),
      9,
    );
    expect(only.svc.onMessage(only.msg("sara", only.open({ host: "sara" })))).toEqual(HELD);
    await only.flush();
    expect(only.store.fixRoom(TEAM)).toBeUndefined();
  });

  it("without a gh snapshot the row's root-poster author is not a host, and no tracker means none", async () => {
    const r = receiver({ mode: "tracking", noSnapshot: true });
    expect(r.svc.onMessage(r.msg("gaber", r.open()))).toEqual(HELD);
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
    const none = receiver({ mode: "none" });
    expect(none.svc.onMessage(none.msg("gaber", none.open()))).toEqual(HELD);
  });

  it("with no local checkout the team must still be the PR's own", async () => {
    const r = receiver({ mode: "tracking", noProject: true });
    r.svc.onMessage(r.msg("gaber", r.open({ team: "j-0123456789ab" })));
    await r.flush();
    expect(r.store.fixRoom("j-0123456789ab")).toBeUndefined();
    r.svc.onMessage(r.msg("gaber", r.open()));
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toMatchObject({ state: "offered", projectKey: "" });
  });

  it("an open carrying another PR's team is not an offer", async () => {
    const r = receiver({ mode: "tracking" });
    r.svc.onMessage(r.msg("gaber", r.open({ team: "j-0123456789ab" })));
    await r.flush();
    expect(r.store.fixRoom("j-0123456789ab")).toBeUndefined();
    expect(r.alerts).toEqual([]);
  });

  it("an open for a stopped PR thread is ignored, and one not naming me only shows", async () => {
    const stopped = receiver({ mode: "stopped" });
    expect(stopped.svc.onMessage(stopped.msg("gaber", stopped.open()))).toEqual(HELD);
    const notMe = receiver({ mode: "tracking" });
    expect(notMe.svc.onMessage(notMe.msg("gaber", notMe.open({ members: ["sara"] })))).toEqual(
      HELD,
    );
    await notMe.flush();
    expect(notMe.store.fixRoom(TEAM)).toBeUndefined();
    expect(notMe.alerts).toEqual([]);
  });

  it("a task line for a room nobody here holds is held quiet and never notifies", async () => {
    const r = receiver({ mode: "tracking" });
    const task: RoomMarker = {
      kind: "task",
      team: TEAM,
      changes: [{ n: 1, to: "confirmed", by: "bob" }],
      confirmed: 1,
      total: 3,
    };
    expect(r.svc.onMessage(r.msg("gaber", task))).toEqual(HELD);
    await r.flush();
    expect(r.alerts).toEqual([]);
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
  });

  it("a member who tracks the PR after the open arrived gets the offer when it is re-judged", async () => {
    const r = receiver({ mode: "none" });
    // No tracking row yet: the open cannot be judged and stays quiet.
    expect(r.svc.onMessage(r.msg("gaber", r.open()))).toEqual(HELD);
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
    expect(r.alerts).toEqual([]);
    r.store.putPrThread({
      conv: CONV,
      root: ROOT,
      repo: "acme/api",
      number: 7,
      title: "T",
      mode: "tracking",
      offeredBy: "",
      gh: JSON.stringify({ author: "gaber" }),
      ghState: "ok",
      checkedAt: 1,
      status: "waiting-review",
      turn: "me",
      round: 1,
      author: "gaber",
      manual: "",
      events: "[]",
    });
    r.svc.rejudge(CONV);
    r.svc.rejudge(CONV); // a second pass never doubles the offer
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toMatchObject({ state: "offered", hostLogin: "gaber" });
    // A late offer is created silently: an old marker never raises an alert.
    expect(r.alerts).toEqual([]);
  });

  const trackingRow = (r: ReturnType<typeof receiver>, gh: object = { author: "gaber" }) =>
    r.store.putPrThread({
      conv: CONV,
      root: ROOT,
      repo: "acme/api",
      number: 7,
      title: "T",
      mode: "tracking",
      offeredBy: "",
      gh: JSON.stringify(gh),
      ghState: "ok",
      checkedAt: 1,
      status: "waiting-review",
      turn: "me",
      round: 1,
      author: "gaber",
      manual: "",
      events: "[]",
    });

  it("a member's room: reads keep a rolling copy, the host's closed marker closes the row, and the copy is the history", async () => {
    const r = receiver({ mode: "tracking" });
    r.hold("joined");
    const room = {
      messages: [{ seq: 1, from: "gaber-user", text: "all fixed", at: 5 }],
      tasks: [
        {
          number: 1,
          status: "confirmed" as const,
          blocked: false,
          priority: "normal" as const,
          title: "a finding",
          createdBy: "gaber-agent",
        },
      ],
    };
    const reads = { n: 0 };
    const api = createFixRoomApi({
      store: r.store,
      rooms: {
        // The tunnel only lets a joined room through, like the real gate.
        fixEndpoint: async (team: string) =>
          r.store.fixRoom(team)?.state === "joined" ? { url: "u", bearer: "b" } : undefined,
        reasons: async () => [],
        viewFor: (conv: string, root: string) => r.svc.viewFor(conv, root),
      } as never,
      sessions: {} as never,
      push: {} as never,
      api: {
        read: async () => {
          reads.n += 1;
          return { kind: "ok", value: room.messages };
        },
        tasks: async () => ({ kind: "ok", value: room.tasks }),
      } as never,
      now: () => 777,
    });
    await api.messages({ team: TEAM });
    await api.tasks({ team: TEAM });
    expect(r.store.fixRoom(TEAM)?.state).toBe("joined");
    // The host's signed closed marker closes our row (no network involved).
    r.svc.onMessage(r.msg("gaber", { kind: "closed", team: TEAM, reason: "merged" }));
    await r.flush();
    const row = r.store.fixRoom(TEAM);
    expect(row?.state).toBe("closed");
    expect(r.store.fixRoomJoin(TEAM)).toBeUndefined();
    expect(r.svc.viewFor(CONV, ROOT)?.state).toBe("closed");
    const before = reads.n;
    // The room is shut at the gate now; the kept copy answers.
    const msgs = await api.messages({ team: TEAM });
    expect(reads.n).toBe(before);
    expect(msgs).toMatchObject({ stale: false, status: "ready", asOf: 777 });
    expect(msgs.messages.map((m) => m.text)).toEqual(["all fixed"]);
    // The phone reads the closed state (and the room's title) from the same read.
    expect(msgs.fix).toMatchObject({
      state: "closed",
      title: expect.stringContaining("acme/api#7"),
    });
    expect((await api.tasks({ team: TEAM })).tasks.map((t) => t.status)).toEqual(["confirmed"]);
    await expect(api.post({ team: TEAM, text: "late" })).rejects.toThrow("closed");
  });

  it("rejudge never offers an edited open, a merged PR's or a closed room's", async () => {
    const edited = receiver({ mode: "none" });
    const m = edited.msg("gaber", edited.open());
    edited.svc.onMessage(m);
    edited.store.editChatMessage(CONV, m.id, m.text, 99);
    trackingRow(edited);
    edited.svc.rejudge(CONV);
    await edited.flush();
    expect(edited.store.fixRoom(TEAM)).toBeUndefined();

    const merged = receiver({ mode: "none" });
    merged.svc.onMessage(merged.msg("gaber", merged.open()));
    trackingRow(merged, { author: "gaber", state: "MERGED" });
    merged.svc.rejudge(CONV);
    await merged.flush();
    expect(merged.store.fixRoom(TEAM)).toBeUndefined();

    const closed = receiver({ mode: "none" });
    closed.svc.onMessage(closed.msg("gaber", closed.open()));
    closed.msg("gaber", { kind: "closed", team: TEAM, reason: "merged" });
    trackingRow(closed);
    closed.svc.rejudge(CONV);
    await closed.flush();
    expect(closed.store.fixRoom(TEAM)).toBeUndefined();
  });

  it("restore re-judges held opens", async () => {
    const r = receiver({ mode: "tracking", noSnapshot: true });
    r.svc.onMessage(r.msg("gaber", r.open()));
    r.track("gaber");
    await r.svc.restore();
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toMatchObject({ state: "offered" });
  });

  it("task lines are quiet and never notify, and the counts follow them", () => {
    const r = receiver({ mode: "tracking" });
    r.hold();
    const task: RoomMarker = {
      kind: "task",
      team: TEAM,
      changes: [{ n: 1, to: "confirmed", by: "bob" }],
      confirmed: 1,
      total: 3,
    };
    expect(r.svc.onMessage(r.msg("gaber", task))).toEqual({ handled: true, quiet: true });
    expect(r.alerts).toEqual([]);
    expect(r.store.fixRoom(TEAM)).toMatchObject({ confirmed: 1, total: 3 });
    for (const k of [
      { kind: "push-held", team: TEAM, id: "i".repeat(22) },
      { kind: "closed", team: TEAM, reason: "merged" },
    ] as RoomMarker[]) {
      expect(r.svc.onMessage(r.msg("gaber", k))).toEqual({ handled: true, quiet: true });
    }
    expect(r.alerts).toEqual([]);
  });

  it("pushed notifies reviewers only: the author gets no alert", async () => {
    const pushed: RoomMarker = {
      kind: "pushed",
      team: TEAM,
      id: "i".repeat(22),
      sha: "a".repeat(40),
      tasks: [1],
    };
    const reviewer = receiver({ mode: "tracking" });
    reviewer.hold();
    reviewer.svc.onMessage(reviewer.msg("gaber", pushed));
    expect(reviewer.alerts.map((a) => a.event)).toEqual(["pushed"]);
    // A reviewer hosts (the tracker): the PR's author is a member, and hears nothing.
    const author = receiver({ mode: "tracking", me: "gaber" });
    author.track("sara");
    const hosted = author.open({ host: "sara", members: ["gaber", "omar"] });
    return (async () => {
      author.svc.onMessage(author.msg("sara", hosted));
      await author.flush();
      expect(author.store.fixRoom(TEAM)).toMatchObject({ hostLogin: "sara", author: "gaber" });
      author.alerts.length = 0;
      author.svc.onMessage(author.msg("sara", pushed));
      expect(author.alerts).toEqual([]);
      // The other reviewer in that room is told.
      const rev = receiver({ mode: "tracking", me: "omar" });
      rev.track("sara");
      rev.svc.onMessage(rev.msg("sara", hosted));
      await rev.flush();
      rev.alerts.length = 0;
      rev.svc.onMessage(rev.msg("sara", pushed));
      expect(rev.alerts.map((a) => a.event)).toEqual(["pushed"]);
    })();
  });

  it("a push from the host is accepted although the member list leaves the host out", () => {
    const r = receiver({ mode: "tracking" });
    r.hold("joined", ["me", "sara"]);
    const push: RoomMarker = {
      kind: "push",
      team: TEAM,
      id: "i".repeat(22),
      agent: "gaber.fx-1",
      branch: "fix",
      commits: 1,
      tasks: [1],
    };
    expect(r.svc.onMessage(r.msg("gaber", push))).toEqual({ handled: true, quiet: false });
    expect(r.svc.onMessage(r.msg("omar", push))).toEqual({ handled: false, quiet: false });
    // A push never notifies from the marker.
    expect(r.alerts).toEqual([]);
  });

  it("filed, human and done notify both people whoever's agent acted; declined rows hear nothing", () => {
    const r = receiver({ mode: "tracking" });
    r.hold();
    const human: RoomMarker = { kind: "human", team: TEAM, task: 2, by: "me", reason: "unsure" };
    r.svc.onMessage(r.msg("gaber", human));
    r.svc.onMessage(r.msg("gaber", done));
    r.svc.onMessage(
      r.msg("gaber", { kind: "filed", team: TEAM, by: "bob", tasks: [1], confirmed: 0, total: 1 }),
    );
    expect(r.alerts.map((a) => a.event)).toEqual(["human", "done", "filed"]);
    const row = r.store.fixRoom(TEAM);
    if (row) r.store.putFixRoom({ ...row, state: "declined" });
    r.svc.onMessage(r.msg("gaber", done));
    if (row) r.store.putFixRoom({ ...row, state: "denied" });
    r.svc.onMessage(r.msg("gaber", done));
    expect(r.alerts).toHaveLength(3);
  });

  it("the host's own person hears its room's milestones; its own task lines stay quiet", () => {
    const r = receiver({ mode: "tracking", me: "gaber" });
    r.store.putFixRoom({
      team: TEAM,
      projectKey: KEY,
      conv: CONV,
      root: ROOT,
      repo: "acme/api",
      number: 7,
      roomId: ROOM_ID,
      hostLogin: "gaber",
      hosted: true,
      author: "gaber",
      state: "open",
      members: "[]",
      tasks: "[]",
      confirmed: 0,
      total: 0,
      lastSeq: 0,
      createdAt: 1,
    });
    r.svc.onMessage(r.msg("gaber", done));
    expect(r.alerts.map((a) => a.event)).toEqual(["done"]);
    const task: RoomMarker = {
      kind: "task",
      team: TEAM,
      changes: [{ n: 1, to: "done", by: "bob" }],
      confirmed: 0,
      total: 1,
    };
    expect(r.svc.onMessage(r.msg("gaber", task))).toEqual({ handled: true, quiet: true });
    expect(r.alerts).toHaveLength(1);
  });

  it("members: a host's list update replaces ours, and being added offers again", async () => {
    const r = receiver({ mode: "tracking" });
    r.hold("joined", ["me", "sara"]);
    r.svc.onMessage(
      r.msg("gaber", {
        kind: "members",
        team: TEAM,
        members: ["me", "sara", "omar"],
        added: ["omar"],
        removed: [],
      }),
    );
    expect(JSON.parse(r.store.fixRoom(TEAM)?.members ?? "[]")).toEqual(["me", "sara", "omar"]);
    expect(r.alerts).toEqual([]);
    // Someone who is not the host cannot change it.
    expect(
      r.svc.onMessage(
        r.msg("sara", {
          kind: "members",
          team: TEAM,
          members: ["sara"],
          added: [],
          removed: ["me"],
        }),
      ).handled,
    ).toBe(false);
    expect(r.store.fixRoom(TEAM)?.state).toBe("joined");
  });

  it("members: added to a room we never saw an offer for puts the offer from the thread's open", async () => {
    const r = receiver({ mode: "tracking" });
    // The open did not name me.
    r.svc.onMessage(r.msg("gaber", r.open({ members: ["sara"] })));
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
    r.svc.onMessage(
      r.msg("gaber", {
        kind: "members",
        team: TEAM,
        members: ["sara", "me"],
        added: ["me"],
        removed: [],
      }),
    );
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toMatchObject({ state: "offered", hostLogin: "gaber" });
    expect(r.alerts.map((a) => a.event)).toEqual(["added"]);
  });

  it("members: a member list from someone who is not the open's host never makes an offer", async () => {
    const r = receiver({ mode: "tracking" });
    r.svc.onMessage(r.msg("gaber", r.open({ members: ["sara"] })));
    r.svc.onMessage(
      r.msg("sara", { kind: "members", team: TEAM, members: ["me"], added: ["me"], removed: [] }),
    );
    await r.flush();
    expect(r.store.fixRoom(TEAM)).toBeUndefined();
  });

  it("members: being removed takes our access away like a fix-denied removed", async () => {
    const r = receiver({ mode: "tracking" });
    r.hold("joined", ["me", "sara"]);
    r.svc.onMessage(
      r.msg("gaber", {
        kind: "members",
        team: TEAM,
        members: ["sara"],
        added: [],
        removed: ["me"],
      }),
    );
    await r.flush();
    expect(r.store.fixRoom(TEAM)?.state).toBe("denied");
    // The revoke wrote over the fresh row, not a stale one: the new list survived.
    expect(JSON.parse(r.store.fixRoom(TEAM)?.members ?? "[]")).toEqual(["sara"]);
  });

  it("PrView carries fixRoom with confirmed/total from the last marker", () => {
    const r = receiver({ mode: "tracking" });
    r.hold();
    r.svc.onMessage(
      r.msg("gaber", {
        kind: "filed",
        team: TEAM,
        by: "bob",
        tasks: [1, 2],
        confirmed: 0,
        total: 2,
      }),
    );
    r.svc.onMessage(r.msg("gaber", { kind: "done", team: TEAM, confirmed: 2, total: 2 }));
    expect(r.svc.viewFor(CONV, ROOT)).toMatchObject({ confirmed: 2, total: 2, team: TEAM });
  });
});
