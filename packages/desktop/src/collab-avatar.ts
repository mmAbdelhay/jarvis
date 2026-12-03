// My GitHub photo for the top bar's avatar (collab:myAvatar, desktop-only).
//
// The renderer's CSP is `img-src 'self' data:`, and stays that way: rather than letting the page
// load a remote image, main fetches the one image it needs here and hands back a `data:` URL.
// Everything about that fetch is narrow on purpose:
//   - https only, to an exact allowlist of hosts (avatars.githubusercontent.com), with a test seam
//     for the e2e fixture's own origin;
//   - redirects are followed by hand and only to a host on the same allowlist;
//   - a 5 s timeout, at most 256 KB, and only PNG / JPEG / WebP (never SVG, which is a document);
//   - a small size (s=64) is asked for.
// The answer is cached per avatarUrl in memory and on disk under userData, so the photo shows
// offline and is not refetched on every window load. Any failure is `undefined`: the renderer then
// keeps the tinted initials, which is all a missing photo should cost.
import { createHash } from "node:crypto";
import { join } from "node:path";

export const AVATAR_HOSTS: readonly string[] = ["avatars.githubusercontent.com"];
export const MAX_AVATAR_BYTES = 256 * 1024;
export const AVATAR_TIMEOUT_MS = 5000;
export const AVATAR_SIZE = 64;
const MAX_REDIRECTS = 3;
const ALLOWED_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp"]);

/** What a fetch needs to return — Electron's `Session.fetch` result satisfies it. */
export type AvatarResponse = {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
};

export type AvatarFetch = (
  url: string,
  init: { redirect: "manual"; signal: AbortSignal },
) => Promise<AvatarResponse>;

export type AvatarFiles = {
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  mkdir(path: string): Promise<void>;
};

export type AvatarCacheDeps = {
  fetch: AvatarFetch;
  files: AvatarFiles;
  /** Where the on-disk cache lives (a folder under userData). */
  dir: string;
  /** Test seam: one extra exact origin (e.g. "http://127.0.0.1:4567") the e2e fixture serves
   *  its avatar from. Unset in a real run. */
  testOrigin?: string;
  timeoutMs?: number;
};

export type AvatarCache = {
  /** The photo at `avatarUrl` as a data: URL, or undefined. */
  get(avatarUrl: string): Promise<string | undefined>;
};

/** A GitHub login as GitHub allows one: 1–39 letters, digits and single inner hyphens. */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/**
 * A contact's photo by GitHub login (collab:avatarFor): GitHub serves it at
 * avatars.githubusercontent.com/<login>, which redirects on the same host to the numbered photo.
 * Undefined for anything that is not a login, so nothing else reaches the URL.
 */
export function avatarUrlForLogin(login: unknown): string | undefined {
  if (typeof login !== "string") return undefined;
  const bare = login.startsWith("@") ? login.slice(1) : login;
  if (!GITHUB_LOGIN.test(bare)) return undefined;
  return `https://${AVATAR_HOSTS[0]}/${bare.toLowerCase()}`;
}

/**
 * Whose photo main may fetch: the signed-in login, and active contacts, nobody else. A name a
 * peer supplied (a room member, a co-edit participant, a pending request) shows initials until
 * that person is an active contact, so no one can make this laptop fetch arbitrary logins.
 */
export function photoAllowed(
  login: unknown,
  self: string | undefined,
  contacts: readonly { login: string; state: string }[],
): boolean {
  if (typeof login !== "string") return false;
  const bare = (login.startsWith("@") ? login.slice(1) : login).toLowerCase();
  if (!GITHUB_LOGIN.test(bare)) return false;
  if (self !== undefined && bare === self.toLowerCase()) return true;
  return contacts.some((c) => c.state === "active" && c.login.toLowerCase() === bare);
}

/** The URL to request for `raw`, or undefined if it is not one we may fetch. */
export function avatarRequestUrl(raw: string, testOrigin?: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.username !== "" || url.password !== "") return undefined;
  const allowed =
    (url.protocol === "https:" && url.port === "" && AVATAR_HOSTS.includes(url.hostname)) ||
    (testOrigin !== undefined && testOrigin !== "" && url.origin === testOrigin);
  if (!allowed) return undefined;
  url.hash = "";
  url.searchParams.set("s", String(AVATAR_SIZE));
  return url.toString();
}

