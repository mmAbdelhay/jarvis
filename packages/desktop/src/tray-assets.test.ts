import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHOSEN_STATUSES } from "./core/collab-status.js";

/** Width and height, from the PNG's own header. */
function sizeOf(file: string): [number, number] {
  const png = readFileSync(new URL(`../assets/tray/${file}.png`, import.meta.url));
  expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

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
        expect(sizeOf(name + suffix)).toEqual([size, size]);
      }
    },
  );

  it.each(CHOSEN_STATUSES)("the %s status has its mark at both sizes", (status) => {
    expect(sizeOf(`status-${status}`)).toEqual([16, 16]);
    expect(sizeOf(`status-${status}@2x`)).toEqual([32, 32]);
  });
});
