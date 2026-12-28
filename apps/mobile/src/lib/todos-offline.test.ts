import { describe, expect, it, vi } from "vitest";
import type { RpcResult } from "./rpc-client";
import { createTodosOffline, tempIdFor, type CacheFile } from "./todos-offline";
import { parseTodoSnapshot } from "./todos-store";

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

const ok = (value: unknown): RpcResult => ({ ok: true, value });
const offlineErr: RpcResult = { ok: false, error: { kind: "offline" } };

const point = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  listId: "l1",
  title: `P ${id}`,
  priority: 2,
  status: "todo",
  createdAt: 1,
  updatedAt: 2,
  tags: [],
  ...over,
});

const rawSnapshot = {
  lists: [],
  archivedLists: [],
  points: [point("a"), point("c", { parentId: "a" })],
  today: { overdue: [point("a")], today: [point("a")], doing: [], blocked: [], stale: [] },
  upcoming: [point("a")],
  counts: { openToday: 1, overdue: 1 },
  tags: [],
};

function sequential() {
  let n = 0;
  return () => `op${++n}`;
}

async function seeded(file = memoryFile()) {
  const offline = createTodosOffline(file, { newId: sequential(), now: () => 100 });
  await offline.ready();
  const a = await offline.enqueue({ kind: "quickAdd", text: "A" });
  await offline.enqueue({ kind: "setStatus", id: tempIdFor(a.opId), status: "done" });
  await offline.enqueue({ kind: "comment", pointId: tempIdFor(a.opId), text: "x" });
  return offline;
}

describe("todos offline replay", () => {
  it("replays in order and maps temp ids", async () => {
    const offline = await seeded();
    const call = vi.fn(async (channel: string, _args: unknown[]) =>
      channel === "todos:quickAdd" ? ok({ id: "real" }) : ok({}),
    );
    await offline.replay(call);
    expect(call.mock.calls).toEqual([
      ["todos:quickAdd", ["A"]],
      ["todos:updatePoint", ["real", { status: "done" }]],
      ["todos:addComment", ["real", "x"]],
    ]);
    expect(offline.queue()).toHaveLength(0);
  });

  it("stops at transport failure and keeps the rest", async () => {
    const offline = await seeded();
    const call = vi.fn(async (channel: string, _args: unknown[]) =>
      channel === "todos:quickAdd" ? ok({ id: "real" }) : offlineErr,
    );
    await offline.replay(call);
    expect(call).toHaveBeenCalledTimes(2);
    expect(offline.queue().map((o) => o.kind)).toEqual(["setStatus", "comment"]);
    expect(offline.queue()[0]).toMatchObject({ id: "real" });
  });

  it("drops refused op and its dependants, still sends unrelated ops", async () => {
    const offline = await seeded();
    await offline.enqueue({ kind: "setStatus", id: "other", status: "done" });
    const call = vi.fn(async (channel: string, _args: unknown[]) =>
      channel === "todos:quickAdd" ? ok({ ok: false, reason: "no" }) : ok({}),
    );
    const result = await offline.replay(call);
    expect(call.mock.calls.map((c) => c[0])).toEqual(["todos:quickAdd", "todos:updatePoint"]);
    expect(call.mock.calls[1]?.[1]).toEqual(["other", { status: "done" }]);
    expect(result).toEqual({ sent: 1, dropped: 3 });
    expect(offline.notice()).toEqual({ code: "syncDropped", count: 3 });
    expect(offline.queue()).toHaveLength(0);
  });

  it("runs one replay at a time", async () => {
    const offline = await seeded();
    const call = vi.fn(async (_channel: string, _args: unknown[]) => ok({ id: "real" }));
    const [one, two] = [offline.replay(call), offline.replay(call)];
    expect(await one).toBe(await two);
    expect(call).toHaveBeenCalledTimes(3);
  });

  it("persists the queue and reloads it", async () => {
    const file = memoryFile();
    const offline = await seeded(file);
    await offline.flush();
    const again = createTodosOffline(file);
    await again.ready();
    expect(again.queue()).toHaveLength(3);
  });
});

