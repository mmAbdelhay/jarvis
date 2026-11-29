import { describe, expect, it } from "vitest";
import { createLogLimiter } from "./log-limiter.js";

describe("createLogLimiter", () => {
  it("writes at most 10 identical lines per minute, then one suppressed line", () => {
    let t = 0;
    const out: string[] = [];
    const log = createLogLimiter((l) => out.push(l), { now: () => t });
    for (let i = 0; i < 25; i++) log("boom");
    log("other");
    expect(out.filter((l) => l === "boom")).toHaveLength(10);
    expect(out).toContain("other");
    t = 61_000;
    log("boom");
    expect(out.at(-2)).toBe("boom (suppressed 15 identical messages)");
    expect(out.at(-1)).toBe("boom");
  });
});
