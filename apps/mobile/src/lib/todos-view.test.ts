import type { Point } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import type { TodoSnapshotView } from "./todos-store";
import {
  becameOpen,
  buildSections,
  childrenByParent,
  commentTime,
  dashboardPoints,
  dueView,
  filteredList,
  listItems,
  listPills,
  canAddSubtask,
  MAX_DEPTH,
  pointDepth,
  parseSearchQuery,
  pointIdFromParam,
  rowModel,
  sessionLine,
  shareBadges,
  sharedItems,
  subtaskProgress,
  todosSubtitle,
} from "./todos-view";

const point = (id: string, over: Partial<Point> = {}): Point => ({
  id,
  listId: "l1",
  title: `Point ${id}`,
  priority: 2,
  status: "todo",
  createdAt: 1,
  updatedAt: 2,
  tags: [],
  ...over,
});

const list = (id: string, name: string, archived = false) => ({
  id,
  name,
  kind: "custom" as const,
  owner: "me" as const,
  archived,
  order: 0,
  createdAt: 1,
});

function snapshot(over: Partial<TodoSnapshotView> = {}): TodoSnapshotView {
  return {
    lists: [list("l1", "Inbox"), list("l2", "Payments"), list("l3", "Old", true)],
    archivedLists: [],
    points: [],
    today: { overdue: [], today: [], doing: [], blocked: [], stale: [] },
    upcoming: [],
    counts: { openToday: 0, overdue: 0 },
    tags: [],
    shares: {},
    sources: {},
    ...over,
  };
}

describe("parseSearchQuery", () => {
  it("splits +tags from text", () => {
    expect(parseSearchQuery("+qa login")).toEqual({ tags: ["qa"], text: "login" });
  });
  it("lowercases and NFC-normalises", () => {
    expect(parseSearchQuery("+QA Café")).toEqual({ tags: ["qa"], text: "café" });
  });
  it("ignores a lone + and repeated tags", () => {
    expect(parseSearchQuery("+ +a +A login  ")).toEqual({ tags: ["a"], text: "login" });
    expect(parseSearchQuery("   ")).toEqual({ tags: [], text: "" });
  });
});

describe("buildSections", () => {
  it("orders the groups and drops empty ones", () => {
    const s = snapshot({
      today: {
        overdue: [point("a")],
        today: [],
        doing: [point("b")],
        blocked: [point("c")],
        stale: [],
      },
      upcoming: [point("d")],
    });
    expect(buildSections(s).map((x) => x.key)).toEqual(["overdue", "doing", "blocked", "upcoming"]);
  });
  it("puts open todos no group holds under No date, not done, archived or sub-task ones", () => {
    const list = {
      id: "l1",
      name: "One",
      kind: "project" as const,
      owner: "me" as const,
      archived: false,
      order: 0,
      createdAt: 1,
    };
    const s = snapshot({
      lists: [list, { ...list, id: "sh", kind: "shared" as const }],
      points: [
        point("a"),
        point("b", { due: "2026-12-10" }),
        point("c", { status: "done" }),
        point("d", { parentId: "a" }),
        point("e", { listId: "archived" }),
        point("f", { listId: "sh" }),
      ],
      upcoming: [point("b", { due: "2026-12-10" })],
    });
    expect(buildSections(s).map((x) => [x.key, x.points.map((p) => p.id)])).toEqual([
      ["upcoming", ["b"]],
      ["noDate", ["a"]],
    ]);
  });
});

describe("filteredList", () => {
  const points = [
    point("a", { title: "Login bug", tags: ["qa"] }),
    point("b", { title: "Pay run", listId: "l2" }),
    point("c", { title: "Child login", parentId: "b", listId: "l2" }),
    point("d", { title: "Done one", status: "done" }),
    point("e", { title: "Plain", due: "2026-12-10" }),
  ];
  const s = snapshot({
    points,
    today: { overdue: [], today: [points[4]], doing: [], blocked: [], stale: [] },
  });

  it("filters by list pill, open top-level only", () => {
    const out = filteredList(s, { listId: "l1", search: { tags: [], text: "" } });
    expect(out.points.map((p) => p.id)).toEqual(["e", "a"]);
  });
  it("search by text keeps parents of matching sub-tasks and expands them", () => {
    const out = filteredList(s, { search: parseSearchQuery("child") });
    expect(out.points.map((p) => p.id)).toEqual(["b"]);
    expect(out.expand.has("b")).toBe(true);
  });
  it("search by tag", () => {
    const out = filteredList(s, { search: parseSearchQuery("+qa") });
    expect(out.points.map((p) => p.id)).toEqual(["a"]);
  });
  it("combines a pill and a search", () => {
    const out = filteredList(s, { listId: "l2", search: parseSearchQuery("login") });
    expect(out.points.map((p) => p.id)).toEqual(["b"]);
  });
});

