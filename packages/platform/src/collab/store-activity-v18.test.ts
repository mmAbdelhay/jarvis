import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ActivityRow, createSqliteCollabStore } from "./store.js";

const row = (id: string, over: Partial<ActivityRow> = {}): ActivityRow => ({
  id,
  at: 100,
  kind: "message",
  title: "Gaber sent a message",
  body: "hi",
  conv: "",
  thread: "",
  login: "gaber",
  read: false,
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
  dir = mkdtempSync(join(tmpdir(), "collab-v18-"));
  path = join(dir, "collab.db");
});
afterEach(() => {
  // Windows refuses to delete a database file that is still open.
  for (const s of opened.splice(0)) {
    try {
      s.close();
    } catch {
      // already closed by the test
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

describe("activity_log (schema v18)", () => {
  it("stores lines newest first and ignores a repeated id", () => {
    const s = openStore(path);
    s.putActivity(row("a", { at: 1 }));
    s.putActivity(row("b", { at: 3 }));
    s.putActivity(row("c", { at: 2 }));
    s.putActivity(row("a", { at: 9, title: "changed" }));
    expect(s.activity(10).map((r) => r.id)).toEqual(["b", "c", "a"]);
    expect(s.activity(2)).toHaveLength(2);
    expect(s.activity(10)[2]?.title).toBe("Gaber sent a message");
    expect(s.unreadActivity()).toBe(3);
  });

  it("marks read by id, conversation, thread, threads and all", () => {
    const s = openStore(path);
    s.putActivity(row("main1", { conv: "c1" }));
    s.putActivity(row("th1", { conv: "c1", thread: "r1", kind: "thread" }));
    s.putActivity(row("th2", { conv: "c2", thread: "r2", kind: "thread" }));
    s.putActivity(row("other", { conv: "c2" }));
    s.putActivity(row("call", { kind: "call" }));
    expect(s.markActivityRead({ id: "call" })).toBe(1);
    expect(s.markActivityRead({ id: "call" })).toBe(0);
    expect(s.markActivityRead({ conv: "c1", thread: "" })).toBe(1);
    expect(s.markActivityRead({ conv: "c1", thread: "r1" })).toBe(1);
    expect(s.unreadActivity()).toBe(2);
    expect(s.markActivityRead({ threads: true, conv: "c9" })).toBe(0);
    expect(s.markActivityRead({ threads: true })).toBe(1);
    expect(s.markActivityRead({ conv: "c2" })).toBe(1);
    s.putActivity(row("x"));
    expect(s.markActivityRead({ all: true })).toBe(1);
    expect(s.unreadActivity()).toBe(0);
    expect(s.activity(10).every((r) => r.read)).toBe(true);
  });

  it("prunes by age and by cap, keeping the newest", () => {
    const s = openStore(path);
    for (let i = 1; i <= 6; i++) s.putActivity(row(`r${i}`, { at: i * 10 }));
    s.pruneActivity(25, 100);
    expect(s.activity(10).map((r) => r.id)).toEqual(["r6", "r5", "r4", "r3"]);
    s.pruneActivity(0, 2);
    expect(s.activity(10).map((r) => r.id)).toEqual(["r6", "r5"]);
  });

  it("keeps a line after its conversation is deleted", () => {
    const s = openStore(path);
    s.putActivity(row("a", { conv: "gone" }));
    s.deleteConversation("gone");
    expect(s.activity(10)).toHaveLength(1);
  });

  it("pages, narrows by kind or unread, and counts unread by kind", () => {
    const s = openStore(path);
    for (let i = 1; i <= 5; i++) {
      s.putActivity(row(`r${i}`, { at: i, kind: i % 2 === 0 ? "pr" : "message", read: i === 5 }));
    }
    expect(s.activity(2).map((r) => r.id)).toEqual(["r5", "r4"]);
    expect(s.activity(2, { before: "r4" }).map((r) => r.id)).toEqual(["r3", "r2"]);
    expect(s.activity(10, { kinds: ["pr"] }).map((r) => r.id)).toEqual(["r4", "r2"]);
    expect(s.activity(10, { unread: true }).map((r) => r.id)).toEqual(["r4", "r3", "r2", "r1"]);
    expect(s.unreadActivity(["pr"])).toBe(2);
    expect(s.unreadActivity(["call"])).toBe(0);
  });

  it("drops quoted text with clearActivityBodies, a deleted conversation or message", () => {
    const s = openStore(path);
    s.putActivity(row("a", { body: "quote", kind: "message" }));
    s.putActivity(row("b", { body: "pr title", kind: "pr" }));
    s.putActivity(row("c", { body: "Voice", kind: "call" }));
    s.clearActivityBodies(["message", "pr"]);
    expect(s.activity(10).map((r) => r.body)).toEqual(["Voice", "", ""]);
    s.putActivity(row("d", { body: "x", conv: "gone" }));
    s.deleteConversation("gone");
    expect(s.activity(1)[0]?.body).toBe("");
  });

  it("counts alone: calls and polled PR turns, not a PR turn a marker reply raised", () => {
    const s = openStore(path);
    s.putActivity(row("call1", { kind: "call", login: "sara" }));
    s.putActivity(row("call2", { kind: "call", login: "omar" }));
    s.putActivity(row("poll", { kind: "pr", login: "" }));
    s.putActivity(row("marker", { kind: "pr", login: "gaber" }));
    s.putActivity(row("msg", { kind: "message" }));
    expect(s.unreadActivityAlone()).toBe(3);
    expect(s.markActivityRead({ calls: true, login: "sara" })).toBe(1);
    expect(s.unreadActivityAlone()).toBe(2);
    expect(s.markActivityRead({ calls: true })).toBe(1);
    expect(s.unreadActivityAlone()).toBe(1);
  });

  it("an edited or deleted message clears its conversation's quoted bodies", () => {
    const s = openStore(path);
    const conv = {
      id: "conv".padEnd(22, "x"),
      kind: "direct" as const,
      members: ["alice", "bob"],
      creator: "alice",
      createdAt: 1,
      readSeq: 0,
    };
    s.putConversation(conv);
    const msg = (id: string) => ({
      conv: conv.id,
      id: id.padEnd(22, "x"),
      sender: "bob",
      at: 5,
      text: "old secret",
      sig: "s",
      receivedAt: 5,
    });
    s.putChatMessage(msg("m1"));
    s.putChatMessage(msg("m2"));
    s.putActivity(row("a", { conv: conv.id, body: "old secret" }));
    expect(s.editChatMessage(conv.id, "m1".padEnd(22, "x"), "new", 6)).toBe(true);
    expect(s.activity(5)[0]?.body).toBe("");
    s.putActivity(row("b", { conv: conv.id, body: "again" }));
    expect(s.deleteChatMessage(conv.id, "m2".padEnd(22, "x"), 7)).toBe(true);
    expect(s.activity(5).every((r) => r.body === "")).toBe(true);
  });

  it("upgrades a v17 database in place and keeps its data", () => {
    const first = openStore(path);
    first.putActivity(row("a"));
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE activity_log; PRAGMA user_version = 17;");
    raw.close();
    const s = openStore(path);
    expect(s.activity(10)).toEqual([]);
    s.putActivity(row("b"));
    expect(s.activity(10)).toHaveLength(1);
    const check = new DatabaseSync(path);
    expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: 18 });
    check.close();
  });

  it("repairs a v18 database that lost the table", () => {
    openStore(path);
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE activity_log");
    raw.close();
    const s = openStore(path);
    s.putActivity(row("a"));
    expect(s.activity(10)).toHaveLength(1);
  });

  it("opens a newer database without touching it", () => {
    openStore(path);
    const raw = new DatabaseSync(path);
    raw.exec("PRAGMA user_version = 19");
    raw.close();
    openStore(path);
    const check = new DatabaseSync(path);
    expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: 19 });
    check.close();
  });
});
