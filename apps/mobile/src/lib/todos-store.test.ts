import { describe, expect, it, vi } from "vitest";
import type { RpcResult } from "./rpc-client";
import { createTodosStore } from "./todos-store";

function ok(value: unknown): RpcResult {
  return { ok: true, value };
}

function remote(text: string): RpcResult {
  return { ok: false, error: { kind: "remote", text } } as RpcResult;
}

function fakeClient(handler: (channel: string, args: unknown[]) => RpcResult | Promise<RpcResult>) {
  const pushes = new Map<string, (payload: unknown) => void>();
  return {
    call: vi.fn(async (channel: string, args: unknown[]) => handler(channel, args)),
    onPush: vi.fn((channel: string, h: (payload: unknown) => void) => {
      pushes.set(channel, h);
      return () => pushes.delete(channel);
    }),
    subscribe: vi.fn(() => ({ ok: true, value: undefined }) as RpcResult<void>),
    unsubscribe: vi.fn(),
    push(channel: string, payload: unknown) {
      pushes.get(channel)?.(payload);
    },
  };
}

const point = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  listId: "l1",
  title: `Point ${id}`,
  priority: 2,
  status: "todo",
  createdAt: 1,
  updatedAt: 2,
  tags: ["urgent"],
  ...over,
});

const snapshot = {
  lists: [
    {
      id: "l1",
      name: "Inbox",
      kind: "custom",
      owner: "me",
      archived: false,
      order: 0,
      createdAt: 1,
    },
  ],
  archivedLists: [],
  points: [point("a"), point("b", { parentId: "a", notes: "n", due: "2026-12-10" })],
  today: { overdue: [], today: [point("a")], doing: [], blocked: [], stale: [] },
  upcoming: [],
  counts: { openToday: 1, overdue: 0 },
  tags: [{ tag: "urgent", count: 2 }],
};

const detail = (id: string) => ({
  point: point(id),
  children: [point("b", { parentId: id })],
  comments: [{ id: "c1", pointId: id, author: "me", text: "hi", at: 5 }],
  sessions: [
    { pointId: id, sessionId: "s1", agentId: "ag", linkedAt: 3, state: "running", summary: "x" },
  ],
});

