import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientState, RpcResult } from "./rpc-client";
import type { RpcClient } from "./rpc-client";

const files = new Map<string, string>();
vi.mock("./todos-cache-file", () => ({
  todosCacheFor: (id: string) => ({
    async read() {
      return files.get(id);
    },
    async write(text: string) {
      files.set(id, text);
    },
    async remove() {
      files.delete(id);
    },
  }),
}));

import {
  clearTodosCache,
  createAppTodosStore,
  dropSharedTodos,
  hasCachedTodos,
  setSharedTodosOfflineForTests,
  setTodosDeviceReader,
  sharedTodosOffline,
  startTodosSync,
} from "./todos-shared";
import { parseTodoSnapshot } from "./todos-store";

const ok = (value: unknown): RpcResult => ({ ok: true, value });
const point = (id: string, status = "todo") => ({
  id,
  listId: "l1",
  title: `P ${id}`,
  priority: 2,
  status,
  createdAt: 1,
  updatedAt: 2,
  tags: [],
});
const snap = (ids: string[]) => ({
  lists: [],
  archivedLists: [],
  points: ids.map((id) => point(id)),
  today: { overdue: [], today: ids.map((id) => point(id)), doing: [], blocked: [], stale: [] },
  upcoming: [],
  counts: { openToday: ids.length, overdue: 0 },
  tags: [],
});

function client(state: ClientState, handler: (c: string, a: unknown[]) => RpcResult) {
  let current = state;
  const calls: [string, unknown[]][] = [];
  const fake = {
    state: () => current,
    onState: () => () => undefined,
    onPush: () => () => undefined,
    subscribe: () => ({ ok: true, value: undefined }) as RpcResult<void>,
    unsubscribe: () => undefined,
    call: async (c: string, a: unknown[]) => {
      calls.push([c, a]);
      return handler(c, a);
    },
  };
  return { fake: fake as unknown as RpcClient, calls, set: (s: ClientState) => (current = s) };
}

const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

beforeEach(() => {
  files.clear();
  setSharedTodosOfflineForTests("A", undefined);
  setSharedTodosOfflineForTests("B", undefined);
});

describe("todos per machine", () => {
  it("queue of machine A is never replayed to machine B", async () => {
    const a = client("closed", () => ok({}));
    const storeA = createAppTodosStore(a.fake, "A");
    await storeA.quickAdd("Call lawyer");
    expect(sharedTodosOffline("A").queue()).toHaveLength(1);
    const b = client("open", (c) => (c === "todos:snapshot" ? ok(snap(["b1"])) : ok({})));
    createAppTodosStore(b.fake, "B");
    await settle();
    expect(b.calls.filter(([c]) => c !== "todos:snapshot")).toEqual([]);
    expect(sharedTodosOffline("A").queue()).toHaveLength(1);
  });

  it("forgetting A keeps B's cache and queue", async () => {
    const a = client("closed", () => ok({}));
    const b = client("closed", () => ok({}));
    await createAppTodosStore(a.fake, "A").quickAdd("a task");
    await createAppTodosStore(b.fake, "B").quickAdd("b task");
    await clearTodosCache("A");
    expect(files.has("A")).toBe(false);
    expect(sharedTodosOffline("A").queue()).toHaveLength(0);
    expect(sharedTodosOffline("B").queue()).toHaveLength(1);
  });

  it("B's snapshot never overwrites A's cache", async () => {
    const a = client("open", () => ok(snap(["a1"])));
    const storeA = createAppTodosStore(a.fake, "A");
    await storeA.load();
    const b = client("open", () => ok(snap(["b1"])));
    await createAppTodosStore(b.fake, "B").load();
    expect(
      sharedTodosOffline("A")
        .snapshot()
        ?.points.map((p) => p.id),
    ).toEqual(["a1"]);
    expect(
      sharedTodosOffline("B")
        .snapshot()
        ?.points.map((p) => p.id),
    ).toEqual(["b1"]);
  });

  it("ignores a file stamped for another machine", async () => {
    const a = client("open", () => ok(snap(["a1"])));
    await createAppTodosStore(a.fake, "A").load();
    await sharedTodosOffline("A").flush();
    files.set("B", files.get("A") as string);
    const offline = sharedTodosOffline("B");
    await offline.ready();
    expect(offline.snapshot()).toBeUndefined();
  });

  it("an optimistic change in one store reaches another store of the same machine", async () => {
    const c = client("open", () => ok(snap(["a1"])));
    const one = createAppTodosStore(c.fake, "A");
    const two = createAppTodosStore(c.fake, "A");
    await one.load();
    await two.load();
    two.subscribe(() => undefined);
    c.set("closed");
    await one.setDone("a1", true);
    expect(two.state.snapshot?.points[0]?.status).toBe("done");
    expect(two.state.snapshot?.today.today[0]?.status).toBe("done");
  });
});

