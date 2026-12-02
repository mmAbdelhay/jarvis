// Sets up (and removes) the person's own signaling relay as a Cloudflare Worker in their own
// Cloudflare account, through the REST API v4 with an API token they paste once.
//
// The token lives only in this module's call frames for one run: it is never written to
// disk, config, logs or telemetry, never put in a progress event, and scrubbed from every
// error message (Cloudflare's raw message is appended to ours, so it is scrubbed too, along
// with the TURN key secret). The caller drops its own reference when the promise settles;
// the `forgot-key` progress step marks that moment for the UI.
//
// Setup, one checklist row per step:
//   checked-key  verify the token, pick the account (several: ask, or report them)
//   deployed     ensure a workers.dev subdomain, upload `jarvis-relay` (ES module, Durable
//                Objects GATEWAY/MAILBOX, SQLite-backed migration for the free plan), enable
//                it on workers.dev
//   turn         create a Realtime TURN key and set it as the Worker's secrets; refused
//                (permission, plan) is not fatal: calls fall back to STUN only
//   tested       sign in to the new relay with this device's key and measure the time
//   forgot-key   always last, also after a failure
// Writing collab.relayUrl and switching relays is the caller's job (Settings, Task 5).
import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { createRendezvousClient, type DeviceKey, type RendezvousClient } from "@jarvis/platform";

export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
/** The Worker script's name, and so the first label of its workers.dev host. */
export const RELAY_SCRIPT_NAME = "jarvis-relay";
/** The TURN key's name: how removal and a re-run find the key this setup made. */
export const TURN_KEY_NAME = "jarvis-relay";
/**
 * Pinned. Cloudflare refuses a date newer than its runtime; this one is also the newest the
 * workerd the bundle was smoke-tested on (miniflare) accepts.
 */
export const RELAY_COMPATIBILITY_DATE = "2026-08-01";
const MODULE_NAME = "worker.mjs";
/** Cloudflare's "workers.dev subdomain not found" (observed, not in the API reference). */
const NO_SUBDOMAIN_CODE = 10007;
const MIGRATION_TAG = "v1";
const DO_CLASSES = ["Gateway", "Mailbox"] as const;

/**
 * What the API token needs. `key` is the dashboard's short permission key (only documented
 * keys are used in the link: the dashboard silently drops unknown ones). Realtime has no
 * documented short key, so the person adds it by hand; without it setup still works and
 * reports "Call fallback: off".
 */
export const CLOUDFLARE_TOKEN_PERMISSIONS: readonly {
  group: string;
  access: "Edit" | "Read";
  key?: string;
  required: boolean;
}[] = [
  { group: "Workers Scripts", access: "Edit", key: "workers_scripts", required: true },
  { group: "Account Settings", access: "Read", key: "account_settings", required: true },
  { group: "Realtime", access: "Edit", required: false },
];

export const CLOUDFLARE_TOKEN_NAME = "Jarvis relay";

/** The dashboard's "create user API token" page, prefilled (permissions, all accounts, name). */
export const CLOUDFLARE_TOKEN_URL = (() => {
  const keys = CLOUDFLARE_TOKEN_PERMISSIONS.filter((p) => p.key).map((p) => ({
    key: p.key,
    type: p.access === "Edit" ? "edit" : "read",
  }));
  return (
    "https://dash.cloudflare.com/profile/api-tokens" +
    `?permissionGroupKeys=${encodeURIComponent(JSON.stringify(keys))}` +
    `&accountId=*&zoneId=all&name=${encodeURIComponent(CLOUDFLARE_TOKEN_NAME)}`
  );
})();

export type CloudflareSetupStep = "checked-key" | "deployed" | "turn" | "tested" | "forgot-key";
export type CloudflareRemoveStep = "checked-key" | "removed" | "forgot-key";
export type CloudflareProgress<S extends string = CloudflareSetupStep> = {
  step: S;
  state: "working" | "done" | "failed" | "off";
  /** Plain text for the row (an address, a reason); never the key. */
  detail?: string;
};

export type CloudflareAccount = { id: string; name: string };

export type CloudflareErrorCode =
  | "network"
  | "bad-key"
  | "no-account"
  | "several-accounts"
  | "no-permission"
  | "no-subdomain"
  | "upload-failed"
  | "enable-failed"
  | "unreachable"
  /** Cloudflare has not published the new workers.dev name yet (public DNS has no answer). */
  | "dns-not-published"
  /** This Mac's resolver still cannot look the new name up (a cached "no such name"). */
  | "dns-not-ready"
  | "remove-failed";

