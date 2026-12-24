// FCM HTTP v1 sender for phone push (phone-push). The laptop mints a Google
// OAuth access token from the user's own Firebase service account (RS256 JWT
// bearer grant) and sends one data-only message per request; the payload is
// already sealed, so Google only ever carries ciphertext.
//
// Secrets: the private key never enters this module (`sign` is a closure the
// caller builds), and nothing secret is ever logged or put in an error — not
// the JWT, the access token, a device token or any message content. Log lines
// are counts and outcome words only. Pure like the rest of the package: no
// node:* import; time and timers come from deps, the network from `fetch`.
import { FIREBASE_PROJECT_ID_PATTERN, type FcmKind } from "@jarvis/wire";
import type { Clock, Timers } from "./io.js";
import {
  type FetchLike,
  MAX_PUSHES_PER_TOKEN_PER_MINUTE,
  PUSH_FLUSH_MS,
  PUSH_QUEUE_MAX,
  PUSH_REQUEST_TIMEOUT_MS,
  PUSH_RETRY_DELAYS_MS,
  PUSH_TTL_SECONDS,
} from "./push.js";

export const FCM_SEND_HOST = "https://fcm.googleapis.com/v1/projects/";
export const FCM_OAUTH_URL = "https://oauth2.googleapis.com/token";
export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
export const FCM_JWT_LIFETIME_S = 3_600;
export const FCM_TOKEN_EARLY_REFRESH_MS = 300_000;
export const FCM_DATA_MAX_BYTES = 4_096;

const RATE_WINDOW_MS = 60_000;
const RATE_MAP_PRUNE_AT = 1_000;
const JWT_BEARER_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";

/** Base64url RS256 signature of `input`; the private key stays in the closure. */
export type Rs256Sign = (input: string) => Promise<string>;
export type FcmCredentials = {
  projectId: string;
  clientEmail: string;
  keyId: string;
  sign: Rs256Sign;
};
export type SealedPush = { v: "1"; kind: FcmKind; iv: string; ct: string };
export type FcmMessage = { token: string; data: SealedPush; priority: "HIGH" | "NORMAL" };
export type FcmOutcome = "ok" | "dead" | "retry" | "auth" | "invalid";

export function fcmSendUrl(projectId: string): string {
  if (!FIREBASE_PROJECT_ID_PATTERN.test(projectId)) throw new Error("bad-project");
  return `${FCM_SEND_HOST}${projectId}/messages:send`;
}

