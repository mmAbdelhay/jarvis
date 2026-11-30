import { describe, expect, it } from "vitest";
import { REASONS, alsoHere, cleanText, formatSize } from "./collab-text.js";

describe("collab-text", () => {
  it("cleanText drops bidi marks and control characters but keeps newlines", () => {
    expect(cleanText("a‏b\x07c\nd")).toBe("abc\nd");
    expect(cleanText("abcdef", 3)).toBe("abc");
  });

  it("formatSize", () => {
    expect(formatSize(10)).toBe("10 B");
    expect(formatSize(25 * 1024 * 1024)).toBe("25.0 MB");
  });

  it("alsoHere lists the owner first, drops me and duplicates", () => {
    expect(
      alsoHere({
        owner: "Bob",
        me: "alice",
        peers: [{ login: "ALICE" }, { login: "carol" }, { login: "bob" }],
      }),
    ).toEqual(["Bob", "carol"]);
  });

  it("REASONS has copy for the common failures", () => {
    expect(REASONS["no-role"]).toBeTruthy();
  });
});