describe("todos offline cache file", () => {
  it("corrupt cache file is ignored", async () => {
    const offline = createTodosOffline(memoryFile("{bad"));
    await expect(offline.ready()).resolves.toBeUndefined();
    expect(offline.snapshot()).toBeUndefined();
    expect(offline.queue()).toHaveLength(0);
  });

  it("ignores another version", async () => {
    const offline = createTodosOffline(memoryFile(JSON.stringify({ v: 2, queue: [{}] })));
    await offline.ready();
    expect(offline.snapshot()).toBeUndefined();
  });

  it("caps cached details at 50, dropping the oldest", async () => {
    const offline = createTodosOffline(memoryFile());
    await offline.ready();
    for (let i = 0; i < 52; i++) {
      offline.putDetail({
        point: point(`p${i}`) as never,
        children: [],
        comments: [],
        sessions: [],
      });
    }
    expect(offline.detail("p0")).toBeUndefined();
    expect(offline.detail("p1")).toBeUndefined();
    expect(offline.detail("p2")).toBeDefined();
    expect(offline.detail("p51")).toBeDefined();
  });

  it("cache cleared on unpair", async () => {
    const file = memoryFile();
    const offline = await seeded(file);
    offline.putSnapshot(parseTodoSnapshot(rawSnapshot)!);
    await offline.flush();
    await offline.clear();
    expect(offline.snapshot()).toBeUndefined();
    const again = createTodosOffline(file);
    await again.ready();
    expect(again.snapshot()).toBeUndefined();
    expect(again.queue()).toHaveLength(0);
  });

  it("status change applies optimistically to every group", async () => {
    const offline = createTodosOffline(memoryFile());
    await offline.ready();
    offline.putSnapshot(parseTodoSnapshot(rawSnapshot)!);
    offline.putDetail({
      point: point("a") as never,
      children: [point("c", { parentId: "a" }) as never],
      comments: [],
      sessions: [],
    });
    offline.applyStatus("a", "done");
    const s = offline.snapshot()!;
    expect(s.points.find((p) => p.id === "a")?.status).toBe("done");
    expect(s.today.overdue[0]?.status).toBe("done");
    expect(s.today.today[0]?.status).toBe("done");
    expect(s.upcoming[0]?.status).toBe("done");
    expect(s.points.find((p) => p.id === "c")?.status).toBe("todo");
    offline.applyStatus("c", "doing");
    expect(offline.detail("a")?.children[0]?.status).toBe("doing");
    expect(offline.detail("a")?.point.status).toBe("done");
  });
});

describe("shared points offline", () => {
  it("the cache keeps shares across a restart", async () => {
    const file = memoryFile();
    const offline = createTodosOffline(file);
    await offline.ready();
    offline.putSnapshot(
      parseTodoSnapshot({
        ...rawSnapshot,
        shares: {
          a: {
            taskId: "t",
            role: "mirror",
            owner: "gaber",
            state: "active",
            pending: 0,
            conv: "c",
            root: "r",
          },
        },
        sources: { a: { conv: "c", messageId: "m" } },
        self: "me",
      })!,
    );
    await offline.flush();
    const again = createTodosOffline(file);
    await again.ready();
    expect(again.snapshot()?.shares.a?.owner).toBe("gaber");
    expect(again.snapshot()?.sources.a?.messageId).toBe("m");
    expect(again.snapshot()?.self).toBe("me");
  });

  it("offline setStatus on a shared point is queued and replays through todos:updatePoint", async () => {
    const offline = createTodosOffline(memoryFile(), { newId: sequential(), now: () => 100 });
    await offline.ready();
    await offline.enqueue({ kind: "setStatus", id: "a", status: "doing" });
    await offline.enqueue({ kind: "comment", pointId: "a", text: "on it" });
    const call = vi.fn(async (_channel: string, _args: unknown[]) => ok({ ok: true }));
    await offline.replay(call);
    expect(call.mock.calls).toEqual([
      ["todos:updatePoint", ["a", { status: "doing" }]],
      ["todos:addComment", ["a", "on it"]],
    ]);
    expect(offline.queue()).toHaveLength(0);
  });
});

describe("a file that cannot be read right now", () => {
  async function broken() {
    const saved = await seeded();
    const file = memoryFile();
    const first = createTodosOffline(file, { newId: sequential(), now: () => 100 });
    await first.enqueue({ kind: "quickAdd", text: "unsent" });
    await first.flush();
    expect(saved.queue()).toHaveLength(3);
    const state = { fail: true };
    const read = file.read;
    file.read = async () => {
      if (state.fail) throw new Error("unavailable");
      return read();
    };
    return { file, state };
  }

  it("is not overwritten, and its queue is kept ahead of what was added meanwhile", async () => {
    const { file, state } = await broken();
    const stored = file.text;
    const offline = createTodosOffline(file, { newId: () => "later", now: () => 200 });
    await offline.ready();
    await offline.enqueue({ kind: "quickAdd", text: "new" });
    await offline.flush();
    expect(file.text).toBe(stored);
    state.fail = false;
    await offline.ready();
    await offline.flush();
    const titles = offline.pending().points.map((p) => p.title);
    expect(titles).toEqual(["unsent", "new"]);
    expect(file.text).toContain("unsent");
    expect(file.text).toContain("new");
  });

  it("is not replayed around", async () => {
    const { file } = await broken();
    const offline = createTodosOffline(file, { newId: () => "later", now: () => 200 });
    await offline.enqueue({ kind: "quickAdd", text: "new" });
    const call = vi.fn(async () => ok({ id: "r" }));
    await offline.replay(call);
    expect(call).not.toHaveBeenCalled();
    expect(offline.queue()).toHaveLength(1);
  });
});

describe("clear", () => {
  it("removes the file and never writes it again", async () => {
    const file = memoryFile();
    let removed = false;
    const offline = createTodosOffline(
      {
        ...file,
        remove: async () => {
          removed = true;
        },
        write: file.write,
      },
      { newId: sequential(), now: () => 100 },
    );
    await offline.enqueue({ kind: "quickAdd", text: "A" });
    await offline.clear();
    const after = file.text;
    offline.applyStatus("a", "done");
    await offline.enqueue({ kind: "quickAdd", text: "late" });
    await offline.flush();
    expect(removed).toBe(true);
    expect(file.text).toBe(after);
    expect(after).not.toContain("late");
  });
});
