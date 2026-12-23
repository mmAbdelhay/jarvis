// @vitest-environment jsdom
//
// The Todos page. The harness lays down the page's own markup straight out of
// index.html (the region between its "Todos view" markers plus the nav tile),
// so the ids this module looks up and the ids the page ships with cannot
// drift apart, then drives the module through a fake of the todos:* bridge.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Point, Session, TodoList } from "@jarvis/core";
import type {
  LinkedSession,
  PointDetail,
  ShareInfo,
  ShareTargets,
  TodoSnapshot,
} from "../src/todo-service.js";
import { TAG_WORD as CORE_TAG_WORD } from "@jarvis/core";
import { initTodos, TAG_WORD, type TodosApi } from "./todos-view.js";

const html = readFileSync("packages/desktop/renderer/index.html", "utf8");

function region(start: string, end: string): string {
  const from = html.indexOf(start);
  const to = html.indexOf(end);
  if (from === -1 || to === -1) throw new Error(`index.html has no ${start} … ${end} region`);
  return html.slice(from, to + end.length);
}

function navButton(): string {
  const match = /<button id="nav-todos"[\s\S]*?<\/button>/.exec(html);
  if (match === null) throw new Error("index.html has no #nav-todos button");
  return match[0];
}

const NOW = new Date(2026, 11, 9, 10, 0);
const LIST: TodoList = {
  id: "l1",
  name: "Jarvis",
  kind: "project",
  project: "jarvis",
  owner: "me",
  archived: false,
  order: 0,
  createdAt: 1,
};

function point(over: Partial<Point> & { id: string }): Point {
  return {
    listId: "l1",
    title: over.id,
    priority: 2,
    status: "todo",
    createdAt: 1,
    updatedAt: 1,
    tags: [],
    ...over,
  };
}

function snapshot(
  points: Point[],
  groups: Partial<TodoSnapshot["today"]> = {},
  archivedLists: TodoList[] = [],
): TodoSnapshot {
  const today = {
    overdue: [],
    today: [],
    doing: [],
    blocked: [],
    stale: [],
    ...groups,
  };
  return {
    lists: [LIST],
    archivedLists,
    points,
    today,
    upcoming: [],
    counts: { openToday: today.today.length, overdue: today.overdue.length },
    tags: [],
    shares: {},
    sources: {},
  };
}

function session(over: Partial<Session> & { id: string }): Session {
  return {
    project: null,
    projectPath: "/p",
    agentId: "claude-acme",
    state: "running",
    summary: "",
    startedAt: 1,
    lastActivityAt: 1,
    ...over,
  };
}

