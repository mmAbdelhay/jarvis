import { describe, expect, it } from "vitest";
import { searchPoints } from "./search.js";
import type { Point } from "./types.js";

const pt = (id: string, over: Partial<Point> = {}): Point => ({
  id,
  listId: "l",
  title: id,
  priority: 2,
  status: "todo",
  createdAt: 0,
  updatedAt: 0,
  tags: [],
  ...over,
});

const points = [
  pt("root", { title: "Release" }),
  pt("mid", { title: "Mobile build", parentId: "root", notes: "needs Android SDK" }),
  pt("leaf", { title: "Sign APK", parentId: "mid", tags: ["ios", "urgent"] }),
  pt("other", { title: "Docs", tags: ["urgent"] }),
];

describe("searchPoints", () => {
  it("matches title, notes and tag case-insensitively, with or without +", () => {
    expect([...searchPoints(points, { text: "RELEASE" }).matched]).toEqual(["root"]);
    expect([...searchPoints(points, { text: "android" }).matched]).toEqual(["mid"]);
    expect([...searchPoints(points, { text: "+urg" }).matched]).toEqual(["leaf", "other"]);
    expect([...searchPoints(points, { text: "ios" }).matched]).toEqual(["leaf"]);
  });
  it("requires every tag in tags", () => {
    expect([...searchPoints(points, { tags: ["urgent"] }).matched]).toEqual(["leaf", "other"]);
    expect([...searchPoints(points, { tags: ["urgent", "+IOS"] }).matched]).toEqual(["leaf"]);
    expect(searchPoints(points, { tags: ["urgent", "nope"] }).matched.size).toBe(0);
  });
  it("puts the parent and grandparent of a sub-task match in expand, not matched", () => {
    const r = searchPoints(points, { text: "apk" });
    expect([...r.matched]).toEqual(["leaf"]);
    expect([...r.expand].sort()).toEqual(["mid", "root"]);
  });
  it("does not auto-match the sub-tasks of a matched parent", () => {
    const r = searchPoints(points, { text: "mobile" });
    expect([...r.matched]).toEqual(["mid"]);
    expect([...r.expand]).toEqual(["root"]);
  });
  it("matches everything for an empty or blank query", () => {
    expect(searchPoints(points, {}).matched.size).toBe(4);
    expect(searchPoints(points, { text: "   " }).matched.size).toBe(4);
  });
});