function b64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function jwtSigningInput(
  c: Pick<FcmCredentials, "clientEmail" | "keyId">,
  nowS: number,
): string {
  const header = { alg: "RS256", typ: "JWT", kid: c.keyId };
  const claims = {
    iss: c.clientEmail,
    scope: FCM_SCOPE,
    aud: FCM_OAUTH_URL,
    iat: nowS,
    exp: nowS + FCM_JWT_LIFETIME_S,
  };
  return `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
}

export function buildFcmBody(m: FcmMessage): string {
  return JSON.stringify({
    message: {
      token: m.token,
      data: { v: m.data.v, kind: m.data.kind, iv: m.data.iv, ct: m.data.ct },
      android: { priority: m.priority, ttl: `${PUSH_TTL_SECONDS}s` },
    },
  });
}

function fcmErrorCode(json: unknown): string | undefined {
  const error = (json as { error?: { details?: unknown } } | null | undefined)?.error;
  const details = error?.details;
  if (!Array.isArray(details)) return undefined;
  for (const d of details) {
    const entry = d as { "@type"?: unknown; errorCode?: unknown } | null;
    if (
      typeof entry?.["@type"] === "string" &&
      entry["@type"].endsWith("google.firebase.fcm.v1.FcmError") &&
      typeof entry.errorCode === "string"
    ) {
      return entry.errorCode;
    }
  }
  return undefined;
}

export function classifyFcmResponse(status: number, json: unknown): FcmOutcome {
  if (status === 200) return "ok";
  const code = fcmErrorCode(json);
  if (status === 404 && code === "UNREGISTERED") return "dead";
  if (status === 403 && code === "SENDER_ID_MISMATCH") return "dead";
  if (status === 401 || status === 403) return "auth";
  if (status === 429 || (status >= 500 && status <= 599)) return "retry";
  return "invalid";
}

export type FcmSender = {
  enqueue(m: FcmMessage): "queued" | "dropped-full" | "dropped-rate" | "dropped-off";
  /** Resolves when everything queued so far has been sent (or given up). */
  flush(): Promise<void>;
  /** Save/Remove: drops queue, timers, rate windows AND the cached access token. */
  reset(): void;
  stop(): void;
  pending(): number;
};

type Mint = { ok: true; token: string } | { ok: false; why: "auth" | "retry" };
type Cached = { token: string; obtainedAt: number; expiresInMs: number };
type Sleeper = { handle: unknown; wake(): void };

export function createFcmSender(deps: {
  fetch: FetchLike;
  now: Clock;
  timers: Timers;
  log(line: string): void;
  /** Routine lines (a send that went through); falls back to `log` when absent. */
  info?(line: string): void;
  credentials(): FcmCredentials | undefined;
  onDead(token: string): void;
  onAuthFailed(): void;
}): FcmSender {
  const { fetch: fetchLike, now, timers, log } = deps;
  const info = deps.info ?? log;

  let queue: FcmMessage[] = [];
  let flushTimer: unknown;
  let draining: Promise<void> | undefined;
  let stopped = false;
  // Bumped by reset()/stop(): work started under an older generation never
  // caches a token, reports an outcome or sends another request.
  let generation = 0;
  let cached: Cached | undefined;
  let minting: Promise<Mint> | undefined;
  let rate = new Map<string, number[]>();
  const sleepers = new Set<Sleeper>();

  function guarded(fn: () => void, what: string): void {
    try {
      fn();
    } catch {
      // The callback may be handed a device token; its exception message is never safe to log.
      log(`fcm: ${what} threw`);
    }
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const sleeper: Sleeper = {
        handle: undefined,
        wake: () => {
          sleepers.delete(sleeper);
          resolve();
        },
      };
      sleeper.handle = timers.setTimeout(sleeper.wake, ms);
      sleepers.add(sleeper);
    });
  }

  function clearAll(): void {
    if (flushTimer !== undefined) {
      timers.clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    for (const sleeper of [...sleepers]) {
      timers.clearTimeout(sleeper.handle);
      sleeper.wake();
    }
  }

  async function doMint(creds: FcmCredentials, gen: number): Promise<Mint> {
    const startedAt = now();
    let response: { status: number; json(): Promise<unknown> };
    try {
      const input = jwtSigningInput(creds, Math.floor(startedAt / 1000));
      const assertion = `${input}.${await creds.sign(input)}`;
      response = await fetchLike(FCM_OAUTH_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: `grant_type=${encodeURIComponent(JWT_BEARER_GRANT)}&assertion=${assertion}`,
        signal: AbortSignal.timeout(PUSH_REQUEST_TIMEOUT_MS),
      });
    } catch {
      log("fcm: oauth failed");
      return { ok: false, why: "retry" };
    }
    if (response.status >= 500 || response.status === 429) {
      log("fcm: oauth failed");
      return { ok: false, why: "retry" };
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      json = undefined;
    }
    const body = json as { access_token?: unknown; expires_in?: unknown } | null | undefined;
    if (
      response.status !== 200 ||
      typeof body?.access_token !== "string" ||
      typeof body.expires_in !== "number"
    ) {
      log("fcm: oauth refused");
      return { ok: false, why: "auth" };
    }
    if (gen === generation) {
      cached = {
        token: body.access_token,
        obtainedAt: startedAt,
        expiresInMs: body.expires_in * 1000,
      };
    }
    return { ok: true, token: body.access_token };
  }

  function accessToken(creds: FcmCredentials): Promise<Mint> {
    if (cached && now() < cached.obtainedAt + cached.expiresInMs - FCM_TOKEN_EARLY_REFRESH_MS) {
      return Promise.resolve({ ok: true, token: cached.token });
    }
    if (!minting) {
      const gen = generation;
      const attempt = doMint(creds, gen).finally(() => {
        if (minting === attempt) minting = undefined;
      });
      minting = attempt;
    }
    return minting;
  }

  type Sent = "ok" | "dead" | "dropped";

  /** One message through its whole lifecycle: auth re-mint once, retries per PUSH_RETRY_DELAYS_MS. */
  async function deliver(m: FcmMessage, gen: number): Promise<Sent> {
    let reminted = false;
    for (let attempt = 0; ; ) {
      const creds = deps.credentials();
      if (!creds || gen !== generation) return "dropped";
      let url: string;
      try {
        url = fcmSendUrl(creds.projectId);
      } catch {
        log("fcm: bad project");
        return "dropped";
      }
      const body = buildFcmBody(m);
      if (new TextEncoder().encode(JSON.stringify(m.data)).length > FCM_DATA_MAX_BYTES) {
        log("fcm: payload too large");
        return "dropped";
      }

      let outcome: FcmOutcome;
      const minted = await accessToken(creds);
      if (gen !== generation) return "dropped";
      if (!minted.ok) {
        outcome = minted.why;
        if (outcome === "auth") {
          guarded(deps.onAuthFailed, "onAuthFailed");
          return "dropped";
        }
      } else {
        try {
          const response = await fetchLike(url, {
            method: "POST",
            headers: {
              authorization: `Bearer ${minted.token}`,
              "content-type": "application/json",
            },
            body,
            signal: AbortSignal.timeout(PUSH_REQUEST_TIMEOUT_MS),
          });
          let json: unknown;
          try {
            json = await response.json();
          } catch {
            json = undefined;
          }
          outcome = classifyFcmResponse(response.status, json);
        } catch {
          log("fcm: send failed");
          outcome = "retry";
        }
        if (gen !== generation) return "dropped";
      }

      switch (outcome) {
        case "ok":
          return "ok";
        case "dead":
          guarded(() => deps.onDead(m.token), "onDead");
          return "dead";
        case "invalid":
          return "dropped";
        case "auth":
          cached = undefined;
          if (reminted) {
            guarded(deps.onAuthFailed, "onAuthFailed");
            return "dropped";
          }
          reminted = true;
          continue;
        case "retry": {
          if (attempt >= PUSH_RETRY_DELAYS_MS.length) return "dropped";
          await sleep(PUSH_RETRY_DELAYS_MS[attempt] as number);
          attempt += 1;
        }
      }
    }
  }

  async function drainLoop(): Promise<void> {
    const gen = generation;
    let n = 0;
    let ok = 0;
    let dead = 0;
    let dropped = 0;
    while (queue.length > 0 && gen === generation) {
      const m = queue.shift() as FcmMessage;
      n += 1;
      const result = await deliver(m, gen);
      if (result === "ok") ok += 1;
      else if (result === "dead") dead += 1;
      else dropped += 1;
    }
    if (n === 0) return;
    if (dropped > 0) log(`fcm: dropped n=${dropped}`);
    if (ok + dead > 0 || dropped === 0) info(`fcm: sent n=${n} ok=${ok} dead=${dead}`);
  }

  function flush(): Promise<void> {
    if (flushTimer !== undefined) {
      timers.clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    if (stopped) return Promise.resolve();
    if (!draining) {
      const run = drainLoop().finally(() => {
        if (draining === run) draining = undefined;
      });
      draining = run;
    }
    return draining;
  }

  function enqueue(m: FcmMessage): "queued" | "dropped-full" | "dropped-rate" | "dropped-off" {
    if (stopped || !deps.credentials()) return "dropped-off";
    const at = now();
    if (queue.length >= PUSH_QUEUE_MAX) {
      log("fcm: queue full, dropping");
      return "dropped-full";
    }
    if (rate.size > RATE_MAP_PRUNE_AT) {
      for (const [k, v] of rate) {
        if (v.every((t) => at - t >= RATE_WINDOW_MS)) rate.delete(k);
      }
    }
    const kept = (rate.get(m.token) ?? []).filter((t) => at - t < RATE_WINDOW_MS);
    if (kept.length >= MAX_PUSHES_PER_TOKEN_PER_MINUTE) {
      rate.set(m.token, kept);
      log(`fcm: rate-limited n=${kept.length}`);
      return "dropped-rate";
    }
    kept.push(at);
    rate.set(m.token, kept);
    queue.push(m);
    if (flushTimer === undefined) {
      flushTimer = timers.setTimeout(() => {
        flushTimer = undefined;
        void flush();
      }, PUSH_FLUSH_MS);
    }
    return "queued";
  }

  function reset(): void {
    generation += 1;
    queue = [];
    rate = new Map();
    cached = undefined;
    minting = undefined;
    clearAll();
    draining = undefined;
  }

  return {
    enqueue,
    flush,
    reset,
    stop() {
      stopped = true;
      reset();
    },
    pending: () => queue.length,
  };
}
