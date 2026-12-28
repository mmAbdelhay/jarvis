import {
  MAX_SYNC_BATCH,
  MAX_SYNC_BATCH_BYTES,
  planSyncBatch,
  type SyncBatch,
  type SyncEvent,
  type SyncRefusal,
} from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import type { RpcResult } from "./rpc-client";
import { type CacheFile, createTodosOffline, tempIdFor } from "./todos-offline";
import { parseTodoSnapshot } from "./todos-store";

function memoryFile(initial?: string) {
  const file = {
    text: initial,
    failWrites: false,
    async read() {
      return file.text;
    },
    async write(text: string) {
      if (file.failWrites) throw new Error("full");
      file.text = text;
    },
  };
  return file satisfies CacheFile;
}

const ok = (value: unknown): RpcResult => ({ ok: true, value });
const lost: RpcResult = { ok: false, error: { kind: "timeout" } };
const unknownChannel: RpcResult = {
  ok: false,
  error: { kind: "remote", code: "unknown-channel", text: "no", language: "en" },
};

/** The laptop's side of todos:sync, over the real planner. */
function laptop() {
  const positions = new Map<string, number>();
  const ids = new Map<string, string>();
  const refusals = new Map<string, SyncRefusal>();
  const points = new Map<string, { listId: string; title: string }>([
    ["a", { listId: "l1", title: "A" }],
  ]);
  const lists = ["l1", "l2", "l3"];
  const applied: SyncEvent[] = [];
  const batches: SyncBatch[] = [];
  const calls: string[] = [];
  const state = {
    device: "dev1",
    old: false,
    /** Applies the batch, then the answer is lost. */
    loseAnswers: 0,
    quickAddList: "l1",
  };
  let n = 0;

  function run(e: SyncEvent): SyncRefusal["reason"] | undefined {
    const real = (id: string) => (id.startsWith("local:") ? ids.get(`${e.device}/${id}`) : id);
    const found = (id: string) => {
      const r = real(id);
      return r !== undefined && points.has(r) ? r : undefined;
    };
    const make = (listId: string, title: string, opId: string) => {
      const id = `p${++n}`;
      points.set(id, { listId, title });
      ids.set(`${e.device}/local:${opId}`, id);
    };
    switch (e.kind) {
      case "todo.quickAdd":
        if (e.body.text === "refuse me") return "rejected";
        make(e.body.listId ?? state.quickAddList, e.body.text, e.body.opId);
        return;
      case "todo.addSubtask": {
        const parent = found(e.body.parentId);
        if (parent === undefined) return "not-found";
        if (!lists.includes(e.body.listId)) return "not-found";
        if (points.get(parent)?.listId !== e.body.listId) return "rejected";
        make(e.body.listId, e.body.title, e.body.opId);
        return;
      }
      case "todo.setStatus":
        return found(e.body.id) === undefined ? "not-found" : undefined;
      case "todo.comment":
        return found(e.body.pointId) === undefined ? "not-found" : undefined;
    }
  }

  async function call(channel: string, args: unknown[]): Promise<RpcResult> {
    calls.push(channel);
    if (channel === "todos:snapshot") {
      return ok({
        lists: lists.map((id, i) => ({
          id,
          name: id,
          kind: "custom",
          archived: false,
          order: i,
          createdAt: 1,
        })),
        points: [],
      });
    }
    if (channel !== "todos:sync") return ok({ id: `old${++n}` });
    if (state.old) return unknownChannel;
    const batch = JSON.parse(JSON.stringify(args[0])) as SyncBatch;
    batches.push(batch);
    const key = `${state.device}/${batch.log}`;
    const plan = planSyncBatch(
      { device: state.device, lastSeq: positions.get(key) ?? 0 },
      batch.events,
    );
    const seqs = [...plan.repeats];
    for (const step of plan.steps) {
      const seq = step.type === "apply" ? step.event.seq : step.seq;
      seqs.push(seq);
      const reason = step.type === "apply" ? run(step.event) : step.reason;
      if (step.type === "apply" && reason === undefined) applied.push(step.event);
      if (reason !== undefined) refusals.set(`${key}/${seq}`, { seq, reason });
      positions.set(key, seq);
    }
    if (state.loseAnswers > 0 && batch.events.length > 0) {
      state.loseAnswers--;
      return lost;
    }
    return ok({
      lastSeq: positions.get(key) ?? 0,
      refused: seqs.flatMap((s) => refusals.get(`${key}/${s}`) ?? []),
      ...(plan.stop?.reason === "gap" ? { missingSeq: plan.stop.missingSeq } : {}),
      ...(plan.stop?.reason === "malformed" ? { malformed: true } : {}),
    });
  }

  return {
    call,
    state,
    positions,
    points,
    applied,
    batches,
    calls,
    forget: () => positions.clear(),
    sent: () => batches.filter((b) => b.events.length > 0),
    titles: () => [...points.values()].map((p) => p.title),
  };
}

