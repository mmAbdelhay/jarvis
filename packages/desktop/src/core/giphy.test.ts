import { describe, expect, it, vi } from "vitest";
import {
  cleanGifUrl,
  createGiphy,
  GIF_MAX_BYTES,
  type GifFetch,
  type GifResponse,
  parseGifEntry,
} from "./giphy.js";

// A fake GIPHY: every request is recorded, nothing leaves the process.
function fakeGiphy(routes: Record<string, () => GifResponse>) {
  const seen: string[] = [];
  const fetch: GifFetch = async (url) => {
    seen.push(url);
    const u = new URL(url);
    const route = routes[`${u.origin}${u.pathname}`];
    if (!route) return res(404, "", "text/plain");
    return route();
  };
  return { fetch, seen };
}

function res(
  status: number,
  body: string | Buffer,
  type: string,
  extra: Record<string, string> = {},
) {
  const bytes = typeof body === "string" ? Buffer.from(body) : body;
  const headers: Record<string, string> = { "content-type": type, ...extra };
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  };
}

const GIF = Buffer.from("GIF89a....");
const entry = (
  id: string,
  url = `https://media2.giphy.com/media/${id}/giphy.gif?cid=abc&rid=x`,
) => ({
  id,
  title: "Party",
  images: {
    fixed_height: { url, width: "356", height: "200" },
    fixed_width_small: {
      url: `https://media2.giphy.com/media/${id}/100w.gif`,
      width: "100",
      height: "56",
    },
  },
});

describe("parseGifEntry", () => {
  it("keeps GIPHY media URLs only, without tracking query", () => {
    expect(parseGifEntry(entry("abc"))).toEqual({
      id: "abc",
      title: "Party",
      url: "https://media2.giphy.com/media/abc/giphy.gif",
      width: 356,
      height: 200,
      preview: "https://media2.giphy.com/media/abc/100w.gif",
    });
    expect(parseGifEntry(entry("abc", "https://evil.example/x.gif"))).toBeUndefined();
    expect(parseGifEntry(entry("abc", "javascript:alert(1)"))).toBeUndefined();
    expect(parseGifEntry({ id: "../x", images: {} })).toBeUndefined();
    expect(parseGifEntry(null)).toBeUndefined();
  });
  it("cleanGifUrl refuses other hosts and schemes", () => {
    expect(cleanGifUrl("http://media.giphy.com/x.gif")).toBeUndefined();
    expect(cleanGifUrl("https://giphy.com.evil.com/x.gif")).toBeUndefined();
    expect(cleanGifUrl("https://media.giphy.com/x.gif#y")).toBe("https://media.giphy.com/x.gif");
  });
});

