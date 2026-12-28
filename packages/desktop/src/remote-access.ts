// The one request gate and push-sink lifecycle wiring the desktop app to
// `@jarvis/remote`'s bridge.
//
// `remoteRequestHandler` is the single place a phone's request is checked
// against the fail-closed policy (`isRemoteAllowed`, spec "Capability
// policy") before it ever reaches the dispatch table: a denied channel never
// touches the table at all, and the `Origin` every handler sees comes only
// from the bridge's own authenticated `device` argument — nothing in the
// request's own payload can widen or rename it.
//
// `createRemoteAccess` composes the bridge's lifecycle: before `start` there
// is no bridge yet, so every control answers its closed default rather than
// throwing or reaching for one; `start` and `apply` share one lazily-created
// bridge (a promise gate, `ensureBridge`) so a concurrent call never creates
// a second one; `apply` additionally waits for `start` itself (a second
// gate, `started`) so an `apply` that runs ahead of — or concurrently
// with — the first `start` always lands *after* `start`'s own initial
// `apply`, never racing it; `stop` sets a `stopped` flag first and awaits
// any bridge creation already in flight, so a `start`/`apply` that is still
// on its way to the bridge always finds `stopped` true once it gets there
// and returns without ever touching it; and the one push sink toward
// `broadcast` is added exactly once while `status().listening` is defined
// and removed the moment it is not — including on `stop()`, the M1
// carry-over that keeps a restart from ever double-sending a push.
import { randomBytes } from "node:crypto";
import {
  createFcmSender,
  createPushSender,
  createRs256Signer,
  FCM_SEND_HOST,
  sealPush,
  type AuthenticatedDevice,
  type Bridge,
  type BridgeConfig,
  type BridgeDeps,
  type ExpoPushMessage,
  type FcmCredentials,
  type FcmSender,
  type FetchLike,
  type OwnerStatus,
  type PairingResult,
  type PushEnvelope,
  type PushSender,
  type RemoteStatus,
  type RequestHandler,
  type SetOwnerPasswordResult,
} from "@jarvis/remote";
import type {
  FcmKind,
  FcmRegistration,
  PushFirebaseOffer,
  PushRegisterResult,
  PushRegistration,
} from "@jarvis/wire";
import type { Broadcaster } from "./broadcast.js";
import { effectiveWebPort, type RemoteConfig } from "./config.js";
import type { DispatchTable, Handler, RemoteControls, SidecarPublisher } from "./dispatch.js";
import type { FirebaseSummary, ServiceAccount } from "./core/push-firebase.js";
import { MESSAGES } from "./messages.js";
import type { PushTarget } from "./notify.js";
import { blobLimitOf, type BlobTable } from "./remote-blob.js";
import {
  remoteKeyAuthorizer,
  remotePushPayload,
  remotePushPolicies,
  type StreamOwners,
} from "./remote-push-policy.js";
import { auditPolicyFor, CHANNEL_POLICY, isRemoteAllowed } from "./remote-policy.js";

const CLOSED_OWNER_STATUS: OwnerStatus = { hasPassword: false, passkeys: [] };

const CLOSED_STATUS: RemoteStatus = {
  enabled: false,
  listening: undefined,
  pairing: { kind: "closed" },
  devices: [],
  problem: undefined,
  // M11 Task 2 minimal compile fix: the real gate value is Task 4's to
  // wire; "off" is the correct closed-bridge default regardless.
  sidecarProxy: "off",
  tailnet: { kind: "off" },
};

/**
 * The one gate. `Object.hasOwn` throughout — against `CHANNEL_POLICY`, the
 * dispatch table and the blob table alike — so a channel named
 * "constructor" or "__proto__" can never read a value off a prototype
 * either way, and a policy-allowed channel that somehow has no table entry
 * answers "unknown-channel" rather than throwing.
 *
 * `blob` (M8 Task 4) is `undefined` for every ordinary `req` and defined
 * only for a completed upload (connection.ts's own byte-length check
 * already ran before `blobLimit` ever let the bytes accumulate — the
 * `blob.length <= maxBytes` check here is belt-and-braces, not the only
 * gate). A blob for a channel the blob table does not know, or one that
 * somehow arrives without a blob at all for a channel the blob table
 * *does* know, is always `forbidden` — a blob channel is never reachable
 * through the M4 `req` path, and a `req` (no blob) is never reachable
 * through the blob one.
 */
