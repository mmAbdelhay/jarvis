// The todos:* dispatch handlers: argument checks (plans:addComment's style)
// and routing to the todo service. dispatch.test.ts's `fakeDeps` seeds the
// `todos` fake; each test overrides what it asserts on.
import { describe, expect, it, vi } from "vitest";
import { TaskCapError, TodoInputError } from "@jarvis/core";
import { TaskShareError } from "./core/collab-tasks.js";
import { createDispatchTable, DESKTOP_ORIGIN, type Origin } from "./dispatch.js";
import { fakeDeps } from "./dispatch.test.js";

const REMOTE_ORIGIN: Origin = { kind: "remote", deviceId: "d1", deviceName: "Phone" };

function table(todos: Record<string, unknown> = {}) {
  const base = fakeDeps();
  return createDispatchTable(fakeDeps({ todos: { ...base.todos, ...todos } as never }));
}

const call = (
  t: ReturnType<typeof createDispatchTable>,
  channel: string,
  origin: Origin,
  ...args: unknown[]
) => (t as Record<string, (a: readonly unknown[], o: Origin) => unknown>)[channel]!(args, origin);

const desktop = (t: ReturnType<typeof createDispatchTable>, channel: string, ...args: unknown[]) =>
  call(t, channel, DESKTOP_ORIGIN, ...args);

describe("todos:addComment", () => {
  it("rejects a 5 001-character text and a non-string id", () => {
    const addComment = vi.fn();
    const t = table({ addComment });
    expect(() => desktop(t, "todos:addComment", "p1", "x".repeat(5_001))).toThrow(
      "todos:addComment: invalid text",
    );
    expect(() => desktop(t, "todos:addComment", 7, "hi")).toThrow("todos:addComment: invalid id");
    expect(() => desktop(t, "todos:addComment", "p1", "   ")).toThrow(
      "todos:addComment: invalid text",
    );
    expect(addComment).not.toHaveBeenCalled();
  });

  it("authors the comment as 'me' on the desktop and as the device for a phone", () => {
    const addComment = vi.fn();
    const t = table({ addComment });
    desktop(t, "todos:addComment", "p1", "x".repeat(5_000));
    call(t, "todos:addComment", REMOTE_ORIGIN, "p1", "hello");
    expect(addComment).toHaveBeenNthCalledWith(1, "p1", "me", "x".repeat(5_000));
    expect(addComment).toHaveBeenNthCalledWith(2, "p1", "Phone", "hello");
  });
});

describe("todos:quickAdd", () => {
  it("passes text and an optional list, and rejects bad arguments", () => {
    const quickAdd = vi.fn();
    const t = table({ quickAdd });
    desktop(t, "todos:quickAdd", "Ship it #jarvis");
    desktop(t, "todos:quickAdd", "Ship it", null);
    desktop(t, "todos:quickAdd", "Ship it", "l1");
    expect(quickAdd).toHaveBeenNthCalledWith(1, "Ship it #jarvis", undefined);
    expect(quickAdd).toHaveBeenNthCalledWith(2, "Ship it", undefined);
    expect(quickAdd).toHaveBeenNthCalledWith(3, "Ship it", "l1");
    expect(() => desktop(t, "todos:quickAdd", "")).toThrow("todos:quickAdd: invalid text");
    expect(() => desktop(t, "todos:quickAdd", "x", 5)).toThrow("todos:quickAdd: invalid listId");
  });
});

describe("todos:addPoint", () => {
  it("validates every field of the input", () => {
    const addPoint = vi.fn();
    const t = table({ addPoint });
    const ok = { listId: "l1", title: "t", priority: 1, due: "2026-12-10", notes: "n" };
    desktop(t, "todos:addPoint", ok);
    expect(addPoint).toHaveBeenCalledWith(ok);
    expect(() => desktop(t, "todos:addPoint", "x")).toThrow("todos:addPoint: invalid input");
    expect(() => desktop(t, "todos:addPoint", { ...ok, title: "x".repeat(501) })).toThrow(
      "todos:addPoint: invalid title",
    );
    expect(() => desktop(t, "todos:addPoint", { ...ok, priority: 4 })).toThrow(
      "todos:addPoint: invalid priority",
    );
    expect(() => desktop(t, "todos:addPoint", { ...ok, due: "tomorrow" })).toThrow(
      "todos:addPoint: invalid due",
    );
    expect(() => desktop(t, "todos:addPoint", { ...ok, listId: undefined })).toThrow(
      "todos:addPoint: invalid listId",
    );
    expect(addPoint).toHaveBeenCalledTimes(1);
  });
});

