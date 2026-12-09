// @vitest-environment jsdom
//
// The Todos page. The harness lays down the page's own markup straight out of
// index.html (the region between its "Todos view" markers plus the nav tile),
// so the ids this module looks up and the ids the page ships with cannot
// drift apart, then drives the module through a fake of the todos:* bridge.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Point, TodoList } from "@jarvis/core";
import type { PointDetail, TodoSnapshot } from "../src/todo-service.js";
import { initTodos, type TodosApi } from "./todos-view.js";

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
    ...over,
  };
}

function snapshot(points: Point[], groups: Partial<TodoSnapshot["today"]> = {}): TodoSnapshot {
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
    points,
    today,
    upcoming: [],
    counts: { openToday: today.today.length, overdue: today.overdue.length },
  };
}

function fakeApi(snap: TodoSnapshot, detail?: PointDetail) {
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
    onTodosChanged: vi.fn((cb: () => void) => {
      push = cb;
    }),
  };
  return { api: api as unknown as TodosApi & typeof api, fire: () => push() };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

async function start(snap: TodoSnapshot, detail?: PointDetail) {
  const fake = fakeApi(snap, detail);
  const view = initTodos({ api: fake.api, now: () => NOW });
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
});