export function remoteRequestHandler(
  table: () => DispatchTable,
  blobs: () => BlobTable,
  isPhone = false,
): RequestHandler {
  return async (channel, args, device: AuthenticatedDevice, blob?: Uint8Array) => {
    const remoteOrigin = { kind: "remote" as const, deviceId: device.id, deviceName: device.name };
    const blobTable = blobs();

    if (blob !== undefined) {
      if (Object.hasOwn(blobTable, channel)) {
        // Object.hasOwn just proved this key exists — the cast only strips
        // the `| undefined` noUncheckedIndexedAccess adds for an arbitrary
        // string index.
        const entry = blobTable[channel] as BlobTable[string];
        if (blob.length > entry.maxBytes) return { kind: "forbidden" as const };
        const value = await entry.handler(args, blob, remoteOrigin);
        return { kind: "value" as const, value };
      }
      return Object.hasOwn(CHANNEL_POLICY, channel)
        ? { kind: "forbidden" as const }
        : { kind: "unknown-channel" as const };
    }

    if (Object.hasOwn(blobTable, channel)) return { kind: "forbidden" as const };

    if (!isRemoteAllowed(channel, isPhone)) {
      return Object.hasOwn(CHANNEL_POLICY, channel)
        ? { kind: "forbidden" as const }
        : { kind: "unknown-channel" as const };
    }
    const current = table();
    if (!Object.hasOwn(current, channel)) return { kind: "unknown-channel" as const };
    const handler = (current as Record<string, Handler>)[channel] as Handler;
    // The origin comes only from the bridge's own authenticated device —
    // never from `args`, however it happens to be shaped.
    const value = await handler(args, remoteOrigin);
    return { kind: "value" as const, value };
  };
}

export type RemoteAccessDeps = {
  /** The core is this phone's own Linux: its app is the owner (PHONE_CHANNEL_POLICY). */
  isPhone?: boolean;
  table(): DispatchTable;
  blobs(): BlobTable;
  broadcast: Pick<Broadcaster, "addSink" | "local">;
  language: "ar" | "en";
  createBridge(deps: BridgeDeps): Promise<Bridge>;
  /** Routine lines (not failures); `io.log` is used when absent. */
  logInfo?(line: string): void;
  io: Omit<
    BridgeDeps,
    | "handle"
    | "policies"
    | "authorizeKey"
    | "blobLimit"
    | "errorText"
    | "auditPolicy"
    | "onStatus"
    | "onDeviceDisconnected"
    | "onDeviceLocked"
    | "onIdleDisabled"
    | "notifyDesktop"
  >;
  // Backs remoteKeyAuthorizer's pane/session/docker-follower checks — real
  // ShellManager/SessionManager/DockerFollowers methods in main.ts.
  streams: StreamOwners;
  // Task 7 fills this in (DockerFollowers' own cleanup); a no-op here would
  // leave a disconnected phone's followers running forever, but wiring that
  // up is this dep's caller's job, not this file's.
  onDeviceDisconnected(deviceId: string): void;
  /** B2: one of the device's bridge connections locked (its socket may stay open). */
  onDeviceLocked?(deviceId: string): void;
  onSignedOut?(deviceId?: string): void;
  // M9 Task 3: fired only after `revoke()` below has actually revoked the
  // device (never on a plain disconnect, which is what onDeviceDisconnected
  // above is for) — file-upload.ts's UploadStore.revoke reclaims that
  // device's staged files and in-flight quota reservation on exactly this
  // signal. A device that merely drops its connection keeps its files for
  // their own TTL, so an explicit retry after a dropped socket still finds
  // them.
  onDeviceRevoked(deviceId: string): void;
  // M12 Task 2: fired from the bridge's own idle timer, never from a
  // phone's request and never through settings:save — main.ts's own
  // callback writes `remote.enabled = false` to jarvis.yaml through the
  // same serialized write queue Settings uses (remote-idle.ts). Required
  // here (unlike the bridge's own optional BridgeDeps.onIdleDisabled,
  // which packages/remote leaves optional for its own callers) because the
  // desktop always has a disk to write this to.
  onIdleDisabled(): void;
  // Phase 0: shows a desktop OS notification (main.ts: Electron
  // `Notification`). This file picks the bilingual text for the bridge's
  // notice kind; main.ts only displays it.
  showNotification(title: string, body: string): void;
  // A device joined with the owner password: the generic push, on top of
  // the notification above that names it (notify.ts's deviceJoined).
  onDeviceJoined(): void;
  // M10 Task 4: the Expo push sender's own outbound HTTP client — injected
  // exactly like `io`, so a test drives the whole send lifecycle with a
  // fake `fetch` and never a real socket.
  fetch: FetchLike;
};

