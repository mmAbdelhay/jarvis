import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { startAligned } from "./text-start";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("startAligned", () => {
  it("puts its default first, so the text's own alignment wins", () => {
    const own = { textAlign: "center" } as const;
    expect(startAligned(own)).toEqual([{ textAlign: "left" }, own]);
  });
});

describe("app/_layout.tsx", () => {
  it("loads the iOS text default before anything that draws", () => {
    const source = readFileSync(join(HERE, "../../app/_layout.tsx"), "utf8");
    expect(source.indexOf("ios-text-start")).toBeGreaterThan(-1);
    expect(source.indexOf("ios-text-start")).toBeLessThan(source.indexOf('from "expo-router"'));
  });
});
