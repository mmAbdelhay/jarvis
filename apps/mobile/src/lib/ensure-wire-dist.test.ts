import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { wireDistStale } = createRequire(import.meta.url)("../../scripts/ensure-wire-dist.cjs") as {
  wireDistStale(dist: number | undefined, src: number[]): boolean;
};

describe("wireDistStale", () => {
  it("a missing dist is stale", () => expect(wireDistStale(undefined, [1])).toBe(true));
  it("a source newer than the dist is stale (the crash that shipped in the beta APK)", () =>
    expect(wireDistStale(100, [50, 101])).toBe(true));
  it("a dist at least as new as every source is fresh", () => {
    expect(wireDistStale(100, [50, 100])).toBe(false);
    expect(wireDistStale(100, [])).toBe(false);
  });
});
