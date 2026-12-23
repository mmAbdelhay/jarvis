// Laptop-side Firebase settings for phone push. The service-account private
// key is the one secret here: it is written only to the 0600 secret file,
// and never logged, returned, or put in an error — every failure is a bare
// code, and caught exceptions are discarded unread.
import { createPrivateKey } from "node:crypto";
import type { SecretStore } from "@jarvis/platform/tracker";
import { PUSH_REQUEST_TIMEOUT_MS } from "@jarvis/remote";
import {
  FIREBASE_API_KEY_PATTERN,
  FIREBASE_APP_ID_PATTERN,
  FIREBASE_PROJECT_ID_PATTERN,
  FIREBASE_SENDER_ID_PATTERN,
  type FirebaseClientOptions,
} from "@jarvis/wire";
import type { RemoteAccess } from "../remote-access.js";
import type { SettingsWriteResult } from "../settings-io.js";

export const FIREBASE_PACKAGE = "dev.jarvis.mobile";
export const FIREBASE_SECRET_KEY = "firebase-service-account";
export const FIREBASE_FILE_MAX_BYTES = 65_536;

export type FirebaseErrorCode =
  | "too-large"
  | "not-json"
  | "no-android-app"
  | "bad-field"
  | "not-service-account"
  | "project-mismatch"
  | "bad-private-key"
  | "write-failed"
  | "remove-failed"
  | "not-set-up"
  | "oauth-refused"
  | "no-phones"
  | "push-off";

export type ServiceAccount = {
  projectId: string;
  clientEmail: string;
  keyId: string;
  privateKey: string;
};
export type FirebaseSummary = FirebaseClientOptions & { clientEmail: string };

const CLIENT_EMAIL_PATTERN = /^[^@\s]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/;
const KEY_ID_PATTERN = /^[0-9a-f]{40}$/;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : undefined;

function readJson(
  text: string,
): { ok: true; value: unknown } | { ok: false; code: FirebaseErrorCode } {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > FIREBASE_FILE_MAX_BYTES) {
    return { ok: false, code: "too-large" };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, code: "not-json" };
  }
}

export function parseGoogleServices(
  text: string,
): { ok: true; options: FirebaseClientOptions } | { ok: false; code: FirebaseErrorCode } {
  const parsed = readJson(text);
  if (!parsed.ok) return parsed;
  const root = obj(parsed.value);
  const info = obj(root?.["project_info"]);
  const clients = root?.["client"];
  if (!root || !info || !Array.isArray(clients)) return { ok: false, code: "bad-field" };
  const client = clients
    .map(obj)
    .find(
      (c) =>
        obj(obj(c?.["client_info"])?.["android_client_info"])?.["package_name"] ===
        FIREBASE_PACKAGE,
    );
  if (!client) return { ok: false, code: "no-android-app" };
  const keys = client["api_key"];
  const apiKey = Array.isArray(keys) ? obj(keys[0])?.["current_key"] : undefined;
  const appId = obj(client["client_info"])?.["mobilesdk_app_id"];
  const projectId = info["project_id"];
  const senderId = info["project_number"];
  const ok =
    typeof projectId === "string" &&
    FIREBASE_PROJECT_ID_PATTERN.test(projectId) &&
    typeof senderId === "string" &&
    FIREBASE_SENDER_ID_PATTERN.test(senderId) &&
    typeof appId === "string" &&
    FIREBASE_APP_ID_PATTERN.test(appId) &&
    typeof apiKey === "string" &&
    FIREBASE_API_KEY_PATTERN.test(apiKey);
  if (!ok) return { ok: false, code: "bad-field" };
  return { ok: true, options: { projectId, senderId, appId, apiKey } };
}

