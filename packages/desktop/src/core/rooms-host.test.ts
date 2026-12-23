import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Contact, Role } from "@jarvis/core";
import { createPartyline } from "@jarvis/partyline-host";
import { createSqliteCollabStore } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { partylineBundlePath } from "../partyline-bundle.js";
import {
  createRoomsHost,
  fixTeamName,
  loadPartylineBundle,
  memberName,
  type RoomsHost,
  teamName,
} from "./rooms-host.js";
import { createRoomsApi } from "./rooms-api.js";

const KEY = "github.com/acme/app";
const repoRoot = join(import.meta.dirname, "..", "..", "..", "..");

const contact = (roles: Record<string, Role>, over: Partial<Contact> = {}): Contact => ({
  login: "gaber",
  displayLogin: "GaBer",
  fp: "SHA256:abc",
  mbox: "0123456789abcdef0123456789abcdef",
  state: "active",
  roles,
  addedAt: 1,
  ...over,
});

async function initialize(port: number, token: string): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "0" },
      },
    }),
  });
  await res.text();
  return res.status;
}

describe("rooms host", () => {
  let dir: string;
  let store: ReturnType<typeof createSqliteCollabStore>;
  let hosts: RoomsHost[];
  let projects: { name: string; key?: string }[];
  const make = (over: { off?: string } = {}): RoomsHost => {
    const host = createRoomsHost({
      store,
      dbPath: join(dir, "partyline", "rooms.db"),
      load: async () => ({ createPartyline }),
      projects: async () => projects,
      now: () => 5,
      ...over,
    });
    hosts.push(host);
    return host;
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rooms-host-"));
    store = createSqliteCollabStore(join(dir, "collab.db"));
    hosts = [];
    projects = [{ name: "app", key: KEY }];
  });
  afterEach(async () => {
    for (const h of hosts) await h.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("uses the fixed team and member names", async () => {
    const host = make();
    const team = await host.ensureTeam(KEY);
    expect(team).toMatch(/^j-[0-9a-f]{12}$/);
    expect(team).toBe(teamName(KEY));
    expect(memberName("gaber", "claude")).toBe("gaber-claude");
    expect(memberName("GaBer", "Claude Code!")).toMatch(/^gaber-claude-code--[0-9a-f]{6}$/);
    expect(memberName("x", "a".repeat(80))).toHaveLength(40);
    expect(memberName("x", "a b")).not.toBe(memberName("x", "a-b"));
    expect(memberName("x", "a".repeat(80))).not.toBe(memberName("x", "a".repeat(81)));
    const token = await host.localMember(KEY, "jarvis");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(store.partylineMembers()[0]).toMatchObject({ team, login: null, agentId: "jarvis" });
  });

  it("starts lazily, with the db directory private", async () => {
    const host = make();
    expect(host.port()).toBeUndefined();
    await host.ensureTeam(KEY);
    expect(host.port()).toBeGreaterThan(0);
    // Windows has no POSIX permission bits.
    if (process.platform !== "win32") {
      expect(statSync(join(dir, "partyline")).mode & 0o777).toBe(0o700);
    }
  });

  it("is off when collab.db failed to open", async () => {
    const host = make({ off: "no database" });
    await expect(host.ensureTeam(KEY)).rejects.toThrow(/off/);
    await expect(host.handleJoin(contact({ [KEY]: "agent-chat" }), KEY)).resolves.toEqual({
      ok: false,
      reason: "no-project",
    });
    expect(host.port()).toBeUndefined();
  });

  it("joins with agent-chat, idempotently", async () => {
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    const host = make();
    const a = await host.handleJoin(contact({ [KEY]: "agent-chat" }), KEY);
    const b = await host.handleJoin(contact({ [KEY]: "agent-chat" }), KEY);
    expect(a).toEqual({
      ok: true,
      team: teamName(KEY),
      members: [
        { name: "gaber-agent", token: expect.stringMatching(/^[0-9a-f]{64}$/) },
        // R-A2-1: the person's own member, so a "post as me" is labelled as a human.
        { name: "gaber-user", token: expect.stringMatching(/^[0-9a-f]{64}$/) },
      ],
    });
    const [agent, user] = (a as { members: { token: string }[] }).members;
    expect(agent?.token).not.toBe(user?.token);
    expect(b).toEqual(a);
    expect(
      await initialize(
        host.port() as number,
        (a as { members: { token: string }[] }).members[0]?.token ?? "",
      ),
    ).toBe(200);
  });

  it("host.user is this Jarvis's own person, never an agent's member", async () => {
    const host = make();
    const user = await host.localUser(KEY);
    expect(user).toMatch(/^[0-9a-f]{64}$/);
    expect(await host.localUser(KEY)).toBe(user);
    // An agent whose id is "user" gets a different member, not host.user's token.
    const agent = await host.localMember(KEY, "user");
    expect(agent).not.toBe(user);
    const names = store.partylineMembers().map((m) => m.name);
    expect(names).toContain("host.user");
    expect(names.filter((n) => n === "host.user")).toHaveLength(1);
    expect(await initialize(host.port() as number, user)).toBe(200);
  });

  it("revoking a contact removes both its agent and its person member", async () => {
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    const host = make();
    const joined = await host.handleJoin(contact({}), KEY);
    const tokens = (joined as { members: { token: string }[] }).members.map((m) => m.token);
    store.upsertContact(contact({ [KEY]: "chat" }));
    await host.reconcile();
    for (const t of tokens) expect(await initialize(host.port() as number, t)).toBe(401);
  });

  it("lists its rooms (titled, newest first, capped) only to a contact allowed to join", async () => {
    const host = make();
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    expect(await host.roomsFor(contact({}), KEY)).toEqual({ ok: true, rooms: [] });
    const user = await host.localUser(KEY);
    const url = `http://127.0.0.1:${host.port()}/mcp`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${user}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "create_room", arguments: {} },
      }),
    });
    const roomId = /[0-9a-f]{32}/.exec(await res.text())?.[0] as string;
    store.putRoomBinding({ projectKey: KEY, roomId, title: "design-sync", createdAt: 1 });
    const out = await host.roomsFor(contact({}), KEY);
    expect(out).toEqual({
      ok: true,
      rooms: [
        {
          id: roomId,
          title: "design-sync",
          lastActivity: expect.any(String),
          lastSeq: 0,
          closed: false,
        },
      ],
    });
    store.upsertContact(contact({ [KEY]: "chat" }));
    expect(await host.roomsFor(contact({}), KEY)).toEqual({ ok: false, reason: "no-role" });
    store.upsertContact(contact({ [KEY]: "agent-chat", "github.com/x/y": "agent-chat" }));
    expect(await host.roomsFor(contact({}), "github.com/x/y")).toEqual({
      ok: false,
      reason: "no-project",
    });
  });

  it("denies without the role, with a lower role, a blocked contact, or no project", async () => {
    const host = make();
    store.upsertContact(contact({ [KEY]: "chat" }));
    expect(await host.handleJoin(contact({}), KEY)).toEqual({ ok: false, reason: "no-role" });
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    expect(await host.handleJoin(contact({}), "github.com/acme/other")).toEqual({
      ok: false,
      reason: "no-role",
    });
    store.upsertContact(contact({ [KEY]: "agent-chat", "github.com/acme/other": "agent-chat" }));
    expect(await host.handleJoin(contact({}), "github.com/acme/other")).toEqual({
      ok: false,
      reason: "no-project",
    });
    store.upsertContact(contact({ [KEY]: "agent-chat" }, { state: "blocked" }));
    expect(await host.handleJoin(contact({}), KEY)).toEqual({ ok: false, reason: "no-role" });
    expect(host.port()).toBeUndefined();
  });

  it("fires members-changed on a join and on a revoke", async () => {
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    const host = make();
    const seen: string[] = [];
    host.onMembersChanged((key) => seen.push(key));
    await host.handleJoin(contact({}), KEY);
    expect(seen).toEqual([KEY]);
    await host.revoke("gaber", KEY);
    expect(seen).toEqual([KEY, KEY]);
  });

  it("revokes: the token gets 401 and revoked fires", async () => {
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    const host = make();
    const seen: [string, string][] = [];
    host.onRevoked((login, key) => seen.push([login, key]));
    const joined = await host.handleJoin(contact({}), KEY);
    const token = (joined as { members: { token: string }[] }).members[0]?.token ?? "";
    const local = await host.localMember(KEY, "jarvis");
    const port = host.port() as number;
    expect(await initialize(port, token)).toBe(200);
    await host.revoke("GaBer", KEY);
    expect(await initialize(port, token)).toBe(401);
    expect(await initialize(port, local)).toBe(200);
    expect(store.partylineMembers().map((m) => m.login)).toEqual([null]);
    expect(seen).toEqual([["gaber", KEY]]);
    // No member rows left: still announced, so open tunnel streams of the contact are reset.
    await host.revoke("gaber", KEY);
    expect(seen).toHaveLength(2);
  });

  it("a revoke does not touch a member re-stored with a new token while it awaited", async () => {
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    const host = make();
    const seen: string[] = [];
    host.onRevoked((login) => seen.push(login));
    await host.handleJoin(contact({}), KEY);
    const olds = store.partylineMembers();
    expect(olds).toHaveLength(2);
    const pending = host.revoke("gaber", KEY);
    olds.forEach((old, i) => {
      store.putPartylineMember({ ...old, token: String(i).repeat(64) });
    });
    await pending;
    expect(seen).toEqual([]);
    expect(store.partylineMembers().map((m) => m.token)).toEqual(["0".repeat(64), "1".repeat(64)]);
  });

  it("keeps tokens across a restart", async () => {
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    const first = make();
    const joined = await first.handleJoin(contact({}), KEY);
    const token = (joined as { members: { token: string }[] }).members[0]?.token ?? "";
    const local = await first.localMember(KEY, "jarvis");
    await first.close();
    const second = make();
    // Lazy: nothing listens until the first call.
    expect(second.port()).toBeUndefined();
    expect(await second.ensureTeam(KEY)).toBe(teamName(KEY));
    const port = second.port() as number;
    expect(await initialize(port, token)).toBe(200);
    expect(await initialize(port, local)).toBe(200);
    expect(await second.localMember(KEY, "jarvis")).toBe(local);
  });

  it("denies a join whose role was downgraded while projects() was pending", async () => {
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const host = createRoomsHost({
      store,
      dbPath: join(dir, "partyline", "rooms.db"),
      load: async () => ({ createPartyline }),
      projects: async () => {
        await gate;
        return projects;
      },
      now: () => 5,
    });
    hosts.push(host);
    const joining = host.handleJoin(contact({ [KEY]: "agent-chat" }), KEY);
    store.setRole("gaber", KEY, "chat");
    release();
    expect(await joining).toEqual({ ok: false, reason: "no-role" });
    expect(store.partylineMembers()).toEqual([]);
  });

  it("reconcile drops members whose role or contact is gone, now and after a restart", async () => {
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    store.upsertContact(contact({ [KEY]: "agent-chat" }, { login: "sara", displayLogin: "Sara" }));
    const host = make();
    const seen: string[] = [];
    host.onRevoked((login) => seen.push(login));
    const gaber = await host.handleJoin(contact({}), KEY);
    const sara = await host.handleJoin(contact({}, { login: "sara" }), KEY);
    const tok = (r: unknown): string =>
      (r as { members: { token: string }[] }).members[0]?.token ?? "";
    const port = host.port() as number;
    await host.reconcile();
    expect(seen).toEqual([]);
    store.setRole("gaber", KEY, "chat");
    await host.reconcile();
    expect(seen).toEqual(["gaber"]);
    expect(await initialize(port, tok(gaber))).toBe(401);
    expect(await initialize(port, tok(sara))).toBe(200);
    await host.close();
    // Withdrawn while the host was down: gone on the next start.
    store.removeContact("sara");
    const again = make();
    await again.ensureTeam(KEY);
    expect(await initialize(again.port() as number, tok(sara))).toBe(401);
    expect(store.partylineMembers()).toEqual([]);
  });

  it("a throwing revoked listener does not break revoke", async () => {
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    const lines: string[] = [];
    const host = createRoomsHost({
      store,
      dbPath: join(dir, "partyline", "rooms.db"),
      load: async () => ({ createPartyline }),
      projects: async () => projects,
      now: () => 5,
      log: (l) => lines.push(l),
    });
    hosts.push(host);
    host.onRevoked(() => {
      throw new Error("boom");
    });
    const seen: string[] = [];
    host.onRevoked((login) => seen.push(login));
    await host.handleJoin(contact({}), KEY);
    await expect(host.revoke("gaber")).resolves.toBeUndefined();
    expect(seen).toEqual(["gaber"]);
    expect(lines.join("\n")).toContain("boom");
  });

  it("rejects calls after close and drops invalid stored rows on start", async () => {
    store.putPartylineTeam(KEY, teamName(KEY), 1);
    store.putPartylineMember({
      team: teamName(KEY),
      name: "Bad Name",
      token: "secret-token",
      login: null,
      agentId: "x",
      createdAt: 1,
    });
    const lines: string[] = [];
    const host = createRoomsHost({
      store,
      dbPath: join(dir, "partyline", "rooms.db"),
      load: async () => ({ createPartyline }),
      projects: async () => projects,
      now: () => 5,
      log: (l) => lines.push(l),
    });
    hosts.push(host);
    await host.ensureTeam(KEY);
    expect(store.partylineMembers()).toEqual([]);
    expect(lines.join("\n")).toContain("Bad Name");
    expect(lines.join("\n")).not.toContain("secret-token");
    await host.close();
    await expect(host.ensureTeam(KEY)).rejects.toThrow("rooms-closed");
    await expect(host.handleJoin(contact({}), KEY)).rejects.toThrow("rooms-closed");
  });

  describe("fix teams", () => {
    const REF = { repo: "acme/app", number: 7 };
    const ROOM = "a".repeat(32);
    const tok = (r: unknown): string[] =>
      (r as { members: { token: string }[] }).members.map((m) => m.token);
    const fixRoom = (state: "open" | "closed" = "open", hosted = true): string => {
      const team = fixTeamName(KEY, REF);
      store.putFixRoom({
        team,
        projectKey: KEY,
        conv: "c",
        root: "r",
        repo: REF.repo,
        number: REF.number,
        roomId: ROOM,
        hostLogin: "me",
        hosted,
        author: "gaber",
        state,
        members: "[]",
        tasks: "[]",
        confirmed: 0,
        total: 0,
        lastSeq: 0,
        createdAt: 1,
      });
      return team;
    };
    const chosen = (): Contact => {
      store.upsertContact(contact({ [KEY]: "agent-chat" }));
      store.upsertContact(
        contact({ [KEY]: "agent-chat" }, { login: "sara", displayLogin: "Sara" }),
      );
      return contact({ [KEY]: "agent-chat" });
    };

    it("names a fix team deterministically, apart from the project team", () => {
      const team = fixTeamName(KEY, REF);
      expect(team).toMatch(/^j-[0-9a-f]{12}$/);
      expect(team).toBe(fixTeamName(KEY, { repo: "ACME/app", number: 7 }));
      expect(team).not.toBe(fixTeamName(KEY, { repo: "acme/app", number: 8 }));
      expect(team).not.toBe(teamName(KEY));
      expect(team).toBe(teamName(`${KEY}#acme/app#7`));
    });

    it("names a session member host.fx-<8 hex of sha256(sessionId)>, never the raw id", async () => {
      const team = fixRoom();
      const host = make();
      const m = await host.fixSessionMember(team, "session-abc-123");
      const hex = createHash("sha256").update("session-abc-123").digest("hex").slice(0, 8);
      expect(m.name).toBe(`host.fx-${hex}`);
      expect(store.partylineMembers()[0]?.agentId).toBe("fx:session-abc-123");
    });

    it("a role lowered with no revoke call is un-chosen on start; a later raise does not restore it", async () => {
      const c = chosen();
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber", "sara"]);
      store.upsertContact(
        contact({ [KEY]: "agent-chat" }, { login: "sara", displayLogin: "Sara" }),
      );
      store.setRole("gaber", KEY, "chat");
      const host = make();
      const fix: [string, string][] = [];
      host.onFixRevoked((l, t) => fix.push([l, t]));
      await host.warm();
      expect(fix).toEqual([["gaber", team]]);
      expect(store.fixRoomMembers(team)).toEqual(["sara"]);
      store.setRole("gaber", KEY, "agent-chat");
      expect(await host.fixJoin(c, team)).toEqual({ ok: false, reason: "not-member" });
    });

    it("reconcile un-chooses a login whose role dropped or who was removed", async () => {
      chosen();
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber"]);
      const host = make();
      await host.warm();
      const fix: [string, string][] = [];
      host.onFixRevoked((l, t) => fix.push([l, t]));
      store.removeContact("gaber");
      await host.reconcile();
      expect(fix).toEqual([["gaber", team]]);
      expect(store.fixRoomMembers(team)).toEqual([]);
    });

    it("reconcile drops project and fix members of a removed project and keeps a listed project's", async () => {
      const Q = "github.com/acme/other";
      projects = [
        { name: "app", key: KEY },
        { name: "other", key: Q },
      ];
      const c = contact({ [KEY]: "agent-chat", [Q]: "agent-chat" });
      store.upsertContact(c);
      const fixOf = (key: string, number: number): string => {
        const team = fixTeamName(key, { repo: "acme/app", number });
        store.putFixRoom({
          team,
          projectKey: key,
          conv: `c${number}`,
          root: `r${number}`,
          repo: "acme/app",
          number,
          roomId: ROOM,
          hostLogin: "me",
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
        store.setFixRoomMembers(team, ["gaber"]);
        return team;
      };
      const fixP = fixOf(KEY, 1);
      const fixQ = fixOf(Q, 2);
      const host = make();
      const projTokens = tok(await host.handleJoin(c, KEY));
      const projQTokens = tok(await host.handleJoin(c, Q));
      const fixPTokens = tok(await host.fixJoin(c, fixP));
      const fixQTokens = tok(await host.fixJoin(c, fixQ));
      const proj: [string, string][] = [];
      const fix: [string, string][] = [];
      host.onRevoked((l, p) => proj.push([l, p]));
      host.onFixRevoked((l, t) => fix.push([l, t]));
      await host.reconcile();
      expect([proj, fix]).toEqual([[], []]);
      projects = [{ name: "other", key: Q }];
      await host.reconcile();
      expect(proj).toEqual([["gaber", KEY]]);
      expect(fix).toEqual([["gaber", fixP]]);
      const port = host.port() as number;
      for (const t of [...projTokens, ...fixPTokens]) expect(await initialize(port, t)).toBe(401);
      for (const t of [...projQTokens, ...fixQTokens]) expect(await initialize(port, t)).toBe(200);
      expect(store.partylineMembers().map((m) => m.team)).not.toContain(fixP);
      expect(store.partylineMembers().some((m) => m.team === fixQ)).toBe(true);
      // a failed project read drops nothing
      projects = [];
      const failing = createRoomsHost({
        store,
        dbPath: join(dir, "partyline", "rooms.db"),
        load: async () => ({ createPartyline }),
        projects: async () => {
          throw new Error("x");
        },
        now: () => 5,
      });
      await failing.reconcile();
      expect(store.partylineMembers().some((m) => m.team === fixQ)).toBe(true);
    });

    it("fixUser, fixViewer and setFixMembers refuse a project team or an unknown team", async () => {
      const host = make();
      const proj = await host.ensureTeam(KEY);
      await expect(host.fixUser(proj)).rejects.toThrow();
      await expect(host.fixViewer(proj)).rejects.toThrow();
      await expect(host.setFixMembers(proj, [])).rejects.toThrow();
      await expect(host.fixUser("j-000000000000")).rejects.toThrow();
    });

    it("dropFixTeam removes every member of the team, the room and the stored rows", async () => {
      const host = make();
      const team = await host.ensureFixTeam({ projectKey: KEY, ref: REF });
      await host.fixUser(team);
      fixRoom();
      store.setFixRoomMembers(team, ["gaber"]);
      expect(store.partylineMembers().some((m) => m.team === team)).toBe(true);
      await host.dropFixTeam(team);
      expect(store.partylineMembers().some((m) => m.team === team)).toBe(false);
      expect(store.fixRoom(team)).toBeUndefined();
      expect(store.fixRoomMembers(team)).toEqual([]);
      await expect(host.dropFixTeam(await host.ensureTeam(KEY))).rejects.toThrow();
    });

    it("activateFixSession refuses a closed room", async () => {
      const team = fixRoom("closed");
      const host = make();
      const m = await host.fixSessionMember(team, "s1");
      store.putFixSession({
        sessionId: "s1",
        team,
        side: "host",
        memberName: m.name,
        bearer: m.token,
        guardSecret: "g",
        dir: "/x",
        state: "active",
        createdAt: 1,
      });
      await expect(host.activateFixSession(team, "s1")).rejects.toThrow();
    });

    it("fixJoin refuses a contact with agent-chat who was not chosen", async () => {
      const c = chosen();
      const team = fixRoom();
      const host = make();
      await host.ensureFixTeam({ projectKey: KEY, ref: REF });
      expect(await host.fixJoin(c, team)).toEqual({ ok: false, reason: "not-member" });
      expect(store.partylineMembers()).toEqual([]);
      // and never creates a team for an unknown one
      expect(await host.fixJoin(c, "j-000000000000")).toEqual({ ok: false, reason: "not-member" });
    });

    it("fixJoin refuses a chosen contact below agent-chat", async () => {
      store.upsertContact(contact({ [KEY]: "chat" }));
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber"]);
      const host = make();
      expect(await host.fixJoin(contact({ [KEY]: "agent-chat" }), team)).toEqual({
        ok: false,
        reason: "no-role",
      });
      expect(store.partylineMembers()).toEqual([]);
    });

    it("fixJoin mints <login>-agent then <login>-user on the fix team, distinct from the project team tokens", async () => {
      const c = chosen();
      const team = fixRoom();
      store.setFixRoomMembers(team, ["GaBer"]);
      const host = make();
      const fix = await host.fixJoin(c, team);
      const proj = await host.handleJoin(c, KEY);
      expect(fix).toMatchObject({ ok: true, team });
      expect((fix as { members: { name: string }[] }).members.map((m) => m.name)).toEqual([
        "gaber-agent",
        "gaber-user",
      ]);
      for (const t of tok(fix)) expect(tok(proj)).not.toContain(t);
      expect(tok(await host.fixJoin(c, team))).toEqual(tok(fix));
      const port = host.port() as number;
      expect(await initialize(port, tok(fix)[0] as string)).toBe(200);
    });

    it("fixJoin on a closed room is refused", async () => {
      const c = chosen();
      const team = fixRoom("closed");
      store.setFixRoomMembers(team, ["gaber"]);
      const host = make();
      expect(await host.fixJoin(c, team)).toEqual({ ok: false, reason: "closed" });
    });

    it("fixJoin re-decides after projects() awaits", async () => {
      const c = chosen();
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber"]);
      const host = make();
      projects = [{ name: "app", key: KEY }];
      const join = host.fixJoin(c, team);
      store.setFixRoomMembers(team, []);
      expect(await join).toEqual({ ok: false, reason: "not-member" });
      expect(store.partylineMembers()).toEqual([]);
    });

    it("setFixMembers dropping a login removes both members and fires onFixRevoked, never onRevoked", async () => {
      const c = chosen();
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber", "sara"]);
      const host = make();
      const fix: [string, string][] = [];
      const proj: string[] = [];
      host.onFixRevoked((l, t) => fix.push([l, t]));
      host.onRevoked((l) => proj.push(l));
      const joined = await host.fixJoin(c, team);
      const projJoin = await host.handleJoin(c, KEY);
      await host.setFixMembers(team, ["sara"]);
      expect(store.fixRoomMembers(team)).toEqual(["sara"]);
      expect(fix).toEqual([["gaber", team]]);
      expect(proj).toEqual([]);
      const port = host.port() as number;
      expect(await initialize(port, tok(joined)[0] as string)).toBe(401);
      expect(await initialize(port, tok(joined)[1] as string)).toBe(401);
      // the project-room members are untouched
      expect(await initialize(port, tok(projJoin)[0] as string)).toBe(200);
    });

    it("stale drops fix members not chosen or below agent-chat", async () => {
      const c = chosen();
      store.upsertContact(
        contact({ [KEY]: "agent-chat" }, { login: "sara", displayLogin: "Sara" }),
      );
      store.upsertContact(
        contact({ [KEY]: "agent-chat" }, { login: "omar", displayLogin: "Omar" }),
      );
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber", "sara", "omar"]);
      const host = make();
      await host.fixJoin(c, team);
      await host.fixJoin(contact({}, { login: "sara" }), team);
      await host.fixJoin(contact({}, { login: "omar" }), team);
      await host.close();
      store.setRole("gaber", KEY, "chat");
      store.setFixRoomMembers(team, ["gaber", "omar"]); // sara un-chosen offline
      const again = make();
      await again.ensureTeam(KEY);
      expect(store.partylineMembers().map((m) => m.name)).toEqual(["omar-agent", "omar-user"]);
    });

    it("per-session member is added to partyline only on activateFixSession", async () => {
      const team = fixRoom();
      const host = make();
      await host.ensureFixTeam({ projectKey: KEY, ref: REF });
      const port = host.port() as number;
      const m = await host.fixSessionMember(team, "s1");
      expect(m.token).toMatch(/^[0-9a-f]{64}$/);
      expect(await host.fixSessionMember(team, "s1")).toEqual(m);
      expect(await initialize(port, m.token)).toBe(401);
      // no session row yet: refused
      await expect(host.activateFixSession(team, "s1")).rejects.toThrow();
      store.putFixSession({
        sessionId: "s1",
        team,
        side: "host",
        memberName: m.name,
        bearer: m.token,
        guardSecret: "g",
        dir: "/x",
        state: "pending-guard",
        createdAt: 1,
      });
      expect(await initialize(port, m.token)).toBe(401);
      await host.activateFixSession(team, "s1");
      expect(await initialize(port, m.token)).toBe(200);
    });

    it("a pending-guard session member is not re-added on restart, an active one is, an orphan is dropped", async () => {
      const team = fixRoom();
      const host = make();
      const pending = await host.fixSessionMember(team, "p1");
      const active = await host.fixSessionMember(team, "a1");
      await host.fixSessionMember(team, "o1");
      const row = (id: string, state: "pending-guard" | "active", name: string) =>
        store.putFixSession({
          sessionId: id,
          team,
          side: "host",
          memberName: name,
          bearer: "b",
          guardSecret: "g",
          dir: "/x",
          state,
          createdAt: 1,
        });
      row("p1", "pending-guard", pending.name);
      row("a1", "active", active.name);
      await host.close();
      const again = make();
      await again.warm();
      await again.ensureFixTeam({ projectKey: KEY, ref: REF });
      const port = again.port() as number;
      expect(await initialize(port, pending.token)).toBe(401);
      expect(await initialize(port, active.token)).toBe(200);
      expect(
        store
          .partylineMembers()
          .map((m) => m.agentId)
          .sort(),
      ).toEqual(["fx:a1", "fx:p1"]);
    });

    it("after a restart no fix-session token is live once sweep dropped every row", async () => {
      const team = fixRoom();
      const host = make();
      const m = await host.fixSessionMember(team, "a1");
      store.putFixSession({
        sessionId: "a1",
        team,
        side: "host",
        memberName: m.name,
        bearer: m.token,
        guardSecret: "g",
        dir: "/x",
        state: "active",
        createdAt: 1,
      });
      await host.activateFixSession(team, "a1");
      await host.close();
      // FixSessions.sweep: every row goes through dropFixSession before the host warms.
      const sweeper = make();
      for (const r of store.fixSessions()) await sweeper.dropFixSession(r.team, r.sessionId);
      await sweeper.close();
      const again = make();
      await again.warm();
      await again.ensureFixTeam({ projectKey: KEY, ref: REF });
      expect(await initialize(again.port() as number, m.token)).toBe(401);
      expect(store.partylineMembers().filter((x) => x.agentId?.startsWith("fx:"))).toEqual([]);
    });

    it("dropFixSession removes the member and its row", async () => {
      const team = fixRoom();
      const host = make();
      const m = await host.fixSessionMember(team, "s1");
      store.putFixSession({
        sessionId: "s1",
        team,
        side: "host",
        memberName: m.name,
        bearer: m.token,
        guardSecret: "g",
        dir: "/x",
        state: "active",
        createdAt: 1,
      });
      await host.activateFixSession(team, "s1");
      const port = host.port() as number;
      expect(await initialize(port, m.token)).toBe(200);
      await host.dropFixSession(team, "s1");
      expect(await initialize(port, m.token)).toBe(401);
      expect(store.partylineMembers()).toEqual([]);
      expect(store.fixSessions(team)).toEqual([]);
    });

    it("roomsFor and hosted never list a fix team", async () => {
      const c = chosen();
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber"]);
      const host = make();
      await host.fixJoin(c, team);
      expect(await host.hosted(KEY)).toBeUndefined();
      expect(await host.roomsFor(c, KEY)).toEqual({ ok: true, rooms: [] });
      await host.handleJoin(c, KEY);
      const h = await host.hosted(KEY);
      expect(h?.team).toBe(teamName(KEY));
      expect(h?.members).toEqual(["gaber-agent", "gaber-user"]);
    });

    it("revoke(login, projectKey) also removes that login from the project's fix teams", async () => {
      const c = chosen();
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber", "sara"]);
      const host = make();
      const fix: [string, string][] = [];
      const proj: [string, string][] = [];
      host.onFixRevoked((l, t) => fix.push([l, t]));
      host.onRevoked((l, k) => proj.push([l, k]));
      const joined = await host.fixJoin(c, team);
      await host.revoke("gaber", KEY);
      expect(await initialize(host.port() as number, tok(joined)[0] as string)).toBe(401);
      expect(fix).toEqual([["gaber", team]]);
      expect(proj).toEqual([["gaber", KEY]]);
      expect(store.fixRoomMembers(team)).toEqual(["sara"]);
    });

    it("a chosen member who never joined is un-chosen by a role drop, a later raise does not restore them", async () => {
      chosen();
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber"]);
      const host = make();
      const fix: [string, string][] = [];
      host.onFixRevoked((l, t) => fix.push([l, t]));
      store.setRole("gaber", KEY, "chat");
      await host.revoke("gaber", KEY);
      expect(fix).toEqual([["gaber", team]]);
      store.setRole("gaber", KEY, "agent-chat");
      const raised = store.contact("gaber") as Contact;
      expect(await host.fixJoin(raised, team)).toEqual({ ok: false, reason: "not-member" });
      expect(host.fixTeamsFor("gaber").size).toBe(0);
    });

    it("fixTeamsFor lists open rooms where the login is chosen and may join", () => {
      chosen();
      const team = fixRoom();
      store.setFixRoomMembers(team, ["gaber"]);
      const host = make();
      expect([...host.fixTeamsFor("GaBer")]).toEqual([team]);
      expect(host.fixTeamsFor("sara").size).toBe(0);
      store.setRole("gaber", KEY, "chat");
      expect(host.fixTeamsFor("gaber").size).toBe(0);
      store.setRole("gaber", KEY, "agent-chat");
      fixRoom("closed");
      expect(host.fixTeamsFor("gaber").size).toBe(0);
    });

    it("warm starts the server when only a fix room is stored", async () => {
      const host = make();
      await host.warm();
      expect(host.port()).toBeUndefined();
      fixRoom("closed");
      await host.warm();
      expect(host.port()).toBeUndefined();
      fixRoom("open");
      await host.warm();
      expect(host.port()).toBeTypeOf("number");
    });

    it("forwards partyline posts of fix teams only, and closes a fix room", async () => {
      const team = fixRoom();
      const host = make();
      const seen: [string, string][] = [];
      host.onFixPost((t, r) => seen.push([t, r]));
      await host.ensureFixTeam({ projectKey: KEY, ref: REF });
      const api = createRoomsApi({ timeoutMs: 3000 });
      const url = (): string => `http://127.0.0.1:${host.port()}/mcp`;
      const fixToken = await host.fixUser(team);
      const made = await api.createRoom(url(), fixToken);
      const roomId = (made as { value: string }).value;
      expect(await api.post(url(), fixToken, roomId, "hi")).toEqual({ kind: "ok", value: 1 });
      // a post on a project team is not a fix post
      const projToken = await host.localUser(KEY);
      const projRoom = (await api.createRoom(url(), projToken)) as { value: string };
      await api.post(url(), projToken, projRoom.value, "hi");
      await vi.waitFor(() => expect(seen).toEqual([[team, roomId]]));
      const viewer = await host.fixViewer(team);
      expect(viewer).not.toBe(fixToken);
      await expect(host.closeFixRoom(team, roomId)).rejects.toThrow(); // not the stored room id
      const row = store.fixRoom(team);
      if (row) store.putFixRoom({ ...row, roomId });
      // Structured waits only: a title that looks like one counts for nothing.
      await api.addTask(url(), fixToken, roomId, "first");
      await api.addTask(url(), fixToken, roomId, "tidy | waits for: #1");
      expect(await host.fixTaskWaits(team, roomId)).toEqual([]);
      await api.call(url(), fixToken, "update_task", {
        room: roomId,
        task: 2,
        action: "edit",
        waits_for: [1],
      });
      expect(await host.fixTaskWaits(team, roomId)).toEqual([1]);
      await api.call(url(), fixToken, "update_task", {
        room: roomId,
        task: 2,
        action: "edit",
        waits_for: [],
      });
      expect(await host.fixTaskWaits(team, roomId)).toEqual([]);
      await host.closeFixRoom(team, roomId);
      await expect(host.closeFixRoom("j-000000000000", roomId)).rejects.toThrow();
      await expect(host.closeFixRoom(team, "nope")).rejects.toThrow();
    });
  });

  it("loads the built bundle through partylineBundlePath", async () => {
    execFileSync("pnpm", ["--filter", "@jarvis/partyline-host", "bundle"], {
      cwd: repoRoot,
      stdio: "ignore",
      // pnpm is a .cmd shim on Windows, which only a shell can run.
      shell: process.platform === "win32",
    });
    const path = partylineBundlePath({ packaged: false, resourcesPath: "", devRoot: repoRoot });
    const module = await loadPartylineBundle(path);
    const pl = await module.createPartyline({
      dbPath: join(dir, "bundle", "rooms.db"),
      host: "127.0.0.1",
      port: 0,
    });
    pl.addTeam("j-bundle");
    expect(pl.addMember("j-bundle", "a-b")).toMatch(/^[0-9a-f]{64}$/);
    await pl.close();
  }, 60_000);
});
