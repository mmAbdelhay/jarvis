import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Contact } from "@jarvis/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSqliteCollabStore, ROOM_MESSAGE_CACHE_MAX } from "./store.js";

const contact = (over: Partial<Contact> = {}): Contact => ({
  login: "gaber",
  displayLogin: "GaBer",
  name: "Gaber",
  fp: "SHA256:abc",
  mbox: "0123456789abcdef0123456789abcdef",
  state: "active",
  roles: { p1: "chat" },
  addedAt: 100,
  ...over,
});

describe("collab sqlite store", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "collab-store-"));
    path = join(dir, "nested", "collab.db");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("caches at most ROOM_MESSAGE_CACHE_MAX messages per room and keeps them after a leave", () => {
    const s = createSqliteCollabStore(path);
    const rows = Array.from({ length: ROOM_MESSAGE_CACHE_MAX + 25 }, (_, i) => ({
      host: "h",
      roomId: "r",
      seq: i + 1,
      sender: "x",
      text: `m${i + 1}`,
      at: i,
    }));
    s.putRoomMessages(rows);
    s.putRoomMessages([{ host: "", roomId: "r", seq: 1, sender: "y", text: "local", at: 1 }]);
    const kept = s.roomMessages("h", "r", 0, 5000);
    expect(kept).toHaveLength(ROOM_MESSAGE_CACHE_MAX);
    expect(kept[0]?.seq).toBe(26);
    expect(s.roomMessages("", "r", 0, 10)).toHaveLength(1);
    expect(s.roomMessages("h", "r", 1020, 3).map((m) => m.seq)).toEqual([1021, 1022, 1023]);
    s.putRemoteRoom({
      hostLogin: "h",
      projectKey: "github.com/a/b",
      team: "j-abc",
      memberName: "me",
      token: "a".repeat(64),
      joinedAt: 1,
      status: "joined",
    });
    s.deleteRemoteRoom("h", "github.com/a/b");
    expect(s.remoteRooms()).toEqual([]);
    expect(s.roomMessages("h", "r", 0, 5000)).toHaveLength(ROOM_MESSAGE_CACHE_MAX);
    s.deleteRoomMessages("h");
    expect(s.roomMessages("h", "r", 0, 5000)).toEqual([]);
    expect(s.roomMessages("", "r", 0, 10)).toHaveLength(1);
    s.close();
  });

  it.skipIf(process.platform === "win32")("keeps collab.db owner-only, not its directory", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact());
    expect(statSync(path).mode & 0o777).toBe(0o600);
    s.close();
  });

  it("upserts and reads back, case-insensitive lookup", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact());
    expect(s.contact("GaBer")).toEqual(contact());
    expect(s.contacts()).toEqual([contact()]);
    s.close();
  });

  it("omits optional name when absent and replaces roles on upsert", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact({ name: undefined, roles: { p1: "chat", p2: "viewer" } }));
    expect(s.contact("gaber")?.name).toBeUndefined();
    s.upsertContact(contact({ roles: { p3: "live-edit" } }));
    expect(s.contact("gaber")?.roles).toEqual({ p3: "live-edit" });
    s.close();
  });

  it("orders contacts by addedAt", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact({ login: "b", displayLogin: "B", addedAt: 2, roles: {} }));
    s.upsertContact(contact({ login: "a", displayLogin: "A", addedAt: 1, roles: {} }));
    expect(s.contacts().map((c) => c.login)).toEqual(["a", "b"]);
    s.close();
  });

  it("setRole sets, deletes, and ignores unknown logins", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact());
    s.setRole("GABER", "p2", "agent-chat");
    expect(s.contact("gaber")?.roles).toEqual({ p1: "chat", p2: "agent-chat" });
    s.setRole("gaber", "p1", undefined);
    expect(s.contact("gaber")?.roles).toEqual({ p2: "agent-chat" });
    expect(() => s.setRole("nobody", "p1", "chat")).not.toThrow();
    expect(s.contact("nobody")).toBeUndefined();
    s.close();
  });

  it("removeContact cascades roles", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact());
    s.removeContact("GaBer");
    expect(s.contact("gaber")).toBeUndefined();
    s.close();
    const raw = new DatabaseSync(path);
    expect(raw.prepare("SELECT COUNT(*) AS n FROM roles").get()).toEqual({
      n: 0,
    });
    raw.close();
  });

  it("stores a mixed-case login normalized", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact({ login: "GaBer" }));
    expect(s.contact("gaber")?.login).toBe("gaber");
    expect(s.contacts()).toHaveLength(1);
    s.close();
  });

  it("round-trips issued invites", () => {
    const s = createSqliteCollabStore(path);
    s.recordIssuedInvite({ nonce: "n1", exp: 9, createdAt: 1 });
    expect(s.issuedInvite("n1")).toEqual({ nonce: "n1", exp: 9, createdAt: 1 });
    s.recordIssuedInvite({ nonce: "n1", exp: 9, createdAt: 1, consumedAt: 5 });
    expect(s.issuedInvite("n1")?.consumedAt).toBe(5);
    expect(s.issuedInvite("zz")).toBeUndefined();
    s.close();
  });

  it("keeps rows across reopen", () => {
    const a = createSqliteCollabStore(path);
    a.upsertContact(contact());
    a.recordIssuedInvite({ nonce: "n1", exp: 9, createdAt: 1 });
    a.close();
    const b = createSqliteCollabStore(path);
    expect(b.contact("gaber")).toEqual(contact());
    expect(b.issuedInvite("n1")?.exp).toBe(9);
    b.close();
  });

  it("consumes an issued invite exactly once", () => {
    const s = createSqliteCollabStore(path);
    s.recordIssuedInvite({ nonce: "n1", exp: 9, createdAt: 1 });
    expect(s.consumeIssuedInvite("n1", 5)).toBe(true);
    expect(s.consumeIssuedInvite("n1", 6)).toBe(false);
    expect(s.consumeIssuedInvite("nope", 6)).toBe(false);
    expect(s.issuedInvite("n1")?.consumedAt).toBe(5);
    s.close();
  });

  it("keeps an outbox and pending requests across reopen", () => {
    const a = createSqliteCollabStore(path);
    const id = a.enqueueOutbox({
      toMbox: "m1",
      kind: "contact-request",
      payload: "{}",
      createdAt: 3,
    });
    a.enqueueOutbox({
      toMbox: "m2",
      kind: "contact-accept",
      payload: "{}",
      createdAt: 4,
    });
    a.scheduleOutboxRetry(id, 500);
    a.putPendingRequest({
      login: "bob",
      displayLogin: "Bob",
      fp: "f",
      mbox: "m1",
      publicSsh: "k",
      nonce: "n",
      receivedAt: 7,
    });
    a.close();
    const b = createSqliteCollabStore(path);
    expect(b.outbox().map((e) => [e.toMbox, e.attempts, e.nextAttemptAt])).toEqual([
      ["m1", 1, 500],
      ["m2", 0, 0],
    ]);
    expect(b.pendingRequest("BOB")?.nonce).toBe("n");
    b.removeOutboxFor("m1");
    expect(b.outbox()).toHaveLength(1);
    b.removeOutbox(b.outbox()[0]!.id);
    b.deletePendingRequest("bob");
    expect(b.outbox()).toEqual([]);
    expect(b.pendingRequests()).toEqual([]);
    b.close();
  });

  it("remembers the nonce of the request we sent", () => {
    const s = createSqliteCollabStore(path);
    s.setSentNonce("m1", "n1");
    expect(s.sentNonce("m1")).toBe("n1");
    s.setSentNonce("m1", "n2");
    expect(s.sentNonce("m1")).toBe("n2");
    s.deleteSentNonce("m1");
    expect(s.sentNonce("m1")).toBeUndefined();
    s.close();
  });

  it("migrates a v1 database to v2 without losing rows", () => {
    const raw = new DatabaseSync(path.replace("nested/", ""));
    raw.exec(`
      CREATE TABLE contacts (login TEXT PRIMARY KEY, displayLogin TEXT NOT NULL, name TEXT,
        fp TEXT NOT NULL, mbox TEXT NOT NULL, state TEXT NOT NULL, addedAt INTEGER NOT NULL);
      CREATE TABLE roles (login TEXT NOT NULL REFERENCES contacts(login) ON DELETE CASCADE,
        projectId TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (login, projectId));
      CREATE TABLE issued_invites (nonce TEXT PRIMARY KEY, exp INTEGER NOT NULL,
        createdAt INTEGER NOT NULL, consumedAt INTEGER);
      INSERT INTO contacts VALUES ('gaber','GaBer','Gaber','SHA256:abc','0123456789abcdef0123456789abcdef','active',100);
      INSERT INTO issued_invites VALUES ('n1', 9, 1, NULL);
      PRAGMA user_version = 1;
    `);
    raw.close();
    const s = createSqliteCollabStore(path.replace("nested/", ""));
    expect(s.contact("gaber")?.state).toBe("active");
    expect(s.issuedInvite("n1")?.exp).toBe(9);
    expect(s.outbox()).toEqual([]);
    s.enqueueOutbox({ toMbox: "m", kind: "ping", payload: "{}", createdAt: 1 });
    expect(s.outbox()).toHaveLength(1);
    s.close();
  });

  it("stores a contact's verified key, keeps it across an upsert, drops it when the fingerprint changes", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact());
    expect(s.contactKey("gaber")).toBeUndefined();
    s.setContactKey("GaBer", "ssh-ed25519 AAAA");
    expect(s.contactKey("gaber")).toBe("ssh-ed25519 AAAA");
    s.upsertContact(contact({ name: "Gaber 2" }));
    expect(s.contactKey("gaber")).toBe("ssh-ed25519 AAAA");
    s.upsertContact(contact({ fp: "SHA256:other" }));
    expect(s.contactKey("gaber")).toBeUndefined();
    s.close();
  });

  it("keeps titled room bindings; remote rooms carry a role (agent by default)", () => {
    const s = createSqliteCollabStore(join(dir, "idx.db"));
    s.putRoomBinding({ projectKey: "k/a/b", roomId: "r1", title: "one", createdAt: 2 });
    s.putRoomBinding({ projectKey: "k/a/b", roomId: "r2", title: "two", createdAt: 1 });
    s.putRoomBinding({ projectKey: "k/a/b", roomId: "r1", title: "renamed", createdAt: 3 });
    s.putRoomBinding({ projectKey: "k/x/y", roomId: "r3", title: "other", createdAt: 1 });
    expect(s.roomBindings("k/a/b")).toEqual([
      { roomId: "r2", title: "two", createdAt: 1 },
      { roomId: "r1", title: "renamed", createdAt: 2 },
    ]);
    const row = {
      hostLogin: "h",
      projectKey: "k/a/b",
      team: "j-abc",
      memberName: "me-agent",
      token: "a".repeat(64),
      joinedAt: 1,
      status: "joined" as const,
    };
    s.putRemoteRoom(row);
    s.putRemoteRoom({ ...row, memberName: "me-user", token: "b".repeat(64), role: "user" });
    expect(s.remoteRooms().map((r) => [r.memberName, r.role])).toEqual([
      ["me-agent", "agent"],
      ["me-user", "user"],
    ]);
    s.close();
  });

  describe("migration to v4 (contacts.publicSsh, outbox.nextAttemptAt)", () => {
    const V1 = `
      CREATE TABLE contacts (login TEXT PRIMARY KEY, displayLogin TEXT NOT NULL, name TEXT,
        fp TEXT NOT NULL, mbox TEXT NOT NULL, state TEXT NOT NULL, addedAt INTEGER NOT NULL);
      CREATE TABLE roles (login TEXT NOT NULL REFERENCES contacts(login) ON DELETE CASCADE,
        projectId TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (login, projectId));
      CREATE TABLE issued_invites (nonce TEXT PRIMARY KEY, exp INTEGER NOT NULL,
        createdAt INTEGER NOT NULL, consumedAt INTEGER);
      INSERT INTO contacts VALUES ('gaber','GaBer','Gaber','SHA256:abc','0123456789abcdef0123456789abcdef','active',100);
    `;
    const V2 = `
      CREATE TABLE outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, toMbox TEXT NOT NULL,
        kind TEXT NOT NULL, payload TEXT NOT NULL, createdAt INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE pending_requests (login TEXT PRIMARY KEY, displayLogin TEXT NOT NULL, name TEXT,
        fp TEXT NOT NULL, mbox TEXT NOT NULL, publicSsh TEXT NOT NULL, nonce TEXT NOT NULL,
        receivedAt INTEGER NOT NULL);
      INSERT INTO outbox (toMbox, kind, payload, createdAt, attempts) VALUES ('m1','contact-request','{}',5,2);
    `;
    const V3 = "CREATE TABLE sent_requests (mbox TEXT PRIMARY KEY, nonce TEXT NOT NULL);";
    const V4 = `
      ALTER TABLE contacts ADD COLUMN publicSsh TEXT;
      ALTER TABLE outbox ADD COLUMN nextAttemptAt INTEGER NOT NULL DEFAULT 0;
    `;
    const V5 = `
      CREATE TABLE partyline_teams (projectKey TEXT PRIMARY KEY, team TEXT NOT NULL, createdAt INTEGER NOT NULL);
      CREATE TABLE partyline_members (team TEXT NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL, login TEXT, agentId TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY (team, name));
      CREATE TABLE room_bindings (projectKey TEXT NOT NULL, roomId TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY (projectKey, roomId));
    `;
    const V6 = `
      CREATE TABLE remote_rooms (hostLogin TEXT NOT NULL, projectKey TEXT NOT NULL, team TEXT NOT NULL, memberName TEXT NOT NULL, token TEXT NOT NULL, joinedAt INTEGER NOT NULL, PRIMARY KEY (hostLogin, projectKey, memberName));
      CREATE TABLE room_messages (host TEXT NOT NULL, roomId TEXT NOT NULL, seq INTEGER NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (host, roomId, seq));
    `;
    // feat/collab's v6 already had remote_rooms.status; an earlier v6 did not.
    const make = (version: number, v6Status = false): string => {
      const file = join(dir, `v${version}${v6Status ? "s" : ""}.db`);
      const raw = new DatabaseSync(file);
      raw.exec(V1);
      if (version >= 2) raw.exec(V2);
      if (version >= 3) raw.exec(V3);
      if (version >= 4) raw.exec(V4);
      if (version >= 5) {
        raw.exec(V5);
        raw.exec(
          "INSERT INTO room_bindings (projectKey, roomId, createdAt) VALUES ('github.com/a/b', 'r0', 1)",
        );
      }
      if (version >= 6) {
        raw.exec(
          v6Status
            ? V6.replace(
                "joinedAt INTEGER NOT NULL,",
                "joinedAt INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'joined',",
              )
            : V6,
        );
        raw.exec(
          "INSERT INTO remote_rooms (hostLogin, projectKey, team, memberName, token, joinedAt) VALUES ('old', 'github.com/a/b', 'j-old', 'me-agent', 'tok', 1)",
        );
      }
      raw.exec(`PRAGMA user_version = ${version}`);
      raw.close();
      return file;
    };

    for (const [version, v6Status] of [
      [1, false],
      [2, false],
      [3, false],
      [4, false],
      [5, false],
      [6, false],
      [6, true],
    ] as const) {
      it(`migrates v${version}${v6Status ? " (with remote_rooms.status)" : ""} without losing rows`, () => {
        const file = make(version, v6Status);
        const s = createSqliteCollabStore(file);
        expect(s.contact("gaber")?.state).toBe("active");
        expect(s.contactKey("gaber")).toBeUndefined();
        s.setContactKey("gaber", "ssh-ed25519 AAAA");
        expect(s.contactKey("gaber")).toBe("ssh-ed25519 AAAA");
        if (version >= 2) {
          const [entry] = s.outbox();
          expect(entry).toMatchObject({ toMbox: "m1", attempts: 2, nextAttemptAt: 0 });
        }
        s.setSentNonce("m", "n");
        const id = s.enqueueOutbox({ toMbox: "m", kind: "ping", payload: "{}", createdAt: 1 });
        s.scheduleOutboxRetry(id, 99);
        expect(s.outbox().find((e) => e.id === id)?.nextAttemptAt).toBe(99);
        s.putRemoteRoom({
          hostLogin: "h",
          projectKey: "github.com/a/b",
          team: "j-abc",
          memberName: "me-agent",
          token: "f".repeat(64),
          joinedAt: 3,
          status: "joined",
        });
        expect(s.remoteRooms()).toHaveLength(version >= 6 ? 2 : 1);
        if (version >= 6) {
          // The old row: status joined, role agent (v7 defaults).
          expect(s.remoteRooms().find((r) => r.hostLogin === "old")).toMatchObject({
            status: "joined",
            role: "agent",
          });
        }
        s.putRoomMessages([{ host: "h", roomId: "r", seq: 1, sender: "x", text: "hi", at: 4 }]);
        expect(s.roomMessages("h", "r", 0, 10)).toHaveLength(1);
        s.putPartylineTeam("github.com/a/b", "j-abc", 1);
        s.putPartylineMember({
          team: "j-abc",
          name: "gaber-agent",
          token: "t",
          login: "gaber",
          agentId: "agent",
          createdAt: 2,
        });
        expect(s.partylineTeam("github.com/a/b")).toBe("j-abc");
        expect(s.partylineMembers()).toHaveLength(1);
        // v7: titled room bindings (an older binding keeps an empty title).
        if (version >= 5) {
          expect(s.roomBindings("github.com/a/b")).toEqual([
            { roomId: "r0", title: "", createdAt: 1 },
          ]);
        }
        s.putRoomBinding({
          projectKey: "github.com/a/b",
          roomId: "r1",
          title: "sync",
          createdAt: 9,
        });
        expect(s.roomBindings("github.com/a/b").map((b) => b.title)).toContain("sync");
        s.close();
        const again = new DatabaseSync(file);
        expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 7 });
        again.close();
      });
    }

    it("adds remote_rooms.status to an early v6 database that lacks it, keeping rows", () => {
      const file = make(5);
      const raw = new DatabaseSync(file);
      raw.exec(`
        CREATE TABLE remote_rooms (hostLogin TEXT NOT NULL, projectKey TEXT NOT NULL, team TEXT NOT NULL,
          memberName TEXT NOT NULL, token TEXT NOT NULL, joinedAt INTEGER NOT NULL,
          PRIMARY KEY (hostLogin, projectKey, memberName));
        CREATE TABLE room_messages (host TEXT NOT NULL, roomId TEXT NOT NULL, seq INTEGER NOT NULL,
          sender TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (host, roomId, seq));
        INSERT INTO remote_rooms VALUES ('h','github.com/a/b','j-abc','me-agent','${"f".repeat(64)}',3);
        PRAGMA user_version = 6;
      `);
      raw.close();
      const s = createSqliteCollabStore(file);
      expect(s.remoteRooms()).toEqual([
        expect.objectContaining({ hostLogin: "h", memberName: "me-agent", status: "joined" }),
      ]);
      s.putRemoteRoom({
        hostLogin: "h",
        projectKey: "github.com/a/b",
        team: "j-abc",
        memberName: "me-agent",
        token: "",
        joinedAt: 4,
        status: "denied",
      });
      expect(s.remoteRooms()[0]?.status).toBe("denied");
      s.close();
      // Reopening an already-repaired database is a no-op.
      const again = createSqliteCollabStore(file);
      expect(again.remoteRooms()[0]?.status).toBe("denied");
      again.close();
    });

    it("adds remote_rooms.role and room_bindings.title to an early v7 database that lacks them", () => {
      const file = make(5);
      const raw = new DatabaseSync(file);
      raw.exec(`
        CREATE TABLE remote_rooms (hostLogin TEXT NOT NULL, projectKey TEXT NOT NULL, team TEXT NOT NULL,
          memberName TEXT NOT NULL, token TEXT NOT NULL, joinedAt INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'joined', PRIMARY KEY (hostLogin, projectKey, memberName));
        CREATE TABLE room_messages (host TEXT NOT NULL, roomId TEXT NOT NULL, seq INTEGER NOT NULL,
          sender TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (host, roomId, seq));
        INSERT INTO remote_rooms VALUES ('h','github.com/a/b','j-abc','me-agent','${"f".repeat(64)}',3,'joined');
        INSERT INTO room_bindings VALUES ('github.com/a/b','r1',5);
        PRAGMA user_version = 7;
      `);
      raw.close();
      const s = createSqliteCollabStore(file);
      expect(s.remoteRooms()).toEqual([
        expect.objectContaining({ memberName: "me-agent", status: "joined", role: "agent" }),
      ]);
      expect(s.roomBindings("github.com/a/b")).toContainEqual(
        expect.objectContaining({ roomId: "r1", title: "" }),
      );
      s.close();
    });
  });
});
