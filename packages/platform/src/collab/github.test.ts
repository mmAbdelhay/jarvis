import { describe, expect, it } from "vitest";
import { createGithubClient, GithubError, type DeviceCode } from "./github.js";

type Reply = { status?: number; body?: unknown; text?: string } | Error;

function scripted(replies: Reply[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = replies.shift();
    if (!r) throw new Error("no scripted reply");
    if (r instanceof Error) throw r;
    const text = r.text ?? JSON.stringify(r.body ?? {});
    return new Response(text, { status: r.status ?? 200 });
  }) as typeof fetch;
  return { fakeFetch, calls };
}

function hdr(c: { init: RequestInit } | undefined): Record<string, string | undefined> {
  return (c?.init.headers ?? {}) as Record<string, string | undefined>;
}

function make(
  replies: Reply[],
  opts: { t?: { v: number }; apiBase?: string; loginBase?: string } = {},
) {
  const { fakeFetch, calls } = scripted(replies);
  const sleeps: number[] = [];
  const t = opts.t ?? { v: 1_000_000 };
  const client = createGithubClient({
    fetch: fakeFetch,
    clientId: "cid",
    ...(opts.apiBase === undefined ? {} : { apiBase: opts.apiBase }),
    ...(opts.loginBase === undefined ? {} : { loginBase: opts.loginBase }),
    now: () => t.v,
    sleep: async (ms, signal) => {
      sleeps.push(ms);
      if (signal?.aborted) throw new Error("aborted");
    },
  });
  return { client, calls, sleeps, t };
}

const code: DeviceCode = {
  userCode: "AB-CD",
  verificationUri: "https://github.com/login/device",
  deviceCode: "dc",
  interval: 5,
  expiresIn: 900,
};

describe("device flow", () => {
  it("startDeviceFlow requests code with scope", async () => {
    const { client, calls } = make([
      {
        body: {
          device_code: "dc",
          user_code: "AB-CD",
          verification_uri: "https://github.com/login/device",
          interval: 5,
          expires_in: 900,
        },
      },
    ]);
    expect(await client.startDeviceFlow()).toEqual(code);
    expect(calls[0]?.url).toBe("https://github.com/login/device/code");
    expect(String(calls[0]?.init.body)).toContain("read%3Auser+write%3Assh_signing_key");
    expect(hdr(calls[0]).Accept).toBe("application/json");
  });

  it("startDeviceFlow defaults a missing or invalid interval to 5", async () => {
    for (const interval of [undefined, "x", 0]) {
      const { client } = make([
        {
          body: {
            device_code: "dc",
            user_code: "AB-CD",
            verification_uri: "https://github.com/login/device",
            ...(interval === undefined ? {} : { interval }),
            expires_in: 900,
          },
        },
      ]);
      expect((await client.startDeviceFlow()).interval).toBe(5);
    }
  });

  it("happy path: pending, pending, token", async () => {
    const { client, sleeps, calls } = make([
      { body: { error: "authorization_pending" } },
      { body: { error: "authorization_pending" } },
      { body: { access_token: "tok" } },
    ]);
    expect(await client.pollForToken(code)).toBe("tok");
    expect(sleeps).toEqual([5000, 5000, 5000]);
    expect(calls[0]?.url).toBe("https://github.com/login/oauth/access_token");
    expect(String(calls[0]?.init.body)).toContain(
      "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code",
    );
  });

  it("slow_down adds 5 s permanently", async () => {
    const { client, sleeps } = make([
      { body: { error: "slow_down" } },
      { body: { error: "authorization_pending" } },
      { body: { access_token: "tok" } },
    ]);
    await client.pollForToken(code);
    expect(sleeps).toEqual([5000, 10000, 10000]);
  });

  it("expired_token and access_denied map to kinds", async () => {
    const a = make([{ body: { error: "expired_token" } }]);
    await expect(a.client.pollForToken(code)).rejects.toMatchObject({ kind: "expired" });
    const b = make([{ body: { error: "access_denied" } }]);
    await expect(b.client.pollForToken(code)).rejects.toMatchObject({ kind: "denied" });
  });

  it("unknown error is http", async () => {
    const a = make([{ body: { error: "weird" } }]);
    await expect(a.client.pollForToken(code)).rejects.toMatchObject({ kind: "http" });
  });

  it("abort throws aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const { client } = make([]);
    const err = await client.pollForToken(code, ac.signal).catch((e) => e);
    expect(err).toBeInstanceOf(GithubError);
    expect(err.kind).toBe("aborted");
  });
});

