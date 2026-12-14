import { describe, expect, it } from "vitest";
import {
  ACTIVITY_FILTERS,
  type ActivityEntry,
  activityRoute,
  filterActivity,
  parseActivity,
  parseActivityEntry,
  unreadCount,
} from "./activity-model";

const e = (over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: "a",
  at: 1,
  kind: "message",
  title: "t",
  body: "",
  read: false,
  ...over,
});

describe("marker lines in Activity previews", () => {
  it("are hidden from the body", () => {
    const v = parseActivityEntry({
      id: "a",
      at: 1,
      kind: "message",
      title: "t",
      body: "hello\njarvis-todo:x1",
      read: false,
    });
    expect(v?.body).toBe("hello");
  });
});

describe("parseActivity", () => {
  it("reads the laptop's answer and skips malformed lines", () => {
    const v = parseActivity({
      entries: [
        {
          id: "a",
          at: 5,
          kind: "pr",
          title: "Your turn",
          body: "x",
          conv: "c",
          thread: "r",
          read: false,
        },
        { id: "", at: 5, title: "bad" },
        { at: 5, title: "no id" },
        "junk",
        { id: "b", at: 6, kind: "future", title: "t", read: true, login: "" },
      ],
      unread: 2,
    });
    expect(v?.unread).toBe(2);
    expect(v?.extra).toBe(0);
    expect(parseActivity({ entries: [], unread: 3, extra: 9 })?.extra).toBe(3);
    expect(v?.entries).toEqual([
      {
        id: "a",
        at: 5,
        kind: "pr",
        title: "Your turn",
        body: "x",
        conv: "c",
        thread: "r",
        read: false,
      },
      { id: "b", at: 6, kind: "message", title: "t", body: "", read: true },
    ]);
    expect(parseActivity(null)).toBeUndefined();
    expect(parseActivity({ entries: "x" })).toBeUndefined();
    expect(parseActivityEntry({ id: "a", at: Number.NaN, title: "t" })).toBeUndefined();
  });
});

describe("filters", () => {
  const list = [
    e({ id: "1", kind: "mention" }),
    e({ id: "2", kind: "thread", read: true }),
    e({ id: "3", kind: "pr" }),
    e({ id: "4", kind: "call" }),
  ];
  it("narrows by kind and by unread", () => {
    expect(filterActivity(list, "all")).toHaveLength(4);
    expect(filterActivity(list, "unread").map((x) => x.id)).toEqual(["1", "3", "4"]);
    expect(filterActivity(list, "mention").map((x) => x.id)).toEqual(["1"]);
    expect(filterActivity(list, "thread").map((x) => x.id)).toEqual(["2"]);
    expect(filterActivity(list, "pr").map((x) => x.id)).toEqual(["3"]);
    expect(filterActivity(list, "call").map((x) => x.id)).toEqual(["4"]);
    expect(unreadCount(list)).toBe(3);
  });
});

describe("activityRoute", () => {
  it("opens the thread, the conversation or the person", () => {
    expect(activityRoute(e({ conv: "c", thread: "r" }))).toEqual({
      pathname: "/thread",
      params: { conv: "c", root: "r" },
    });
    expect(activityRoute(e({ conv: "c" }))).toEqual({ pathname: "/chat", params: { conv: "c" } });
    expect(activityRoute(e({ kind: "call", login: "sara" }))).toEqual({
      pathname: "/chat",
      params: { to: "sara" },
    });
    expect(activityRoute(e({ kind: "request", login: "sara" }))).toBeUndefined();
    expect(activityRoute(e())).toBeUndefined();
  });
});

describe("the task kind", () => {
  it("is a known kind and a filter chip, not folded into message", () => {
    expect(
      parseActivityEntry({ id: "a", at: 1, kind: "task", title: "t", read: false })?.kind,
    ).toBe("task");
    expect(ACTIVITY_FILTERS).toContain("task");
    const entries = [e({ id: "1", kind: "task" }), e({ id: "2", kind: "pr" })];
    expect(filterActivity(entries, "task").map((x) => x.id)).toEqual(["1"]);
  });
});