export type TurnOffReason = "no-permission" | "not-available" | "failed";

/** What a failed run left behind in the account; removal clears it. After a failed test it
 *  also carries what a later re-test needs to finish the switch without the key. */
export type CloudflarePartial = {
  scriptUploaded: boolean;
  relayUrl?: string;
  accountId?: string;
  turn?: "on" | { off: TurnOffReason };
};

export class CloudflareRelayError extends Error {
  constructor(
    readonly step: CloudflareSetupStep | CloudflareRemoveStep,
    readonly code: CloudflareErrorCode,
    message: string,
    readonly extra: {
      /** Cloudflare's own message, scrubbed. */
      detail?: string;
      partial?: CloudflarePartial;
      /** For "several-accounts": the accounts to choose from. */
      accounts?: CloudflareAccount[];
    } = {},
  ) {
    super(message);
    this.name = "CloudflareRelayError";
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Signs in to the relay once; resolves the time to `ready`, rejects when it never gets there. */
export type RelayProbe = (url: string, key: DeviceKey) => Promise<{ latencyMs: number }>;

export type CloudflareSetupResult = {
  relayUrl: string;
  latencyMs: number;
  turn: "on" | { off: TurnOffReason; detail?: string };
  accountId: string;
  subdomain: string;
};

export type CloudflareSetupOptions = {
  token: string;
  /** GitHub login: the workers.dev subdomain is made from it when the account has none. */
  login: string;
  deviceKey: DeviceKey;
  /** The bundled Worker module (packages/rendezvous dist/relay-worker.mjs). */
  workerSource: string;
  onProgress?: (p: CloudflareProgress) => void;
  /** Asked when the key sees several accounts; undefined cancels as "several-accounts". */
  chooseAccount?: (accounts: CloudflareAccount[]) => Promise<string | undefined>;
  /** An account already chosen (a re-run after "several-accounts"). */
  accountId?: string;
  fetch?: FetchLike;
  probe?: RelayProbe;
  /** The connection test's DNS wait and retries (fakes in tests). */
  test?: RelayTestTiming;
};

export type CloudflareRemoveResult = {
  /** False when there was no `jarvis-relay` script to delete. */
  scriptRemoved: boolean;
  turnKeysRemoved: number;
  /** Set when TURN keys could not be listed or deleted (the script is gone regardless). */
  turnLeft?: string;
};

export type CloudflareRemoveOptions = {
  token: string;
  accountId?: string;
  onProgress?: (p: CloudflareProgress<CloudflareRemoveStep>) => void;
  fetch?: FetchLike;
};

// ---------------------------------------------------------------------------------------------
// The API call wrapper
// ---------------------------------------------------------------------------------------------

class ApiError extends Error {
  constructor(
    /** HTTP status; 0 when the request never got an answer. */
    readonly status: number,
    readonly codes: number[],
    readonly cfMessage: string,
  ) {
    super(cfMessage);
  }
}

type Envelope<T> = {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: T;
};

/** Replaces every secret in `text` (the token, a TURN secret) with a marker. */
function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 6) out = out.split(s).join("[hidden]");
  return out;
}

type Api = {
  call<T>(method: string, path: string, body?: { json?: unknown; form?: FormData }): Promise<T>;
  /** Adds a secret to scrub from later messages (the TURN key secret). */
  hide(secret: string): void;
  scrub(text: string): string;
};

