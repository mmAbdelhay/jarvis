export type GithubUser = { login: string; name?: string; avatarUrl: string };
export type DeviceCode = {
  userCode: string;
  verificationUri: string;
  deviceCode: string;
  interval: number;
  expiresIn: number;
};

export type GithubErrorKind = "denied" | "expired" | "aborted" | "unreachable" | "http";

export class GithubError extends Error {
  readonly kind: GithubErrorKind;
  constructor(kind: GithubErrorKind, message?: string) {
    super(message ?? kind);
    this.name = "GithubError";
    this.kind = kind;
  }
}

const SCOPE = "read:user write:ssh_signing_key";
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

  async function startDeviceFlow(): Promise<DeviceCode> {
    const r = await loginPost("/device/code", { client_id: deps.clientId, scope: SCOPE });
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
      if (typeof r.access_token === "string") return r.access_token;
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

  return { startDeviceFlow, pollForToken, me, publishSigningKey, signingKeysOf };
}

export type GithubClient = ReturnType<typeof createGithubClient>;
