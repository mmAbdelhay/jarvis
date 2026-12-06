import { describe, expect, it, vi } from "vitest";
import { canPlayAudio, createMediaCache, mediaCacheName, mediaKindOf } from "./chat-media";

describe("chat media", () => {
  it("names the cache file from the transfer id and the laptop's type, never a contact's name", () => {
    expect(mediaCacheName("abc_DEF-123", "audio/mp4")).toBe("chat-media-abc_DEF-123.m4a");
    expect(mediaCacheName("x", "image/gif")).toBe("chat-media-x.gif");
    expect(mediaCacheName("../etc", "image/png")).toBeUndefined();
    expect(mediaCacheName("x", "image/svg+xml")).toBeUndefined();
    expect(mediaCacheName("x", "text/html")).toBeUndefined();
  });

  it("classifies a type, and says what this phone can play", () => {
    expect(mediaKindOf("audio/webm")).toBe("audio");
    expect(mediaKindOf("image/webp")).toBe("image");
    expect(mediaKindOf("video/webm")).toBe("video");
    expect(mediaKindOf("application/pdf")).toBeUndefined();
    expect(canPlayAudio("audio/mp4", "ios")).toBe(true);
    expect(canPlayAudio("audio/webm", "ios")).toBe(false);
    expect(canPlayAudio("audio/webm", "android")).toBe(true);
    expect(canPlayAudio("audio/ogg", "android")).toBe(false);
  });

  it("fetches once for concurrent callers, caches a success, and retries a failure", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ mime: "audio/webm", data: "AAAA" });
    const files = { write: vi.fn(() => "file:///c/chat-media-t.webm"), remove: vi.fn() };
    const cache = createMediaCache({ fetch, files });
    expect(await cache.get("t")).toEqual({ ok: false, reason: "unavailable" });
    const [a, b] = await Promise.all([cache.get("t"), cache.get("t")]);
    expect(a).toEqual({ ok: true, uri: "file:///c/chat-media-t.webm", mime: "audio/webm" });
    expect(b).toBe(a);
    expect(fetch).toHaveBeenCalledTimes(2);
    await cache.get("t");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(files.write).toHaveBeenCalledTimes(1);
    cache.clear();
    expect(files.remove).toHaveBeenCalledWith("file:///c/chat-media-t.webm");
  });

  it("refuses a type it does not show, and a write that throws is unavailable, not a crash", async () => {
    const odd = createMediaCache({
      fetch: async () => ({ mime: "image/svg+xml", data: "AAAA" }),
      files: { write: vi.fn(), remove: vi.fn() },
    });
    expect(await odd.get("t")).toEqual({ ok: false, reason: "unsupported" });
    const full = createMediaCache({
      fetch: async () => ({ mime: "image/png", data: "AAAA" }),
      files: {
        write: () => {
          throw new Error("disk full");
        },
        remove: vi.fn(),
      },
    });
    expect(await full.get("t")).toEqual({ ok: false, reason: "unavailable" });
  });
});