const device = { id: "dev1" };
let logs = 0;

function phone(file = memoryFile()) {
  let n = 0;
  return createTodosOffline(file, {
    newId: () => `op${++n}-${logs}`,
    newLogId: () => `log${++logs}`,
    now: () => 1_000,
    deviceId: async () => device.id,
  });
}

const stored = (file: { text: string | undefined }) => JSON.parse(file.text ?? "{}");

describe("sync over todos:sync", () => {
  it("sends one stamped event per action, in order, and removes them on lastSeq", async () => {
    device.id = "dev1";
    const host = laptop();
    const offline = phone();
    const a = await offline.enqueue({ kind: "quickAdd", text: "new" });
    await offline.enqueue({ kind: "setStatus", id: tempIdFor(a.opId), status: "done" });
    await offline.enqueue({ kind: "comment", pointId: "a", text: "hi" });
    const result = await offline.replay(host.call);
    expect(result).toEqual({ sent: 3, dropped: 0 });
    const events = host.sent().flatMap((b) => b.events);
    expect(events.map((e) => [e.seq, e.counter, e.at, e.kind, e.device])).toEqual([
      [1, 0, 1000, "todo.quickAdd", "dev1"],
      [2, 1, 1000, "todo.setStatus", "dev1"],
      [3, 2, 1000, "todo.comment", "dev1"],
    ]);
    expect(offline.queue()).toHaveLength(0);
    expect(offline.status().lastSyncAt).toBe(1000);
    expect(host.calls).not.toContain("todos:quickAdd");
  });

  it("saves the seq before sending and resends the same after a lost answer", async () => {
    device.id = "dev1";
    const host = laptop();
    const file = memoryFile();
    const offline = phone(file);
    await offline.enqueue({ kind: "quickAdd", text: "once" });
    host.state.loseAnswers = 1;
    let savedAtSend: unknown;
    await offline.replay((c, args) => {
      if ((args[0] as SyncBatch | undefined)?.events.length)
        savedAtSend = stored(file).queue[0].seq;
      return host.call(c, args);
    });
    expect(savedAtSend).toBe(1);
    expect(offline.queue()).toHaveLength(1);
    const again = phone(file);
    await again.replay(host.call);
    const [first, second] = host.sent();
    expect(second).toEqual(first);
    expect(again.queue()).toHaveLength(0);
    expect(host.titles().filter((t) => t === "once")).toHaveLength(1);
  });

  it("does not send what it could not save", async () => {
    device.id = "dev1";
    const host = laptop();
    const file = memoryFile();
    const offline = phone(file);
    await offline.enqueue({ kind: "quickAdd", text: "x" });
    file.failWrites = true;
    await offline.replay(host.call);
    expect(host.sent()).toHaveLength(0);
    expect(offline.queue()).toHaveLength(1);
  });

  it("splits by count and by bytes", async () => {
    device.id = "dev1";
    const host = laptop();
    const offline = phone();
    for (let i = 0; i < MAX_SYNC_BATCH + 1; i++) {
      await offline.enqueue({ kind: "setStatus", id: "a", status: "done" });
    }
    await offline.replay(host.call);
    expect(host.sent().map((b) => b.events.length)).toEqual([MAX_SYNC_BATCH, 1]);

    const big = laptop();
    const second = phone();
    for (let i = 0; i < 40; i++) {
      await second.enqueue({ kind: "comment", pointId: "a", text: "م".repeat(10_000) });
    }
    await second.replay(big.call);
    expect(big.sent().length).toBeGreaterThan(1);
    for (const b of big.sent()) {
      expect(new TextEncoder().encode(JSON.stringify(b)).length).toBeLessThanOrEqual(
        MAX_SYNC_BATCH_BYTES,
      );
    }
    expect(second.queue()).toHaveLength(0);
  });

  it("runs one batch at a time", async () => {
    device.id = "dev1";
    const host = laptop();
    const offline = phone();
    await offline.enqueue({ kind: "quickAdd", text: "x" });
    await Promise.all([offline.replay(host.call), offline.replay(host.call)]);
    expect(host.sent()).toHaveLength(1);
  });

  it("lists refusals until dismissed, and keeps them across a restart", async () => {
    device.id = "dev1";
    const host = laptop();
    const file = memoryFile();
    const offline = phone(file);
    await offline.enqueue({ kind: "comment", pointId: "gone", text: "lost words" });
    await offline.enqueue({ kind: "quickAdd", text: "fine" });
    expect(await offline.replay(host.call)).toEqual({ sent: 1, dropped: 1 });
    expect(offline.notice()).toEqual({ code: "syncDropped", count: 1 });
    const again = phone(file);
    await again.ready();
    const [item] = again.status().refused;
    expect(item).toMatchObject({ kind: "comment", text: "lost words", reason: "not-found" });
    again.dismiss(item!.id);
    await again.flush();
    expect(again.status().refused).toEqual([]);
    expect(stored(file).refused).toEqual([]);
  });

  it("finds the real list of a sub-task under a waiting point", async () => {
    device.id = "dev1";
    const host = laptop();
    host.state.quickAddList = "l3"; // not what the phone would guess
    const offline = phone();
    const parent = await offline.enqueue({ kind: "quickAdd", text: "parent" });
    const child = await offline.enqueue({
      kind: "addSubtask",
      parentId: tempIdFor(parent.opId),
      listId: "",
      title: "child",
    });
    await offline.enqueue({ kind: "setStatus", id: tempIdFor(child.opId), status: "done" });
    expect(await offline.replay(host.call)).toEqual({ sent: 3, dropped: 0 });
    expect(host.applied.map((e) => e.kind)).toEqual([
      "todo.quickAdd",
      "todo.addSubtask",
      "todo.setStatus",
    ]);
    expect(offline.status().refused).toEqual([]);
    expect(host.titles().filter((t) => t === "child")).toHaveLength(1);
  });

  it("starts a new log when the laptop lost its data", async () => {
    device.id = "dev1";
    const host = laptop();
    const offline = phone();
    await offline.enqueue({ kind: "quickAdd", text: "1" });
    await offline.replay(host.call);
    host.forget();
    await offline.enqueue({ kind: "quickAdd", text: "2" });
    await offline.replay(host.call);
    const [a, b] = host.sent();
    expect(b!.log).not.toBe(a!.log);
    expect(b!.events[0]!.seq).toBe(1);
    expect(offline.queue()).toHaveLength(0);
    expect(offline.status().refused).toEqual([]);
  });

  it("starts a new log when its own file was restored to an older one", async () => {
    device.id = "dev1";
    const host = laptop();
    const file = memoryFile();
    const offline = phone(file);
    await offline.enqueue({ kind: "quickAdd", text: "1" });
    await offline.replay(host.call);
    const backup = file.text;
    await offline.enqueue({ kind: "quickAdd", text: "2" });
    await offline.replay(host.call);
    const restored = phone(memoryFile(backup));
    await restored.enqueue({ kind: "quickAdd", text: "3" });
    await restored.replay(host.call);
    expect(host.titles()).toContain("3");
    expect(restored.queue()).toHaveLength(0);
    expect(host.sent().at(-1)!.log).not.toBe(host.sent()[0]!.log);
  });

  it("re-stamps under a new log after pairing again and shows a possible duplicate", async () => {
    device.id = "dev1";
    const host = laptop();
    const file = memoryFile();
    const offline = phone(file);
    await offline.enqueue({ kind: "quickAdd", text: "maybe twice" });
    host.state.loseAnswers = 1;
    await offline.replay(host.call);
    await offline.enqueue({ kind: "quickAdd", text: "never sent" });
    device.id = "dev2";
    host.state.device = "dev2";
    const again = phone(file);
    await again.replay(host.call);
    const last = host.sent().at(-1)!;
    expect(last.log).not.toBe(host.sent()[0]!.log);
    expect(last.events.map((e) => [e.seq, e.device])).toEqual([
      [1, "dev2"],
      [2, "dev2"],
    ]);
    expect(host.titles().filter((t) => t === "maybe twice")).toHaveLength(2);
    expect(again.status().refused).toMatchObject([
      { text: "maybe twice", reason: "possible-duplicate" },
    ]);
    expect(again.queue()).toHaveLength(0);
  });
});

