import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ConversationRow, createSqliteCollabStore, type NewChatMessage } from "./store.js";

const id22 = (seed: string): string => seed.padEnd(22, "x").slice(0, 22);
const CONV = id22("conv");
const ROOT = id22("root");
const R1 = id22("r1");
const R2 = id22("r2");
const M1 = id22("m1");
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
  id: ROOT,
  sender: "bob",
  at: 10,
  text: "root",
  sig: "sig",
  receivedAt: 2,
  ...over,
});

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collab-v16-"));
  path = join(dir, "collab.db");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("thread read state (schema v16)", () => {
  it("keeps main-feed and thread read marks apart", () => {
    const s = createSqliteCollabStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg()); // seq 1, main
    s.putChatMessage(msg({ id: R1, at: 11, thread: ROOT })); // seq 2, reply
    s.putChatMessage(msg({ id: M1, at: 12, text: "later" })); // seq 3, main
    expect(s.unreadCount(CONV, "alice")).toBe(2);
    expect(s.unreadMessages(CONV, "alice").map((m) => m.id)).toEqual([ROOT, M1]);
    expect(s.unreadThreadMessages(CONV, "alice").map((m) => m.id)).toEqual([R1]);
    // The conversation's read mark moves over the whole feed: the reply stays unread.
    s.setReadSeq(CONV, 3);
    expect(s.unreadCount(CONV, "alice")).toBe(0);
    expect(s.unreadThreadMessages(CONV, "alice").map((m) => m.id)).toEqual([R1]);
    // Reading the thread clears only it, and only forward.
    s.setThreadReadSeq(CONV, ROOT, 2);
    expect(s.unreadThreadMessages(CONV, "alice")).toEqual([]);
    s.setThreadReadSeq(CONV, ROOT, 1);
    expect(s.threadReads(CONV)).toEqual({ [ROOT]: 2 });
    s.putChatMessage(msg({ id: R2, at: 13, thread: ROOT, sender: "alice" }));
    expect(s.unreadThreadMessages(CONV, "alice")).toEqual([]); // my own reply is never unread
    s.close();
  });

  it("counts a reply whose first message is gone as main feed", () => {
    const s = createSqliteCollabStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg({ id: R1, at: 11, thread: ROOT }));
    expect(s.unreadCount(CONV, "alice")).toBe(1);
    expect(s.unreadThreadMessages(CONV, "alice")).toEqual([]);
    s.close();
  });

  it("markUnreadFrom on a reply moves that thread's mark, not the conversation's", () => {
    const s = createSqliteCollabStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.putChatMessage(msg({ id: R1, at: 11, thread: ROOT }));
    s.putChatMessage(msg({ id: R2, at: 12, thread: ROOT }));
    s.setReadSeq(CONV, 3);
    s.setThreadReadSeq(CONV, ROOT, 3);
    s.markUnreadFrom(CONV, R2);
    expect(s.unreadThreadMessages(CONV, "alice").map((m) => m.id)).toEqual([R2]);
    expect(s.unreadCount(CONV, "alice")).toBe(0);
    s.close();
  });

  it("lists thread roots with their reply counts, newest activity first", () => {
    const s = createSqliteCollabStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.putChatMessage(msg({ id: M1, at: 12, text: "other root" }));
    s.putChatMessage(msg({ id: R1, at: 20, thread: M1 }));
    s.putChatMessage(msg({ id: R2, at: 15, thread: ROOT }));
    const roots = s.threadRoots(10);
    expect(roots.map((r) => [r.root, r.replies, r.lastAt])).toEqual([
      [M1, 1, 20],
      [ROOT, 1, 15],
    ]);
    expect(s.threadRoots(1)).toHaveLength(1);
    expect(s.threadRoots(10, id22("elsewhere"))).toEqual([]);
    expect(s.chatThread(CONV, ROOT).map((m) => m.id)).toEqual([ROOT, R2]);
    s.close();
  });

  it("upgrades a v15 database: replies read before stay read, unread ones stay unread", () => {
    const first = createSqliteCollabStore(path);
    first.putConversation(conv());
    first.putChatMessage(msg()); // seq 1
    first.putChatMessage(msg({ id: R1, at: 11, thread: ROOT })); // seq 2
    first.setReadSeq(CONV, 2);
    first.putChatMessage(msg({ id: R2, at: 12, thread: ROOT })); // seq 3, unread
    first.close();
    const raw = new DatabaseSync(path);
    // A real v15 file has none of the three tables this branch added.
    raw.exec(
      "DROP TABLE thread_reads; DROP TABLE pr_threads; DROP TABLE activity_log; PRAGMA user_version = 15;",
    );
    raw.close();
    const s = createSqliteCollabStore(path);
    expect(s.prThreads()).toEqual([]);
    expect(s.activity(5)).toEqual([]);
    expect(s.unreadThreadMessages(CONV, "alice").map((m) => m.id)).toEqual([R2]);
    expect(s.unreadCount(CONV, "alice")).toBe(0);
    s.close();
    const again = new DatabaseSync(path);
    expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 18 });
    again.close();
    // Opening it again must not mark anything read.
    const third = createSqliteCollabStore(path);
    expect(third.unreadThreadMessages(CONV, "alice").map((m) => m.id)).toEqual([R2]);
    third.close();
  });

  it("deleting a conversation drops its thread marks", () => {
    const s = createSqliteCollabStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.setThreadReadSeq(CONV, ROOT, 1);
    s.deleteConversation(CONV);
    expect(s.threadReads(CONV)).toEqual({});
    s.close();
  });

  it("replies that arrive before their first message start at the mark they were read under", () => {
    const s = createSqliteCollabStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg({ id: R1, at: 11, thread: ROOT })); // seq 1, root unknown: main feed
    s.setReadSeq(CONV, 1);
    s.putChatMessage(msg({ id: R2, at: 12, thread: ROOT })); // seq 2, unread
    s.putChatMessage(msg()); // the root arrives, seq 3
    expect(s.threadReads(CONV)[ROOT]).toBe(1);
    expect(s.unreadThreadMessages(CONV, "alice").map((m) => m.id)).toEqual([R2]);
    s.close();
  });

  it("repairs a v16 database that lost thread_reads, keeping the messages", () => {
    const first = createSqliteCollabStore(path);
    first.putConversation(conv());
    first.putChatMessage(msg());
    first.setThreadReadSeq(CONV, ROOT, 1);
    first.close();
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE thread_reads");
    raw.close();
    const s = createSqliteCollabStore(path);
    expect(s.threadReads(CONV)).toEqual({});
    s.setThreadReadSeq(CONV, ROOT, 1);
    expect(s.threadReads(CONV)).toEqual({ [ROOT]: 1 });
    expect(s.chatMessage(CONV, ROOT)?.text).toBe("root");
    s.close();
  });

  it("leaves a database from a newer build untouched", () => {
    const first = createSqliteCollabStore(path);
    first.putConversation(conv());
    first.putChatMessage(msg());
    first.close();
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE thread_reads; PRAGMA user_version = 19;");
    raw.close();
    const s = createSqliteCollabStore(path);
    s.close();
    const check = new DatabaseSync(path);
    expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: 19 });
    expect(
      check.prepare("SELECT name FROM sqlite_master WHERE name = 'thread_reads'").get(),
    ).toBeUndefined();
    check.close();
  });
});
