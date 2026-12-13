// The todos:* dispatch handlers: argument checks (plans:addComment's style)
// and routing to the todo service. dispatch.test.ts's `fakeDeps` seeds the
// `todos` fake; each test overrides what it asserts on.
import { describe, expect, it, vi } from "vitest";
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