describe("a laptop without todos:sync", () => {
  it("is sent to the old way", async () => {
    device.id = "dev1";
    const host = laptop();
    host.state.old = true;
    const offline = phone();
    await offline.enqueue({ kind: "quickAdd", text: "x" });
    await offline.enqueue({ kind: "setStatus", id: "a", status: "done" });
    expect(await offline.replay(host.call)).toEqual({ sent: 2, dropped: 0 });
    expect(host.calls).toEqual(["todos:sync", "todos:quickAdd", "todos:updatePoint"]);
  });

  it("never gets an event whose sync outcome is unknown", async () => {
    device.id = "dev1";
    const host = laptop();
    const file = memoryFile();
    const offline = phone(file);
    await offline.enqueue({ kind: "quickAdd", text: "doubtful" });
    host.state.loseAnswers = 1;
    await offline.replay(host.call);
    host.state.old = true;
    await offline.enqueue({ kind: "quickAdd", text: "later" });
    const again = phone(file);
    await again.replay(host.call);
    expect(host.calls).not.toContain("todos:quickAdd");
    expect(again.queue()).toHaveLength(2);
    expect(again.status()).toMatchObject({ waiting: 2, stuck: "laptop-outdated" });
    host.state.old = false;
    await again.replay(host.call);
    expect(again.queue()).toHaveLength(0);
    expect(again.status().stuck).toBeUndefined();
    expect(host.titles().filter((t) => t === "doubtful")).toHaveLength(1);
  });

  it("an event tried the old way is not sent through sync afterwards", async () => {
    device.id = "dev1";
    const host = laptop();
    host.state.old = true;
    const file = memoryFile();
    const offline = phone(file);
    await offline.enqueue({ kind: "quickAdd", text: "old" });
    await offline.replay(async (c, a) => (c === "todos:sync" ? host.call(c, a) : lost));
    host.state.old = false;
    host.calls.length = 0;
    await offline.enqueue({ kind: "quickAdd", text: "new" });
    await offline.replay(host.call);
    expect(host.calls[0]).toBe("todos:quickAdd");
    expect(host.sent().flatMap((b) => b.events)).toHaveLength(1);
    expect(offline.queue()).toHaveLength(0);
  });
});

