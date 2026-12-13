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
const conv = (): ConversationRow => ({
  id: CONV,
  kind: "group",
  members: ["alice", "bob"],
  creator: "alice",
  createdAt: 1,
  readSeq: 0,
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

const opened: ReturnType<typeof createSqliteCollabStore>[] = [];
function openStore(file: string): ReturnType<typeof createSqliteCollabStore> {
  const s = createSqliteCollabStore(file);
  opened.push(s);
  return s;
}

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collab-v19-"));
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

describe("quiet chat messages (schema v19)", () => {
  it("upgrades v18 keeping messages, quiet defaults to 0", () => {
    const first = openStore(path);
    first.putConversation(conv());
    first.putChatMessage(msg());
    first.close();
    const raw = new DatabaseSync(path);
    raw.exec("ALTER TABLE messages DROP COLUMN quiet; PRAGMA user_version = 18;");
    raw.close();
    const s = openStore(path);
    const got = s.chatMessage(CONV, ROOT);
    expect(got?.text).toBe("root");
    expect(got?.quiet).toBeUndefined();
    expect(s.unreadCount(CONV, "alice")).toBe(1);
    const check = new DatabaseSync(path);
    expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: 19 });
    expect(
      (check.prepare("SELECT quiet FROM messages WHERE id = ?").get(ROOT) as { quiet: number })
        .quiet,
    ).toBe(0);
    check.close();
  });

  it("a quiet reply does not count as thread unread", () => {
    const s = openStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.putChatMessage(msg({ id: R1, at: 11, thread: ROOT, quiet: true }));
    expect(s.chatMessage(CONV, R1)?.quiet).toBe(true);
    expect(s.unreadThreadMessages(CONV, "alice")).toEqual([]);
  });

  it("a quiet main-feed message does not count as unread", () => {
    const s = openStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg({ quiet: true }));
    expect(s.unreadCount(CONV, "alice")).toBe(0);
    expect(s.unreadMessages(CONV, "alice")).toEqual([]);
  });

  it("a quiet message is not the conversation's last message", () => {
    const s = openStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.putChatMessage(msg({ id: R1, at: 11, thread: ROOT, quiet: true }));
    expect(s.lastChatMessage(CONV)?.id).toBe(ROOT);
    expect(s.chatMessages(CONV, 1)[0]?.id).toBe(R1);
  });

  it("a loud reply after a quiet one counts once", () => {
    const s = openStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.putChatMessage(msg({ id: R1, at: 11, thread: ROOT, quiet: true }));
    s.putChatMessage(msg({ id: R2, at: 12, thread: ROOT }));
    expect(s.unreadThreadMessages(CONV, "alice").map((m) => m.id)).toEqual([R2]);
    expect(s.lastChatMessage(CONV)?.id).toBe(R2);
  });

  it("setChatQuiet makes an unread reply stop counting", () => {
    const s = openStore(path);
    s.putConversation(conv());
    s.putChatMessage(msg());
    s.putChatMessage(msg({ id: R1, at: 11, thread: ROOT }));
    expect(s.unreadThreadMessages(CONV, "alice")).toHaveLength(1);
    s.setChatQuiet(CONV, R1, true);
    expect(s.unreadThreadMessages(CONV, "alice")).toEqual([]);
    s.setChatQuiet(CONV, R1, false);
    expect(s.unreadThreadMessages(CONV, "alice")).toHaveLength(1);
  });
});