describe("me and publish", () => {
  it("me maps avatar and omits null name", async () => {
    const { client, calls } = make([{ body: { login: "Gaber", name: null, avatar_url: "u" } }]);
    const u = await client.me("tok");
    expect(u).toEqual({ login: "Gaber", avatarUrl: "u" });
    expect("name" in u).toBe(false);
    const h = calls[0]?.init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer tok");
    expect(h["X-GitHub-Api-Version"]).toBe("2022-11-28");
    expect(h["User-Agent"]).toBe("jarvis-desktop");
    expect(h.Accept).toBe("application/vnd.github+json");
  });

  it("me keeps name; non-2xx is http with status", async () => {
    const a = make([{ body: { login: "g", name: "G", avatar_url: "u" } }]);
    expect((await a.client.me("t")).name).toBe("G");
    const b = make([{ status: 401, body: {} }]);
    await expect(b.client.me("t")).rejects.toMatchObject({
      kind: "http",
      message: expect.stringContaining("401"),
    });
  });

  it("publish 201 -> published; 422 already -> already-published; other 422 -> http", async () => {
    const a = make([{ status: 201, body: {} }]);
    expect(await a.client.publishSigningKey("t", "T", "ssh-ed25519 AAA")).toBe("published");
    expect(JSON.parse(String(a.calls[0]?.init.body))).toEqual({
      title: "T",
      key: "ssh-ed25519 AAA",
    });
    expect(a.calls[0]?.url).toBe("https://api.github.com/user/ssh_signing_keys");
    const b = make([
      {
        status: 422,
        body: { message: "Validation Failed", errors: [{ message: "key is already in use" }] },
      },
    ]);
    expect(await b.client.publishSigningKey("t", "T", "k")).toBe("already-published");
    const c = make([{ status: 422, body: { message: "bad key" } }]);
    await expect(c.client.publishSigningKey("t", "T", "k")).rejects.toMatchObject({ kind: "http" });
  });
});

