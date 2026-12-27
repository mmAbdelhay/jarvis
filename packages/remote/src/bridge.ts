// The bridge lifecycle: the one gate deciding whether anything listens.
// Composes the pure units from earlier tasks — devices, audit, pairing, the
// hub — behind a single `createBridge(deps)`, with an injected `listen`
// (Task 8 wires the real TLS listener) and an injected `loadCertificate`
// (certificate.ts, imported here as types only — the value import would
// pull `@peculiar/x509` into `@jarvis/remote`'s main entry).
//
// The gate (rule 3): a listener is "wanted" only while the bridge is
// enabled, not stopped, its devices and owner files are readable, an owner
// password exists (Phase 0), its configured address is a real IP literal, and — the "off by default" rule — either a
// device is already paired, a pairing window (or its confirmation, or a
// pair socket already in flight) is open, or Tailscale access is on with
// every one of its own conditions met (`tailnetStatus`). A Funnel block
// overrides all of that until the switch is turned off or re-enabled. So does
// the wait for the guard's first read, after which only a paired device keeps
// the listener up until that read succeeds. Every public method that can
// change any of those inputs awaits `reconcile()`, the only place the gate
// is ever evaluated. `reconcile()` is itself serialised on a promise queue
// so two overlapping calls (a `revoke` racing an `apply`, say) never step on
// each other opening or closing the listener.

import { join } from "node:path";
import { isHostname, type PairingLink, type PeerInfo, webPairingUrl } from "@jarvis/wire";
import { canonicalAddress } from "./address.js";
import { createAuditLog } from "./audit.js";
import type { CertificateConfig, CertificateMaterial } from "./certificate.js";
import type {
  AuditPolicy,
  AuthorizeKey,
  ConnectionDeps,
  ErrorText,
  RequestHandler,
} from "./connection.js";
import type { DeviceFcm, DevicePush, DeviceStore } from "./devices.js";
import { createDeviceStore } from "./devices.js";
import { createHub } from "./hub.js";
import { bindKindOf } from "./interfaces.js";
import type { OriginClass } from "./origin.js";
import type { OwnerHashParams } from "./owner.js";
import { createOwnerStore } from "./owner.js";
import { createLoginLimits } from "./login-limits.js";
import { createOwnerAuth, type DesktopNoticeKind } from "./owner-auth.js";
import { createSessionStore } from "./sessions.js";
import { describeError } from "./io.js";
import type { Clock, RandomBytes, RemoteFs, SessionHandlers, SocketLike, Timers } from "./io.js";
import type { ChannelPolicies } from "./policy.js";
import { createPairSession } from "./pair-session.js";
import type { PairJoinDeps } from "./pair-session.js";
import { createPairing } from "./pairing.js";
// Type-only: `proxy.ts` (node:http/node:net) never becomes reachable from
// this file's *value* imports — only its shape is needed to type
// `ListenOptions.proxy`/`BridgeDeps.createProxy`. The bridge never
// constructs a `SidecarProxy` itself; `deps.createProxy` (injected, like
// `listen`) is the only thing that ever does.
import type { SidecarProxy } from "./proxy.js";
import { CLOSE, formatPairingUri, PROTOCOL_VERSION } from "./protocol.js";
import { createSidecarRegistry } from "./sidecar-registry.js";
import type { SidecarRegistry, SidecarTarget } from "./sidecar-registry.js";
// Type-only, like proxy.ts above: web-server.ts (node:https) stays
// unreachable from this file's value imports.
import type { WebManifest } from "./web-server.js";

export type BridgeConfig = {
  enabled: boolean;
  bindAddress: string;
  port: number;
  tls: { certPath?: string; keyPath?: string };
  sidecarProxy: boolean;
  /**
   * Minutes of idleness (rule 2) before the bridge closes its own listener;
   * 0 = never. Controller ruling (M12 Task 1): optional because the
   * desktop's `toBridgeConfig` doesn't pass it yet — Task 2 wires the real
   * value through `apply()`. Absent is treated exactly like `0`.
   */
  idleDisableMinutes?: number;
  /**
   * Phase 1: the static web client listener beside the bridge. `port` is
   * the effective port (the desktop computes it; it must differ from
   * `port`). The listener runs only while the web gate is "on".
   */
  web: { enabled: boolean; port: number };
  /** Controlling this machine from other Jarvis devices over Tailscale. */
  tailnet: { enabled: boolean; relay: boolean };
};

/**
 * The config ceiling (rule 1) — one week, in minutes. `desktop/src/config.ts`'s
 * own validator uses the identical number in its error message ("...must be
 * a whole number of minutes from 0 to 10080"); a test here asserts equality
 * so the two can never drift apart silently.
 */
export const IDLE_DISABLE_MAX_MINUTES = 10_080;

/** Fix round 1 (review minor): `recordPushQueued`'s own bound on `pushKind`
 *  — see that function's comment. */
const PUSH_KIND_MAX_CHARS = 32;

export type ListenOptions = {
  host: string;
  port: number;
  cert: string;
  key: string;
  // Passed only when the sidecar gate would be "on" for this material and
  // config (rule 5) — `listenTls` routes `/s/...` requests/upgrades to it
  // and destroys everything else under that path when it is `undefined`.
  proxy: SidecarProxy | undefined;
  // The web client's origin while the web listener is up, read per
  // upgrade; `undefined` means only no-Origin and the native Origin pass
  // the `/rpc` and `/pair` check (origin.ts).
  webOrigin: () => string | undefined;
  // `origin` is the upgrade's Origin class (origin.ts); omitted means no
  // Origin. Web-origin sockets are closed when the web listener closes.
  onSocket(
    kind: "rpc" | "pair",
    socket: SocketLike,
    remoteAddress: string,
    origin?: OriginClass,
  ): SessionHandlers;
  log(line: string): void;
  // True only for relay mode on a loopback host: every connection must then
  // open with a PROXY v2 header (proxy-front.ts). `listenTls` rejects it elsewhere.
  proxyProtocol?: boolean;
};

export type Listener = { port: number; close(): Promise<void> };

export type Listen = (options: ListenOptions) => Promise<Listener>;

/** What the bridge hands `listenWeb` (web-server.ts's `listenWeb` accepts it). */
export type WebListenOptions = {
  host: string;
  port: number;
  cert: string;
  key: string;
  /** The certificate's DNS name: the only Host the listener answers. */
  name: string;
  manifest: WebManifest;
  /** The bridge's bound port, for the CSP's `connect-src`. */
  bridgePort: number;
  /** What `/jarvis-peer.json` answers, read per request: `undefined` unless Tailscale access is on. */
  peer: () => PeerInfo | undefined;
  /** As `ListenOptions.proxyProtocol`. */
  proxyProtocol?: boolean;
};

export type ListenWeb = (options: WebListenOptions) => Promise<Listener>;

/**
 * Phase 1's web gate. `off` covers a disabled toggle, a bridge that isn't
 * listening, and the two failures `reason` names: the web port equal to
 * the bridge's own, or the web port failing to bind (the bridge stays up).
 */
export type RemoteWebStatus =
  | { kind: "off"; reason?: "port-conflict" | "listen-failed" }
  | { kind: "needs-certificate" | "needs-owner-password" | "not-built" }
  | { kind: "on"; port: number; origin: string };

/**
 * The Tailscale access gate. Joins are allowed only while `on`. `off` covers
 * the switch or `enabled` being off. `funnel` holds until the switch is turned
 * off or re-enabled (`rearmTailnet`). `unverified` is the switch coming on,
 * until a read of Tailscale has succeeded. Every other reason ends as soon as
 * it stops being true.
 */
export type RemoteTailnetStatus =
  | { kind: "off" }
  | { kind: "on" }
  | { kind: "blocked"; reason: TailnetBlockReason };

type TailnetBlockReason =
  | "no-owner-password"
  | "no-certificate"
  | "bad-bind"
  | "funnel"
  | "relay-missing"
  | "unverified";

export type RemoteProblem =
  | "bad-address"
  | "listen-failed"
  | "certificate-failed"
  | "devices-unreadable"
  | "devices-write-failed"
  /** Enabled in config, but no owner password exists yet (Phase 0): the
   *  bridge never listens without one. Config is left as it is, so setting
   *  a password is all it takes to come up. */
  | "no-owner-password"
  /** owner.json exists but could not be read or parsed — sticky, like
   *  devices-unreadable. */
  | "owner-unreadable"
  /** sessions.json exists but could not be read — sticky; the bridge never
   *  listens rather than overwrite the refresh tokens it holds. */
  | "sessions-unreadable";

/** What desktop Settings shows of the owner account — never a hash, a
 *  salt or a passkey's public key. */
export type OwnerStatus = {
  hasPassword: boolean;
  passkeys: { id: string; label: string; createdAt: number }[];
};

/** `mismatch` (the confirm field) never reaches here — it is the
 *  renderer's own check. */
export type OwnerPasswordError =
  | "too-short"
  | "too-long"
  | "current-required"
  | "current-wrong"
  | "unavailable"
  | "write-failed";

export type SetOwnerPasswordResult = { ok: true } | { ok: false; code: OwnerPasswordError };

export type RemoteDeviceStatus = {
  id: string;
  name: string;
  pairedAt: number;
  lastSeenAt: number | undefined;
  connected: boolean;
  /** Phase 1: present only for a device paired from the browser build,
   *  mirroring DeviceSummary.client; absent means the app. */
  client?: "web";
  /** Platform only, mirroring DeviceSummary.push — never the token (M10). */
  push?: "ios" | "android";
};

