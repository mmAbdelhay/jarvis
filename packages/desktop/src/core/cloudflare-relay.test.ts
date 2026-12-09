import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeviceKey, loadOrCreateDeviceKey, type RendezvousClient } from "@jarvis/platform";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CLOUDFLARE_API,
  CLOUDFLARE_TOKEN_PERMISSIONS,
  CLOUDFLARE_TOKEN_URL,
  type CloudflareProgress,
  CloudflareRelayError,
  type FetchLike,
  RELAY_COMPATIBILITY_DATE,
  type RelayProbe,
  relayUploadMetadata,
  removeCloudflareRelay,
  type RelayTestTiming,
  rendezvousProbe,
  setupCloudflareRelay,
  subdomainBase,
  testRelayConnection,
} from "./cloudflare-relay.js";

const TOKEN = "cf-SECRET-token-0123456789abcdef";
const TURN_SECRET = "turn-SECRET-abcdef0123456789abcdef";
const ACC = "acc0000000000000000000000000000a";
const WORKER = "export default { fetch() { return new Response('hi'); } };";
const RELAY = "wss://jarvis-relay.alice.workers.dev/v1/mailbox";

type Call = { method: string; path: string; init: RequestInit };
type Reply = { status?: number; body?: unknown; throws?: string; raw?: string };
type Route = Reply | ((call: Call) => Reply);

const ok = (result: unknown): Reply => ({
  body: { success: true, errors: [], messages: [], result },
});
const fail = (status: number, code: number, message: string): Reply => ({
  status,
  body: { success: false, errors: [{ code, message }], messages: [], result: null },
});

/** A Cloudflare API fake: routes by "METHOD /path"; records every call in order. */
function fakeCloudflare(overrides: Record<string, Route> = {}) {
  const routes: Record<string, Route> = {
    "GET /user/tokens/verify": ok({ id: "t", status: "active" }),
    "GET /accounts?per_page=50": ok([{ id: ACC, name: "Alice's account" }]),
    [`GET /accounts/${ACC}/workers/subdomain`]: ok({ subdomain: "alice" }),
    [`GET /accounts/${ACC}/workers/scripts`]: ok([]),
    [`PUT /accounts/${ACC}/workers/scripts/jarvis-relay`]: ok({ id: "jarvis-relay" }),
    [`POST /accounts/${ACC}/workers/scripts/jarvis-relay/subdomain`]: ok({ enabled: true }),
    [`GET /accounts/${ACC}/calls/turn_keys`]: ok([]),
    [`POST /accounts/${ACC}/calls/turn_keys`]: ok({
      uid: "turnuid000000000000000000000000a",
      secret: TURN_SECRET,
      name: "jarvis-relay",
    }),
    [`PUT /accounts/${ACC}/workers/scripts/jarvis-relay/secrets`]: ok({
      name: "x",
      type: "secret_text",
    }),
    [`DELETE /accounts/${ACC}/workers/scripts/jarvis-relay?force=true`]: ok(null),
    ...overrides,
  };
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    expect(url.startsWith(CLOUDFLARE_API)).toBe(true);
    const path = url.slice(CLOUDFLARE_API.length);
    const call = { method: init.method ?? "GET", path, init };
    calls.push(call);
    const route = routes[`${call.method} ${path}`];
    if (!route)
      return new Response(JSON.stringify(fail(404, 7003, "no route").body), { status: 404 });
    const reply = typeof route === "function" ? route(call) : route;
    if (reply.throws) throw new Error(reply.throws);
    return new Response(reply.raw ?? JSON.stringify(reply.body), { status: reply.status ?? 200 });
  };
  return { fetch, calls, list: () => calls.map((c) => `${c.method} ${c.path}`) };
}

const probeOk: RelayProbe = async () => ({ latencyMs: 42 });

const dnsAnswer = (types: number[], status = 0): Response =>
  new Response(
    JSON.stringify({ Status: status, Answer: types.map((type) => ({ type, data: "x" })) }),
    { status: 200 },
  );

/** A fake clock and DNS (public DoH and the system resolver): no real network, no real waits. */
function fakeNet(
  opts: {
    /** DoH answers in turn; the last repeats. "throw": DoH unreachable. */
    doh?: (number[] | "throw")[];
    /** System lookup results in turn; the last repeats. */
    lookup?: ("ok" | "ENOTFOUND")[];
  } = {},
) {
  let clock = 0;
  const sleeps: number[] = [];
  const dohUrls: string[] = [];
  const dohHeaders: unknown[] = [];
  let lookups = 0;
  const doh = opts.doh ?? [[1]];
  const looks = opts.lookup ?? ["ok"];
  const timing: Required<Pick<RelayTestTiming, "dohFetch" | "lookup" | "sleep" | "now">> = {
    dohFetch: async (url, init) => {
      dohUrls.push(url);
      dohHeaders.push(init.headers);
      const r = doh[Math.min(dohUrls.length - 1, doh.length - 1)];
      if (r === "throw" || r === undefined)
        throw new Error("getaddrinfo ENOTFOUND cloudflare-dns.com");
      return dnsAnswer(r);
    },
    lookup: async () => {
      const r = looks[Math.min(lookups, looks.length - 1)];
      lookups += 1;
      if (r === "ENOTFOUND")
        throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
      return { address: "104.21.0.1", family: 4 };
    },
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
  };
  return { timing, sleeps, dohUrls, dohHeaders, lookups: () => lookups, elapsed: () => clock };
}