/** What a send adds beyond the Expo message: only Firebase phones ever see it. */
export type PushExtras = { kind?: FcmKind; call?: { id: string; video: boolean } };

/** The kind a Firebase push is sealed as — decides the phone's channel and foreground skipping. */
export function fcmKindOf(data: Record<string, string>, extras?: PushExtras): FcmKind {
  if (extras?.kind !== undefined) return extras.kind;
  if (data["kind"] === "chat") return "message";
  // Only a real ring rings; the "your call is on your laptop" note is an ordinary push.
  if (data["kind"] === "call" && extras?.call !== undefined) return "call";
  return "other";
}

/** A conversation or a call replaces itself by its id; every other push gets an id of its own. */
function distinctId(kind: FcmKind, data: Record<string, string>): string {
  const own = data["sessionId"] ?? data["pane"] ?? data["pr"] ?? data["call"] ?? data["login"];
  return `jarvis-${kind}-${own !== undefined && own !== "" ? own.slice(0, 64) : randomBytes(4).toString("hex")}`;
}

/** The notification the phone shows after it opens the sealed payload. */
export function envelopeOf(
  message: ExpoPushMessage,
  kind: FcmKind,
  language: "ar" | "en",
  extras?: PushExtras,
): PushEnvelope {
  const call = extras?.call;
  return {
    t: message.title,
    b: message.body,
    id: message.data["conv"] ?? call?.id ?? distinctId(kind, message.data),
    d: message.data,
    ...(call === undefined
      ? {}
      : {
          c: {
            id: call.id,
            video: call.video,
            accept: MESSAGES.callAccept(language),
            decline: MESSAGES.callDecline(language),
          },
        }),
  };
}

export type RemoteAccess = RemoteControls & {
  start(config: RemoteConfig): Promise<void>;
  apply(config: RemoteConfig): Promise<void>;
  stop(): Promise<void>;
  /** Whether any connection currently subscribes to `channel` — main.ts's
   *  isAwake uses this to wake the metrics/changes ticks for a subscribed
   *  phone even while the window itself is hidden. False before the bridge
   *  has ever started (bridge is undefined — the same closed default every
   *  other control answers pre-start). */
  hasSubscriber(channel: string): boolean;
  /** Whether `deviceId` has an owner-unlocked bridge connection open right now (B2: a phone
   *  sharing its screen in the background counts as alive while it does). A connection that
   *  is open but locked does not count. False pre-start. */
  isDeviceUnlocked(deviceId: string): boolean;
  /** dispatch.ts's SidecarPublisher — see publishSidecar's own comment,
   *  below, for what it does with the manager's loopback URL. */
  publishSidecar: SidecarPublisher["publish"];
  /** The last applied `RemoteConfig.push` — `{enabled:false,
   *  includeProjectNames:false}` before the first `apply`. */
  pushSettings(): { enabled: boolean; includeProjectNames: boolean };
  /** Every device with a registered token — empty before the bridge
   *  exists. */
  pushTargets(): PushTarget[];
  /** "Who is watching" a channel/key right now — empty before the bridge
   *  exists. */
  watchingDevices(channel: string, key?: string): ReadonlySet<string>;
  /** Routes each message by its target's service: Expo's sender, or the user's own Firebase
   *  project (sealed, with `extras`). Drops them (with a log line) when push is off or no
   *  sender exists yet. */
  sendPush(messages: ExpoPushMessage[], extras?: PushExtras): void;
  /** The phone's own Firebase registration (push.ts's laptopEnabled, per the Expo one). */
  registerFcm(deviceId: string, registration: FcmRegistration): Promise<PushRegisterResult>;
  /** What a phone asking "how do I push?" is told: the client options, never the account. */
  pushFirebaseOffer(): PushFirebaseOffer;
  /** The Firebase setup changed (Save, Remove, startup): drops the sender's queue and its
   *  cached access token, and forgets an earlier OAuth refusal. */
  setFirebase(account: ServiceAccount | undefined, summary: FirebaseSummary | undefined): void;
  /** A visible note (a test, or "push is off") to every Firebase phone, whatever the push
   *  switch says. Resolves once the sender has finished; answers how many it queued. */
  sendFirebaseControl(kind: "test" | "unregister"): Promise<number>;
  /** Forgets every phone's Firebase registration (the project was removed). */
  clearAllFcm(): Promise<number>;
  /** Whether Google last refused the account's credentials. */
  fcmAuthFailed(): boolean;
  /** M12 Task 3: records a queued push in the audit log — a no-op before
   *  the bridge exists (nothing was queued if there is nowhere to queue
   *  it). */
  recordPushQueued(deviceId: string, pushKind: string): void;
  /** The Tailscale guard's verdict and renewal. Both wait for `start`'s own
   *  apply, like `apply` does: a verdict sent before it would be dropped. */
  setTailnetBlock(reason: "funnel" | "relay-missing" | "bad-bind" | undefined): Promise<boolean>;
  tailnetReadFailed(): Promise<void>;
  retryListener(): Promise<void>;
  reloadCertificate(): Promise<void>;
  /** The Settings switch turned on: drops the bridge's Funnel latch. */
  rearmTailnet(): Promise<void>;
};