export function parseServiceAccount(
  text: string,
  projectId: string,
): { ok: true; account: ServiceAccount } | { ok: false; code: FirebaseErrorCode } {
  const parsed = readJson(text);
  if (!parsed.ok) return parsed;
  const raw = obj(parsed.value);
  if (raw?.["type"] !== "service_account") return { ok: false, code: "not-service-account" };
  if (raw["project_id"] !== projectId) return { ok: false, code: "project-mismatch" };
  const clientEmail = raw["client_email"];
  const keyId = raw["private_key_id"];
  const privateKey = raw["private_key"];
  if (typeof clientEmail !== "string" || !CLIENT_EMAIL_PATTERN.test(clientEmail)) {
    return { ok: false, code: "bad-field" };
  }
  if (typeof keyId !== "string" || !KEY_ID_PATTERN.test(keyId)) {
    return { ok: false, code: "bad-field" };
  }
  if (typeof privateKey !== "string") return { ok: false, code: "bad-private-key" };
  try {
    if (createPrivateKey(privateKey).asymmetricKeyType !== "rsa") {
      return { ok: false, code: "bad-private-key" };
    }
  } catch {
    return { ok: false, code: "bad-private-key" };
  }
  return { ok: true, account: { projectId, clientEmail, keyId, privateKey } };
}

export type FirebaseInfo =
  | { state: "off" }
  | { state: "ready"; projectId: string; clientEmail: string; phones: number }
  | {
      state: "error";
      projectId: string;
      clientEmail: string;
      phones: number;
      reason: FirebaseErrorCode;
    };

export type FirebaseStore = {
  load(): Promise<ServiceAccount | undefined>;
  save(
    input: unknown,
  ): Promise<{ ok: true; summary: FirebaseSummary } | { ok: false; code: FirebaseErrorCode }>;
  /** Deletes the secret, then the summary; the account is forgotten only once the secret is gone. */
  remove(): Promise<{ ok: true } | { ok: false; code: FirebaseErrorCode }>;
  /** In memory, for the core only — never sent to a renderer. */
  account(): ServiceAccount | undefined;
};

export function createFirebaseStore(deps: {
  secrets: SecretStore;
  writeSummary(summary: FirebaseSummary | undefined): Promise<SettingsWriteResult>;
  summary(): FirebaseSummary | undefined;
}): FirebaseStore {
  let current: ServiceAccount | undefined;

  const decode = (text: string): ServiceAccount | undefined => {
    try {
      const v = obj(JSON.parse(text));
      if (
        v &&
        typeof v["projectId"] === "string" &&
        typeof v["clientEmail"] === "string" &&
        typeof v["keyId"] === "string" &&
        typeof v["privateKey"] === "string"
      ) {
        return {
          projectId: v["projectId"],
          clientEmail: v["clientEmail"],
          keyId: v["keyId"],
          privateKey: v["privateKey"],
        };
      }
    } catch {
      // unreadable secret: treated as absent, content never surfaced
    }
    return undefined;
  };

  return {
    async load() {
      try {
        const text = await deps.secrets.get(FIREBASE_SECRET_KEY);
        current = text === undefined ? undefined : decode(text);
      } catch {
        current = undefined;
      }
      return current;
    },
    async save(input) {
      // A failed save leaves everything as it was: `current` only changes on success.
      const rec = obj(input);
      const appConfig = rec?.["appConfig"];
      const serviceAccount = rec?.["serviceAccount"];
      if (typeof appConfig !== "string" || typeof serviceAccount !== "string") {
        return { ok: false, code: "bad-field" };
      }
      const gs = parseGoogleServices(appConfig);
      if (!gs.ok) return gs;
      const sa = parseServiceAccount(serviceAccount, gs.options.projectId);
      if (!sa.ok) return sa;
      const summary: FirebaseSummary = { ...gs.options, clientEmail: sa.account.clientEmail };
      const previous = await deps.secrets.get(FIREBASE_SECRET_KEY).catch(() => undefined);
      try {
        await deps.secrets.set(FIREBASE_SECRET_KEY, JSON.stringify(sa.account));
      } catch {
        return { ok: false, code: "write-failed" };
      }
      let written: SettingsWriteResult;
      try {
        written = await deps.writeSummary(summary);
      } catch {
        written = { ok: false, detail: "write" };
      }
      if (!written.ok) {
        try {
          if (previous === undefined) await deps.secrets.delete(FIREBASE_SECRET_KEY);
          else await deps.secrets.set(FIREBASE_SECRET_KEY, previous);
        } catch {
          // best effort; the failure code below is the answer either way
        }
        return { ok: false, code: "write-failed" };
      }
      current = sa.account;
      return { ok: true, summary };
    },
    async remove() {
      try {
        await deps.secrets.delete(FIREBASE_SECRET_KEY);
      } catch {
        // The key is still on disk: keep the account so Settings still shows it and Remove can retry.
        return { ok: false, code: "remove-failed" };
      }
      current = undefined;
      try {
        const written = await deps.writeSummary(undefined);
        if (!written.ok) return { ok: false, code: "remove-failed" };
      } catch {
        return { ok: false, code: "remove-failed" };
      }
      return { ok: true };
    },
    account: () => current,
  };
}

