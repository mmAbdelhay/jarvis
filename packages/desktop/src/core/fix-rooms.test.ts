import { type Contact, parseRoomMarker, type Role } from "@jarvis/core";
import { type CollabStore, createSqliteCollabStore } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFixRoomsService, diffTasks, type FixRoomsService } from "./fix-rooms.js";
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
    expect(await h.svc.openOptions({ conv: CONV, root: ROOT })).toEqual({ error: "no-project" });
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
    expect(await h.svc.fixEndpoint(team, "view")).toBeUndefined();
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
    const svc = createFixRoomsService({
      store,
      rooms: {
        onFixRevoked: () => () => undefined,
      } as never,
      api: {
        createRoom: async () => ({ kind: "ok", value: ROOM_ID }),
        tasks: async () => ({ kind: "ok", value: [] }),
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
    await vi.advanceTimersByTimeAsync(200);
    expect(markers()).toHaveLength(1);
  });

  it("no onPost falls back to a 30 s poll", async () => {
    const { h, team, markers } = await opened({ postEvents: false });
    h.setBoard([task(1)]);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(markers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_500);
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
    expect(a.markers()).toHaveLength(1);
    a.h.svc.close();
    const b = await opened({ hasPostEvents: false });
    b.h.setBoard([task(1)]);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(b.markers()).toHaveLength(1);
    b.h.svc.close();
  });
});