describe("todos:updatePoint", () => {
  it("turns a null into a cleared field and refuses unknown keys or bad values", () => {
    const updatePoint = vi.fn();
    const t = table({ updatePoint });
    desktop(t, "todos:updatePoint", "p1", { due: null, status: "doing", notes: null });
    const patch = updatePoint.mock.calls[0]![1] as Record<string, unknown>;
    expect(patch).toEqual({ due: undefined, status: "doing", notes: undefined });
    expect("due" in patch).toBe(true);
    expect(() => desktop(t, "todos:updatePoint", "p1", { id: "x" })).toThrow(
      "todos:updatePoint: invalid patch",
    );
    expect(() => desktop(t, "todos:updatePoint", "p1", { status: "nope" })).toThrow(
      "todos:updatePoint: invalid status",
    );
    expect(() => desktop(t, "todos:updatePoint", "p1", { notes: "x".repeat(20_001) })).toThrow(
      "todos:updatePoint: invalid notes",
    );
    expect(() => desktop(t, "todos:updatePoint", 1, {})).toThrow("todos:updatePoint: invalid id");
  });

  it("accepts a list of tags and refuses anything else", () => {
    const updatePoint = vi.fn();
    const t = table({ updatePoint });
    desktop(t, "todos:updatePoint", "p1", { tags: ["a", "B"] });
    desktop(t, "todos:updatePoint", "p1", { tags: [] });
    expect(updatePoint).toHaveBeenNthCalledWith(1, "p1", { tags: ["a", "B"] });
    expect(updatePoint).toHaveBeenNthCalledWith(2, "p1", { tags: [] });
    const bad = (tags: unknown) => () => desktop(t, "todos:updatePoint", "p1", { tags });
    expect(bad("x")).toThrow("todos:updatePoint: invalid tags");
    expect(bad(null)).toThrow("todos:updatePoint: invalid tags");
    expect(bad([1])).toThrow("todos:updatePoint: invalid tags");
    expect(bad([""])).toThrow("todos:updatePoint: invalid tags");
    expect(bad(Array.from({ length: 11 }, (_, i) => `t${i}`))).toThrow(
      "todos:updatePoint: invalid tags",
    );
    expect(updatePoint).toHaveBeenCalledTimes(2);
    // Length counts code points: 32 astral characters (64 UTF-16 units) pass.
    const astral = "\u{1d400}".repeat(32);
    desktop(t, "todos:updatePoint", "p1", { tags: [astral] });
    expect(updatePoint).toHaveBeenCalledTimes(3);
    expect(bad(["\u{1d400}".repeat(34)])).toThrow("todos:updatePoint: invalid tags");
  });

  it("todos:addPoint takes the same tags check", () => {
    const addPoint = vi.fn();
    const t = table({ addPoint });
    desktop(t, "todos:addPoint", { listId: "l1", title: "t", tags: ["a"] });
    expect(addPoint).toHaveBeenCalledWith({ listId: "l1", title: "t", tags: ["a"] });
    expect(() => desktop(t, "todos:addPoint", { listId: "l1", title: "t", tags: "a" })).toThrow(
      "todos:addPoint: invalid tags",
    );
  });
});

describe("other todos:* channels", () => {
  it("checks ids and names before the service sees them", () => {
    const t = table();
    expect(() => desktop(t, "todos:createList", "x".repeat(81))).toThrow(
      "todos:createList: invalid name",
    );
    expect(() => desktop(t, "todos:renameList", "l1", "")).toThrow(
      "todos:renameList: invalid name",
    );
    expect(() => desktop(t, "todos:deleteList", undefined)).toThrow("todos:deleteList: invalid id");
    expect(() => desktop(t, "todos:detail", {})).toThrow("todos:detail: invalid id");
    expect(() => desktop(t, "todos:editComment", "c1", "x".repeat(5_001))).toThrow(
      "todos:editComment: invalid text",
    );
    expect(() => desktop(t, "todos:unlink", "p1", 3)).toThrow("todos:unlink: invalid sessionId");
    expect(() => desktop(t, "todos:link", { pointId: "p", sessionId: "s" })).toThrow(
      "todos:link: invalid agentId",
    );
  });

  it("routes valid calls through", () => {
    const link = vi.fn();
    const t = table({ link });
    desktop(t, "todos:link", {
      pointId: "p",
      sessionId: "s",
      agentId: "claude",
      vendor: "anthropic",
    });
    expect(link).toHaveBeenCalledWith({
      pointId: "p",
      sessionId: "s",
      agentId: "claude",
      vendor: "anthropic",
    });
  });
});