function fakeApi(
  snap: TodoSnapshot,
  detail?: PointDetail,
  sessions: Session[] = [],
  history: Session[] = [],
) {
  let push: () => void = () => undefined;
  const api = {
    todosSnapshot: vi.fn(async () => snap),
    todosDetail: vi.fn(async (id: string) =>
      detail !== undefined && detail.point.id === id ? detail : undefined,
    ),
    todosCreateList: vi.fn(async (name: string) => ({
      ...LIST,
      id: "new",
      name,
    })),
    todosRenameList: vi.fn(),
    todosDeleteList: vi.fn(),
    todosQuickAdd: vi.fn(async (text: string) => point({ id: "q", title: text })),
    todosAddPoint: vi.fn(async () => point({ id: "added" })),
    todosUpdatePoint: vi.fn(async (id: string) => point({ id })),
    todosDeletePoint: vi.fn(async () => undefined),
    todosAddComment: vi.fn(),
    todosEditComment: vi.fn(),
    todosDeleteComment: vi.fn(async () => undefined),
    todosLink: vi.fn(async () => ({})),
    todosUnlink: vi.fn(async () => undefined),
    listSessions: vi.fn(async () => sessions),
    getHistory: vi.fn(async () => history),
    onTodosChanged: vi.fn((cb: () => void) => {
      push = cb;
    }),
  };
  return { api: api as unknown as TodosApi & typeof api, fire: () => push() };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

async function start(
  snap: TodoSnapshot,
  detail?: PointDetail,
  sessions: Session[] = [],
  openSession?: (s: Session) => void,
  history: Session[] = [],
) {
  const fake = fakeApi(snap, detail, sessions, history);
  const view = initTodos({ api: fake.api, now: () => NOW, openSession });
  await view.refresh();
  return { ...fake, view };
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;

beforeEach(() => {
  document.body.innerHTML = `<div class="nav">${navButton()}</div>${region(
    "<!-- Todos view -->",
    "<!-- /Todos view -->",
  )}`;
});

describe("the Todos page", () => {
  it("renders the overdue and today groups in order, with their counts", async () => {
    const a = point({ id: "a", title: "Late one", due: "2026-12-07" });
    const b = point({ id: "b", title: "Due now", due: "2026-12-09" });
    await start(snapshot([a, b], { overdue: [a], today: [b] }));
    const labels = [...document.querySelectorAll("#todos-list .todos-group-label")].map(
      (n) => n.textContent,
    );
    expect(labels).toEqual(["Overdue · 1", "Due today · 1"]);
    const titles = [...document.querySelectorAll("#todos-list .todos-row-title")].map(
      (n) => n.textContent,
    );
    expect(titles).toEqual(["Late one", "Due now"]);
  });

  it("renders a title as text, never as markup", async () => {
    const evil = point({
      id: "e",
      title: "<img src=x onerror=alert(1)>",
      due: "2026-12-09",
    });
    await start(snapshot([evil], { today: [evil] }));
    const row = document.querySelector("#todos-list .todos-row") as HTMLElement;
    expect(row.querySelector("img")).toBeNull();
    expect(row.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("keeps the quick-add text and focus across a push", async () => {
    const { fire, api } = await start(snapshot([]));
    const input = $("todos-quick") as HTMLInputElement;
    input.focus();
    input.value = "half typed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    fire();
    await flush();
    expect(api.todosSnapshot).toHaveBeenCalledTimes(2);
    expect($("todos-quick")).toBe(input);
    expect(input.value).toBe("half typed");
    expect(document.activeElement).toBe(input);
  });

  it("quick-adds on Enter", async () => {
    const { api } = await start(snapshot([]));
    const input = $("todos-quick") as HTMLInputElement;
    input.value = "Fix it #jarvis";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(api.todosQuickAdd).toHaveBeenCalledWith("Fix it #jarvis", undefined);
    expect(input.value).toBe("");
  });

  it("marks a point done from its row checkbox", async () => {
    const a = point({ id: "a", due: "2026-12-09" });
    const { api } = await start(snapshot([a], { today: [a] }));
    (document.querySelector("#todos-list .todos-check") as HTMLElement).click();
    expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", { status: "done" });
  });

  it("opens the detail on a row click and adds a sub-task", async () => {
    const a = point({ id: "a", title: "Parent", due: "2026-12-09" });
    const detail: PointDetail = {
      point: a,
      children: [],
      comments: [],
      sessions: [],
    };
    const { api } = await start(snapshot([a], { today: [a] }), detail);
    (document.querySelector("#todos-list .todos-row") as HTMLElement).click();
    await flush();
    expect($("todos-detail-body").hidden).toBe(false);
    expect(($("todos-detail-title") as HTMLInputElement).value).toBe("Parent");
    expect($("todos-sessions")).not.toBeNull();
    const add = $("todos-subtask-add") as HTMLInputElement;
    add.value = "Child";
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    expect(api.todosAddPoint).toHaveBeenCalledWith({
      listId: "l1",
      parentId: "a",
      title: "Child",
    });
  });

  it("saves an edited title on Enter and clears a due date with null", async () => {
    const a = point({ id: "a", title: "Parent", due: "2026-12-09" });
    const detail: PointDetail = {
      point: a,
      children: [],
      comments: [],
      sessions: [],
    };
    const { api, view } = await start(snapshot([a], { today: [a] }), detail);
    await view.open("a");
    const title = $("todos-detail-title") as HTMLInputElement;
    title.value = "Renamed";
    title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", {
      title: "Renamed",
    });
    const due = $("todos-due") as HTMLInputElement;
    due.value = "";
    due.dispatchEvent(new Event("change", { bubbles: true }));
    expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", { due: null });
  });

  it("renders a comment as text, never as markup", async () => {
    const a = point({ id: "a", due: "2026-12-09" });
    const detail: PointDetail = {
      point: a,
      children: [],
      comments: [
        { id: "c1", pointId: "a", author: "me", text: "<img src=x onerror=alert(1)>", at: 1 },
      ],
      sessions: [],
    };
    const { view } = await start(snapshot([a], { today: [a] }), detail);
    await view.open("a");
    const thread = $("todos-comments");
    expect(thread.querySelector("img")).toBeNull();
    expect(thread.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("shows a 10 000-character single-word title in full in the detail panel", async () => {
    const word = "w".repeat(10_000);
    const a = point({ id: "a", title: word, due: "2026-12-09" });
    const detail: PointDetail = { point: a, children: [], comments: [], sessions: [] };
    const { view } = await start(snapshot([a], { today: [a] }), detail);
    await view.open("a");
    expect(($("todos-detail-title") as HTMLInputElement).value).toBe(word);
    expect(document.querySelector("#todos-list .todos-row-title")?.textContent).toBe(word);
  });

  it("shows the nav count, hidden at 0 and 3 for 1 overdue + 2 today", async () => {
    const { api, view } = await start(snapshot([]));
    expect($("nav-todos-count").hidden).toBe(true);
    const a = point({ id: "a" });
    const b = point({ id: "b" });
    const c = point({ id: "c" });
    api.todosSnapshot.mockResolvedValue(snapshot([a, b, c], { overdue: [a], today: [b, c] }));
    await view.refresh();
    expect($("nav-todos-count").hidden).toBe(false);
    expect($("nav-todos-count").textContent).toBe("3");
  });

  describe("archived lists", () => {
    const OLD: TodoList = {
      ...LIST,
      id: "old",
      name: "Old project",
      project: "old",
      archived: true,
    };
    const hidden = point({ id: "h", title: "Undated backlog", listId: "old" });

    it("reaches an undated point through the rail's Archived section", async () => {
      await start(snapshot([hidden], {}, [OLD]));
      const head = document.querySelector(".todos-rail-archived") as HTMLElement;
      expect(head.getAttribute("aria-expanded")).toBe("false");
      expect(document.body.textContent).not.toContain("Old project");
      head.click();
      const item = [...document.querySelectorAll("#todos-rail-items .todos-rail-item")].find((n) =>
        n.textContent?.includes("Old project"),
      ) as HTMLElement;
      item.click();
      const titles = [...document.querySelectorAll("#todos-list .todos-row-title")].map(
        (n) => n.textContent,
      );
      expect(titles).toEqual(["Undated backlog"]);
      expect($("todos-title").textContent).toBe("Old project");
    });

    it("hides the Archived section when there are no archived lists", async () => {
      await start(snapshot([]));
      expect(document.querySelector(".todos-rail-archived")).toBeNull();
    });

    it("shows it under its list name with (archived) when grouped by project", async () => {
      await start(snapshot([hidden], {}, [OLD]));
      $("todos-group-project").click();
      const labels = [...document.querySelectorAll("#todos-list .todos-group-label")].map(
        (n) => n.textContent,
      );
      expect(labels).toEqual(["Old project (archived) · 1"]);
    });
  });

  describe("failures", () => {
    it("shows the error line, and rejects nothing, when the snapshot fails", async () => {
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);
      const fake = fakeApi(snapshot([]));
      fake.api.todosSnapshot = vi.fn(async () => {
        throw new Error("down");
      });
      const view = initTodos({ api: fake.api, now: () => NOW });
      await view.refresh();
      expect($("todos-error").hidden).toBe(false);
      expect($("todos-error").textContent).toMatch(/did not work/i);
      fake.fire();
      await view.open("a");
      await new Promise((r) => setTimeout(r, 0));
      process.off("unhandledRejection", unhandled);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it("shows the error line when the detail read fails on a row click", async () => {
      const a = point({ id: "a", due: "2026-12-09" });
      const fake = fakeApi(snapshot([a], { today: [a] }));
      fake.api.todosDetail = vi.fn(async () => {
        throw new Error("down");
      });
      const view = initTodos({ api: fake.api, now: () => NOW });
      await view.refresh();
      (document.querySelector("#todos-list .todos-row") as HTMLElement).click();
      await flush();
      expect($("todos-error").hidden).toBe(false);
    });
  });

  describe("linked sessions and the agent account", () => {
    const a = point({ id: "a", title: "Parent", due: "2026-12-09" });
    const link = (over: Partial<LinkedSession> & { sessionId: string }): LinkedSession => ({
      pointId: "a",
      agentId: "claude-acme",
      linkedAt: NOW.getTime() - 3 * 3_600_000,
      state: "running",
      ...over,
    });
    const detailWith = (sessions: LinkedSession[]): PointDetail => ({
      point: a,
      children: [],
      comments: [],
      sessions,
    });

    it("lists same-project sessions first in the picker, then the rest by recency", async () => {
      const sessions = [
        session({ id: "onew", project: "x", lastActivityAt: 90 }),
        session({ id: "mold", project: "jarvis", lastActivityAt: 10 }),
        session({ id: "oold", project: "x", lastActivityAt: 20 }),
        session({ id: "mnew", project: "jarvis", lastActivityAt: 50 }),
      ];
      const { view } = await start(snapshot([a]), detailWith([]), sessions);
      await view.open("a");
      (document.querySelector("#todos-link-session") as HTMLElement).click();
      await flush();
      const ids = [...document.querySelectorAll("#todos-sessions .todos-picker-item")].map(
        (n) => n.querySelector(".todos-session-id")?.textContent,
      );
      expect(ids).toEqual(["mnew", "mold", "onew", "oold"]);
    });

    it("links the picked session with its agentId", async () => {
      const sessions = [session({ id: "s-1234567", agentId: "codex-acme" })];
      const { api, view } = await start(snapshot([a]), detailWith([]), sessions);
      await view.open("a");
      (document.querySelector("#todos-link-session") as HTMLElement).click();
      await flush();
      (document.querySelector("#todos-sessions .todos-picker-item") as HTMLElement).click();
      await flush();
      expect(api.todosLink).toHaveBeenCalledWith({
        pointId: "a",
        sessionId: "s-1234567",
        agentId: "codex-acme",
      });
    });

    it("shows a linked row with a short id and opens the session on click", async () => {
      const open = vi.fn();
      const live = session({ id: "abcdefghij" });
      const { view } = await start(
        snapshot([a]),
        detailWith([link({ sessionId: "abcdefghij" })]),
        [live],
        open,
      );
      await view.open("a");
      const row = document.querySelector("#todos-sessions .todos-session") as HTMLElement;
      expect(row.querySelector(".todos-session-id")?.textContent).toBe("abcd…hij");
      expect(row.querySelector(".todos-session-agent")?.textContent).toBe("claude-acme");
      expect(row.querySelector(".todos-session-age")?.textContent).toBe("running 3h ago");
      expect(row.querySelector(".todos-dot--running")).not.toBeNull();
      (row.querySelector("button.todos-session-main") as HTMLElement).click();
      await flush();
      expect(open).toHaveBeenCalledWith(live);
    });

    it("opens an ended, history-only session on click", async () => {
      const open = vi.fn();
      const ended = session({ id: "old-session-1", state: "done" });
      const { view } = await start(
        snapshot([a]),
        detailWith([link({ sessionId: "old-session-1", state: "done" })]),
        [],
        open,
        [ended],
      );
      await view.open("a");
      const row = document.querySelector("#todos-sessions .todos-session") as HTMLElement;
      expect(row.querySelector(".todos-dot--ended")).not.toBeNull();
      (row.querySelector("button.todos-session-main") as HTMLElement).click();
      await flush();
      expect(open).toHaveBeenCalledWith(ended);
    });

    it("offers history sessions in the picker, the live entry winning for a shared id", async () => {
      const { view } = await start(
        snapshot([a]),
        detailWith([]),
        [session({ id: "dup", summary: "live copy" })],
        undefined,
        [session({ id: "dup", state: "done", summary: "history copy" }), session({ id: "hist" })],
      );
      await view.open("a");
      (document.querySelector("#todos-link-session") as HTMLElement).click();
      await flush();
      const items = [...document.querySelectorAll("#todos-sessions .todos-picker-item")];
      expect(items.map((n) => n.querySelector(".todos-session-id")?.textContent).sort()).toEqual([
        "dup",
        "hist",
      ]);
      expect(items.map((n) => n.textContent).join("|")).toContain("live copy");
      expect(items.map((n) => n.textContent).join("|")).not.toContain("history copy");
    });

    it("renders a missing session as text with an unlink button and no open", async () => {
      const { api, view } = await start(
        snapshot([a]),
        detailWith([link({ sessionId: "gone-session", state: "missing" })]),
      );
      await view.open("a");
      const row = document.querySelector("#todos-sessions .todos-session") as HTMLElement;
      expect(row.querySelector("button.todos-session-main")).toBeNull();
      expect(row.querySelector(".todos-dot--missing")).not.toBeNull();
      (row.querySelector(".todos-link-btn--bad") as HTMLElement).click();
      expect(api.todosUnlink).toHaveBeenCalledWith("a", "gone-session");
    });

    it("sets and clears the agent account through the select", async () => {
      const { api, view } = await start(snapshot([a]), detailWith([]));
      view.setAgents(["claude-acme", "codex-acme"]);
      await view.open("a");
      const select = $("todos-account") as HTMLSelectElement;
      expect([...select.options].map((o) => o.value)).toEqual(["", "claude-acme", "codex-acme"]);
      select.value = "codex-acme";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", {
        agentAccount: { agentId: "codex-acme" },
      });
      select.value = "";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", { agentAccount: null });
    });
  });
});

describe("the Todos page, polish", () => {
  const CUSTOM: TodoList = {
    ...LIST,
    id: "c1",
    name: "Errands",
    kind: "custom",
    project: undefined,
  };
  const detailOf = (p: Point, comments: PointDetail["comments"] = []): PointDetail => ({
    point: p,
    children: [],
    comments,
    sessions: [],
  });
  const click = (el: Element | null): void => (el as HTMLElement).click();
  const key = (el: Element, k: string, init: KeyboardEventInit = {}): void => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));
  };
  const railItem = (name: string): HTMLElement =>
    [...document.querySelectorAll("#todos-rail-items .todos-rail-item")].find((n) =>
      n.textContent?.includes(name),
    ) as HTMLElement;

  describe("the Archived rail", () => {
    const OLD: TodoList = {
      ...LIST,
      id: "old",
      name: "Old project",
      project: "old",
      archived: true,
    };

    it("collapses from its header even while an archived list is selected", async () => {
      await start(snapshot([point({ id: "h", listId: "old" })], {}, [OLD]));
      const head = () => document.querySelector(".todos-rail-archived") as HTMLElement;
      click(head());
      expect(head().getAttribute("aria-expanded")).toBe("true");
      click(railItem("Old project"));
      expect($("todos-title").textContent).toBe("Old project");
      expect(head().getAttribute("aria-expanded")).toBe("true");
      click(head());
      expect(head().getAttribute("aria-expanded")).toBe("false");
      expect(document.querySelector("#todos-rail-items")?.textContent).not.toContain("Old project");
      click(head());
      expect(head().getAttribute("aria-expanded")).toBe("true");
    });

    it("hides an archived group with no open points when grouped by project", async () => {
      const finished = point({ id: "f", listId: "old", status: "done" });
      await start(snapshot([finished], {}, [OLD]));
      click($("todos-group-project"));
      const labels = [...document.querySelectorAll("#todos-list .todos-group-label")].map(
        (n) => n.textContent,
      );
      expect(labels).toEqual([]);
    });
  });

  describe("unsaved edits", () => {
    const a = point({ id: "a", title: "Alpha", due: "2026-12-09" });
    const b = point({ id: "b", title: "Beta", due: "2026-12-09" });
    async function startTwo() {
      const fake = await start(snapshot([a, b], { today: [a, b] }), detailOf(a));
      fake.api.todosDetail.mockImplementation(async (id: string) => detailOf(id === "a" ? a : b));
      await fake.view.open("a");
      return fake;
    }

    it("saves typed notes before another point opens", async () => {
      const { api, view } = await startTwo();
      ($("todos-notes") as HTMLTextAreaElement).value = "half a thought";
      api.todosDetail.mockClear();
      await view.open("b");
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", { notes: "half a thought" });
      expect(api.todosUpdatePoint.mock.invocationCallOrder[0]).toBeLessThan(
        api.todosDetail.mock.invocationCallOrder[0] ?? 0,
      );
      expect(($("todos-detail-title") as HTMLInputElement).value).toBe("Beta");
    });

    it("saves a typed title when a sub-task, a parent or a list switch moves away", async () => {
      const { api, view } = await startTwo();
      ($("todos-detail-title") as HTMLInputElement).value = "Alpha 2";
      click(railItem("Jarvis"));
      await flush();
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", { title: "Alpha 2" });
      await view.open("b");
      expect(api.todosUpdatePoint).toHaveBeenCalledTimes(1);
    });

    it("discards an empty title and saves nothing when nothing changed", async () => {
      const { api, view } = await startTwo();
      const title = $("todos-detail-title") as HTMLInputElement;
      title.value = "   ";
      await view.open("b");
      expect(api.todosUpdatePoint).not.toHaveBeenCalled();
      await view.open("a");
      expect(title.value).toBe("Alpha");
    });
  });

  describe("custom lists", () => {
    const inList = [point({ id: "p1", listId: "c1" }), point({ id: "p2", listId: "c1" })];
    const withCustom = () => {
      const snap = snapshot(inList);
      snap.lists = [LIST, CUSTOM];
      return snap;
    };

    it("renames through an inline input on Enter, once", async () => {
      const { api } = await start(withCustom());
      click(railItem("Errands"));
      click($("todos-list-rename"));
      const input = $("todos-list-rename-input") as HTMLInputElement;
      expect(input.hidden).toBe(false);
      expect(input.value).toBe("Errands");
      input.value = "  Chores ";
      key(input, "Enter");
      input.dispatchEvent(new Event("blur"));
      await flush();
      expect(api.todosRenameList).toHaveBeenCalledTimes(1);
      expect(api.todosRenameList).toHaveBeenCalledWith("c1", "Chores");
    });

    it("renames on blur and drops the edit on Escape", async () => {
      const { api } = await start(withCustom());
      click(railItem("Errands"));
      click($("todos-list-rename"));
      const input = $("todos-list-rename-input") as HTMLInputElement;
      input.value = "Blurred";
      input.dispatchEvent(new Event("blur"));
      expect(api.todosRenameList).toHaveBeenCalledWith("c1", "Blurred");
      click($("todos-list-rename"));
      input.value = "Nope";
      key(input, "Escape");
      input.dispatchEvent(new Event("blur"));
      expect(api.todosRenameList).toHaveBeenCalledTimes(1);
    });

    it("deletes only after an in-page confirm that states the point count", async () => {
      const confirm = vi.spyOn(window, "confirm");
      const { api } = await start(withCustom());
      click(railItem("Errands"));
      click($("todos-list-delete"));
      expect($("todos-list-confirm").hidden).toBe(false);
      expect($("todos-list-confirm-text").textContent).toContain("2 points");
      expect($("todos-list-confirm-text").textContent).toContain("Errands");
      expect(api.todosDeleteList).not.toHaveBeenCalled();
      click($("todos-list-confirm-no"));
      expect($("todos-list-confirm").hidden).toBe(true);
      expect(api.todosDeleteList).not.toHaveBeenCalled();
      click($("todos-list-delete"));
      click($("todos-list-confirm-yes"));
      await flush();
      expect(api.todosDeleteList).toHaveBeenCalledWith("c1");
      expect($("todos-title").textContent).toBe("Today");
      expect(confirm).not.toHaveBeenCalled();
    });

    it("offers neither action on a project list", async () => {
      await start(withCustom());
      click(railItem("Jarvis"));
      expect($("todos-title").textContent).toBe("Jarvis");
      expect($("todos-list-actions").hidden).toBe(true);
      expect($("todos-list-confirm").hidden).toBe(true);
    });
  });

  describe("comments", () => {
    const a = point({ id: "a", due: "2026-12-09" });
    const comments = [
      { id: "c1", pointId: "a", author: "me", text: "mine", at: 1 },
      { id: "c2", pointId: "a", author: "Ali's phone", text: "theirs", at: 2 },
    ];
    const buttons = (item: Element) =>
      [...item.querySelectorAll("button")].map((x) => x.textContent);

    it("gives only the person's own comments Edit and Delete", async () => {
      const { view } = await start(snapshot([a], { today: [a] }), detailOf(a, comments));
      await view.open("a");
      const items = document.querySelectorAll("#todos-comments .todos-comment");
      expect(buttons(items[0] as Element)).toEqual(["Edit comment", "Delete comment"]);
      expect(buttons(items[1] as Element)).toEqual([]);
    });

    it("edits in an inline textarea and saves through todosEditComment", async () => {
      const { api, view } = await start(snapshot([a], { today: [a] }), detailOf(a, comments));
      await view.open("a");
      click(document.querySelector("#todos-comments .todos-link-btn"));
      const area = document.querySelector(".todos-comment-edit") as HTMLTextAreaElement;
      expect(area.value).toBe("mine");
      area.value = "mine, edited";
      area.dispatchEvent(new Event("input", { bubbles: true }));
      key(area, "Enter", { ctrlKey: true });
      await flush();
      expect(api.todosEditComment).toHaveBeenCalledWith("c1", "mine, edited");
    });

    it("keeps the edit draft across a push", async () => {
      const { api, view, fire } = await start(snapshot([a], { today: [a] }), detailOf(a, comments));
      await view.open("a");
      click(document.querySelector("#todos-comments .todos-link-btn"));
      const area = document.querySelector(".todos-comment-edit") as HTMLTextAreaElement;
      area.value = "draft";
      area.dispatchEvent(new Event("input", { bubbles: true }));
      fire();
      await flush();
      expect((document.querySelector(".todos-comment-edit") as HTMLTextAreaElement).value).toBe(
        "draft",
      );
      expect(api.todosEditComment).not.toHaveBeenCalled();
    });

    it("deletes only after an in-page confirm", async () => {
      const confirm = vi.spyOn(window, "confirm");
      const { api, view } = await start(snapshot([a], { today: [a] }), detailOf(a, comments));
      await view.open("a");
      click(document.querySelectorAll("#todos-comments .todos-link-btn")[1] ?? null);
      expect(api.todosDeleteComment).not.toHaveBeenCalled();
      const item = document.querySelector("#todos-comments .todos-comment") as Element;
      expect(item.querySelector(".todos-confirm")).not.toBeNull();
      click(item.querySelector(".todos-confirm .todos-link-btn--bad"));
      await flush();
      expect(api.todosDeleteComment).toHaveBeenCalledWith("c1");
      expect(confirm).not.toHaveBeenCalled();
    });

    it("cancels a delete confirm without deleting", async () => {
      const { api, view } = await start(snapshot([a], { today: [a] }), detailOf(a, comments));
      await view.open("a");
      click(document.querySelectorAll("#todos-comments .todos-link-btn")[1] ?? null);
      const buttonsNow = [...document.querySelectorAll("#todos-comments .todos-confirm button")];
      click(buttonsNow[1] ?? null);
      expect(document.querySelector("#todos-comments .todos-confirm")).toBeNull();
      expect(api.todosDeleteComment).not.toHaveBeenCalled();
    });
  });

  describe("the session picker search", () => {
    const a = point({ id: "a", title: "Parent", due: "2026-12-09" });
    const sessions = [
      session({
        id: "s-one",
        agentId: "claude-acme",
        project: "billing",
        summary: "Fix Invoice bug",
      }),
      session({ id: "s-two", agentId: "codex-zed", project: "jarvis", summary: "Tidy" }),
      session({ id: "s-three", agentId: "claude-acme", project: "docs", summary: "Write" }),
    ];
    const shown = () =>
      [...document.querySelectorAll("#todos-sessions .todos-picker-item")].map(
        (n) => n.querySelector(".todos-session-id")?.textContent,
      );
    async function openPicker() {
      const fake = await start(snapshot([a]), detailOf(a), sessions);
      await fake.view.open("a");
      click(document.querySelector("#todos-link-session"));
      await flush();
      return document.querySelector(".todos-picker-search") as HTMLInputElement;
    }
    const type = (input: HTMLInputElement, text: string): void => {
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };

    it("filters on summary, project and agent id, ignoring case", async () => {
      const input = await openPicker();
      expect(shown()).toHaveLength(3);
      type(input, "INVOICE");
      expect(shown()).toEqual(["s-one"]);
      type(input, "Jarvis");
      expect(shown()).toEqual(["s-two"]);
      type(input, "CODEX");
      expect(shown()).toEqual(["s-two"]);
      type(input, "claude");
      expect(shown().sort()).toEqual(["s-one", "s-three"]);
      type(input, "zzz");
      expect(shown()).toEqual([]);
      expect(document.querySelector("#todos-sessions .todos-empty")?.textContent).toMatch(
        /no matching/i,
      );
    });

    it("keeps the query and focus across a push", async () => {
      const fake = await start(snapshot([a]), detailOf(a), sessions);
      await fake.view.open("a");
      click(document.querySelector("#todos-link-session"));
      await flush();
      const input = document.querySelector(".todos-picker-search") as HTMLInputElement;
      input.focus();
      type(input, "tidy");
      fake.fire();
      await flush();
      const again = document.querySelector(".todos-picker-search") as HTMLInputElement;
      expect(again.value).toBe("tidy");
      expect(document.activeElement).toBe(again);
      expect(shown()).toEqual(["s-two"]);
    });
  });

  describe("an unavailable database", () => {
    it("shows the Todos unavailable line, and hides it when the data is back", async () => {
      const down = { ...snapshot([]), unavailable: true, reason: "file is not a database" };
      const { api, view } = await start(down);
      expect($("todos-unavailable").hidden).toBe(false);
      expect($("todos-unavailable").textContent).toMatch(/Todos unavailable/);
      api.todosSnapshot.mockResolvedValue(snapshot([]));
      await view.refresh();
      expect($("todos-unavailable").hidden).toBe(true);
      expect(($("todos-quick") as HTMLInputElement).disabled).toBe(false);
    });

    it("disables every writer and shows only the unavailable line", async () => {
      const down = { ...snapshot([]), unavailable: true, reason: "x" };
      const { api } = await start(down);
      expect(($("todos-quick") as HTMLInputElement).disabled).toBe(true);
      expect(($("todos-new-list") as HTMLButtonElement).disabled).toBe(true);
      expect(($("todos-group-urgency") as HTMLButtonElement).disabled).toBe(true);
      expect(($("todos-group-project") as HTMLButtonElement).disabled).toBe(true);
      expect($("todos-unavailable").hidden).toBe(false);
      expect($("todos-error").hidden).toBe(true);
      expect(document.querySelector("#todos-list .todos-empty")).toBeNull();
      const quick = $("todos-quick") as HTMLInputElement;
      quick.value = "x";
      quick.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      expect(api.todosQuickAdd).not.toHaveBeenCalled();
    });
  });

  describe("header and linked rows", () => {
    it("says how many are due today, not how many are open", async () => {
      const a = point({ id: "a", due: "2026-12-09" });
      const o = point({ id: "o", due: "2026-12-01" });
      await start(snapshot([a, o], { today: [a], overdue: [o] }));
      expect($("todos-sub").textContent).toBe("1 due today · 1 overdue");
    });

    it("shows a linked session's summary as one element, and none for a missing one", async () => {
      const a = point({ id: "a", due: "2026-12-09" });
      const base = { pointId: "a", agentId: "claude-acme", linkedAt: 1 };
      const detail: PointDetail = {
        point: a,
        children: [],
        comments: [],
        sessions: [
          { ...base, sessionId: "live-1", state: "running", summary: "Fix the login bug" },
          { ...base, sessionId: "gone-1", state: "missing" },
        ],
      };
      const { view } = await start(snapshot([a]), detail);
      await view.open("a");
      const rows = document.querySelectorAll("#todos-sessions .todos-session");
      const shown = rows[0]?.querySelector(".todos-session-summary");
      expect(shown?.textContent).toBe("Fix the login bug");
      expect(rows[0]?.querySelector("button.todos-session-main")?.getAttribute("title")).toBe(
        "Fix the login bug",
      );
      expect(rows[1]?.querySelector(".todos-session-summary")).toBeNull();
    });
  });

  describe("quick opens", () => {
    it("ends on the last point opened while an earlier flush is still saving", async () => {
      const a = point({ id: "a", title: "Alpha", due: "2026-12-09" });
      const b = point({ id: "b", title: "Beta", due: "2026-12-09" });
      const c = point({ id: "c", title: "Gamma", due: "2026-12-09" });
      const { api, view } = await start(snapshot([a, b, c], { today: [a, b, c] }), detailOf(a));
      api.todosDetail.mockImplementation(async (id: string) =>
        detailOf(id === "a" ? a : id === "b" ? b : c),
      );
      await view.open("a");
      let release: () => void = () => undefined;
      api.todosUpdatePoint.mockImplementation(
        () => new Promise((resolve) => (release = () => resolve(point({ id: "a" })))),
      );
      ($("todos-notes") as HTMLTextAreaElement).value = "pending";
      const first = view.open("b");
      const second = view.open("c");
      release();
      await Promise.all([first, second]);
      expect(($("todos-detail-title") as HTMLInputElement).value).toBe("Gamma");
    });
  });

  describe("a failed save", () => {
    const a = point({ id: "a", title: "Alpha", due: "2026-12-09" });
    const b = point({ id: "b", title: "Beta", due: "2026-12-09" });
    async function startTwo() {
      const fake = await start(snapshot([a, b], { today: [a, b] }), detailOf(a));
      fake.api.todosDetail.mockImplementation(async (id: string) => detailOf(id === "a" ? a : b));
      await fake.view.open("a");
      fake.api.todosUpdatePoint.mockRejectedValue(new Error("down"));
      return fake;
    }

    it("keeps the typed text and the error line, and retries on the next flush", async () => {
      const { api } = await startTwo();
      const title = $("todos-detail-title") as HTMLInputElement;
      title.value = "Alpha 2";
      title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await flush();
      expect(title.value).toBe("Alpha 2");
      expect($("todos-error").hidden).toBe(false);
      api.todosUpdatePoint.mockResolvedValue(point({ id: "a" }));
      title.dispatchEvent(new Event("blur"));
      await flush();
      expect(api.todosUpdatePoint).toHaveBeenCalledTimes(2);
      expect(api.todosUpdatePoint).toHaveBeenLastCalledWith("a", { title: "Alpha 2" });
      expect($("todos-error").hidden).toBe(true);
    });

    it("keeps the typed text across a push while it is unsaved", async () => {
      const { fire } = await startTwo();
      const notes = $("todos-notes") as HTMLTextAreaElement;
      notes.value = "keep me";
      notes.dispatchEvent(new Event("blur"));
      await flush();
      fire();
      await flush();
      expect(notes.value).toBe("keep me");
    });

    it("forgets abandoned text once the field is back at its saved value", async () => {
      const { api, view } = await startTwo();
      const notes = $("todos-notes") as HTMLTextAreaElement;
      notes.value = "abandoned";
      await view.open("b");
      await view.open("a");
      expect(notes.value).toBe("abandoned");
      notes.value = "";
      api.todosUpdatePoint.mockClear();
      await view.open("b");
      expect(api.todosUpdatePoint).not.toHaveBeenCalled();
      await view.open("a");
      expect(notes.value).toBe("");
    });

    it("a close during a pending open keeps the panel closed", async () => {
      const { api, view } = await startTwo();
      let release: () => void = () => undefined;
      api.todosUpdatePoint.mockImplementation(
        () => new Promise((resolve) => (release = () => resolve(point({ id: "a" })))),
      );
      ($("todos-notes") as HTMLTextAreaElement).value = "pending";
      const opening = view.open("b");
      $("todos-detail-close").click();
      release();
      await opening;
      await flush();
      expect($("todos-detail-body").hidden).toBe(true);
    });

    it("puts the typed text back when the point is reopened after a failed flush", async () => {
      const { api, view } = await startTwo();
      ($("todos-notes") as HTMLTextAreaElement).value = "unsaved thought";
      await view.open("b");
      expect(($("todos-detail-title") as HTMLInputElement).value).toBe("Beta");
      expect(($("todos-notes") as HTMLTextAreaElement).value).toBe("");
      api.todosUpdatePoint.mockResolvedValue(point({ id: "a" }));
      await view.open("a");
      expect(($("todos-notes") as HTMLTextAreaElement).value).toBe("unsaved thought");
      await view.open("b");
      expect(api.todosUpdatePoint).toHaveBeenLastCalledWith("a", { notes: "unsaved thought" });
      await view.open("a");
      expect(($("todos-notes") as HTMLTextAreaElement).value).toBe("");
    });
  });

  describe("minor fixes", () => {
    it("keeps typed title and notes, and their focus, when a push changes the point", async () => {
      const a = point({ id: "a", title: "Alpha", due: "2026-12-09" });
      const detail = detailOf(a);
      const { view, fire } = await start(snapshot([a], { today: [a] }), detail);
      await view.open("a");
      const title = $("todos-detail-title") as HTMLInputElement;
      title.focus();
      title.value = "Alpha typing";
      detail.point = { ...a, title: "Alpha from elsewhere", notes: "n" };
      fire();
      await flush();
      expect(title.value).toBe("Alpha typing");
      expect(document.activeElement).toBe(title);
      const notes = $("todos-notes") as HTMLTextAreaElement;
      notes.focus();
      notes.value = "my notes";
      detail.point = { ...detail.point, notes: "changed elsewhere" };
      fire();
      await flush();
      expect(notes.value).toBe("my notes");
      expect(document.activeElement).toBe(notes);
    });

    it("marks a datetime due earlier today as overdue in the row", async () => {
      const early = new Date(2026, 11, 9, 8, 0).toISOString();
      const late = new Date(2026, 11, 9, 17, 0).toISOString();
      const a = point({ id: "a", due: early });
      const b = point({ id: "b", due: late });
      await start(snapshot([a, b], { overdue: [a], today: [b] }));
      const dues = [...document.querySelectorAll("#todos-list .todos-due")];
      expect(dues.map((d) => d.classList.contains("todos-due--bad"))).toEqual([true, false]);
    });

    it("keeps the time of a datetime due when only the day changes", async () => {
      const at = new Date(2026, 11, 9, 17, 0).toISOString();
      const a = point({ id: "a", due: at });
      const { api, view } = await start(snapshot([a], { today: [a] }), detailOf(a));
      await view.open("a");
      const due = $("todos-due") as HTMLInputElement;
      expect(due.value).toBe("2026-12-09");
      due.value = "2026-12-12";
      due.dispatchEvent(new Event("change", { bubbles: true }));
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", {
        due: new Date(2026, 11, 12, 17, 0).toISOString(),
      });
    });
  });
});