export type RemotePairingStatus =
  | { kind: "closed" }
  | {
      kind: "open";
      uri: string;
      expiresAt: number;
      /** Phase 1: the same pairing data as a browser link
       *  (`webPairingUrl`), present only while the web listener is on. */
      webUri?: string;
    }
  | {
      kind: "confirming";
      requestId: string;
      deviceName: string;
      /** P15/D4: the connecting socket's source address, same value as
       *  pairing.ts's PairingStatus — see there for why. */
      address: string;
      expiresAt: number;
    };

/**
 * Rule 6: `armed` while a timer is live (`disableAt` is when it fires);
 * `disabled` is the persisted record of the last time it did — kept across
 * `apply()` calls whose config still has `enabled: false` (rule 5).
 */
export type RemoteIdleStatus =
  | { kind: "armed"; disableAt: number }
  | { kind: "disabled"; at: number; afterMinutes: number };

export type RemoteStatus = {
  enabled: boolean;
  listening:
    | {
        host: string;
        port: number;
        fingerprint: string;
        certificate: { source: "self-signed" | "configured"; hostname: string | undefined };
      }
    | undefined;
  pairing: RemotePairingStatus;
  devices: RemoteDeviceStatus[];
  problem: RemoteProblem | undefined;
  sidecarProxy: "off" | "needs-certificate" | "on";
  /**
   * Controller ruling (M12 Task 1, follow-up): optional for the same reason
   * as `BridgeDeps.onIdleDisabled`/`BridgeConfig.idleDisableMinutes` — the
   * desktop build stays green until Task 2 wires this field through its own
   * `RemoteStatus` consumers. `status()` (below) always sets it regardless.
   */
  idle?: RemoteIdleStatus;
  /**
   * Phase 0: bumped whenever the owner account changes from the remote
   * side (a passkey registered from a phone or browser), so desktop
   * Settings re-reads `ownerStatus()` without being reopened.
   */
  ownerVersion?: number;
  /**
   * Phase 1: the web client listener's gate. Optional in the type for the
   * same reason as `idle` (Task 9 wires the desktop's consumers);
   * `status()` always sets it.
   */
  web?: RemoteWebStatus;
  tailnet: RemoteTailnetStatus;
};

/** The non-`undefined` half of `RemoteStatus.listening` — the shape this module's own `listening` variable holds. */
type ListeningInfo = Extract<RemoteStatus["listening"], object>;

export type PairingResult = "opened" | "disabled" | "unavailable";

export type BridgeDeps = {
  dir: string;
  fs: RemoteFs;
  random: RandomBytes;
  now: Clock;
  timers: Timers;
  listen: Listen;
  loadCertificate(config: CertificateConfig): Promise<CertificateMaterial>;
  createProxy(registry: SidecarRegistry): SidecarProxy | undefined;
  handle: RequestHandler;
  policies: ChannelPolicies;
  authorizeKey: AuthorizeKey;
  blobLimit: ConnectionDeps["blobLimit"];
  errorText: ErrorText;
  /** M12 Task 3: the desktop's own `auditPolicyFor` — this package never
   *  names a channel, it only asks. */
  auditPolicy(channel: string): AuditPolicy;
  enforceFileModes: boolean;
  /** Test-only: a lower scrypt cost for owner.json. Production omits it. */
  ownerHashParams?: OwnerHashParams;
  /** The OS hostname: the peer file's `label`. */
  hostname(): string;
  log(line: string): void;
  onStatus(status: RemoteStatus): void;
  onDeviceDisconnected(deviceId: string): void;
  /** B2: one of the device's connections just locked (logout, expiry, sign-out
   *  everywhere) — its socket may stay open. Optional; defaults to a no-op. */
  onDeviceLocked?(deviceId: string): void;
  /** A device signed out, or (no id) every login ended: password change, passkey removed,
   *  "Sign out everywhere". */
  onSignedOut?(deviceId?: string): void;
  /**
   * Controller ruling (M12 Task 1): optional so the desktop build stays
   * green until Task 2 wires the real handler in. Called once, after the
   * idle timer has already closed the listener and the "idle-disabled"
   * audit line and `RemoteStatus.idle` have already been updated — never
   * from `stop()` (rule 7).
   */
  onIdleDisabled?(): void;
  /** Phase 0: a desktop OS notification — a login lockout (global, or one
   *  device's, with that device's name), a refresh token presented again, or
   *  a device joining with the owner password (with its name). Optional;
   *  defaults to a no-op. */
  notifyDesktop?(kind: DesktopNoticeKind, deviceName?: string): void;
  /**
   * Phase 1: starts the static web listener (listen.ts's `listenWeb`).
   * Optional until the desktop wires it (Task 9); absent reads as
   * "not-built".
   */
  listenWeb?: ListenWeb;
  /**
   * Phase 1: the built web export, or `undefined` when there is none
   * ("not-built"). A rejection is treated the same, never thrown into the
   * lifecycle. Optional until the desktop wires it (Task 9).
   */
  loadWebManifest?(): Promise<WebManifest | undefined>;
};

export type Bridge = {
  apply(config: BridgeConfig): Promise<void>;
  openPairing(): Promise<PairingResult>;
  cancelPairing(): void;
  decidePairing(requestId: string, approve: boolean): boolean;
  revoke(deviceId: string): Promise<boolean>;
  publishSidecar(
    deviceId: string,
    target: SidecarTarget,
  ):
    | { url: string }
    | {
        unavailable: "off" | "needs-certificate" | "not-listening" | "unknown-device" | "locked";
      };
  push(channel: string, payload: unknown): void;
  hasSubscriber(channel: string): boolean;
  /** Whether the device has an open, owner-logged-in (unlocked) connection right now. */
  hasUnlockedConnection(deviceId: string): boolean;
  /** Stores this device's Expo push registration beside its record. Answers
   *  "write-failed" (sets `problem = "devices-write-failed"`, the `revoke`
   *  pattern) on a persist failure — never the token, in the return value or
   *  anywhere else (M10). */
  setPushToken(
    deviceId: string,
    push: Omit<DevicePush, "registeredAt">,
  ): Promise<"ok" | "unknown-device" | "write-failed">;
  /** Clears this device's push registration; answers whether a token was
   *  actually cleared (audited `push-cleared` only when it was). */
  clearPushToken(deviceId: string, reason: "unregistered" | "not-registered"): Promise<boolean>;
  /** phone-push: stores this device's Firebase registration (token + push key) beside its record. Same failure contract as `setPushToken`; neither secret appears in a return value, log or audit line. */
  setFcmToken(
    deviceId: string,
    fcm: Omit<DeviceFcm, "registeredAt">,
  ): Promise<"ok" | "unknown-device" | "write-failed">;
  /** Clears this device's Firebase registration; answers whether one was actually cleared (audited only then). */
  clearFcmToken(
    deviceId: string,
    reason: "unregistered" | "not-registered" | "removed",
  ): Promise<boolean>;
  /** Clears every Firebase registration (the laptop's Firebase project was removed); answers how many. */
  clearAllFcm(reason: "removed"): Promise<number>;
  /** Every device with a Firebase registration — the sender's send list. */
  fcmTargets(): ReturnType<DeviceStore["fcmTargets"]>;
  /** M12 Task 3 rule 6: records `{kind:"push-queued", deviceId, pushKind}` —
   *  never the token, the title, the body or the project. `pushKind` is
   *  validated no further than being a string (it is a wire enum
   *  upstream). */
  recordPushQueued(deviceId: string, pushKind: string): void;
  /** Every device with a registered token — the sender's send list. */
  pushTargets(): ReturnType<DeviceStore["pushTargets"]>;
  /** "Who is watching" a channel/key right now — the empty set unless a
   *  listener is actually up (M10 rule 6). */
  watchingDevices(channel: string, key?: string): ReadonlySet<string>;
  status(): RemoteStatus;
  /** Phase 0: the owner account, for desktop Settings only. */
  ownerStatus(): OwnerStatus;
  /** Sets the first owner password (`current` ignored) or changes it
   *  (`current` required and verified). The password is never logged,
   *  audited, echoed in an error or returned. */
  setOwnerPassword(current: string | undefined, next: string): Promise<SetOwnerPasswordResult>;
  /** False for an unknown id or a failed write (the passkey is gone from
   *  memory either way once it existed). */
  deletePasskey(credentialId: string): Promise<boolean>;
  signOutEverywhere(): Promise<void>;
  /** The guard's verdict. `"funnel"` closes every listener and latches: from
   *  then on only `rearmTailnet`, turning the switch off or a restart reopens
   *  them. With the switch off it is ignored. `undefined` clears
   *  `"relay-missing"` and `"bad-bind"`, never that latch. Any verdict ends
   *  `unverified`: only a successful read sends one. False when the verdict
   *  was dropped (the switch off, or the bridge stopped), so it has to be sent
   *  again. */
  setTailnetBlock(reason: "funnel" | "relay-missing" | "bad-bind" | undefined): Promise<boolean>;
  /** A read of Tailscale failed. It decides nothing, but it was the read a
   *  paired device was waiting on, so that device stops waiting. */
  tailnetReadFailed(): Promise<void>;
  /** With the switch on and the last listen failed, tries it again: the
   *  Tailscale address may have come up since. Does nothing otherwise. */
  retryListener(): Promise<void>;
  /** The user turned Tailscale access on again: drops the Funnel latch, and
   *  the guard evaluates Funnel afresh. `"relay-missing"` stays until the
   *  guard has confirmed the forward. */
  rearmTailnet(): Promise<void>;
  /** Restarts the listeners on the certificate now on disk (a renewal). */
  reloadCertificate(): Promise<void>;
  stop(): Promise<void>;
};

