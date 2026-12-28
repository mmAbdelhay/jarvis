// The person's own todos between a laptop and This phone, over the two machines' real service
// and databases. The app's side is loaded at run time only: it is not part of this type check.
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Point } from "@jarvis/core";
import { createTodoStore } from "@jarvis/platform";
import type { OwnTodo, OwnTodoList, OwnTodosWaiting } from "@jarvis/wire";
import type { Origin } from "./dispatch.js";
import { createOwnTodosHandlers, type OwnTodosChannel, wipeSyncedTodos } from "./phone-todos.js";

const app = (await import(
  fileURLToPath(new URL("../../../apps/mobile/src/lib/own-todos-sync.ts", import.meta.url))
)) as {
  syncOwnTodos(deps: object, source: string): Promise<number>;
  waitingOwnTodos(deps: object): Promise<OwnTodosWaiting | undefined>;
};
const APP: Origin = { kind: "remote", deviceId: "d1", deviceName: "Phone" };

type Machine = {
  store: ReturnType<typeof createTodoStore>;
  path: string;
  handlers: Handlers;
};
let dir: string;
let laptop: Machine;
let phone: Machine;
let levels: Record<string, string>;
let lose: string | undefined;
let calls: string[];

type Handlers = Record<OwnTodosChannel, (args: unknown[], origin: Origin) => Promise<unknown>>;
const handlersOf = (deps: Parameters<typeof createOwnTodosHandlers>[0]) =>
  createOwnTodosHandlers(deps) as Handlers;

function machine(name: string, isPhone: boolean, projects: string[]): Machine {
  const path = join(dir, `${name}.db`);
  const store = createTodoStore(path);
  store.ensureProjectLists(projects);
  return {
    store,
    path,
    handlers: handlersOf({
      isPhone,
      dbPath: path,
      projects: () => Object.fromEntries(projects.map((p) => [p, `/${p}`])),
      level: (project: string) => (levels[project] ?? "live") as "live",
      checkPhone: () => undefined,
      changed: () => undefined,
    }),
  };
}

const deps = {
  sleep: async () => {},
  core: async (side: "laptop" | "phone") => ({
    call: async (channel: OwnTodosChannel, args: unknown[] = []) => {
      calls.push(`${side} ${channel}`);
      const sent = JSON.parse(JSON.stringify(args));
      const value = await (side === "laptop" ? laptop : phone).handlers[channel](sent, APP);
      if (lose === `${side} ${channel}`) return { ok: false, error: { kind: "offline" } } as const;
      return { ok: true, value: JSON.parse(JSON.stringify(value)) } as const;
    },
  }),
};
const sync = () => app.syncOwnTodos(deps, "lap");

const listId = (at: Machine, name: string): string =>
  at.store.lists().find((list) => list.name === name)?.id ?? "";
const add = (at: Machine, list: string, title: string, more: object = {}) =>
  at.store.addPoint({ listId: listId(at, list), title, ...more });
/** Every todo as "list: title", sub-tasks as "parent > title". */
function show(at: Machine): string[] {
  const { store } = at;
  const names = new Map(store.lists().map((l: { id: string; name: string }) => [l.id, l.name]));
  const points = store.points();
  const titles = new Map(points.map((p: { id: string; title: string }) => [p.id, p.title]));
  return points
    .map((p: { listId: string; title: string; parentId?: string }) =>
      p.parentId === undefined
        ? `${names.get(p.listId)}: ${p.title}`
        : `${titles.get(p.parentId)} > ${p.title}`,
    )
    .sort();
}
const byTitle = (at: Machine, title: string) =>
  at.store.points().find((p) => p.title === title) as Point;