// ---- Todos v2: detail redesign, resize, expandable rows, tags, search -------
describe("the Todos page, v2", () => {
  const L2: TodoList = { ...LIST, id: "l2", name: "Other", kind: "custom" };
  const detailFor = (p: Point): PointDetail => ({
    point: p,
    children: [],
    comments: [],
    sessions: [],
  });
  const withTags = (s: TodoSnapshot, tags: { tag: string; count: number }[]): TodoSnapshot => ({
    ...s,
    tags,
  });
  const names = (): (string | null)[] =>
    [...document.querySelectorAll("#todos-list .todos-row-title")].map((n) => n.textContent);
  const typeSearch = (text: string): void => {
    const input = $("todos-search") as HTMLInputElement;
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const key = (target: HTMLElement, k: string): void => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  };
  const click = (target: Element | null): void => (target as HTMLElement).click();

  beforeEach(() => {
    localStorage.clear();
  });

  describe("the detail panel", () => {
    const a = point({
      id: "a",
      title: "Fix it",
      status: "doing",
      priority: 1,
      due: "2026-12-09",
      tags: ["mobile"],
      agentAccount: { agentId: "claude-acme" },
    });

    it("shows the breadcrumb and the property rows with their values", async () => {
      const { view } = await start(snapshot([a], { today: [a] }), detailFor(a));
      view.setAgents(["claude-acme"]);
      await view.open("a");
      expect($("todos-crumb-list").textContent).toBe("Jarvis");
      expect($("todos-crumb-point").textContent).toBe("Point");
      expect(($("todos-status") as HTMLSelectElement).value).toBe("doing");
      expect(($("todos-priority") as HTMLSelectElement).value).toBe("1");
      expect(($("todos-due") as HTMLInputElement).value).toBe("2026-12-09");
      expect(($("todos-account") as HTMLSelectElement).value).toBe("claude-acme");
      expect($("todos-tags-row-label").textContent).toBe("Tags");
      expect($("todos-status-label").textContent).toBe("Status");
      const chips = [...document.querySelectorAll("#todos-point-tags .todos-tag-name")];
      expect(chips.map((c) => c.textContent)).toEqual(["+mobile"]);
    });

    it("marks the point done from the title checkbox", async () => {
      const { api, view } = await start(snapshot([a], { today: [a] }), detailFor(a));
      await view.open("a");
      click($("todos-detail-check"));
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", { status: "done" });
    });

    it("adds the tag Auth as auth through the update call", async () => {
      const p = point({ id: "a", due: "2026-12-09" });
      const { api, view } = await start(snapshot([p], { today: [p] }), detailFor(p));
      await view.open("a");
      click($("todos-tag-add"));
      const input = $("todos-tag-input") as HTMLInputElement;
      expect(input.hidden).toBe(false);
      input.value = "Auth";
      key(input, "Enter");
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", { tags: ["auth"] });
      expect(input.hidden).toBe(true);
    });

    it("keeps the existing tags when adding one", async () => {
      const { api, view } = await start(snapshot([a], { today: [a] }), detailFor(a));
      await view.open("a");
      click($("todos-tag-add"));
      const input = $("todos-tag-input") as HTMLInputElement;
      input.value = "+Auth,";
      key(input, "Enter");
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", { tags: ["mobile", "auth"] });
    });

    it("removes a tag by saving the set without it", async () => {
      const p = point({ id: "a", tags: ["auth", "mobile"], due: "2026-12-09" });
      const { api, view } = await start(snapshot([p], { today: [p] }), detailFor(p));
      await view.open("a");
      click(document.querySelector("#todos-point-tags .todos-tag-x"));
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("a", { tags: ["mobile"] });
    });

    it("shows an error and makes no call for a bad tag, and Escape cancels", async () => {
      const { api, view } = await start(snapshot([a], { today: [a] }), detailFor(a));
      await view.open("a");
      click($("todos-tag-add"));
      const input = $("todos-tag-input") as HTMLInputElement;
      for (const bad of ["two words", "123", "", "x".repeat(33)]) {
        input.value = bad;
        key(input, "Enter");
        expect($("todos-tag-error").hidden, bad).toBe(false);
      }
      expect(api.todosUpdatePoint).not.toHaveBeenCalled();
      key(input, "Escape");
      expect(input.hidden).toBe(true);
      expect($("todos-tag-error").hidden).toBe(true);
    });

    it("refuses an eleventh tag", async () => {
      const full = Array.from({ length: 10 }, (_, i) => `t${i}x`);
      const p = point({ id: "a", tags: full, due: "2026-12-09" });
      const { api, view } = await start(snapshot([p], { today: [p] }), detailFor(p));
      await view.open("a");
      click($("todos-tag-add"));
      const input = $("todos-tag-input") as HTMLInputElement;
      input.value = "extra";
      key(input, "Enter");
      expect($("todos-tag-error").hidden).toBe(false);
      expect(api.todosUpdatePoint).not.toHaveBeenCalled();
    });

    it("pins the local tag rule to core's", () => {
      const cases = [
        "auth",
        "Auth",
        "a",
        "1",
        "12",
        "1a",
        "a_b-c",
        "-",
        "_a",
        "é",
        "é",
        "́",
        "漢字",
        "مرحبا",
        "ab cd",
        "",
        "a".repeat(32),
        "a".repeat(33),
        "+a",
        "a+",
        "a.b",
      ];
      for (const c of cases)
        expect(TAG_WORD.test(c), JSON.stringify(c)).toBe(CORE_TAG_WORD.test(c));
    });

    it("shows 2 of 4 and a half-full bar, with each sub-task's tag chips", async () => {
      const p = point({ id: "p", due: "2026-12-09" });
      const kids = [
        point({ id: "k1", parentId: "p", status: "done", tags: ["auth"] }),
        point({ id: "k2", parentId: "p", status: "done" }),
        point({ id: "k3", parentId: "p" }),
        point({ id: "k4", parentId: "p" }),
      ];
      const { view } = await start(snapshot([p, ...kids], { today: [p] }), detailFor(p));
      await view.open("p");
      expect($("todos-subtasks-count").textContent).toBe("2 of 4");
      expect($("todos-subtasks-bar").hidden).toBe(false);
      expect($("todos-subtasks-fill").style.width).toBe("50%");
      expect(document.querySelectorAll("#todos-subtasks .todos-subtask").length).toBe(4);
      expect(
        document.querySelector("#todos-subtasks .todos-subtask .todos-tag-name")?.textContent,
      ).toBe("+auth");
    });

    it("passes +tag through the sub-task add input as typed", async () => {
      const p = point({ id: "p", due: "2026-12-09" });
      const { api, view } = await start(snapshot([p], { today: [p] }), detailFor(p));
      await view.open("p");
      const add = $("todos-subtask-add") as HTMLInputElement;
      add.value = "Write tests +auth";
      key(add, "Enter");
      await flush();
      expect(api.todosAddPoint).toHaveBeenCalledWith({
        listId: "l1",
        parentId: "p",
        title: "Write tests +auth",
      });
    });

    it("puts + Link in the sessions header", async () => {
      const { view } = await start(snapshot([a], { today: [a] }), detailFor(a));
      await view.open("a");
      expect($("todos-link-session").textContent).toBe("+ Link");
    });
  });

  describe("the resizable panel", () => {
    const page = (): HTMLElement => $("view-todos");
    const width = (): string => page().style.getPropertyValue("--todos-detail-w");
    const setPage = (w: number): void => {
      page().getBoundingClientRect = () => ({ width: w }) as DOMRect;
    };
    const pointer = (type: string, x: number): void => {
      $("todos-resize").dispatchEvent(new MouseEvent(type, { clientX: x, bubbles: true }));
    };

    it("is a focusable vertical separator", async () => {
      setPage(1000);
      await start(snapshot([]));
      const handle = $("todos-resize");
      expect(handle.getAttribute("role")).toBe("separator");
      expect(handle.getAttribute("aria-orientation")).toBe("vertical");
      expect(handle.getAttribute("aria-valuenow")).toBe("420");
      expect(handle.tabIndex).toBe(0);
      expect(width()).toBe("420px");
    });

    it("drags with the pointer, clamped to 320 and 60% of the page", async () => {
      setPage(1000);
      await start(snapshot([]));
      pointer("pointerdown", 800);
      pointer("pointermove", 700);
      expect(width()).toBe("520px");
      expect($("todos-resize").getAttribute("aria-valuenow")).toBe("520");
      pointer("pointermove", 0);
      expect(width()).toBe("600px");
      pointer("pointermove", 5000);
      expect(width()).toBe("320px");
      pointer("pointerup", 5000);
      pointer("pointermove", 100);
      expect(width()).toBe("320px");
    });

    it("moves by 24px with the arrow keys", async () => {
      setPage(1000);
      await start(snapshot([]));
      key($("todos-resize"), "ArrowLeft");
      expect(width()).toBe("444px");
      key($("todos-resize"), "ArrowRight");
      key($("todos-resize"), "ArrowRight");
      expect(width()).toBe("396px");
    });

    it("resets to 420 on a double click", async () => {
      setPage(1000);
      await start(snapshot([]));
      key($("todos-resize"), "ArrowLeft");
      $("todos-resize").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      expect(width()).toBe("420px");
    });

    it("restores the stored width, re-clamped, and persists changes", async () => {
      localStorage.setItem("jarvis.todos.detailWidth", "500");
      setPage(1000);
      await start(snapshot([]));
      expect(width()).toBe("500px");
      key($("todos-resize"), "ArrowLeft");
      expect(localStorage.getItem("jarvis.todos.detailWidth")).toBe("524");
      setPage(700);
      window.dispatchEvent(new Event("resize"));
      expect(width()).toBe("420px");
    });

    it("ignores a stored width that is not a number", async () => {
      localStorage.setItem("jarvis.todos.detailWidth", "wide");
      setPage(1000);
      await start(snapshot([]));
      expect(width()).toBe("420px");
    });

    it("widens to 60% and back to the remembered width", async () => {
      setPage(1000);
      await start(snapshot([]), detailFor(point({ id: "a" })));
      key($("todos-resize"), "ArrowLeft");
      const widen = $("todos-widen");
      click(widen);
      expect(width()).toBe("600px");
      expect(widen.getAttribute("aria-pressed")).toBe("true");
      click(widen);
      expect(width()).toBe("444px");
      expect(widen.getAttribute("aria-pressed")).toBe("false");
    });
  });

  describe("expandable rows", () => {
    const parent = point({ id: "p", title: "Parent", due: "2026-12-09" });
    const kids = [
      point({ id: "c1", parentId: "p", title: "Child one", tags: ["auth"] }),
      point({ id: "c2", parentId: "p", title: "Child two" }),
    ];
    const all = [parent, ...kids];
    const toggle = (): HTMLElement =>
      document.querySelector("#todos-list .todos-row button.todos-tw") as HTMLElement;
    const subs = (): string[] =>
      [...document.querySelectorAll("#todos-list .todos-sub-title")].map(
        (n) => n.textContent ?? "",
      );

    it("shows and hides the sub-tasks with an aria-expanded toggle", async () => {
      await start(snapshot(all, { today: [parent] }));
      expect(toggle().getAttribute("aria-expanded")).toBe("false");
      expect(toggle().getAttribute("aria-label")).toBe("Show sub-tasks");
      expect(subs()).toEqual([]);
      click(toggle());
      expect(toggle().getAttribute("aria-expanded")).toBe("true");
      expect(toggle().getAttribute("aria-label")).toBe("Hide sub-tasks");
      expect(subs()).toEqual(["Child one", "Child two"]);
      click(toggle());
      expect(subs()).toEqual([]);
    });

    it("does not open the detail when the toggle is clicked", async () => {
      const { api } = await start(snapshot(all, { today: [parent] }), detailFor(parent));
      click(toggle());
      await flush();
      expect(api.todosDetail).not.toHaveBeenCalled();
    });

    it("gives a row without sub-tasks an empty spacer", async () => {
      const lone = point({ id: "z", due: "2026-12-09" });
      await start(snapshot([lone], { today: [lone] }));
      const tw = document.querySelector("#todos-list .todos-row .todos-tw") as HTMLElement;
      expect(tw.tagName).toBe("SPAN");
      expect(tw.textContent).toBe("");
    });

    it("toggles a sub-task through the update call without opening the detail", async () => {
      const { api } = await start(snapshot(all, { today: [parent] }), detailFor(kids[0] as Point));
      click(toggle());
      click(document.querySelector("#todos-list .todos-subrow .todos-check"));
      await flush();
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("c1", { status: "done" });
      expect(api.todosDetail).not.toHaveBeenCalled();
      expect($("todos-detail-body").hidden).toBe(true);
    });

    it("opens a sub-task in the detail from its title", async () => {
      await start(snapshot(all, { today: [parent] }), detailFor(kids[0] as Point));
      click(toggle());
      click(document.querySelector("#todos-list .todos-sub-title"));
      await flush();
      expect($("todos-detail-body").hidden).toBe(false);
      expect(($("todos-detail-title") as HTMLInputElement).value).toBe("Child one");
    });

    it("keeps the expanded set across a push", async () => {
      const { fire } = await start(snapshot(all, { today: [parent] }));
      click(toggle());
      fire();
      await flush();
      expect(toggle().getAttribute("aria-expanded")).toBe("true");
      expect(subs()).toEqual(["Child one", "Child two"]);
    });

    it("nests a sub-task that has its own children, with its own toggle", async () => {
      const grand = point({ id: "g", parentId: "c1", title: "Grandchild" });
      await start(snapshot([...all, grand], { today: [parent] }));
      click(toggle());
      expect(subs()).toEqual(["Child one", "Child two"]);
      click(document.querySelector("#todos-list .todos-subrow button.todos-tw"));
      expect(subs()).toEqual(["Child one", "Grandchild", "Child two"]);
    });

    it("shows at most 3 tag chips, then +N", async () => {
      const busy = point({ id: "b", due: "2026-12-09", tags: ["a1", "b1", "c1", "d1", "e1"] });
      await start(snapshot([busy], { today: [busy] }));
      const row = document.querySelector("#todos-list .todos-row") as HTMLElement;
      expect([...row.querySelectorAll(".todos-tag-name")].map((n) => n.textContent)).toEqual([
        "+a1",
        "+b1",
        "+c1",
      ]);
      expect(row.querySelector(".todos-tag--more")?.textContent).toBe("+2");
    });
  });

  describe("tags", () => {
    const a = point({ id: "a", title: "Alpha", due: "2026-12-09", tags: ["auth", "mobile"] });
    const b = point({ id: "b", title: "Beta", due: "2026-12-09", tags: ["auth"] });
    const c = point({ id: "c", title: "Gamma", due: "2026-12-09", tags: ["mobile"] });
    const snap = (): TodoSnapshot =>
      withTags(snapshot([a, b, c], { today: [a, b, c] }), [
        { tag: "auth", count: 2 },
        { tag: "mobile", count: 2 },
      ]);
    const rail = (tag: string): HTMLElement =>
      [...document.querySelectorAll("#todos-tags-list .todos-tag")].find(
        (n) => n.querySelector(".todos-tag-name")?.textContent === `+${tag}`,
      ) as HTMLElement;

    it("lists the snapshot's tags with counts in the rail", async () => {
      await start(snap());
      expect($("todos-tags").hidden).toBe(false);
      const chips = [...document.querySelectorAll("#todos-tags-list .todos-tag")];
      expect(chips.map((n) => n.querySelector(".todos-tag-n")?.textContent)).toEqual(["2", "2"]);
      expect($("todos-tags-label").textContent).toBe("Tags");
    });

    it("hides the section when there are no tags", async () => {
      await start(snapshot([]));
      expect($("todos-tags").hidden).toBe(true);
    });

    it("filters on click, and two tags combine with AND", async () => {
      await start(snap());
      click(rail("auth"));
      expect(names()).toEqual(["Alpha", "Beta"]);
      expect(rail("auth").classList.contains("todos-tag--on")).toBe(true);
      expect(document.querySelectorAll("#todos-search-tags .todos-tag").length).toBe(1);
      click(rail("mobile"));
      expect(names()).toEqual(["Alpha"]);
      click(rail("auth"));
      expect(names()).toEqual(["Alpha", "Gamma"]);
    });

    it("removes a filter from its chip in the search box", async () => {
      await start(snap());
      click(rail("auth"));
      click(document.querySelector("#todos-search-tags .todos-tag"));
      expect(names()).toEqual(["Alpha", "Beta", "Gamma"]);
    });

    it("adds the filter when a row's tag chip is clicked, without opening the detail", async () => {
      const { api } = await start(snap(), detailFor(c));
      const row = document.querySelectorAll("#todos-list .todos-row")[2] as HTMLElement;
      click(row.querySelector(".todos-tag"));
      await flush();
      expect(names()).toEqual(["Alpha", "Gamma"]);
      expect(api.todosDetail).not.toHaveBeenCalled();
    });
  });

  describe("search", () => {
    const one = point({ id: "one", title: "Fix login", due: "2026-12-09" });
    const two = point({ id: "two", title: "Write docs", due: "2026-12-09" });

    it("filters the rows by text and counts the matches", async () => {
      await start(snapshot([one, two], { today: [one, two] }));
      typeSearch("login");
      expect(names()).toEqual(["Fix login"]);
      expect($("todos-search-count").textContent).toBe("1 match");
      typeSearch("");
      expect(names()).toEqual(["Fix login", "Write docs"]);
      expect($("todos-search-count").textContent).toBe("");
    });

    it("counts a parent and its sub-task separately", async () => {
      const p = point({ id: "p", title: "needle parent", due: "2026-12-09" });
      const k = point({ id: "k", parentId: "p", title: "needle child" });
      await start(snapshot([p, k], { today: [p] }));
      typeSearch("needle");
      expect($("todos-search-count").textContent).toBe("2 matches");
    });

    it("expands the parent of a matching sub-task and dims the parent as context", async () => {
      const p = point({ id: "p", title: "Parent", due: "2026-12-09" });
      const k = point({ id: "k", parentId: "p", title: "Has the needle" });
      await start(snapshot([p, k], { today: [p] }));
      typeSearch("needle");
      const row = document.querySelector("#todos-list .todos-row") as HTMLElement;
      expect(row.classList.contains("todos-row--context")).toBe(true);
      expect(row.querySelector("button.todos-tw")?.getAttribute("aria-expanded")).toBe("true");
      const sub = document.querySelector("#todos-list .todos-sub-title") as HTMLElement;
      expect(sub.querySelector("mark")?.textContent).toBe("needle");
      typeSearch("");
      expect(document.querySelector("#todos-list .todos-sub-title")).toBeNull();
    });

    it("highlights with DOM nodes: a title containing <b> stays text", async () => {
      const t = point({ id: "t", title: "<b>bold</b> and more", due: "2026-12-09" });
      await start(snapshot([t], { today: [t] }));
      typeSearch("bold");
      const title = document.querySelector("#todos-list .todos-row-title") as HTMLElement;
      expect(title.querySelector("b")).toBeNull();
      expect(title.querySelector("mark")?.textContent).toBe("bold");
      expect(title.textContent).toBe("<b>bold</b> and more");
    });

    it("searches every open list, grouped by list, with All lists", async () => {
      const p1 = point({ id: "p1", title: "alpha needle" });
      const p2 = point({ id: "p2", listId: "l2", title: "beta needle" });
      const p3 = point({ id: "p3", listId: "l2", title: "gamma" });
      const s: TodoSnapshot = { ...snapshot([p1, p2, p3]), lists: [LIST, L2] };
      await start(s);
      // Today, Upcoming and Shared come first.
      click($("todos-rail-items").querySelectorAll(".todos-rail-item")[3] ?? null);
      typeSearch("needle");
      expect(names()).toEqual(["alpha needle"]);
      click($("todos-scope-all"));
      const labels = [...document.querySelectorAll("#todos-list .todos-group-label")].map(
        (n) => n.textContent,
      );
      expect(labels).toEqual(["Jarvis · 1", "Other · 1"]);
      expect(names()).toEqual(["alpha needle", "beta needle"]);
      expect($("todos-search-count").textContent).toBe("2 matches");
    });

    it("shows an empty line when nothing matches", async () => {
      await start(snapshot([one], { today: [one] }));
      typeSearch("zzz");
      expect(names()).toEqual([]);
      expect(document.querySelector("#todos-list .todos-empty")?.textContent).toBe(
        "No matching points.",
      );
      expect($("todos-search-count").textContent).toBe("0 matches");
    });

    it("clears on Escape", async () => {
      await start(snapshot([one, two], { today: [one, two] }));
      typeSearch("login");
      key($("todos-search"), "Escape");
      expect(($("todos-search") as HTMLInputElement).value).toBe("");
      expect(names()).toEqual(["Fix login", "Write docs"]);
    });

    it("survives a push", async () => {
      const { fire } = await start(snapshot([one, two], { today: [one, two] }));
      typeSearch("login");
      fire();
      await flush();
      expect(($("todos-search") as HTMLInputElement).value).toBe("login");
      expect(names()).toEqual(["Fix login"]);
    });
  });
});