describe("signingKeysOf", () => {
  const keys = [{ id: 1, key: "ssh-ed25519 AAA" }];

  it("caches 10 minutes, case-insensitive", async () => {
    const { client, calls, t } = make([{ body: keys }, { body: keys }]);
    expect(await client.signingKeysOf("Gaber")).toEqual(["ssh-ed25519 AAA"]);
    t.v += 599_000;
    await client.signingKeysOf("gaber");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.github.com/users/Gaber/ssh_signing_keys?per_page=100");
    expect(hdr(calls[0]).Authorization).toBeUndefined();
    t.v += 2_000;
    await client.signingKeysOf("gaber");
    expect(calls).toHaveLength(2);
  });

  it("sends the OAuth token only when given, and only to the API base", async () => {
    const { client, calls } = make([{ body: keys }, { body: keys }]);
    await client.signingKeysOf("x", { fresh: true, token: "tok123" });
    await client.signingKeysOf("y", { fresh: true });
    expect(calls[0]?.url.startsWith("https://api.github.com/")).toBe(true);
    expect(hdr(calls[0]).Authorization).toBe("Bearer tok123");
    expect(hdr(calls[1]).Authorization).toBeUndefined();
  });

  it("a token goes to the configured test API base, never to the login base", async () => {
    const { client, calls } = make([{ body: keys }], {
      apiBase: "http://127.0.0.1:9/api",
      loginBase: "http://127.0.0.1:9/login",
    });
    await client.signingKeysOf("x", { token: "tok123" });
    expect(calls[0]?.url.startsWith("http://127.0.0.1:9/api/")).toBe(true);
    expect(hdr(calls[0]).Authorization).toBe("Bearer tok123");
  });

  it("fresh bypasses the cache read but still writes it; asks for 100 per page", async () => {
    const { client, calls } = make([{ body: keys }, { body: [{ id: 2, key: "ssh-ed25519 BBB" }] }]);
    await client.signingKeysOf("x");
    expect(await client.signingKeysOf("x", { fresh: true })).toEqual(["ssh-ed25519 BBB"]);
    expect(await client.signingKeysOf("x")).toEqual(["ssh-ed25519 BBB"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toContain("?per_page=100");
  });

  it("encodes the login", async () => {
    const { client, calls } = make([{ body: [] }]);
    await client.signingKeysOf("a/b");
    expect(calls[0]?.url).toBe("https://api.github.com/users/a%2Fb/ssh_signing_keys?per_page=100");
  });

  it("errors map to unreachable and are not cached; 404 gives []", async () => {
    for (const status of [403, 429, 503]) {
      const { client } = make([{ status }]);
      await expect(client.signingKeysOf("x")).rejects.toMatchObject({ kind: "unreachable" });
    }
    const n = make([new Error("offline"), { body: keys }]);
    await expect(n.client.signingKeysOf("x")).rejects.toMatchObject({ kind: "unreachable" });
    expect(await n.client.signingKeysOf("x")).toEqual(["ssh-ed25519 AAA"]);
    const nf = make([{ status: 404 }]);
    expect(await nf.client.signingKeysOf("x")).toEqual([]);
  });
});

describe("endpoint bases", () => {
  it("uses the given api and login bases", async () => {
    const { client, calls } = make(
      [
        { body: { login: "a", avatar_url: "u" } },
        {
          body: {
            device_code: "dc",
            user_code: "AB-CD",
            verification_uri: "v",
            interval: 5,
            expires_in: 900,
          },
        },
      ],
      { apiBase: "http://127.0.0.1:9/api", loginBase: "http://127.0.0.1:9/login" },
    );
    await client.me("t");
    await client.startDeviceFlow();
    expect(calls[0]?.url).toBe("http://127.0.0.1:9/api/user");
    expect(calls[1]?.url).toBe("http://127.0.0.1:9/login/device/code");
  });
});

describe("people and gists", () => {
  type R = { status?: number; body?: unknown; headers?: Record<string, string> };
  function client(replies: R[] | ((url: string, init: RequestInit) => R), t = { v: 1_000_000 }) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const r = typeof replies === "function" ? replies(String(url), init ?? {}) : replies.shift();
      if (!r) throw new Error("no scripted reply");
      const status = r.status ?? 200;
      const body = status === 204 ? null : JSON.stringify(r.body ?? {});
      return new Response(body, { status, headers: r.headers ?? {} });
    }) as typeof fetch;
    const c = createGithubClient({
      fetch: fakeFetch,
      clientId: "cid",
      apiBase: "http://gh.test",
      now: () => t.v,
      sleep: async () => undefined,
    });
    return { c, calls, t };
  }
  const page = (n: number, from = 0) =>
    Array.from({ length: n }, (_, i) => ({ login: `u${from + i}`, avatar_url: "a" }));

  it("pages followers 100 at a time and stops at a short page", async () => {
    const { c, calls } = client([
      { body: page(100) },
      { body: page(100, 100) },
      { body: page(20, 200) },
    ]);
    const list = await c.people("Alice", "followers", "tok");
    expect(list).toHaveLength(220);
    expect(calls.map((x) => x.url)).toEqual([
      "http://gh.test/users/Alice/followers?per_page=100&page=1",
      "http://gh.test/users/Alice/followers?per_page=100&page=2",
      "http://gh.test/users/Alice/followers?per_page=100&page=3",
    ]);
    expect(hdr(calls[0]).Authorization).toBe("Bearer tok");
  });

  it("caps a list at 500 people and drops malformed logins", async () => {
    const { c, calls } = client((url) => {
      const p = Number(new URL(url).searchParams.get("page"));
      return { body: [...page(100, (p - 1) * 100), { login: "../x" }, { nope: 1 }] };
    });
    const list = await c.people("alice", "following");
    expect(list).toHaveLength(500);
    expect(calls).toHaveLength(5);
    expect(list.some((p) => p.login === "../x")).toBe(false);
  });

  it("stops at GitHub's rate limit and refuses further calls until it refills", async () => {
    const { c, calls, t } = client([
      {
        status: 403,
        body: { message: "API rate limit exceeded" },
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "2000" },
      },
      { body: page(3) },
    ]);
    await expect(c.people("alice", "followers")).rejects.toMatchObject({
      kind: "rate-limited",
      resetAt: 2_000_000,
    });
    await expect(c.follows("a", "b")).rejects.toMatchObject({ kind: "rate-limited" });
    expect(calls).toHaveLength(1);
    t.v = 2_000_001;
    expect(await c.people("alice", "followers")).toHaveLength(3);
  });

  it("keeps headroom: a nearly spent quota stops lookups early", async () => {
    const { c, calls } = client([
      {
        status: 204,
        headers: {
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "40",
          "x-ratelimit-reset": "9999",
        },
      },
    ]);
    expect(await c.follows("a", "b")).toBe(true);
    await expect(c.follows("a", "c")).rejects.toBeInstanceOf(GithubError);
    expect(calls).toHaveLength(1);
  });

  it("follows: 204 is yes, 404 is no, anything else throws", async () => {
    const { c, calls } = client([{ status: 204 }, { status: 404 }, { status: 500 }]);
    expect(await c.follows("bob", "Alice")).toBe(true);
    expect(calls[0]?.url).toBe("http://gh.test/users/bob/following/Alice");
    expect(await c.follows("bob", "carol")).toBe(false);
    await expect(c.follows("bob", "dan")).rejects.toMatchObject({ kind: "http" });
  });

  it("finds the card gist the login owns, and reads its file through the API", async () => {
    const { c, calls } = client([
      {
        body: [
          { id: "aa", files: { "other.txt": {} }, owner: { login: "alice" } },
          { id: "bb", files: { "jarvis-card.json": {} }, owner: { login: "mallory" } },
          { id: "cc", files: { "jarvis-card.json": {} }, owner: { login: "Alice" } },
        ],
      },
      { body: { owner: { login: "Alice" }, files: { "jarvis-card.json": { content: "{}" } } } },
      { body: { files: { "jarvis-card.json": { content: "{}", truncated: true } } } },
      { status: 404 },
    ]);
    expect(await c.findGist("alice", "jarvis-card.json")).toBe("cc");
    expect(await c.gistFile("cc", "jarvis-card.json")).toEqual({ owner: "Alice", content: "{}" });
    expect(calls[1]?.url).toBe("http://gh.test/gists/cc");
    expect(await c.gistFile("cc", "jarvis-card.json")).toBeUndefined();
    expect(await c.gistFile("cc", "jarvis-card.json")).toBeUndefined();
    expect(await c.gistFile("../x", "jarvis-card.json")).toBeUndefined();
  });

  it("creates, updates and deletes a public gist", async () => {
    const { c, calls } = client([
      { status: 201, body: { id: "abc123", html_url: "https://gist.github.com/alice/abc123" } },
      { body: { html_url: "https://gist.github.com/alice/abc123" } },
      { status: 404 },
      { status: 204 },
      { status: 404 },
      { status: 500 },
    ]);
    expect(
      await c.createGist("tok", { description: "Jarvis card", files: { "jarvis-card.json": "x" } }),
    ).toEqual({ id: "abc123", url: "https://gist.github.com/alice/abc123" });
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      description: "Jarvis card",
      public: true,
      files: { "jarvis-card.json": { content: "x" } },
    });
    expect(await c.updateGist("tok", "abc123", { "jarvis-card.json": "y" })).toEqual({
      url: "https://gist.github.com/alice/abc123",
    });
    expect(calls[1]?.init.method).toBe("PATCH");
    expect(await c.updateGist("tok", "abc123", { "jarvis-card.json": "y" })).toBe("missing");
    expect(await c.deleteGist("tok", "abc123")).toBe("deleted");
    expect(await c.deleteGist("tok", "abc123")).toBe("not-found");
    await expect(c.deleteGist("tok", "abc123")).rejects.toMatchObject({ kind: "http" });
    expect(calls[3]?.init.method).toBe("DELETE");
  });
});