export type PushFirebaseSettings = {
  info(): Promise<FirebaseInfo>;
  save(
    input: unknown,
  ): Promise<{ ok: true; info: FirebaseInfo } | { ok: false; code: FirebaseErrorCode }>;
  test(): Promise<{ ok: true; sent: number } | { ok: false; code: FirebaseErrorCode }>;
  remove(): Promise<
    { ok: true; info: FirebaseInfo } | { ok: false; code: FirebaseErrorCode; info: FirebaseInfo }
  >;
};

type SettingsTimers = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

/** Remove waits this long for the phones' "push is off" notes before it deletes the key. */
export const FIREBASE_REMOVE_WAIT_MS = PUSH_REQUEST_TIMEOUT_MS * 3;

/**
 * What Settings → Phone push does with Firebase. Every answer is a bare code or a count: the
 * service-account key is read only by the sender (through RemoteAccess.setFirebase) and never
 * passes through anything this returns, logs or announces.
 */
export function createPushFirebaseSettings(deps: {
  store: FirebaseStore;
  remote: Pick<
    RemoteAccess,
    "setFirebase" | "sendFirebaseControl" | "pushTargets" | "pushSettings" | "clearAllFcm"
  >;
  /** Tells the windows and the connected phones that the Firebase setup changed. */
  changed(): void;
  /** Whether Google last refused this account's credentials. */
  lastAuthFailed(): boolean;
  timers?: SettingsTimers;
}): PushFirebaseSettings {
  const timers: SettingsTimers = deps.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const phones = (): number =>
    deps.remote.pushTargets().filter((target) => target.service === "fcm").length;

  async function info(): Promise<FirebaseInfo> {
    const account = deps.store.account();
    if (account === undefined) return { state: "off" };
    const base = {
      projectId: account.projectId,
      clientEmail: account.clientEmail,
      phones: phones(),
    };
    return deps.lastAuthFailed()
      ? { state: "error", ...base, reason: "oauth-refused" }
      : { state: "ready", ...base };
  }

  /** Resolves with the count, or 0 once `ms` has passed: a stuck Google must not hold Remove. */
  function bounded(work: Promise<number>, ms: number): Promise<number> {
    return new Promise((resolve) => {
      const handle = timers.setTimeout(() => resolve(0), ms);
      const done = (n: number): void => {
        timers.clearTimeout(handle);
        resolve(n);
      };
      work.then(done, () => done(0));
    });
  }

  return {
    info,
    async save(input) {
      const saved = await deps.store.save(input);
      if (!saved.ok) return saved;
      deps.remote.setFirebase(deps.store.account(), saved.summary);
      deps.changed();
      return { ok: true, info: await info() };
    },
    async test() {
      if (deps.store.account() === undefined) return { ok: false, code: "not-set-up" };
      if (!deps.remote.pushSettings().enabled) return { ok: false, code: "push-off" };
      if (phones() === 0) return { ok: false, code: "no-phones" };
      const sent = await deps.remote.sendFirebaseControl("test");
      if (deps.lastAuthFailed()) return { ok: false, code: "oauth-refused" };
      if (sent === 0) return { ok: false, code: "no-phones" };
      return { ok: true, sent };
    },
    async remove() {
      // The phones hear of it first: once the key is gone nothing can reach them.
      await bounded(deps.remote.sendFirebaseControl("unregister"), FIREBASE_REMOVE_WAIT_MS);
      let removed: Awaited<ReturnType<FirebaseStore["remove"]>>;
      try {
        removed = await deps.store.remove();
      } catch {
        removed = { ok: false, code: "remove-failed" };
      } finally {
        // Whatever happened to the files, this laptop stops using the key now.
        try {
          await deps.remote.clearAllFcm();
        } finally {
          deps.remote.setFirebase(undefined, undefined);
          deps.changed();
        }
      }
      const fresh = await info();
      return removed.ok
        ? { ok: true, info: fresh }
        : { ok: false, code: removed.code, info: fresh };
    },
  };
}
