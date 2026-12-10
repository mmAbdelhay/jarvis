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
// keeps the tinted initials, which is all a missing photo should cost. The body must really be an
// image (content-type image/* and its magic bytes): a proxy's HTML block page is a failure and is
// never cached. A failure through the system proxy is retried once on a direct connection, and
// logged once per photo with the reason.
import { createHash } from "node:crypto";
import { join } from "node:path";

export const AVATAR_HOSTS: readonly string[] = ["avatars.githubusercontent.com"];
export const MAX_AVATAR_BYTES = 256 * 1024;
export const AVATAR_TIMEOUT_MS = 5000;
export const AVATAR_SIZE = 64;
/** After a failed fetch a photo is not asked for again for this long, doubling per failure. */
export const AVATAR_BACKOFF_MS = 10 * 60_000;
/** A focus or network-return retry skips the backoff at most this often per photo. */
const FORCE_GAP_MS = 60_000;
export const AVATAR_BACKOFF_MAX_MS = 60 * 60_000;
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
  /** Retried once when `fetch` fails (a corporate proxy's block page, a PAC that hangs): the same
   *  request on a connection that skips the proxy. Only ever used for the allowlisted hosts. */
  directFetch?: AvatarFetch;
  /** One line per failed login, once per run: why the photo did not load. */
  log?: (message: string) => void;
  /** Test seam for the failure backoff clock. */
  now?: () => number;
};

export type AvatarCache = {
  /** The photo at `avatarUrl` as a data: URL, or undefined. */
  /** `force`: the window came back or the network returned; skips the failure backoff, at most
   *  once a minute per photo. */
  get(avatarUrl: string, force?: boolean): Promise<string | undefined>;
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

/** The image type the bytes really are, by magic number; undefined for anything else (a proxy's
 *  HTML block page above all). */
function sniffImage(bytes: Buffer): "image/png" | "image/jpeg" | "image/webp" | undefined {
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])))
    return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "image/webp";
  return undefined;
}

type Downloaded = { dataUrl: string } | { reason: string };

async function download(
  deps: AvatarCacheDeps,
  doFetch: AvatarFetch,
  first: string,
): Promise<Downloaded> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? AVATAR_TIMEOUT_MS);
  try {
    let url = first;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await doFetch(url, { redirect: "manual", signal: controller.signal });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location === null) return { reason: `status ${response.status} without location` };
        let next: string;
        try {
          next = new URL(location, url).toString();
        } catch {
          return { reason: `status ${response.status} with a bad location` };
        }
        // Only to a host this would have fetched in the first place.
        const allowed = avatarRequestUrl(next, deps.testOrigin);
        if (allowed === undefined) {
          return { reason: `status ${response.status} redirect off the allowlist` };
        }
        url = allowed;
        continue;
      }
      const type = mediaType(response.headers.get("content-type"));
      if (!response.ok)
        return { reason: `status ${response.status}, content-type ${type || "none"}` };
      if (!type.startsWith("image/")) {
        return {
          reason: `status ${response.status}, content-type ${type || "none"} (not an image)`,
        };
      }
      if (!ALLOWED_TYPES.has(type)) return { reason: `content-type ${type} is not allowed` };
      const declared = Number(response.headers.get("content-length") ?? Number.NaN);
      if (Number.isFinite(declared) && declared > MAX_AVATAR_BYTES) {
        return { reason: `declared size ${declared} over the cap` };
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_AVATAR_BYTES) {
        return { reason: `body of ${bytes.byteLength} bytes` };
      }
      const sniffed = sniffImage(bytes);
      if (sniffed === undefined)
        return { reason: `content-type ${type} but the body is not an image` };
      return { dataUrl: `data:${sniffed};base64,${bytes.toString("base64")}` };
    }
    return { reason: "too many redirects" };
  } catch (error) {
    // Offline, timed out, refused.
    return {
      reason:
        error instanceof Error
          ? `${error.name}: ${error.message.slice(0, 120)}`.replace(/[\r\n]+/g, " ")
          : "fetch failed",
    };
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
      if (!isAvatarDataUrl(text)) return undefined;
      // Written before the bytes were checked? A block page labelled as an image is not a photo.
      const bytes = Buffer.from(text.slice(text.indexOf(",") + 1), "base64");
      return sniffImage(bytes) === undefined ? undefined : text;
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

  /** Logged once per URL per run, so a blocked network is one line per contact, not a stream. */
  const logged = new Set<string>();
  /** Photos that failed: no new request before `until`; the wait doubles per failure. */
  const backoff = new Map<string, { until: number; delay: number }>();
  const clock = deps.now ?? Date.now;
  const forcedAt = new Map<string, number>();

  const fetchImage = async (avatarUrl: string, request: string): Promise<string | undefined> => {
    const first = await download(deps, deps.fetch, request);
    if ("dataUrl" in first) {
      backoff.delete(avatarUrl);
      return first.dataUrl;
    }
    let reason = first.reason;
    if (deps.directFetch !== undefined) {
      const second = await download(deps, deps.directFetch, request);
      if ("dataUrl" in second) {
        backoff.delete(avatarUrl);
        return second.dataUrl;
      }
      reason = `${reason}; direct retry: ${second.reason}`;
    }
    const delay = Math.min(
      (backoff.get(avatarUrl)?.delay ?? AVATAR_BACKOFF_MS / 2) * 2,
      AVATAR_BACKOFF_MAX_MS,
    );
    backoff.set(avatarUrl, { until: clock() + delay, delay });
    if (!logged.has(avatarUrl)) {
      logged.add(avatarUrl);
      deps.log?.(`avatar not loaded (${new URL(avatarUrl).pathname}): ${reason}`);
    }
    return undefined;
  };

  const refresh = (avatarUrl: string, request: string): Promise<string | undefined> => {
    const running = inFlight.get(avatarUrl);
    if (running !== undefined) return running;
    refreshed.add(avatarUrl);
    const work = fetchImage(avatarUrl, request)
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
    async get(avatarUrl, force) {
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
      // A photo that just failed is not asked for again until its backoff is over.
      if (force === true && clock() - (forcedAt.get(avatarUrl) ?? -Infinity) >= FORCE_GAP_MS) {
        forcedAt.set(avatarUrl, clock());
        backoff.delete(avatarUrl);
      }
      if ((backoff.get(avatarUrl)?.until ?? 0) > clock()) return undefined;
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
