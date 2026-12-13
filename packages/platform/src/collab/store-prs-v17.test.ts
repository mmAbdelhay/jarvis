import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ConversationRow, createSqliteCollabStore, type PrThreadRow } from "./store.js";

const CONV = "conv".padEnd(22, "x");
const ROOT = "root".padEnd(22, "x");
const conv = (): ConversationRow => ({
  id: CONV,
  kind: "direct",
  members: ["alice", "bob"],
  creator: "alice",
  createdAt: 1,
  readSeq: 0,
});
const row = (over: Partial<PrThreadRow> = {}): PrThreadRow => ({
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
  dir = mkdtempSync(join(tmpdir(), "collab-v17-"));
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

describe("pr_threads (schema v17)", () => {
  it("stores, updates, lists and deletes a tracked thread", () => {
    const s = openStore(path);
    s.putConversation(conv());
    expect(s.prThreads()).toEqual([]);
    s.putPrThread(row());
    expect(s.prThread(CONV, ROOT)).toEqual(row());
    s.putPrThread(row({ status: "approved", turn: "none", round: 2, checkedAt: 99 }));
    expect(s.prThreads()).toHaveLength(1);
    expect(s.prThread(CONV, ROOT)).toMatchObject({ status: "approved", round: 2, checkedAt: 99 });
    s.deletePrThread(CONV, ROOT);
    expect(s.prThread(CONV, ROOT)).toBeUndefined();
  });

  it("drops a conversation's PR rows with the conversation", () => {
    const s = openStore(path);
    s.putConversation(conv());
    s.putPrThread(row());
    s.deleteConversation(CONV);
    expect(s.prThreads()).toEqual([]);
  });

  it("refuses a row for an unknown conversation", () => {
    const s = openStore(path);
    expect(() => s.putPrThread(row())).toThrow();
  });

  it("upgrades a v16 database in place and keeps its data", () => {
    const first = openStore(path);
    first.putConversation(conv());
    first.putChatMessage({
      conv: CONV,
      id: ROOT,
      sender: "bob",
      at: 5,
      text: "hello",
      sig: "s",
      receivedAt: 5,
    });
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE pr_threads; PRAGMA user_version = 16;");
    raw.close();
    const s = openStore(path);
    expect(s.chatMessage(CONV, ROOT)?.text).toBe("hello");
    s.putPrThread(row());
    expect(s.prThreads()).toHaveLength(1);
    const check = new DatabaseSync(path);
    expect(check.prepare("PRAGMA user_version").get()).toEqual({ user_version: 18 });
    check.close();
  });

  it("repairs a v17 database that lost the table", () => {
    openStore(path).putConversation(conv());
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE pr_threads");
    raw.close();
    const s = openStore(path);
    s.putPrThread(row());
    expect(s.prThreads()).toHaveLength(1);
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
