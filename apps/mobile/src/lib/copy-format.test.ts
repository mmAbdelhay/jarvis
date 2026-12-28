import { describe, expect, it } from "vitest";
import { formatSize } from "./copy-format";

describe("a copy's size", () => {
  it("reads in the unit that fits", () => {
    expect(formatSize(0)).toBe("\u20660 KB\u2069");
    expect(formatSize(1500)).toBe("\u20661 KB\u2069");
    expect(formatSize(5 * 1024 * 1024)).toBe("\u20665.0 MB\u2069");
    expect(formatSize(300 * 1024 * 1024)).toBe("\u2066300 MB\u2069");
  });
});
