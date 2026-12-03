// GIFs in people chat (beta 2): GIPHY search and the GIF images themselves, fetched here and
// never by the window. The renderer's CSP stays `img-src 'self' data:`: it gets data: URLs.
//
// What leaves the laptop, and only when the user opens the GIF picker or a chat shows a GIF:
//   - a search (or "trending") goes to api.giphy.com with the user's own API key
//     (`collab.giphyKey` in jarvis.yaml) and the words they typed;
//   - a GIF image is fetched from GIPHY's media hosts (media.giphy.com, media0-9.giphy.com) and
//     nowhere else, whatever a contact's message says: https only, no credentials or port,
//     redirects followed by hand and re-checked, a timeout, a byte cap and an image-type
//     allowlist (GIF and WebP; never SVG).
// Without a key there is no search; GIFs a contact sent still show (no key is needed for those).
import { isGifMediaUrl } from "@jarvis/core";

export const GIPHY_API_BASE = "https://api.giphy.com/v1/gifs";
export const GIF_MAX_BYTES = 8 * 1024 * 1024;
export const GIF_TIMEOUT_MS = 8_000;
export const GIF_QUERY_MAX = 50;
export const GIF_PAGE = 24;
const GIF_CACHE_MAX = 64;
/** The GIF cache also stops at this many bytes of data: URLs. */
export const GIF_CACHE_BYTES = 32 * 1024 * 1024;
const SEARCH_MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const IMAGE_TYPES: ReadonlySet<string> = new Set(["image/gif", "image/webp"]);
const KEY_RE = /^[A-Za-z0-9_-]{1,128}$/;

export type GifResponse = {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
  /** When present, read as a stream and cut off past the cap (never buffered whole). */
  body?: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<void>;
    };
  } | null;
};
export type GifFetch = (
  url: string,
  init: { redirect: "manual"; signal: AbortSignal },
) => Promise<GifResponse>;

export type GifResult = {
  id: string;
  title: string;
  /** The GIF to send: an https URL on GIPHY's media hosts. */
  url: string;
  width: number;
  height: number;
  /** A smaller rendition for the picker grid. */
  preview: string;
};

export type GifSearchResult =
  | { ok: true; results: GifResult[] }
  | { ok: false; reason: "no-key" | "invalid-key" | "failed" };

export type GiphyDeps = {
  fetch: GifFetch;
  /** The user's GIPHY API key (collab.giphyKey); undefined: none. */
  key(): string | undefined;
  /** Test seam: the API base (a fake GIPHY). */
  apiBase?: string;
  timeoutMs?: number;
};

export type Giphy = {
  configured(): boolean;
  /** `query` "" is GIPHY's trending list. */
  search(input: { query: string; offset?: number }): Promise<GifSearchResult>;
  /** A GIF image on GIPHY's media hosts as a data: URL; undefined for anything else. */
  media(url: string): Promise<string | undefined>;
};

export const validGiphyKey = (k: unknown): k is string => typeof k === "string" && KEY_RE.test(k);

const mediaType = (v: string | null): string =>
  ((v ?? "").split(";")[0] ?? "").trim().toLowerCase();

/** A media URL as sent and fetched: https on GIPHY's media hosts, query and fragment dropped
 *  (they only carry GIPHY's tracking ids). Undefined when it is not one. */
export function cleanGifUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > 500 || !isGifMediaUrl(raw)) return undefined;
  const u = new URL(raw);
  u.search = "";
  u.hash = "";
  return u.toString();
}

const dim = (v: unknown): number | undefined => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 4096 ? n : undefined;
};

/** One entry of GIPHY's `data` array, or undefined when any part of it is off. */
export function parseGifEntry(e: unknown): GifResult | undefined {
  if (typeof e !== "object" || e === null) return undefined;
  const o = e as Record<string, unknown>;
  const images = o.images as Record<string, Record<string, unknown> | undefined> | undefined;
  if (typeof o.id !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(o.id) || !images) return undefined;
  const main = images.fixed_height ?? images.downsized ?? images.original;
  const small = images.fixed_width_small ?? images.fixed_height_small ?? main;
  const url = cleanGifUrl(main?.url);
  const preview = cleanGifUrl(small?.url);
  const width = dim(main?.width);
  const height = dim(main?.height);
  if (!url || !preview || !width || !height) return undefined;
  const title = typeof o.title === "string" ? o.title.slice(0, 120) : "";
  return { id: o.id, title, url, width, height, preview };
}