describe("createGiphy", () => {
  it("does not search without a key, and never makes a request", async () => {
    const g = fakeGiphy({});
    const giphy = createGiphy({ fetch: g.fetch, key: () => undefined });
    expect(giphy.configured()).toBe(false);
    expect(await giphy.search({ query: "cat" })).toEqual({ ok: false, reason: "no-key" });
    expect(g.seen).toEqual([]);
  });

  it("searches api.giphy.com with the key and the words, and parses the results", async () => {
    const g = fakeGiphy({
      "https://api.giphy.com/v1/gifs/search": () =>
        res(
          200,
          JSON.stringify({ data: [entry("a1"), { id: "bad" }, entry("b2")] }),
          "application/json",
        ),
      "https://api.giphy.com/v1/gifs/trending": () =>
        res(200, JSON.stringify({ data: [entry("t1")] }), "application/json; charset=utf-8"),
    });
    const giphy = createGiphy({ fetch: g.fetch, key: () => "KEY123" });
    const r = await giphy.search({ query: "  party cat  " });
    expect(r.ok && r.results.map((x) => x.id)).toEqual(["a1", "b2"]);
    const u = new URL(g.seen[0] as string);
    expect(u.host).toBe("api.giphy.com");
    expect(u.searchParams.get("q")).toBe("party cat");
    expect(u.searchParams.get("api_key")).toBe("KEY123");
    const t = await giphy.search({ query: "" });
    expect(t.ok && t.results.map((x) => x.id)).toEqual(["t1"]);
  });

  it("reports a refused key and a failure", async () => {
    const giphy = createGiphy({
      fetch: fakeGiphy({
        "https://api.giphy.com/v1/gifs/search": () => res(403, "{}", "application/json"),
      }).fetch,
      key: () => "KEY",
    });
    expect(await giphy.search({ query: "x" })).toEqual({ ok: false, reason: "invalid-key" });
    const broken = createGiphy({
      fetch: fakeGiphy({
        "https://api.giphy.com/v1/gifs/search": () => res(200, "<html>", "text/html"),
      }).fetch,
      key: () => "KEY",
    });
    expect(await broken.search({ query: "x" })).toEqual({ ok: false, reason: "failed" });
  });

  it("fetches a GIF from GIPHY's media hosts only, as a data: URL", async () => {
    const g = fakeGiphy({
      "https://media2.giphy.com/media/a/giphy.gif": () => res(200, GIF, "image/gif"),
      "https://media2.giphy.com/media/svg/giphy.gif": () => res(200, "<svg/>", "image/svg+xml"),
      "https://media2.giphy.com/media/big/giphy.gif": () =>
        res(200, GIF, "image/gif", { "content-length": String(GIF_MAX_BYTES + 1) }),
      "https://evil.example/x.gif": () => res(200, GIF, "image/gif"),
    });
    const giphy = createGiphy({ fetch: g.fetch, key: () => undefined });
    expect(await giphy.media("https://media2.giphy.com/media/a/giphy.gif")).toBe(
      `data:image/gif;base64,${GIF.toString("base64")}`,
    );
    expect(await giphy.media("https://evil.example/x.gif")).toBeUndefined();
    expect(await giphy.media("http://media2.giphy.com/media/a/giphy.gif")).toBeUndefined();
    expect(await giphy.media("https://media2.giphy.com/media/svg/giphy.gif")).toBeUndefined();
    expect(await giphy.media("https://media2.giphy.com/media/big/giphy.gif")).toBeUndefined();
    expect(g.seen.some((u) => u.includes("evil"))).toBe(false);
    // Cached: a second view makes no request.
    const before = g.seen.length;
    await giphy.media("https://media2.giphy.com/media/a/giphy.gif");
    expect(g.seen.length).toBe(before);
  });

  it("cuts off a streamed GIF past the cap without buffering it whole", async () => {
    let reads = 0;
    const cancel = vi.fn(async () => undefined);
    const chunk = new Uint8Array(1024 * 1024);
    const streamed = {
      ...res(200, "", "image/gif"),
      arrayBuffer: async () => {
        throw new Error("must stream");
      },
      body: {
        getReader: () => ({
          read: async () => {
            reads++;
            return { done: false, value: chunk };
          },
          cancel,
        }),
      },
    };
    const giphy = createGiphy({ fetch: async () => streamed, key: () => undefined });
    expect(await giphy.media("https://media2.giphy.com/media/huge/giphy.gif")).toBeUndefined();
    expect(cancel).toHaveBeenCalled();
    expect(reads).toBe(Math.floor(GIF_MAX_BYTES / chunk.byteLength) + 1);
  });

  it("follows a redirect only to another GIPHY media host", async () => {
    const g = fakeGiphy({
      "https://media1.giphy.com/media/r/giphy.gif": () =>
        res(302, "", "text/plain", { location: "https://media3.giphy.com/media/r/giphy.gif" }),
      "https://media3.giphy.com/media/r/giphy.gif": () => res(200, GIF, "image/gif"),
      "https://media1.giphy.com/media/out/giphy.gif": () =>
        res(302, "", "text/plain", { location: "https://evil.example/steal" }),
    });
    const giphy = createGiphy({ fetch: g.fetch, key: () => undefined });
    expect(await giphy.media("https://media1.giphy.com/media/r/giphy.gif")).toMatch(
      /^data:image\/gif/,
    );
    expect(await giphy.media("https://media1.giphy.com/media/out/giphy.gif")).toBeUndefined();
    expect(g.seen.some((u) => u.includes("evil"))).toBe(false);
  });
});
