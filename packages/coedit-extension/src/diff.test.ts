import { describe, expect, it } from "vitest";
import { diffText } from "./diff.js";

const applyAll = (a: string, edits: ReturnType<typeof diffText>): string => {
  let out = a;
  for (const e of [...edits].reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
};

/** Offset `i` lies between the two halves of a surrogate pair of `s`. */
const insidePair = (s: string, i: number): boolean =>
  i > 0 &&
  i < s.length &&
  /[\ud800-\udbff]/.test(s.charAt(i - 1)) &&
  /[\udc00-\udfff]/.test(s.charAt(i));

/** No lone surrogate half in `s`. */
const wellFormed = (s: string): boolean =>
  !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);

describe("diffText", () => {
  it("keeps text both sides have: scattered inserts delete nothing", () => {
    const edits = diffText("<L0>0123456789", "<L9><L0>01<L5>23456<L8>789");
    expect(edits.every((e) => e.end === e.start)).toBe(true);
    expect(applyAll("<L0>0123456789", edits)).toBe("<L9><L0>01<L5>23456<L8>789");
  });

  it("turns any text into any other with ordered, disjoint edits", () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const word = () => Array.from({ length: rnd(30) }, () => "abc<>"[rnd(5)]).join("");
    for (let i = 0; i < 2000; i++) {
      const a = word();
      const b = word();
      const edits = diffText(a, b);
      expect(applyAll(a, edits)).toBe(b);
      edits.forEach((e, j) => {
        expect(e.start).toBeLessThanOrEqual(e.end);
        if (j > 0) expect(e.start).toBeGreaterThan((edits[j - 1] as { end: number }).end - 1);
      });
    }
  });

  it("never splits a surrogate pair: 😀 to 😁 replaces the whole emoji", () => {
    expect(diffText("a😀b", "a😁b")).toEqual([{ start: 1, end: 3, text: "😁" }]);
  });

  it("keeps ZWJ sequences and flags whole code points", () => {
    for (const [a, b] of [
      ["x👩‍💻y", "x👩‍🔬y"],
      ["🇪🇬🇸🇦", "🇪🇬🇺🇸"],
      ["👍🏽", "👍🏿"],
    ] as const) {
      const edits = diffText(a, b);
      expect(applyAll(a, edits)).toBe(b);
      for (const e of edits) {
        expect(insidePair(a, e.start) || insidePair(a, e.end)).toBe(false);
        expect(wellFormed(e.text)).toBe(true);
      }
    }
  });

  it("property: emoji-heavy strings diff to edits that never cut a pair (5000 cases)", () => {
    let seed = 99;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const parts = ["a", "b", "😀", "😁", "😂", "\u200d", "👩", "💻", "🇪", "🇬", "🏽", "é", "\ud800"];
    const word = () => Array.from({ length: rnd(24) }, () => parts[rnd(parts.length)]).join("");
    for (let i = 0; i < 5000; i++) {
      const a = word();
      const b = word();
      const edits = diffText(a, b);
      expect(applyAll(a, edits)).toBe(b);
      for (const e of edits) {
        expect(insidePair(a, e.start), `${a} -> ${b} start ${e.start}`).toBe(false);
        expect(insidePair(a, e.end), `${a} -> ${b} end ${e.end}`).toBe(false);
        // Inputs with a lone half may rightly insert one; otherwise no half is ever inserted alone.
        if (!a.includes("\ud800") && !b.includes("\ud800")) {
          expect(wellFormed(e.text)).toBe(true);
        }
      }
    }
  });

  it("falls back to one region past its bound", () => {
    const a = "x".repeat(3000);
    const b = "y".repeat(3000);
    expect(diffText(a, b)).toEqual([{ start: 0, end: 3000, text: b }]);
  });
});