/**
 * Sticky problems (rule 5 / ruling P9): once set, never overwritten by the
 * transient bad-address recompute each reconcile step runs. `devices-unreadable`
 * and `devices-write-failed` are permanent for this bridge's lifetime;
 * `listen-failed` and `certificate-failed` are sticky only until the next
 * successful listen or the next `apply()` — both of those clear them
 * explicitly, elsewhere.
 */
/** How long a paired device waits for the guard's first read: that read's own timeout. */
const TAILNET_FIRST_READ_MS = 10_000;

function isStickyProblem(problem: RemoteProblem | undefined): boolean {
  return (
    problem === "devices-unreadable" ||
    problem === "devices-write-failed" ||
    problem === "owner-unreadable" ||
    problem === "sessions-unreadable" ||
    problem === "listen-failed" ||
    problem === "certificate-failed"
  );
}

/**
 * Rule 4's gate, factored out so both `step()` (deciding whether to hand
 * `deps.createProxy` a registry at listen time, from the certificate it
 * just loaded) and `status()` (reporting the same fact from the already-
 * `listening` record) apply the identical condition: "off" only when the
 * config itself has the toggle off; "on" only for a *configured* certificate
 * that actually carries a DNS name; "needs-certificate" for the self-signed
 * or no-SAN case in between.
 */
function computeSidecarGate(
  sidecarProxyEnabled: boolean,
  certificate: { source: "self-signed" | "configured"; hostname: string | undefined },
): "off" | "needs-certificate" | "on" {
  if (!sidecarProxyEnabled) return "off";
  if (certificate.source !== "configured" || certificate.hostname === undefined) {
    return "needs-certificate";
  }
  return "on";
}

/**
 * Final review, I2: the first *plain* hostname, not the first SAN — a wildcard
 * (`*.example.com`) or single-label (`localhost`) first entry is not something
 * `parsePairingUri` (@jarvis/wire) can parse back out of a pairing link's
 * `name`, so using it unfiltered would make the gate say "on" and Settings say
 * "real certificate" for a link the phone can't actually parse.
 */
function certificateInfoOf(material: CertificateMaterial): ListeningInfo["certificate"] {
  return { source: material.source, hostname: material.dnsNames.find(isHostname) };
}

/**
 * A Tailscale address, or loopback when the relay forwards the tailnet to it.
 * Anything else — a LAN address, a wildcard — would offer the password join
 * beyond the tailnet.
 */
function tailnetBindAllowed(bindAddress: string, relay: boolean): boolean {
  const host = canonicalAddress(bindAddress);
  if (host === undefined) return false;
  const kind = bindKindOf(host);
  return kind === "mesh" || (kind === "loopback" && relay);
}

/** Relay mode: the relay sits in front of a loopback bind and says who really connected. */
function usesProxyProtocol(current: BridgeConfig, host: string): boolean {
  return current.tailnet.enabled && current.tailnet.relay && bindKindOf(host) === "loopback";
}

/** A browser's Origin for `https://name:port` leaves out the default port. */
function webOriginFor(name: string, port: number): string {
  return port === 443 ? `https://${name}` : `https://${name}:${port}`;
}

/**
 * Rule 1: defence in depth behind `config.ts`'s own validator, and the
 * setTimeout-overflow guard the M3->M4 handover asked for. `0`/absent is
 * always valid ("never"); anything else must be a finite integer in
 * `1...IDLE_DISABLE_MAX_MINUTES` or it is treated as `0` and logged once —
 * in particular this is what keeps a non-finite value (`NaN`, `Infinity`)
 * from ever reaching `deps.timers.setTimeout` as a delay.
 */
function resolveIdleDisableMinutes(raw: number | undefined, log: (line: string) => void): number {
  if (raw === undefined) return 0;
  if (Number.isInteger(raw) && raw >= 0 && raw <= IDLE_DISABLE_MAX_MINUTES) return raw;
  log("bridge: idleDisableMinutes ignored");
  return 0;
}