describe("listPills / dashboardPoints / subtitle", () => {
  it("skips archived lists", () => {
    expect(listPills(snapshot()).map((p) => p.name)).toEqual(["Inbox", "Payments"]);
  });
  it("takes overdue first, dedupes, limits to 3", () => {
    const a = point("a");
    const s = snapshot({
      today: {
        overdue: [a],
        today: [a, point("b"), point("c")],
        doing: [point("d")],
        blocked: [],
        stale: [],
      },
    });
    expect(dashboardPoints(s).map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
  it("skips points ticked offline (done) so the tap shows", () => {
    const s = snapshot({
      today: {
        overdue: [],
        today: [point("a", { status: "done" }), point("b")],
        doing: [],
        blocked: [],
        stale: [],
      },
    });
    expect(dashboardPoints(s).map((p) => p.id)).toEqual(["b"]);
  });
  it("words the counts in both languages", () => {
    const counts = { openToday: 3, overdue: 2 };
    expect(todosSubtitle("en", counts)).toBe("3 due today · 2 overdue");
    expect(todosSubtitle("ar", counts)).toContain("3");
    expect(todosSubtitle("ar", counts)).toContain("2");
    expect(todosSubtitle("ar", counts)).not.toBe(todosSubtitle("en", counts));
  });
});

describe("rows", () => {
  const now = new Date(2026, 11, 9, 10, 0); // Wed 9 Dec 2026
  it("writes progress text", () => {
    const kids = [point("x", { status: "done" }), point("y"), point("z")];
    expect(subtaskProgress(kids)?.text).toBe("1/3");
    expect(subtaskProgress([])).toBeUndefined();
  });
  it("builds a row with progress, due and tags", () => {
    const parent = point("p", { priority: 1, tags: ["a", "b"], due: "2026-12-14" });
    const kids = [point("x", { parentId: "p", status: "done" }), point("y", { parentId: "p" })];
    const row = rowModel(parent, kids, now, "en");
    expect(row.priorityLabel).toBe("P1");
    expect(row.progress?.text).toBe("1/2");
    expect(row.due).toEqual({ label: "Mon", tone: "upcoming" });
    expect(row.hasChildren).toBe(true);
    expect(rowModel(point("q"), [], now, "en").progress).toBeUndefined();
  });
  it("groups children by parent", () => {
    const map = childrenByParent([point("a"), point("b", { parentId: "a" })]);
    expect(map.get("a")?.map((p) => p.id)).toEqual(["b"]);
  });
  it("labels dues", () => {
    expect(dueView("2026-12-09", now, "en")).toEqual({ label: "Today", tone: "today" });
    expect(dueView("2026-12-08", now, "en")).toEqual({ label: "Yesterday", tone: "overdue" });
    expect(dueView("2026-12-10", now, "en")).toEqual({ label: "Tomorrow", tone: "upcoming" });
    expect(dueView("2026-12-01", now, "en")).toEqual({ label: "1 Dec", tone: "overdue" });
    expect(dueView("2026-12-09T17:00:00", now, "en")).toEqual({ label: "17:00", tone: "today" });
    expect(dueView("2026-12-09T08:00:00", now, "en")?.tone).toBe("overdue");
    expect(dueView(undefined, now, "en")).toBeUndefined();
    expect(dueView("garbage", now, "en")).toBeUndefined();
  });
});

describe("listItems / pointDepth", () => {
  const a = point("a", { due: "2026-12-10" });
  const b = point("b", { parentId: "a" });
  const c = point("c", { parentId: "b" });
  const s = snapshot({
    points: [a, b, c],
    today: { overdue: [], today: [a], doing: [], blocked: [], stale: [] },
  });
  it("flattens sections into labels and rows", () => {
    const { items } = listItems(s, { search: { tags: [], text: "" } });
    expect(items.map((i) => i.kind)).toEqual(["label", "row"]);
  });
  it("is rows only when filtered", () => {
    const { items } = listItems(s, { listId: "l1", search: { tags: [], text: "" } });
    expect(items.every((i) => i.kind === "row")).toBe(true);
  });
  it("counts depth", () => {
    expect([
      pointDepth(s.points, "a"),
      pointDepth(s.points, "b"),
      pointDepth(s.points, "c"),
    ]).toEqual([0, 1, 2]);
    expect(pointDepth(s.points, "missing")).toBe(0);
    expect(MAX_DEPTH).toBe(3);
  });
  it("matches the desktop: add allowed at depth 0-2, hidden at 3", () => {
    const d = point("d", { parentId: "c" });
    const e = point("e", { parentId: "d" });
    const all = [a, b, c, d, e];
    expect(["a", "b", "c", "d", "e"].map((id) => canAddSubtask(all, id))).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });
});

describe("becameOpen", () => {
  it("fires only on a transition into open", () => {
    expect(becameOpen("reconnecting", "open")).toBe(true);
    expect(becameOpen(undefined, "open")).toBe(true);
    expect(becameOpen("open", "open")).toBe(false);
    expect(becameOpen("open", "closed")).toBe(false);
  });
});

describe("detail helpers", () => {
  it("reads the id param", () => {
    expect(pointIdFromParam(["a%20b", "c"])).toBe("a b");
    expect(pointIdFromParam("%E0%A4%A")).toBe("%E0%A4%A");
    expect(pointIdFromParam(undefined)).toBeUndefined();
  });
  it("shows a comment's clock time today and the date otherwise", () => {
    const now = new Date(2026, 11, 9, 10, 0);
    expect(commentTime(new Date(2026, 11, 9, 8, 5).getTime(), now, "en")).toBe("08:05");
    expect(commentTime(new Date(2026, 11, 1, 17, 0).getTime(), now, "en")).toBe("1 Dec 17:00");
  });
  it("shortens long session ids", () => {
    expect(
      sessionLine({
        pointId: "p",
        sessionId: "7f3a99999999c21",
        agentId: "claude",
        linkedAt: 1,
        state: "running",
      }),
    ).toBe("claude · 7f3a…c21 · running");
  });
});

const sh = (over: Record<string, unknown> = {}) => ({
  taskId: "t",
  role: "owner" as const,
  owner: "me",
  state: "active" as const,
  pending: 0,
  conv: "c",
  root: "r",
  ...over,
});

describe("Shared pill lists shared points", () => {
  const snap = snapshot({
    points: [
      point("a", { title: "Fix login" }),
      point("b", { status: "done" }),
      point("c", { title: "Draft report" }),
      point("d"),
      point("sub", { parentId: "a" }),
    ],
    shares: {
      a: sh({ assignee: "gaber" }),
      b: sh({ role: "mirror", owner: "gaber" }),
      c: sh({ role: "mirror", owner: "gaber", state: "unshared" }),
      sub: sh(),
    },
  });
  it("groups open, done and stopped with labels, skipping sub-tasks and private points", () => {
    const { items } = sharedItems(snap, { tags: [], text: "" });
    expect(
      items.map((i) =>
        i.kind === "group" ? `#${i.group}:${i.count}` : i.kind === "row" ? i.id : "?",
      ),
    ).toEqual(["#open:1", "a", "#done:1", "b", "#stopped:1", "c"]);
  });
  it("is narrowed by a search", () => {
    const { items } = sharedItems(snap, { tags: [], text: "login" });
    expect(
      items.filter((i) => i.kind === "row").map((i) => (i.kind === "row" ? i.id : "")),
    ).toEqual(["a"]);
  });
  it("badges a row from or with, and nothing for a private point or an ended owner share", () => {
    expect(shareBadges(sh({ assignee: "gaber" }), "en")).toEqual([
      { kind: "with", label: "with @gaber" },
    ]);
    expect(shareBadges(sh({ role: "mirror", owner: "gaber", pending: 1 }), "en")).toEqual([
      { kind: "waiting", label: "waiting" },
      { kind: "from", label: "from @gaber" },
    ]);
    expect(shareBadges(sh({ state: "unshared" }), "en")).toEqual([]);
    expect(shareBadges(undefined, "en")).toEqual([]);
    const row = rowModel(point("a"), [], new Date(), "en", sh({ assignee: "gaber" }));
    expect(row.badges).toHaveLength(1);
  });
});
