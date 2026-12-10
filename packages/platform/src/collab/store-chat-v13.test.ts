import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ConversationRow,
  createSqliteCollabStore,
  type NewChatMessage,
  REACTION_ROWS_MAX,
} from "./store.js";

const id22 = (seed: string): string => seed.padEnd(22, "x").slice(0, 22);
const CONV = id22("conv");
const A = id22("a");
const B = id22("b");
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
  id: A,
  sender: "bob",
  at: 10,
  text: "hi",
  sig: "sig",
  receivedAt: 2,
  ...over,
});

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collab-v13-"));
  path = join(dir, "collab.db");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("chat (schema v13): threads, edits, deletes, reactions, pins, scheduled", () => {
  it("migrates a v12 database without losing messages", () => {
    const first = createSqliteCollabStore(path);
    first.putConversation(conv());
    first.putChatMessage(msg());
    first.close();
    // Make it the v12 shape again: no v13 columns or tables.
    const raw = new DatabaseSync(path);
    raw.exec(`
      DROP INDEX IF EXISTS messages_by_thread;
      ALTER TABLE messages DROP COLUMN thread;
      ALTER TABLE messages DROP COLUMN editedAt;
      ALTER TABLE messages DROP COLUMN deleted;
      DROP TABLE reactions; DROP TABLE pins; DROP TABLE scheduled;
      PRAGMA user_version = 12;
    `);
    raw.close();
    const s = createSqliteCollabStore(path);
    expect(s.chatMessage(CONV, A)).toMatchObject({ text: "hi", sender: "bob" });
    expect(s.chatMessage(CONV, A)).not.toHaveProperty("thread");
    expect(s.chatMessage(CONV, A)).not.toHaveProperty("deleted");
    expect(
      s.putReaction({ conv: CONV, id: A, login: "bob", emoji: "👍", active: true, at: 1 }),
    ).toBe(true);
    expect(s.putChatMessage(msg({ id: B, thread: A }))).toBe(true);
    expect(s.chatMessage(CONV, B)?.thread).toBe(A);
    s.close();
    const again = new DatabaseSync(path);
    expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 16 });
    again.close();
  });

  it("edits only forward in time, and never a deleted message", () => {
    const s = createSqliteCollabStore(":memory:");
    s.putConversation(conv());
    s.putChatMessage(msg());
    expect(s.editChatMessage(CONV, A, "v2", 20)).toBe(true);
    expect(s.editChatMessage(CONV, A, "old", 15)).toBe(false);
    expect(s.editChatMessage(CONV, A, "before", 5)).toBe(false);
    expect(s.chatMessage(CONV, A)).toMatchObject({ text: "v2", editedAt: 20 });
    expect(s.deleteChatMessage(CONV, A, 30)).toBe(true);
    expect(s.deleteChatMessage(CONV, A, 31)).toBe(false);
    expect(s.chatMessage(CONV, A)).toMatchObject({ text: "", deleted: true });
    expect(s.editChatMessage(CONV, A, "back", 40)).toBe(false);
    s.close();
  });

  it("drops a deleted message's reactions and pin, and does not count it unread", () => {
    const s = createSqliteCollabStore(":memory:");
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.putReaction({ conv: CONV, id: A, login: "carol", emoji: "🎉", active: true, at: 11 });
    s.putPin({ conv: CONV, id: A, active: true, by: "carol", at: 12 });
    expect(s.unreadCount(CONV, "alice")).toBe(1);
    s.deleteChatMessage(CONV, A, 13);
    expect(s.reactions(CONV)).toEqual([]);
    expect(s.pins(CONV)).toEqual([]);
    expect(s.unreadCount(CONV, "alice")).toBe(0);
    s.close();
  });

  it("keeps the newest reaction state per person and emoji", () => {
    const s = createSqliteCollabStore(":memory:");
    s.putConversation(conv());
    s.putChatMessage(msg());
    const r = { conv: CONV, id: A, login: "carol", emoji: "👍" };
    expect(s.putReaction({ ...r, active: true, at: 5 })).toBe(true);
    expect(s.putReaction({ ...r, active: true, at: 6 })).toBe(false);
    expect(s.putReaction({ ...r, active: false, at: 7 })).toBe(true);
    // A late add, older than the removal, does not bring it back.
    expect(s.putReaction({ ...r, active: true, at: 6 })).toBe(false);
    expect(s.reactions(CONV)).toEqual([]);
    expect(s.putReaction({ ...r, active: true, at: 8 })).toBe(true);
    expect(s.reactions(CONV)).toEqual([{ ...r, active: true, at: 8 }]);
    s.close();
  });

  it("pins and unpins, newest first", () => {
    const s = createSqliteCollabStore(":memory:");
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.putChatMessage(msg({ id: B, at: 11 }));
    s.putPin({ conv: CONV, id: A, active: true, by: "bob", at: 5 });
    s.putPin({ conv: CONV, id: B, active: true, by: "alice", at: 6 });
    expect(s.pins(CONV).map((p) => p.id)).toEqual([B, A]);
    expect(s.putPin({ conv: CONV, id: A, active: false, by: "alice", at: 4 })).toBe(false);
    expect(s.putPin({ conv: CONV, id: A, active: false, by: "alice", at: 7 })).toBe(true);
    expect(s.pins(CONV).map((p) => p.id)).toEqual([B]);
    s.close();
  });

  it("marks a conversation unread from a message", () => {
    const s = createSqliteCollabStore(":memory:");
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.putChatMessage(msg({ id: B, at: 11 }));
    s.setReadSeq(CONV, 1_000);
    expect(s.unreadCount(CONV, "alice")).toBe(0);
    s.markUnreadFrom(CONV, B);
    expect(s.unreadCount(CONV, "alice")).toBe(1);
    s.markUnreadFrom(CONV, A);
    expect(s.unreadCount(CONV, "alice")).toBe(2);
    s.markUnreadFrom(CONV, id22("nope"));
    expect(s.unreadCount(CONV, "alice")).toBe(2);
    s.close();
  });

  it("stores scheduled messages until deleted, and drops them with their conversation", () => {
    const s = createSqliteCollabStore(":memory:");
    s.putConversation(conv());
    s.putScheduled({ sid: "s1", conv: CONV, text: "later", sendAt: 99, createdAt: 1 });
    s.putScheduled({ sid: "s2", conv: CONV, text: "online", whenOnline: "bob", createdAt: 2 });
    expect(s.scheduled()).toEqual([
      { sid: "s1", conv: CONV, text: "later", sendAt: 99, createdAt: 1 },
      { sid: "s2", conv: CONV, text: "online", whenOnline: "bob", createdAt: 2 },
    ]);
    expect(s.deleteScheduled("s1")).toBe(true);
    expect(s.deleteScheduled("s1")).toBe(false);
    s.deleteConversation(CONV);
    expect(s.scheduled()).toEqual([]);
    s.close();
  });

  it("stores no removal of a reaction that was never there", () => {
    const s = createSqliteCollabStore(":memory:");
    s.putConversation(conv());
    s.putChatMessage(msg());
    expect(
      s.putReaction({ conv: CONV, id: A, login: "bob", emoji: "👍", active: false, at: 5 }),
    ).toBe(false);
    // Nothing remembered: a later add still applies.
    expect(
      s.putReaction({ conv: CONV, id: A, login: "bob", emoji: "👍", active: true, at: 1 }),
    ).toBe(true);
    s.close();
  });

  it("keeps at most REACTION_ROWS_MAX rows per person per message, pruning old removed ones", () => {
    const s = createSqliteCollabStore(":memory:");
    s.putConversation(conv());
    s.putChatMessage(msg());
    const emoji = (n: number): string => String.fromCodePoint(0x1f600 + n);
    // 60 add-then-remove pairs: removed rows pile up, the oldest are pruned.
    for (let n = 0; n < 60; n++) {
      s.putReaction({ conv: CONV, id: A, login: "bob", emoji: emoji(n), active: true, at: n * 2 });
      s.putReaction({
        conv: CONV,
        id: A,
        login: "bob",
        emoji: emoji(n),
        active: false,
        at: n * 2 + 1,
      });
    }
    // All REACTION_ROWS_MAX rows held active: one more is refused.
    for (let n = 0; n < REACTION_ROWS_MAX; n++) {
      s.putReaction({
        conv: CONV,
        id: A,
        login: "bob",
        emoji: emoji(100 + n),
        active: true,
        at: 500 + n,
      });
    }
    expect(s.reactions(CONV)).toHaveLength(REACTION_ROWS_MAX);
    expect(
      s.putReaction({ conv: CONV, id: A, login: "bob", emoji: "🔥", active: true, at: 999 }),
    ).toBe(false);
    expect(s.reactions(CONV)).toHaveLength(REACTION_ROWS_MAX);
    s.close();
  });
});