export async function createBridge(deps: BridgeDeps): Promise<Bridge> {
  const auditLog = createAuditLog({
    fs: deps.fs,
    path: join(deps.dir, "audit.log"),
    now: deps.now,
    enforceFileModes: deps.enforceFileModes,
    onError: (detail) => deps.log(`bridge: audit log failed: ${detail}`),
  });

  const devices = createDeviceStore({
    fs: deps.fs,
    path: join(deps.dir, "devices.json"),
    random: deps.random,
    now: deps.now,
    enforceFileModes: deps.enforceFileModes,
    log: deps.log,
  });

  const owner = createOwnerStore({
    fs: deps.fs,
    path: join(deps.dir, "owner.json"),
    random: deps.random,
    now: deps.now,
    enforceFileModes: deps.enforceFileModes,
    ...(deps.ownerHashParams !== undefined ? { hashParams: deps.ownerHashParams } : {}),
  });

  // Rule 5: one registry for this bridge's whole lifetime, emptied (never
  // recreated) on every device revoke, listener teardown/restart and stop —
  // see the `sidecarRegistry.clear()`/`revokeDevice()` calls below.
  const sidecarRegistry = createSidecarRegistry({ random: deps.random, now: deps.now });

  let devicesReadable = true;
  let problem: RemoteProblem | undefined;
  // A failed `setPush` leaves the new record in memory so the caller can
  // retry it. This marker defers its audit line until a later call makes the
  // registration durable, even though that retry is value-identical.
  const unsavedPushRegistrations = new Set<string>();

  try {
    await devices.load();
  } catch (error) {
    devicesReadable = false;
    problem = "devices-unreadable";
    deps.log(`bridge: devices.load failed: ${describeError(error)}`);
    auditLog.record({ kind: "error", detail: describeError(error) });
  }

  let ownerReadable = true;
  try {
    await owner.load();
  } catch (error) {
    ownerReadable = false;
    problem ??= "owner-unreadable";
    deps.log(`bridge: owner.load failed: ${describeError(error)}`);
    auditLog.record({ kind: "error", detail: describeError(error) });
  }
  const sessions = createSessionStore({
    fs: deps.fs,
    path: join(deps.dir, "sessions.json"),
    random: deps.random,
    now: deps.now,
    enforceFileModes: deps.enforceFileModes,
  });
  // Loaded before anything can issue or refresh a token: the first write
  // would otherwise replace sessions.json with only the new records.
  let sessionsReadable = true;
  try {
    await sessions.load();
  } catch (error) {
    sessionsReadable = false;
    problem ??= "sessions-unreadable";
    deps.log(`bridge: sessions.load failed: ${describeError(error)}`);
    auditLog.record({ kind: "error", detail: describeError(error) });
  }

  const notifyDesktop = (...notice: [kind: DesktopNoticeKind, deviceName?: string]): void =>
    deps.notifyDesktop?.(...notice);
  // Bumped on every remote owner-account change; carried in RemoteStatus.
  let ownerVersion = 0;
  const ownerAuth = createOwnerAuth({
    owner,
    sessions,
    random: deps.random,
    now: deps.now,
    // The relying party is the configured certificate's DNS name — never a
    // self-signed one's, which no browser would accept for WebAuthn.
    rpId: () =>
      listening?.certificate.source === "configured" ? listening.certificate.hostname : undefined,
    webOrigin: () => webListening?.origin,
    onPasskeyAdded() {
      ownerVersion += 1;
      emit();
    },
    removePasskey: (credentialId) => deletePasskey(credentialId),
    audit: auditLog,
    log: deps.log,
    lockFamily(familyId, reason) {
      hub.lockFamily(familyId, reason);
    },
    // In memory only: a restart forgets every failure count and lockout.
    limits: createLoginLimits({
      now: deps.now,
      audit: auditLog,
      notifyDesktop,
      deviceName: (deviceId) => devices.list().find((device) => device.id === deviceId)?.name,
      log: deps.log,
    }),
    notifyDesktop,
  });

  function joinAllowed(): boolean {
    return tailnetStatus().kind === "on";
  }

  /** One `/pair` socket's password join, carrying its generation from check to issue. */
  function passwordJoin(source: string): PairJoinDeps {
    // Refused by `issueForJoin` until a password check has set it.
    let startedAt = -1;
    return {
      allowed: joinAllowed,
      checkPassword(password) {
        startedAt = ownerAuth.joinGeneration();
        return ownerAuth.checkJoinPassword(password, source);
      },
      issue: (deviceId) => ownerAuth.issueForJoin(deviceId, source, startedAt),
      onJoined(deviceName) {
        notifyDesktop("device-joined", deviceName);
      },
    };
  }

  // Owner-account changes (set/change password, passkey delete) run one at
  // a time: a change verifies the current password and then replaces it,
  // and two of those interleaving could both pass the check.
  let ownerQueue: Promise<unknown> = Promise.resolve();

  // No default: "the bind address comes only from config" — until the first
  // `apply()`, there is no config at all, so nothing here ever holds a
  // literal address of its own to fall back on.
  let config: BridgeConfig | undefined;
  let stopped = false;
  let pairSessions = 0;
  let listener: Listener | undefined;
  let listenerKey: string | undefined;
  let listening: ListeningInfo | undefined;
  // Controller ruling (Task 2 fix round 1): the proxy bound to the
  // *current* listener, so `revoke()` can close a revoked device's live
  // proxied sockets (an already-piped upgrade, an in-flight streamed
  // response) — `undefined` whenever nothing is listening or the gate
  // wasn't "on" for it, exactly mirroring `listening`.
  let currentProxy: SidecarProxy | undefined;
  // Phase 1: the web listener. `webKey` is the gate key last *attempted*
  // (success, not-built or bind failure alike), so a failed attempt is not
  // retried on every unrelated reconcile — only when the key changes or
  // the next `apply()` clears it. `webOutcome` is that attempt's failure.
  let webListener: Listener | undefined;
  let webListening: { port: number; origin: string } | undefined;
  let webKey: string | undefined;
  let webOutcome: "not-built" | "listen-failed" | undefined;
  // The certificate the current bridge listener serves — the web listener
  // serves the same one.
  let listenerMaterial: { cert: string; key: string } | undefined;
  let queue: Promise<void> = Promise.resolve();

  // M12 Task 1: the bridge's own idle timer. `idleSince` is set the moment
  // rule 2's three conditions all hold and cleared the moment any one of
  // them stops holding — never reset by anything else (rule 2/the
  // "unauthenticated socket"/"refused probe" bite-proof). `idleTimer`/
  // `idleDisableAt` mirror whatever `armIdleTimer()` last scheduled — never
  // more than one live handle (rule 3). `idleDisabled` is the latch that
  // makes `wanted` false once the timer has fired; `idleDisabledRecord` is
  // the persisted status `status()` reports afterwards (rule 5/6).
  let idleSince: number | undefined;
  let idleTimer: unknown;
  let idleDisableAt: number | undefined;
  let idleDisabled = false;
  let idleDisabledRecord: { at: number; afterMinutes: number } | undefined;
  let effectiveIdleMinutes = 0;

  // In memory only, on purpose: after a restart the guard evaluates Funnel
  // afresh. Separate from `wanted`'s OR clause: while set, nothing listens.
  // Only ever set with the switch on, and turning the switch off clears it, so
  // it can never leave paired devices shut out with status reading "off".
  let funnelLatched = false;
  let relayMissing = false;
  // The guard's: Tailscale does not list the bind as its own. The range check
  // in `tailnetBindAllowed` is the second gate behind it, not a replacement.
  let bindUnlisted = false;
  // Fail closed: from the switch coming on until a read of Tailscale has
  // succeeded, nothing is known of Funnel or the relay, so joins are refused
  // and the tailnet term opens nothing. `tailnetFirstReadTimer` is the wait
  // for that read: while armed, even a paired device's listener stays closed.
  let tailnetUnverified = false;
  let tailnetFirstReadTimer: unknown;
  // Bumped by `reloadCertificate`; part of the listener's key, so the same
  // paths with new bytes on disk still restart it, and of `certificateKey`.
  let certificateGeneration = 0;
  // What the current listener was started from.
  let listenerCertificateKey: string | undefined;
  // The gate needs to know a certificate's name with no listener up, which is
  // when `listening.certificate` has nothing to say, and a listener may only
  // open once it knows. So the gate reads the configured pair itself ahead of
  // the listen, which then reuses `material`. `certificate` absent: no usable
  // name, because there is no configured pair or it failed to load. Dropped
  // on the next `apply`, or once a listener has taken the material.
  let gateRead:
    | { key: string; certificate?: ListeningInfo["certificate"]; material?: CertificateMaterial }
    | undefined;

  /**
   * "This pair, as of the last reload." Carrying the generation is what makes
   * a reload safe to land during a running `step()`: a read or a listener from
   * before the bump can finish and store its key, and it simply never matches.
   */
  function certificateKey(tls: BridgeConfig["tls"]): string {
    return JSON.stringify([tls.certPath ?? null, tls.keyPath ?? null, certificateGeneration]);
  }

  function emit(): void {
    try {
      deps.onStatus(status());
    } catch (error) {
      // A throwing `onStatus` must never poison `step()`'s promise: `step`
      // is run through `reconcile()`'s queue, and every direct caller
      // (`apply`, `openPairing`, `revoke`, `stop`) awaits that same promise
      // — a rejection here would make an unrelated `apply()` reject too.
      deps.log(`bridge: onStatus threw: ${describeError(error)}`);
    }
  }

  function reconcile(): Promise<void> {
    queue = queue.then(step, step);
    return queue;
  }

  /** Rule 2's three conditions, read fresh every time — never cached. A
   *  `/pair` socket is not one of them (final review I1): until the window
   *  is open or confirming it has proven nothing, and counting it would let
   *  anyone on the network keep the port open forever. */
  function isIdleNow(): boolean {
    return (
      !tailnetSwitchedOn() &&
      listening !== undefined &&
      hub.connectedDeviceIds().size === 0 &&
      pairing.status().kind === "closed"
    );
  }

  /** Reachable with nothing connected is the point of the switch, so idleness never ends it. */
  function tailnetSwitchedOn(): boolean {
    return config?.enabled === true && config.tailnet.enabled;
  }

  function endTailnetFirstReadWait(): void {
    if (tailnetFirstReadTimer === undefined) return;
    deps.timers.clearTimeout(tailnetFirstReadTimer);
    tailnetFirstReadTimer = undefined;
  }

  /** The switch came on: whatever was known of Tailscale before says nothing now. */
  function startTailnetUnverified(): void {
    tailnetUnverified = true;
    pairing.cancel();
    endTailnetFirstReadWait();
    tailnetFirstReadTimer = deps.timers.setTimeout(() => {
      tailnetFirstReadTimer = undefined;
      reconcile().catch((error: unknown) =>
        deps.log(`bridge: reconcile failed: ${describeError(error)}`),
      );
    }, TAILNET_FIRST_READ_MS);
  }

  /** Rule 3: never more than one live handle. */
  function clearIdleTimer(): void {
    if (idleTimer !== undefined) {
      deps.timers.clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    idleDisableAt = undefined;
  }

  /**
   * Rule 3: arms (or re-arms) exactly one timer for `idleSince + N·60_000 −
   * now()`, clamped at 0, from the *current* `idleSince` — never resets
   * `idleSince` itself. A no-op (leaves nothing armed) while not idle or
   * while `effectiveIdleMinutes` is 0 (never).
   */
  function armIdleTimer(): void {
    clearIdleTimer();
    if (idleSince === undefined || effectiveIdleMinutes === 0 || tailnetSwitchedOn()) return;
    const disableAt = idleSince + effectiveIdleMinutes * 60_000;
    idleDisableAt = disableAt;
    idleTimer = deps.timers.setTimeout(fireIdleDisable, Math.max(0, disableAt - deps.now()));
  }

  /**
   * Called from every place that can change one of rule 2's three inputs:
   * the end of `step()` (`listening`), `onConnectionsChanged` (the hub's
   * connected-device count) and the pairing `onChange` callback by way of
   * `reconcile()` (pairing status). A `/pair` socket landing or settling
   * also calls it, harmlessly: `pairSessions` is not an input, so a socket
   * that never opens the window changes nothing. Never called from an auth
   * failure or a refused socket — those never touch any of the three inputs, so `idleSince` and
   * `disableAt` must not move for them either.
   */
  function checkIdle(): void {
    if (isIdleNow()) {
      if (idleSince === undefined) idleSince = deps.now();
      armIdleTimer();
    } else if (idleSince !== undefined) {
      idleSince = undefined;
      clearIdleTimer();
    }
  }

  /**
   * Rule 4. The timer has already fired (there is nothing left to clear),
   * so this only ever re-checks idleness for the race the rule describes —
   * a connection that landed between the check and this callback — and
   * does nothing in that case; whatever caused that already re-armed or
   * cleared through `checkIdle()` on its own.
   */
  function fireIdleDisable(): void {
    idleTimer = undefined;
    idleDisableAt = undefined;
    if (!isIdleNow()) return;
    idleDisabled = true;
    // Task 1 fix round 1 (controller ruling, minor 2): captured *before*
    // the awaited `reconcile()`, not read back out of `effectiveIdleMinutes`
    // once it resolves — a concurrent `apply()` landing during that await
    // could otherwise change `effectiveIdleMinutes` out from under this
    // callback, recording a minute count that was never the one that
    // actually fired. The `.then` itself is guarded the same way: a
    // `stop()` or an `apply()` that reset `idleDisabled` while `reconcile()`
    // was still in flight means this firing no longer holds, and must
    // write nothing.
    const afterMinutes = effectiveIdleMinutes;
    reconcile()
      .catch((error: unknown) => deps.log(`bridge: reconcile failed: ${describeError(error)}`))
      .then(() => {
        if (stopped || !idleDisabled) return;
        auditLog.record({ kind: "idle-disabled", afterMinutes });
        idleDisabledRecord = { at: deps.now(), afterMinutes };
        emit();
        try {
          deps.onIdleDisabled?.();
        } catch (error) {
          deps.log(`bridge: onIdleDisabled threw: ${describeError(error)}`);
        }
      });
  }

  /** Everything the Tailscale gate can refuse on before a certificate is worth reading. */
  function tailnetRefusal(
    current: BridgeConfig,
  ): Exclude<TailnetBlockReason, "no-certificate"> | undefined {
    if (funnelLatched) return "funnel";
    if (tailnetUnverified) return "unverified";
    if (relayMissing) return "relay-missing";
    if (!owner.hasPassword()) return "no-owner-password";
    if (bindUnlisted || !tailnetBindAllowed(current.bindAddress, current.tailnet.relay)) {
      return "bad-bind";
    }
    return undefined;
  }

  /** The served certificate while the listener is up on this pair, else the gate's own read. */
  function gateCertificate(current: BridgeConfig): ListeningInfo["certificate"] | undefined {
    const key = certificateKey(current.tls);
    if (listening !== undefined && listenerCertificateKey === key) return listening.certificate;
    return gateRead?.key === key ? gateRead.certificate : undefined;
  }

  function tailnetStatus(): RemoteTailnetStatus {
    if (config === undefined || stopped || !config.enabled || !config.tailnet.enabled) {
      return { kind: "off" };
    }
    const refusal = tailnetRefusal(config);
    if (refusal !== undefined) return { kind: "blocked", reason: refusal };
    const certificate = gateCertificate(config);
    return certificate !== undefined && computeSidecarGate(true, certificate) === "on"
      ? { kind: "on" }
      : { kind: "blocked", reason: "no-certificate" };
  }

  /**
   * Fills `gateRead` when the gate needs a certificate no listener can answer
   * for. With no configured pair nothing is read: `loadCertificate` would mint
   * a self-signed one on disk just to learn it has no name.
   */
  async function readGateCertificate(): Promise<void> {
    if (
      config === undefined ||
      stopped ||
      !config.enabled ||
      !config.tailnet.enabled ||
      tailnetRefusal(config) !== undefined
    ) {
      gateRead = undefined;
      return;
    }
    const key = certificateKey(config.tls);
    if (gateRead?.key === key) return;
    if (listening !== undefined && listenerCertificateKey === key) return;
    const { certPath, keyPath } = config.tls;
    if (certPath === undefined || keyPath === undefined) {
      gateRead = { key };
      return;
    }
    try {
      const material = await deps.loadCertificate({ certPath, keyPath });
      gateRead = { key, material, certificate: certificateInfoOf(material) };
    } catch (error) {
      gateRead = { key };
      // `??=`: unlike the listen path below, this runs with an unreadable
      // devices file too, and must not replace that sticky problem.
      problem ??= "certificate-failed";
      deps.log(`bridge: loadCertificate failed: ${describeError(error)}`);
    }
  }

  /**
   * The only place the gate (rule 3) is evaluated. Serialised via `queue`
   * (`reconcile`, above) so a listener never gets opened and closed out of
   * order by two calls racing each other.
   */
  async function step(): Promise<void> {
    const host = config === undefined ? undefined : canonicalAddress(config.bindAddress);

    // Rule 5 / ruling P9: the transient half of `problem` (bad-address, or
    // clear) is recomputed fresh every step; the four sticky values (an
    // unreadable devices file, a write failure from `revoke`, or a
    // listen/certificate failure from below) are left exactly as their own
    // caller set them — this baseline must never clobber one of those.
    if (!isStickyProblem(problem)) {
      const active = (config?.enabled ?? false) && !stopped;
      problem = !active
        ? undefined
        : !owner.hasPassword()
          ? "no-owner-password"
          : host === undefined
            ? "bad-address"
            : undefined;
    }

    await readGateCertificate();

    const wanted =
      config !== undefined &&
      !stopped &&
      config.enabled &&
      !idleDisabled &&
      !funnelLatched &&
      tailnetFirstReadTimer === undefined &&
      devicesReadable &&
      ownerReadable &&
      sessionsReadable &&
      owner.hasPassword() &&
      host !== undefined &&
      (devices.count() > 0 ||
        (!tailnetUnverified &&
          (pairing.status().kind !== "closed" ||
            pairSessions > 0 ||
            tailnetStatus().kind === "on")));

    const desiredKey =
      wanted && config !== undefined && host !== undefined
        ? JSON.stringify([
            host,
            config.port,
            config.tls.certPath ?? null,
            config.tls.keyPath ?? null,
            config.sidecarProxy,
            certificateGeneration,
            usesProxyProtocol(config, host),
          ])
        : undefined;

    if (desiredKey !== listenerKey) {
      // The web listener goes first: it never outlives (or briefly
      // outlasts) the bridge listener its page talks to.
      await closeWeb();
      webKey = undefined;
      const oldListener = listener;
      listener = undefined;
      listening = undefined;
      listenerKey = undefined;
      listenerCertificateKey = undefined;
      listenerMaterial = undefined;
      currentProxy = undefined;
      if (oldListener !== undefined) {
        hub.closeAll(CLOSE.goingAway);
        // Rule 5: every live sidecar handle dies with the listener it was
        // published under — before the listener itself actually closes.
        const clearedCount = sidecarRegistry.count();
        sidecarRegistry.clear();
        if (clearedCount > 0) {
          auditLog.record({ kind: "sidecars-cleared", count: clearedCount });
        }
        try {
          await oldListener.close();
        } catch (error) {
          // A rejecting `close()` must not make `step()` (and so
          // `reconcile()`, and so every awaited public method) reject —
          // the listener is being torn down regardless; only where the
          // failure went is worth telling the operator about.
          deps.log(`bridge: listener.close failed: ${describeError(error)}`);
        }
        auditLog.record({ kind: "stopped" });
      }

      if (wanted && config !== undefined && host !== undefined) {
        const certificateKeyAtListen = certificateKey(config.tls);
        let material: CertificateMaterial;
        try {
          material =
            (gateRead?.key === certificateKeyAtListen ? gateRead.material : undefined) ??
            (await deps.loadCertificate({
              certPath: config.tls.certPath,
              keyPath: config.tls.keyPath,
            }));
        } catch (error) {
          problem = "certificate-failed";
          deps.log(`bridge: loadCertificate failed: ${describeError(error)}`);
          pairing.cancel();
          checkIdle();
          emit();
          return;
        }

        const certificateInfo = certificateInfoOf(material);
        // Rule 5's last sentence: `createProxy` is only ever called when the
        // gate would be "on" for *this* material/config — never "to be safe".
        const proxy =
          computeSidecarGate(config.sidecarProxy, certificateInfo) === "on"
            ? deps.createProxy(sidecarRegistry)
            : undefined;

        let newListener: Listener;
        try {
          newListener = await deps.listen({
            host,
            port: config.port,
            cert: material.cert,
            key: material.key,
            proxy,
            webOrigin: () => webListening?.origin,
            onSocket,
            log: deps.log,
            ...(usesProxyProtocol(config, host) ? { proxyProtocol: true } : {}),
          });
        } catch (error) {
          problem = "listen-failed";
          deps.log(`bridge: listen failed: ${describeError(error)}`);
          pairing.cancel();
          checkIdle();
          emit();
          return;
        }

        listener = newListener;
        listenerKey = desiredKey;
        listenerCertificateKey = certificateKeyAtListen;
        gateRead = undefined;
        listenerMaterial = { cert: material.cert, key: material.key };
        currentProxy = proxy;
        listening = {
          host,
          port: newListener.port,
          fingerprint: material.fingerprint,
          certificate: certificateInfo,
        };
        // A successful listen clears a sticky listen/certificate problem
        // from an earlier attempt (ruling P9) — but never a devices-* one,
        // which a successful listen says nothing about.
        if (problem === "listen-failed" || problem === "certificate-failed") {
          problem = undefined;
        }
        auditLog.record({
          kind: "listening",
          host,
          port: newListener.port,
          fingerprintTail: material.fingerprint.slice(-4),
        });
      }
    }

    await reconcileWeb();
    checkIdle();
    emit();
  }

  /** The configured certificate's DNS name the web gate needs, if the live listener has one. */
  function webHostname(): string | undefined {
    return listening?.certificate.source === "configured"
      ? listening.certificate.hostname
      : undefined;
  }

  async function closeWeb(): Promise<void> {
    const old = webListener;
    webListener = undefined;
    webListening = undefined;
    // Final review I1: the web Origin is checked once per upgrade, so every
    // socket it admitted (rpc or pair, logged in or not) goes with the
    // listener, and so do those browsers' sidecar handles. Run even with no
    // listener up: it is a no-op then.
    for (const deviceId of hub.closeWebOrigin(CLOSE.goingAway)) {
      teardownDeviceSidecars(deviceId);
    }
    if (old === undefined) return;
    try {
      await old.close();
    } catch (error) {
      deps.log(`bridge: web listener close failed: ${describeError(error)}`);
    }
  }

  /**
   * Phase 1's web gate, run at the end of every `step()`: the web listener
   * runs only beside a live bridge listener, with the toggle on, a web port
   * other than the bridge's, a configured certificate carrying a DNS name,
   * an owner password, and a built export. A bind failure here is the web
   * listener's alone — the bridge stays up.
   */
  async function reconcileWeb(): Promise<void> {
    const hostname = webHostname();
    const wantedKey =
      config !== undefined &&
      listener !== undefined &&
      listening !== undefined &&
      listenerMaterial !== undefined &&
      config.web.enabled &&
      config.web.port !== listening.port &&
      hostname !== undefined &&
      owner.hasPassword()
        ? JSON.stringify([listenerKey, config.web.port])
        : undefined;
    if (wantedKey === webKey) return;

    await closeWeb();
    webKey = wantedKey;
    webOutcome = undefined;
    if (
      wantedKey === undefined ||
      config === undefined ||
      listening === undefined ||
      listenerMaterial === undefined ||
      hostname === undefined
    ) {
      return;
    }

    let manifest: WebManifest | undefined;
    try {
      manifest = await deps.loadWebManifest?.();
    } catch (error) {
      deps.log(`bridge: loadWebManifest failed: ${describeError(error)}`);
      manifest = undefined;
    }
    if (manifest === undefined || deps.listenWeb === undefined) {
      webOutcome = "not-built";
      return;
    }

    try {
      const started = await deps.listenWeb({
        host: listening.host,
        port: config.web.port,
        cert: listenerMaterial.cert,
        key: listenerMaterial.key,
        name: hostname,
        manifest,
        bridgePort: listening.port,
        peer: peerInfo,
        ...(usesProxyProtocol(config, listening.host) ? { proxyProtocol: true } : {}),
      });
      webListener = started;
      webListening = { port: started.port, origin: webOriginFor(hostname, started.port) };
      auditLog.record({ kind: "web-listening", port: started.port });
    } catch (error) {
      webOutcome = "listen-failed";
      deps.log(`bridge: web listen failed: ${describeError(error)}`);
      auditLog.record({ kind: "error", detail: `web listen failed: ${describeError(error)}` });
    }
  }

  /** The peer file: read per request, since the gate can close under a web listener that stays up. */
  function peerInfo(): PeerInfo | undefined {
    const name = webHostname();
    if (
      tailnetStatus().kind !== "on" ||
      name === undefined ||
      listening === undefined ||
      webListening === undefined
    ) {
      return undefined;
    }
    return {
      name,
      label: deps.hostname(),
      v: PROTOCOL_VERSION,
      bridgePort: listening.port,
      webPort: webListening.port,
    };
  }

  function webStatus(): RemoteWebStatus {
    if (webListening !== undefined) return { kind: "on", ...webListening };
    if (config === undefined || !config.enabled || stopped || idleDisabled || !config.web.enabled) {
      return { kind: "off" };
    }
    if (!owner.hasPassword()) return { kind: "needs-owner-password" };
    if (listening === undefined) return { kind: "off" };
    if (config.web.port === listening.port) return { kind: "off", reason: "port-conflict" };
    if (webHostname() === undefined) return { kind: "needs-certificate" };
    if (webOutcome === "not-built") return { kind: "not-built" };
    if (webOutcome === "listen-failed") return { kind: "off", reason: "listen-failed" };
    return { kind: "off" };
  }

  function onSocket(
    kind: "rpc" | "pair",
    socket: SocketLike,
    remoteAddress: string,
    origin?: OriginClass,
  ): SessionHandlers {
    const source = canonicalAddress(remoteAddress) ?? remoteAddress;
    return hub.accept(kind, socket, source, origin);
  }

  const pairing = createPairing({
    random: deps.random,
    now: deps.now,
    timers: deps.timers,
    onChange(_status, change) {
      if (change === "expired" || change === "cancelled") {
        auditLog.record({ kind: "pairing-closed", reason: change });
      }
      reconcile().catch((error: unknown) =>
        deps.log(`bridge: reconcile failed: ${describeError(error)}`),
      );
    },
  });

  const hub = createHub({
    now: deps.now,
    timers: deps.timers,
    authenticate(id, token) {
      // Rule 2: only `{ id, name }` ever reaches a request handler — never
      // the full `DeviceSummary` (which also carries `pairedAt`/`lastSeenAt`).
      const found = devices.authenticate(id, token);
      return found === undefined ? undefined : { id: found.id, name: found.name };
    },
    wasRemoved: (id, token) => devices.wasRemoved(id, token),
    handle: deps.handle,
    policies: deps.policies,
    authorizeKey: deps.authorizeKey,
    blobLimit: deps.blobLimit,
    errorText: deps.errorText,
    log: deps.log,
    audit: auditLog,
    auditPolicy: deps.auditPolicy,
    ownerAuth,
    onLogout(deviceId) {
      deps.onSignedOut?.(deviceId);
    },
    onLock(deviceId) {
      teardownDeviceSidecars(deviceId);
      deps.onDeviceLocked?.(deviceId);
    },
    touch(id) {
      devices
        .touch(id)
        .then(emit, (error: unknown) =>
          deps.log(`bridge: devices.touch failed: ${describeError(error)}`),
        );
    },
    onConnectionsChanged() {
      checkIdle();
      emit();
    },
    onDeviceDisconnected(deviceId) {
      deps.onDeviceDisconnected(deviceId);
    },
    pairSession(socket, source, onFailure) {
      pairSessions += 1;
      checkIdle();
      return createPairSession(socket, {
        pairing,
        devices,
        audit: auditLog,
        timers: deps.timers,
        source,
        log: deps.log,
        // A failed join has its own limits (join-limits), and the design is
        // that it does not lock a paired device on the same address out of /rpc.
        // Nor does one the blocked gate turned away before the password, or
        // anyone there could shut that device out while Funnel, a bad bind or
        // the first read holds. With the switch off nothing here changes.
        onFailure: (reason) => {
          if (reason === "join-refused") return;
          if (reason === "join-closed" && tailnetSwitchedOn()) return;
          onFailure();
        },
        onSettled() {
          pairSessions -= 1;
          reconcile().catch((error: unknown) =>
            deps.log(`bridge: reconcile failed: ${describeError(error)}`),
          );
        },
        ...(joinAllowed() ? { join: passwordJoin(source) } : {}),
      });
    },
  });

  /**
   * Rule 4, read back from the already-`listening` record rather than a
   * freshly-loaded certificate. Final review, M5: the gate can compute "on"
   * for the certificate/config the *next* listener will use while
   * `currentProxy` — the proxy actually bound to the listener that is up
   * right now — is still `undefined` (the window between `apply()` writing
   * `sidecarProxy: true` and `step()`'s restart landing). `status()` must
   * never claim "on" for a listener with no live proxy, so it falls back to
   * "needs-certificate" for exactly that window.
   */
  function sidecarProxyStatus(): "off" | "needs-certificate" | "on" {
    const enabled = config?.sidecarProxy ?? false;
    if (!enabled) return "off";
    if (listening === undefined) return "needs-certificate";
    const gate = computeSidecarGate(enabled, listening.certificate);
    if (gate === "on" && currentProxy === undefined) return "needs-certificate";
    return gate;
  }

  /** Rule 6: `armed` while a timer is live, else the persisted `disabled` record, else `undefined`. */
  function idleStatusValue(): RemoteIdleStatus | undefined {
    if (idleTimer !== undefined && idleDisableAt !== undefined) {
      return { kind: "armed", disableAt: idleDisableAt };
    }
    return idleDisabledRecord === undefined
      ? undefined
      : {
          kind: "disabled",
          at: idleDisabledRecord.at,
          afterMinutes: idleDisabledRecord.afterMinutes,
        };
  }

  function status(): RemoteStatus {
    const pairingStatus = pairing.status();
    let remotePairing: RemotePairingStatus;
    if (pairingStatus.kind === "confirming") {
      remotePairing = pairingStatus;
    } else if (pairingStatus.kind === "open" && listening !== undefined) {
      const link: PairingLink = {
        host: listening.host,
        port: listening.port,
        secret: pairingStatus.secret,
        fingerprint: listening.fingerprint,
        // Ruling 1/rule 7: `name` rides along only when the served
        // certificate is a configured one carrying a DNS SAN — the same
        // condition that makes the sidecar gate anything but "off".
        ...(listening.certificate.hostname !== undefined
          ? { name: listening.certificate.hostname }
          : {}),
      };
      // Phase 1: the browser link carries the web listener's certificate
      // name, which is the one the web origin is built from.
      const webName = webHostname();
      const webUri =
        webListening !== undefined && webName !== undefined
          ? webPairingUrl({ ...link, name: webName }, webListening.port)
          : undefined;
      remotePairing = {
        kind: "open",
        uri: formatPairingUri(link),
        expiresAt: pairingStatus.expiresAt,
        ...(webUri !== undefined ? { webUri } : {}),
      };
    } else {
      // Rule 10: pairing reads as "open" only while a listener is actually
      // up — if it failed after `openPairing` opened the window, that flow
      // cancels the window anyway, but a step in between must still report
      // "closed" rather than a link nobody can reach.
      remotePairing = { kind: "closed" };
    }

    const connected = hub.connectedDeviceIds();
    const deviceStatuses: RemoteDeviceStatus[] = devices.list().map((device) => ({
      id: device.id,
      name: device.name,
      pairedAt: device.pairedAt,
      lastSeenAt: device.lastSeenAt,
      connected: connected.has(device.id),
      ...(device.client !== undefined ? { client: device.client } : {}),
      ...(device.push !== undefined ? { push: device.push } : {}),
    }));

    return {
      enabled: (config?.enabled ?? false) && !stopped && !idleDisabled,
      listening,
      pairing: remotePairing,
      devices: deviceStatuses,
      problem,
      sidecarProxy: sidecarProxyStatus(),
      idle: idleStatusValue(),
      ownerVersion,
      web: webStatus(),
      tailnet: tailnetStatus(),
    };
  }

  async function apply(newConfig: BridgeConfig): Promise<void> {
    if (stopped) return;
    // Ruling P9: a sticky listen/certificate problem is cleared at the
    // start of the next `apply()`, so a fresh attempt starts clean — but a
    // devices-* problem is untouched; nothing about a new config fixes an
    // unreadable file or a stuck write.
    if (problem === "listen-failed" || problem === "certificate-failed") {
      problem = undefined;
    }
    // Rule 5: the latch clears at the start of every apply — the config's
    // own `enabled` decides `wanted` from here on, not a stale firing from
    // before. The persisted `idle: "disabled"` record is a separate thing
    // (rule 5's next sentence): it survives an `enabled: false` apply and
    // is cleared only by one with `enabled: true`, or by `stop()`.
    idleDisabled = false;
    // A web attempt that ended not-built or failed to bind is tried again
    // on every apply (the export may have been built since, the port
    // freed); a running web listener is left alone.
    if (webListener === undefined) webKey = undefined;
    gateRead = undefined;
    effectiveIdleMinutes = resolveIdleDisableMinutes(newConfig.idleDisableMinutes, deps.log);
    if (newConfig.enabled) idleDisabledRecord = undefined;
    const wasSwitchedOn = tailnetSwitchedOn();
    config = {
      enabled: newConfig.enabled,
      bindAddress: newConfig.bindAddress,
      port: newConfig.port,
      sidecarProxy: newConfig.sidecarProxy,
      web: { enabled: newConfig.web.enabled, port: newConfig.web.port },
      tls: {
        ...(newConfig.tls.certPath !== undefined ? { certPath: newConfig.tls.certPath } : {}),
        ...(newConfig.tls.keyPath !== undefined ? { keyPath: newConfig.tls.keyPath } : {}),
      },
      tailnet: { enabled: newConfig.tailnet.enabled, relay: newConfig.tailnet.relay },
    };
    if (!tailnetSwitchedOn()) {
      funnelLatched = false;
      tailnetUnverified = false;
      endTailnetFirstReadWait();
    } else if (!wasSwitchedOn) {
      startTailnetUnverified();
    }
    if (!config.enabled) pairing.cancel();
    await reconcile();
  }

  async function openPairing(): Promise<PairingResult> {
    if (stopped || config === undefined || !config.enabled) return "disabled";
    if (!devicesReadable) return "unavailable";

    const { expiresAt } = pairing.open();
    auditLog.record({ kind: "pairing-opened", expiresAt });
    await reconcile();

    if (listening === undefined) {
      pairing.cancel();
      await reconcile();
      return "unavailable";
    }
    return "opened";
  }

  function cancelPairing(): void {
    pairing.cancel();
  }

  function decidePairing(requestId: string, approve: boolean): boolean {
    return pairing.decide(requestId, approve);
  }

  /**
   * Rule 5: a device's sidecar handles die before its live sidecar sockets
   * do. Controller ruling (Task 2 fix round 1): an already-piped upgrade or
   * a still-streaming response must die with its handle, not linger until
   * the phone drops it or the listener restarts. Used by revoke (before
   * `hub.closeDevice`, per the ruling's ordering) and by every lock (Phase
   * 0: sidecars follow the session). Returns the sidecar sockets closed.
   */
  function teardownDeviceSidecars(deviceId: string): number {
    const clearedCount = sidecarRegistry.revokeDevice(deviceId);
    if (clearedCount > 0) {
      auditLog.record({ kind: "sidecars-cleared", count: clearedCount });
    }
    return currentProxy?.closeDevice(deviceId) ?? 0;
  }

  async function revoke(deviceId: string): Promise<boolean> {
    unsavedPushRegistrations.delete(deviceId);
    const written = devices.revoke(deviceId);
    // Phase 0: the device's refresh tokens go with it (gone from memory now;
    // the write is awaited below).
    const sessionsRevoked = sessions.revokeDevice(deviceId);
    const closedSidecarSockets = teardownDeviceSidecars(deviceId);
    const closed = hub.closeDevice(deviceId, CLOSE.revoked);
    try {
      await sessionsRevoked;
    } catch (error) {
      deps.log(`bridge: sessions.revokeDevice failed: ${describeError(error)}`);
    }
    let ok: boolean;
    try {
      ok = await written;
    } catch (error) {
      problem = "devices-write-failed";
      deps.log(`bridge: devices.revoke failed: ${describeError(error)}`);
      ok = false;
    }
    auditLog.record({ kind: "revoked", deviceId, closedSockets: closed, closedSidecarSockets });
    await reconcile();
    return ok;
  }

  /**
   * M10 rule 6: `devices.setPush` answers "ok" whether or not it actually
   * wrote anything (an identical re-registration is a no-op on its side) —
   * this is the one place that needs to know which, so `pushTargets()` is
   * read before the call and compared, purely to decide whether to audit.
   * A failed persistence attempt is remembered until its identical retry
   * succeeds, which is when the audit record can truthfully be written.
   */
  async function setPushToken(
    deviceId: string,
    push: Omit<DevicePush, "registeredAt">,
  ): Promise<"ok" | "unknown-device" | "write-failed"> {
    const beforeTargets = devices.pushTargets();
    const hadFcm = devices.fcmTargets().some((target) => target.deviceId === deviceId);
    const before = beforeTargets.find((target) => target.deviceId === deviceId);
    const changed =
      before === undefined ||
      before.token !== push.token ||
      before.platform !== push.platform ||
      before.language !== push.language;

    function auditSuperseded(): void {
      if (hadFcm && !devices.fcmTargets().some((current) => current.deviceId === deviceId)) {
        auditLog.record({ kind: "push-cleared", deviceId, reason: "superseded", service: "fcm" });
      }
      const superseded = beforeTargets.filter(
        (target) =>
          target.deviceId !== deviceId &&
          target.token === push.token &&
          !devices.pushTargets().some((current) => current.deviceId === target.deviceId),
      );
      for (const target of superseded) {
        auditLog.record({ kind: "push-cleared", deviceId: target.deviceId, reason: "superseded" });
      }
    }

    let result: "ok" | "unknown-device";
    try {
      result = await devices.setPush(deviceId, { ...push, registeredAt: deps.now() });
    } catch {
      auditSuperseded();
      unsavedPushRegistrations.add(deviceId);
      problem = "devices-write-failed";
      deps.log("bridge: devices.setPush failed");
      return "write-failed";
    }
    if (result === "unknown-device") {
      unsavedPushRegistrations.delete(deviceId);
      return "unknown-device";
    }
    auditSuperseded();
    const wasUnsaved = unsavedPushRegistrations.delete(deviceId);
    if (changed || wasUnsaved) {
      auditLog.record({ kind: "push-registered", deviceId, platform: push.platform });
      emit();
    }
    return "ok";
  }

  async function clearPushToken(
    deviceId: string,
    reason: "unregistered" | "not-registered",
  ): Promise<boolean> {
    const hadToken = devices.pushTargets().some((target) => target.deviceId === deviceId);
    unsavedPushRegistrations.delete(deviceId);
    try {
      await devices.setPush(deviceId, undefined);
    } catch {
      problem = "devices-write-failed";
      deps.log("bridge: devices.setPush failed");
      return false;
    }
    if (!hadToken) return false;
    auditLog.record({ kind: "push-cleared", deviceId, reason });
    emit();
    return true;
  }

  async function setFcmToken(
    deviceId: string,
    fcm: Omit<DeviceFcm, "registeredAt">,
  ): Promise<"ok" | "unknown-device" | "write-failed"> {
    const beforeTargets = devices.fcmTargets();
    const before = beforeTargets.find((target) => target.deviceId === deviceId);
    function auditSupersededFcm(): boolean {
      const lost = beforeTargets.filter(
        (target) =>
          target.deviceId !== deviceId &&
          target.token === fcm.token &&
          !devices.fcmTargets().some((current) => current.deviceId === target.deviceId),
      );
      for (const target of lost) {
        auditLog.record({
          kind: "push-cleared",
          deviceId: target.deviceId,
          reason: "superseded",
          service: "fcm",
        });
      }
      return lost.length > 0;
    }
    const changed =
      before === undefined ||
      before.token !== fcm.token ||
      before.pushKey !== fcm.pushKey ||
      before.projectId !== fcm.projectId ||
      before.language !== fcm.language;
    let result: "ok" | "unknown-device";
    try {
      result = await devices.setFcm(deviceId, { ...fcm, registeredAt: deps.now() });
    } catch {
      auditSupersededFcm();
      unsavedPushRegistrations.add(deviceId);
      problem = "devices-write-failed";
      deps.log("bridge: devices.setFcm failed");
      return "write-failed";
    }
    if (result === "unknown-device") {
      unsavedPushRegistrations.delete(deviceId);
      return "unknown-device";
    }
    const supersededAny = auditSupersededFcm();
    const wasUnsaved = unsavedPushRegistrations.delete(deviceId);
    if (changed || wasUnsaved) {
      auditLog.record({
        kind: "push-registered",
        deviceId,
        platform: "android",
        service: "fcm",
      });
    }
    if (changed || wasUnsaved || supersededAny) emit();
    return "ok";
  }

  async function clearFcmToken(
    deviceId: string,
    reason: "unregistered" | "not-registered" | "removed",
  ): Promise<boolean> {
    const had = devices.fcmTargets().some((target) => target.deviceId === deviceId);
    unsavedPushRegistrations.delete(deviceId);
    try {
      await devices.setFcm(deviceId, undefined);
    } catch {
      problem = "devices-write-failed";
      deps.log("bridge: devices.setFcm failed");
      return false;
    }
    if (!had) return false;
    auditLog.record({ kind: "push-cleared", deviceId, reason, service: "fcm" });
    emit();
    return true;
  }

  async function clearAllFcm(reason: "removed"): Promise<number> {
    let cleared = 0;
    for (const target of devices.fcmTargets()) {
      if (await clearFcmToken(target.deviceId, reason)) cleared += 1;
    }
    return cleared;
  }

  function fcmTargets(): ReturnType<DeviceStore["fcmTargets"]> {
    return devices.fcmTargets();
  }

  function pushTargets(): ReturnType<DeviceStore["pushTargets"]> {
    return devices.pushTargets();
  }

  /**
   * Rule 6: `pushKind` is a wire `PushKind` enum upstream, so there is
   * nothing to validate about its *shape* here — but the bridge is the
   * audit log's last line of defense, not a place that trusts its caller.
   * Fix round 1 (review minor): a `pushKind` over `PUSH_KIND_MAX_CHARS` is
   * refused outright (one log line, nothing recorded) rather than
   * truncated — a truncated enum value would be a more confusing audit
   * line than none at all.
   */
  function recordPushQueued(deviceId: string, pushKind: string): void {
    if (pushKind.length > PUSH_KIND_MAX_CHARS) {
      deps.log(`bridge: recordPushQueued pushKind too long (${pushKind.length} chars), dropped`);
      return;
    }
    auditLog.record({ kind: "push-queued", deviceId, pushKind });
  }

  /** M10 rule 6: the empty set unless a listener is actually up — a phone can hold no live subscription without one (mirrors `hasSubscriber`). */
  function watchingDevices(channel: string, key?: string): ReadonlySet<string> {
    if (listening === undefined) return new Set();
    return hub.watchingDevices(channel, key);
  }

  /**
   * Rule 6: `off`/`needs-certificate` mirror `status().sidecarProxy`
   * exactly; `not-listening` is this function's own, finer-grained split of
   * what `status()` folds into "needs-certificate" — a caller (Task 4's
   * desktop) that wants to tell "connect over Tailscale" apart from "the
   * bridge isn't up right now" needs the two distinguished, even though the
   * phone-facing status field doesn't.
   */
  function publishSidecar(
    deviceId: string,
    target: SidecarTarget,
  ):
    | { url: string }
    | {
        unavailable: "off" | "needs-certificate" | "not-listening" | "unknown-device" | "locked";
      } {
    const sidecarProxyEnabled = config?.sidecarProxy ?? false;
    if (!sidecarProxyEnabled) return { unavailable: "off" };
    if (listening === undefined) return { unavailable: "not-listening" };
    if (computeSidecarGate(sidecarProxyEnabled, listening.certificate) !== "on") {
      return { unavailable: "needs-certificate" };
    }
    // Final review, M5: the gate above is "on" for the certificate/config
    // this listener was started with, but the listener actually up right
    // now might still be the one *before* `sidecarProxy` flipped to true —
    // `currentProxy` is the one source of truth for "a proxy really is
    // bound to the live listener", mirroring `sidecarProxyStatus()`.
    if (currentProxy === undefined) return { unavailable: "not-listening" };
    if (!devices.list().some((device) => device.id === deviceId)) {
      return { unavailable: "unknown-device" };
    }
    // A handle is only ever minted for a logged-in device: a request that
    // was admitted before its connection locked must not leave one behind.
    if (!hub.hasUnlockedConnection(deviceId)) return { unavailable: "locked" };

    const { handle, key } = sidecarRegistry.publish(deviceId, target);
    auditLog.record({
      kind: "sidecar-published",
      deviceId,
      sidecar: target.kind,
      handleTail: handle.slice(-4),
    });
    return { url: `/s/${handle}/?k=${key}` };
  }

  function push(channel: string, payload: unknown): void {
    hub.push(channel, payload);
  }

  /** False while not listening (rule 8) — a phone can hold no subscription without a live socket. */
  function hasSubscriber(channel: string): boolean {
    return listening !== undefined && hub.hasSubscriber(channel);
  }

  function hasUnlockedConnection(deviceId: string): boolean {
    return listening !== undefined && hub.hasUnlockedConnection(deviceId);
  }

  /**
   * The one place every owner-credential invalidation (spec rule 8)
   * converges: a password change, a passkey delete, "Sign out everywhere".
   * Synchronously: a login or refresh still in flight is refused, every
   * access token and refresh token is gone from memory, every open
   * connection is locked (its socket left open), and every device's sidecar
   * handles and live sidecar sockets are destroyed. Only the sessions.json
   * write lands later.
   */
  function invalidateOwnerSessions(
    reason: "password-changed" | "passkey-deleted" | "signed-out-everywhere",
  ): void {
    ownerAuth.invalidate();
    deps.onSignedOut?.();
    auditLog.record({ kind: "signed-out-all", reason });
    sessions.revokeAll().catch((error: unknown) => {
      deps.log(`bridge: sessions.revokeAll failed: ${describeError(error)}`);
    });
    hub.lockAll("signed-out");
    const clearedCount = sidecarRegistry.count();
    sidecarRegistry.clear();
    if (clearedCount > 0) {
      auditLog.record({ kind: "sidecars-cleared", count: clearedCount });
    }
    for (const device of devices.list()) currentProxy?.closeDevice(device.id);
  }

  function ownerStatus(): OwnerStatus {
    return {
      hasPassword: owner.hasPassword(),
      passkeys: owner.listPasskeys().map((record) => ({
        id: record.credentialId,
        label: record.label,
        createdAt: record.createdAt,
      })),
    };
  }

  function queueOwnerChange<T>(change: () => Promise<T>): Promise<T> {
    const task = ownerQueue.then(change, change);
    ownerQueue = task.catch(() => undefined);
    return task;
  }

  function setOwnerPassword(
    current: string | undefined,
    next: string,
  ): Promise<SetOwnerPasswordResult> {
    return queueOwnerChange(async (): Promise<SetOwnerPasswordResult> => {
      if (stopped || !ownerReadable) return { ok: false, code: "unavailable" };
      const hadPassword = owner.hasPassword();
      if (hadPassword) {
        if (current === undefined || current === "") {
          return { ok: false, code: "current-required" };
        }
        if (!(await owner.verifyPassword(current))) return { ok: false, code: "current-wrong" };
      }
      let result: Awaited<ReturnType<typeof owner.setPassword>>;
      try {
        result = await owner.setPassword(next);
      } catch {
        // Fixed text only: nothing thrown from a call that held the
        // password is ever interpolated into a log line.
        deps.log("bridge: owner.setPassword failed");
        return { ok: false, code: "write-failed" };
      }
      if (result !== "ok") return { ok: false, code: result };
      auditLog.record({ kind: hadPassword ? "owner-password-changed" : "owner-password-set" });
      if (hadPassword) invalidateOwnerSessions("password-changed");
      // A first password is what lets an already-enabled bridge listen.
      await reconcile();
      return { ok: true };
    });
  }

  function deletePasskey(credentialId: string): Promise<boolean> {
    return queueOwnerChange(async () => {
      if (!owner.listPasskeys().some((record) => record.credentialId === credentialId)) {
        return false;
      }
      let ok = true;
      try {
        await owner.deletePasskey(credentialId);
      } catch (error) {
        deps.log(`bridge: owner.deletePasskey failed: ${describeError(error)}`);
        ok = false;
      }
      auditLog.record({ kind: "passkey-deleted", credentialTail: credentialId.slice(-4) });
      invalidateOwnerSessions("passkey-deleted");
      return ok;
    });
  }

  async function signOutEverywhere(): Promise<void> {
    auditLog.record({ kind: "signed-out-everywhere" });
    invalidateOwnerSessions("signed-out-everywhere");
  }

  async function setTailnetBlock(
    reason: "funnel" | "relay-missing" | "bad-bind" | undefined,
  ): Promise<boolean> {
    if (stopped) return false;
    // A late verdict, after the switch went off, must not close anything.
    if (reason === "funnel" && !tailnetSwitchedOn()) return false;
    relayMissing = reason === "relay-missing";
    bindUnlisted = reason === "bad-bind";
    tailnetUnverified = false;
    endTailnetFirstReadWait();
    if (reason === "funnel") {
      funnelLatched = true;
      deps.log("bridge: Funnel exposes a bridge port; listeners closed until access is re-enabled");
      pairing.cancel();
    }
    await reconcile();
    return true;
  }

  async function tailnetReadFailed(): Promise<void> {
    if (stopped || tailnetFirstReadTimer === undefined) return;
    endTailnetFirstReadWait();
    await reconcile();
  }

  /** A failed listen left `listenerKey` empty, so the step tries it again if it is still wanted. */
  async function retryListener(): Promise<void> {
    if (stopped || !tailnetSwitchedOn() || problem !== "listen-failed") return;
    await reconcile();
  }

  async function rearmTailnet(): Promise<void> {
    if (stopped) return;
    funnelLatched = false;
    await reconcile();
  }

  async function reloadCertificate(): Promise<void> {
    if (stopped) return;
    // As in `apply`: a fresh attempt starts clean.
    if (problem === "listen-failed" || problem === "certificate-failed") {
      problem = undefined;
    }
    // Nothing else to reset: this retires every older read and listener by
    // key, so the gate judges the new certificate, and a listener only the
    // gate keeps up closes if the new one has no name.
    certificateGeneration += 1;
    await reconcile();
  }

  async function stop(): Promise<void> {
    stopped = true;
    // Rule 7: the timer is cleared before the listener closes — never left
    // armed for `step()`'s teardown (below, via `reconcile()`) to race
    // against. `onIdleDisabled` must never fire from `stop()`, so this is a
    // direct clear, not a `checkIdle()` call. Rule 5: `stop()` also clears
    // the persisted "disabled" record.
    clearIdleTimer();
    endTailnetFirstReadWait();
    idleSince = undefined;
    idleDisabledRecord = undefined;
    pairing.cancel();
    // M4: rule 5 says the registry is cleared "in stop()" — this already
    // happens transitively (the reconcile() below drives step() into its
    // teardown branch, which clears it), but a direct call here makes that
    // hold on its own terms rather than depending on step()'s branching.
    const clearedCount = sidecarRegistry.count();
    sidecarRegistry.clear();
    if (clearedCount > 0) {
      auditLog.record({ kind: "sidecars-cleared", count: clearedCount });
    }
    await reconcile();
    // reconcile()'s step() above records "stopped" (and any last
    // "disconnected" lines from hub.closeAll) and may have queued a final
    // devices.touch/revoke write — all fire-and-forget, so step() itself
    // resolves without waiting for any of them to actually land on disk.
    // A caller that deletes this bridge's directory right after stop() (the
    // integration test's own teardown) would otherwise race those writes —
    // this is the fix for that carry-over.
    await auditLog.flushed();
    await devices.flushed();
    await owner.flushed();
    await sessions.flushed();
  }

  return {
    apply,
    openPairing,
    cancelPairing,
    decidePairing,
    revoke,
    publishSidecar,
    push,
    hasSubscriber,
    hasUnlockedConnection,
    setPushToken,
    clearPushToken,
    setFcmToken,
    clearFcmToken,
    clearAllFcm,
    fcmTargets,
    pushTargets,
    recordPushQueued,
    watchingDevices,
    status,
    ownerStatus,
    setOwnerPassword,
    deletePasskey,
    signOutEverywhere,
    setTailnetBlock,
    tailnetReadFailed,
    retryListener,
    rearmTailnet,
    reloadCertificate,
    stop,
  };
}
