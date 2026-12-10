import { type CollabStore, createSqliteCollabStore } from "@jarvis/platform";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ACTIVITY_MAX,
  ACTIVITY_RETENTION_MS,
  type ActivityService,
  activityOfAlert,
  createActivityService,
} from "./collab-activity.js";

const DAY = 86_400_000;

function harness(previews = true) {
  const store: CollabStore = createSqliteCollabStore(":memory:");
  let now = 10 * DAY;
  let n = 0;
  const pushes: number[] = [];
  const state = { previews };
  const svc: ActivityService = createActivityService({
    store,
    now: () => now,
    id: () => `a${++n}`,
    previews: () => state.previews,
    push: (unread) => pushes.push(unread),
  });
  return {
    store,
    svc,
    pushes,
    state,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
});

describe("activity service", () => {
  it("records a line, lists it newest first and pushes the unread count", () => {
    h.svc.record({ kind: "message", title: "Gaber sent a message", body: "hi", conv: "c1" });
    h.tick(1000);
    h.svc.record({ kind: "mention", title: "Omar mentioned you", body: "look", login: "omar" });
    const { entries, unread } = h.svc.list({});
    expect(unread).toBe(2);
    expect(entries.map((e) => e.kind)).toEqual(["mention", "message"]);
    expect(entries[1]).toEqual({
      id: "a1",
      at: 10 * DAY,
      kind: "message",
      title: "Gaber sent a message",
      body: "hi",
      conv: "c1",
      read: false,
    });
    expect(entries[0]?.login).toBe("omar");
    expect(h.pushes).toEqual([1, 2]);
  });

  it("stores no body for chat and PR lines when previews are off", () => {
    h.state.previews = false;
    h.svc.record({ kind: "message", title: "@gaber sent you a message", body: "secret" });
    h.svc.record({ kind: "thread", title: "t", body: "secret" });
    h.svc.record({ kind: "pr", title: "Your turn on acme/api #1", body: "Fix the vault" });
    h.svc.record({ kind: "mention", title: "m", body: "secret" });
    h.svc.record({ kind: "call", title: "Missed voice call from @sara", body: "Voice" });
    const bodies = h.svc.list({}).entries.map((e) => e.body);
    expect(bodies).toEqual(["Voice", "", "", "", ""]);
    expect(JSON.stringify(h.store.activity(10))).not.toContain("secret");
    expect(JSON.stringify(h.store.activity(10))).not.toContain("vault");
  });

  it("filters", () => {
    h.svc.record({ kind: "message", title: "a" });
    h.svc.record({ kind: "mention", title: "b" });
    h.svc.record({ kind: "thread", title: "c" });
    h.svc.record({ kind: "pr", title: "d" });
    h.svc.record({ kind: "call", title: "e" });
    h.svc.record({ kind: "request", title: "f" });
    const kinds = (f: string) =>
      h.svc
        .list({ filter: f as never })
        .entries.map((e) => e.title)
        .sort()
        .join("");
    expect(kinds("all")).toBe("abcdef");
    expect(kinds("mention")).toBe("b");
    expect(kinds("thread")).toBe("c");
    expect(kinds("pr")).toBe("d");
    expect(kinds("call")).toBe("e");
    h.svc.markRead({ id: "a1" });
    expect(kinds("unread")).toBe("bcdef");
    expect(h.svc.list({ filter: "unread" }).unread).toBe(5);
  });

  it("marks one, a conversation, its threads, or everything read and pushes", () => {
    h.svc.record({ kind: "message", title: "m", conv: "c1" });
    h.svc.record({ kind: "thread", title: "t", conv: "c1", thread: "r1" });
    h.svc.record({ kind: "thread", title: "t2", conv: "c2", thread: "r2" });
    h.svc.record({ kind: "call", title: "c" });
    h.pushes.length = 0;
    h.svc.readConversation({ conv: "c1", thread: "" });
    expect(h.pushes).toEqual([3]);
    h.svc.readConversation({ conv: "c1", thread: "r1" });
    h.svc.readConversation({ conv: "c1", thread: "r1" });
    expect(h.pushes).toEqual([3, 2]);
    h.svc.readThreads({});
    expect(h.svc.list({}).unread).toBe(1);
    h.svc.markRead({ all: true });
    expect(h.svc.list({}).unread).toBe(0);
    expect(h.pushes.at(-1)).toBe(0);
    expect(h.svc.markRead({ id: "nope" })).toBe(0);
  });

  it("drops lines older than 30 days and keeps at most 2000", () => {
    h.svc.record({ kind: "message", title: "old" });
    h.tick(ACTIVITY_RETENTION_MS + 1000);
    h.svc.record({ kind: "message", title: "new" });
    expect(h.svc.list({}).entries.map((e) => e.title)).toEqual(["new"]);
    for (let i = 0; i < ACTIVITY_MAX + 5; i++) h.store.putActivity(row(i));
    h.svc.record({ kind: "message", title: "last" });
    expect(h.store.activity(5000)).toHaveLength(ACTIVITY_MAX);
    expect(h.svc.list({}).entries[0]?.title).toBe("last");
  });

  it("limits a list", () => {
    for (let i = 0; i < 5; i++) h.svc.record({ kind: "message", title: String(i) });
    expect(h.svc.list({ limit: 2 }).entries).toHaveLength(2);
  });
});

describe("activityOfAlert", () => {
  it("logs missed calls and requests, not live call signals or presence", () => {
    expect(
      activityOfAlert({ kind: "missed-call", body: "Missed voice call from @sara", login: "sara" }),
    ).toEqual({
      kind: "call",
      title: "Missed voice call from @sara",
      login: "sara",
    });
    expect(activityOfAlert({ kind: "other", body: "@x wants to connect" })).toEqual({
      kind: "request",
      title: "@x wants to connect",
    });
    for (const kind of ["call", "call-end", "online"] as const) {
      expect(activityOfAlert({ kind, body: "x" })).toBeUndefined();
    }
  });

  it("an explicit entry wins and carries the conversation and thread", () => {
    expect(
      activityOfAlert(
        { kind: "message", body: "Gaber: hi", conv: "c", thread: "r", login: "gaber" },
        { kind: "thread", title: "Gaber replied in a thread", body: "hi" },
      ),
    ).toEqual({
      kind: "thread",
      title: "Gaber replied in a thread",
      body: "hi",
      conv: "c",
      thread: "r",
      login: "gaber",
    });
  });
});

function row(i: number) {
  return {
    id: `x${i}`,
    at: 39 * DAY + i,
    kind: "message",
    title: "",
    body: "",
    conv: "",
    thread: "",
    login: "",
    read: false,
  };
}
