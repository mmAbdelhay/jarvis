import { describe, expect, it } from "vitest";
import type { ThreadSummary } from "./chat-store";
import { hasTasks, taskFilterCount, type TaskView } from "./task-share-model";
import { filterCount, taskRows, threadRows, threadsUnread, visibleFilters } from "./threads-model";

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

describe("PR review filters", () => {
  const pr = (over: Record<string, unknown>) => ({
    repo: "acme/api",
    number: 1,
    url: "https://github.com/acme/api/pull/1",
    mode: "tracking" as const,
    status: "waiting-review" as const,
    turn: "me" as const,
    ...over,
  });
  const threads = [
    th({ root: "a", lastReplyAt: 50, pr: pr({}) }),
    th({ root: "b", lastReplyAt: 40, pr: pr({ turn: "them", status: "changes-requested" }) }),
    th({ root: "c", lastReplyAt: 30, pr: pr({ turn: "none", status: "merged" }) }),
    th({ root: "d", lastReplyAt: 20 }),
  ];
  const ids = (filter: "pr" | "me" | "them" | "all") =>
    threadRows({ threads, conversations: convs, filter }).map((r) => r.root);

  it("hides the PR chip until a thread tracks a PR", () => {
    expect(visibleFilters([th({})])).toEqual(["all", "unread"]);
    expect(visibleFilters(threads)).toEqual(["all", "unread", "pr"]);
  });
  it("lists PR threads, then by whose turn", () => {
    expect(ids("pr")).toEqual(["a", "b", "c"]);
    expect(ids("me")).toEqual(["a"]);
    expect(ids("them")).toEqual(["b"]);
    expect(ids("all")).toEqual(["a", "b", "c", "d"]);
  });
  it("counts what each chip would show", () => {
    expect(filterCount(threads, "all")).toBe(4);
    expect(filterCount(threads, "pr")).toBe(3);
    expect(filterCount(threads, "me")).toBe(1);
    expect(filterCount(threads, "them")).toBe(1);
  });
});

describe("Tasks chip filters and counts", () => {
  const task = (over: Partial<TaskView>): TaskView => ({
    taskId: "t",
    conv: "c1",
    root: "r",
    title: "Fix login",
    status: "todo",
    owner: "bob",
    subtasks: { done: 0, total: 0 },
    waiting: "none",
    pending: 0,
    state: "active",
    unreachable: [],
    role: "mirror",
    ...over,
  });
  const tasks = [
    task({ taskId: "1", waiting: "me" }),
    task({ taskId: "2", conv: "g1", title: "Rotate keys", waiting: "them" }),
    task({ taskId: "3", status: "done" }),
  ];
  it("counts every task and each narrowing; the chip shows only with tasks", () => {
    expect(hasTasks([])).toBe(false);
    expect(hasTasks(tasks)).toBe(true);
    expect(taskFilterCount(tasks, "tasks")).toBe(3);
    expect(taskFilterCount(tasks, "task-me")).toBe(1);
    expect(taskFilterCount(tasks, "task-them")).toBe(1);
    expect(taskFilterCount(tasks, "task-done")).toBe(1);
  });
  it("names where each lives and searches title, place and people", () => {
    const rows = taskRows({ tasks, conversations: convs, self: "me", filter: "tasks" });
    expect(rows.map((r) => r.convName)).toEqual(["@bob", "Pairing", "@bob"]);
    expect(
      taskRows({ tasks, conversations: convs, self: "me", filter: "tasks", query: "rotate" }).map(
        (r) => r.task.taskId,
      ),
    ).toEqual(["2"]);
    expect(
      taskRows({ tasks, conversations: convs, self: "me", filter: "task-done" }).map(
        (r) => r.task.taskId,
      ),
    ).toEqual(["3"]);
  });
});
