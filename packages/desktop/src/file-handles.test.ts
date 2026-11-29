import { describe, expect, it } from "vitest";
import {
  createFileHandles,
  FILE_HANDLE_TTL_MS,
  FILE_HANDLES_MAX,
  rendererArgs,
} from "./file-handles.js";

describe("file handles (files:pick → files:offer)", () => {
  it("swaps a picked file's handle for its path, once", () => {
    const h = createFileHandles();
    const picked = h.remember("/Users/me/Documents/report.pdf");
    expect(picked.name).toBe("report.pdf");
    expect(picked.handle).not.toContain("/");
    expect(rendererArgs("files:offer", [{ conv: "c", handle: picked.handle }], h)).toEqual([
      { conv: "c", path: "/Users/me/Documents/report.pdf" },
    ]);
    // Spent.
    expect(() => rendererArgs("files:offer", [{ conv: "c", handle: picked.handle }], h)).toThrow();
  });

  it("refuses a raw path from the renderer, and unknown or expired handles", () => {
    let t = 0;
    const h = createFileHandles(() => t);
    const { handle } = h.remember("/a");
    expect(() => rendererArgs("files:offer", [{ conv: "c", path: "/etc/passwd" }], h)).toThrow();
    expect(() => rendererArgs("files:offer", [{ conv: "c", handle, path: "/x" }], h)).toThrow();
    expect(() => rendererArgs("files:offer", [{ conv: "c", handle: "x".repeat(22) }], h)).toThrow();
    expect(() => rendererArgs("files:offer", [null], h)).toThrow();
    t = FILE_HANDLE_TTL_MS + 1;
    expect(h.take(handle)).toBeUndefined();
  });

  it("keeps at most a few handles; other channels pass through untouched", () => {
    const h = createFileHandles();
    const first = h.remember("/first");
    for (let i = 0; i < FILE_HANDLES_MAX; i++) h.remember(`/f${i}`);
    expect(h.take(first.handle)).toBeUndefined();
    const args = [{ conv: "c", path: "/p" }];
    expect(rendererArgs("chat:send", args, h)).toBe(args);
  });
});
