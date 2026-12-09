export type GithubUser = { login: string; name?: string; avatarUrl: string };
export type DeviceCode = {
  userCode: string;
  verificationUri: string;
  deviceCode: string;
  interval: number;
  expiresIn: number;
};

export type GithubErrorKind =
  | "denied"
  | "expired"
  | "aborted"
  | "unreachable"
  | "http"
  /** GitHub's rate limit is spent (or nearly): `resetAt` says when it refills. */
  | "rate-limited";

export class GithubError extends Error {
  readonly kind: GithubErrorKind;
  /** For "rate-limited": when the quota refills (ms), when GitHub said. */
  readonly resetAt: number | undefined;
  constructor(kind: GithubErrorKind, message?: string, resetAt?: number) {
    super(message ?? kind);
    this.name = "GithubError";
    this.kind = kind;
    this.resetAt = resetAt;
  }
}

/** A follower or someone followed: GitHub's lists carry the login and avatar only. */
export type GithubPerson = { login: string; avatarUrl?: string };
/** A token plus the scopes GitHub granted it (the token response's `scope`). */
export type GithubGrant = { token: string; scopes: string[] };

/** What sign-in asks for. */
export const SIGN_IN_SCOPE = "read:user write:ssh_signing_key";
/** "Let people find me on GitHub" asks for this too, and only when it is switched on. */
export const GIST_SCOPE = "gist";
const SCOPE = SIGN_IN_SCOPE;
/** Paged lists stop here (followers, following). */
export const PEOPLE_CAP = 500;
/** Calls this many requests short of the limit are refused: contact key checks share the quota. */
const RATE_HEADROOM = 50;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const GIST_ID_RE = /^[0-9a-f]{1,64}$/i;
const DEFAULT_API = "https://api.github.com";
const DEFAULT_LOGIN = "https://github.com/login";
const CACHE_TTL_MS = 600_000;