describe("Todos v2, fix round 1", () => {
  const detailFor = (
    p: Point,
    comments: PointDetail["comments"] = [],
    sessions: LinkedSession[] = [],
  ): PointDetail => ({
    point: p,
    children: [],
    comments,
    sessions,
  });
  const click = (target: Element | null): void => (target as HTMLElement).click();
  const key = (target: HTMLElement, k: string): void => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  };
  const rects = (pageW: number, railW: number): void => {
    $("view-todos").getBoundingClientRect = () => ({ width: pageW }) as DOMRect;
    $("todos-rail").getBoundingClientRect = () => ({ width: railW }) as DOMRect;
  };
  const width = (): string => $("view-todos").style.getPropertyValue("--todos-detail-w");

  beforeEach(() => {
    localStorage.clear();
  });

  it("clamps the default 420 down on a narrow page, and never below 320", async () => {
    rects(800, 240);
    await start(snapshot([]));
    expect(width()).toBe("320px");
    click($("todos-widen"));
    expect(width()).toBe("320px");
  });

  it("leaves room for the rail, the handle and 240px of centre when widening", async () => {
    rects(800, 100);
    await start(snapshot([]));
    expect(width()).toBe("420px");
    click($("todos-widen"));
    expect(width()).toBe(`${800 - 100 - 9 - 240}px`);
    expect(Number.parseInt(width(), 10)).toBeLessThanOrEqual(800 - 349);
  });

  it("keeps both tags when two are added before the push", async () => {
    const p = point({ id: "a", due: "2026-12-09" });
    const { api, view } = await start(snapshot([p], { today: [p] }), detailFor(p));
    await view.open("a");
    const input = $("todos-tag-input") as HTMLInputElement;
    for (const tag of ["alpha", "beta"]) {
      click($("todos-tag-add"));
      input.value = tag;
      key(input, "Enter");
    }
    expect(api.todosUpdatePoint).toHaveBeenLastCalledWith("a", { tags: ["alpha", "beta"] });
  });

  it("builds a removal on a pending add", async () => {
    const p = point({ id: "a", tags: ["x1"], due: "2026-12-09" });
    const { api, view } = await start(snapshot([p], { today: [p] }), detailFor(p));
    await view.open("a");
    click($("todos-tag-add"));
    const input = $("todos-tag-input") as HTMLInputElement;
    input.value = "beta";
    key(input, "Enter");
    click(document.querySelector("#todos-point-tags .todos-tag-x"));
    expect(api.todosUpdatePoint).toHaveBeenLastCalledWith("a", { tags: ["beta"] });
  });

  it("disables search, scope and tag add while unavailable, and hides the count", async () => {
    const down = { ...snapshot([]), unavailable: true, reason: "x" };
    await start(down);
    for (const id of ["todos-search", "todos-scope-list", "todos-scope-all", "todos-tag-add"]) {
      expect((document.getElementById(id) as HTMLInputElement).disabled, id).toBe(true);
    }
    const input = $("todos-search") as HTMLInputElement;
    input.value = "x";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect($("todos-search-count").textContent).toBe("");
  });

  it("stops dragging when the pointer capture is lost", async () => {
    rects(1000, 0);
    await start(snapshot([]));
    const h = $("todos-resize");
    h.dispatchEvent(new MouseEvent("pointerdown", { clientX: 800, bubbles: true }));
    h.dispatchEvent(new MouseEvent("pointermove", { clientX: 700, bubbles: true }));
    expect(width()).toBe("520px");
    h.dispatchEvent(new Event("lostpointercapture", { bubbles: true }));
    h.dispatchEvent(new MouseEvent("pointermove", { clientX: 600, bubbles: true }));
    expect(width()).toBe("520px");
  });

  it("reads the priority as P1 · High, and the thread header carries the count", async () => {
    const p = point({ id: "a", due: "2026-12-09" });
    const comments = [{ id: "c1", pointId: "a", author: "me", text: "hi", at: 1 }];
    const { view } = await start(snapshot([p], { today: [p] }), detailFor(p, comments));
    expect(
      [...document.querySelectorAll("#todos-priority option")].map((o) => o.textContent),
    ).toEqual(["P1 · High", "P2 · Medium", "P3 · Low"]);
    await view.open("a");
    expect($("todos-thread-label").textContent).toBe("Thread · 1");
  });

  it("shows state and age in one span of the session meta line", async () => {
    const p = point({ id: "a", due: "2026-12-09" });
    const link: LinkedSession = {
      pointId: "a",
      sessionId: "abcdefghij",
      agentId: "claude-acme",
      linkedAt: NOW.getTime() - 2 * 3_600_000,
      state: "done",
    };
    const { view } = await start(snapshot([p], { today: [p] }), detailFor(p, [], [link]));
    await view.open("a");
    const meta = document.querySelector("#todos-sessions .todos-session-meta") as HTMLElement;
    expect(meta.children.length).toBe(3);
    expect(meta.querySelector(".todos-session-age")?.textContent).toBe("ended 2h ago");
  });

  it("shows the pushed tags once the save resolved, and the next add builds on them", async () => {
    const p = point({ id: "a", due: "2026-12-09" });
    const detail: PointDetail = { point: p, children: [], comments: [], sessions: [] };
    const { api, view, fire } = await start(snapshot([p], { today: [p] }), detail);
    await view.open("a");
    const input = $("todos-tag-input") as HTMLInputElement;
    const add = (tag: string): void => {
      click($("todos-tag-add"));
      input.value = tag;
      key(input, "Enter");
    };
    add("alpha");
    await flush();
    // Another device changed the tags: the push wins over the stale local set.
    detail.point = { ...p, tags: ["zeta"] };
    fire();
    await flush();
    const names = [...document.querySelectorAll("#todos-point-tags .todos-tag-name")].map(
      (n) => n.textContent,
    );
    expect(names).toEqual(["+zeta"]);
    add("beta");
    expect(api.todosUpdatePoint).toHaveBeenLastCalledWith("a", { tags: ["zeta", "beta"] });
  });
});

