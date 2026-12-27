// "Open PR thread" in Reviews, on This phone: Reviews takes the thread from the PR service's list
// (compose's `prThreads`), so what has to be there is the laptop's tracked thread, copied over.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyPeople, createSqliteCollabStore, exportPeople } from "@jarvis/platform";
import { afterEach, expect, it } from "vitest";
import { createPrsService } from "./core/collab-prs.js";

const dir = mkdtempSync(join(tmpdir(), "people-reviews-"));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("gives Reviews on This phone the thread of a pull request tracked on the laptop", () => {
  const laptopDb = join(dir, "laptop.db");
  const laptop = createSqliteCollabStore(laptopDb);
  const phone = createSqliteCollabStore(join(dir, "phone.db"));
  laptop.upsertContact({
    login: "bob",
    displayLogin: "bob",
    fp: "f",
    mbox: "m",
    state: "active",
    roles: {},
    addedAt: 1,
  });
  laptop.putConversation({
    id: "c1",
    kind: "direct",
    members: ["bob", "me"],
    creator: "",
    createdAt: 1,
    readSeq: 0,
  });
  laptop.putChatMessage({
    conv: "c1",
    id: "r1",
    sender: "me",
    at: 1,
    text: "https://github.com/acme/shop/pull/5",
    sig: "s",
    receivedAt: 1,
  });
  laptop.putPrThread({
    conv: "c1",
    root: "r1",
    repo: "acme/shop",
    number: 5,
    title: "",
    mode: "tracking",
    offeredBy: "me",
    gh: "",
    ghState: "unknown",
    checkedAt: 0,
    status: "changes-requested",
    turn: "me",
    round: 1,
    author: "me",
    manual: "changes-requested",
    events: "[]",
  });
  applyPeople(join(dir, "phone.db"), {
    incoming: { ...exportPeople(laptopDb, "me"), tasks: [] },
    base: {},
    prefer: "incoming",
    self: "me",
  });
  const prs = createPrsService({
    store: phone,
    self: () => "me",
    now: () => 1,
    gh: {} as never,
    push: () => {},
    send: async () => {},
    active: () => true,
  });
  expect(prs.list("all")).toMatchObject([
    { conv: "c1", root: "r1", view: { repo: "acme/shop", number: 5, turn: "me" } },
  ]);
  laptop.close();
  phone.close();
});
