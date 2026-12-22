import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ConversationRow,
  createSqliteCollabStore,
  type FixRoomRow,
  type FixSessionRow,
} from "./store.js";

const CONV = "conv".padEnd(22, "x");
const ROOT = "root".padEnd(22, "x");
const TEAM = "fix-acme-api-412";
const conv = (): ConversationRow => ({
  id: CONV,
  kind: "direct",
  members: ["alice", "bob"],
  creator: "alice",
  createdAt: 1,
  readSeq: 0,
});
const room = (over: Partial<FixRoomRow> = {}): FixRoomRow => ({
  team: TEAM,
  projectKey: "proj",
  conv: CONV,
  root: ROOT,
  repo: "acme/api",
  number: 412,
  roomId: "room-1",
  hostLogin: "alice",
  hosted: true,
  author: "bob",
  state: "open",
  members: "[]",
  tasks: "[]",
  confirmed: 0,
  total: 0,
  lastSeq: 0,
  createdAt: 1,
  ...over,
});
const session = (over: Partial<FixSessionRow> = {}): FixSessionRow => ({
  sessionId: "s1",
  team: TEAM,
  side: "host",
  memberName: "agent",
  bearer: "b",
  guardSecret: "g",
  dir: "/tmp/x",
  state: "pending-guard",
  createdAt: 1,
  ...over,
});

const opened: ReturnType<typeof createSqliteCollabStore>[] = [];
function openStore(file: string): ReturnType<typeof createSqliteCollabStore> {
  const s = createSqliteCollabStore(file);
  opened.push(s);
  return s;
}

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collab-v20-"));
  path = join(dir, "collab.db");
});
afterEach(() => {
  for (const s of opened.splice(0)) {
    try {
      s.close();
    } catch {
      // already closed by the test
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("fix rooms (schema v20)", () => {
  it("migrates v19 to v20 keeping pr_threads rows", () => {
    const first = openStore(path);
    first.putConversation(conv());
    first.putPrThread({
      conv: CONV,
      root: ROOT,
      repo: "acme/api",
      number: 412,
      title: "Fix sync",
      mode: "tracking",
      offeredBy: "",
      gh: "",
      ghState: "unknown",
      checkedAt: 0,
      status: "waiting-review",
      turn: "me",
      round: 1,
      author: "bob",
      manual: "",
      events: "[]",
    });
    first.close();
    const raw = new DatabaseSync(path);
    raw.exec(
      "DROP TABLE fix_rooms; DROP TABLE fix_room_members; DROP TABLE fix_room_joins; DROP TABLE fix_sessions; PRAGMA user_version = 19;",
    );
    raw.close();
    const s = openStore(path);
    expect(s.prThreads()).toHaveLength(1);
    s.putFixRoom(room());
    expect(s.fixRooms()).toHaveLength(1);
    const check = new DatabaseSync(path);
    expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: 20 });
    check.close();
  });

  it("repairs a v20 database that lost the tables", () => {
    openStore(path).close();
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE fix_rooms; DROP TABLE fix_sessions");
    raw.close();
    const s = openStore(path);
    s.putFixRoom(room());
    s.putFixSession(session());
    expect(s.fixRooms()).toHaveLength(1);
    expect(s.fixSessions()).toHaveLength(1);
  });

  it("stores, reads and deletes a room, hosted as a boolean, hostLogin lowercased", () => {
    const s = openStore(path);
    expect(s.fixRoom(TEAM)).toBeUndefined();
    s.putFixRoom(room({ hostLogin: "Alice" }));
    expect(s.fixRoom(TEAM)).toEqual(room({ hostLogin: "alice" }));
    s.putFixRoom(room({ hosted: false, state: "closed", confirmed: 2 }));
    expect(s.fixRoom(TEAM)).toMatchObject({ hosted: false, state: "closed", confirmed: 2 });
    expect(s.fixRooms()).toHaveLength(1);
    s.deleteFixRoom(TEAM);
    expect(s.fixRoom(TEAM)).toBeUndefined();
  });

  it("fixRoomFor finds by conv and root", () => {
    const s = openStore(path);
    s.putFixRoom(room());
    expect(s.fixRoomFor(CONV, ROOT)?.team).toBe(TEAM);
    expect(s.fixRoomFor(CONV, "other")).toBeUndefined();
  });

  it("a second room for the same conv/root is refused", () => {
    const s = openStore(path);
    s.putFixRoom(room());
    expect(() => s.putFixRoom(room({ team: "fix-other" }))).toThrow();
    expect(s.fixRooms()).toHaveLength(1);
  });

  it("setFixRoomMembers replaces and lowercases", () => {
    const s = openStore(path);
    s.setFixRoomMembers(TEAM, ["Gaber", "gaber", "Me"]);
    expect(s.fixRoomMembers(TEAM)).toEqual(["gaber", "me"]);
    s.setFixRoomMembers(TEAM, ["Zed"]);
    expect(s.fixRoomMembers(TEAM)).toEqual(["zed"]);
    s.setFixRoomMembers(TEAM, []);
    expect(s.fixRoomMembers(TEAM)).toEqual([]);
  });

  it("deleteFixRoom leaves partyline_members untouched", () => {
    const s = openStore(path);
    s.putFixRoom(room());
    s.putPartylineMember({
      team: TEAM,
      name: "gaber",
      token: "t",
      login: "gaber",
      agentId: "a1",
      createdAt: 1,
    });
    s.deleteFixRoom(TEAM);
    expect(s.partylineMembers().filter((m) => m.team === TEAM)).toHaveLength(1);
  });

  it("deleteFixRoom drops its members, join and sessions, so a reopened room starts clean", () => {
    const s = openStore(path);
    s.putFixRoom(room());
    s.setFixRoomMembers(TEAM, ["gaber"]);
    s.putFixRoomJoin({
      team: TEAM,
      hostLogin: "Alice",
      agentToken: "a",
      userToken: "u",
      joinedAt: 5,
    });
    s.putFixSession(session());
    s.putFixSession(session({ sessionId: "s2", team: "fix-other" }));
    s.deleteFixRoom(TEAM);
    s.putFixRoom(room());
    expect(s.fixRoomMembers(TEAM)).toEqual([]);
    expect(s.fixRoomJoin(TEAM)).toBeUndefined();
    expect(s.fixSessions(TEAM)).toEqual([]);
    expect(s.fixSessions("fix-other")).toHaveLength(1);
  });

  it("stores joins and sessions, filtering sessions by team", () => {
    const s = openStore(path);
    s.putFixRoomJoin({
      team: TEAM,
      hostLogin: "alice",
      agentToken: "a",
      userToken: "u",
      joinedAt: 5,
    });
    expect(s.fixRoomJoin(TEAM)).toEqual({
      team: TEAM,
      hostLogin: "alice",
      agentToken: "a",
      userToken: "u",
      joinedAt: 5,
    });
    s.deleteFixRoomJoin(TEAM);
    expect(s.fixRoomJoin(TEAM)).toBeUndefined();

    s.putFixSession(session());
    s.putFixSession(session({ sessionId: "s2", team: "fix-other", side: "member" }));
    expect(s.fixSessions()).toHaveLength(2);
    expect(s.fixSessions(TEAM).map((x) => x.sessionId)).toEqual(["s1"]);
    s.putFixSession(session({ state: "active" }));
    expect(s.fixSessions(TEAM)[0]?.state).toBe("active");
    s.deleteFixSession("s1");
    expect(s.fixSessions(TEAM)).toEqual([]);
  });
});