function makeApi(token: string, fetchImpl: FetchLike): Api {
  const secrets = [token];
  const clean = (text: string) => scrub(text, secrets);
  return {
    hide: (s) => {
      secrets.push(s);
    },
    scrub: clean,
    async call<T>(method: string, path: string, body?: { json?: unknown; form?: FormData }) {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` };
      let payload: BodyInit | undefined;
      if (body?.form) payload = body.form;
      else if (body?.json !== undefined) {
        headers["content-type"] = "application/json";
        payload = JSON.stringify(body.json);
      }
      let res: Response;
      try {
        res = await fetchImpl(`${CLOUDFLARE_API}${path}`, { method, headers, body: payload });
      } catch (err) {
        throw new ApiError(0, [], clean(err instanceof Error ? err.message : String(err)));
      }
      let json: Envelope<T> | undefined;
      try {
        json = (await res.json()) as Envelope<T>;
      } catch {
        json = undefined;
      }
      if (!res.ok || !json || json.success === false) {
        const errors = json?.errors ?? [];
        const codes = errors.map((e) => e.code).filter((c): c is number => typeof c === "number");
        const text =
          errors
            .map((e) => (e.code ? `${e.code}: ${e.message ?? ""}` : (e.message ?? "")))
            .join("; ") || `HTTP ${res.status}`;
        throw new ApiError(res.ok ? 400 : res.status, codes, clean(text));
      }
      return json.result as T;
    },
  };
}

const isApi = (err: unknown): err is ApiError => err instanceof ApiError;
/** Authentication or authorization refusals (Cloudflare's 10000 is "Authentication error"). */
const denied = (err: ApiError) =>
  err.status === 401 || err.status === 403 || err.codes.includes(10000) || err.codes.includes(9109);

// ---------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------

const NETWORK_MSG =
  "Jarvis could not reach Cloudflare. Check your internet connection and try again.";

function stepError(
  step: CloudflareSetupStep | CloudflareRemoveStep,
  code: CloudflareErrorCode,
  message: string,
  err?: unknown,
  extra: { partial?: CloudflarePartial; accounts?: CloudflareAccount[] } = {},
): CloudflareRelayError {
  const detail = isApi(err) ? err.cfMessage : undefined;
  return new CloudflareRelayError(
    step,
    code,
    detail ? `${message} (Cloudflare: ${detail})` : message,
    { ...extra, detail },
  );
}

/** Verifies the key and lists the accounts it can see. */
async function checkKey(api: Api): Promise<CloudflareAccount[]> {
  let verified = false;
  try {
    const result = await api.call<{ status?: string }>("GET", "/user/tokens/verify");
    if (result?.status && result.status !== "active") {
      throw new CloudflareRelayError(
        "checked-key",
        "bad-key",
        `This key is ${result.status}. Create a new key and paste it here.`,
      );
    }
    verified = true;
  } catch (err) {
    if (err instanceof CloudflareRelayError) throw err;
    if (isApi(err) && err.status === 0) throw stepError("checked-key", "network", NETWORK_MSG, err);
    // An account-owned key does not verify here; it can still list its account below.
  }
  let accounts: CloudflareAccount[];
  try {
    accounts = (await api.call<CloudflareAccount[]>("GET", "/accounts?per_page=50")) ?? [];
  } catch (err) {
    if (isApi(err) && err.status === 0) throw stepError("checked-key", "network", NETWORK_MSG, err);
    throw stepError(
      "checked-key",
      "bad-key",
      verified
        ? "This key cannot list your Cloudflare accounts. Create the key from the link, with All accounts selected."
        : "Cloudflare did not accept this key. Check that you copied all of it and that it has not expired.",
      err,
    );
  }
  const clean = accounts
    .filter((a) => a && typeof a.id === "string")
    .map((a) => ({ id: a.id, name: typeof a.name === "string" ? a.name : a.id }));
  if (clean.length === 0) {
    throw new CloudflareRelayError(
      "checked-key",
      "no-account",
      "This key cannot see any Cloudflare account. Create the key from the link, with All accounts selected.",
    );
  }
  return clean;
}

async function pickAccount(
  accounts: CloudflareAccount[],
  opts: Pick<CloudflareSetupOptions, "accountId" | "chooseAccount">,
): Promise<string> {
  const several = () =>
    new CloudflareRelayError(
      "checked-key",
      "several-accounts",
      "This key can use several Cloudflare accounts. Choose the one for your relay.",
      { accounts },
    );
  if (opts.accountId) {
    if (accounts.some((a) => a.id === opts.accountId)) return opts.accountId;
    throw new CloudflareRelayError(
      "checked-key",
      "no-account",
      "This key cannot see the Cloudflare account chosen for your relay. Use a key for that account.",
      { accounts },
    );
  }
  const [only] = accounts;
  if (accounts.length === 1 && only) return only.id;
  const chosen = await opts.chooseAccount?.(accounts);
  if (chosen && accounts.some((a) => a.id === chosen)) return chosen;
  throw several();
}

/** A DNS label from the login: lowercase letters, digits and inner hyphens, at most 63. */
export function subdomainBase(login: string): string {
  const base = login
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50)
    .replace(/-$/, "");
  return base || "jarvis";
}

const noPermission = (step: CloudflareSetupStep, err: unknown) =>
  stepError(
    step,
    "no-permission",
    "The key is missing the Workers Scripts: Edit permission. Create a new key from the link.",
    err,
  );

async function ensureSubdomain(api: Api, accountId: string, login: string): Promise<string> {
  try {
    const got = await api.call<{ subdomain?: string }>(
      "GET",
      `/accounts/${accountId}/workers/subdomain`,
    );
    if (got?.subdomain) return got.subdomain;
    // Success with no subdomain: the account has none yet.
  } catch (err) {
    if (isApi(err) && err.status === 0) throw stepError("deployed", "network", NETWORK_MSG, err);
    if (isApi(err) && denied(err)) throw noPermission("deployed", err);
    // Only a clear "there is none" may lead to creating one: a PUT on an account that already
    // has a subdomain would rename it and break the person's other workers.dev addresses.
    if (!(isApi(err) && (err.status === 404 || err.codes.includes(NO_SUBDOMAIN_CODE)))) {
      throw stepError(
        "deployed",
        "network",
        "Cloudflare could not say what your workers.dev address is right now. Try again in a minute.",
        err,
      );
    }
  }
  const base = subdomainBase(login);
  const candidates = [base, `${base}-jarvis`, `${base}-${randomBytes(3).toString("hex")}`];
  let last: unknown;
  for (const subdomain of candidates) {
    try {
      const made = await api.call<{ subdomain?: string }>(
        "PUT",
        `/accounts/${accountId}/workers/subdomain`,
        { json: { subdomain } },
      );
      return made?.subdomain || subdomain;
    } catch (err) {
      if (isApi(err) && err.status === 0) throw stepError("deployed", "network", NETWORK_MSG, err);
      if (isApi(err) && denied(err)) throw noPermission("deployed", err);
      last = err; // most likely taken by someone else: try the next name
    }
  }
  throw stepError(
    "deployed",
    "no-subdomain",
    "Cloudflare would not create your workers.dev address. Open Workers & Pages in the Cloudflare dashboard once to choose one, then try again.",
    last,
  );
}

/** The upload's metadata; the migration only when the script does not have it yet. */
export function relayUploadMetadata(migrationTag: string | undefined): Record<string, unknown> {
  return {
    main_module: MODULE_NAME,
    compatibility_date: RELAY_COMPATIBILITY_DATE,
    bindings: [
      { type: "durable_object_namespace", name: "GATEWAY", class_name: "Gateway" },
      { type: "durable_object_namespace", name: "MAILBOX", class_name: "Mailbox" },
    ],
    ...(migrationTag === MIGRATION_TAG
      ? {}
      : { migrations: { new_tag: MIGRATION_TAG, new_sqlite_classes: [...DO_CLASSES] } }),
  };
}

async function deploy(
  api: Api,
  accountId: string,
  login: string,
  workerSource: string,
): Promise<{ subdomain: string; relayUrl: string }> {
  const subdomain = await ensureSubdomain(api, accountId, login);
  const relayUrl = `wss://${RELAY_SCRIPT_NAME}.${subdomain}.workers.dev/v1/mailbox`;
  let migrationTag: string | undefined;
  try {
    const scripts = await api.call<{ id?: string; migration_tag?: string }[]>(
      "GET",
      `/accounts/${accountId}/workers/scripts`,
    );
    migrationTag = (scripts ?? []).find((s) => s.id === RELAY_SCRIPT_NAME)?.migration_tag;
  } catch (err) {
    if (isApi(err) && err.status === 0) throw stepError("deployed", "network", NETWORK_MSG, err);
    if (isApi(err) && denied(err)) throw noPermission("deployed", err);
    throw stepError("deployed", "upload-failed", "Cloudflare refused to list your Workers.", err);
  }
  const form = new FormData();
  form.append(
    "metadata",
    new Blob([JSON.stringify(relayUploadMetadata(migrationTag))], { type: "application/json" }),
  );
  form.append(
    MODULE_NAME,
    new Blob([workerSource], { type: "application/javascript+module" }),
    MODULE_NAME,
  );
  try {
    await api.call("PUT", `/accounts/${accountId}/workers/scripts/${RELAY_SCRIPT_NAME}`, { form });
  } catch (err) {
    if (isApi(err) && err.status === 0) throw stepError("deployed", "network", NETWORK_MSG, err);
    if (isApi(err) && denied(err)) throw noPermission("deployed", err);
    throw stepError("deployed", "upload-failed", "Cloudflare refused the relay upload.", err);
  }
  try {
    await api.call(
      "POST",
      `/accounts/${accountId}/workers/scripts/${RELAY_SCRIPT_NAME}/subdomain`,
      { json: { enabled: true, previews_enabled: false } },
    );
  } catch (err) {
    throw stepError(
      "deployed",
      "enable-failed",
      `The relay was uploaded, but Cloudflare would not turn on its workers.dev address. Turn it on under Workers & Pages → ${RELAY_SCRIPT_NAME} → Settings → Domains, or remove the relay and try again.`,
      err,
      { partial: { scriptUploaded: true } },
    );
  }
  return { subdomain, relayUrl };
}

const turnOff = (err: unknown): { off: TurnOffReason; detail?: string } => {
  const detail = isApi(err) ? err.cfMessage : undefined;
  if (isApi(err) && denied(err)) return { off: "no-permission", detail };
  if (isApi(err) && err.status >= 400 && err.status < 500) return { off: "not-available", detail };
  return { off: "failed", detail };
};

/** Deletes every TURN key named TURN_KEY_NAME; returns how many went. Throws on listing. */
async function deleteOurTurnKeys(api: Api, accountId: string): Promise<number> {
  const keys = await api.call<{ uid?: string; name?: string }[]>(
    "GET",
    `/accounts/${accountId}/calls/turn_keys`,
  );
  let removed = 0;
  for (const key of keys ?? []) {
    if (key.name !== TURN_KEY_NAME || !key.uid) continue;
    await api.call("DELETE", `/accounts/${accountId}/calls/turn_keys/${key.uid}`);
    removed += 1;
  }
  return removed;
}

async function setupTurn(
  api: Api,
  accountId: string,
): Promise<"on" | { off: TurnOffReason; detail?: string }> {
  try {
    // A re-run replaces the key it made before (the list never returns secrets).
    await deleteOurTurnKeys(api, accountId);
  } catch (err) {
    return turnOff(err);
  }
  let key: { uid?: string; secret?: string };
  try {
    key = await api.call("POST", `/accounts/${accountId}/calls/turn_keys`, {
      json: { name: TURN_KEY_NAME },
    });
  } catch (err) {
    return turnOff(err);
  }
  if (!key?.uid || !key.secret) return { off: "failed", detail: "no key in Cloudflare's answer" };
  api.hide(key.secret);
  try {
    for (const [name, text] of [
      ["TURN_KEY_ID", key.uid],
      ["TURN_KEY_API_TOKEN", key.secret],
    ] as const) {
      await api.call("PUT", `/accounts/${accountId}/workers/scripts/${RELAY_SCRIPT_NAME}/secrets`, {
        json: { name, text, type: "secret_text" },
      });
    }
  } catch (err) {
    // A key the relay cannot use is only clutter: take it back.
    await api.call("DELETE", `/accounts/${accountId}/calls/turn_keys/${key.uid}`).catch(() => {});
    return turnOff(err);
  }
  return "on";
}

/**
 * The default probe: one rendezvous client, `ready` within `timeoutMs` (the client's own
 * reconnects keep trying meanwhile), always closed.
 */
export function rendezvousProbe(
  options: {
    timeoutMs?: number;
    createClient?: (opts: { url: string; key: DeviceKey }) => RendezvousClient;
    now?: () => number;
  } = {},
): RelayProbe {
  // Short: testRelayConnection retries a failed probe for another 90 s.
  const timeoutMs = options.timeoutMs ?? 30_000;
  const now = options.now ?? Date.now;
  const create =
    options.createClient ??
    ((o: { url: string; key: DeviceKey }) =>
      createRendezvousClient({ ...o, backoff: { minMs: 1000, maxMs: 5000 } }));
  return (url, key) =>
    new Promise((resolve, reject) => {
      // Restarted on each connection attempt: a new workers.dev address may take a minute to
      // answer, and that wait is not the relay's latency.
      let started = now();
      let client: RendezvousClient | undefined;
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          client?.close();
        } catch {
          // closing a dead client is fine
        }
        fn();
      };
      const timer = setTimeout(
        () => finish(() => reject(new Error(`no answer: ${client?.state().reason ?? "timeout"}`))),
        timeoutMs,
      );
      try {
        client = create({ url, key });
      } catch (err) {
        finish(() => reject(err));
        return;
      }
      const c = client;
      const check = () => {
        const s = c.state();
        if (s.state === "connecting") started = now();
        else if (s.state === "ready")
          finish(() => resolve({ latencyMs: Math.max(0, now() - started) }));
        else if (s.reason === "replaced" || s.reason === "auth-refused")
          // Terminal: the relay answered but refused (or another session took) this mailbox.
          finish(() => reject(new Error(s.reason)));
      };
      c.onState(check);
      check();
    });
}

