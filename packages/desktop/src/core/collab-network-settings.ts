// Settings → Collaboration's actions on the core: the connection method (Cloudflare, Tailscale,
// custom relay), Cloudflare relay setup and removal, relay tests, the GitHub app and the room
// guard. Everything that changes jarvis.yaml goes through the one serialized writeConfig
// (updater form, so it reads the file inside the queue), then the running collab service is
// switched without a restart.
//
// The Cloudflare access key arrives in a call, is handed straight to setupCloudflareRelay or
// removeCloudflareRelay and is never stored, logged, pushed or returned.
import type { DeviceKey } from "@jarvis/platform";
import type { JarvisConfig } from "../config.js";
import type { SettingsWriteResult } from "../settings-io.js";
import {
  CLOUDFLARE_TOKEN_PERMISSIONS,
  CLOUDFLARE_TOKEN_URL,
  CloudflareRelayError,
  type CloudflareAccount,
  type CloudflareErrorCode,
  type CloudflarePartial,
  type CloudflareProgress,
  type CloudflareRemoveOptions,
  type CloudflareRemoveResult,
  type CloudflareRemoveStep,
  type CloudflareSetupOptions,
  type CloudflareSetupResult,
  type RelayProbe,
  type RelayTestOptions,
  type TurnOffReason,
} from "./cloudflare-relay.js";
import {
  type HomeRelayIssue,
  type NetworkSettings,
  relayKey,
  resolveHomeRelay,
  tailscalePortOf,
} from "./collab-relays.js";
import type { RendezvousStatus } from "./collab-peer.js";
import type { NetworkStatus } from "./collab-service.js";
import type { TailscaleRelayStatus } from "./tailscale-relay.js";

/** What the Connected panel remembers about the last setup (not in jarvis.yaml: it is display
 *  only). Never holds the access key. */
export type CloudflareMeta = {
  relayUrl: string;
  accountId?: string;
  setupAt: number;
  latencyMs?: number;
  turn: "on" | { off: TurnOffReason };
};

/** A relay a setup deployed whose connection test has not passed yet: jarvis.yaml does not
 *  point at it, and the relay in use (and its meta) is untouched. "Try again" re-runs only the
 *  test from here, with no key. Never holds the access key. */
export type PendingRelay = {
  relayUrl: string;
  accountId?: string;
  setupAt: number;
  turn: "on" | { off: TurnOffReason };
};

/** Everything the page draws from, in one read. */
export type CollabNetworkInfo = {
  /** The method in jarvis.yaml (any text: an unknown one shows as invalid). */
  network?: string;
  relayUrl?: string;
  rendezvousUrl?: string;
  tailscalePort?: number;
  /** The home relay socket, live. */
  home: RendezvousStatus;
  homeUrl?: string;
  issue?: HomeRelayIssue;
  tailscale: TailscaleRelayStatus;
  /** Set only while it describes the relay jarvis.yaml points at. */
  cloudflare?: CloudflareMeta;
  /** A relay deployed by a setup whose connection test failed, not in jarvis.yaml yet. */
  cloudflarePending?: { relayUrl: string };
  /** A setup or removal is running (one at a time). */
  running?: "setup" | "remove";
  /** The prefilled "Create the key" page, and the permissions to add there by hand. */
  token: { url: string; addByHand: string[] };
  githubApp: {
    /** collab.githubClientId, when set. */
    custom?: string;
    /** A client id is built in (DEFAULT_GITHUB_CLIENT_ID). */
    builtIn: boolean;
    /** jarvis.yaml names a different app than the one this run signed in with. */
    restartNeeded: boolean;
  };
  allowGuard: boolean;
};

export type CollabRelayEvent =
  | { type: "setup"; progress: CloudflareProgress }
  | { type: "remove"; progress: CloudflareProgress<CloudflareRemoveStep> }
  | { type: "choose-account"; accounts: CloudflareAccount[] }
  | { type: "tailscale"; status: TailscaleRelayStatus }
  /** Something the page shows changed; re-read collab:network. */
  | { type: "changed" };

