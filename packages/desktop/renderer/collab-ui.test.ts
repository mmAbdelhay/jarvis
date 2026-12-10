// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  avatar,
  badge,
  bdi,
  initialsOf,
  PHOTO_RETRY_MS,
  presenceDot,
  relativeSeen,
  retryMissingPhotos,
  setAvatarPhotoLoader,
  tintFor,
} from "./collab-ui.js";

describe("tintFor", () => {
  it("is stable per login, case-insensitive, and one of three tints", () => {
    expect(tintFor("bob")).toBe(tintFor("bob"));
    expect(tintFor("Bob")).toBe(tintFor("bob"));
    const seen = new Set(
      ["alice", "bob", "sara", "dave", "erin", "frank", "gus", "hal"].map(tintFor),
    );
    for (const t of seen) expect([0, 1, 2]).toContain(t);
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("initialsOf", () => {
  it("uses the first letter of the display name, else the login, uppercased", () => {
    expect(initialsOf("bob", "Bob Test")).toBe("B");
    expect(initialsOf("sara")).toBe("S");
    expect(initialsOf("@sara", "")).toBe("S");
    expect(initialsOf("x", "علي")).toBe("ع");
  });
});

describe("avatar", () => {
  it("renders initials on a tint with no image, and a labelled presence dot", () => {
    const el = avatar("bob", { name: "Bob Test", size: "sm", presence: "online" });
    expect(el.textContent).toBe("B");
    expect(el.querySelector("img")).toBeNull();
    expect(el.className).toContain("collab-av--sm");
    expect(el.className).toContain(`collab-av--t${tintFor("bob")}`);
    expect(el.querySelector(".collab-dot")?.getAttribute("aria-label")).toBe("online");
  });

  it("has no dot without a presence", () => {
    expect(avatar("bob").querySelector(".collab-dot")).toBeNull();
  });
});

describe("presenceDot", () => {
  it("always carries a text label", () => {
    expect(presenceDot("online").getAttribute("title")).toBe("online");
    expect(presenceDot("offline").getAttribute("aria-label")).toBe("offline");
    expect(presenceDot("connecting").getAttribute("aria-label")).toBe("connecting");
  });
});

describe("badge", () => {
  it("shows the number, caps at 99+, and is hidden at 0", () => {
    expect(badge(3).textContent).toBe("3");
    expect(badge(120).textContent).toBe("99+");
    expect(badge(0).hidden).toBe(true);
    expect(badge(3).hidden).toBe(false);
  });
});

describe("bdi", () => {
  it("wraps text in a bdi element as text, not markup", () => {
    const el = bdi("<b>@bob</b>");
    expect(el.tagName).toBe("BDI");
    expect(el.textContent).toBe("<b>@bob</b>");
    expect(el.querySelector("b")).toBeNull();
  });
});

describe("relativeSeen", () => {
  it("formats a past time compactly", () => {
    const now = 10_000_000_000;
    expect(relativeSeen(now - 5_000, now)).toBe("just now");
    expect(relativeSeen(now - 2 * 3_600_000, now)).toBe("2h ago");
  });
});

describe("avatar photos by login", () => {
  const PHOTO = "data:image/png;base64,AAAA";
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  afterEach(() => {
    setAvatarPhotoLoader(undefined);
    document.body.replaceChildren();
  });

  it("keeps the initials only, with no loader", () => {
    const a = avatar("gaber");
    expect(a.querySelector("img")).toBeNull();
    expect(a.textContent).toBe("G");
  });

  it("asks main once per login and lays the photo on every avatar of that login", async () => {
    const loader = vi.fn(async (login: string) => (login === "gaber" ? PHOTO : undefined));
    setAvatarPhotoLoader(loader);
    const one = avatar("Gaber");
    const two = avatar("@gaber", { size: "sm" });
    const other = avatar("sara");
    document.body.append(one, two, other);
    await flush();
    expect(loader.mock.calls).toEqual([["gaber"], ["sara"]]);
    expect(one.querySelector("img")?.getAttribute("src")).toBe(PHOTO);
    expect(two.querySelector("img")?.getAttribute("src")).toBe(PHOTO);
    // Initials stay underneath as the fallback.
    expect(one.textContent).toBe("G");
    expect(other.querySelector("img")).toBeNull();
    // Later avatars get it at once from the cache; a miss is not asked again.
    const three = avatar("gaber");
    avatar("sara");
    expect(three.querySelector("img")?.getAttribute("src")).toBe(PHOTO);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("never puts anything but a data: image in an <img>", async () => {
    setAvatarPhotoLoader(async () => "https://avatars.githubusercontent.com/u/1");
    const a = avatar("gaber");
    document.body.append(a);
    await flush();
    expect(a.querySelector("img")).toBeNull();
    setAvatarPhotoLoader(async () => {
      throw new Error("offline");
    });
    const b = avatar("gaber");
    document.body.append(b);
    await flush();
    expect(b.querySelector("img")).toBeNull();
  });

  it("remembers a miss for ten minutes only, then asks again", async () => {
    vi.useFakeTimers();
    try {
      let up = false;
      const loader = vi.fn(async () => (up ? PHOTO : undefined));
      setAvatarPhotoLoader(loader);
      document.body.append(avatar("gaber"));
      await flush();
      document.body.append(avatar("gaber"));
      expect(loader).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(PHOTO_RETRY_MS + 1);
      up = true;
      const later = avatar("gaber");
      document.body.append(later);
      await flush();
      expect(loader).toHaveBeenCalledTimes(2);
      expect(later.querySelector("img")?.getAttribute("src")).toBe(PHOTO);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks again for avatars still on initials when the window regains focus or reconnects", async () => {
    vi.useFakeTimers();
    try {
      let up = false;
      const loader = vi.fn(async () => (up ? PHOTO : undefined));
      setAvatarPhotoLoader(loader);
      const a = avatar("gaber");
      document.body.append(a);
      await flush();
      // A focus right after the miss is a burst, not a retry.
      window.dispatchEvent(new Event("focus"));
      expect(loader).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(70_000);
      up = true;
      window.dispatchEvent(new Event("focus"));
      await flush();
      expect(loader).toHaveBeenLastCalledWith("gaber", true);
      expect(a.querySelector("img")?.getAttribute("src")).toBe(PHOTO);
      // Back online retries at once.
      setAvatarPhotoLoader(loader);
      up = false;
      const b = avatar("sara");
      document.body.append(b);
      await flush();
      up = true;
      window.dispatchEvent(new Event("online"));
      await flush();
      expect(b.querySelector("img")?.getAttribute("src")).toBe(PHOTO);
      retryMissingPhotos();
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a photo that fails to draw as a miss that expires, not a success", async () => {
    vi.useFakeTimers();
    try {
      const loader = vi.fn(async () => PHOTO);
      setAvatarPhotoLoader(loader);
      const a = avatar("gaber");
      document.body.append(a);
      await flush();
      a.querySelector("img")?.dispatchEvent(new Event("error"));
      expect(a.querySelector("img")).toBeNull();
      vi.advanceTimersByTime(PHOTO_RETRY_MS + 1);
      document.body.append(avatar("gaber"));
      await flush();
      expect(loader).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
