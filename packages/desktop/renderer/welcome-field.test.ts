import { describe, expect, it } from "vitest";
import { shapeTarget } from "./welcome-field.js";

// The People step's shape: two spheres joined by a flowing arc, as in the
// prototype. Once it rendered as one sphere with a streak.
describe("the pair shape", () => {
  const N = 1500;
  for (const t of [0, 1.3, 2.9, 7]) {
    it(`is two clusters and an arc at t=${t}`, () => {
      const left: number[][] = [];
      const right: number[][] = [];
      const arc: number[][] = [];
      for (let i = 0; i < N; i += 1) {
        const p = shapeTarget("pair", i, t);
        const [x, y] = p as [number, number, number];
        if (Math.hypot(x + 170, y, p[2]) <= 62.5) left.push(p);
        else if (Math.hypot(x - 170, y, p[2]) <= 62.5) right.push(p);
        else arc.push(p);
      }
      // Four tenths of the particles each, and the arc takes the rest.
      expect(left.length).toBeGreaterThan(N * 0.35);
      expect(right.length).toBeGreaterThan(N * 0.35);
      expect(arc.length).toBeGreaterThan(N * 0.1);
      // The spheres never overlap, whatever the time: the gap is clear.
      const leftMax = Math.max(...left.map((p) => p[0] as number));
      const rightMin = Math.min(...right.map((p) => p[0] as number));
      expect(rightMin - leftMax).toBeGreaterThan(30);
      // The arc runs from one sphere to the other, rising between them.
      const xs = arc.map((p) => p[0] as number);
      expect(Math.min(...xs)).toBeLessThan(-100);
      expect(Math.max(...xs)).toBeGreaterThan(100);
      expect(Math.min(...arc.map((p) => p[1] as number))).toBeLessThan(-40);
    });
  }
});
