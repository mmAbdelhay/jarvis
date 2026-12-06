import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { gifSize, parseGifLine } from "./chat-gif";

describe("phone GIF lines", () => {
  it("reads a giphy GIF line and refuses anything else", () => {
    expect(parseGifLine("[GIF 168x200] https://media0.giphy.com/media/x/200.gif")).toEqual({
      url: "https://media0.giphy.com/media/x/200.gif",
      width: 168,
      height: 200,
    });
    expect(parseGifLine("[GIF 168x200] https://evil.example/x.gif")).toBeUndefined();
    expect(parseGifLine("[GIF 168x200] http://media0.giphy.com/x.gif")).toBeUndefined();
    expect(parseGifLine("[GIF 0x200] https://media0.giphy.com/x.gif")).toBeUndefined();
    expect(parseGifLine("hello [GIF 1x1] https://media0.giphy.com/x.gif")).toBeUndefined();
  });

  it("keeps the rule equal to the core's", () => {
    const core = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../packages/core/src/collab/chat-ops.ts",
      ),
      "utf8",
    );
    const mine = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "chat-gif.ts"), "utf8");
    for (const re of ["GIF_LINE_RE = ", "GIF_HOST_RE = "]) {
      const line = (src: string) => src.split("\n").find((l) => l.includes(re));
      expect(line(mine)).toBe(line(core));
    }
  });

  it("sizes by the given dimensions, within the bubble", () => {
    expect(gifSize({ url: "", width: 168, height: 200 }, 260)).toEqual({ width: 168, height: 200 });
    expect(gifSize({ url: "", width: 480, height: 270 }, 240)).toEqual({ width: 240, height: 135 });
    expect(gifSize({ url: "", width: 200, height: 480 }, 260)).toEqual({ width: 100, height: 240 });
  });
});
