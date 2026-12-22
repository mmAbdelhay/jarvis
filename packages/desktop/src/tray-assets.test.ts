import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Electron picks the @2x file by its name, and an image that is missing is an empty icon rather
// than an error, so nothing else would notice.
describe("tray icons", () => {
  it.each(["normal", "unread", "trayTemplate", "unread-light", "unread-dark"])(
    "%s is there at both sizes",
    (name) => {
      for (const [suffix, size] of [
        ["", 22],
        ["@2x", 44],
      ] as const) {
        const png = readFileSync(new URL(`../assets/tray/${name}${suffix}.png`, import.meta.url));
        expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
      }
    },
  );
});
