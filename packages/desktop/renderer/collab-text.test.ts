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

describe("cleanText hides what the paste hides", () => {
  const HIDDEN = [
    0x00ad, 0x061c, 0x115f, 0x1160, 0x180e, 0x200b, 0x200d, 0x200f, 0x202e, 0x2060, 0x2062, 0x2069,
    0x3164, 0xfe00, 0xfe0f, 0xfeff, 0xffa0, 0xe0001, 0xe0041, 0xe007f, 0xe0100, 0xe01ef,
  ].map((code) => String.fromCodePoint(code));
  it("drops every code point of core's invisible set", () => {
    for (const char of HIDDEN) expect(cleanText(`a${char}b`)).toBe("ab");
  });
  it("turns U+2028, U+2029 and U+0085 into line breaks instead of joining the text", () => {
    expect(cleanText("a\u2028b\u2029c\u0085d")).toBe("a\nb\nc\nd");
  });
});
