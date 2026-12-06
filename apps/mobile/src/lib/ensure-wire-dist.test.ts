import { describe, expect, it } from "vitest";
import { wireDistStale } from "../../scripts/ensure-wire-dist.cjs";

describe("wireDistStale", () => {
  it("a missing dist is stale", () => expect(wireDistStale(undefined, [1])).toBe(true));
  it("a source newer than the dist is stale (the crash that shipped in the beta APK)", () =>
    expect(wireDistStale(100, [50, 101])).toBe(true));
  it("a dist at least as new as every source is fresh", () => {
    expect(wireDistStale(100, [50, 100])).toBe(false);
    expect(wireDistStale(100, [])).toBe(false);
  });
});