function toBridgeConfig(config: RemoteConfig): BridgeConfig {
  return {
    enabled: config.enabled,
    bindAddress: config.bindAddress,
    port: config.port,
    sidecarProxy: config.sidecarProxy,
    idleDisableMinutes: config.idleDisableMinutes,
    // Phase 1: config.ts has already refused an enabled web section whose
    // effective port is out of range or equal to the bridge's own.
    web: { enabled: config.web.enabled, port: effectiveWebPort(config) },
    tls: {
      ...(config.tls.certPath !== undefined ? { certPath: config.tls.certPath } : {}),
      ...(config.tls.keyPath !== undefined ? { keyPath: config.tls.keyPath } : {}),
    },
    tailnet: { enabled: config.tailnet.enabled, relay: config.tailnet.relay },
  };
}

const DEFAULT_PUSH_SETTINGS = { enabled: false, includeProjectNames: false };

export function createRemoteAccess(deps: RemoteAccessDeps): RemoteAccess {
  let bridge: Bridge | undefined;
  // The promise gate: whichever of start()/apply() calls ensureBridge()
  // first sets this, every other caller awaits the same promise — so two
  // overlapping calls never create a second bridge.
  let creating: Promise<Bridge> | undefined;
  let removeSink: (() => void) | undefined;
  let stopped = false;
  // The last applied RemoteConfig.push — what pushSettings()/sendPush()
  // read, and what registerPush()'s laptopEnabled answers with.
  let currentPush: { enabled: boolean; includeProjectNames: boolean } = DEFAULT_PUSH_SETTINGS;
  // Built once, inside ensureBridge()'s own `.then` — a sender has nothing
  // to send until a bridge (and so a device store) exists.
  let sender: PushSender | undefined;
  let fcmSender: FcmSender | undefined;
  // The user's Firebase project: the account (with the private key) lives only here, in the
  // closure the sender reads, and the summary is the client half a phone is offered.
  let firebase: { account: ServiceAccount; summary: FirebaseSummary } | undefined;
  let signer: { key: string; sign: FcmCredentials["sign"] } | undefined;
  let authFailed = false;

  // Resolves once start() has both obtained the bridge and applied its own
  // config to it. apply() awaits this before doing anything else, so it
  // always lands after start()'s own initial apply — never racing ahead of
  // it, and never calling ensureBridge() itself while start() might still
  // be the one creating the bridge. stop() also resolves this (if start()
  // never got there itself) so an apply() stuck waiting on a start() that
  // never finished — because stop() cut it off first — wakes up and sees
  // `stopped` rather than hanging forever.
  let resolveStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    resolveStarted = resolve;
  });

  function onStatus(status: RemoteStatus): void {
    // Always local (ruling 36): this window's renderer alone, never a
    // broadcast push — a paired phone has no channel that carries a
    // RemoteStatus at all ("remote:update" is desktop-only in
    // REMOTE_PUSH_POLICY, remote-push-policy.ts).
    deps.broadcast.local("remote:update", status);
    if (status.listening !== undefined && removeSink === undefined) {
      removeSink = deps.broadcast.addSink((channel, payload) =>
        bridge?.push(channel, remotePushPayload(channel, payload)),
      );
    } else if (status.listening === undefined && removeSink !== undefined) {
      removeSink();
      removeSink = undefined;
    }
  }

  /** Never throws: an unusable key means no credentials, and so nothing is sent. */
  function fcmCredentials(): FcmCredentials | undefined {
    if (firebase === undefined) return undefined;
    const { account } = firebase;
    try {
      if (signer?.key !== account.privateKey) {
        signer = { key: account.privateKey, sign: createRs256Signer(account.privateKey) };
      }
      return {
        projectId: account.projectId,
        clientEmail: account.clientEmail,
        keyId: account.keyId,
        sign: signer.sign,
      };
    } catch {
      deps.io.log("fcm: the private key could not be read");
      return undefined;
    }
  }

  function setAuthFailed(value: boolean): void {
    if (authFailed === value) return;
    authFailed = value;
    // Settings re-reads its status; a phone has no use for it.
    deps.broadcast.local("remote:pushFirebaseChanged", null);
  }

  function ensureBridge(): Promise<Bridge> {
    if (creating === undefined) {
      creating = deps
        .createBridge({
          ...deps.io,
          handle: remoteRequestHandler(deps.table, deps.blobs, deps.isPhone === true),
          policies: remotePushPolicies(),
          authorizeKey: remoteKeyAuthorizer(deps.streams),
          blobLimit: (channel) => blobLimitOf(deps.blobs(), channel),
          errorText: (code, authChannel) => ({
            text:
              (authChannel === undefined
                ? undefined
                : MESSAGES.remoteAuthErrorText(authChannel, code, deps.language)) ??
              MESSAGES.remoteErrorText(code, deps.language),
            language: deps.language,
          }),
          // M12 Task 3, rule 9: the desktop's own classifier, over the
          // *current* blob table — `deps.blobs()` is read fresh on every
          // call, the same as `blobLimit` above.
          auditPolicy: (channel) => auditPolicyFor(channel, (c) => Object.hasOwn(deps.blobs(), c)),
          onStatus,
          onDeviceDisconnected: deps.onDeviceDisconnected,
          ...(deps.onDeviceLocked === undefined ? {} : { onDeviceLocked: deps.onDeviceLocked }),
          ...(deps.onSignedOut === undefined ? {} : { onSignedOut: deps.onSignedOut }),
          onIdleDisabled: deps.onIdleDisabled,
          notifyDesktop: (kind, deviceName) => {
            const { title, body } = MESSAGES.remoteSecurityNotice(kind, deps.language, deviceName);
            try {
              deps.showNotification(title, body);
            } finally {
              if (kind === "device-joined") deps.onDeviceJoined();
            }
          },
        })
        .then((created) => {
          bridge = created;
          // M10 Task 4: onUnregistered gets only the dead token — it looks
          // up which device that was itself, and a miss (the device was
          // already cleared, or revoked, since this token last sent)
          // is a no-op with a log line carrying no token.
          sender = createPushSender({
            fetch: deps.fetch,
            now: deps.io.now,
            timers: deps.io.timers,
            log: deps.io.log,
            onUnregistered: (token) => {
              const target = created.pushTargets().find((candidate) => candidate.token === token);
              if (target === undefined) {
                deps.io.log("push: onUnregistered for an already-cleared token");
                return;
              }
              void created.clearPushToken(target.deviceId, "not-registered");
            },
          });
          fcmSender = createFcmSender({
            // A 200 from FCM proves the credentials work again; nothing else is read from it.
            fetch: async (url, init) => {
              const response = await deps.fetch(url, init);
              if (response.status === 200 && url.startsWith(FCM_SEND_HOST)) setAuthFailed(false);
              return response;
            },
            now: deps.io.now,
            timers: deps.io.timers,
            log: deps.io.log,
            info: deps.logInfo,
            credentials: fcmCredentials,
            onDead: (token) => {
              const target = created.fcmTargets().find((candidate) => candidate.token === token);
              if (target === undefined) {
                deps.io.log("fcm: onDead for an already-cleared token");
                return;
              }
              void created.clearFcmToken(target.deviceId, "not-registered");
            },
            onAuthFailed: () => setAuthFailed(true),
          });
          return created;
        });
    }
    return creating;
  }

  async function start(config: RemoteConfig): Promise<void> {
    if (stopped) return;
    // I6: `finally`, not a trailing call after `await` — a rejected
    // ensureBridge()/apply() (a bad certificate, a bind failure) must still
    // resolve `started`, or every apply() queued behind it (this call and
    // every later one) would hang forever rather than ever retrying.
    try {
      const b = await ensureBridge();
      if (stopped) return;
      currentPush = config.push;
      await b.apply(toBridgeConfig(config));
    } finally {
      resolveStarted?.();
    }
  }

  async function applyConfig(config: RemoteConfig): Promise<void> {
    if (stopped) return;
    await started;
    if (stopped) return;
    const b = await ensureBridge();
    if (stopped) return;
    currentPush = config.push;
    await b.apply(toBridgeConfig(config));
  }

  // Task 4 rule 1: parses the manager's own loopback URL, forwards only
  // `{ kind, port, basicAuth }` to the bridge — never the path or query,
  // which stay on this side of the wire and are recombined with the
  // bridge's fixed `/s/<handle>/?k=<key>` answer below (ruling 7) — and
  // turns that path-only answer into the absolute https URL the phone
  // actually loads. `bridge.publishSidecar` already guarantees a
  // successful `{ url }` only when `listening.certificate.hostname` is
  // defined (bridge.ts's own gate), so the `needs-certificate` fallback
  // here is defence in depth, never the path a correctly wired bridge
  // takes.
  const publishSidecar: SidecarPublisher["publish"] = (deviceId, target) => {
    let parsed: URL;
    try {
      parsed = new URL(target.url);
    } catch {
      return { ok: false, reason: "bad-target" };
    }
    // `URL.port` is `""` for the scheme's default port (e.g.
    // `http://127.0.0.1:80/`), and `Number("")` is `0` — already caught by
    // `port < 1` below. Deliberate: every manager here (code-server,
    // dbgate-serve, headlamp-server) always spawns on an ephemeral port, so
    // a manager URL that omits the port is not a shape this code ever
    // expects to see, not something worth a default for.
    const port = Number(parsed.port);
    if (
      parsed.protocol !== "http:" ||
      parsed.hostname !== "127.0.0.1" ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      return { ok: false, reason: "bad-target" };
    }
    if (bridge === undefined) return { ok: false, reason: "not-listening" };

    const published = bridge.publishSidecar(deviceId, {
      kind: target.kind,
      port,
      ...(target.basicAuth !== undefined ? { basicAuth: target.basicAuth } : {}),
    });
    if ("unavailable" in published) return { ok: false, reason: published.unavailable };

    const listening = bridge.status().listening;
    if (listening === undefined || listening.certificate.hostname === undefined) {
      return { ok: false, reason: "needs-certificate" };
    }

    // `published.url` is always exactly `/s/<handle>/?k=<key>`
    // (sidecar-registry.ts's own publish()) — parsed rather than
    // string-sliced so a change to that shape fails loudly here (an empty
    // `handle`/`key` refuses the publish below) instead of silently
    // composing `https://host:port/s//…?k=` for the phone.
    const registryUrl = new URL(published.url, "http://sidecar.invalid");
    const handle = registryUrl.pathname.split("/")[2];
    const key = registryUrl.searchParams.get("k");
    if (handle === undefined || handle === "" || key === null || key === "") {
      return { ok: false, reason: "not-listening" };
    }

    // Ruling 7: the sidecar's own pathname replaces the registry URL's
    // trailing "/", `k` is appended to the sidecar's own query (or becomes
    // the whole query, if it had none), and the sidecar's own fragment
    // rides along last, untouched.
    const query = parsed.search === "" ? `?k=${key}` : `${parsed.search}&k=${key}`;
    const url = `https://${listening.certificate.hostname}:${listening.port}/s/${handle}${parsed.pathname}${query}${parsed.hash}`;
    return { ok: true, url };
  };

  return {
    status: () => bridge?.status() ?? CLOSED_STATUS,
    async openPairing(): Promise<PairingResult> {
      return bridge === undefined ? "unavailable" : bridge.openPairing();
    },
    cancelPairing(): void {
      bridge?.cancelPairing();
    },
    decidePairing(requestId: string, approve: boolean): boolean {
      return bridge?.decidePairing(requestId, approve) ?? false;
    },
    async revoke(deviceId: string): Promise<boolean> {
      if (bridge === undefined) return false;
      const ok = await bridge.revoke(deviceId);
      // Only a real revoke fires this — never a disconnect, and never a
      // revoke() call that found no bridge or no such device to revoke.
      if (ok) deps.onDeviceRevoked(deviceId);
      return ok;
    },
    hasSubscriber(channel: string): boolean {
      return bridge?.hasSubscriber(channel) ?? false;
    },
    isDeviceUnlocked(deviceId: string): boolean {
      return bridge?.hasUnlockedConnection(deviceId) ?? false;
    },
    // Phase 0: plain pass-throughs to the bridge's owner store, with the
    // same closed defaults as every other control before the bridge exists.
    ownerStatus: () => bridge?.ownerStatus() ?? CLOSED_OWNER_STATUS,
    async setOwnerPassword(current, next): Promise<SetOwnerPasswordResult> {
      if (bridge === undefined) return { ok: false, code: "unavailable" };
      return bridge.setOwnerPassword(current, next);
    },
    async deletePasskey(credentialId: string): Promise<boolean> {
      return bridge === undefined ? false : bridge.deletePasskey(credentialId);
    },
    async signOutEverywhere(): Promise<void> {
      await bridge?.signOutEverywhere();
    },
    publishSidecar,
    pushSettings: () => currentPush,
    pushTargets: () => {
      if (bridge === undefined) return [];
      return [
        ...bridge.pushTargets().map((target) => ({ ...target, service: "expo" as const })),
        // The push key stays in the bridge: sendPush looks it up by token, and nothing
        // that lists targets (Settings, the notifier) ever sees it.
        ...bridge.fcmTargets().map((target) => ({
          deviceId: target.deviceId,
          token: target.token,
          platform: "android" as const,
          language: target.language,
          service: "fcm" as const,
        })),
      ];
    },
    watchingDevices: (channel, key) => bridge?.watchingDevices(channel, key) ?? new Set(),
    sendPush(messages: ExpoPushMessage[], extras?: PushExtras): void {
      if (!currentPush.enabled || (sender === undefined && fcmSender === undefined)) {
        deps.io.log(`push: dropped n=${messages.length} (disabled or not listening)`);
        return;
      }
      const fcmByToken = new Map(
        (bridge?.fcmTargets() ?? []).map((target) => [target.token, target] as const),
      );
      for (const message of messages) {
        const target = fcmByToken.get(message.to);
        if (target === undefined) {
          // Today's Expo path: no call-end push exists there, and `extras` never reaches it.
          if (extras?.kind !== "call-end") sender?.enqueue(message);
          continue;
        }
        if (fcmSender === undefined || firebase === undefined) {
          deps.io.log("push: dropped n=1 (no Firebase project)");
          continue;
        }
        const kind = fcmKindOf(message.data, extras);
        try {
          fcmSender.enqueue({
            token: target.token,
            data: sealPush(
              target.pushKey,
              kind,
              envelopeOf(message, kind, target.language, extras),
            ),
            priority: kind === "call-end" ? "NORMAL" : "HIGH",
          });
        } catch {
          // A bad stored key: the error text could name nothing secret, but is not worth keeping.
          deps.io.log("push: dropped n=1 (could not seal)");
        }
      }
    },
    setFirebase(account, summary): void {
      firebase =
        account !== undefined && summary !== undefined && account.projectId === summary.projectId
          ? { account, summary }
          : undefined;
      signer = undefined;
      fcmSender?.reset();
      setAuthFailed(false);
    },
    fcmAuthFailed: () => authFailed,
    pushFirebaseOffer(): PushFirebaseOffer {
      if (firebase === undefined) return { kind: "none" };
      const { projectId, senderId, appId, apiKey } = firebase.summary;
      return { kind: "firebase", options: { projectId, senderId, appId, apiKey } };
    },
    async registerFcm(
      deviceId: string,
      registration: FcmRegistration,
    ): Promise<PushRegisterResult> {
      const refused = {
        registered: false as const,
        text: MESSAGES.pushRegisterInvalid(deps.language),
        language: deps.language,
      };
      if (
        bridge === undefined ||
        firebase === undefined ||
        registration.projectId !== firebase.summary.projectId
      ) {
        return refused;
      }
      const result = await bridge.setFcmToken(deviceId, registration);
      return result === "ok" ? { registered: true, laptopEnabled: currentPush.enabled } : refused;
    },
    async sendFirebaseControl(kind: "test" | "unregister"): Promise<number> {
      if (bridge === undefined || fcmSender === undefined || firebase === undefined) return 0;
      let queued = 0;
      for (const target of bridge.fcmTargets()) {
        const language = target.language;
        const note =
          kind === "test"
            ? { t: MESSAGES.pushTestTitle(language), b: MESSAGES.pushTestBody(language) }
            : { t: MESSAGES.pushOffTitle(language), b: MESSAGES.pushOffBody(language) };
        try {
          const outcome = fcmSender.enqueue({
            token: target.token,
            data: sealPush(target.pushKey, kind, { ...note, id: `jarvis-${kind}`, d: {} }),
            priority: "HIGH",
          });
          if (outcome === "queued") queued += 1;
        } catch {
          deps.io.log("push: dropped n=1 (could not seal)");
        }
      }
      if (queued > 0) await fcmSender.flush();
      return queued;
    },
    async clearAllFcm(): Promise<number> {
      return bridge === undefined ? 0 : bridge.clearAllFcm("removed");
    },
    recordPushQueued(deviceId: string, pushKind: string): void {
      bridge?.recordPushQueued(deviceId, pushKind);
    },
    async registerPush(
      deviceId: string,
      registration: PushRegistration,
    ): Promise<PushRegisterResult> {
      if (bridge === undefined) {
        return {
          registered: false,
          text: MESSAGES.pushRegisterInvalid(deps.language),
          language: deps.language,
        };
      }
      const result = await bridge.setPushToken(deviceId, registration);
      if (result === "ok") return { registered: true, laptopEnabled: currentPush.enabled };
      return {
        registered: false,
        text: MESSAGES.pushRegisterInvalid(deps.language),
        language: deps.language,
      };
    },
    async unregisterPush(deviceId: string): Promise<void> {
      if (bridge === undefined) return;
      await bridge.clearPushToken(deviceId, "unregistered");
      await bridge.clearFcmToken(deviceId, "unregistered");
    },
    async setTailnetBlock(reason): Promise<boolean> {
      await started;
      if (stopped || bridge === undefined) return false;
      return bridge.setTailnetBlock(reason);
    },
    async tailnetReadFailed(): Promise<void> {
      await started;
      if (!stopped) await bridge?.tailnetReadFailed();
    },
    async retryListener(): Promise<void> {
      await started;
      if (!stopped) await bridge?.retryListener();
    },
    async reloadCertificate(): Promise<void> {
      await started;
      if (!stopped) await bridge?.reloadCertificate();
    },
    async rearmTailnet(): Promise<void> {
      await started;
      if (!stopped) await bridge?.rearmTailnet();
    },
    start,
    apply: applyConfig,
    async stop(): Promise<void> {
      stopped = true;
      // Unblocks any apply() still waiting on start(): whether or not
      // start() itself ever got there, apply() wakes up, sees `stopped`,
      // and returns without ever touching the bridge.
      resolveStarted?.();
      if (creating !== undefined) {
        // start()/apply() may already be on their way to a bridge that
        // hasn't finished creating yet — wait for it so it can be stopped
        // properly rather than left dangling. A createBridge() that itself
        // rejects leaves nothing to stop.
        try {
          await creating;
        } catch {
          // Nothing to stop.
        }
      }
      // Before the bridge itself: a queued or in-flight send must not
      // outlive stop() (rule: "sender.stop() observable as no fetch after
      // a queued message").
      sender?.stop();
      fcmSender?.stop();
      if (bridge !== undefined) await bridge.stop();
      // Idempotent, and a belt-and-braces removal even though a listener
      // shutdown already drives `onStatus` with `listening: undefined`
      // above — nothing here may leave the sink attached after `stop()`.
      if (removeSink !== undefined) {
        removeSink();
        removeSink = undefined;
      }
    },
  };
}