export type NetworkFailureCode =
  | "busy"
  | "invalid-url"
  | "not-set-up"
  | "tailscale-not-running"
  | "port-busy"
  | "write-failed"
  | "signed-out"
  | "no-worker"
  | "invalid-client-id"
  /** The key cannot see the account chosen for (or holding) the relay. */
  | "wrong-account"
  /** The deployed relay answered but refused our sign-in (setup's test step). */
  | "relay-refused"
  | "unknown";

export type NetworkFailure = {
  ok: false;
  code: NetworkFailureCode | CloudflareErrorCode;
  /** The Cloudflare step that failed. */
  step?: string;
  /** Cloudflare's own message, already scrubbed of the key. */
  detail?: string;
  partial?: CloudflarePartial;
  accounts?: CloudflareAccount[];
  tailscale?: TailscaleRelayStatus;
};

export type NetworkResult = { ok: true; info: CollabNetworkInfo } | NetworkFailure;
export type TestResult =
  | { ok: true; latencyMs: number }
  | { ok: false; reason: "invalid-url" | "no-relay" | "timeout" | "refused" | "not-a-relay" };

export type CollabNetworkSettings = {
  info(): Promise<CollabNetworkInfo>;
  /** Switch the method. Writes only when it is usable: Cloudflare with a relay set up,
   *  Tailscale running, custom with a valid address. */
  setNetwork(input: unknown): Promise<NetworkResult>;
  cloudflareSetup(input: unknown): Promise<NetworkResult>;
  cloudflareChooseAccount(input: unknown): void;
  cloudflareRemove(input: unknown): Promise<NetworkResult & { turnLeft?: string }>;
  /** Re-runs only the connection test of the relay the last setup deployed (no key), and on
   *  success writes it to jarvis.yaml and switches to it. */
  cloudflareRetest(input?: unknown): Promise<NetworkResult>;
  /** Without a url: the home relay. Never signs in (that would take our own mailbox). */
  testRelay(input: unknown): Promise<TestResult>;
  setGithubClientId(input: unknown): Promise<NetworkResult>;
  setAllowGuard(input: unknown): Promise<NetworkResult>;
};

type Collab = {
  setNetwork(next: NetworkSettings): Promise<NetworkStatus>;
  networkStatus(): NetworkStatus;
  selfLogin(): string | undefined;
  deviceKey(): Promise<DeviceKey>;
};

type Tailscale = {
  status(): TailscaleRelayStatus;
  ensure(): Promise<TailscaleRelayStatus>;
  /** Ends ensure()'s window and stops the relay unless the mode is tailscale. */
  release(): Promise<TailscaleRelayStatus>;
};

type CollabSection = NonNullable<JarvisConfig["collab"]>;

export type CollabNetworkSettingsDeps = {
  collab: Collab;
  tailscale: Tailscale;
  /** The live `collab:` section (config is merged in place after each write). */
  config(): JarvisConfig["collab"];
  writeConfig(update: (current: JarvisConfig) => JarvisConfig): Promise<SettingsWriteResult>;
  /** The client id this run signed in with (config or the built-in one). */
  startedClientId: string | undefined;
  defaultClientId: string | undefined;
  /** The bundled Worker module's text; rejects when it is not there. */
  workerSource(): Promise<string>;
  meta: {
    read(): Promise<CloudflareMeta | undefined>;
    write(meta: CloudflareMeta | undefined): Promise<void>;
  };
  /** The deployed-but-untested relay, stored apart from `meta`. */
  pending: {
    read(): Promise<PendingRelay | undefined>;
    write(pending: PendingRelay | undefined): Promise<void>;
  };
  setup(opts: CloudflareSetupOptions): Promise<CloudflareSetupResult>;
  remove(opts: CloudflareRemoveOptions): Promise<CloudflareRemoveResult>;
  /** The connection test (testRelayConnection: waits for DNS, then probes with retries). */
  testDeployed(url: string, key: DeviceKey, opts: RelayTestOptions): Promise<{ latencyMs: number }>;
  /** The signed-in probe Cloudflare setup uses for a relay we hold no socket on. */
  authProbe?: RelayProbe;
  /** The challenge-only probe (platform probeRelayChallenge). */
  challengeProbe(
    url: string,
    opts?: { timeoutMs?: number },
  ): Promise<
    { ok: true; latencyMs: number } | { ok: false; reason: "timeout" | "refused" | "not-a-relay" }
  >;
  /** Normalizes a typed address like jarvis.yaml does (config.ts rendezvousWsUrl). */
  normalizeUrl(raw: string): string | undefined;
  push(event: CollabRelayEvent): void;
  now(): number;
  /** How long the account picker waits for an answer. */
  chooseTimeoutMs?: number;
};

