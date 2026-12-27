import { describe, expect, it } from "vitest";
import type { PeopleState } from "./people-sync";
import { createPeopleWatch } from "./people-watch";

const TICK = 10_000;
const waiting: PeopleState = {
  held: true,
  active: true,
  laptop: "offline",
  waiting: 0,
  relayLocal: false,
  source: "laptop-a",
  returning: true,
};

function world() {
  let time = 0;
  const w = { state: waiting as PeopleState, busy: false, reachable: false, glances: 0, syncs: 0 };
  const held: (() => void)[] = [];
  let hold = false;
  const watch = createPeopleWatch({
    running: () => true,
    busy: () => w.busy,
    now: () => time,
    people: {
      get: () => ({ state: w.state }),
      async glance() {
        w.glances += 1;
        return true;
      },
      async sync() {
        w.syncs += 1;
        if (hold) await new Promise<void>((resolve) => held.push(() => resolve()));
        return w.reachable;
      },
    },
  });
  return {
    w,
    watch,
    holdSyncs: () => {
      hold = true;
    },
    letGo: () => held.shift()?.(),
    async ticks(n: number) {
      for (let i = 0; i < n; i += 1) {
        time += TICK;
        void watch.tick();
        await new Promise<void>((resolve) => setImmediate(() => resolve()));
      }
    },
  };
}

describe("watching for a laptop that is back", () => {
  it("never queues a second sync behind one that is running", async () => {
    const t = world();
    t.holdSyncs();
    await t.ticks(60);
    expect(t.w).toMatchObject({ glances: 1, syncs: 1 });
    t.letGo();
  });

  it("stays out of the way of anything else that is running", async () => {
    const t = world();
    t.w.busy = true;
    await t.ticks(5);
    expect(t.w).toMatchObject({ glances: 0, syncs: 0 });
  });

  it("tries an unreachable laptop less and less, and still listens to this phone", async () => {
    const t = world();
    await t.ticks(60);
    expect(t.w.glances).toBe(60);
    expect(t.w.syncs).toBeLessThanOrEqual(6);
    expect(t.w.syncs).toBeGreaterThan(2);
  });

  it("tries again at once after a reset", async () => {
    const t = world();
    await t.ticks(20);
    const before = t.w.syncs;
    t.watch.reset();
    await t.ticks(1);
    expect(t.w.syncs).toBe(before + 1);
  });

  it("starts over once the laptop has been served", async () => {
    const t = world();
    await t.ticks(20);
    t.w.state = { ...waiting, returning: false };
    await t.ticks(1);
    t.w.state = waiting;
    const before = t.w.syncs;
    await t.ticks(1);
    expect(t.w.syncs).toBe(before + 1);
  });
});