describe("the queue already on phones", () => {
  const v1 = JSON.stringify({
    v: 1,
    queue: [
      { opId: "x1", queuedAt: 500, kind: "quickAdd", text: "A" },
      { opId: "x2", queuedAt: 400, kind: "setStatus", id: "local:x1", status: "done" },
    ],
  });

  it("becomes the event log once, with nothing lost or doubled", async () => {
    device.id = "dev1";
    const file = memoryFile(v1);
    const first = phone(file);
    await first.ready();
    await first.flush();
    const second = phone(file);
    await second.ready();
    expect(second.queue().map((q) => q.opId)).toEqual(["x1", "x2"]);
    const host = laptop();
    await second.replay(host.call);
    expect(
      host
        .sent()
        .flatMap((b) => b.events)
        .map((e) => [e.seq, e.body.opId, e.at, e.counter]),
    ).toEqual([
      [1, "x1", 500, 0],
      [2, "x2", 500, 1],
    ]);
    expect(second.queue()).toHaveLength(0);
  });

  it("keeps the offline view", async () => {
    const offline = phone(memoryFile(v1));
    await offline.ready();
    offline.putSnapshot(parseTodoSnapshot({ points: [] })!);
    expect(offline.pending().points).toMatchObject([
      { id: "local:x1", title: "A", status: "done" },
    ]);
  });
});