let dir: string;
let key: DeviceKey;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cf-relay-"));
  key = await loadOrCreateDeviceKey(join(dir, "k"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function run(
  cf: ReturnType<typeof fakeCloudflare>,
  extra: Partial<Parameters<typeof setupCloudflareRelay>[0]> = {},
) {
  const events: CloudflareProgress[] = [];
  let error: unknown;
  let result: Awaited<ReturnType<typeof setupCloudflareRelay>> | undefined;
  try {
    result = await setupCloudflareRelay({
      token: TOKEN,
      login: "Alice",
      deviceKey: key,
      workerSource: WORKER,
      fetch: cf.fetch,
      probe: probeOk,
      test: fakeNet().timing,
      onProgress: (p) => events.push(p),
      ...extra,
    });
  } catch (err) {
    error = err;
  }
  return { events, error, result };
}

/** Nothing the caller can see may contain the token or the TURN secret. */
function expectNoSecrets(value: unknown) {
  const seen = JSON.stringify(value, (_k, v) =>
    v instanceof Error ? { ...v, message: v.message, stack: v.stack } : v,
  );
  expect(seen).not.toContain(TOKEN);
  expect(seen).not.toContain(TURN_SECRET);
}

function expectError(err: unknown, step: string, code: string): CloudflareRelayError {
  expect(err).toBeInstanceOf(CloudflareRelayError);
  const e = err as CloudflareRelayError;
  expect({ step: e.step, code: e.code }).toEqual({ step, code });
  expectNoSecrets(e);
  return e;
}

describe("setupCloudflareRelay — happy path", () => {
  it("verifies, deploys, adds TURN, tests, and forgets the key, in order", async () => {
    const cf = fakeCloudflare();
    const { events, error, result } = await run(cf);
    expect(error).toBeUndefined();
    expect(result).toEqual({
      relayUrl: RELAY,
      latencyMs: 42,
      turn: "on",
      accountId: ACC,
      subdomain: "alice",
    });
    expect(cf.list()).toEqual([
      "GET /user/tokens/verify",
      "GET /accounts?per_page=50",
      `GET /accounts/${ACC}/workers/subdomain`,
      `GET /accounts/${ACC}/workers/scripts`,
      `PUT /accounts/${ACC}/workers/scripts/jarvis-relay`,
      `POST /accounts/${ACC}/workers/scripts/jarvis-relay/subdomain`,
      `GET /accounts/${ACC}/calls/turn_keys`,
      `POST /accounts/${ACC}/calls/turn_keys`,
      `PUT /accounts/${ACC}/workers/scripts/jarvis-relay/secrets`,
      `PUT /accounts/${ACC}/workers/scripts/jarvis-relay/secrets`,
    ]);
    expect(events).toEqual([
      { step: "checked-key", state: "working" },
      { step: "checked-key", state: "done", detail: "Alice's account" },
      { step: "deployed", state: "working" },
      { step: "deployed", state: "done", detail: RELAY },
      { step: "turn", state: "working" },
      { step: "turn", state: "done" },
      { step: "tested", state: "working" },
      { step: "tested", state: "done", detail: "42 ms" },
      { step: "forgot-key", state: "done" },
    ]);
    expectNoSecrets(events);
    expectNoSecrets(result);
  });

  it("sends the token only as a bearer header", async () => {
    const cf = fakeCloudflare();
    await run(cf);
    for (const c of cf.calls) {
      expect((c.init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
      expect(c.path).not.toContain(TOKEN);
      if (typeof c.init.body === "string") expect(c.init.body).not.toContain(TOKEN);
    }
  });

  it("uploads an ES module with the Durable Object bindings and the SQLite migration", async () => {
    const cf = fakeCloudflare();
    await run(cf);
    const upload = cf.calls.find((c) => c.method === "PUT" && c.path.endsWith("/jarvis-relay"));
    const form = upload?.init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const metadata = JSON.parse(await (form.get("metadata") as Blob).text());
    expect(metadata).toEqual({
      main_module: "worker.mjs",
      compatibility_date: RELAY_COMPATIBILITY_DATE,
      bindings: [
        { type: "durable_object_namespace", name: "GATEWAY", class_name: "Gateway" },
        { type: "durable_object_namespace", name: "MAILBOX", class_name: "Mailbox" },
      ],
      migrations: { new_tag: "v1", new_sqlite_classes: ["Gateway", "Mailbox"] },
    });
    const module = form.get("worker.mjs") as File;
    expect(module.type).toBe("application/javascript+module");
    expect(module.name).toBe("worker.mjs");
    expect(await module.text()).toBe(WORKER);
  });

  it("enables workers.dev without previews and sets both TURN secrets", async () => {
    const cf = fakeCloudflare();
    await run(cf);
    const body = (suffix: string) =>
      cf.calls
        .filter((c) => c.path.endsWith(suffix) && typeof c.init.body === "string")
        .map((c) => JSON.parse(c.init.body as string));
    expect(body("/jarvis-relay/subdomain")).toEqual([{ enabled: true, previews_enabled: false }]);
    expect(body("/calls/turn_keys")).toEqual([{ name: "jarvis-relay" }]);
    expect(body("/secrets")).toEqual([
      { name: "TURN_KEY_ID", text: "turnuid000000000000000000000000a", type: "secret_text" },
      { name: "TURN_KEY_API_TOKEN", text: TURN_SECRET, type: "secret_text" },
    ]);
  });

  it("skips the migration when the script already has it, and replaces its old TURN key", async () => {
    const cf = fakeCloudflare({
      [`GET /accounts/${ACC}/workers/scripts`]: ok([
        { id: "other" },
        { id: "jarvis-relay", migration_tag: "v1" },
      ]),
      [`GET /accounts/${ACC}/calls/turn_keys`]: ok([
        { uid: "old1", name: "jarvis-relay" },
        { uid: "theirs", name: "something else" },
      ]),
      [`DELETE /accounts/${ACC}/calls/turn_keys/old1`]: ok(null),
    });
    const { error } = await run(cf);
    expect(error).toBeUndefined();
    const upload = cf.calls.find((c) => c.method === "PUT" && c.path.endsWith("/jarvis-relay"));
    const metadata = JSON.parse(
      await (((upload as Call).init.body as FormData).get("metadata") as Blob).text(),
    );
    expect(metadata.migrations).toBeUndefined();
    expect(cf.list()).toContain(`DELETE /accounts/${ACC}/calls/turn_keys/old1`);
    expect(cf.list()).not.toContain(`DELETE /accounts/${ACC}/calls/turn_keys/theirs`);
  });

  it("creates a workers.dev subdomain from the login when the account has none", async () => {
    const cf = fakeCloudflare({
      [`GET /accounts/${ACC}/workers/subdomain`]: fail(
        404,
        10007,
        "workers.dev subdomain not found",
      ),
      [`PUT /accounts/${ACC}/workers/subdomain`]: (c) => {
        const { subdomain } = JSON.parse(c.init.body as string);
        return subdomain === "alice" ? fail(409, 10032, "taken") : ok({ subdomain });
      },
    });
    const { result } = await run(cf);
    expect(result?.subdomain).toBe("alice-jarvis");
    expect(result?.relayUrl).toBe("wss://jarvis-relay.alice-jarvis.workers.dev/v1/mailbox");
  });

  it.each([
    ["a server error", fail(500, 10013, "internal")],
    ["a rate limit", fail(429, 971, "Please wait")],
    ["a non-JSON answer", { status: 502, raw: "<html>bad gateway</html>" }],
  ] as [string, Reply][])(
    "never creates (renames) a subdomain when the lookup fails with %s",
    async (_n, reply) => {
      const cf = fakeCloudflare({ [`GET /accounts/${ACC}/workers/subdomain`]: reply });
      const { error } = await run(cf);
      expectError(error, "deployed", "network");
      expect(cf.list()).not.toContain(`PUT /accounts/${ACC}/workers/subdomain`);
      expect(cf.list().at(-1)).toBe(`GET /accounts/${ACC}/workers/subdomain`);
    },
  );

  it("creates a subdomain when the lookup succeeds with none", async () => {
    const cf = fakeCloudflare({
      [`GET /accounts/${ACC}/workers/subdomain`]: ok({ subdomain: "" }),
      [`PUT /accounts/${ACC}/workers/subdomain`]: (c) => ok(JSON.parse(c.init.body as string)),
    });
    const { result } = await run(cf);
    expect(result?.subdomain).toBe("alice");
  });

  it("accepts an account-owned key that does not verify as a user key", async () => {
    const cf = fakeCloudflare({ "GET /user/tokens/verify": fail(401, 1000, "Invalid API Token") });
    const { error, result } = await run(cf);
    expect(error).toBeUndefined();
    expect(result?.accountId).toBe(ACC);
  });
});

describe("setupCloudflareRelay — several accounts", () => {
  const two = {
    "GET /accounts?per_page=50": ok([
      { id: ACC, name: "Alice" },
      { id: "acc-b", name: "Work" },
    ]),
  };

  it("asks which account and uses the answer", async () => {
    let offered: unknown;
    const cf = fakeCloudflare(two);
    const { result } = await run(cf, {
      chooseAccount: async (accounts) => {
        offered = accounts;
        return ACC;
      },
    });
    expect(offered).toEqual([
      { id: ACC, name: "Alice" },
      { id: "acc-b", name: "Work" },
    ]);
    expect(result?.accountId).toBe(ACC);
  });

  it("returns the accounts in the error when no chooser is given or it cancels", async () => {
    for (const chooseAccount of [undefined, async () => undefined]) {
      const cf = fakeCloudflare(two);
      const { error, events } = await run(cf, { chooseAccount });
      const e = expectError(error, "checked-key", "several-accounts");
      expect(e.extra.accounts?.map((a) => a.id)).toEqual([ACC, "acc-b"]);
      expect(cf.list()).toHaveLength(2);
      expect(events.at(-1)).toEqual({ step: "forgot-key", state: "done" });
    }
  });

  it("fails as no-account when the given account id is not one the key sees", async () => {
    const cf = fakeCloudflare(two);
    const { error } = await run(cf, { accountId: "elsewhere" });
    const e = expectError(error, "checked-key", "no-account");
    expect(e.extra.accounts?.map((a) => a.id)).toEqual([ACC, "acc-b"]);
  });

  it("uses a given account id on a re-run", async () => {
    const cf = fakeCloudflare(two);
    const { result } = await run(cf, { accountId: ACC });
    expect(result?.accountId).toBe(ACC);
  });
});

describe("setupCloudflareRelay — failures", () => {
  it.each([
    [
      "network down",
      { "GET /user/tokens/verify": { throws: `connect ECONNREFUSED Bearer ${TOKEN}` } },
      "checked-key",
      "network",
    ],
    [
      "bad key",
      {
        "GET /user/tokens/verify": fail(401, 1000, `Invalid API Token ${TOKEN}`),
        "GET /accounts?per_page=50": fail(403, 9109, "Unauthorized"),
      },
      "checked-key",
      "bad-key",
    ],
    [
      "expired key",
      { "GET /user/tokens/verify": ok({ status: "expired" }) },
      "checked-key",
      "bad-key",
    ],
    ["no accounts", { "GET /accounts?per_page=50": ok([]) }, "checked-key", "no-account"],
    [
      "no workers permission",
      { [`GET /accounts/${ACC}/workers/subdomain`]: fail(403, 10000, "Authentication error") },
      "deployed",
      "no-permission",
    ],
    [
      "no subdomain possible",
      {
        [`GET /accounts/${ACC}/workers/subdomain`]: fail(404, 10007, "not found"),
        [`PUT /accounts/${ACC}/workers/subdomain`]: fail(400, 10032, "invalid"),
      },
      "deployed",
      "no-subdomain",
    ],
    [
      "upload refused",
      {
        [`PUT /accounts/${ACC}/workers/scripts/jarvis-relay`]: fail(
          400,
          10021,
          "Uncaught SyntaxError",
        ),
      },
      "deployed",
      "upload-failed",
    ],
    [
      "upload answers non-JSON",
      {
        [`PUT /accounts/${ACC}/workers/scripts/jarvis-relay`]: {
          status: 502,
          raw: "<html>bad gateway</html>",
        },
      },
      "deployed",
      "upload-failed",
    ],
    [
      "workers.dev refused",
      {
        [`POST /accounts/${ACC}/workers/scripts/jarvis-relay/subdomain`]: fail(400, 10000, "nope"),
      },
      "deployed",
      "enable-failed",
    ],
  ] as [string, Record<string, Route>, string, string][])(
    "%s → a plain error for that step, no secrets, key forgotten",
    async (_name, overrides, step, code) => {
      const cf = fakeCloudflare(overrides);
      const { error, events } = await run(cf);
      const e = expectError(error, step, code);
      expect(e.message.length).toBeGreaterThan(20);
      expectNoSecrets(events);
      expect(events).toContainEqual({ step, state: "failed" });
      expect(events.at(-1)).toEqual({ step: "forgot-key", state: "done" });
    },
  );

  it("appends Cloudflare's own message, scrubbed", async () => {
    const cf = fakeCloudflare({
      [`PUT /accounts/${ACC}/workers/scripts/jarvis-relay`]: fail(
        400,
        10021,
        `bad script near ${TOKEN}`,
      ),
    });
    const { error } = await run(cf);
    const e = expectError(error, "deployed", "upload-failed");
    expect(e.message).toContain("10021: bad script near [hidden]");
    expect(e.extra.detail).toContain("[hidden]");
  });

  it("reports the partial deploy when workers.dev cannot be enabled", async () => {
    const cf = fakeCloudflare({
      [`POST /accounts/${ACC}/workers/scripts/jarvis-relay/subdomain`]: fail(500, 10013, "x"),
    });
    const e = expectError((await run(cf)).error, "deployed", "enable-failed");
    expect(e.extra.partial).toEqual({ scriptUploaded: true });
  });

  it("reports an unreachable relay after deploying, with its address", async () => {
    const cf = fakeCloudflare();
    const { error, events } = await run(cf, {
      probe: async () => {
        throw new Error(`no answer ${TOKEN}`);
      },
    });
    const e = expectError(error, "tested", "unreachable");
    expect(e.extra.partial).toEqual({
      scriptUploaded: true,
      relayUrl: RELAY,
      accountId: ACC,
      turn: "on",
    });
    expect(events).toContainEqual({ step: "deployed", state: "done", detail: RELAY });
  });

  it("asks public DNS (never the Cloudflare API fetch) before testing", async () => {
    const cf = fakeCloudflare();
    const net = fakeNet({ doh: [[], [], [5, 1]] });
    const { error, result } = await run(cf, { test: net.timing });
    expect(error).toBeUndefined();
    expect(result?.latencyMs).toBe(42);
    expect(net.dohUrls).toHaveLength(3);
    expect(cf.list().some((c) => c.includes("dns-query"))).toBe(false);
  });
});

describe("testRelayConnection", () => {
  const HOST = "jarvis-relay.alice.workers.dev";

  it("polls DNS-over-HTTPS until the name has an address, then probes", async () => {
    const net = fakeNet({ doh: [[], [], [28]] });
    let probed = 0;
    const r = await testRelayConnection(RELAY, key, {
      ...net.timing,
      probe: async () => {
        probed += 1;
        // The system resolver is only reached after public DNS has the name.
        expect(net.dohUrls).toHaveLength(3);
        return { latencyMs: 7 };
      },
    });
    expect(r).toEqual({ latencyMs: 7 });
    expect(probed).toBe(1);
    expect(net.dohUrls[0]).toBe(`https://cloudflare-dns.com/dns-query?name=${HOST}&type=A`);
    expect(net.dohHeaders[0]).toEqual({ accept: "application/dns-json" });
    expect(net.sleeps.length).toBe(2);
    expect(net.lookups()).toBe(0);
  });

  it("fails plainly when public DNS never has the name, without probing", async () => {
    const net = fakeNet({ doh: [[]] });
    let probed = 0;
    const err = await testRelayConnection(RELAY, key, {
      ...net.timing,
      probe: async () => {
        probed += 1;
        return { latencyMs: 1 };
      },
      partial: { scriptUploaded: true, relayUrl: RELAY },
    }).catch((e: unknown) => e);
    const e = expectError(err, "tested", "dns-not-published");
    expect(e.message).toContain("has not published");
    expect(e.extra.partial?.relayUrl).toBe(RELAY);
    expect(probed).toBe(0);
    expect(net.elapsed()).toBeGreaterThanOrEqual(120_000);
    expect(net.elapsed()).toBeLessThan(135_000);
  });

  it("goes on to the probe when DNS-over-HTTPS itself cannot be reached", async () => {
    const net = fakeNet({ doh: ["throw"] });
    const r = await testRelayConnection(RELAY, key, { ...net.timing, probe: probeOk });
    expect(r.latencyMs).toBe(42);
    expect(net.dohUrls).toHaveLength(3);
  });

  it("retries a probe that fails while this Mac cannot look the name up, then succeeds", async () => {
    const net = fakeNet({ lookup: ["ENOTFOUND", "ENOTFOUND", "ok"] });
    let probed = 0;
    const r = await testRelayConnection(RELAY, key, {
      ...net.timing,
      probe: async () => {
        probed += 1;
        if (probed < 3) throw new Error("no answer: connect-failed");
        return { latencyMs: 9 };
      },
    });
    expect(r).toEqual({ latencyMs: 9 });
    expect(probed).toBe(3);
    expect(net.sleeps.length).toBe(2);
  });

  it("after ~90 s of lookup failures says so plainly, without the raw connect-failed", async () => {
    const net = fakeNet({ lookup: ["ENOTFOUND"] });
    const err = await testRelayConnection(RELAY, key, {
      ...net.timing,
      probe: async () => {
        throw new Error("no answer: connect-failed");
      },
    }).catch((e: unknown) => e);
    const e = expectError(err, "tested", "dns-not-ready");
    expect(e.message).toContain("can't look up the new address yet (DNS cache)");
    expect(e.extra.detail).toBeUndefined();
    expect(net.elapsed()).toBeGreaterThanOrEqual(90_000);
    expect(net.elapsed()).toBeLessThan(100_000);
  });

  it("a system lookup that hangs does not hold the test", async () => {
    vi.useFakeTimers();
    try {
      const net = fakeNet();
      let probed = 0;
      const run = testRelayConnection(RELAY, key, {
        ...net.timing,
        retryMs: 0,
        lookup: () => new Promise(() => {}),
        probe: async () => {
          probed += 1;
          throw new Error("no answer: connect-failed");
        },
      }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(5000);
      const e = expectError(await run, "tested", "unreachable");
      expect(e.extra.detail).toBe("no answer: connect-failed");
      expect(probed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry a relay that refused the sign-in", async () => {
    const net = fakeNet();
    let probed = 0;
    const err = await testRelayConnection(RELAY, key, {
      ...net.timing,
      probe: async () => {
        probed += 1;
        throw new Error("auth-refused");
      },
    }).catch((e: unknown) => e);
    const e = expectError(err, "tested", "unreachable");
    expect(e.extra.detail).toBe("auth-refused");
    expect(probed).toBe(1);
  });

  it("skips the DNS wait for any address but jarvis-relay.<sub>.workers.dev", async () => {
    const net = fakeNet();
    for (const url of [
      "wss://relay.example.com/v1/mailbox",
      "wss://other.alice.workers.dev/v1/mailbox",
      "wss://jarvis-relay.a.b.workers.dev/v1/mailbox",
    ]) {
      await testRelayConnection(url, key, { ...net.timing, probe: probeOk });
    }
    expect(net.dohUrls).toHaveLength(0);
  });
});

describe("setupCloudflareRelay — the pasted key", () => {
  it("trims whitespace and a trailing line break before use", async () => {
    const cf = fakeCloudflare();
    const { error } = await run(cf, { token: `  ${TOKEN}\n` });
    expect(error).toBeUndefined();
    for (const c of cf.calls) {
      expect((c.init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    }
  });

  it.each([
    ["empty", "  \n"],
    ["inner line break", `${TOKEN}\nsecond-line`],
    ["non-ASCII", `${TOKEN}é`],
  ])("refuses a %s key as bad-key before any request", async (_n, token) => {
    const cf = fakeCloudflare();
    const { error, events } = await run(cf, { token });
    expectError(error, "checked-key", "bad-key");
    expect(cf.calls).toHaveLength(0);
    expectNoSecrets(events);
    expect(events.at(-1)).toEqual({ step: "forgot-key", state: "done" });
  });
});

describe("setupCloudflareRelay — TURN refused", () => {
  it.each([
    [
      "no Realtime permission",
      { [`GET /accounts/${ACC}/calls/turn_keys`]: fail(403, 10000, "Authentication error") },
      "no-permission",
    ],
    [
      "not on this plan",
      { [`POST /accounts/${ACC}/calls/turn_keys`]: fail(400, 1001, "not enabled") },
      "not-available",
    ],
    [
      "Cloudflare error",
      { [`POST /accounts/${ACC}/calls/turn_keys`]: fail(500, 1002, "oops") },
      "failed",
    ],
  ] as [string, Record<string, Route>, string][])(
    "%s → success with call fallback off",
    async (_n, overrides, reason) => {
      const cf = fakeCloudflare(overrides);
      const { result, events, error } = await run(cf);
      expect(error).toBeUndefined();
      expect(result?.turn).toMatchObject({ off: reason });
      expect(events).toContainEqual({ step: "turn", state: "off", detail: reason });
      expect(events).toContainEqual({ step: "tested", state: "done", detail: "42 ms" });
      expect(cf.list().some((c) => c.endsWith("/secrets"))).toBe(false);
    },
  );

  it("takes the new key back when its secrets cannot be set", async () => {
    const cf = fakeCloudflare({
      [`PUT /accounts/${ACC}/workers/scripts/jarvis-relay/secrets`]: fail(
        500,
        10013,
        `failed ${TURN_SECRET}`,
      ),
      [`DELETE /accounts/${ACC}/calls/turn_keys/turnuid000000000000000000000000a`]: ok(null),
    });
    const { result, error } = await run(cf);
    expect(error).toBeUndefined();
    expect(result?.turn).toMatchObject({ off: "failed" });
    expectNoSecrets(result);
    expect(cf.list()).toContain(
      `DELETE /accounts/${ACC}/calls/turn_keys/turnuid000000000000000000000000a`,
    );
  });
});

describe("removeCloudflareRelay", () => {
  it("deletes the script and our TURN keys", async () => {
    const cf = fakeCloudflare({
      [`GET /accounts/${ACC}/workers/scripts`]: ok([{ id: "jarvis-relay" }]),
      [`GET /accounts/${ACC}/calls/turn_keys`]: ok([
        { uid: "k1", name: "jarvis-relay" },
        { uid: "k2", name: "other" },
      ]),
      [`DELETE /accounts/${ACC}/calls/turn_keys/k1`]: ok(null),
    });
    const events: unknown[] = [];
    const out = await removeCloudflareRelay({
      token: TOKEN,
      fetch: cf.fetch,
      onProgress: (p) => events.push(p),
    });
    expect(out).toEqual({ scriptRemoved: true, turnKeysRemoved: 1 });
    expect(cf.list()).toEqual([
      "GET /user/tokens/verify",
      "GET /accounts?per_page=50",
      `GET /accounts/${ACC}/workers/scripts`,
      `DELETE /accounts/${ACC}/workers/scripts/jarvis-relay?force=true`,
      `GET /accounts/${ACC}/calls/turn_keys`,
      `DELETE /accounts/${ACC}/calls/turn_keys/k1`,
    ]);
    expect(events.at(-1)).toEqual({ step: "forgot-key", state: "done" });
    expectNoSecrets(events);
  });

  it("fails when one account could not be looked at and the others do not have the relay", async () => {
    const cf = fakeCloudflare({
      "GET /accounts?per_page=50": ok([
        { id: ACC, name: "Alice" },
        { id: "acc-b", name: "Work" },
      ]),
      [`GET /accounts/${ACC}/workers/scripts`]: ok([]),
      "GET /accounts/acc-b/workers/scripts": fail(500, 10013, "internal"),
    });
    let error: unknown;
    await removeCloudflareRelay({ token: TOKEN, fetch: cf.fetch }).catch((e) => {
      error = e;
    });
    expectError(error, "removed", "remove-failed");
  });

  it("with several accounts and no script, still removes our TURN keys in each", async () => {
    const cf = fakeCloudflare({
      "GET /accounts?per_page=50": ok([
        { id: ACC, name: "Alice" },
        { id: "acc-b", name: "Work" },
      ]),
      "GET /accounts/acc-b/workers/scripts": ok([]),
      [`GET /accounts/${ACC}/calls/turn_keys`]: ok([{ uid: "k1", name: "jarvis-relay" }]),
      [`DELETE /accounts/${ACC}/calls/turn_keys/k1`]: ok(null),
      "GET /accounts/acc-b/calls/turn_keys": fail(403, 10000, "Authentication error"),
    });
    const out = await removeCloudflareRelay({ token: TOKEN, fetch: cf.fetch });
    expect(out).toEqual({
      scriptRemoved: false,
      turnKeysRemoved: 1,
      turnLeft: "10000: Authentication error",
    });
  });

  it("finds the account holding the relay among several", async () => {
    const cf = fakeCloudflare({
      "GET /accounts?per_page=50": ok([
        { id: "acc-b", name: "Work" },
        { id: ACC, name: "Alice" },
      ]),
      "GET /accounts/acc-b/workers/scripts": ok([]),
      [`GET /accounts/${ACC}/workers/scripts`]: ok([{ id: "jarvis-relay" }]),
    });
    const out = await removeCloudflareRelay({ token: TOKEN, fetch: cf.fetch });
    expect(out.scriptRemoved).toBe(true);
    expect(cf.list()).toContain(`DELETE /accounts/${ACC}/workers/scripts/jarvis-relay?force=true`);
  });

  it("is fine when the relay is already gone, and reports TURN keys it could not list", async () => {
    const cf = fakeCloudflare({
      [`GET /accounts/${ACC}/calls/turn_keys`]: fail(403, 10000, "Authentication error"),
    });
    const out = await removeCloudflareRelay({ token: TOKEN, fetch: cf.fetch });
    expect(out).toEqual({
      scriptRemoved: false,
      turnKeysRemoved: 0,
      turnLeft: "10000: Authentication error",
    });
  });

  it("fails plainly when the delete is refused, without the key", async () => {
    const cf = fakeCloudflare({
      [`GET /accounts/${ACC}/workers/scripts`]: ok([{ id: "jarvis-relay" }]),
      [`DELETE /accounts/${ACC}/workers/scripts/jarvis-relay?force=true`]: fail(
        403,
        10000,
        `denied ${TOKEN}`,
      ),
    });
    let error: unknown;
    await removeCloudflareRelay({ token: TOKEN, fetch: cf.fetch }).catch((e) => {
      error = e;
    });
    expectError(error, "removed", "no-permission");
  });

  it("fails instead of reporting 'nothing there' when no account's Workers could be listed", async () => {
    const cf = fakeCloudflare({
      "GET /accounts?per_page=50": ok([
        { id: ACC, name: "Alice" },
        { id: "acc-b", name: "Work" },
      ]),
      [`GET /accounts/${ACC}/workers/scripts`]: fail(403, 10000, "Authentication error"),
      "GET /accounts/acc-b/workers/scripts": fail(403, 10000, "Authentication error"),
    });
    let error: unknown;
    await removeCloudflareRelay({ token: TOKEN, fetch: cf.fetch }).catch((e) => {
      error = e;
    });
    expectError(error, "removed", "no-permission");
    expect(cf.list().some((c) => c.startsWith("DELETE"))).toBe(false);
  });

  it("fails when the given account is not one the key can see", async () => {
    const cf = fakeCloudflare();
    let error: unknown;
    await removeCloudflareRelay({ token: TOKEN, fetch: cf.fetch, accountId: "elsewhere" }).catch(
      (e) => {
        error = e;
      },
    );
    expectError(error, "checked-key", "no-account");
  });

  it("fails at checked-key with a bad key", async () => {
    const cf = fakeCloudflare({
      "GET /user/tokens/verify": fail(401, 1000, "Invalid API Token"),
      "GET /accounts?per_page=50": fail(401, 1000, "Invalid API Token"),
    });
    let error: unknown;
    await removeCloudflareRelay({ token: TOKEN, fetch: cf.fetch }).catch((e) => {
      error = e;
    });
    expectError(error, "checked-key", "bad-key");
  });
});

describe("token link and helpers", () => {
  it("prefills the user API token page with the documented permission keys and the name", () => {
    const url = new URL(CLOUDFLARE_TOKEN_URL);
    expect(url.origin + url.pathname).toBe("https://dash.cloudflare.com/profile/api-tokens");
    expect(JSON.parse(url.searchParams.get("permissionGroupKeys") ?? "")).toEqual([
      { key: "workers_scripts", type: "edit" },
      { key: "account_settings", type: "read" },
    ]);
    expect(url.searchParams.get("accountId")).toBe("*");
    expect(url.searchParams.get("zoneId")).toBe("all");
    expect(url.searchParams.get("name")).toBe("Jarvis relay");
    expect(CLOUDFLARE_TOKEN_PERMISSIONS.map((p) => `${p.group}: ${p.access}`)).toEqual([
      "Workers Scripts: Edit",
      "Account Settings: Read",
      "Realtime: Edit",
    ]);
  });

  it("makes a DNS label from the login", () => {
    expect(subdomainBase("Alice")).toBe("alice");
    expect(subdomainBase("some_User--Name-")).toBe("some-user-name");
    expect(subdomainBase("---")).toBe("jarvis");
    expect(subdomainBase("a".repeat(80))).toHaveLength(50);
  });

  it("includes the migration unless the script is already at v1", () => {
    expect(relayUploadMetadata(undefined).migrations).toBeDefined();
    expect(relayUploadMetadata("v0").migrations).toBeDefined();
    expect(relayUploadMetadata("v1").migrations).toBeUndefined();
  });
});

describe("rendezvousProbe", () => {
  it("signs in to a real relay and closes", async () => {
    const server = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    try {
      const out = await rendezvousProbe({ timeoutMs: 5000 })(server.url, key);
      expect(out.latencyMs).toBeGreaterThanOrEqual(0);
    } finally {
      await server.close();
    }
  });

  it("measures only the attempt that succeeded, not the reconnect wait", async () => {
    let t = 0;
    let state: { state: "connecting" | "ready" | "offline"; reason?: string } = {
      state: "connecting",
    };
    let notify = () => {};
    const client = {
      state: () => state,
      onState: (cb: () => void) => {
        notify = cb;
        return () => {};
      },
      close: () => {},
    } as unknown as RendezvousClient;
    const probe = rendezvousProbe({ timeoutMs: 5000, createClient: () => client, now: () => t });
    const pending = probe("wss://x/v1/mailbox", key);
    const step = (s: typeof state, at: number) => {
      t = at;
      state = s;
      notify();
    };
    step({ state: "offline", reason: "connect-failed" }, 30_000);
    step({ state: "connecting" }, 31_000);
    step({ state: "ready" }, 31_080);
    expect(await pending).toEqual({ latencyMs: 80 });
  });

  it("fails fast when the relay refuses the signature (auth-refused)", async () => {
    let closed = false;
    const client = {
      state: () => ({ state: "offline" as const, reason: "auth-refused" }),
      onState: () => () => {},
      close: () => {
        closed = true;
      },
    } as unknown as RendezvousClient;
    await expect(
      rendezvousProbe({ timeoutMs: 60_000, createClient: () => client })("wss://x/v1/mailbox", key),
    ).rejects.toThrow("auth-refused");
    expect(closed).toBe(true);
  });

  it("rejects after the timeout and closes the client", async () => {
    let closed = false;
    const client = {
      state: () => ({ state: "connecting" as const, reason: "connect-failed" }),
      onState: () => () => {},
      close: () => {
        closed = true;
      },
    } as unknown as RendezvousClient;
    await expect(
      rendezvousProbe({ timeoutMs: 20, createClient: () => client })("wss://x/v1/mailbox", key),
    ).rejects.toThrow(/connect-failed/);
    expect(closed).toBe(true);
  });
});
