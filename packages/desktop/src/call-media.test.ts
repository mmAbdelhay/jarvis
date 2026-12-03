import { describe, expect, it, vi } from "vitest";
import { createCallMedia, MEDIA_ARM_MS, PICK_MS, type CallMediaDeps } from "./call-media.js";
import { decidePermission, decidePermissionCheck } from "./permissions.js";

type Source = { id: string; name: string; thumbnail: { toDataURL(): string } };

function source(id: string, name = id): Source {
  return { id, name, thumbnail: { toDataURL: () => `data:image/png;base64,${id}` } };
}

function setup(platform: NodeJS.Platform = "darwin", sources: Source[] = [], screen = "granted") {
  let now = 1_000;
  const deps: CallMediaDeps<Source> = {
    platform,
    screenAccess: vi.fn(() => screen),
    askForMediaAccess: vi.fn(async () => true),
    getSources: vi.fn(async () => sources),
    callLive: vi.fn(async () => true),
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
    // The camera was not armed.
    expect(media.allowsMedia(["audio", "video"])).toBe(false);
    expect(media.allowsMedia([])).toBe(false);
    expect(media.checkMedia("audio")).toBe(true);
    expect(media.checkMedia("video")).toBe(false);
    expect(media.allowsMedia(["audio"])).toBe(true);
    // One grant per arm.
    expect(media.allowsMedia(["audio"])).toBe(false);
    expect(media.checkMedia("audio")).toBe(false);
    await media.arm({ audio: true, video: false });
    advance(MEDIA_ARM_MS + 1);
    expect(media.allowsMedia(["audio"])).toBe(false);
  });

  it("arms only while a call is live", async () => {
    const { deps, media } = setup("linux");
    vi.mocked(deps.callLive).mockResolvedValueOnce(false);
    expect(await media.arm({ audio: true, video: true })).toBe(false);
    expect(media.allowsMedia(["audio"])).toBe(false);
    vi.mocked(deps.callLive).mockRejectedValueOnce(new Error("daemon gone"));
    expect(await media.arm({ audio: true, video: true })).toBe(false);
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

describe("permission checks", () => {
  it("deny media and display capture unless armed or picked; other checks pass", () => {
    expect(decidePermissionCheck("media", true, { mediaArmed: true, picking: false })).toBe(true);
    expect(decidePermissionCheck("media", true, { mediaArmed: false, picking: true })).toBe(false);
    expect(decidePermissionCheck("media", false, { mediaArmed: true, picking: true })).toBe(false);
    expect(
      decidePermissionCheck("display-capture", true, { mediaArmed: true, picking: true }),
    ).toBe(true);
    expect(
      decidePermissionCheck("display-capture", true, { mediaArmed: true, picking: false }),
    ).toBe(false);
    expect(decidePermissionCheck("geolocation", false, { mediaArmed: false, picking: false })).toBe(
      false,
    );
    expect(
      decidePermissionCheck("clipboard-read", false, { mediaArmed: false, picking: false }),
    ).toBe(true);
  });

  it("knows when a pick is pending", async () => {
    const { media, advance } = setup("linux", [source("screen:1")]);
    expect(media.hasPick()).toBe(false);
    await media.sources();
    media.pick("screen:1");
    expect(media.hasPick()).toBe(true);
    advance(PICK_MS + 1);
    expect(media.hasPick()).toBe(false);
  });
});

describe("screen-share picker", () => {
  it("lists capped sources and hands out only the picked one, once", async () => {
    const long = "x".repeat(500);
    const { media } = setup("linux", [source("screen:1", long), source("window:2", "Editor")]);
    const listed = await media.sources();
    expect(listed.ok && listed.sources).toEqual([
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
    const listed = await media.sources();
    expect(listed.ok && listed.sources[0]?.thumbnail).toBe("");
  });

  it("says Screen Recording is off on macOS, after the listing that registers Jarvis", async () => {
    const { media, deps } = setup("darwin", [source("screen:1")], "denied");
    expect(await media.sources()).toEqual({ ok: false, reason: "screen-permission" });
    expect(deps.getSources).toHaveBeenCalledOnce();
    // Nothing listed while refused: nothing to pick.
    expect(media.pick("screen:1")).toBe(false);
    const fresh = setup("darwin", [source("screen:1")], "not-determined");
    expect(await fresh.media.sources()).toEqual({ ok: false, reason: "screen-permission" });
    // A listing that throws for want of the permission still says where to allow it.
    const thrown = setup("darwin", [], "denied");
    vi.mocked(thrown.deps.getSources).mockRejectedValueOnce(new Error("refused"));
    expect(await thrown.media.sources()).toEqual({ ok: false, reason: "screen-permission" });
    const linux = setup("linux", []);
    vi.mocked(linux.deps.getSources).mockRejectedValueOnce(new Error("portal"));
    await expect(linux.media.sources()).rejects.toThrow("portal");
  });

  it("ignores the macOS status elsewhere, and reports an empty list (a cancelled portal)", async () => {
    const linux = setup("linux", [source("screen:1")], "denied");
    expect((await linux.media.sources()).ok).toBe(true);
    const empty = setup("linux", []);
    expect(await empty.media.sources()).toEqual({ ok: false, reason: "no-sources" });
  });
});

describe("getDisplayMedia through the permission handler", () => {
  it("allows a request with no media types only while a picked screen waits", async () => {
    const { media, advance } = setup("linux", [source("screen:1")]);
    // Electron's display-capture request: permission "media", mediaTypes [].
    expect(decidePermission("media", true, media.allowsMedia([]))).toBe(false);
    await media.sources();
    media.pick("screen:1");
    expect(decidePermission("media", true, media.allowsMedia([]))).toBe(true);
    // Not consumed here: the display-media handler takes the pick.
    expect(media.hasPick()).toBe(true);
    // The pick does not open the camera or microphone.
    expect(media.allowsMedia(["video"])).toBe(false);
    expect(media.allowsMedia(["audio"])).toBe(false);
    expect(media.takeSource()?.id).toBe("screen:1");
    expect(media.allowsMedia([])).toBe(false);
    media.pick("screen:1");
    advance(PICK_MS + 1);
    expect(media.allowsMedia([])).toBe(false);
  });
});
