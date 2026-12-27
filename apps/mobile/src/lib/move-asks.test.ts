import { describe, expect, it } from "vitest";
import { LATER_MS, NEXT_MS, createAskCarrier } from "./move-asks";
import type { RpcResult } from "./rpc-client";
import type { QueuedMove } from "./transfer-queue";

const DAY = 24 * 3_600_000;

function world(asked: () => RpcResult) {
  let now = 100 * DAY;
  let looks = 0;
  let running = true;
  const added: QueuedMove[] = [];
  const carrier = createAskCarrier({
    laptops: async () => [{ id: "l1", name: "Laptop" }],
    running: () => running,
    release: () => {},
    now: () => now,
    add: async (jobs) => {
      added.push(...jobs);
    },
    sides: () => ({
      sleep: async () => {},
      core: async () => ({
        async call(channel: string): Promise<RpcResult> {
          if (channel === "move:asked") {
            looks += 1;
            return asked();
          }
          const chats = [
            { sessionId: "new", updatedAt: now - DAY },
            { sessionId: "old", updatedAt: now - 30 * DAY },
          ];
          return { ok: true, value: { ok: true, exists: true, chats } };
        },
      }),
    }),
  });
  return {
    carrier,
    added,
    looks: () => looks,
    pass: (ms: number) => {
      now += ms;
    },
    stop: () => {
      running = false;
    },
  };
}

const asks = (...list: object[]): RpcResult => ({ ok: true, value: { ok: true, asks: list } });

describe("moves asked for at the laptop", () => {
  it("go into the queue, with the chats chosen there or the recent ones", async () => {
    const w = world(() =>
      asks(
        { id: "a", project: "shop", to: "phone", chats: ["c1"] },
        { id: "b", project: "site", to: "laptop", beside: true },
        { id: "c", project: "bad", to: "elsewhere" },
      ),
    );
    await w.carrier.look();
    expect(w.added).toEqual([
      expect.objectContaining({ project: "shop", from: "laptop", chats: ["c1"], asked: "a" }),
      expect.objectContaining({ project: "site", from: "phone", chats: ["new"], beside: true }),
    ]);
  });

  it("asks a laptop that answers often, and one that does not seldom", async () => {
    let up = true;
    const w = world(() => (up ? asks() : { ok: false, error: { kind: "offline" } }));
    await w.carrier.tick();
    await w.carrier.tick();
    expect(w.looks()).toBe(1);
    w.pass(NEXT_MS);
    up = false;
    await w.carrier.tick();
    w.pass(NEXT_MS);
    await w.carrier.tick();
    expect(w.looks()).toBe(2);
    w.pass(LATER_MS);
    await w.carrier.tick();
    expect(w.looks()).toBe(3);
    w.stop();
    await w.carrier.look();
    expect(w.looks()).toBe(3);
  });
});
