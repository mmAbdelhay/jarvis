import { describe, expect, it } from "vitest";
import { diffText } from "./diff.js";

const applyAll = (a: string, edits: ReturnType<typeof diffText>): string => {
  let out = a;
  for (const e of [...edits].reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
};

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

  it("falls back to one region past its bound", () => {
    const a = "x".repeat(3000);
    const b = "y".repeat(3000);
    expect(diffText(a, b)).toEqual([{ start: 0, end: 3000, text: b }]);
  });
});
