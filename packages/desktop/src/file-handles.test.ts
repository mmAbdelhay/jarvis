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
    const picked = h.remember("/Users/me/Documents/report.pdf", 1);
    expect(picked.name).toBe("report.pdf");
    expect(picked.handle).not.toContain("/");
    expect(rendererArgs("files:offer", [{ conv: "c", handle: picked.handle }], h, 1)).toEqual([
      { conv: "c", path: "/Users/me/Documents/report.pdf" },
    ]);
    // A thread rides along.
    const again = h.remember("/Users/me/a.txt", 1);
    expect(
      rendererArgs("files:offer", [{ conv: "c", handle: again.handle, thread: "m1" }], h, 1),
    ).toEqual([{ conv: "c", path: "/Users/me/a.txt", thread: "m1" }]);
    // Spent.
    expect(() =>
      rendererArgs("files:offer", [{ conv: "c", handle: picked.handle }], h, 1),
    ).toThrow();
  });

  it("refuses a raw path from the renderer, and unknown or expired handles", () => {
    let t = 0;
    const h = createFileHandles(() => t);
    const { handle } = h.remember("/a", 1);
    expect(() => rendererArgs("files:offer", [{ conv: "c", path: "/etc/passwd" }], h, 1)).toThrow();
    expect(() => rendererArgs("files:offer", [{ conv: "c", handle, path: "/x" }], h, 1)).toThrow();
    expect(() =>
      rendererArgs("files:offer", [{ conv: "c", handle: "x".repeat(22) }], h, 1),
    ).toThrow();
    expect(() => rendererArgs("files:offer", [null], h, 1)).toThrow();
    t = FILE_HANDLE_TTL_MS + 1;
    expect(h.take(handle, 1)).toBeUndefined();
  });

  it("keeps at most a few handles; other channels pass through untouched", () => {
    const h = createFileHandles();
    const first = h.remember("/first", 1);
    for (let i = 0; i < FILE_HANDLES_MAX; i++) h.remember(`/f${i}`, 1);
    expect(h.take(first.handle, 1)).toBeUndefined();
    const args = [{ conv: "c", path: "/p" }];
    expect(rendererArgs("chat:send", args, h, 1)).toBe(args);
  });

  it("binds a handle to the window that picked it", () => {
    const h = createFileHandles();
    const { handle } = h.remember("/a", 1);
    expect(() => rendererArgs("files:offer", [{ conv: "c", handle }], h, 2)).toThrow();
    // A wrong-window attempt spends it too: the picking window must pick again.
    expect(h.take(handle, 1)).toBeUndefined();
    const again = h.remember("/a", 1);
    expect(rendererArgs("files:offer", [{ conv: "c", handle: again.handle }], h, 1)).toEqual([
      { conv: "c", path: "/a" },
    ]);
  });
});
