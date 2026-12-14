import { describe, expect, it, vi } from "vitest";
import type { ClientState, RpcResult } from "./rpc-client";
import { createTodosOffline, type CacheFile } from "./todos-offline";
import { createTodosStore } from "./todos-store";

function ok(value: unknown): RpcResult {
  return { ok: true, value };
}

function remote(text: string): RpcResult {
  return { ok: false, error: { kind: "remote", text } } as RpcResult;
}

function fakeClient(handler: (channel: string, args: unknown[]) => RpcResult | Promise<RpcResult>) {
  const pushes = new Map<string, (payload: unknown) => void>();
  const stateHandlers = new Set<(state: ClientState, detail: object) => void>();
  let current: ClientState = "open";
  return {
    state: (): ClientState => current,
    onState: vi.fn((h: (state: ClientState, detail: object) => void) => {
      stateHandlers.add(h);
      return () => stateHandlers.delete(h);
    }),
    setState(next: ClientState) {
      current = next;
      for (const h of [...stateHandlers]) h(next, {});
    },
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

function memoryFile(initial?: string): CacheFile & { text: string | undefined } {
  const file = {
    text: initial,
    async read() {
      return file.text;
    },
    async write(text: string) {
      file.text = text;
    },
  };
  return file;
}

const flushAsync = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

describe("todos store offline", () => {
  it("queues instead of calling while not open", async () => {
    const client = fakeClient(() => ok(snapshot));
    client.setState("closed");
    const offline = createTodosOffline(memoryFile());
    const store = createTodosStore({ client, offline });
    expect(await store.quickAdd("Buy milk")).toBe(true);
    expect(client.call).not.toHaveBeenCalled();
    expect(offline.queue()).toHaveLength(1);
    expect(store.state.pending?.points[0]).toMatchObject({ title: "Buy milk" });
  });

  it("serves cached snapshot when offline", async () => {
    const file = memoryFile();
    const online = fakeClient((channel) =>
      channel === "todos:detail" ? ok(detail("a")) : ok(snapshot),
    );
    const offlineA = createTodosOffline(file);
    const first = createTodosStore({ client: online, offline: offlineA });
    await first.load();
    await first.openPoint("a");
    await offlineA.flush();
    const client = fakeClient(() => ok(snapshot));
    client.setState("closed");
    const store = createTodosStore({ client, offline: createTodosOffline(file) });
    await store.load();
    await store.openPoint("a");
    expect(store.state.snapshot).toEqual(first.state.snapshot);
    expect(store.state.detail?.point.id).toBe("a");
    expect(store.state.offline).toBe(true);
    expect(store.state.error).toBeUndefined();
    expect(client.call).not.toHaveBeenCalled();
  });

  it("keeps loadFailed with no cache and for a never cached detail", async () => {
    const client = fakeClient(() => ok(snapshot));
    client.setState("closed");
    const store = createTodosStore({ client, offline: createTodosOffline(memoryFile()) });
    await store.load();
    expect(store.state.error?.code).toBe("loadFailed");
    await store.openPoint("zzz");
    expect(store.state.detail).toBeUndefined();
    expect(store.state.error?.code).toBe("loadFailed");
  });

  it("keeps today's inline error when a live call fails and queues nothing", async () => {
    const client = fakeClient((channel) =>
      channel === "todos:snapshot"
        ? ok(snapshot)
        : ({ ok: false, error: { kind: "timeout" } } as RpcResult),
    );
    const offline = createTodosOffline(memoryFile());
    const store = createTodosStore({ client, offline });
    expect(await store.quickAdd("x")).toBe(false);
    expect(store.state.error?.code).toBe("addFailed");
    expect(offline.queue()).toHaveLength(0);
  });

  it("replays on the transition to open and reloads", async () => {
    const client = fakeClient((channel) =>
      channel === "todos:quickAdd" ? ok({ id: "real" }) : ok(snapshot),
    );
    client.setState("closed");
    const offline = createTodosOffline(memoryFile());
    const store = createTodosStore({ client, offline });
    store.subscribe(() => undefined);
    await store.quickAdd("Buy milk");
    client.call.mockClear();
    client.setState("open");
    await flushAsync();
    expect(client.call.mock.calls.map((c) => c[0])).toEqual(["todos:quickAdd", "todos:snapshot"]);
    expect(offline.queue()).toHaveLength(0);
    expect(store.state.offline).toBe(false);
  });

  it("applies a status change to the cached view while offline", async () => {
    const client = fakeClient(() => ok(snapshot));
    const offline = createTodosOffline(memoryFile());
    const store = createTodosStore({ client, offline });
    await store.load();
    client.setState("closed");
    await store.setDone("a", true);
    expect(store.state.snapshot?.points.find((p) => p.id === "a")?.status).toBe("done");
    expect(store.state.snapshot?.today.today[0]?.status).toBe("done");
  });
});

const sharedShares = {
  a: {
    taskId: "t1",
    role: "owner",
    owner: "me-login",
    assignee: "gaber",
    state: "active",
    pending: 1,
    conv: "c1",
    root: "r1",
    junk: true,
  },
  bad: { role: "owner" },
};
const sharedSnapshot = {
  ...snapshot,
  shares: sharedShares,
  sources: { b: { conv: "c1", messageId: "m1", more: 1 }, x: { conv: "c1" } },
  self: "me-login",
};

describe("shared todos", () => {
  it("parseTodoSnapshot keeps shares and sources", async () => {
    const client = fakeClient(() => ok(sharedSnapshot));
    const store = createTodosStore({ client });
    await store.load();
    expect(store.state.snapshot?.shares).toEqual({
      a: {
        taskId: "t1",
        role: "owner",
        owner: "me-login",
        assignee: "gaber",
        state: "active",
        pending: 1,
        conv: "c1",
        root: "r1",
      },
    });
    expect(store.state.snapshot?.sources).toEqual({ b: { conv: "c1", messageId: "m1" } });
    expect(store.state.snapshot?.self).toBe("me-login");
  });

  it("an older laptop's snapshot has no shares", async () => {
    const client = fakeClient(() => ok(snapshot));
    const store = createTodosStore({ client });
    await store.load();
    expect(store.state.snapshot?.shares).toEqual({});
    expect(store.state.snapshot?.sources).toEqual({});
    expect(store.state.snapshot?.self).toBeUndefined();
  });

  it("parsePointDetail keeps the thread", async () => {
    const client = fakeClient((channel) =>
      channel === "todos:detail"
        ? ok({
            ...detail("a"),
            thread: [
              { id: "m1", from: "gaber", at: 5, text: "hi", quiet: false },
              { id: "m2", from: "gaber", at: 6, text: "done", quiet: true, extra: 1 },
              { id: "", from: "x", at: 1, text: "bad", quiet: false },
            ],
          })
        : ok(sharedSnapshot),
    );
    const store = createTodosStore({ client });
    await store.openPoint("a");
    expect(store.state.detail?.thread).toEqual([
      { id: "m1", from: "gaber", at: 5, text: "hi", quiet: false },
      { id: "m2", from: "gaber", at: 6, text: "done", quiet: true },
    ]);
  });

  it("share sends the channel's argument and reloads", async () => {
    const client = fakeClient((channel) =>
      channel === "todos:share" ? ok({ taskId: "t9", root: "r9" }) : ok(sharedSnapshot),
    );
    const store = createTodosStore({ client });
    const result = await store.share({ pointId: "a", conv: "c1", owner: "me", assignee: "gaber" });
    expect(result).toEqual({ ok: true, taskId: "t9", root: "r9" });
    expect(client.call).toHaveBeenCalledWith("todos:share", [
      { pointId: "a", conv: "c1", owner: "me", assignee: "gaber" },
    ]);
    expect(client.call.mock.calls.map((c) => c[0])).toContain("todos:snapshot");
  });

  it("assign, makeOwner and unshare go through their channels", async () => {
    const client = fakeClient((channel) =>
      channel.startsWith("todos:s") ? ok(sharedSnapshot) : ok({ ok: true }),
    );
    const store = createTodosStore({ client });
    expect(await store.assign("a", null)).toEqual({ ok: true });
    expect(await store.makeOwner("a", "gaber")).toEqual({ ok: true });
    expect(await store.unshare("a")).toEqual({ ok: true });
    expect(client.call).toHaveBeenCalledWith("todos:assign", [{ pointId: "a", assignee: null }]);
    expect(client.call).toHaveBeenCalledWith("todos:makeOwner", [{ pointId: "a", login: "gaber" }]);
    expect(client.call).toHaveBeenCalledWith("todos:unshare", [{ pointId: "a" }]);
  });

  it("share is refused offline with a notice and sends nothing", async () => {
    const client = fakeClient(() => ok(snapshot));
    client.setState("closed");
    const store = createTodosStore({ client });
    expect(await store.share({ pointId: "a", conv: "c", owner: "me" })).toEqual({
      ok: false,
      reason: "offline",
    });
    expect(await store.assign("a", "x")).toEqual({ ok: false, reason: "offline" });
    expect(await store.makeOwner("a", "x")).toEqual({ ok: false, reason: "offline" });
    expect(await store.unshare("a")).toEqual({ ok: false, reason: "offline" });
    expect(await store.fromMessage("c", "m")).toEqual({ ok: false, reason: "offline" });
    expect(await store.shareTargets("a")).toEqual({ ok: false, reason: "offline" });
    expect(client.call).not.toHaveBeenCalled();
  });

  it("a laptop refusal comes back as its text", async () => {
    const client = fakeClient(() => remote("todos:share: tooLarge"));
    const store = createTodosStore({ client });
    expect(await store.share({ pointId: "a", conv: "c", owner: "me" })).toEqual({
      ok: false,
      reason: "refused",
      text: "todos:share: tooLarge",
    });
  });

  it("a dropped connection mid-call reads as offline", async () => {
    const client = fakeClient(() => ({ ok: false, error: { kind: "timeout" } }) as RpcResult);
    const store = createTodosStore({ client });
    expect(await store.unshare("a")).toEqual({ ok: false, reason: "offline" });
  });

  it("fromMessage returns the new point; shareTargets parses the members", async () => {
    const client = fakeClient((channel) =>
      channel === "todos:fromMessage"
        ? ok(point("n"))
        : channel === "todos:shareTargets"
          ? ok({
              convs: [
                { conv: "c1", title: "Gaber", members: [{ login: "gaber", reachable: true }] },
              ],
            })
          : ok(snapshot),
    );
    const store = createTodosStore({ client });
    const made = await store.fromMessage("c1", "m1");
    expect(made.ok && made.point.id).toBe("n");
    expect(client.call).toHaveBeenCalledWith("todos:fromMessage", [
      { conv: "c1", messageId: "m1" },
    ]);
    const targets = await store.shareTargets("a");
    expect(targets.ok && targets.targets.convs[0]?.members[0]?.login).toBe("gaber");
  });
});