const later = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "own-todos-"));
  levels = { shop: "edit", blog: "read", vault: "live" };
  lose = undefined;
  calls = [];
  laptop = machine("laptop", false, ["shop", "blog", "vault"]);
  phone = machine("phone", true, ["shop", "blog", "home"]);
});
afterEach(() => {
  laptop.store.close();
  phone.store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("syncOwnTodos", () => {
  it("brings a todo added on the phone to the laptop once, with all that is under it", async () => {
    const top = add(phone, "shop", "Fix the total", {
      priority: 1,
      due: "2026-12-30",
      tags: ["ui"],
    });
    phone.store.addPoint({ listId: top.listId, parentId: top.id, title: "write a test" });
    phone.store.addComment(top.id, "me", "من الهاتف");
    expect(await app.waitingOwnTodos(deps)).toEqual({
      count: 1,
      titles: ["Fix the total"],
      syncedAt: null,
    });
    await sync();
    await sync();
    expect(show(laptop)).toEqual(["Fix the total > write a test", "shop: Fix the total"]);
    expect(byTitle(laptop, "Fix the total")).toMatchObject({
      priority: 1,
      due: "2026-12-30",
      tags: ["ui"],
    });
    expect(laptop.store.comments(top.id).map((c: { text: string }) => c.text)).toEqual([
      "من الهاتف",
    ]);
    expect(await app.waitingOwnTodos(deps)).toEqual({
      count: 0,
      titles: [],
      syncedAt: expect.any(Number),
    });
  });

  it("gives the phone the laptop's own lists and allowed projects, never a Live only one", async () => {
    laptop.store.createList("Errands");
    add(laptop, "Errands", "buy milk");
    add(laptop, "shop", "ship it");
    add(laptop, "blog", "draft");
    add(laptop, "vault", "private thing");
    await sync();
    expect(show(phone)).toEqual(["Errands: buy milk", "blog: draft", "shop: ship it"]);
    const all = JSON.stringify(
      await laptop.handlers["ownTodos:read"]([[byTitle(laptop, "private thing").id]], APP),
    );
    expect(all).not.toContain("private thing");
  });

  it("puts one from a project only the phone has into a list of that name", async () => {
    add(phone, "home", "one");
    add(phone, "home", "two");
    await sync();
    expect(show(laptop)).toEqual(["home: one", "home: two"]);
    await sync();
    expect(show(phone)).toEqual(["home: one", "home: two"]);
  });

  it("carries a change either way, and joins two changes to one todo", async () => {
    const a = add(laptop, "shop", "a");
    const b = add(laptop, "shop", "b");
    await sync();
    await later();
    phone.store.updatePoint(a.id, { status: "done" });
    laptop.store.updatePoint(b.id, { title: "b2" });
    await sync();
    expect(byTitle(laptop, "a").status).toBe("done");
    expect(byTitle(phone, "b2")).toBeDefined();

    laptop.store.updatePoint(a.id, { title: "older" });
    laptop.store.addComment(a.id, "me", "from the laptop");
    await later();
    phone.store.updatePoint(a.id, { title: "newer" });
    phone.store.addPoint({
      listId: byTitle(phone, "newer").listId,
      parentId: a.id,
      title: "sub",
    });
    await sync();
    for (const side of [laptop, phone]) {
      expect(show(side)).toEqual(["newer > sub", "shop: b2", "shop: newer"]);
      expect(side.store.comments(a.id)).toHaveLength(1);
    }
    calls = [];
    await sync();
    expect(calls.filter((call) => call.endsWith("write"))).toEqual([]);
  });

  it("takes a removal from the laptop; one on the phone stays on the laptop only", async () => {
    const a = add(laptop, "shop", "a");
    const b = add(laptop, "shop", "b");
    await sync();
    laptop.store.deletePoint(a.id);
    phone.store.deletePoint(b.id);
    await sync();
    await sync();
    expect(show(phone)).toEqual([]);
    expect(show(laptop)).toEqual(["shop: b"]);
  });

  it("never empties the laptop for a phone that was set up again", async () => {
    add(laptop, "shop", "a");
    await sync();
    phone.store.close();
    phone = machine("phone-2", true, ["shop"]);
    await sync();
    expect(show(laptop)).toEqual(["shop: a"]);
    expect(show(phone)).toEqual(["shop: a"]);
  });

  it("lets go of a project set back to Live only, but not of what was changed here", async () => {
    const a = add(laptop, "shop", "a");
    add(laptop, "shop", "b");
    await sync();
    phone.store.updatePoint(a.id, { title: "mine" });
    levels["shop"] = "live";
    await sync();
    expect(show(phone)).toEqual(["shop: mine"]);
    expect(show(laptop)).toEqual(["shop: a", "shop: b"]);
  });

  it("sends nothing into a project that is read only", async () => {
    const a = add(laptop, "blog", "a");
    await sync();
    phone.store.updatePoint(a.id, { title: "changed" });
    add(phone, "blog", "new");
    expect(await sync()).toBe(2);
    expect(show(laptop)).toEqual(["blog: a"]);
    expect(show(phone)).toEqual(["blog: changed", "blog: new"]);
  });

  it("leaves shared todos to People", async () => {
    const a = add(phone, "shop", "shared one");
    const db = new DatabaseSync(phone.path);
    db.prepare(
      `INSERT INTO point_shares (pointId, taskId, conv, root, owner, v, role, state)
       VALUES (?, 't', 'c', 'r', 'me', 1, 'owner', 'active')`,
    ).run(a.id);
    db.close();
    await sync();
    expect(show(laptop)).toEqual([]);
    expect(await app.waitingOwnTodos(deps)).toEqual({
      count: 0,
      titles: [],
      syncedAt: expect.any(Number),
    });
  });

  it("does not double anything when an answer is lost", async () => {
    for (const [n, lost] of ["laptop ownTodos:write", "phone ownTodos:write"].entries()) {
      add(phone, "shop", `p${n}`);
      add(laptop, "shop", `l${n}`);
      lose = lost;
      await expect(sync()).rejects.toThrow();
      lose = undefined;
      await sync();
    }
    for (const side of [laptop, phone]) {
      expect(show(side)).toEqual(["shop: l0", "shop: l1", "shop: p0", "shop: p1"]);
    }
  });

  it("carries more than fits in one request", async () => {
    for (let i = 0; i < 12; i += 1) add(phone, "shop", `t${i}`, { notes: "x".repeat(9_000) });
    for (let i = 0; i < 260; i += 1) add(laptop, "shop", `l${i}`, { notes: "y".repeat(1_500) });
    await sync();
    expect(show(laptop)).toEqual(show(phone));
    expect(show(laptop)).toHaveLength(272);
  });

  it("refuses what a phone may not send", async () => {
    const a = add(laptop, "vault", "private");
    const b = add(laptop, "shop", "b");
    const write = async (...writes: object[]) =>
      (await laptop.handlers["ownTodos:write"]([writes], APP)) as {
        results?: { result: string }[];
      };
    const read = (await laptop.handlers["ownTodos:read"]([[b.id]], APP)) as { todos: OwnTodo[] };
    const [todo] = read.todos as [OwnTodo];
    const [first] = todo.points as [OwnTodo["points"][number]];
    const list = (await laptop.handlers["ownTodos:list"]([], APP)) as OwnTodoList;
    const expected = list.items[0]?.sha256;
    expect((await write({ id: b.id, todo: null, expected })).results?.[0]?.result).toBe("refused");
    // A new todo that takes over a sub-task's place in a hidden project.
    const steal = {
      ...todo,
      points: [first, { ...first, id: a.id, parentId: b.id }],
    };
    expect((await write({ id: b.id, todo: steal, expected })).results?.[0]?.result).toBe("refused");
    const into = { ...todo, id: "n1", list: { ...todo.list, project: "vault" } };
    into.points = [{ ...first, id: "n1" }];
    expect((await write({ id: "n1", todo: into, expected: null })).results?.[0]?.result).toBe(
      "refused",
    );
    expect(await write({ id: b.id, todo: { ...todo, points: [] }, expected })).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(show(laptop)).toEqual(["shop: b", "vault: private"]);
    await expect(laptop.handlers["ownTodos:base"](["lap"], APP)).rejects.toThrow();
  });

  it("removes what came from a laptop that is no longer paired", async () => {
    const a = add(laptop, "shop", "a");
    add(laptop, "shop", "b");
    await sync();
    phone.store.updatePoint(a.id, { title: "changed here" });
    add(phone, "shop", "only here");
    wipeSyncedTodos({ dbPath: phone.path, projects: () => ({ shop: "/shop" }) }, "lap");
    expect(show(phone)).toEqual(["shop: changed here", "shop: only here"]);
  });
});
