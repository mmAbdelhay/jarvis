import { type Contact, parseRoomMarker, type Role } from "@jarvis/core";
import { type CollabStore, createSqliteCollabStore } from "@jarvis/platform";
import { beforeEach, describe, expect, it } from "vitest";
import { createFixRoomsService, type FixRoomsService } from "./fix-rooms.js";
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

function harness() {
  const store: CollabStore = createSqliteCollabStore(":memory:");
  const sent: { text: string; thread: string }[] = [];
  const denied: string[] = [];
  const closed: string[] = [];
  const listeners = new Set<(login: string, team: string) => void>();
  let at = 10;
  let closeFails = false;
  let sendFails = false;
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
  };
  const svc: FixRoomsService = createFixRoomsService({
    store,
    rooms,
    api: { createRoom: async () => ({ kind: "ok", value: ROOM_ID }) },
    self: () => "me",
    now: () => 99,
    send: async ({ text, thread }) => {
      if (sendFails) throw new Error("offline");
      sent.push({ text, thread });
    },
    projectKeyOf: async (repo) => (repo === "acme/api" ? KEY : undefined),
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
      api: { createRoom: async () => ({ kind: "ok", value: ROOM_ID }) },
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
      api: { createRoom: async () => ({ kind: "ok", value: ROOM_ID }) },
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
