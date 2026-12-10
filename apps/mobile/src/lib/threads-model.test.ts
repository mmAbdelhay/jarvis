import { describe, expect, it } from "vitest";
import type { ThreadSummary } from "./chat-store";
import { threadRows, threadsUnread } from "./threads-model";

const th = (over: Partial<ThreadSummary>): ThreadSummary => ({
  conv: "c1",
  root: "r1",
  from: "bob",
  at: 10,
  text: "first",
  mine: false,
  replies: 1,
  unread: 0,
  lastReplyAt: 10,
  repliers: [],
  ...over,
});
const convs = [
  { id: "c1", members: ["me", "bob"] },
  { id: "g1", title: "Pairing", members: ["me", "bob", "sara"] },
];

describe("threadRows", () => {
  const threads = [
    th({ root: "a", lastReplyAt: 20, unread: 0 }),
    th({
      root: "b",
      conv: "g1",
      lastReplyAt: 30,
      last: { from: "sara", at: 50, text: "ok" },
      unread: 2,
    }),
    th({ root: "c", lastReplyAt: 40, unread: 1 }),
  ];

  it("lists newest activity first and names where each lives", () => {
    const rows = threadRows({ threads, conversations: convs, self: "Me", filter: "all" });
    expect(rows.map((r) => r.root)).toEqual(["b", "c", "a"]);
    expect(rows.map((r) => r.convName)).toEqual(["Pairing", "@bob", "@bob"]);
  });

  it("filters to unread, and by search", () => {
    expect(
      threadRows({ threads, conversations: convs, self: "me", filter: "unread" }).map(
        (r) => r.root,
      ),
    ).toEqual(["b", "c"]);
    expect(
      threadRows({ threads, conversations: convs, self: "me", filter: "all", query: "pair" }).map(
        (r) => r.root,
      ),
    ).toEqual(["b"]);
  });

  it("adds up the unread replies", () => {
    expect(threadsUnread(threads)).toBe(3);
  });
});
