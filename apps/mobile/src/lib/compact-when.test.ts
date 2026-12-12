import { beforeAll, describe, expect, it } from "vitest";
import { setTimeFormat } from "./collab-ui";

// These expectations are written for the 24-hour clock, whatever the machine's locale.
beforeAll(() => setTimeFormat("24h"));
import { compactWhen } from "./collab-ui";

const NOW = new Date(2026, 11, 6, 15, 0).getTime(); // Sun 6 Dec 2026, local
const at = (y: number, m: number, d: number, h = 14, min = 32) =>
  new Date(y, m, d, h, min).getTime();

describe("compactWhen", () => {
  it("today shows the time", () =>
    expect(compactWhen(at(2026, 11, 6), NOW, "en")).toBe("Today 14:32"));
  it("yesterday is just that", () =>
    expect(compactWhen(at(2026, 11, 5), NOW, "en")).toBe("Yesterday"));
  it("within a week is a short weekday", () =>
    expect(compactWhen(at(2026, 11, 3), NOW, "en")).toBe("Thu"));
  it("older is D/M in this year and D/M/YY otherwise, never a long string", () => {
    expect(compactWhen(at(2026, 10, 23), NOW, "en")).toBe("23/11");
    expect(compactWhen(at(2025, 3, 4), NOW, "en")).toBe("4/4/25");
    expect(compactWhen(at(2025, 3, 4), NOW, "en").length).toBeLessThanOrEqual(8);
  });
});