describe("shared todos channels", () => {
  const share = { pointId: "p1", conv: "c1", assignee: "bob", owner: "me", confirmDeep: true };

  it("todos:share validates, routes, and refuses bad input", async () => {
    const fn = vi.fn(async () => ({ taskId: "t1", root: "r1" }));
    const t = table({ share: fn });
    expect(await call(t, "todos:share", REMOTE_ORIGIN, share)).toEqual({
      taskId: "t1",
      root: "r1",
    });
    expect(fn).toHaveBeenCalledWith(share);
    await desktop(t, "todos:share", {
      pointId: "p1",
      conv: "c1",
      owner: "assignee",
      assignee: null,
    });
    expect(fn).toHaveBeenLastCalledWith({ pointId: "p1", conv: "c1", owner: "assignee" });
    for (const bad of [
      "x",
      { ...share, owner: "you" },
      { ...share, conv: "" },
      { ...share, pointId: 3 },
      { ...share, confirmDeep: "yes" },
      { ...share, assignee: 5 },
    ]) {
      expect(() => desktop(t, "todos:share", bad)).toThrow("todos:share: invalid");
    }
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("todos:assign passes a login or null and answers {ok:true}", async () => {
    const assign = vi.fn(async () => undefined);
    const t = table({ assign });
    expect(await desktop(t, "todos:assign", { pointId: "p1", assignee: "bob" })).toEqual({
      ok: true,
    });
    await call(t, "todos:assign", REMOTE_ORIGIN, { pointId: "p1", assignee: null });
    expect(assign).toHaveBeenNthCalledWith(1, { pointId: "p1", assignee: "bob" });
    expect(assign).toHaveBeenNthCalledWith(2, { pointId: "p1", assignee: null });
    expect(() => desktop(t, "todos:assign", { pointId: "p1" })).toThrow(
      "todos:assign: invalid assignee",
    );
    expect(() => desktop(t, "todos:assign", { assignee: "bob" })).toThrow(
      "todos:assign: invalid pointId",
    );
  });

  it("todos:makeOwner and todos:unshare validate and route", async () => {
    const makeOwner = vi.fn(async () => undefined);
    const unshare = vi.fn(async () => undefined);
    const t = table({ makeOwner, unshare });
    expect(await desktop(t, "todos:makeOwner", { pointId: "p1", login: "bob" })).toEqual({
      ok: true,
    });
    expect(makeOwner).toHaveBeenCalledWith({ pointId: "p1", login: "bob" });
    expect(() => desktop(t, "todos:makeOwner", { pointId: "p1" })).toThrow(
      "todos:makeOwner: invalid login",
    );
    expect(await desktop(t, "todos:unshare", { pointId: "p1" })).toEqual({ ok: true });
    expect(unshare).toHaveBeenCalledWith({ pointId: "p1" });
    expect(() => desktop(t, "todos:unshare", null)).toThrow("todos:unshare: invalid input");
  });

  it("todos:fromMessage passes conv, message and an optional list", async () => {
    const fromMessage = vi.fn(() => ({ id: "p9" }));
    const t = table({ fromMessage });
    expect(await desktop(t, "todos:fromMessage", { conv: "c", messageId: "m" })).toEqual({
      id: "p9",
    });
    await call(t, "todos:fromMessage", REMOTE_ORIGIN, { conv: "c", messageId: "m", listId: "l1" });
    expect(fromMessage).toHaveBeenNthCalledWith(1, "c", "m", undefined);
    expect(fromMessage).toHaveBeenNthCalledWith(2, "c", "m", "l1");
    expect(() => desktop(t, "todos:fromMessage", { conv: "c" })).toThrow(
      "todos:fromMessage: invalid messageId",
    );
  });

  it("todos:shareTargets passes the point id", async () => {
    const shareTargets = vi.fn(() => ({ convs: [] }));
    const t = table({ shareTargets });
    expect(await desktop(t, "todos:shareTargets", { pointId: "p1" })).toEqual({ convs: [] });
    expect(shareTargets).toHaveBeenCalledWith("p1");
    expect(() => desktop(t, "todos:shareTargets", { pointId: "" })).toThrow(
      "todos:shareTargets: invalid pointId",
    );
  });

  it("maps TaskShareError, TaskCapError and TodoInputError to a refusal with a reason", async () => {
    const t = table({
      share: vi.fn(async () => {
        throw new TaskShareError("unreachable");
      }),
      assign: vi.fn(async () => {
        throw new TaskCapError("tooLarge");
      }),
      unshare: vi.fn(() => {
        throw new TodoInputError("shared todos are not available");
      }),
    });
    const err = await (desktop(t, "todos:share", share) as Promise<unknown>).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ message: "todos:share: unreachable", reason: "unreachable" });
    const cap = await (
      desktop(t, "todos:assign", { pointId: "p", assignee: "b" }) as Promise<unknown>
    ).catch((e: unknown) => e);
    expect(cap).toMatchObject({ message: "todos:assign: tooLarge", reason: "tooLarge" });
    await expect(desktop(t, "todos:unshare", { pointId: "p" })).rejects.toThrow(
      "todos:unshare: shared todos are not available",
    );
  });

  it("chat:taskThreads filters, limits (default 100, max 500) and validates", async () => {
    const views = Array.from({ length: 600 }, (_, i) => ({ taskId: `t${i}` }));
    const list = vi.fn(() => views);
    const base = fakeDeps();
    const t = createDispatchTable(fakeDeps({ todos: base.todos, peopleTasks: { list } as never }));
    expect(await desktop(t, "chat:taskThreads", {})).toHaveLength(100);
    expect(list).toHaveBeenLastCalledWith(undefined);
    expect(await desktop(t, "chat:taskThreads", { filter: "me", limit: 9999 })).toHaveLength(500);
    expect(list).toHaveBeenLastCalledWith("me");
    expect(await call(t, "chat:taskThreads", REMOTE_ORIGIN, { limit: 3 })).toHaveLength(3);
    await expect(desktop(t, "chat:taskThreads", { filter: "all" })).rejects.toThrow("filter");
    await expect(desktop(t, "chat:taskThreads", { limit: 0 })).rejects.toThrow("limit");
  });
});