describe("shared points", () => {
  const OWNED = point({ id: "own", title: "Fix login redirect", status: "doing" });
  const MIRROR = point({ id: "mir", title: "Review payment webhook PR" });
  const share = (over: Partial<ShareInfo> = {}): ShareInfo => ({
    taskId: "t1",
    role: "owner",
    owner: "me1",
    assignee: "gaber",
    state: "active",
    pending: 0,
    conv: "c1",
    root: "r1",
    ...over,
  });
  const TARGETS: ShareTargets = {
    convs: [
      {
        conv: "c1",
        title: "Gaber",
        members: [{ login: "gaber", reachable: true }],
      },
      {
        conv: "c2",
        title: "Backend",
        members: [
          { login: "gaber", reachable: true },
          { login: "sara", reachable: false },
        ],
      },
    ],
  };
  const sharedSnap = (shares: TodoSnapshot["shares"], points: Point[]): TodoSnapshot => ({
    ...snapshot(points),
    shares,
    sources: {},
  });
  const detailOf = (p: Point, over: Partial<PointDetail> = {}): PointDetail => ({
    point: p,
    children: [],
    comments: [],
    sessions: [],
    ...over,
  });
  const click = (target: Element | null): void => (target as HTMLElement).click();
  const err = (text: string) =>
    new Error(`Error invoking remote method 'todos:share': Error: ${text}`);

  async function startShared(
    snap: TodoSnapshot,
    detail?: PointDetail,
    over: Record<string, unknown> = {},
    openMessage?: (conv: string, messageId: string) => void,
  ) {
    const fake = fakeApi(snap, detail);
    const extra = {
      todosShare: vi.fn(async () => ({ taskId: "t1", root: "r1" })),
      todosAssign: vi.fn(async () => ({ ok: true as const })),
      todosMakeOwner: vi.fn(async () => ({ ok: true as const })),
      todosUnshare: vi.fn(async () => ({ ok: true as const })),
      todosShareTargets: vi.fn(async () => TARGETS),
      ...over,
    };
    const api = Object.assign(fake.api, extra);
    const view = initTodos({ api, now: () => NOW, openMessage });
    await view.refresh();
    return { api, view, fire: fake.fire };
  }

  const railShared = (): Element | undefined =>
    [...document.querySelectorAll("#todos-rail-items .todos-rail-item")].find((n) =>
      n.textContent?.startsWith("Shared"),
    );
  const visible = (id: string): boolean => !$(id).hidden;

  it("Shared rail item lists shared points with from/with badges", async () => {
    const snap = sharedSnap(
      { own: share(), mir: share({ role: "mirror", owner: "sara", assignee: undefined }) },
      [OWNED, MIRROR],
    );
    await startShared(snap);
    const item = railShared() as HTMLElement;
    expect(item.querySelector(".todos-rail-count")?.textContent).toBe("2");
    click(item);
    expect($("todos-title").textContent).toBe("Shared");
    const chips = (id: string): string[] =>
      [
        ...(document
          .querySelector(`.todos-row[data-id="${id}"]`)
          ?.querySelectorAll(".todos-chip") ?? []),
      ].map((n) => n.textContent ?? "");
    expect(chips("own")).toContain("with @gaber");
    expect(chips("mir")).toContain("from @sara");
    expect(document.querySelector(".todos-chip--from")?.textContent).toBe("from @sara");
  });

  it("marks a row waiting while changes are unconfirmed", async () => {
    const snap = sharedSnap(
      { mir: share({ role: "mirror", owner: "sara", assignee: undefined, pending: 2 }) },
      [MIRROR],
    );
    await startShared(snap);
    click(railShared() ?? null);
    const row = document.querySelector('.todos-row[data-id="mir"]') as HTMLElement;
    expect(row.classList.contains("todos-row--waiting")).toBe(true);
    expect(row.querySelector(".todos-chip--waiting")?.textContent).toBe("waiting");
  });

  it("files stopped shares under their own group and hides quick-add on Shared", async () => {
    const snap = sharedSnap(
      { own: share(), mir: share({ role: "mirror", owner: "sara", state: "unshared" }) },
      [OWNED, MIRROR],
    );
    await startShared(snap);
    click(railShared() ?? null);
    const labels = [...document.querySelectorAll("#todos-list .todos-group-label")].map(
      (n) => n.textContent,
    );
    expect(labels).toEqual(["Open · 1", "Stopped sharing · 1"]);
    expect($("todos-quick-wrap").hidden).toBe(true);
    click(document.querySelector("#todos-rail-items .todos-rail-item"));
    expect($("todos-quick-wrap").hidden).toBe(false);
  });

  it("owner sees Make owner and Stop sharing; mirror does not", async () => {
    const owned = await startShared(sharedSnap({ own: share() }, [OWNED]), detailOf(OWNED));
    await owned.view.open("own");
    expect(visible("todos-make-owner")).toBe(true);
    expect(visible("todos-unshare")).toBe(true);
    expect(visible("todos-share-open")).toBe(false);
    expect($("todos-owner").textContent).toBe("You");
    expect(($("todos-assignee") as HTMLSelectElement).value).toBe("gaber");
    click($("todos-make-owner"));
    await flush();
    expect($("todos-owner-pick-go").textContent).toBe("Make @gaber the owner");
    click($("todos-owner-pick-go"));
    await flush();
    // Stopping the sharing asks once.
    click($("todos-unshare"));
    expect($("todos-unshare").textContent).toBe("Stop sharing for everyone?");
    expect(owned.api.todosUnshare).not.toHaveBeenCalled();
    click($("todos-unshare"));
    await flush();
    expect(owned.api.todosMakeOwner).toHaveBeenCalledWith({ pointId: "own", login: "gaber" });
    expect(owned.api.todosUnshare).toHaveBeenCalledWith({ pointId: "own" });

    const mirror = await startShared(
      sharedSnap({ mir: share({ role: "mirror", owner: "sara" }) }, [MIRROR]),
      detailOf(MIRROR),
    );
    await mirror.view.open("mir");
    expect(visible("todos-make-owner")).toBe(false);
    expect(visible("todos-unshare")).toBe(false);
    expect($("todos-owner").textContent).toBe("@sara");
    expect(($("todos-assignee") as HTMLSelectElement).hidden).toBe(true);
    // A mirror's tags cannot change.
    expect($("todos-tags-row").hidden).toBe(true);
  });

  it("assigning from the detail calls todosAssign", async () => {
    const { api, view } = await startShared(
      sharedSnap({ own: share({ conv: "c2" }) }, [OWNED]),
      detailOf(OWNED),
    );
    await view.open("own");
    await flush();
    const select = $("todos-assignee") as HTMLSelectElement;
    const options = [...select.options].map((o) => [o.value, o.disabled]);
    expect(options).toEqual([
      ["", false],
      ["gaber", false],
      ["sara", true],
    ]);
    select.value = "";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(api.todosAssign).toHaveBeenCalledWith({ pointId: "own", assignee: null });
  });

  describe("Make owner", () => {
    const group = share({ conv: "c2", assignee: undefined });
    const openPick = async (s: ShareInfo = group) => {
      const ctx = await startShared(sharedSnap({ own: s }, [OWNED]), detailOf(OWNED));
      await ctx.view.open("own");
      await flush();
      click($("todos-make-owner"));
      await flush();
      return ctx;
    };

    it("a group point with nobody assigned can be handed to a member", async () => {
      const { api } = await openPick();
      expect(visible("todos-make-owner")).toBe(true);
      const select = $("todos-owner-pick-select") as HTMLSelectElement;
      expect($("todos-owner-pick").hidden).toBe(false);
      // The first reachable member is the default.
      expect(select.value).toBe("gaber");
      expect($("todos-owner-pick-go").textContent).toBe("Make @gaber the owner");
      click($("todos-owner-pick-go"));
      await flush();
      expect(api.todosMakeOwner).toHaveBeenCalledWith({ pointId: "own", login: "gaber" });
      expect($("todos-owner-pick").hidden).toBe(true);
    });

    it("an unreachable member can't be picked", async () => {
      const { api } = await openPick();
      const select = $("todos-owner-pick-select") as HTMLSelectElement;
      const sara = [...select.options].find((o) => o.value === "sara");
      expect(sara?.disabled).toBe(true);
      expect(sara?.textContent).toBe("@sara · can't reach");
      click($("todos-owner-pick-cancel"));
      expect($("todos-owner-pick").hidden).toBe(true);
      expect(api.todosMakeOwner).not.toHaveBeenCalled();
    });
  });

  describe("after Stop sharing", () => {
    it("the owner's point is editable and can be shared again", async () => {
      const snap = sharedSnap({ own: share({ state: "unshared" }) }, [OWNED]);
      const { api, view } = await startShared(snap, detailOf(OWNED));
      await view.open("own");
      expect(visible("todos-share-open")).toBe(true);
      expect(visible("todos-make-owner")).toBe(false);
      expect(visible("todos-unshare")).toBe(false);
      expect($("todos-owner-row").hidden).toBe(true);
      expect($("todos-assignee-row").hidden).toBe(true);
      expect($("todos-stopped-note").hidden).toBe(true);
      const title = $("todos-detail-title") as HTMLInputElement;
      expect(title.readOnly).toBe(false);
      title.value = "Fix login redirect now";
      title.dispatchEvent(new Event("blur"));
      await flush();
      expect(api.todosUpdatePoint).toHaveBeenCalledWith("own", { title: "Fix login redirect now" });
      click($("todos-share-open"));
      await flush();
      expect($("todos-share-dlg").hidden).toBe(false);
    });

    it("is not in the Shared list any more", async () => {
      await startShared(sharedSnap({ own: share({ state: "unshared" }) }, [OWNED]));
      expect(railShared()?.querySelector(".todos-rail-count")?.textContent).toBe("0");
      click(railShared() ?? null);
      expect(document.querySelectorAll("#todos-list .todos-row").length).toBe(0);
    });
  });

  it("shows (you) on my own assignment and in the thread", async () => {
    const mine = point({ id: "mir", title: "Mirror" });
    const snap = {
      ...sharedSnap(
        {
          own: share({ owner: "me1" }),
          mir: share({ role: "mirror", owner: "sara", assignee: "me1" }),
        },
        [OWNED, mine],
      ),
      self: "Me1",
    };
    const detail = detailOf(mine, {
      thread: [{ id: "m", from: "me1", at: 1, text: "on it", quiet: false }],
    });
    const { view } = await startShared(snap, detail);
    await view.open("mir");
    expect($("todos-assignee-text").textContent).toBe("@me1 (you)");
    expect($("todos-comments").querySelector(".todos-comment-author")?.textContent).toBe("you");
  });

  describe("the Share with… dialog", () => {
    const plain = point({ id: "p", title: "Fix login redirect" });
    const open = async (over: Record<string, unknown> = {}) => {
      const ctx = await startShared(sharedSnap({}, [plain]), detailOf(plain), over);
      await ctx.view.open("p");
      click($("todos-share-open"));
      await flush();
      return ctx;
    };

    it('share dialog sends todos:share with owner "assignee"', async () => {
      const { api } = await open();
      expect($("todos-share-dlg").hidden).toBe(false);
      expect($("todos-share-title").textContent).toBe('Share "Fix login redirect"');
      // A direct message is selected first and assigns its other person.
      expect(($("todos-share-assignee") as HTMLSelectElement).value).toBe("gaber");
      click($("todos-share-owner-assignee"));
      $("todos-share-owner-assignee").dispatchEvent(new Event("change", { bubbles: true }));
      click($("todos-share-go"));
      await flush();
      expect(api.todosShare).toHaveBeenCalledWith({
        pointId: "p",
        conv: "c1",
        assignee: "gaber",
        owner: "assignee",
      });
      expect($("todos-share-dlg").hidden).toBe(true);
    });

    it("a group assigns nobody until one is picked, and cannot reach everyone", async () => {
      const { api } = await open();
      click(document.querySelector('.todos-dlg-conv[data-conv="c2"]'));
      const select = $("todos-share-assignee") as HTMLSelectElement;
      expect(select.value).toBe("");
      expect(($("todos-share-owner-assignee") as HTMLInputElement).disabled).toBe(true);
      const sara = [...select.options].find((o) => o.value === "sara");
      expect(sara?.disabled).toBe(true);
      expect(sara?.textContent).toBe("@sara · can't reach");
      click($("todos-share-go"));
      await flush();
      expect(api.todosShare).toHaveBeenCalledWith({ pointId: "p", conv: "c2", owner: "me" });
    });

    it("caps refusal shows the error line", async () => {
      const { api } = await open({
        todosShare: vi.fn(async () => {
          throw err("todos:share: tooLarge");
        }),
      });
      click($("todos-share-go"));
      await flush();
      expect($("todos-share-error").hidden).toBe(false);
      expect($("todos-share-error").textContent).toBe("This point is too large to share.");
      expect(($("todos-share-go") as HTMLButtonElement).disabled).toBe(true);
      expect(api.todosShare).toHaveBeenCalledTimes(1);
      // Another conversation clears it.
      click(document.querySelector('.todos-dlg-conv[data-conv="c2"]'));
      expect($("todos-share-error").hidden).toBe(true);
      expect(($("todos-share-go") as HTMLButtonElement).disabled).toBe(false);
    });

    it("shows an unknown refusal's own text", async () => {
      await open({
        todosShare: vi.fn(async () => {
          throw err("todos:share: the relay is asleep");
        }),
      });
      click($("todos-share-go"));
      await flush();
      expect($("todos-share-error").textContent).toBe("the relay is asleep");
    });

    it("asks before deeper sub-tasks stay private, then retries with confirmDeep", async () => {
      const share = vi
        .fn()
        .mockRejectedValueOnce(err("todos:share: deep"))
        .mockResolvedValue({ taskId: "t", root: "r" });
      await open({ todosShare: share });
      click($("todos-share-go"));
      await flush();
      expect($("todos-share-confirm").hidden).toBe(false);
      expect($("todos-share-confirm-title").textContent).toBe("Deeper sub-tasks stay private");
      expect($("todos-share-go").textContent).toBe("Share anyway");
      expect($("todos-share-error").hidden).toBe(true);
      click($("todos-share-go"));
      await flush();
      expect(share).toHaveBeenLastCalledWith({
        pointId: "p",
        conv: "c1",
        assignee: "gaber",
        owner: "me",
        confirmDeep: true,
      });
      expect($("todos-share-dlg").hidden).toBe(true);
    });

    it("Escape and Cancel close it without sharing", async () => {
      const { api } = await open();
      $("todos-share-dlg").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect($("todos-share-dlg").hidden).toBe(true);
      click($("todos-share-open"));
      await flush();
      click($("todos-share-cancel"));
      expect($("todos-share-dlg").hidden).toBe(true);
      expect(api.todosShare).not.toHaveBeenCalled();
    });

    it("does not offer Share on a sub-task", async () => {
      const sub = point({ id: "s", parentId: "p" });
      const { view } = await startShared(sharedSnap({}, [plain, sub]), detailOf(sub));
      await view.open("s");
      expect(visible("todos-share-open")).toBe(false);
    });
  });

  it("shared point shows thread instead of comments and send posts addComment", async () => {
    const detail = detailOf(OWNED, {
      comments: [{ id: "c", pointId: "own", author: "me", text: "check the SSO URL", at: 1 }],
      thread: [
        { id: "m1", from: "gaber", at: 2, text: "Cookie scope is the culprit.", quiet: false },
        { id: "m2", from: "gaber", at: 3, text: "Gaber marked 'Repro' done", quiet: true },
      ],
    });
    const { api, view } = await startShared(sharedSnap({ own: share() }, [OWNED]), detail);
    api.todosAddComment.mockResolvedValue({ ok: true });
    await view.open("own");
    const box = $("todos-comments");
    expect(box.textContent).toContain("Cookie scope is the culprit.");
    expect(box.textContent).toContain("@gaber");
    expect(box.querySelector(".todos-tline")?.textContent).toContain("Gaber marked 'Repro' done");
    expect(box.textContent).not.toContain("check the SSO URL");
    // The pre-share comment sits apart, private, with no way to edit it.
    expect($("todos-private-sec").hidden).toBe(false);
    expect($("todos-private").textContent).toContain("check the SSO URL");
    expect($("todos-private").querySelector("button")).toBeNull();
    expect(($("todos-comment") as HTMLTextAreaElement).placeholder).toBe("Reply in thread");
    const input = $("todos-comment") as HTMLTextAreaElement;
    input.value = "On it";
    click($("todos-comment-send"));
    await flush();
    expect(api.todosAddComment).toHaveBeenCalledWith("own", "On it");
  });

  it("no add-sub-task on a sub-task of a shared point", async () => {
    const sub = point({ id: "sub", parentId: "own", title: "Write tests" });
    const snap = sharedSnap({ own: share() }, [OWNED, sub]);
    const top = await startShared(snap, detailOf(OWNED));
    await top.view.open("own");
    expect($("todos-subtask-add").hidden).toBe(false);
    const inner = await startShared(snap, detailOf(sub));
    await inner.view.open("sub");
    expect($("todos-subtask-add").hidden).toBe(true);
  });

  it("an unshared mirror is read-only and says so", async () => {
    const snap = sharedSnap({ mir: share({ role: "mirror", owner: "sara", state: "unshared" }) }, [
      MIRROR,
    ]);
    const { view } = await startShared(snap, detailOf(MIRROR));
    await view.open("mir");
    expect($("todos-stopped-note").hidden).toBe(false);
    expect($("todos-stopped-note").textContent).toBe("Stopped sharing. This point is read-only.");
    expect(($("todos-detail-title") as HTMLInputElement).readOnly).toBe(true);
    expect(($("todos-status") as HTMLSelectElement).disabled).toBe(true);
    expect(($("todos-detail-check") as HTMLButtonElement).disabled).toBe(true);
    expect(($("todos-comment") as HTMLTextAreaElement).disabled).toBe(true);
    expect($("todos-subtask-add").hidden).toBe(true);
  });

  it("From chat link calls openMessage(conv, messageId)", async () => {
    const p = point({ id: "p", title: "Look at the redirect" });
    const snap: TodoSnapshot = {
      ...sharedSnap({}, [p]),
      sources: { p: { conv: "c9", messageId: "m42" } },
    };
    const openMessage = vi.fn();
    const { view } = await startShared(snap, detailOf(p), {}, openMessage);
    await view.open("p");
    expect($("todos-source-row").hidden).toBe(false);
    expect($("todos-from-chat").textContent).toBe("From chat");
    click($("todos-from-chat"));
    expect(openMessage).toHaveBeenCalledWith("c9", "m42");
  });

  it("hides the From chat link while nothing can open the message", async () => {
    const p = point({ id: "p" });
    const snap: TodoSnapshot = {
      ...sharedSnap({}, [p]),
      sources: { p: { conv: "c9", messageId: "m42" } },
    };
    const { view } = await startShared(snap, detailOf(p));
    await view.open("p");
    expect($("todos-source-row").hidden).toBe(true);
  });
});