// ---------------------------------------------------------------------------------------------
// The connection test: wait for DNS, then probe with retries
// ---------------------------------------------------------------------------------------------

/** Cloudflare's public DNS-over-HTTPS (JSON) endpoint. */
export const DOH_URL = "https://cloudflare-dns.com/dns-query";

export type RelayTestTiming = {
  /** For the DNS-over-HTTPS query only (never carries the key). */
  dohFetch?: FetchLike;
  /** The system resolver; rejects with ENOTFOUND when it cannot find the name. */
  lookup?: (host: string) => Promise<unknown>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** How long to wait for public DNS to have the new name. */
  dnsWaitMs?: number;
  /** How long to keep retrying the probe after it first fails. */
  retryMs?: number;
};

export type RelayTestOptions = RelayTestTiming & {
  probe?: RelayProbe;
  /** Cloudflare's text for the error detail is scrubbed through this (setup passes its own). */
  scrub?: (text: string) => string;
  partial?: CloudflarePartial;
};

const DNS_WAIT_MS = 120_000;
const PROBE_RETRY_MS = 90_000;
/** DoH unreachable this many times in a row: stop waiting for it and just probe. */
const DOH_GIVE_UP = 3;
const DOH_TIMEOUT_MS = 5000;
/** Only the name this setup deploys gets the DNS wait. */
const RELAY_HOST = /^jarvis-relay\.[a-z0-9-]{1,63}\.workers\.dev$/;
const LOOKUP_TIMEOUT_MS = 5000;
const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "EAI_NODATA", "ENODATA"]);

