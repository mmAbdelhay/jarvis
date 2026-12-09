import { searchPoints as coreSearch, type Point } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import { searchPoints as rendererSearch, type PointSearch } from "./todo-search.js";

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
];

const queries: PointSearch[] = [
  {},
  { text: "   " },
  { text: "RELEASE" },
  { text: "android" },
  { text: "+urg" },
  { text: "عاجل" },
  { text: "apk" },
  { text: "mobile" },
  { text: "missing" },
  { tags: ["urgent"] },
  { tags: ["urgent", "+IOS"] },
  { tags: ["nope"] },
  { text: "apk", tags: ["ios"] },
  { text: "+" },
  { text: "c++" },
  { text: "  " },
];

describe("renderer searchPoints", () => {
  it.each(queries.map((q) => [JSON.stringify(q), q] as const))(
    "gives core's answer for %s",
    (_name, q) => {
      expect(rendererSearch(points, q)).toEqual(coreSearch(points, q));
    },
  );

  it("has the same body as core's", () => {
    const body = (f: unknown) => String(f).replace(/\s+/g, "");
    expect(body(rendererSearch)).toBe(body(coreSearch));
  });

  it("finds a sub-task and opens its ancestors", () => {
    const r = rendererSearch(points, { text: "apk" });
    expect([...r.matched]).toEqual(["leaf"]);
    expect([...r.expand].sort()).toEqual(["mid", "root"]);
  });
});