describe("call history (schema v14): talk time and screen sharing", () => {
  it("adds answeredAt and screen to a v13 history; old rows read as before", () => {
    const first = createSqliteCollabStore(path);
    const row = {
      call: "c1",
      caller: "bob",
      direction: "in" as const,
      peer: "bob",
      members: "alice,bob",
      kind: "audio" as const,
      outcome: "completed",
      startedAt: 1,
      endedAt: 10,
    };
    first.putCallHistory(row);
    first.close();
    const raw = new DatabaseSync(path);
    raw.exec(`
      ALTER TABLE call_history DROP COLUMN answeredAt;
      ALTER TABLE call_history DROP COLUMN screen;
      PRAGMA user_version = 13;
    `);
    raw.close();
    const s = createSqliteCollabStore(path);
    expect(s.callHistory(10)).toEqual([row]);
    s.putCallHistory({ ...row, call: "c2", answeredAt: 4, screen: true, endedAt: 20 });
    expect(s.callHistory(10)[0]).toEqual({
      ...row,
      call: "c2",
      answeredAt: 4,
      screen: true,
      endedAt: 20,
    });
    s.close();
  });
});

describe("contact grants (schema v15)", () => {
  it("adds the table to a v14 database and keeps the latest grants per contact", () => {
    createSqliteCollabStore(path).close();
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE contact_grants; PRAGMA user_version = 14;");
    raw.close();
    const s = createSqliteCollabStore(path);
    expect(s.contactGrants("bob")).toBeUndefined();
    const g = [{ key: "github.com/acme/app", name: "App", role: "agent-chat" as const }];
    s.putContactGrants("bob", g, 1);
    s.putContactGrants(
      "bob",
      [...g, { key: "github.com/acme/web", name: "Web", role: "live-edit" as const }],
      2,
    );
    expect(s.contactGrants("bob")).toHaveLength(2);
    expect(Object.keys(s.allContactGrants())).toEqual(["bob"]);
    s.deleteContactGrants("bob");
    expect(s.contactGrants("bob")).toBeUndefined();
    s.close();
    const again = new DatabaseSync(path);
    expect(again.prepare("PRAGMA user_version").get()).toEqual({ user_version: 16 });
    again.close();
  });
});