describe("todos store", () => {
  it("loads and parses a snapshot", async () => {
    const client = fakeClient(() => ok(snapshot));
    const store = createTodosStore({ client });
    await store.load();
    expect(client.call).toHaveBeenCalledWith("todos:snapshot", []);
    expect(store.state.snapshot?.points.map((p) => p.id)).toEqual(["a", "b"]);
    expect(store.state.snapshot?.points[1]).toMatchObject({ parentId: "a", notes: "n" });
    expect(store.state.snapshot?.today.today).toHaveLength(1);
    expect(store.state.snapshot?.tags).toEqual([{ tag: "urgent", count: 2 }]);
    expect(store.state.snapshot?.counts).toEqual({ openToday: 1, overdue: 0 });
  });

  it("drops a malformed point and defaults missing tags to []", async () => {
    const bad = { ...point("x"), priority: 9 };
    const noTags = point("y");
    delete (noTags as Record<string, unknown>).tags;
    const client = fakeClient(() => ok({ ...snapshot, points: [bad, point("a"), noTags, 7] }));
    const store = createTodosStore({ client });
    await store.load();
    expect(store.state.snapshot?.points.map((p) => p.id)).toEqual(["a", "y"]);
    expect(store.state.snapshot?.points[1]?.tags).toEqual([]);
  });

  it("an {ok:false} load sets loadFailed and keeps the previous snapshot", async () => {
    let fail = false;
    const client = fakeClient(() => (fail ? remote("boom") : ok(snapshot)));
    const store = createTodosStore({ client });
    await store.load();
    fail = true;
    await store.load();
    expect(store.state.error).toEqual({ code: "loadFailed", detail: "boom" });
    expect(store.state.snapshot?.points).toHaveLength(2);
  });

  it("ignores a stale detail response", async () => {
    const resolvers: Array<(r: RpcResult) => void> = [];
    const client = fakeClient(() => new Promise<RpcResult>((resolve) => resolvers.push(resolve)));
    const store = createTodosStore({ client });
    const first = store.openPoint("a");
    const second = store.openPoint("b");
    resolvers[1]?.(ok(detail("b")));
    await second;
    resolvers[0]?.(ok(detail("a")));
    await first;
    expect(store.state.detail?.point.id).toBe("b");
  });

  it("a detail returning undefined or null sets notFound", async () => {
    const client = fakeClient(() => ok(null));
    const store = createTodosStore({ client });
    await store.openPoint("a");
    expect(store.state.detail).toBeUndefined();
    expect(store.state.error).toEqual({ code: "notFound" });
    const undef = createTodosStore({ client: fakeClient(() => ok(undefined)) });
    await undef.openPoint("a");
    expect(undef.state.error).toEqual({ code: "notFound" });
  });

  it("parses a detail with comments and sessions", async () => {
    const store = createTodosStore({ client: fakeClient(() => ok(detail("a"))) });
    await store.openPoint("a");
    expect(store.state.detail?.comments[0]?.text).toBe("hi");
    expect(store.state.detail?.sessions[0]).toMatchObject({ sessionId: "s1", state: "running" });
    expect(store.state.detail?.children).toHaveLength(1);
  });

  it("a mutate failure returns false and sets its code", async () => {
    const cases: Array<[() => Promise<boolean>, string]> = [];
    const mk = (result: RpcResult) => {
      const store = createTodosStore({ client: fakeClient(() => result) });
      cases.push([() => store.quickAdd("x"), "addFailed"]);
      cases.push([() => store.addSubtask("a", "l1", "x"), "addFailed"]);
      cases.push([() => store.setDone("a", true), "updateFailed"]);
      cases.push([() => store.setStatus("a", "doing"), "updateFailed"]);
      cases.push([() => store.comment("a", "x"), "commentFailed"]);
      return store;
    };
    const stores = [mk(remote("no")), mk(ok({ ok: false, reason: "nope" }))];
    for (const [run, code] of cases) {
      expect(await run()).toBe(false);
      expect(stores.some((s) => s.state.error?.code === code)).toBe(true);
    }
    expect(stores[1]?.state.error?.detail).toBe("nope");
    expect(stores[0]?.state.error?.detail).toBe("no");
  });

  it("sends the dispatch arg shapes and reloads after success", async () => {
    const client = fakeClient((channel) =>
      channel === "todos:snapshot"
        ? ok(snapshot)
        : channel === "todos:detail"
          ? ok(detail("a"))
          : ok({}),
    );
    const store = createTodosStore({ client });
    await store.openPoint("a");
    client.call.mockClear();
    expect(await store.quickAdd("  buy #x  ", "l1")).toBe(true);
    expect(client.call).toHaveBeenCalledWith("todos:quickAdd", ["buy #x", "l1"]);
    expect(client.call).toHaveBeenCalledWith("todos:snapshot", []);
    expect(client.call).toHaveBeenCalledWith("todos:detail", ["a"]);
    await store.quickAdd("solo");
    expect(client.call).toHaveBeenCalledWith("todos:quickAdd", ["solo"]);
    await store.addSubtask("a", "l1", " sub ");
    expect(client.call).toHaveBeenCalledWith("todos:addPoint", [
      { listId: "l1", parentId: "a", title: "sub" },
    ]);
    await store.setDone("a", true);
    expect(client.call).toHaveBeenCalledWith("todos:updatePoint", ["a", { status: "done" }]);
    await store.setDone("a", false);
    expect(client.call).toHaveBeenCalledWith("todos:updatePoint", ["a", { status: "todo" }]);
    await store.setStatus("a", "blocked");
    expect(client.call).toHaveBeenCalledWith("todos:updatePoint", ["a", { status: "blocked" }]);
    await store.comment("a", " note ");
    expect(client.call).toHaveBeenCalledWith("todos:addComment", ["a", "note"]);
  });

  it("does not call for empty text", async () => {
    const client = fakeClient(() => ok({}));
    const store = createTodosStore({ client });
    expect(await store.quickAdd("   ")).toBe(false);
    expect(await store.comment("a", " ")).toBe(false);
    expect(await store.addSubtask("a", "l", "")).toBe(false);
    expect(client.call).not.toHaveBeenCalled();
  });

  it("a push reloads the snapshot and the open detail", async () => {
    const client = fakeClient((channel) =>
      channel === "todos:snapshot" ? ok(snapshot) : ok(detail("a")),
    );
    const store = createTodosStore({ client });
    store.subscribe(() => undefined);
    await store.openPoint("a");
    client.call.mockClear();
    client.push("todos:changed", null);
    await vi.waitFor(() => expect(client.call).toHaveBeenCalledTimes(2));
    expect(client.call).toHaveBeenCalledWith("todos:snapshot", []);
    expect(client.call).toHaveBeenCalledWith("todos:detail", ["a"]);
  });

  it("hooks the push once for several subscribers and unhooks after the last", () => {
    const client = fakeClient(() => ok(snapshot));
    const store = createTodosStore({ client });
    const off1 = store.subscribe(() => undefined);
    const off2 = store.subscribe(() => undefined);
    expect(client.onPush).toHaveBeenCalledTimes(1);
    expect(client.subscribe).toHaveBeenCalledTimes(1);
    expect(client.subscribe).toHaveBeenCalledWith("todos:changed");
    off1();
    expect(client.unsubscribe).not.toHaveBeenCalled();
    off2();
    expect(client.unsubscribe).toHaveBeenCalledWith("todos:changed");
  });

  it("ignores an older snapshot that resolves after a newer one", async () => {
    const resolvers: Array<(r: RpcResult) => void> = [];
    const client = fakeClient(() => new Promise<RpcResult>((resolve) => resolvers.push(resolve)));
    const store = createTodosStore({ client });
    const first = store.load();
    const second = store.load();
    resolvers[1]?.(ok({ ...snapshot, points: [point("new")] }));
    await second;
    resolvers[0]?.(ok({ ...snapshot, points: [point("old")] }));
    await first;
    expect(store.state.snapshot?.points.map((p) => p.id)).toEqual(["new"]);
  });

  it("closePoint clears the detail and a notFound error, and stops detail refetches", async () => {
    const client = fakeClient((channel) =>
      channel === "todos:snapshot" ? ok(snapshot) : ok(detail("a")),
    );
    const store = createTodosStore({ client });
    store.subscribe(() => undefined);
    await store.openPoint("a");
    expect(store.state.detail?.point.id).toBe("a");
    store.state.error = { code: "notFound" };
    store.closePoint();
    expect(store.state.detail).toBeUndefined();
    expect(store.state.error).toBeUndefined();
    client.call.mockClear();
    client.push("todos:changed", null);
    await vi.waitFor(() => expect(client.call).toHaveBeenCalledWith("todos:snapshot", []));
    await store.setDone("a", true);
    expect(client.call).not.toHaveBeenCalledWith("todos:detail", expect.anything());
  });

  it("closePoint drops an in-flight detail response", async () => {
    const resolvers: Array<(r: RpcResult) => void> = [];
    const client = fakeClient(() => new Promise<RpcResult>((resolve) => resolvers.push(resolve)));
    const store = createTodosStore({ client });
    const pending = store.openPoint("a");
    store.closePoint();
    resolvers[0]?.(ok(detail("a")));
    await pending;
    expect(store.state.detail).toBeUndefined();
  });

  it("a failed background load does not replace a mutation error", async () => {
    const store = createTodosStore({
      client: fakeClient((channel) =>
        channel === "todos:quickAdd" ? remote("no") : remote("down"),
      ),
    });
    await store.quickAdd("x");
    expect(store.state.error?.code).toBe("addFailed");
    await store.load();
    expect(store.state.error?.code).toBe("addFailed");
  });

  it("a successful load clears a stale updateFailed", async () => {
    let failUpdate = true;
    const client = fakeClient((channel) => {
      if (channel === "todos:updatePoint" && failUpdate) return remote("no");
      return channel === "todos:snapshot" ? ok(snapshot) : ok({ ok: true });
    });
    const store = createTodosStore({ client });
    await store.setDone("a", true);
    expect(store.state.error?.code).toBe("updateFailed");
    failUpdate = false;
    await store.load();
    expect(store.state.error).toBeUndefined();
  });

  it("clearError clears and notifies", async () => {
    const store = createTodosStore({
      client: fakeClient(() => remote("x")),
    });
    const cb = vi.fn();
    store.subscribe(cb);
    await store.load();
    cb.mockClear();
    store.clearError();
    expect(store.state.error).toBeUndefined();
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
