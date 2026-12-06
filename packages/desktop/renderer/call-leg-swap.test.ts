import { describe, expect, it, vi } from "vitest";
import {
  CROSSFADE_MS,
  crossfade,
  crossfadeVolumes,
  inboundBytes,
  LEG_POLL_MS,
  LEG_TIMEOUT_MS,
  type LegTimers,
  legFlowing,
  watchLeg,
} from "./call-leg-swap.js";

function fakeTimers() {
  let now = 0;
  const ivs = new Map<number, { fn: () => void; ms: number; next: number }>();
  const tos = new Map<number, { fn: () => void; at: number }>();
  let id = 0;
  const timers: LegTimers = {
    setInterval: (fn, ms) => {
      ivs.set(++id, { fn, ms, next: now + ms });
      return id;
    },
    clearInterval: (i) => void ivs.delete(i as number),
    setTimeout: (fn, ms) => {
      tos.set(++id, { fn, at: now + ms });
      return id;
    },
    clearTimeout: (i) => void tos.delete(i as number),
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    while (now < end) {
      now = Math.min(end, now + 10);
      for (const [k, t] of [...tos])
        if (t.at <= now) {
          tos.delete(k);
          t.fn();
        }
      for (const v of [...ivs.values()])
        while (v.next <= now) {
          v.next += v.ms;
          v.fn();
          await Promise.resolve();
          await Promise.resolve();
        }
    }
  };
  return { timers, advance };
}

describe("switching rule", () => {
  it("needs bytes to grow past the first sample, or an unmute", () => {
    expect(legFlowing(undefined, 500, false)).toBe(false);
    expect(legFlowing(0, 0, false)).toBe(false);
    expect(legFlowing(100, 100, false)).toBe(false);
    expect(legFlowing(100, 101, false)).toBe(true);
    expect(legFlowing(undefined, 0, true)).toBe(true);
  });

  it("sums inbound-rtp bytes only", () => {
    expect(
      inboundBytes([
        { type: "inbound-rtp", bytesReceived: 10 },
        { type: "inbound-rtp", bytesReceived: 5 },
        { type: "outbound-rtp", bytesSent: 999 },
        { type: "inbound-rtp" },
      ]),
    ).toBe(15);
  });
});

describe("watchLeg", () => {
  it("fires onFlowing once bytes grow, and never the timeout", async () => {
    const t = fakeTimers();
    let bytes = 0;
    const flowing = vi.fn();
    const timeout = vi.fn();
    watchLeg(async () => bytes, flowing, timeout, t.timers);
    await t.advance(LEG_POLL_MS * 3);
    expect(flowing).not.toHaveBeenCalled();
    bytes = 4000;
    await t.advance(LEG_POLL_MS * 2);
    expect(flowing).toHaveBeenCalledTimes(1);
    await t.advance(LEG_TIMEOUT_MS);
    expect(timeout).not.toHaveBeenCalled();
    expect(flowing).toHaveBeenCalledTimes(1);
  });

  it("drops a leg that never flows", async () => {
    const t = fakeTimers();
    const flowing = vi.fn();
    const timeout = vi.fn();
    watchLeg(async () => 0, flowing, timeout, t.timers);
    await t.advance(LEG_TIMEOUT_MS + 100);
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(flowing).not.toHaveBeenCalled();
  });

  it("an unmute switches at once and stats errors are survived", async () => {
    const t = fakeTimers();
    const flowing = vi.fn();
    const w = watchLeg(
      async () => {
        throw new Error("no stats");
      },
      flowing,
      vi.fn(),
      t.timers,
    );
    await t.advance(LEG_POLL_MS * 2);
    expect(flowing).not.toHaveBeenCalled();
    w.unmuted();
    expect(flowing).toHaveBeenCalledTimes(1);
  });

  it("stop cancels both outcomes", async () => {
    const t = fakeTimers();
    const flowing = vi.fn();
    const timeout = vi.fn();
    const w = watchLeg(async () => 1, flowing, timeout, t.timers);
    w.stop();
    await t.advance(LEG_TIMEOUT_MS + 100);
    expect(flowing).not.toHaveBeenCalled();
    expect(timeout).not.toHaveBeenCalled();
  });
});

describe("crossfade", () => {
  it("ends exactly at old 0 / new 1 over about 150 ms, then calls done", async () => {
    const t = fakeTimers();
    const from = { volume: 1 };
    const to = { volume: 0 };
    const done = vi.fn();
    crossfade(from, to, done, t.timers);
    await t.advance(CROSSFADE_MS / 2);
    expect(from.volume).toBeLessThan(1);
    expect(done).not.toHaveBeenCalled();
    await t.advance(CROSSFADE_MS);
    expect(from.volume).toBe(0);
    expect(to.volume).toBe(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("volumes are monotone and total about 1", () => {
    const v = crossfadeVolumes();
    for (let i = 1; i < v.length; i++)
      expect((v[i] as { from: number }).from).toBeLessThan((v[i - 1] as { from: number }).from);
    for (const s of v) expect(s.from + s.to).toBeCloseTo(1, 2);
  });
});
