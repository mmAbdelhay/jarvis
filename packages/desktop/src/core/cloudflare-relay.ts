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
  | "remove-failed";

export type TurnOffReason = "no-permission" | "not-available" | "failed";

/** What a failed run left behind in the account; removal clears it. */
export type CloudflarePartial = { scriptUploaded: boolean; relayUrl?: string };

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
    throw several();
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
  } catch (err) {
    if (isApi(err) && err.status === 0) throw stepError("deployed", "network", NETWORK_MSG, err);
    if (isApi(err) && denied(err)) throw noPermission("deployed", err);
    // Anything else (no subdomain yet; the error code is not documented): create one.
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
 * The default probe: one rendezvous client, `ready` within `timeoutMs` (a new workers.dev
 * address can take a while to answer, so the client's own reconnects keep trying), always closed.
 */
export function rendezvousProbe(
  options: {
    timeoutMs?: number;
    createClient?: (opts: { url: string; key: DeviceKey }) => RendezvousClient;
    now?: () => number;
  } = {},
): RelayProbe {
  const timeoutMs = options.timeoutMs ?? 90_000;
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
        else if (s.reason === "replaced") finish(() => reject(new Error("replaced")));
      };
      c.onState(check);
      check();
    });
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
  secrets: string[],
): CloudflareRelayError {
  return new CloudflareRelayError(step, "network", "Something went wrong talking to Cloudflare.", {
    detail: scrub(err instanceof Error ? err.message : String(err), secrets),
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
  try {
    progress({ step, state: "working" });
    const api = makeApi(cleanToken(opts.token, step), opts.fetch ?? ((u, i) => fetch(u, i)));
    const accounts = await checkKey(api);
    const accountId = await pickAccount(accounts, opts);
    progress({ step, state: "done" });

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
    let latencyMs: number;
    try {
      ({ latencyMs } = await (opts.probe ?? rendezvousProbe())(relayUrl, opts.deviceKey));
    } catch (err) {
      throw new CloudflareRelayError(
        "tested",
        "unreachable",
        "The relay is deployed, but Jarvis could not sign in to it yet. A new workers.dev address can take a few minutes to start; try the test again shortly.",
        {
          detail: api.scrub(err instanceof Error ? err.message : String(err)),
          partial: { scriptUploaded: true, relayUrl },
        },
      );
    }
    progress({ step, state: "done", detail: `${latencyMs} ms` });
    return { relayUrl, latencyMs, turn, accountId, subdomain };
  } catch (err) {
    progress({ step, state: "failed" });
    if (err instanceof CloudflareRelayError) throw err;
    throw unexpected(step, err, [opts.token, opts.token.trim()]);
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
  try {
    progress({ step, state: "working" });
    const api = makeApi(cleanToken(opts.token, step), opts.fetch ?? ((u, i) => fetch(u, i)));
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
    // concluded from accounts that could be looked at: if none could, removal fails, so the
    // caller never forgets a relay that is still deployed.
    let accountId: string | undefined;
    let looked = 0;
    let lastErr: unknown;
    for (const id of candidates) {
      try {
        const scripts = await api.call<{ id?: string }[]>("GET", `/accounts/${id}/workers/scripts`);
        looked += 1;
        if ((scripts ?? []).some((s) => s.id === RELAY_SCRIPT_NAME)) {
          accountId = id;
          break;
        }
      } catch (err) {
        if (isApi(err) && err.status === 0) throw stepError(step, "network", NETWORK_MSG, err);
        lastErr = err;
      }
    }
    if (looked === 0) {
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
    const turnAccount = accountId ?? (candidates.length === 1 ? candidates[0] : undefined);
    let turnKeysRemoved = 0;
    let turnLeft: string | undefined;
    if (turnAccount) {
      try {
        turnKeysRemoved = await deleteOurTurnKeys(api, turnAccount);
      } catch (err) {
        turnLeft = isApi(err) ? err.cfMessage : "failed";
      }
    }
    progress({ step, state: "done" });
    return { scriptRemoved, turnKeysRemoved, ...(turnLeft ? { turnLeft } : {}) };
  } catch (err) {
    progress({ step, state: "failed" });
    if (err instanceof CloudflareRelayError) throw err;
    throw unexpected(step, err, [opts.token, opts.token.trim()]);
  } finally {
    progress({ step: "forgot-key", state: "done" });
  }
}
