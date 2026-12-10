import { describe, expect, it, vi } from "vitest";
import { buildClipboardImagePicker } from "./chat-paste";

const B64 = btoa(String.fromCharCode(1, 2, 3, 4, 5));

function make(read: string | null, has = true) {
  const write = vi.fn((name: string) => `file:///cache/${name}`);
  const picker = buildClipboardImagePicker({
    clipboard: { has: async () => has, read: async () => read },
    files: { write, remove: vi.fn() },
    now: () => new Date(2026, 11, 10, 9, 5, 7),
  });
  return { picker, write };
}

describe("buildClipboardImagePicker", () => {
  it("turns the clipboard image into a dated png in the cache", async () => {
    const { picker, write } = make(`data:image/png;base64,${B64}`);
    expect(await picker.available()).toBe(true);
    expect(await picker.pick()).toEqual({
      uri: "file:///cache/pasted-20261210-090507.png",
      name: "pasted-20261210-090507.png",
      contentType: "image/png",
      bytes: 5,
    });
    expect(write).toHaveBeenCalledWith("pasted-20261210-090507.png", B64);
  });

  it("returns nothing for an empty or odd clipboard and writes no file", async () => {
    for (const read of [null, "data:text/html;base64,AAAA", "not a data url"]) {
      const { picker, write } = make(read);
      expect(await picker.pick()).toBeUndefined();
      expect(write).not.toHaveBeenCalled();
    }
  });

  it("is unavailable when the clipboard holds no image", async () => {
    expect(await make(null, false).picker.available()).toBe(false);
  });
});