describe("the page's size", () => {
  const scale = () => document.documentElement.style.getPropertyValue("--todos-scale");
  const steps = () => [...document.querySelectorAll<HTMLElement>("#todos-zoom .chat-zoom-step")];
  // The chord of whichever platform the harness reports; the other one matches nothing.
  const press = (keys: KeyboardEventInit) => {
    for (const side of [{ metaKey: true }, { ctrlKey: true, shiftKey: true }]) {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { ...keys, ...side, bubbles: true, cancelable: true }),
      );
    }
  };

  beforeEach(() => {
    localStorage.removeItem("jarvis.todosZoom");
    $("view-todos").hidden = false;
  });

  it("is picked from the Aa menu and remembered", async () => {
    await start(snapshot([]));
    expect(scale()).toBe("1");
    $("todos-zoom").querySelector<HTMLElement>(".chat-zoom-btn")?.click();
    expect(steps().map((step) => step.textContent)).toEqual([
      "90%",
      "100%",
      "110%",
      "125%",
      "150%",
    ]);
    steps()[3]?.click();
    expect(scale()).toBe("1.25");
    expect(localStorage.getItem("jarvis.todosZoom")).toBe("125");
    await start(snapshot([]));
    expect(scale()).toBe("1.25");
  });

  it("follows the zoom keys, only while the page is shown", async () => {
    await start(snapshot([]));
    press({ key: "+" });
    expect(scale()).toBe("1.1");
    press({ code: "Digit0" });
    expect(scale()).toBe("1");
    $("view-todos").hidden = true;
    press({ key: "+" });
    expect(scale()).toBe("1");
  });

  it("starts at 100% from a stored value it does not offer", async () => {
    localStorage.setItem("jarvis.todosZoom", "9000");
    await start(snapshot([]));
    expect(scale()).toBe("1");
  });

  it("closes its menu on Escape and hands the keys back to the button", async () => {
    await start(snapshot([]));
    const button = $("todos-zoom").querySelector(".chat-zoom-btn") as HTMLElement;
    button.click();
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(($("todos-zoom").querySelector(".chat-zoom") as HTMLElement).hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });
});
