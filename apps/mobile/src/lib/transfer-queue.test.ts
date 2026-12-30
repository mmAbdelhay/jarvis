import { describe, expect, it } from "vitest";
import { FakeKeychain } from "./fake-machines";
import { type TransferJob, type TransferResult, TransferFailed, TransferStopped } from "./transfer";
import { QUEUE_KEY, type QueuedJob, createTransferQueue, jobKey } from "./transfer-queue";

const job = (project: string, from: "laptop" | "phone" = "laptop"): QueuedJob => ({
  kind: "project",
  project,
  from,
  deviceName: "Laptop",
  laptopId: "10.0.0.1_7717",
});
const done: TransferResult = { kind: "project", size: 7, from: "Laptop" };

function world(run?: (job: TransferJob) => Promise<TransferResult>) {
  const secrets = new FakeKeychain();
  const ran: string[] = [];
  let released = 0;
  let waits = 0;
  const queue = createTransferQueue({
    secrets,
    now: () => 99,
    release: () => {
      released += 1;
    },
    log: () => {},
    sleep: async () => {
      waits += 1;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    async run(next, progress) {
      ran.push(next.project);
      progress(3, 7);
      return run === undefined ? done : run(next as TransferJob);
    },
  });
  return { queue, secrets, ran, released: () => released, waits: () => waits };
}

const idle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the queue", () => {
  it("runs one at a time, in order, and notes when each was copied", async () => {
    const w = world();
    await w.queue.load();
    await w.queue.add([job("a"), job("b")]);
    await idle();
    expect(w.ran).toEqual(["a", "b"]);
    const state = w.queue.get();
    expect(state.queued).toEqual([]);
    expect(state.copied["10.0.0.1_7717/a"]).toEqual({ at: 99, size: 7 });
    expect(state.outcomes[jobKey(job("a"))]).toEqual({ ok: true, result: done });
    expect(w.released()).toBeGreaterThan(0);
  });

  it("keeps what was not finished for the next app start", async () => {
    const w = world(() => Promise.reject(new TransferFailed("interrupted")));
    await w.queue.load();
    await w.queue.add([job("a")]);
    await idle();
    expect(w.queue.get()).toMatchObject({ paused: true, running: undefined });
    expect(JSON.parse(w.secrets.values.get(QUEUE_KEY) ?? "{}").queued).toEqual([job("a")]);

    const again = createTransferQueue({
      secrets: w.secrets,
      now: () => 1,
      release: () => {},
      log: () => {},
      sleep: async () => {},
      run: async () => done,
    });
    await again.load();
    expect(again.get().queued).toEqual([job("a")]);
    await again.resume();
    await idle();
    expect(again.get().queued).toEqual([]);
  });

  it("drops a refused one, says why, and goes on to the next", async () => {
    const w = world((next) =>
      next.project === "a"
        ? Promise.reject(new TransferFailed("dirty", "commit first"))
        : Promise.resolve(done),
    );
    await w.queue.load();
    await w.queue.add([job("a"), job("b")]);
    await idle();
    expect(w.ran).toEqual(["a", "b"]);
    expect(w.queue.get().outcomes[jobKey(job("a"))]).toEqual({
      ok: false,
      reason: "dirty",
      text: "commit first",
    });
  });

  it("does not queue the same work twice", async () => {
    const w = world(() => new Promise(() => {}));
    await w.queue.load();
    await w.queue.add([job("a")]);
    await w.queue.add([job("a"), job("a", "phone")]);
    expect(w.queue.get().queued.map((j) => j.from)).toEqual(["laptop", "phone"]);
  });

  it("lets the others go while Claude finishes its step, and tries again", async () => {
    let tries = 0;
    const w = world((next) => {
      if (next.project !== "a") return Promise.resolve(done);
      tries += 1;
      return tries < 3 ? Promise.reject(new TransferFailed("busy")) : Promise.resolve(done);
    });
    const move = { ...job("a"), kind: "move" as const, chats: [] };
    await w.queue.load();
    await w.queue.add([move, job("b")]);
    await Promise.resolve();
    for (let turn = 0; turn < 5; turn += 1) await idle();
    expect(w.ran).toEqual(["a", "b", "a", "a"]);
    expect(w.waits()).toBe(1);
    expect(w.queue.get()).toMatchObject({ queued: [], waitingFor: {} });
    expect(w.queue.get().outcomes[jobKey(move)]).toMatchObject({ ok: true });
  });

  it("drops how the last move ended once one goes the other way", async () => {
    const w = world(() => Promise.resolve(done));
    const here = { ...job("a"), kind: "move" as const, from: "laptop" as const, chats: [] };
    const back = { ...here, from: "phone" as const };
    await w.queue.load();
    await w.queue.add([here]);
    await idle();
    expect(w.queue.get().outcomes[jobKey(here)]).toMatchObject({ ok: true });
    await w.queue.add([back]);
    await idle();
    expect(Object.keys(w.queue.get().outcomes)).toEqual([jobKey(back)]);
  });

  it("stops waiting for Claude when cancelled", async () => {
    const w = world(() => Promise.reject(new TransferFailed("question")));
    const move = { ...job("a"), kind: "move" as const, chats: [] };
    await w.queue.load();
    await w.queue.add([move]);
    await idle();
    expect(w.queue.get().waitingFor).toEqual({ [jobKey(move)]: "question" });
    w.queue.cancel(jobKey(move));
    await idle();
    await idle();
    expect(w.queue.get()).toMatchObject({ queued: [], waitingFor: {}, running: undefined });
  });

  it("forgets a cancelled one", async () => {
    let stop: (error: Error) => void = () => {};
    const w = world(
      () =>
        new Promise((_, reject) => {
          stop = reject;
        }),
    );
    await w.queue.load();
    await w.queue.add([job("a")]);
    await idle();
    expect(w.queue.get().running?.total).toBe(7);
    w.queue.cancel(jobKey(job("a")));
    expect(w.queue.cancelled()).toBe(true);
    stop(new TransferStopped());
    await idle();
    expect(w.queue.get()).toMatchObject({ queued: [], running: undefined, paused: false });
  });
});