function mediaType(contentType: string | null): string {
  return ((contentType ?? "").split(";")[0] ?? "").trim().toLowerCase();
}

/** A cached value is a data: URL of an allowed type, and nothing else. */
function isAvatarDataUrl(value: string): boolean {
  return /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(value);
}

async function download(deps: AvatarCacheDeps, first: string): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? AVATAR_TIMEOUT_MS);
  try {
    let url = first;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await deps.fetch(url, { redirect: "manual", signal: controller.signal });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location === null) return undefined;
        let next: string;
        try {
          next = new URL(location, url).toString();
        } catch {
          return undefined;
        }
        // Only to a host this would have fetched in the first place.
        const allowed = avatarRequestUrl(next, deps.testOrigin);
        if (allowed === undefined) return undefined;
        url = allowed;
        continue;
      }
      if (!response.ok) return undefined;
      const type = mediaType(response.headers.get("content-type"));
      if (!ALLOWED_TYPES.has(type)) return undefined;
      const declared = Number(response.headers.get("content-length") ?? Number.NaN);
      if (Number.isFinite(declared) && declared > MAX_AVATAR_BYTES) return undefined;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_AVATAR_BYTES) return undefined;
      return `data:${type};base64,${bytes.toString("base64")}`;
    }
    return undefined;
  } catch {
    // Offline, timed out, refused.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export function createAvatarCache(deps: AvatarCacheDeps): AvatarCache {
  const memory = new Map<string, string>();
  const inFlight = new Map<string, Promise<string | undefined>>();
  /** Fetched (or tried) this run: a cached photo is refreshed once per launch, not per call. */
  const refreshed = new Set<string>();

  const fileFor = (avatarUrl: string): string =>
    join(deps.dir, `${createHash("sha256").update(avatarUrl).digest("hex").slice(0, 32)}.txt`);

  const readDisk = async (avatarUrl: string): Promise<string | undefined> => {
    try {
      const text = (await deps.files.read(fileFor(avatarUrl))).trim();
      return isAvatarDataUrl(text) ? text : undefined;
    } catch {
      return undefined;
    }
  };

  const writeDisk = async (avatarUrl: string, dataUrl: string): Promise<void> => {
    try {
      await deps.files.mkdir(deps.dir);
      await deps.files.write(fileFor(avatarUrl), dataUrl);
    } catch {
      // A cache that cannot be written is only a cache.
    }
  };

  const refresh = (avatarUrl: string, request: string): Promise<string | undefined> => {
    const running = inFlight.get(avatarUrl);
    if (running !== undefined) return running;
    refreshed.add(avatarUrl);
    const work = download(deps, request)
      .then(async (dataUrl) => {
        if (dataUrl !== undefined) {
          memory.set(avatarUrl, dataUrl);
          await writeDisk(avatarUrl, dataUrl);
        }
        return dataUrl ?? memory.get(avatarUrl);
      })
      .finally(() => inFlight.delete(avatarUrl));
    inFlight.set(avatarUrl, work);
    return work;
  };

  return {
    async get(avatarUrl) {
      if (typeof avatarUrl !== "string" || avatarUrl.length > 2048) return undefined;
      const request = avatarRequestUrl(avatarUrl, deps.testOrigin);
      if (request === undefined) return undefined;
      const known = memory.get(avatarUrl);
      if (known !== undefined) {
        if (!refreshed.has(avatarUrl)) void refresh(avatarUrl, request);
        return known;
      }
      const onDisk = await readDisk(avatarUrl);
      if (onDisk !== undefined) {
        memory.set(avatarUrl, onDisk);
        // Shown at once (offline too); a changed photo arrives on the next ask.
        if (!refreshed.has(avatarUrl)) void refresh(avatarUrl, request);
        return onDisk;
      }
      return refresh(avatarUrl, request);
    },
  };
}

/** The e2e fixture's seam, read only from an unpackaged run (updater.ts devOverrides' rule):
 *  JARVIS_TEST_AVATAR_ORIGIN names one loopback origin the avatar may also come from. */
export function avatarTestOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string | undefined {
  if (packaged) return undefined;
  const raw = env["JARVIS_TEST_AVATAR_ORIGIN"];
  if (raw === undefined || raw === "") return undefined;
  try {
    const url = new URL(raw);
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    return loopback && (url.protocol === "http:" || url.protocol === "https:")
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}