describe("incremental scope", () => {
  it("asks for the given scope and reports the scopes granted", async () => {
    const { client, calls } = make([
      {
        body: {
          device_code: "dc",
          user_code: "AB-CD",
          verification_uri: "https://github.com/login/device",
          interval: 5,
          expires_in: 900,
        },
      },
      { body: { access_token: "t2", scope: "gist,read:user,write:ssh_signing_key" } },
    ]);
    const c = await client.startDeviceFlow("read:user write:ssh_signing_key gist");
    expect(String(calls[0]?.init.body)).toContain("scope=read%3Auser+write%3Assh_signing_key+gist");
    expect(await client.pollForGrant(c)).toEqual({
      token: "t2",
      scopes: ["gist", "read:user", "write:ssh_signing_key"],
    });
  });
});

describe("gist delete and the rate limit", () => {
  it("DELETE ignores the soft headroom stop but not a spent quota", async () => {
    const replies: { status: number; headers?: Record<string, string> }[] = [
      {
        status: 204,
        headers: {
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "10",
          "x-ratelimit-reset": "9999",
        },
      },
      { status: 204 },
      { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "9999" } },
    ];
    const calls: string[] = [];
    const c = createGithubClient({
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push(`${init?.method ?? "GET"} ${String(url)}`);
        const r = replies.shift();
        if (!r) throw new Error("no reply");
        return new Response(null, { status: r.status, headers: r.headers ?? {} });
      }) as typeof fetch,
      clientId: "cid",
      apiBase: "http://gh.test",
      now: () => 1_000_000,
      sleep: async () => undefined,
    });
    expect(await c.follows("a", "b")).toBe(true);
    // Soft stop: lookups refuse, but taking the card down still goes out.
    await expect(c.follows("a", "c")).rejects.toMatchObject({ kind: "rate-limited" });
    expect(await c.deleteGist("tok", "abc")).toBe("deleted");
    await expect(c.deleteGist("tok", "abd")).rejects.toMatchObject({ kind: "rate-limited" });
    await expect(c.deleteGist("tok", "abe")).rejects.toMatchObject({ kind: "rate-limited" });
    expect(calls).toHaveLength(3);
  });
});
