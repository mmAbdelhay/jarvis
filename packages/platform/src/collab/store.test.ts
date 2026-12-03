import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Contact } from "@jarvis/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHAT_MESSAGES_MAX,
  type NewChatMessage,
  type ConversationRow,
  CALL_HISTORY_MAX,
  createSqliteCollabStore,
  ROOM_MESSAGE_CACHE_MAX,
  type TransferRow,
} from "./store.js";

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

const id22 = (seed: string): string => seed.padEnd(22, "x").slice(0, 22);
const CONV = id22("conv");
const XFER = id22("xfer");
const conv = (over: Partial<ConversationRow> = {}): ConversationRow => ({
  id: CONV,
  kind: "group",
  members: ["alice", "bob", "carol"],
  creator: "alice",
  createdAt: 1,
  readSeq: 0,
  ...over,
});
const msg = (over: Partial<NewChatMessage> = {}): NewChatMessage => ({
  conv: CONV,
  id: id22("a"),
  sender: "bob",
  at: 1,
  text: "hi",
  sig: "sig",
  receivedAt: 2,
  ...over,
});
const transfer = (over: Partial<TransferRow> = {}): TransferRow => ({
  xfer: XFER,
  conv: CONV,
  peer: "bob",
  direction: "in",
  name: "a.txt",
  size: 10,
  sha256: "0".repeat(64),
  state: "offered",
  received: 0,
  createdAt: 1,
  updatedAt: 1,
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

  it("stores a contact's relay and a pending request's relay; none when absent", () => {
    const s = createSqliteCollabStore(path);
    const relay = "wss://r.example.com/v1/mailbox";
    s.upsertContact(contact({ relay }));
    expect(s.contact("gaber")?.relay).toBe(relay);
    s.upsertContact(contact());
    expect(s.contact("gaber")).not.toHaveProperty("relay");
    const req = {
      login: "gaber",
      displayLogin: "GaBer",
      fp: "fp",
      mbox: "m",
      publicSsh: "k",
      nonce: "n",
      receivedAt: 1,
    };
    s.putPendingRequest({ ...req, relay });
    expect(s.pendingRequest("gaber")?.relay).toBe(relay);
    s.putPendingRequest(req);
    expect(s.pendingRequest("gaber")).not.toHaveProperty("relay");
    s.close();
  });

  it("keeps a pending request's source (v12): a card request, or none for an invite", () => {
    const s = createSqliteCollabStore(path);
    const req = {
      login: "gaber",
      displayLogin: "GaBer",
      fp: "fp",
      mbox: "m",
      publicSsh: "k",
      nonce: "n",
      receivedAt: 1,
    };
    s.putPendingRequest({ ...req, source: "github-card" });
    expect(s.pendingRequest("gaber")?.source).toBe("github-card");
    s.putPendingRequest(req);
    expect(s.pendingRequest("gaber")).not.toHaveProperty("source");
    s.close();
  });

  it("stores, replaces and deletes github data by prefix (v12)", () => {
    const s = createSqliteCollabStore(path);
    s.putGithubData({ key: "card:alice", value: "a", at: 1 });
    s.putGithubData({ key: "card:a%b", value: "b", at: 2 });
    s.putGithubData({ key: "self:gist", value: "g", at: 3 });
    s.putGithubData({ key: "card:alice", value: "a2", at: 4 });
    expect(s.githubData("card:alice")).toEqual({ key: "card:alice", value: "a2", at: 4 });
    s.deleteGithubData("card:");
    expect(s.githubData("card:alice")).toBeUndefined();
    expect(s.githubData("card:a%b")).toBeUndefined();
    expect(s.githubData("self:gist")?.value).toBe("g");
    s.deleteGithubData("");
    expect(s.githubData("self:gist")).toBeUndefined();
    s.close();
  });

  it("migrates a v11 database: pending_requests.source and github_data are added", () => {
    const first = createSqliteCollabStore(path);
    first.putPendingRequest({
      login: "x",
      displayLogin: "x",
      fp: "f",
      mbox: "m",
      publicSsh: "k",
      nonce: "n",
      receivedAt: 1,
    });
    first.close();
    const raw = new DatabaseSync(path);
    raw.exec("ALTER TABLE pending_requests DROP COLUMN source");
    raw.exec("DROP TABLE github_data");
    raw.exec("PRAGMA user_version = 11");
    raw.close();
    const s = createSqliteCollabStore(path);
    expect(s.pendingRequest("x")).not.toHaveProperty("source");
    s.putGithubData({ key: "k", value: "v", at: 1 });
    expect(s.githubData("k")?.value).toBe("v");
    s.close();
  });

  it("migrates a v10 database: the relay columns are added, old rows have none", () => {
    const first = createSqliteCollabStore(path);
    first.upsertContact(contact());
    first.putPendingRequest({
      login: "x",
      displayLogin: "x",
      fp: "f",
      mbox: "m",
      publicSsh: "k",
      nonce: "n",
      receivedAt: 1,
    });
    first.close();
    const raw = new DatabaseSync(path);
    raw.exec("ALTER TABLE contacts DROP COLUMN relay");
    raw.exec("ALTER TABLE pending_requests DROP COLUMN relay");
    raw.exec("PRAGMA user_version = 10");
    raw.close();
    const s = createSqliteCollabStore(path);
    expect(s.contact("gaber")).toEqual(contact());
    expect(s.pendingRequest("x")).not.toHaveProperty("relay");
    s.upsertContact(contact({ relay: "ws://h:1/v1/mailbox" }));
    expect(s.contact("gaber")?.relay).toBe("ws://h:1/v1/mailbox");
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

  it("releases one mailbox's entries of one kind family", () => {
    const s = createSqliteCollabStore(":memory:");
    const e = (toMbox: string, kind: string) =>
      s.scheduleOutboxRetry(s.enqueueOutbox({ toMbox, kind, payload: "{}", createdAt: 1 }), 900);
    e("m1", "chat:msg");
    e("m1", "contact-request");
    e("m2", "chat:msg");
    s.releaseOutboxFor("m1", "chat:");
    expect(s.outbox().map((x) => [x.toMbox, x.kind, x.nextAttemptAt])).toEqual([
      ["m1", "chat:msg", 0],
      ["m1", "contact-request", 900],
      ["m2", "chat:msg", 900],
    ]);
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

  it("migrates a v9 database to v10: blockedFrom is added, old blocked rows are unknown", () => {
    const file = path.replace("nested/", "");
    const first = createSqliteCollabStore(file);
    first.upsertContact({ ...contact(), state: "blocked" });
    first.close();
    const raw = new DatabaseSync(file);
    raw.exec("ALTER TABLE contacts DROP COLUMN blockedFrom; PRAGMA user_version = 9;");
    raw.close();
    const s = createSqliteCollabStore(file);
    expect(s.contact("gaber")?.state).toBe("blocked");
    expect(s.contact("gaber")?.blockedFrom).toBeUndefined();
    s.upsertContact({ ...contact(), state: "blocked", blockedFrom: "pending-incoming" });
    expect(s.contact("gaber")?.blockedFrom).toBe("pending-incoming");
    s.upsertContact({ ...contact(), state: "active" });
    expect(s.contact("gaber")?.blockedFrom).toBeUndefined();
    s.close();
    const raw2 = new DatabaseSync(file);
    expect(raw2.prepare("PRAGMA user_version").get()).toEqual({ user_version: 13 });
    raw2.close();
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

  describe("chat (schema v8)", () => {
    it("stores a conversation once with its members, and reads it back", () => {
      const s = createSqliteCollabStore(path);
      expect(s.putConversation(conv({ title: "Team" }))).toBe(true);
      expect(s.putConversation(conv({ title: "Other" }))).toBe(false);
      expect(s.conversation(CONV)).toEqual(conv({ title: "Team" }));
      expect(s.conversations().map((c) => c.id)).toEqual([CONV]);
      expect(s.conversation("nope")).toBeUndefined();
      s.close();
      const again = createSqliteCollabStore(path);
      expect(again.conversation(CONV)?.members).toEqual(["alice", "bob", "carol"]);
      again.close();
    });

    it("de-duplicates messages by (conv, id) and returns the newest `limit`, oldest first", () => {
      const s = createSqliteCollabStore(path);
      s.putConversation(conv());
      expect(s.putChatMessage(msg({ id: id22("a"), at: 3 }))).toBe(true);
      expect(s.putChatMessage(msg({ id: id22("a"), at: 3, text: "replay" }))).toBe(false);
      s.putChatMessage(msg({ id: id22("b"), at: 1 }));
      s.putChatMessage(msg({ id: id22("c"), at: 2 }));
      expect(s.chatMessages(CONV, 2).map((m) => m.at)).toEqual([2, 3]);
      expect(s.chatMessage(CONV, id22("a"))?.text).toBe("hi");
      expect(s.chatMessage(CONV, id22("z"))).toBeUndefined();
      s.close();
    });

    it("keeps at most CHAT_MESSAGES_MAX messages per conversation", () => {
      // In memory: thousands of on-disk commits would only measure fsync.
      const s = createSqliteCollabStore(":memory:");
      s.putConversation(conv());
      for (let i = 0; i < CHAT_MESSAGES_MAX + 5; i++) {
        s.putChatMessage(msg({ id: id22(String(i)), at: i }));
      }
      const kept = s.chatMessages(CONV, CHAT_MESSAGES_MAX + 10);
      expect(kept).toHaveLength(CHAT_MESSAGES_MAX);
      expect(kept[0]?.at).toBe(5);
      s.close();
    });

    it("counts unread from others by local receive order, not the sender's clock", () => {
      const s = createSqliteCollabStore(path);
      s.putConversation(conv());
      s.putChatMessage(msg({ id: id22("1"), at: 10, sender: "bob" }));
      s.putChatMessage(msg({ id: id22("2"), at: 20, sender: "bob" }));
      s.putChatMessage(msg({ id: id22("3"), at: 30, sender: "alice" }));
      expect(s.unreadCount(CONV, "alice")).toBe(2);
      const seqOf = (id: string): number => s.chatMessage(CONV, id22(id))?.seq as number;
      expect([seqOf("1"), seqOf("2"), seqOf("3")]).toEqual([1, 2, 3]);
      s.setReadSeq(CONV, seqOf("2"));
      expect(s.unreadCount(CONV, "alice")).toBe(0);
      // Older by carol's clock, but received after the read mark: unread.
      s.putChatMessage(msg({ id: id22("4"), at: 5, sender: "carol" }));
      expect(s.unreadCount(CONV, "alice")).toBe(1);
      expect(s.unreadMessages(CONV, "alice").map((m) => m.id)).toEqual([id22("4")]);
      s.setReadSeq(CONV, 1); // never goes back
      expect(s.conversation(CONV)?.readSeq).toBe(2);
      s.close();
      // The counter survives a reopen: no seq is handed out twice.
      const again = createSqliteCollabStore(path);
      again.putChatMessage(msg({ id: id22("5"), at: 1 }));
      expect(again.chatMessage(CONV, id22("5"))?.seq).toBe(5);
      again.close();
    });

    it("remembers pruned ids so a replay is not stored again, and prunes their receipts", () => {
      const s = createSqliteCollabStore(":memory:");
      s.putConversation(conv());
      s.putReceipt({ conv: CONV, id: id22("0"), login: "carol", kind: "read", at: 1 });
      for (let i = 0; i < CHAT_MESSAGES_MAX + 1; i++) {
        s.putChatMessage(msg({ id: id22(String(i)), at: i }));
      }
      expect(s.chatMessage(CONV, id22("0"))).toBeUndefined();
      expect(s.receipts(CONV)).toEqual([]);
      expect(s.putChatMessage(msg({ id: id22("0"), at: 0 }))).toBe(false);
      expect(s.chatMessages(CONV, CHAT_MESSAGES_MAX + 10)).toHaveLength(CHAT_MESSAGES_MAX);
      s.close();
    });

    it("keeps one reachability report per (conversation, reporter)", () => {
      const s = createSqliteCollabStore(path);
      s.putConversation(conv());
      s.putConvReach({ conv: CONV, reporter: "bob", missing: ["carol"], at: 1 });
      s.putConvReach({ conv: CONV, reporter: "bob", missing: [], at: 2 });
      s.putConvReach({ conv: CONV, reporter: "carol", missing: ["bob"], at: 3 });
      expect(s.convReach(CONV)).toEqual([
        { conv: CONV, reporter: "bob", missing: [], at: 2 },
        { conv: CONV, reporter: "carol", missing: ["bob"], at: 3 },
      ]);
      s.deleteConversation(CONV);
      expect(s.convReach(CONV)).toEqual([]);
      s.close();
    });

    it("stores receipts once per (message, login, kind)", () => {
      const s = createSqliteCollabStore(path);
      s.putConversation(conv());
      const r = { conv: CONV, id: id22("a"), login: "bob", kind: "delivered" as const, at: 4 };
      expect(s.putReceipt(r)).toBe(true);
      expect(s.putReceipt({ ...r, at: 9 })).toBe(false);
      expect(s.putReceipt({ ...r, kind: "read" })).toBe(true);
      expect(s.receipts(CONV)).toHaveLength(2);
      s.close();
    });

    it("deleting a conversation drops its members, messages and receipts", () => {
      const s = createSqliteCollabStore(path);
      s.putConversation(conv());
      s.putChatMessage(msg());
      s.putReceipt({ conv: CONV, id: id22("a"), login: "bob", kind: "read", at: 1 });
      s.deleteConversation(CONV);
      expect(s.conversation(CONV)).toBeUndefined();
      expect(s.chatMessages(CONV, 10)).toEqual([]);
      expect(s.receipts(CONV)).toEqual([]);
      s.close();
    });

    it("round-trips transfers and updates their state", () => {
      const s = createSqliteCollabStore(path);
      s.putTransfer(transfer());
      s.updateTransfer(XFER, { state: "done", received: 10, path: "/x/y", updatedAt: 9 });
      expect(s.transfer(XFER)).toMatchObject({ state: "done", received: 10, path: "/x/y" });
      s.updateTransfer(XFER, { state: "failed", error: "hash-mismatch", updatedAt: 10 });
      expect(s.transfer(XFER)).toMatchObject({ state: "failed", error: "hash-mismatch" });
      expect(s.transfers()).toHaveLength(1);
      s.close();
    });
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

  it("keeps the newest call history rows and upserts by (call, caller)", () => {
    const s = createSqliteCollabStore(":memory:");
    const row = (i: number) => ({
      call: String(i).padStart(22, "0"),
      caller: "me",
      direction: "out" as const,
      peer: "gaber",
      members: "me,gaber",
      kind: "video" as const,
      outcome: "completed",
      startedAt: i,
      endedAt: i,
    });
    for (let i = 0; i < CALL_HISTORY_MAX + 5; i++) s.putCallHistory(row(i));
    const all = s.callHistory(1000);
    expect(all).toHaveLength(CALL_HISTORY_MAX);
    expect(all[0]?.endedAt).toBe(CALL_HISTORY_MAX + 4);
    s.putCallHistory({ ...row(CALL_HISTORY_MAX + 4), outcome: "failed" });
    expect(s.callHistory(1)[0]?.outcome).toBe("failed");
    // Another caller reusing the same call id gets its own row, not an overwrite of ours.
    s.putCallHistory({
      ...row(CALL_HISTORY_MAX + 4),
      caller: "mallory",
      direction: "in",
      peer: "mallory",
      endedAt: CALL_HISTORY_MAX + 9,
    });
    const top = s.callHistory(2);
    expect(top.map((r) => [r.caller, r.outcome])).toEqual([
      ["mallory", "completed"],
      ["me", "failed"],
    ]);
    expect(s.callHistory(1000)).toHaveLength(CALL_HISTORY_MAX);
    expect(s.callPref("dnd")).toBeUndefined();
    s.setCallPref("dnd", "1");
    s.setCallPref("dnd", "0");
    expect(s.callPref("dnd")).toBe("0");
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
      INSERT INTO room_messages VALUES ('h0','r0',1,'x','kept',1);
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
      if (version >= 7) {
        // feat/collab's v7: titled bindings, a role on remote rooms.
        raw.exec(`
          ALTER TABLE room_bindings ADD COLUMN title TEXT NOT NULL DEFAULT '';
          ALTER TABLE remote_rooms ADD COLUMN role TEXT NOT NULL DEFAULT 'agent';
        `);
      }
      raw.exec(`PRAGMA user_version = ${Math.min(version, 7)}`);
      raw.close();
      if (version >= 8) {
        // v8 (B1 chat): what the current store builds from v7, minus the v9 call tables.
        createSqliteCollabStore(file).close();
        const v8 = new DatabaseSync(file);
        v8.exec(`
          DROP TABLE call_history;
          DROP TABLE call_prefs;
          PRAGMA user_version = 8;
        `);
        v8.close();
      }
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
      [7, true],
      [8, true],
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
        if (version >= 6) expect(s.roomMessages("h0", "r0", 0, 10)[0]?.text).toBe("kept");
        expect(s.putConversation(conv())).toBe(true);
        expect(s.putChatMessage(msg())).toBe(true);
        expect(s.chatMessages(CONV, 10)).toHaveLength(1);
        s.putTransfer(transfer());
        expect(s.transfer(XFER)?.state).toBe("offered");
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
        // v9: call history and call preferences.
        s.putCallHistory({
          call: "c".repeat(22),
          caller: "gaber",
          direction: "in",
          peer: "gaber",
          members: "gaber,me",
          kind: "audio",
          outcome: "missed",
          startedAt: 1,
          endedAt: 2,
        });
        expect(s.callHistory(10)).toHaveLength(1);
        s.setCallPref("dnd", "1");
        expect(s.callPref("dnd")).toBe("1");
        s.close();
        const again = new DatabaseSync(file);
        expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 13 });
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
      // …and the v8 chat tables on top.
      expect(s.putConversation(conv())).toBe(true);
      expect(s.putChatMessage(msg())).toBe(true);
      expect(s.chatMessage(CONV, msg().id)?.seq).toBe(1);
      s.close();
    });

    it("repairs a call_history from an early calls build (at v7) that lacks caller", () => {
      const file = make(6);
      const raw = new DatabaseSync(file);
      raw.exec(`
        CREATE TABLE call_history (call TEXT PRIMARY KEY, direction TEXT NOT NULL,
          peer TEXT NOT NULL, members TEXT NOT NULL, kind TEXT NOT NULL, outcome TEXT NOT NULL,
          startedAt INTEGER NOT NULL, endedAt INTEGER NOT NULL);
        CREATE TABLE call_prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO call_history VALUES ('${"a".repeat(22)}','in','gaber','gaber,me','audio','missed',1,2);
        INSERT INTO call_history VALUES ('${"b".repeat(22)}','out','gaber','gaber,me','video','completed',3,4);
        PRAGMA user_version = 7;
      `);
      raw.close();
      const s = createSqliteCollabStore(file);
      expect(s.callHistory(10).map((r) => [r.call[0], r.caller])).toEqual([
        ["b", ""],
        ["a", "gaber"],
      ]);
      // The upsert's conflict target works on the repaired table.
      const row = {
        call: "c".repeat(22),
        caller: "gaber",
        direction: "in" as const,
        peer: "gaber",
        members: "gaber,me",
        kind: "audio" as const,
        outcome: "missed" as const,
        startedAt: 5,
        endedAt: 6,
      };
      s.putCallHistory(row);
      s.putCallHistory({ ...row, outcome: "completed" });
      expect(s.callHistory(10)).toHaveLength(3);
      expect(s.callHistory(10)[0]?.outcome).toBe("completed");
      // Rebuilt on (call, caller): the same call id from another caller is its own row.
      s.putCallHistory({ ...row, call: "a".repeat(22), caller: "zed", startedAt: 7, endedAt: 8 });
      expect(s.callHistory(10)).toHaveLength(4);
      s.close();
      // Reopening is a no-op.
      const again = createSqliteCollabStore(file);
      expect(again.callHistory(10)).toHaveLength(4);
      again.close();
    });

    it("rebuilds, at the current version, a call_history keyed by call alone", () => {
      const file = make(8, true);
      createSqliteCollabStore(file).close();
      const raw = new DatabaseSync(file);
      raw.exec(`
        DROP TABLE call_history;
        CREATE TABLE call_history (call TEXT PRIMARY KEY, caller TEXT NOT NULL,
          direction TEXT NOT NULL, peer TEXT NOT NULL, members TEXT NOT NULL,
          kind TEXT NOT NULL, outcome TEXT NOT NULL,
          startedAt INTEGER NOT NULL, endedAt INTEGER NOT NULL);
        CREATE INDEX call_history_ended ON call_history (endedAt);
        INSERT INTO call_history VALUES ('${"a".repeat(22)}','gaber','in','gaber','gaber,me','audio','missed',1,2);
      `);
      raw.close();
      const s = createSqliteCollabStore(file);
      s.putCallHistory({
        call: "a".repeat(22),
        caller: "zed",
        direction: "in",
        peer: "zed",
        members: "zed,me",
        kind: "audio",
        outcome: "missed",
        startedAt: 3,
        endedAt: 4,
      });
      expect(s.callHistory(10).map((r) => r.caller)).toEqual(["zed", "gaber"]);
      s.close();
    });

    it("migrates a v5 database that already has the v6 tables", () => {
      const file = make(5);
      const raw = new DatabaseSync(file);
      raw.exec(V6);
      raw.close();
      createSqliteCollabStore(file).close();
      const again = new DatabaseSync(file);
      expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 13 });
      again.close();
    });

    it("never rebuilds call_history in a database from a newer build", () => {
      const file = make(8, true);
      createSqliteCollabStore(file).close();
      const raw = new DatabaseSync(file);
      raw.exec(`
        DROP TABLE call_history;
        CREATE TABLE call_history (call TEXT PRIMARY KEY, caller TEXT NOT NULL,
          direction TEXT NOT NULL, peer TEXT NOT NULL, members TEXT NOT NULL,
          kind TEXT NOT NULL, outcome TEXT NOT NULL,
          startedAt INTEGER NOT NULL, endedAt INTEGER NOT NULL);
        PRAGMA user_version = 14;
      `);
      raw.close();
      createSqliteCollabStore(file).close();
      const again = new DatabaseSync(file);
      const pk = (
        again.prepare("PRAGMA table_info(call_history)").all() as { name: string; pk: number }[]
      )
        .filter((c) => c.pk > 0)
        .map((c) => c.name);
      expect(pk).toEqual(["call"]);
      expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 14 });
      again.close();
    });

    it("adds seq and readSeq to chat tables an early build created without them", () => {
      const file = make(7, true);
      const raw = new DatabaseSync(file);
      raw.exec(`
        CREATE TABLE conversations (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT,
          creator TEXT NOT NULL, sig TEXT, createdAt INTEGER NOT NULL, readAt INTEGER NOT NULL DEFAULT 0,
          msgCount INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE messages (conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          id TEXT NOT NULL, sender TEXT NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL,
          sig TEXT NOT NULL, receivedAt INTEGER NOT NULL, PRIMARY KEY (conv, id));
      `);
      raw.close();
      const s = createSqliteCollabStore(file);
      expect(s.putConversation(conv())).toBe(true);
      expect(s.putChatMessage(msg())).toBe(true);
      expect(s.unreadCount(CONV, "alice")).toBe(1);
      s.close();
      const again = new DatabaseSync(file);
      expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 13 });
      again.close();
    });
  });
});
