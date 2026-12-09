import { searchPoints as coreSearch, type Point } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import { searchPoints as mobileSearch, type PointSearch } from "./todo-search";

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
  pt("other", { title: "Docs", tags: ["urgent", "عاجل"] }),
  pt("orphan", { title: "Child of a missing parent", parentId: "gone" }),
  pt("cafe", { title: "Café menu" }),
];

const queries: PointSearch[] = [
  {},
  { text: "   " },
  { text: "RELEASE" },
  { text: "android" },
  { text: "+urg" },
  { text: "عاجل" },
  { text: "apk" },
  { text: "missing" },
  { text: "CAFÉ" },
  { tags: ["urgent"] },
  { tags: ["urgent", "+IOS"] },
  { tags: ["nope"] },
  { text: "apk", tags: ["ios"] },
  { text: "+" },
  { text: "c++" },
];

describe("mobile searchPoints", () => {
  it.each(queries.map((q) => [JSON.stringify(q), q] as const))(
    "gives core's answer for %s",
    (_name, q) => {
      expect(mobileSearch(points, q)).toEqual(coreSearch(points, q));
    },
  );

  it("has the same body as core's", () => {
    const body = (f: unknown) => String(f).replace(/\s+/g, "");
    expect(body(mobileSearch)).toBe(body(coreSearch));
  });

  it("a text match on a sub-task expands its parents", () => {
    const r = mobileSearch(points, { text: "apk" });
    expect([...r.matched]).toEqual(["leaf"]);
    expect([...r.expand].sort()).toEqual(["mid", "root"]);
  });

  it("tags are ANDed", () => {
    expect([...mobileSearch(points, { tags: ["urgent"] }).matched].sort()).toEqual([
      "leaf",
      "other",
    ]);
    expect([...mobileSearch(points, { tags: ["urgent", "ios"] }).matched]).toEqual(["leaf"]);
  });

  it("matches case-insensitively on precomposed text", () => {
    expect([...mobileSearch(points, { text: "CAFÉ" }).matched]).toEqual(["cafe"]);
  });
});