describe("contact with nothing to send", () => {
  it("sends one empty batch and records the sync", async () => {
    device.id = "dev1";
    const host = laptop();
    const offline = phone();
    expect(await offline.replay(host.call)).toEqual({ sent: 0, dropped: 0 });
    expect(host.batches).toEqual([{ log: expect.any(String), events: [] }]);
    expect(offline.status().lastSyncAt).toBe(1_000);
    expect(host.positions.size).toBe(0);
  });

  it("leaves an older laptop as it was", async () => {
    device.id = "dev1";
    const host = laptop();
    host.state.old = true;
    const offline = phone();
    const result = await offline.replay(host.call);
    expect(result.failed).toBeUndefined();
    expect(offline.status()).toEqual({ waiting: 0, refused: [] });
  });

  it("says when the laptop could not be reached", async () => {
    device.id = "dev1";
    const offline = phone();
    expect((await offline.replay(async () => lost)).failed).toBe(true);
    expect(offline.status().lastSyncAt).toBeUndefined();
  });

  it("says when the phone cannot read its device id", async () => {
    const host = laptop();
    const offline = createTodosOffline(memoryFile(), {
      deviceId: async () => {
        throw new Error("locked");
      },
    });
    expect((await offline.replay(host.call)).failed).toBe(true);
    expect(host.calls).toEqual([]);
  });

  it("sends what was added while the empty batch was on its way, in the same replay", async () => {
    device.id = "dev1";
    const host = laptop();
    const offline = phone();
    let release: () => unknown = () => undefined;
    const held = new Promise<void>((done) => {
      release = done;
    });
    let first = true;
    let running = 0;
    let most = 0;
    const call = async (c: string, a: unknown[]) => {
      most = Math.max(most, ++running);
      if (first) {
        first = false;
        await held;
      }
      const result = await host.call(c, a);
      running--;
      return result;
    };
    const probe = offline.replay(call);
    await offline.enqueue({ kind: "quickAdd", text: "during" });
    const again = offline.replay(call);
    release();
    await Promise.all([probe, again]);
    expect(again).toBeDefined();
    expect(most).toBe(1);
    expect(host.titles()).toContain("during");
    expect(offline.queue()).toHaveLength(0);
  });

  it("adds no empty batch after a replay that reached the laptop", async () => {
    device.id = "dev1";
    const host = laptop();
    const offline = phone();
    await offline.enqueue({ kind: "quickAdd", text: "one" });
    await offline.replay(host.call);
    expect(host.batches.map((b) => b.events.length)).toEqual([0, 1]);
  });
});