const backoff = (attempt: number, capMs: number): number => Math.min(capMs, 1000 * 2 ** attempt);

/**
 * True once public DNS answers the name with an address; false while it says there is none.
 * Throws when DoH itself cannot be reached (blocked, offline).
 */
async function dohHasAddress(host: string, fetchImpl: FetchLike): Promise<boolean> {
  const res = await fetchImpl(`${DOH_URL}?name=${encodeURIComponent(host)}&type=A`, {
    method: "GET",
    headers: { accept: "application/dns-json" },
    // A stalled request must not hold the test past the wait's cap.
    signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`DoH HTTP ${res.status}`);
  const json = (await res.json()) as { Status?: number; Answer?: { type?: number }[] };
  return (json.Answer ?? []).some((a) => a?.type === 1 || a?.type === 28);
}

/**
 * Waits until public DNS has a new workers.dev name, so this Mac's resolver never looks it up
 * (and caches "no such name") before it exists. Resolves "published", or "unknown" when DoH
 * could not be reached (then the probe decides); rejects as dns-not-published at the cap.
 */
async function waitForPublicDns(
  host: string,
  t: Required<Pick<RelayTestTiming, "sleep" | "now">> & RelayTestTiming,
  partial: CloudflarePartial | undefined,
): Promise<"published" | "unknown"> {
  const fetchImpl = t.dohFetch ?? ((u, i) => fetch(u, i));
  const deadline = t.now() + (t.dnsWaitMs ?? DNS_WAIT_MS);
  let unreachable = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      if (await dohHasAddress(host, fetchImpl)) return "published";
      unreachable = 0;
    } catch {
      unreachable += 1;
      if (unreachable >= DOH_GIVE_UP) return "unknown";
    }
    const left = deadline - t.now();
    if (left <= 0) break;
    await t.sleep(Math.min(left, backoff(attempt, 10_000)));
  }
  throw new CloudflareRelayError(
    "tested",
    "dns-not-published",
    "The relay is deployed, but Cloudflare has not published its new address yet. Try again in a few minutes.",
    partial === undefined ? {} : { partial },
  );
}