describe("todos:sync", () => {
  const batch = { log: "log1", events: [{ v: 1 }] };

  it("passes the signed-in device, never one from the batch", async () => {
    const sync = vi.fn(async () => ({ lastSeq: 0, refused: [] }));
    const t = table({ sync });
    await call(t, "todos:sync", REMOTE_ORIGIN, { ...batch, device: "other" });
    expect(sync).toHaveBeenCalledWith({ id: "d1", name: "Phone" }, batch);
  });

  it("refuses the laptop's own window", () => {
    const sync = vi.fn();
    expect(() => desktop(table({ sync }), "todos:sync", batch)).toThrow(
      "todos:sync: only from a paired phone",
    );
    expect(sync).not.toHaveBeenCalled();
  });

  it("rejects a bad or oversized batch", () => {
    const sync = vi.fn();
    const t = table({ sync });
    for (const bad of [undefined, [], { log: "l" }, { log: 3, events: [] }]) {
      expect(() => call(t, "todos:sync", REMOTE_ORIGIN, bad)).toThrow("todos:sync: invalid batch");
    }
    const many = { log: "l", events: Array.from({ length: 501 }, () => ({})) };
    expect(() => call(t, "todos:sync", REMOTE_ORIGIN, many)).toThrow("todos:sync: batch too large");
    // Counted in bytes: each of these characters takes three.
    const heavy = { log: "l", events: ["\u20ac".repeat(200_000)] };
    expect(() => call(t, "todos:sync", REMOTE_ORIGIN, heavy)).toThrow(
      "todos:sync: batch too large",
    );
    expect(sync).not.toHaveBeenCalled();
  });
});