export function createGithubClient(deps: {
  fetch: typeof fetch;
  clientId: string;
  /** Test-only endpoint overrides (collab.githubApiBase / githubLoginBase). */
  apiBase?: string;
  loginBase?: string;
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}) {
  const API = deps.apiBase ?? DEFAULT_API;
  const LOGIN = deps.loginBase ?? DEFAULT_LOGIN;
  const keyCache = new Map<string, { at: number; keys: string[] }>();

  function headers(isLogin: boolean, token?: string): Record<string, string> {
    return {
      Accept: isLogin ? "application/json" : "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "jarvis-desktop",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }

  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await deps.fetch(url, init);
    } catch (err) {
      throw new GithubError("unreachable", err instanceof Error ? err.message : String(err));
    }
  }

  async function loginPost(
    path: string,
    params: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const res = await send(`${LOGIN}${path}`, {
      method: "POST",
      headers: { ...headers(true), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
    if (!res.ok) throw new GithubError("http", `GitHub ${path} failed: HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  /** `scope` defaults to sign-in's; "Let people find me" passes sign-in's plus `gist`. */
  async function startDeviceFlow(scope: string = SCOPE): Promise<DeviceCode> {
    const r = await loginPost("/device/code", { client_id: deps.clientId, scope });
    if (typeof r.error === "string")
      throw new GithubError("http", `GitHub device code: ${r.error}`);
    return {
      userCode: String(r.user_code),
      verificationUri: String(r.verification_uri),
      deviceCode: String(r.device_code),
      interval:
        Number.isFinite(Number(r.interval)) && Number(r.interval) > 0 ? Number(r.interval) : 5,
      expiresIn: Number(r.expires_in),
    };
  }

  async function pollForToken(code: DeviceCode, signal?: AbortSignal): Promise<string> {
    return (await pollForGrant(code, signal)).token;
  }

  /** pollForToken, with the scopes GitHub granted (empty when it did not say). */
  async function pollForGrant(code: DeviceCode, signal?: AbortSignal): Promise<GithubGrant> {
    let intervalMs = code.interval * 1000;
    const deadline = deps.now() + code.expiresIn * 1000;
    for (;;) {
      if (signal?.aborted) throw new GithubError("aborted");
      try {
        await deps.sleep(intervalMs, signal);
      } catch {
        throw new GithubError("aborted");
      }
      if (signal?.aborted) throw new GithubError("aborted");
      const r = await loginPost("/oauth/access_token", {
        client_id: deps.clientId,
        device_code: code.deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      });
      if (typeof r.access_token === "string") {
        const scopes =
          typeof r.scope === "string"
            ? r.scope
                .split(/[\s,]+/)
                .map((x) => x.trim())
                .filter((x) => x !== "")
            : [];
        return { token: r.access_token, scopes };
      }
      switch (r.error) {
        case "authorization_pending":
          break;
        case "slow_down":
          intervalMs += 5000;
          break;
        case "expired_token":
          throw new GithubError("expired");
        case "access_denied":
          throw new GithubError("denied");
        default:
          throw new GithubError("http", `GitHub token error: ${String(r.error)}`);
      }
      if (deps.now() >= deadline) throw new GithubError("expired");
    }
  }

  async function me(token: string): Promise<GithubUser> {
    const res = await send(`${API}/user`, { headers: headers(false, token) });
    if (!res.ok) throw new GithubError("http", `GitHub /user failed: HTTP ${res.status}`);
    const j = (await res.json()) as { login: string; name?: string | null; avatar_url: string };
    return {
      login: j.login,
      ...(j.name ? { name: j.name } : {}),
      avatarUrl: j.avatar_url,
    };
  }

  async function publishSigningKey(
    token: string,
    title: string,
    publicSsh: string,
  ): Promise<"published" | "already-published"> {
    const res = await send(`${API}/user/ssh_signing_keys`, {
      method: "POST",
      headers: { ...headers(false, token), "Content-Type": "application/json" },
      body: JSON.stringify({ title, key: publicSsh }),
    });
    if (res.ok) return "published";
    const text = await res.text().catch(() => "");
    if (res.status === 422 && /already/i.test(text)) return "already-published";
    throw new GithubError("http", `GitHub publish key failed: HTTP ${res.status}`);
  }

  /**
   * `token` (the signed-in user's OAuth token) only buys the authenticated rate
   * quota. It goes to `API` and nowhere else: GitHub's API, or the test-only
   * collab.githubApiBase.
   */
  async function signingKeysOf(
    login: string,
    opts: { fresh?: boolean; token?: string } = {},
  ): Promise<string[]> {
    const id = login.toLowerCase();
    const hit = keyCache.get(id);
    if (!opts.fresh && hit && deps.now() - hit.at < CACHE_TTL_MS) return hit.keys;
    const res = await send(
      `${API}/users/${encodeURIComponent(login)}/ssh_signing_keys?per_page=100`,
      {
        headers: headers(false, opts.token),
      },
    );
    let keys: string[];
    if (res.status === 404) keys = [];
    else if (res.status === 403 || res.status === 429 || res.status >= 500) {
      throw new GithubError("unreachable", `GitHub keys lookup: HTTP ${res.status}`);
    } else if (!res.ok) {
      throw new GithubError("http", `GitHub keys lookup failed: HTTP ${res.status}`);
    } else {
      const j = (await res.json()) as { key: string }[];
      keys = j.map((k) => k.key);
    }
    keyCache.set(id, { at: deps.now(), keys });
    return keys;
  }

  // ---- people and gists ("Let people find me on GitHub") -------------------------------------

  /** Refuses (rate-limited) once GitHub says the quota is spent or nearly so. `limitedUntil`
   *  is the soft stop (headroom kept for contact key checks); `exhaustedUntil` the hard one
   *  (GitHub answered 403/429 for the limit), which every call honours. */
  let limitedUntil = 0;
  let exhaustedUntil = 0;
  const rateLimited = (): GithubError =>
    new GithubError(
      "rate-limited",
      "GitHub rate limit reached",
      Math.max(limitedUntil, exhaustedUntil) || undefined,
    );

  function noteRate(res: Response): void {
    const remaining = Number(res.headers.get("x-ratelimit-remaining"));
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    if (res.headers.get("x-ratelimit-remaining") === null || !Number.isFinite(remaining)) return;
    const limit = Number(res.headers.get("x-ratelimit-limit"));
    const headroom =
      Number.isFinite(limit) && limit > 0 ? Math.min(RATE_HEADROOM, Math.floor(limit / 10)) : 0;
    if (remaining <= headroom) {
      limitedUntil = Number.isFinite(reset) && reset > 0 ? reset * 1000 : deps.now() + 60_000;
    }
  }

  /** An API GET or write that honours the rate limit. 403/429 with no quota left is "rate-limited". */
  async function api(
    path: string,
    token: string | undefined,
    init: { method?: string; body?: unknown; ignoreHeadroom?: boolean } = {},
  ): Promise<Response> {
    if (exhaustedUntil > deps.now()) throw rateLimited();
    // Taking our card down must not wait for the soft stop: only a spent quota stops it.
    if (!init.ignoreHeadroom && limitedUntil > deps.now()) throw rateLimited();
    const res = await send(`${API}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...headers(false, token),
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    noteRate(res);
    if (
      (res.status === 403 || res.status === 429) &&
      (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after"))
    ) {
      const retry = Number(res.headers.get("retry-after"));
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      if (exhaustedUntil <= deps.now()) {
        exhaustedUntil =
          Number.isFinite(retry) && retry > 0
            ? deps.now() + retry * 1000
            : Number.isFinite(reset) && reset > 0
              ? reset * 1000
              : deps.now() + 60_000;
      }
      throw rateLimited();
    }
    return res;
  }

  async function okJson(res: Response, what: string): Promise<unknown> {
    if (!res.ok) throw new GithubError("http", `GitHub ${what} failed: HTTP ${res.status}`);
    return res.json();
  }

  /** `/users/{login}/followers` or `/following`, 100 a page, at most PEOPLE_CAP people. */
  async function people(
    login: string,
    which: "followers" | "following",
    token?: string,
  ): Promise<GithubPerson[]> {
    const out: GithubPerson[] = [];
    const seen = new Set<string>();
    for (let page = 1; out.length < PEOPLE_CAP && page <= PEOPLE_CAP / 100; page++) {
      const res = await api(
        `/users/${encodeURIComponent(login)}/${which}?per_page=100&page=${page}`,
        token,
      );
      const j = await okJson(res, which);
      if (!Array.isArray(j)) break;
      for (const raw of j) {
        if (typeof raw !== "object" || raw === null) continue;
        const { login: l, avatar_url: a } = raw as { login?: unknown; avatar_url?: unknown };
        if (typeof l !== "string" || !LOGIN_RE.test(l) || seen.has(l.toLowerCase())) continue;
        seen.add(l.toLowerCase());
        out.push({ login: l, ...(typeof a === "string" ? { avatarUrl: a } : {}) });
        if (out.length >= PEOPLE_CAP) break;
      }
      const link = res.headers.get("link") ?? "";
      if (j.length < 100 || (link !== "" && !/rel="next"/.test(link))) break;
    }
    return out;
  }

  /** Does `a` follow `b`? (public: 204 yes, 404 no). */
  async function follows(a: string, b: string, token?: string): Promise<boolean> {
    const res = await api(
      `/users/${encodeURIComponent(a)}/following/${encodeURIComponent(b)}`,
      token,
    );
    if (res.status === 204) return true;
    if (res.status === 404) return false;
    throw new GithubError("http", `GitHub follow check failed: HTTP ${res.status}`);
  }

  /** The id of `login`'s public gist holding `file` (its first 100 gists), else undefined. */
  async function findGist(
    login: string,
    file: string,
    token?: string,
  ): Promise<string | undefined> {
    const res = await api(`/users/${encodeURIComponent(login)}/gists?per_page=100`, token);
    if (res.status === 404) return undefined;
    const j = await okJson(res, "gists");
    if (!Array.isArray(j)) return undefined;
    for (const g of j) {
      if (typeof g !== "object" || g === null) continue;
      const { id, files, owner } = g as { id?: unknown; files?: unknown; owner?: unknown };
      if (typeof id !== "string" || !GIST_ID_RE.test(id)) continue;
      if (typeof files !== "object" || files === null || !(file in files)) continue;
      // A gist listed under someone else is not theirs to vouch for (forks list the forker).
      const ownerLogin = (owner as { login?: unknown } | null)?.login;
      if (typeof ownerLogin === "string" && ownerLogin.toLowerCase() !== login.toLowerCase())
        continue;
      return id;
    }
    return undefined;
  }

  /** One file of a gist, read through the API (never the raw host). Undefined when absent or
   *  truncated (a card is small). */
  async function gistFile(
    id: string,
    file: string,
    token?: string,
  ): Promise<{ owner?: string; content: string } | undefined> {
    if (!GIST_ID_RE.test(id)) return undefined;
    const res = await api(`/gists/${id}`, token);
    if (res.status === 404) return undefined;
    const j = (await okJson(res, "gist")) as {
      files?: Record<string, { content?: unknown; truncated?: unknown }>;
      owner?: { login?: unknown };
    };
    const f = j.files?.[file];
    if (!f || typeof f.content !== "string" || f.truncated === true) return undefined;
    const owner = j.owner?.login;
    return { ...(typeof owner === "string" ? { owner } : {}), content: f.content };
  }

  /** Creates a public gist; returns its id and page URL. */
  async function createGist(
    token: string,
    gist: { description: string; files: Record<string, string> },
  ): Promise<{ id: string; url: string }> {
    const res = await api("/gists", token, {
      method: "POST",
      body: {
        description: gist.description,
        public: true,
        files: Object.fromEntries(Object.entries(gist.files).map(([k, v]) => [k, { content: v }])),
      },
    });
    const j = (await okJson(res, "create gist")) as { id?: unknown; html_url?: unknown };
    if (typeof j.id !== "string" || !GIST_ID_RE.test(j.id))
      throw new GithubError("http", "GitHub create gist: no id");
    return { id: j.id, url: typeof j.html_url === "string" ? j.html_url : "" };
  }

  /** Rewrites a gist's files; "missing" when it is gone (deleted on GitHub). */
  async function updateGist(
    token: string,
    id: string,
    files: Record<string, string>,
  ): Promise<{ url: string } | "missing"> {
    if (!GIST_ID_RE.test(id)) return "missing";
    const res = await api(`/gists/${id}`, token, {
      method: "PATCH",
      body: {
        files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, { content: v }])),
      },
    });
    if (res.status === 404) return "missing";
    const j = (await okJson(res, "update gist")) as { html_url?: unknown };
    return { url: typeof j.html_url === "string" ? j.html_url : "" };
  }

  /** Deletes a gist: "deleted", or "not-found" (GitHub answers 404 both for a gist already gone
   *  and for a token without the gist scope: only the caller knows which). */
  async function deleteGist(token: string, id: string): Promise<"deleted" | "not-found"> {
    if (!GIST_ID_RE.test(id)) return "not-found";
    const res = await api(`/gists/${id}`, token, { method: "DELETE", ignoreHeadroom: true });
    if (res.ok) return "deleted";
    if (res.status === 404) return "not-found";
    throw new GithubError("http", `GitHub delete gist failed: HTTP ${res.status}`);
  }

  return {
    startDeviceFlow,
    pollForToken,
    pollForGrant,
    me,
    publishSigningKey,
    signingKeysOf,
    people,
    follows,
    findGist,
    gistFile,
    createGist,
    updateGist,
    deleteGist,
  };
}

export type GithubClient = ReturnType<typeof createGithubClient>;
