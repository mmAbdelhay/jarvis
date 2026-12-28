import { describe, expect, it, vi } from "vitest";
import { checkForUpdate, isNewer, RELEASES_API, RELEASES_LIST_API } from "./update-check.js";

const reply = (body: unknown, ok = true) => vi.fn(async () => ({ ok, json: async () => body }));

describe("isNewer", () => {
  it("compares release versions part by part", () => {
    expect(isNewer("0.1.6", "0.1.5")).toBe(true);
    expect(isNewer("v0.2.0", "0.1.9")).toBe(true);
    expect(isNewer("0.1.10", "0.1.9")).toBe(true);
    expect(isNewer("0.1.5", "0.1.5")).toBe(false);
    expect(isNewer("0.1.4", "0.1.5")).toBe(false);
    expect(isNewer("nonsense", "0.1.5")).toBe(false);
  });
});

describe("checkForUpdate", () => {
  it("asks GitHub's releases API once, and names a newer release with its page", async () => {
    const fetch = reply({
      tag_name: "v0.1.6",
      html_url: "https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.6",
    });
    expect(await checkForUpdate({ current: "0.1.5", fetch })).toEqual({
      kind: "newer",
      current: "0.1.5",
      latest: "0.1.6",
      url: "https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.6",
      notes: "",
      assets: [],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(RELEASES_API, expect.anything());
  });

  it("says current when the latest release is this one", async () => {
    const fetch = reply({
      tag_name: "v0.1.5",
      html_url: "https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.5",
    });
    expect(await checkForUpdate({ current: "0.1.5", fetch })).toEqual({
      kind: "current",
      current: "0.1.5",
    });
  });

  it("fails rather than offering a link anywhere but the project's release pages", async () => {
    const elsewhere = reply({ tag_name: "v9.0.0", html_url: "https://evil.example/releases/x" });
    expect((await checkForUpdate({ current: "0.1.5", fetch: elsewhere })).kind).toBe("failed");
    expect((await checkForUpdate({ current: "0.1.5", fetch: reply({}, false) })).kind).toBe(
      "failed",
    );
    const offline = vi.fn(async () => {
      throw new Error("offline");
    });
    expect((await checkForUpdate({ current: "0.1.5", fetch: offline })).kind).toBe("failed");
  });

  it("returns a newer release's notes and its downloadable assets", async () => {
    const fetch = reply({
      tag_name: "v0.1.9",
      html_url: "https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.9",
      body: "Fixes things.",
      assets: [
        {
          name: "Jarvis-0.1.9-arm64.dmg",
          browser_download_url:
            "https://github.com/mmAbdelhay/jarvis/releases/download/v0.1.9/Jarvis-0.1.9-arm64.dmg",
          size: 123,
        },
        { name: "broken", size: 5 },
        "not an asset",
      ],
    });
    const result = await checkForUpdate({ current: "0.1.8", fetch });
    expect(result).toMatchObject({
      kind: "newer",
      notes: "Fixes things.",
      assets: [
        {
          name: "Jarvis-0.1.9-arm64.dmg",
          url: "https://github.com/mmAbdelhay/jarvis/releases/download/v0.1.9/Jarvis-0.1.9-arm64.dmg",
          size: 123,
        },
      ],
    });
  });

  it("treats missing or malformed assets as none", async () => {
    const page = "https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.9";
    for (const assets of [undefined, null, "x", { name: "a" }]) {
      const fetch = reply({ tag_name: "v0.1.9", html_url: page, assets });
      expect(await checkForUpdate({ current: "0.1.8", fetch })).toMatchObject({ assets: [] });
    }
  });

  it("cuts release notes at 4000 characters", async () => {
    const fetch = reply({
      tag_name: "v0.1.9",
      html_url: "https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.9",
      body: "x".repeat(5000),
    });
    const result = await checkForUpdate({ current: "0.1.8", fetch });
    expect(result.kind === "newer" && result.notes.length).toBe(4000);
  });

  it("asks the given API instead when one is passed", async () => {
    const fetch = reply({
      tag_name: "v0.1.5",
      html_url: "https://github.com/mmAbdelhay/jarvis/releases/tag/v0.1.5",
    });
    await checkForUpdate({ current: "0.1.5", fetch, api: "http://127.0.0.1:4567/latest" });
    expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:4567/latest", expect.anything());
  });

  describe("betas", () => {
    const listed = (version: string, extra: Record<string, unknown> = {}) => ({
      tag_name: `v${version}`,
      html_url: `https://github.com/mmAbdelhay/jarvis/releases/tag/v${version}`,
      draft: false,
      prerelease: version.includes("-"),
      ...extra,
    });

    it("on: asks for the list and offers the newest, beta or final", async () => {
      const fetch = reply([listed("0.5.1"), listed("0.6.0-beta.2"), listed("0.6.0-beta.1")]);
      expect(await checkForUpdate({ current: "0.5.1", betas: true, fetch })).toMatchObject({
        kind: "newer",
        latest: "0.6.0-beta.2",
      });
      expect(fetch).toHaveBeenCalledWith(RELEASES_LIST_API, expect.anything());
      const final = reply([listed("0.6.0"), listed("0.6.0-beta.2")]);
      expect(
        await checkForUpdate({ current: "0.6.0-beta.2", betas: true, fetch: final }),
      ).toMatchObject({ kind: "newer", latest: "0.6.0" });
    });

    it("on: a list with nothing to offer means current; no list means failed", async () => {
      const draft = reply([listed("0.6.0-beta.1", { draft: true }), null, "x"]);
      expect((await checkForUpdate({ current: "0.5.1", betas: true, fetch: draft })).kind).toBe(
        "current",
      );
      const odd = reply({ message: "rate limited" });
      expect((await checkForUpdate({ current: "0.5.1", betas: true, fetch: odd })).kind).toBe(
        "failed",
      );
    });

    it("off: a beta is never offered, even when GitHub calls it the latest", async () => {
      const fetch = reply(listed("0.6.0-beta.1", { prerelease: false }));
      expect((await checkForUpdate({ current: "0.5.1", fetch })).kind).toBe("current");
      expect(fetch).toHaveBeenCalledWith(RELEASES_API, expect.anything());
    });

    it("off: someone already on a beta gets its final release", async () => {
      const fetch = reply(listed("0.6.0"));
      expect(await checkForUpdate({ current: "0.6.0-beta.1", fetch })).toMatchObject({
        kind: "newer",
        latest: "0.6.0",
      });
    });
  });
});
