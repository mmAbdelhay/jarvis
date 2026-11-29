import { describe, expect, it, vi } from "vitest";
import { createCallMedia, MEDIA_ARM_MS, PICK_MS, type CallMediaDeps } from "./call-media.js";
import { decidePermission } from "./permissions.js";

type Source = { id: string; name: string; thumbnail: { toDataURL(): string } };

function source(id: string, name = id): Source {
  return { id, name, thumbnail: { toDataURL: () => `data:image/png;base64,${id}` } };
}

function setup(platform: NodeJS.Platform = "darwin", sources: Source[] = []) {
  let now = 1_000;
  const deps: CallMediaDeps<Source> = {
    platform,
    askForMediaAccess: vi.fn(async () => true),
    getSources: vi.fn(async () => sources),
    now: () => now,
  };
  const media = createCallMedia(deps);
  return { deps, media, advance: (ms: number) => (now += ms) };
}

describe("call media gate", () => {
  it("allows no media before a click armed it", () => {
    const { media } = setup();
    expect(media.allowsMedia(["audio"])).toBe(false);
    expect(decidePermission("media", true, media.allowsMedia(["audio"]))).toBe(false);
  });

  it("asks macOS for exactly the requested kinds, then allows them for a short window", async () => {
    const { deps, media, advance } = setup("darwin");
    expect(await media.arm({ audio: true, video: false })).toBe(true);
    expect(deps.askForMediaAccess).toHaveBeenCalledTimes(1);
    expect(deps.askForMediaAccess).toHaveBeenCalledWith("microphone");
    expect(media.allowsMedia(["audio"])).toBe(true);
    // The camera was not armed.
    expect(media.allowsMedia(["audio", "video"])).toBe(false);
    expect(media.allowsMedia([])).toBe(false);
    advance(MEDIA_ARM_MS + 1);
    expect(media.allowsMedia(["audio"])).toBe(false);
  });

  it("stays disarmed when macOS access is refused", async () => {
    const { deps, media } = setup("darwin");
    vi.mocked(deps.askForMediaAccess).mockImplementation(async (kind) => kind !== "camera");
    expect(await media.arm({ audio: true, video: true })).toBe(false);
    expect(media.allowsMedia(["audio"])).toBe(false);
  });

  it("never asks the system outside macOS", async () => {
    const { deps, media } = setup("linux");
    expect(await media.arm({ audio: true, video: true })).toBe(true);
    expect(deps.askForMediaAccess).not.toHaveBeenCalled();
    expect(media.allowsMedia(["audio", "video"])).toBe(true);
  });

  it("refuses an empty arm", async () => {
    const { media } = setup();
    expect(await media.arm({ audio: false, video: false })).toBe(false);
  });
});

describe("screen-share picker", () => {
  it("lists capped sources and hands out only the picked one, once", async () => {
    const long = "x".repeat(500);
    const { media } = setup("linux", [source("screen:1", long), source("window:2", "Editor")]);
    const listed = await media.sources();
    expect(listed).toEqual([
      { id: "screen:1", name: "x".repeat(128), thumbnail: "data:image/png;base64,screen:1" },
      { id: "window:2", name: "Editor", thumbnail: "data:image/png;base64,window:2" },
    ]);
    expect(media.takeSource()).toBeUndefined();
    expect(media.pick("window:2")).toBe(true);
    expect(media.takeSource()?.id).toBe("window:2");
    expect(media.takeSource()).toBeUndefined();
  });

  it("refuses an id it never listed and a pick that went stale", async () => {
    const { media, advance } = setup("linux", [source("screen:1")]);
    expect(media.pick("screen:1")).toBe(false);
    await media.sources();
    expect(media.pick("screen:9")).toBe(false);
    expect(media.pick("screen:1")).toBe(true);
    advance(PICK_MS + 1);
    expect(media.takeSource()).toBeUndefined();
  });

  it("drops a non-image thumbnail", async () => {
    const odd: Source = {
      id: "s",
      name: "s",
      thumbnail: { toDataURL: () => "javascript:alert(1)" },
    };
    const { media } = setup("linux", [odd]);
    expect((await media.sources())[0]?.thumbnail).toBe("");
  });
});