export function createGiphy(deps: GiphyDeps): Giphy {
  const base = deps.apiBase ?? GIPHY_API_BASE;
  const timeoutMs = deps.timeoutMs ?? GIF_TIMEOUT_MS;
  const cache = new Map<string, string>();
  let cacheBytes = 0;
  const remember = (key: string, data: string): void => {
    cache.set(key, data);
    cacheBytes += data.length;
    while (cache.size > GIF_CACHE_MAX || cacheBytes > GIF_CACHE_BYTES) {
      const [k, v] = cache.entries().next().value as [string, string];
      cache.delete(k);
      cacheBytes -= v.length;
    }
  };

  /** The body, or undefined past `max` bytes: a stream is cut off as soon as it goes over. */
  async function readCapped(r: GifResponse, max: number): Promise<Buffer | undefined> {
    const declared = Number(r.headers.get("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > max) return undefined;
    const reader = r.body?.getReader();
    if (reader === undefined) {
      const bytes = Buffer.from(await r.arrayBuffer());
      return bytes.byteLength === 0 || bytes.byteLength > max ? undefined : bytes;
    }
    const parts: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      parts.push(Buffer.from(value));
    }
    return total === 0 ? undefined : Buffer.concat(parts, total);
  }

  async function media(raw: string): Promise<string | undefined> {
    const first = cleanGifUrl(raw);
    if (!first) return undefined;
    const hit = cache.get(first);
    if (hit !== undefined) {
      cache.delete(first);
      cache.set(first, hit);
      return hit;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let url = first;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const r = await deps.fetch(url, { redirect: "manual", signal: controller.signal });
        if (r.status >= 300 && r.status < 400) {
          const location = r.headers.get("location");
          if (location === null) return undefined;
          let next: string | undefined;
          try {
            next = cleanGifUrl(new URL(location, url).toString());
          } catch {
            return undefined;
          }
          // Only to a host it would have fetched in the first place.
          if (!next) return undefined;
          url = next;
          continue;
        }
        if (!r.ok) return undefined;
        const type = mediaType(r.headers.get("content-type"));
        if (!IMAGE_TYPES.has(type)) return undefined;
        const bytes = await readCapped(r, GIF_MAX_BYTES);
        if (!bytes) return undefined;
        const data = `data:${type};base64,${bytes.toString("base64")}`;
        remember(first, data);
        return data;
      }
      return undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    configured: () => validGiphyKey(deps.key()),

    async search({ query, offset }) {
      const key = deps.key();
      if (!validGiphyKey(key)) return { ok: false, reason: "no-key" };
      const q = typeof query === "string" ? [...query.trim()].slice(0, GIF_QUERY_MAX).join("") : "";
      const off =
        typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0
          ? Math.min(offset, 4_999)
          : 0;
      const params = new URLSearchParams({
        api_key: key,
        limit: String(GIF_PAGE),
        offset: String(off),
        rating: "pg-13",
      });
      if (q !== "") params.set("q", q);
      const url = `${base}/${q === "" ? "trending" : "search"}?${params.toString()}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const r = await deps.fetch(url, { redirect: "manual", signal: controller.signal });
        if (r.status === 401 || r.status === 403) return { ok: false, reason: "invalid-key" };
        if (!r.ok) return { ok: false, reason: "failed" };
        if (mediaType(r.headers.get("content-type")) !== "application/json") {
          return { ok: false, reason: "failed" };
        }
        const bytes = await readCapped(r, SEARCH_MAX_BYTES);
        if (!bytes) return { ok: false, reason: "failed" };
        const body = JSON.parse(bytes.toString("utf8")) as { data?: unknown };
        if (!Array.isArray(body.data)) return { ok: false, reason: "failed" };
        const results: GifResult[] = [];
        for (const e of body.data.slice(0, GIF_PAGE)) {
          const g = parseGifEntry(e);
          if (g) results.push(g);
        }
        return { ok: true, results };
      } catch {
        return { ok: false, reason: "failed" };
      } finally {
        clearTimeout(timer);
      }
    },

    media,
  };
}
