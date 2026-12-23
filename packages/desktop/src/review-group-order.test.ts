import { readFileSync } from "node:fs";
import { REVIEW_GROUP_ORDER } from "@jarvis/core";
import { describe, expect, it } from "vitest";

describe("review group order", () => {
  it("the renderer's local list equals core's (it cannot value-import core)", () => {
    const source = readFileSync(new URL("../renderer/reviews-view.ts", import.meta.url), "utf8");
    const block = /export const REVIEW_GROUP_ORDER[^=]*=\s*\[([^\]]*)\]/.exec(source)?.[1] ?? "";
    const local = [...block.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
    expect(local).toEqual([...REVIEW_GROUP_ORDER]);
  });
});