const CLIENT_ID = /^[A-Za-z0-9._-]{1,100}$/;
const MAX_TOKEN_CHARS = 512;

function field(input: unknown, name: string): unknown {
  return typeof input === "object" && input !== null
    ? (input as Record<string, unknown>)[name]
    : undefined;
}

/** The connection settings collab.setNetwork takes, from a `collab:` section. */
function networkOf(section: JarvisConfig["collab"]): NetworkSettings {
  return {
    ...(section?.network === undefined ? {} : { network: section.network }),
    ...(section?.relayUrl === undefined ? {} : { relayUrl: section.relayUrl }),
    ...(section?.rendezvousUrl === undefined ? {} : { rendezvousUrl: section.rendezvousUrl }),
    ...(section?.tailscalePort === undefined ? {} : { tailscalePort: section.tailscalePort }),
  };
}

/** A section with these keys changed; undefined values remove a key. An empty one is dropped. */
function patched(
  section: JarvisConfig["collab"],
  patch: Partial<Record<keyof CollabSection, unknown>>,
): JarvisConfig["collab"] {
  const next: Record<string, unknown> = { ...(section ?? {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  return Object.keys(next).length === 0 ? undefined : (next as CollabSection);
}

export function createCollabNetworkSettings(
  deps: CollabNetworkSettingsDeps,
): CollabNetworkSettings {
  let running: "setup" | "remove" | undefined;
  let switching = false;
  let choose: ((accountId: string | undefined) => void) | undefined;

  const metaFor = async (relayUrl: string | undefined): Promise<CloudflareMeta | undefined> => {
    if (relayUrl === undefined) return undefined;
    const meta = await deps.meta.read().catch(() => undefined);
    return meta !== undefined && relayKey(meta.relayUrl) === relayKey(relayUrl) ? meta : undefined;
  };

  async function info(): Promise<CollabNetworkInfo> {
    const section = deps.config();
    const status = deps.collab.networkStatus();
    const cloudflare = await metaFor(section?.relayUrl);
    const waiting = await deps.pending.read().catch(() => undefined);
    // A pending relay that is already the one in use is just that relay.
    const pending =
      waiting !== undefined && relayKey(waiting.relayUrl) !== relayKey(section?.relayUrl ?? "")
        ? waiting.relayUrl
        : undefined;
    const configured = section?.githubClientId ?? deps.defaultClientId;
    return {
      ...(section?.network === undefined ? {} : { network: section.network }),
      ...(section?.relayUrl === undefined ? {} : { relayUrl: section.relayUrl }),
      ...(section?.rendezvousUrl === undefined ? {} : { rendezvousUrl: section.rendezvousUrl }),
      ...(section?.tailscalePort === undefined ? {} : { tailscalePort: section.tailscalePort }),
      home: status.home,
      ...(status.url === undefined ? {} : { homeUrl: status.url }),
      ...(status.issue === undefined ? {} : { issue: status.issue }),
      tailscale: deps.tailscale.status(),
      ...(cloudflare === undefined ? {} : { cloudflare }),
      ...(pending === undefined ? {} : { cloudflarePending: { relayUrl: pending } }),
      ...(running === undefined ? {} : { running }),
      token: {
        url: CLOUDFLARE_TOKEN_URL,
        addByHand: CLOUDFLARE_TOKEN_PERMISSIONS.filter((p) => p.key === undefined).map(
          (p) => `${p.group}: ${p.access}`,
        ),
      },
      githubApp: {
        ...(section?.githubClientId === undefined ? {} : { custom: section.githubClientId }),
        builtIn: deps.defaultClientId !== undefined,
        restartNeeded: configured !== deps.startedClientId,
      },
      allowGuard: section?.allowGuardInDefaultClaudeDir === true,
    };
  }

  /** Writes the patched `collab:` section, then switches the running service to it. */
  async function apply(
    patch: Partial<Record<keyof CollabSection, unknown>>,
    switchNetwork: boolean,
  ): Promise<NetworkResult> {
    const before = deps.config()?.network;
    let written: SettingsWriteResult;
    try {
      written = await deps.writeConfig((current) => ({
        ...current,
        collab: patched(current.collab, patch),
      }));
    } catch {
      return { ok: false, code: "write-failed" };
    }
    if (!written.ok) return { ok: false, code: "write-failed" };
    if (switchNetwork) {
      await deps.collab.setNetwork(networkOf(deps.config()));
      if (before === "tailscale" && deps.config()?.network !== "tailscale") {
        await deps.tailscale.release().catch(() => undefined);
      }
    }
    deps.push({ type: "changed" });
    return { ok: true, info: await info() };
  }

  /** One change at a time; a second one while another runs is refused, never queued. */
  async function exclusive<R>(
    work: () => Promise<R | NetworkFailure>,
  ): Promise<R | NetworkFailure> {
    if (switching || running !== undefined) return { ok: false, code: "busy" };
    switching = true;
    try {
      return await work();
    } finally {
      switching = false;
    }
  }

  async function setNetwork(input: unknown): Promise<NetworkResult> {
    const network = field(input, "network");
    if (network !== "cloudflare" && network !== "tailscale" && network !== "custom") {
      return { ok: false, code: "invalid-url" };
    }
    return exclusive(async () => {
      const section = deps.config();
      if (network === "cloudflare") {
        const relayUrl = section?.relayUrl;
        if (relayUrl === undefined || resolveHomeRelay({ network, relayUrl }).issue !== undefined) {
          return { ok: false, code: "not-set-up" };
        }
        return apply({ network }, true);
      }
      if (network === "custom") {
        const raw = field(input, "rendezvousUrl");
        const url = typeof raw === "string" ? deps.normalizeUrl(raw) : undefined;
        if (
          url === undefined ||
          resolveHomeRelay({ network, rendezvousUrl: url }).issue !== undefined
        ) {
          return { ok: false, code: "invalid-url" };
        }
        return apply({ network, rendezvousUrl: url }, true);
      }
      // Tailscale: the embedded relay must be bound before the switch (an unbound one would
      // leave us with no home relay and nothing to tell contacts).
      if (tailscalePortOf(networkOf(section)) === undefined) {
        return { ok: false, code: "invalid-url" };
      }
      const status = await deps.tailscale
        .ensure()
        .catch((): TailscaleRelayStatus => ({ state: "not-running" }));
      if (status.state !== "running") {
        // Not switching: ensure()'s window must not bring the relay up later on its own.
        if (deps.config()?.network !== "tailscale") {
          await deps.tailscale.release().catch(() => undefined);
        }
        return {
          ok: false,
          code: status.state === "port-busy" ? "port-busy" : "tailscale-not-running",
          tailscale: status,
        };
      }
      const done = await apply({ network }, true);
      // ensure() started the relay for this switch; when it did not happen, stop it now.
      if (!done.ok) await deps.tailscale.release().catch(() => undefined);
      return done;
    });
  }

  /** The probe for setup's test step. Signing in to a relay we already hold a socket on (a
   *  re-run, or a contact on it) would kick that socket as "replaced", so those get the
   *  challenge-only probe. */
  const setupProbe: RelayProbe = async (url, key) => {
    const held = deps.collab
      .networkStatus()
      .sockets.some((s) => relayKey(s.url) !== undefined && relayKey(s.url) === relayKey(url));
    if (!held && deps.authProbe !== undefined) return deps.authProbe(url, key);
    const r = await deps.challengeProbe(url, { timeoutMs: 30_000 });
    if (!r.ok) throw new Error(r.reason);
    return { latencyMs: r.latencyMs };
  };

  const tokenOf = (input: unknown): string | undefined => {
    const raw = field(input, "token");
    const t = typeof raw === "string" ? raw.trim() : "";
    return t.length > 0 && t.length <= MAX_TOKEN_CHARS ? t : undefined;
  };

  /** `accountChosen`: the run named an account (a re-run, or removal of a known relay), so a
   *  key that cannot see it is the wrong key rather than one that sees no account at all. */
  const failureOf = (err: unknown, accountChosen = false): NetworkFailure => {
    if (err instanceof CloudflareRelayError) {
      // The relay refused our signature: not Cloudflare's text, and waiting will not help.
      if (err.code === "unreachable" && err.extra.detail === "auth-refused") {
        return {
          ok: false,
          code: "relay-refused",
          step: err.step,
          ...(err.extra.partial === undefined ? {} : { partial: err.extra.partial }),
        };
      }
      const code =
        err.code === "no-account" && (accountChosen || err.extra.accounts !== undefined)
          ? "wrong-account"
          : err.code;
      return {
        ok: false,
        code,
        step: err.step,
        ...(err.extra.detail === undefined ? {} : { detail: err.extra.detail }),
        ...(err.extra.partial === undefined ? {} : { partial: err.extra.partial }),
        ...(err.extra.accounts === undefined ? {} : { accounts: err.extra.accounts }),
      };
    }
    // Not one of the service's own errors (so not Cloudflare's): its text is not known to be
    // free of the key, and it is not a network problem with Cloudflare either.
    return { ok: false, code: "unknown" };
  };

  async function cloudflareSetup(input: unknown): Promise<NetworkResult> {
    const token = tokenOf(input);
    if (token === undefined) return { ok: false, code: "bad-key", step: "checked-key" };
    const accountRaw = field(input, "accountId");
    const accountId = typeof accountRaw === "string" && accountRaw !== "" ? accountRaw : undefined;
    if (switching || running !== undefined) return { ok: false, code: "busy" };
    const login = deps.collab.selfLogin();
    if (login === undefined) return { ok: false, code: "signed-out" };
    running = "setup";
    deps.push({ type: "changed" });
    try {
      let workerSource: string;
      try {
        workerSource = await deps.workerSource();
      } catch {
        return { ok: false, code: "no-worker" };
      }
      const deviceKey = await deps.collab.deviceKey();
      let result: CloudflareSetupResult;
      try {
        result = await deps.setup({
          token,
          login,
          deviceKey,
          workerSource,
          ...(accountId === undefined ? {} : { accountId }),
          onProgress: (progress) => deps.push({ type: "setup", progress }),
          chooseAccount: (accounts) =>
            new Promise<string | undefined>((resolve) => {
              const timer = setTimeout(() => answer(undefined), deps.chooseTimeoutMs ?? 300_000);
              const answer = (id: string | undefined): void => {
                clearTimeout(timer);
                choose = undefined;
                resolve(id);
              };
              choose = answer;
              deps.push({ type: "choose-account", accounts });
            }),
          probe: setupProbe,
        });
      } catch (err) {
        await rememberUntested(err);
        return failureOf(err, accountId !== undefined);
      }
      const done = await adopt(result.relayUrl, {
        relayUrl: result.relayUrl,
        accountId: result.accountId,
        setupAt: deps.now(),
        latencyMs: result.latencyMs,
        turn: result.turn === "on" ? "on" : { off: result.turn.off },
      });
      if (done.ok) await deps.pending.write(undefined).catch(() => undefined);
      return done;
    } finally {
      running = undefined;
      choose?.(undefined);
      deps.push({ type: "changed" });
    }
  }

  /** The relay is deployed but its test failed: keep its address (and account) apart from the
   *  relay in use, so "Try again" can re-test it without the key and removal knows its account.
   *  The meta of the relay jarvis.yaml uses is never touched. */
  async function rememberUntested(err: unknown): Promise<void> {
    if (!(err instanceof CloudflareRelayError) || err.step !== "tested") return;
    const partial = err.extra.partial;
    if (partial?.relayUrl === undefined) return;
    const before = await deps.pending.read().catch(() => undefined);
    const same = before !== undefined && relayKey(before.relayUrl) === relayKey(partial.relayUrl);
    await deps.pending
      .write({
        relayUrl: partial.relayUrl,
        ...(partial.accountId === undefined ? {} : { accountId: partial.accountId }),
        setupAt: same ? before.setupAt : deps.now(),
        turn: partial.turn ?? { off: "failed" },
      })
      .catch(() => undefined);
  }

  /** Writes a tested relay to jarvis.yaml, switches to it, then stores its display facts. */
  async function adopt(relayUrl: string, meta: CloudflareMeta): Promise<NetworkResult> {
    // Never write a value the config parser would mark invalid.
    if (resolveHomeRelay({ network: "cloudflare", relayUrl }).issue !== undefined) {
      return { ok: false, code: "invalid-url", step: "deployed" };
    }
    running = undefined;
    switching = true;
    let done: NetworkResult;
    try {
      done = await apply({ network: "cloudflare", relayUrl }, true);
    } finally {
      switching = false;
    }
    if (!done.ok) return done;
    // The display facts follow a relay jarvis.yaml really points at.
    await deps.meta.write(meta).catch(() => undefined);
    return { ok: true, info: await info() };
  }

  async function cloudflareRetest(): Promise<NetworkResult> {
    if (switching || running !== undefined) return { ok: false, code: "busy" };
    // Claimed before the first await, so a setup cannot start in between.
    running = "setup";
    const progress = (state: CloudflareProgress["state"], detail?: string) =>
      deps.push({
        type: "setup",
        progress: { step: "tested", state, ...(detail === undefined ? {} : { detail }) },
      });
    try {
      // Only the pending relay, or (none pending) the one jarvis.yaml uses.
      const waiting = await deps.pending.read().catch(() => undefined);
      const inUse = deps.config()?.relayUrl;
      const meta: PendingRelay | undefined =
        waiting ??
        (inUse === undefined
          ? undefined
          : ((await metaFor(inUse)) ?? { relayUrl: inUse, setupAt: deps.now(), turn: "on" }));
      if (meta === undefined) return { ok: false, code: "not-set-up" };
      deps.push({ type: "changed" });
      progress("working");
      const partial: CloudflarePartial = {
        scriptUploaded: true,
        relayUrl: meta.relayUrl,
        ...(meta.accountId === undefined ? {} : { accountId: meta.accountId }),
        turn: meta.turn,
      };
      let latencyMs: number;
      try {
        const key = await deps.collab.deviceKey();
        ({ latencyMs } = await deps.testDeployed(meta.relayUrl, key, {
          probe: setupProbe,
          partial,
        }));
      } catch (err) {
        progress("failed");
        const failure = failureOf(err);
        return failure.partial === undefined ? { ...failure, partial } : failure;
      }
      progress("done", `${latencyMs} ms`);
      const done = await adopt(meta.relayUrl, {
        relayUrl: meta.relayUrl,
        ...(meta.accountId === undefined ? {} : { accountId: meta.accountId }),
        setupAt: meta.setupAt,
        latencyMs,
        turn: meta.turn,
      });
      if (done.ok && waiting !== undefined) {
        await deps.pending.write(undefined).catch(() => undefined);
      }
      return done;
    } finally {
      running = undefined;
      deps.push({ type: "changed" });
    }
  }

  async function cloudflareRemove(input: unknown): Promise<NetworkResult & { turnLeft?: string }> {
    const token = tokenOf(input);
    if (token === undefined) return { ok: false, code: "bad-key", step: "checked-key" };
    if (switching || running !== undefined) return { ok: false, code: "busy" };
    running = "remove";
    deps.push({ type: "changed" });
    try {
      const meta = await metaFor(deps.config()?.relayUrl);
      const waiting = await deps.pending.read().catch(() => undefined);
      // The relay in use first; with none, the pending one's account.
      const accountId = meta !== undefined ? meta.accountId : waiting?.accountId;
      let result: CloudflareRemoveResult;
      try {
        result = await deps.remove({
          token,
          ...(accountId === undefined ? {} : { accountId }),
          onProgress: (progress) => deps.push({ type: "remove", progress }),
        });
      } catch (err) {
        return failureOf(err, accountId !== undefined);
      }
      await deps.meta.write(undefined).catch(() => undefined);
      // The pending relay went too when it was in the account just cleared.
      if (waiting !== undefined && (accountId === undefined || waiting.accountId === accountId)) {
        await deps.pending.write(undefined).catch(() => undefined);
      }
      running = undefined;
      switching = true;
      let done: NetworkResult;
      try {
        // The relay is gone. Cloudflare stays the method with no relay set ("not-set"), so a
        // leftover rendezvousUrl cannot bring an old custom relay back as the home relay.
        const wasCloudflare = (deps.config()?.network ?? "cloudflare") === "cloudflare";
        done = await apply(
          wasCloudflare ? { network: "cloudflare", relayUrl: undefined } : { relayUrl: undefined },
          true,
        );
      } finally {
        switching = false;
      }
      return result.turnLeft === undefined || !done.ok
        ? done
        : { ...done, turnLeft: result.turnLeft };
    } finally {
      running = undefined;
      deps.push({ type: "changed" });
    }
  }

  async function testRelay(input: unknown): Promise<TestResult> {
    const raw = field(input, "url");
    let url: string | undefined;
    if (typeof raw === "string" && raw.trim() !== "") {
      url = deps.normalizeUrl(raw);
      if (url === undefined || resolveHomeRelay({ rendezvousUrl: url }).issue !== undefined) {
        return { ok: false, reason: "invalid-url" };
      }
    } else {
      url = deps.collab.networkStatus().url;
      if (url === undefined) return { ok: false, reason: "no-relay" };
    }
    const result = await deps.challengeProbe(url, { timeoutMs: 10_000 });
    if (result.ok) {
      const meta = await metaFor(url);
      if (meta !== undefined) {
        await deps.meta.write({ ...meta, latencyMs: result.latencyMs }).catch(() => undefined);
      }
    }
    return result;
  }

  async function setGithubClientId(input: unknown): Promise<NetworkResult> {
    const raw = field(input, "clientId");
    let clientId: string | undefined;
    if (raw === null || (typeof raw === "string" && raw.trim() === "")) clientId = undefined;
    else if (typeof raw === "string" && CLIENT_ID.test(raw.trim())) clientId = raw.trim();
    else return { ok: false, code: "invalid-client-id" };
    return exclusive(() => apply({ githubClientId: clientId }, false));
  }

  async function setAllowGuard(input: unknown): Promise<NetworkResult> {
    const on = field(input, "on") === true;
    return exclusive(() => apply({ allowGuardInDefaultClaudeDir: on ? true : undefined }, false));
  }

  return {
    info,
    setNetwork,
    cloudflareSetup,
    cloudflareChooseAccount(input) {
      const id = field(input, "accountId");
      choose?.(typeof id === "string" && id !== "" ? id : undefined);
    },
    cloudflareRemove,
    cloudflareRetest,
    testRelay,
    setGithubClientId,
    setAllowGuard,
  };
}