const isDnsError = (err: unknown): boolean => {
  const code = (err as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && DNS_CODES.has(code);
};

/**
 * Tests a deployed relay: for a workers.dev name, first waits until public DNS has it, then
 * signs in with `probe`. A failure that is not a refusal is retried with backoff for
 * `retryMs`; when this Mac still cannot look the name up, the error says so plainly.
 */
export async function testRelayConnection(
  relayUrl: string,
  key: DeviceKey,
  opts: RelayTestOptions = {},
): Promise<{ latencyMs: number }> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const lookup = opts.lookup ?? ((host: string) => dnsLookup(host));
  const probe = opts.probe ?? rendezvousProbe();
  const clean = opts.scrub ?? ((text: string) => text);
  const extra = opts.partial === undefined ? {} : { partial: opts.partial };
  let host: string;
  try {
    host = new URL(relayUrl).hostname;
  } catch {
    host = "";
  }
  if (RELAY_HOST.test(host)) {
    await waitForPublicDns(host, { ...opts, sleep, now }, opts.partial);
  }
  let deadline: number | undefined;
  for (let attempt = 0; ; attempt++) {
    let failure: unknown;
    try {
      return await probe(relayUrl, key);
    } catch (err) {
      failure = err;
    }
    const reason = failure instanceof Error ? failure.message : String(failure);
    // The relay answered and said no: waiting will not change that. (The challenge probe's
    // "refused" also covers a socket error such as ENOTFOUND, so it is retried.)
    const terminal = ["auth-refused", "replaced", "not-a-relay"].includes(reason);
    let dns = isDnsError(failure);
    if (!terminal && !dns && host !== "") {
      // Bounded: a resolver that hangs must not hold the test.
      let timer: ReturnType<typeof setTimeout> | undefined;
      dns = await Promise.race([
        lookup(host).then(
          () => false,
          (err: unknown) => isDnsError(err),
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), LOOKUP_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    deadline ??= now() + (opts.retryMs ?? PROBE_RETRY_MS);
    const left = deadline - now();
    if (terminal || left <= 0) {
      if (dns) {
        throw new CloudflareRelayError(
          "tested",
          "dns-not-ready",
          "Your Mac can't look up the new address yet (DNS cache). Try again in a few minutes, or flush DNS.",
          extra,
        );
      }
      throw new CloudflareRelayError(
        "tested",
        "unreachable",
        "The relay is deployed, but Jarvis could not sign in to it yet. A new workers.dev address can take a few minutes to start; try the test again shortly.",
        { detail: clean(reason), ...extra },
      );
    }
    await sleep(Math.min(left, backoff(attempt + 1, 15_000)));
  }
}

// ---------------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------------

/**
 * The pasted key without surrounding whitespace, or a `bad-key` error before any request: a key
 * with a line break or other non-printable character would fail inside the HTTP header layer,
 * whose error could quote it in a form the scrub does not match.
 */
function cleanToken(token: string, step: CloudflareSetupStep | CloudflareRemoveStep): string {
  const t = token.trim();
  if (!t || !/^[\x21-\x7e]+$/.test(t)) {
    throw new CloudflareRelayError(
      step,
      "bad-key",
      "That does not look like a Cloudflare key. Copy the key again and paste only the key.",
    );
  }
  return t;
}

/** Wraps an unexpected throw (never a CloudflareRelayError) without letting the key out. */
function unexpected(
  step: CloudflareSetupStep | CloudflareRemoveStep,
  err: unknown,
  scrubber: (text: string) => string,
): CloudflareRelayError {
  return new CloudflareRelayError(step, "network", "Something went wrong talking to Cloudflare.", {
    detail: scrubber(err instanceof Error ? err.message : String(err)),
  });
}

export async function setupCloudflareRelay(
  opts: CloudflareSetupOptions,
): Promise<CloudflareSetupResult> {
  const progress = (p: CloudflareProgress) => {
    try {
      opts.onProgress?.(p);
    } catch {
      // the UI's listener must not break the run
    }
  };
  let step: CloudflareSetupStep = "checked-key";
  let scrubber: (text: string) => string = (text) => scrub(text, [opts.token, opts.token.trim()]);
  try {
    progress({ step, state: "working" });
    const api = makeApi(cleanToken(opts.token, step), opts.fetch ?? ((u, i) => fetch(u, i)));
    // From here on, also the TURN secret once there is one.
    scrubber = (text) => api.scrub(scrub(text, [opts.token]));
    const accounts = await checkKey(api);
    const accountId = await pickAccount(accounts, opts);
    // The account's name, for the checklist row ("Key checked: account …").
    const accountName = accounts.find((a) => a.id === accountId)?.name;
    progress({ step, state: "done", ...(accountName ? { detail: accountName } : {}) });

    step = "deployed";
    progress({ step, state: "working" });
    const { subdomain, relayUrl } = await deploy(api, accountId, opts.login, opts.workerSource);
    progress({ step, state: "done", detail: relayUrl });

    step = "turn";
    progress({ step, state: "working" });
    const turn = await setupTurn(api, accountId);
    if (turn === "on") progress({ step, state: "done" });
    else progress({ step, state: "off", detail: turn.off });

    step = "tested";
    progress({ step, state: "working" });
    const { latencyMs } = await testRelayConnection(relayUrl, opts.deviceKey, {
      ...opts.test,
      ...(opts.probe === undefined ? {} : { probe: opts.probe }),
      scrub: (text) => api.scrub(text),
      partial: {
        scriptUploaded: true,
        relayUrl,
        accountId,
        turn: turn === "on" ? "on" : { off: turn.off },
      },
    });
    progress({ step, state: "done", detail: `${latencyMs} ms` });
    return { relayUrl, latencyMs, turn, accountId, subdomain };
  } catch (err) {
    progress({ step, state: "failed" });
    if (err instanceof CloudflareRelayError) throw err;
    throw unexpected(step, err, scrubber);
  } finally {
    progress({ step: "forgot-key", state: "done" });
  }
}

export async function removeCloudflareRelay(
  opts: CloudflareRemoveOptions,
): Promise<CloudflareRemoveResult> {
  const progress = (p: CloudflareProgress<CloudflareRemoveStep>) => {
    try {
      opts.onProgress?.(p);
    } catch {
      // ignore listener errors
    }
  };
  let step: CloudflareRemoveStep = "checked-key";
  let scrubber: (text: string) => string = (text) => scrub(text, [opts.token, opts.token.trim()]);
  try {
    progress({ step, state: "working" });
    const api = makeApi(cleanToken(opts.token, step), opts.fetch ?? ((u, i) => fetch(u, i)));
    scrubber = (text) => api.scrub(scrub(text, [opts.token]));
    const accounts = await checkKey(api);
    const candidates = accounts
      .map((a) => a.id)
      .filter((id) => !opts.accountId || id === opts.accountId);
    if (candidates.length === 0) {
      throw new CloudflareRelayError(
        step,
        "no-account",
        "This key cannot see the Cloudflare account that holds your relay. Use a key for that account.",
      );
    }
    progress({ step, state: "done" });

    step = "removed";
    progress({ step, state: "working" });
    // The account holding the relay is the one with the script. "Not there" may only be
    // concluded when every account could be looked at: otherwise removal fails, so the caller
    // never forgets a relay that is still deployed.
    let accountId: string | undefined;
    let lastErr: unknown;
    for (const id of candidates) {
      try {
        const scripts = await api.call<{ id?: string }[]>("GET", `/accounts/${id}/workers/scripts`);
        if ((scripts ?? []).some((s) => s.id === RELAY_SCRIPT_NAME)) {
          accountId = id;
          break;
        }
      } catch (err) {
        if (isApi(err) && err.status === 0) throw stepError(step, "network", NETWORK_MSG, err);
        lastErr = err;
      }
    }
    if (!accountId && lastErr !== undefined) {
      throw stepError(
        step,
        isApi(lastErr) && denied(lastErr) ? "no-permission" : "remove-failed",
        "This key cannot list your Workers. Use a key with the Workers Scripts: Edit permission.",
        lastErr,
      );
    }
    let scriptRemoved = false;
    if (accountId) {
      try {
        await api.call(
          "DELETE",
          `/accounts/${accountId}/workers/scripts/${RELAY_SCRIPT_NAME}?force=true`,
        );
        scriptRemoved = true;
      } catch (err) {
        if (!(isApi(err) && err.status === 404)) {
          throw stepError(
            step,
            isApi(err) && denied(err) ? "no-permission" : "remove-failed",
            `Cloudflare would not delete the relay. Delete the Worker "${RELAY_SCRIPT_NAME}" under Workers & Pages yourself, or try again.`,
            err,
          );
        }
      }
    }
    // TURN keys: in the relay's account, or (script already gone) in every account the key
    // sees, since a key left by an earlier run may be in any of them.
    let turnKeysRemoved = 0;
    const turnErrors: string[] = [];
    for (const id of accountId ? [accountId] : candidates) {
      try {
        turnKeysRemoved += await deleteOurTurnKeys(api, id);
      } catch (err) {
        turnErrors.push(isApi(err) ? err.cfMessage : "failed");
      }
    }
    const turnLeft = turnErrors.length ? [...new Set(turnErrors)].join("; ") : undefined;
    progress({ step, state: "done" });
    return { scriptRemoved, turnKeysRemoved, ...(turnLeft ? { turnLeft } : {}) };
  } catch (err) {
    progress({ step, state: "failed" });
    if (err instanceof CloudflareRelayError) throw err;
    throw unexpected(step, err, scrubber);
  } finally {
    progress({ step: "forgot-key", state: "done" });
  }
}