describe("hasCachedTodos", () => {
  it("is true only when that machine cache holds a snapshot", async () => {
    expect(await hasCachedTodos("m-empty")).toBe(false);
    sharedTodosOffline("m-full").putSnapshot(parseTodoSnapshot(snap(["a1"]))!);
    expect(await hasCachedTodos("m-full")).toBe(true);
    expect(await hasCachedTodos("m-other")).toBe(false);
  });
});

describe("todos background sync", () => {
  function liveClient(initial: ClientState) {
    let current = initial;
    const handlers = new Set<(s: ClientState) => void>();
    const calls: [string, unknown[]][] = [];
    const fake = {
      state: () => current,
      onState: (h: (s: ClientState) => void) => {
        handlers.add(h);
        return () => handlers.delete(h);
      },
      call: async (c: string, a: unknown[]) => {
        calls.push([c, a]);
        return ok({ id: "real" });
      },
    } as unknown as RpcClient;
    return {
      fake,
      calls,
      set(next: ClientState) {
        current = next;
        for (const h of [...handlers]) h(next);
      },
    };
  }

  it("replays on open with no todos screen mounted", async () => {
    const c = liveClient("closed");
    await createAppTodosStore(c.fake, "A").quickAdd("Offline add");
    const stop = startTodosSync(c.fake, "A");
    await settle();
    expect(c.calls).toEqual([]);
    c.set("locked");
    await settle();
    expect(c.calls).toEqual([]);
    c.set("open");
    await settle();
    expect(c.calls).toEqual([["todos:quickAdd", ["Offline add"]]]);
    expect(sharedTodosOffline("A").queue()).toHaveLength(0);
    stop();
  });

  it("replays at start when already open, and only its own machine's queue", async () => {
    const closed = liveClient("closed");
    await createAppTodosStore(closed.fake, "A").quickAdd("for A");
    const b = liveClient("open");
    startTodosSync(b.fake, "B");
    await settle();
    expect(b.calls).toEqual([]);
    const a = liveClient("open");
    startTodosSync(a.fake, "A");
    await settle();
    expect(a.calls).toEqual([["todos:quickAdd", ["for A"]]]);
  });
});

describe("contact while connected", () => {
  const answering = (state: ClientState) => {
    const c = client(state, () => ok({ lastSeq: 0, refused: [] }));
    const handlers = new Set<Parameters<RpcClient["onState"]>[0]>();
    c.fake.onState = (h) => {
      handlers.add(h);
      return () => handlers.delete(h);
    };
    return {
      ...c,
      to(next: ClientState) {
        c.set(next);
        for (const h of [...handlers]) h(next, {});
      },
    };
  };

  it("is made on each open connection and every ten minutes after", async () => {
    vi.useFakeTimers();
    setTodosDeviceReader(async () => "dev1");
    try {
      const c = answering("closed");
      const stop = startTodosSync(c.fake, "A");
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(c.calls).toHaveLength(0);
      c.to("open");
      await vi.advanceTimersByTimeAsync(0);
      expect(c.calls.map(([channel]) => channel)).toEqual(["todos:sync"]);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(c.calls).toHaveLength(2);
      c.to("closed");
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(c.calls).toHaveLength(2);
      c.to("open");
      await vi.advanceTimersByTimeAsync(0);
      expect(c.calls).toHaveLength(3);
      stop();
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(c.calls).toHaveLength(3);
    } finally {
      setTodosDeviceReader(undefined);
      vi.useRealTimers();
    }
  });
});

describe("dropSharedTodos", () => {
  it("lets go of the queue in memory and leaves the file", async () => {
    const a = client("closed", () => ok({}));
    await createAppTodosStore(a.fake, "A").quickAdd("a task");
    const stored = files.get("A");
    await dropSharedTodos("A");
    expect(files.get("A")).toBe(stored);
    expect(sharedTodosOffline("A").queue()).toHaveLength(0);
  });
});

describe("the app's queue", () => {
  it("goes over todos:sync under the paired device id of its machine", async () => {
    setTodosDeviceReader(async (id) => `dev-${id}`);
    await sharedTodosOffline("A").enqueue({ kind: "quickAdd", text: "x" });
    const c = client("open", (_channel, args) => {
      const { events } = args[0] as { events: { seq: number }[] };
      return ok({ lastSeq: events.at(-1)?.seq ?? 0, refused: [] });
    });
    startTodosSync(c.fake, "A");
    await settle();
    setTodosDeviceReader(undefined);
    expect(c.calls.map(([channel]) => channel)).toEqual(["todos:sync", "todos:sync"]);
    expect(c.calls[1]?.[1]).toMatchObject([{ events: [{ device: "dev-A", seq: 1 }] }]);
    expect(sharedTodosOffline("A").queue()).toHaveLength(0);
  });
});
