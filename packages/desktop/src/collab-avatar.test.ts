import { join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  photoAllowed,
  MAX_AVATAR_BYTES,
  avatarRequestUrl,
  avatarTestOrigin,
  avatarUrlForLogin,
  createAvatarCache,
  type AvatarFetch,
  type AvatarResponse,
} from "./collab-avatar.js";

const URL_OK = "https://avatars.githubusercontent.com/u/1?v=4";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const PNG_DATA = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;

function response(over: Partial<AvatarResponse> & { body?: Uint8Array; type?: string } = {}) {
  const headers: Record<string, string> = { "content-type": over.type ?? "image/png" };
  return {
    status: over.status ?? 200,
    ok: over.ok ?? (over.status ?? 200) < 300,
    headers: over.headers ?? { get: (name: string) => headers[name.toLowerCase()] ?? null },
    arrayBuffer: async () => (over.body ?? PNG).slice().buffer as ArrayBuffer,
  } satisfies AvatarResponse;
}

function files() {
  const store = new Map<string, string>();
  return {
    store,
    read: vi.fn(async (path: string) => {
      const v = store.get(path);
      if (v === undefined) throw new Error("ENOENT");
      return v;
    }),
    write: vi.fn(async (path: string, data: string) => {
      store.set(path, data);
    }),
    mkdir: vi.fn(async () => undefined),
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe("avatarUrlForLogin", () => {
  it("builds the GitHub avatars URL for a login and nothing else", () => {
    expect(avatarUrlForLogin("gaber")).toBe("https://avatars.githubusercontent.com/gaber");
    expect(avatarUrlForLogin("@Gaber-Dev")).toBe("https://avatars.githubusercontent.com/gaber-dev");
    for (const bad of [
      "",
      "-x",
      "x-",
      "a--b",
      "a/b",
      "../u/1",
      "a?s=1",
      "a#b",
      "x".repeat(40),
      7,
      null,
    ])
      expect(avatarUrlForLogin(bad)).toBeUndefined();
  });

  it("goes through the same allowlist, redirect rule and cache as my own photo", async () => {
    const fetch = vi.fn<AvatarFetch>(async (url) =>
      url.startsWith("https://avatars.githubusercontent.com/gaber?")
        ? response({
            status: 302,
            headers: {
              get: (n: string) =>
                n === "location" ? "https://avatars.githubusercontent.com/u/9?v=4" : null,
            },
          })
        : response(),
    );
    const cache = createAvatarCache({ fetch, files: files(), dir: "/c" });
    const url = avatarUrlForLogin("gaber")!;
    expect(await cache.get(url)).toBe(PNG_DATA);
    expect(fetch.mock.calls.map(([u]) => u)).toEqual([
      "https://avatars.githubusercontent.com/gaber?s=64",
      "https://avatars.githubusercontent.com/u/9?v=4&s=64",
    ]);
    // Cached: the second ask is answered from memory.
    expect(await cache.get(url)).toBe(PNG_DATA);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("photoAllowed", () => {
  const contacts = [
    { login: "bob", state: "active" },
    { login: "eve", state: "pending-incoming" },
    { login: "mal", state: "blocked" },
  ];
  it("allows the signed-in login and active contacts only", () => {
    expect(photoAllowed("me", "me", contacts)).toBe(true);
    expect(photoAllowed("@Bob", "me", contacts)).toBe(true);
    expect(photoAllowed("eve", "me", contacts)).toBe(false);
    expect(photoAllowed("mal", "me", contacts)).toBe(false);
    expect(photoAllowed("stranger", "me", contacts)).toBe(false);
    expect(photoAllowed("me", undefined, contacts)).toBe(false);
    expect(photoAllowed("../x", "me", contacts)).toBe(false);
    expect(photoAllowed(5, "me", contacts)).toBe(false);
  });
});

describe("avatarRequestUrl", () => {
  it("allows only https on the GitHub avatars host, and asks for 64 px", () => {
    expect(avatarRequestUrl(URL_OK)).toBe("https://avatars.githubusercontent.com/u/1?v=4&s=64");
    expect(avatarRequestUrl("http://avatars.githubusercontent.com/u/1")).toBeUndefined();
    expect(avatarRequestUrl("https://github.com/alice.png")).toBeUndefined();
    expect(avatarRequestUrl("https://avatars.githubusercontent.com.evil.io/u/1")).toBeUndefined();
    expect(avatarRequestUrl("https://x@avatars.githubusercontent.com/u/1")).toBeUndefined();
    expect(avatarRequestUrl("https://avatars.githubusercontent.com:8443/u/1")).toBeUndefined();
    expect(avatarRequestUrl("not a url")).toBeUndefined();
  });

  it("allows the test origin exactly, when one is set", () => {
    expect(avatarRequestUrl("http://127.0.0.1:4567/me.png", "http://127.0.0.1:4567")).toBe(
      "http://127.0.0.1:4567/me.png?s=64",
    );
    expect(
      avatarRequestUrl("http://127.0.0.1:4568/me.png", "http://127.0.0.1:4567"),
    ).toBeUndefined();
  });
});

describe("avatarTestOrigin", () => {
  it("is read only from an unpackaged run, and only for a loopback origin", () => {
    const env = { JARVIS_TEST_AVATAR_ORIGIN: "http://127.0.0.1:4567/x" };
    expect(avatarTestOrigin(env, false)).toBe("http://127.0.0.1:4567");
    expect(avatarTestOrigin(env, true)).toBeUndefined();
    expect(
      avatarTestOrigin({ JARVIS_TEST_AVATAR_ORIGIN: "https://evil.io" }, false),
    ).toBeUndefined();
    expect(avatarTestOrigin({}, false)).toBeUndefined();
  });
});

describe("createAvatarCache", () => {
  it("fetches with manual redirects and a signal, returns a data: URL and caches it on disk", async () => {
    const f = files();
    const fetch = vi.fn<AvatarFetch>(async () => response());
    const cache = createAvatarCache({ fetch, files: f, dir: "/ud/collab-avatars" });
    await expect(cache.get(URL_OK)).resolves.toBe(PNG_DATA);
    expect(fetch).toHaveBeenCalledWith(
      "https://avatars.githubusercontent.com/u/1?v=4&s=64",
      expect.objectContaining({ redirect: "manual", signal: expect.any(AbortSignal) }),
    );
    expect([...f.store.values()]).toEqual([PNG_DATA]);
    expect([...f.store.keys()][0]?.startsWith(join("/ud/collab-avatars") + sep)).toBe(true);
    // Memory: no second fetch this run.
    await expect(cache.get(URL_OK)).resolves.toBe(PNG_DATA);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("shows the disk copy offline", async () => {
    const f = files();
    await createAvatarCache({ fetch: async () => response(), files: f, dir: "/d" }).get(URL_OK);
    const offline = vi.fn<AvatarFetch>(async () => {
      throw new Error("offline");
    });
    const cache = createAvatarCache({ fetch: offline, files: f, dir: "/d" });
    await expect(cache.get(URL_OK)).resolves.toBe(PNG_DATA);
    await flush();
    expect(offline).toHaveBeenCalledTimes(1);
  });

  it("ignores a disk file that is not an allowed data: URL", async () => {
    const f = files();
    const cache0 = createAvatarCache({ fetch: async () => response(), files: f, dir: "/d" });
    await cache0.get(URL_OK);
    const path = [...f.store.keys()][0] as string;
    f.store.set(path, "data:image/svg+xml;base64,PHN2Zz4=");
    const cache = createAvatarCache({
      fetch: async () => {
        throw new Error("offline");
      },
      files: f,
      dir: "/d",
    });
    await expect(cache.get(URL_OK)).resolves.toBeUndefined();
  });

  it.each([
    ["an SVG", response({ type: "image/svg+xml" })],
    ["HTML", response({ type: "text/html" })],
    ["no content type", response({ headers: { get: () => null } })],
    ["a failed status", response({ status: 404 })],
    [
      "a declared size over the cap",
      response({
        headers: {
          get: (n) =>
            n === "content-length"
              ? String(MAX_AVATAR_BYTES + 1)
              : n === "content-type"
                ? "image/png"
                : null,
        },
      }),
    ],
    ["a body over the cap", response({ body: new Uint8Array(MAX_AVATAR_BYTES + 1) })],
    ["an empty body", response({ body: new Uint8Array(0) })],
  ])("refuses %s", async (_name, answer) => {
    const cache = createAvatarCache({ fetch: async () => answer, files: files(), dir: "/d" });
    await expect(cache.get(URL_OK)).resolves.toBeUndefined();
  });

  it("accepts JPEG and WebP, dropping content-type parameters", async () => {
    const bodies: Record<string, Uint8Array> = {
      "image/jpeg; charset=binary": new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]),
      "image/webp": new Uint8Array([...Buffer.from("RIFF"), 1, 2, 3, 4, ...Buffer.from("WEBP")]),
    };
    for (const [type, body] of Object.entries(bodies)) {
      const cache = createAvatarCache({
        fetch: async () => response({ type, body }),
        files: files(),
        dir: "/d",
      });
      expect(await cache.get(URL_OK)).toMatch(/^data:image\/(jpeg|webp);base64,/);
    }
  });

  it("follows a redirect only to an allowed host", async () => {
    const redirect = (location: string) =>
      response({
        status: 302,
        ok: false,
        headers: { get: (n) => (n === "location" ? location : null) },
      });
    const same = vi.fn<AvatarFetch>(async (url) =>
      url.includes("/u/2") ? response() : redirect("/u/2"),
    );
    const ok = createAvatarCache({ fetch: same, files: files(), dir: "/d" });
    await expect(ok.get(URL_OK)).resolves.toBe(PNG_DATA);
    expect(same.mock.calls[1]?.[0]).toBe("https://avatars.githubusercontent.com/u/2?s=64");

    const cross = vi.fn<AvatarFetch>(async () => redirect("https://evil.example/a.png"));
    const no = createAvatarCache({ fetch: cross, files: files(), dir: "/d" });
    await expect(no.get(URL_OK)).resolves.toBeUndefined();
    expect(cross).toHaveBeenCalledTimes(1);
  });

  it("gives up after a few redirects", async () => {
    const loop = vi.fn<AvatarFetch>(async () =>
      response({
        status: 301,
        ok: false,
        headers: { get: (n) => (n === "location" ? "/u/1" : null) },
      }),
    );
    const cache = createAvatarCache({ fetch: loop, files: files(), dir: "/d" });
    await expect(cache.get(URL_OK)).resolves.toBeUndefined();
    expect(loop.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("aborts a slow fetch after the timeout", async () => {
    vi.useFakeTimers();
    try {
      const slow: AvatarFetch = (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      const cache = createAvatarCache({ fetch: slow, files: files(), dir: "/d", timeoutMs: 5000 });
      const pending = cache.get(URL_OK);
      await vi.advanceTimersByTimeAsync(5000);
      await expect(pending).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never fetches a URL off the allowlist", async () => {
    const fetch = vi.fn<AvatarFetch>(async () => response());
    const cache = createAvatarCache({ fetch, files: files(), dir: "/d" });
    await expect(cache.get("https://evil.example/a.png")).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shares one fetch between concurrent asks", async () => {
    const fetch = vi.fn<AvatarFetch>(async () => response());
    const cache = createAvatarCache({ fetch, files: files(), dir: "/d" });
    await Promise.all([cache.get(URL_OK), cache.get(URL_OK)]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("avatar failures", () => {
  const HTML = new TextEncoder().encode("<html>Blocked by WebDefence</html>");

  it("refuses an HTML block page, even one labelled image/png, and never caches it", async () => {
    const f = files();
    const log = vi.fn();
    const html = createAvatarCache({
      fetch: async () => response({ type: "text/html", body: HTML }),
      files: f,
      dir: "/d",
      log,
    });
    expect(await html.get(URL_OK)).toBeUndefined();
    const lying = createAvatarCache({
      fetch: async () => response({ type: "image/png", body: HTML }),
      files: f,
      dir: "/d",
      log,
    });
    expect(await lying.get(URL_OK)).toBeUndefined();
    expect(f.write).not.toHaveBeenCalled();
    expect(log.mock.calls[0]?.[0]).toContain("text/html");
    expect(log.mock.calls[1]?.[0]).toContain("not an image");
  });

  it("retries once on the direct connection when the proxy answers a block page", async () => {
    const direct = vi.fn<AvatarFetch>(async () => response());
    const cache = createAvatarCache({
      fetch: async () => response({ type: "text/html", body: HTML }),
      directFetch: direct,
      files: files(),
      dir: "/d",
    });
    expect(await cache.get(URL_OK)).toBe(PNG_DATA);
    expect(direct).toHaveBeenCalledTimes(1);
  });

  it("does not retry directly when the first fetch worked", async () => {
    const direct = vi.fn<AvatarFetch>(async () => response());
    const cache = createAvatarCache({
      fetch: async () => response(),
      directFetch: direct,
      files: files(),
      dir: "/d",
    });
    expect(await cache.get(URL_OK)).toBe(PNG_DATA);
    expect(direct).not.toHaveBeenCalled();
  });

  it("logs a failure once per photo with both reasons, not on every ask", async () => {
    const log = vi.fn();
    const cache = createAvatarCache({
      fetch: async () => response({ status: 407, ok: false, type: "text/html" }),
      directFetch: async () => {
        throw new Error("offline");
      },
      files: files(),
      dir: "/d",
      log,
    });
    await cache.get(URL_OK);
    await cache.get(URL_OK);
    await cache.get(URL_OK);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toMatch(/407.*direct retry: Error/);
  });

  it("backs off a failing photo: 10 min, then doubling, capped at an hour", async () => {
    let now = 0;
    const fetch = vi.fn<AvatarFetch>(async () => response({ type: "text/html", body: HTML }));
    const cache = createAvatarCache({
      fetch,
      files: files(),
      dir: "/d",
      now: () => now,
    });
    await cache.get(URL_OK);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 9 * 60_000;
    await cache.get(URL_OK);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 10 * 60_000 + 1;
    await cache.get(URL_OK);
    expect(fetch).toHaveBeenCalledTimes(2);
    // The second failure waits 20 minutes.
    now = 10 * 60_000 + 1 + 19 * 60_000;
    await cache.get(URL_OK);
    expect(fetch).toHaveBeenCalledTimes(2);
    now += 2 * 60_000;
    await cache.get(URL_OK);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("serves no photo from the disk that is not an image, and asks the network instead", async () => {
    const f = files();
    const html = Buffer.from("<html>blocked</html>").toString("base64");
    const cache = createAvatarCache({
      fetch: async () => response(),
      files: f,
      dir: "/d",
    });
    // Seed every possible file with a block page labelled as a png.
    f.read.mockResolvedValue(`data:image/png;base64,${html}`);
    expect(await cache.get(URL_OK)).toBe(PNG_DATA);
  });

  it("logs the error's message, not just its name", async () => {
    const log = vi.fn();
    const cache = createAvatarCache({
      fetch: async () => {
        throw new TypeError("net::ERR_PROXY_CONNECTION_FAILED");
      },
      files: files(),
      dir: "/d",
      log,
    });
    await cache.get(URL_OK);
    expect(log.mock.calls[0]?.[0]).toContain("ERR_PROXY_CONNECTION_FAILED");
  });

  it("a forced ask (focus, network back) skips the backoff, at most once a minute", async () => {
    let now = 0;
    const fetch = vi.fn<AvatarFetch>(async () => response({ type: "text/html", body: HTML }));
    const cache = createAvatarCache({ fetch, files: files(), dir: "/d", now: () => now });
    await cache.get(URL_OK);
    expect(fetch).toHaveBeenCalledTimes(1);
    await cache.get(URL_OK);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 1000;
    await cache.get(URL_OK, true);
    expect(fetch).toHaveBeenCalledTimes(2);
    now = 30_000;
    await cache.get(URL_OK, true);
    expect(fetch).toHaveBeenCalledTimes(2);
    now = 62_000;
    await cache.get(URL_OK, true);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
