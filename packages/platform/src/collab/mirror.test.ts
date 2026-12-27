import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPeople, exportPeople, peopleDigests, wipePeople } from "./mirror.js";
import { createSqliteCollabStore } from "./store.js";

let dir: string;
let laptop: ReturnType<typeof createSqliteCollabStore>;
let phone: ReturnType<typeof createSqliteCollabStore>;
const paths = () => ({ laptop: join(dir, "laptop.db"), phone: join(dir, "phone.db") });

const contact = (login: string) => ({
  login,
  displayLogin: login,
  fp: `SHA256:${login}`,
  mbox: login.padEnd(32, "0"),
  state: "active" as const,
  roles: {},
  addedAt: 1,
});
const message = (id: string, sender: string) => ({
  conv: "c1",
  id,
  sender,
  at: 10,
  text: id,
  sig: "s",
  receivedAt: 10,
});
const snap = (path: string) => ({ ...exportPeople(path, "me"), tasks: [] });

/** What the app does: phone applies the laptop's, the laptop applies the phone's. */
function sync(base: Record<string, string>): Record<string, string> {
  const l = snap(paths().laptop);
  applyPeople(paths().phone, { incoming: l, base, prefer: "incoming", self: "me" });
  const merged = snap(paths().phone);
  applyPeople(paths().laptop, {
    incoming: merged,
    base: peopleDigests(l),
    prefer: "local",
    self: "me",
  });
  return peopleDigests(merged);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mirror-"));
  laptop = createSqliteCollabStore(paths().laptop);
  phone = createSqliteCollabStore(paths().phone);
  laptop.upsertContact(contact("bob"));
  laptop.putConversation({
    id: "c1",
    kind: "direct",
    members: ["bob", "me"],
    creator: "",
    createdAt: 1,
    readSeq: 0,
  });
});
afterEach(() => {
  laptop.close();
  phone.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("people mirror", () => {
  it("copies, then changes nothing when applied again", () => {
    laptop.putChatMessage(message("a", "bob"));
    const base = sync({});
    const once = snap(paths().phone);
    sync(base);
    expect(snap(paths().phone)).toEqual(once);
    expect(phone.chatMessages("c1", 10).map((m) => m.id)).toEqual(["a"]);
    expect(phone.contacts().map((c) => c.login)).toEqual(["bob"]);
  });

  it("does not bring back an outbox entry the other side delivered", () => {
    const entry = { toMbox: "m", kind: "chat:msg", payload: "{}", createdAt: 1 };
    laptop.enqueueOutbox(entry);
    let base = sync({});
    expect(phone.outbox()).toHaveLength(1);
    phone.removeOutbox(phone.outbox()[0]!.id);
    base = sync(base);
    sync(base);
    expect(laptop.outbox()).toHaveLength(0);
    expect(phone.outbox()).toHaveLength(0);
  });

  it("keeps a pending entry made on either side", () => {
    let base = sync({});
    phone.enqueueOutbox({ toMbox: "m", kind: "chat:msg", payload: "p", createdAt: 1 });
    laptop.enqueueOutbox({ toMbox: "m", kind: "chat:msg", payload: "l", createdAt: 1 });
    base = sync(base);
    sync(base);
    expect(
      laptop
        .outbox()
        .map((e) => e.payload)
        .sort(),
    ).toEqual(["l", "p"]);
    expect(
      phone
        .outbox()
        .map((e) => e.payload)
        .sort(),
    ).toEqual(["l", "p"]);
  });

  it("lets the laptop's removal and block win", () => {
    laptop.upsertContact(contact("eve"));
    let base = sync({});
    laptop.removeContact("eve");
    laptop.upsertContact({ ...contact("bob"), state: "blocked" });
    phone.upsertContact({ ...contact("bob"), name: "Bobby" });
    base = sync(base);
    sync(base);
    for (const store of [laptop, phone]) {
      expect(store.contacts().map((c) => [c.login, c.state])).toEqual([["bob", "blocked"]]);
    }
  });

  it("maps read marks by message id, not by local order", () => {
    laptop.putChatMessage(message("a", "bob"));
    let base = sync({});
    // Read on the phone, which received it while the laptop was off.
    phone.putChatMessage(message("on-phone", "bob"));
    phone.setReadSeq("c1", phone.chatMessage("c1", "on-phone")!.seq);
    base = sync(base);
    sync(base);
    expect(laptop.unreadMessages("c1", "me")).toEqual([]);
  });

  it("never marks read what the other side has not seen", () => {
    let base = sync({});
    // Each receives in its own order.
    laptop.putChatMessage(message("unseen", "bob"));
    phone.putChatMessage(message("read-on-phone", "bob"));
    phone.setReadSeq("c1", phone.chatMessage("c1", "read-on-phone")!.seq);
    base = sync(base);
    sync(base);
    expect(laptop.unreadMessages("c1", "me").map((m) => m.id)).toContain("unseen");
  });

  it("carries removed reactions and deletes", () => {
    laptop.putChatMessage(message("a", "bob"));
    laptop.putReaction({ conv: "c1", id: "a", login: "me", emoji: "👍", active: true, at: 1 });
    const base = sync({});
    phone.putReaction({ conv: "c1", id: "a", login: "me", emoji: "👍", active: false, at: 2 });
    sync(base);
    expect(laptop.reactions("c1")).toEqual([]);
  });

  it("carries a tracked pull request both ways, once", () => {
    const row = {
      conv: "c1",
      root: "a",
      repo: "o/r",
      number: 7,
      title: "",
      mode: "offered",
      offeredBy: "bob",
      gh: "",
      ghState: "unknown",
      checkedAt: 0,
      status: "waiting-review",
      turn: "me",
      round: 1,
      author: "bob",
      manual: "",
      events: "[]",
    };
    laptop.putChatMessage(message("a", "bob"));
    laptop.putPrThread(row);
    let base = sync({});
    expect(phone.prThreads()).toEqual([row]);
    // The phone accepts it; the laptop only polls GitHub meanwhile.
    phone.putPrThread({ ...row, mode: "tracking" });
    laptop.putPrThread({ ...row, checkedAt: 50, title: "Fix it" });
    base = sync(base);
    sync(base);
    for (const store of [laptop, phone]) {
      expect(store.prThreads()).toEqual([
        { ...row, mode: "tracking", checkedAt: 50, title: "Fix it" },
      ]);
    }
  });

  it("wipes everything about people", () => {
    laptop.putChatMessage(message("a", "bob"));
    sync({});
    wipePeople(paths().phone);
    expect(phone.contacts()).toEqual([]);
    expect(phone.conversations()).toEqual([]);
  });
});
