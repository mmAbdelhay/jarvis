// Tailscale mode: a rendezvous relay embedded in this app, bound to this
// machine's Tailscale IPv4 only (never 0.0.0.0), so only the tailnet can reach
// it. It runs only while collab.network is "tailscale". The detection, the
// timers and the relay itself are injected: the tests drive it with fakes.
import type { NetworkInterfaceInfo } from "node:os";
import { errorMessage } from "../messages.js";

export type TailscaleRelayStatus =
  | { state: "running"; ip: string; port: number; hostname?: string }
  | { state: "not-running" }
  | { state: "port-busy"; ip: string; port: number };

export type NetworkInterfaces = Record<string, NetworkInterfaceInfo[] | undefined>;

/** The Tailscale range, 100.64.0.0/10. */
export function isTailscaleIpv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 100 && b >= 64 && b <= 127 && m.slice(3).every((p) => Number(p) <= 255);
}

const TAILSCALE_IFACE = /^(utun|tailscale)/i;

/** The first IPv4 in 100.64.0.0/10 on a `utun*` or `tailscale*` interface. */
export function detectTailscaleIp(interfaces: NetworkInterfaces): string | undefined {
  for (const [name, infos] of Object.entries(interfaces)) {
    if (!TAILSCALE_IFACE.test(name)) continue;
    for (const info of infos ?? []) {
      const v4 = info.family === "IPv4" || (info.family as unknown) === 4;
      if (v4 && !info.internal && isTailscaleIpv4(info.address)) return info.address;
    }
  }
  return undefined;
}

/** A `disable-features` value with `feature` added and everything already there kept. */
export function mergeDisableFeatures(existing: string | undefined, feature: string): string {
  const parts = (existing ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");
  if (!parts.includes(feature)) parts.push(feature);
  return parts.join(",");
}

/** Chromium hides host candidates behind mDNS names, which do not resolve over a tailnet. */
export const WEBRTC_MDNS_FEATURE = "WebRtcHideLocalIpsWithMdns";

export type TailscaleRelayDeps = {
  /** True while collab.network is "tailscale". */
  wanted: () => boolean;
  /** The configured port, undefined when invalid. */
  port: () => number | undefined;
  interfaces: () => NetworkInterfaces;
  /** Binds a relay to ip:port with the given public host; rejects with `code` on failure. */
  start: (opts: {
    host: string;
    port: number;
    publicHost: string;
  }) => Promise<{ url: string; close(): Promise<void> }>;
  /** Best effort; a failure or a missing name is undefined. */
  hostname?: () => Promise<string | undefined>;
  /** The relay started, stopped or moved (its URL changed): refresh the collab network. */
  onChange: () => void;
  log?: (line: string) => void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  pollMs?: number;
  /** How long ensure() keeps the relay up before the network is switched. */
  graceMs?: number;
  now?: () => number;
};

export type TailscaleRelayHandle = {
  /** The embedded relay's mailbox URL while it runs (CollabServiceDeps.tailscaleRelay). */
  current(): { url: string } | undefined;
  status(): TailscaleRelayStatus;
  /** Start now (even before collab.network is "tailscale") and wait for the bind. */
  ensure(): Promise<TailscaleRelayStatus>;
  /** Re-detect now; Settings calls it after leaving tailscale mode. */
  reconcile(): Promise<TailscaleRelayStatus>;
  onStatus(listener: (status: TailscaleRelayStatus) => void): () => void;
  start(): void;
  close(): Promise<void>;
};

export const DEFAULT_POLL_MS = 30_000;
const DEFAULT_GRACE_MS = 60_000;
/** The IP must be gone this many checks in a row before the relay stops. */
const MISSING_CHECKS = 2;

export function createTailscaleRelay(deps: TailscaleRelayDeps): TailscaleRelayHandle {
  const log = deps.log ?? (() => undefined);
  const now = deps.now ?? Date.now;
  const graceMs = deps.graceMs ?? DEFAULT_GRACE_MS;
  let bound:
    | { ip: string; port: number; url: string; hostname?: string; close(): Promise<void> }
    | undefined;
  let status: TailscaleRelayStatus = { state: "not-running" };
  let missing = 0;
  let forcedUntil = 0;
  let timer: unknown;
  let closed = false;
  let chain: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(s: TailscaleRelayStatus) => void>();

  const urlOf = (): string | undefined => bound?.url;

  function setStatus(next: TailscaleRelayStatus): void {
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    for (const l of [...listeners]) l(next);
  }

  async function stopBound(): Promise<void> {
    const old = bound;
    bound = undefined;
    missing = 0;
    await old?.close().catch(() => undefined);
  }

  async function run(): Promise<TailscaleRelayStatus> {
    if (closed) return status;
    const before = urlOf();
    const want = deps.wanted() || now() < forcedUntil;
    const port = deps.port();
    const ip = want && port !== undefined ? detectTailscaleIp(deps.interfaces()) : undefined;
    if (!want || port === undefined) {
      await stopBound();
      setStatus({ state: "not-running" });
    } else if (ip === undefined) {
      if (bound) {
        missing += 1;
        // A transient drop keeps the relay and the home relay as they are.
        if (missing < MISSING_CHECKS) return status;
        await stopBound();
      }
      setStatus({ state: "not-running" });
    } else if (bound && bound.ip === ip && bound.port === port) {
      missing = 0;
    } else {
      await stopBound();
      try {
        const relay = await deps.start({ host: ip, port, publicHost: `${ip}:${port}` });
        if (closed) {
          await relay.close().catch(() => undefined);
          return status;
        }
        const mine = { ip, port, url: relay.url, close: relay.close } as NonNullable<typeof bound>;
        bound = mine;
        setStatus({ state: "running", ip, port });
        // The name is filled in afterwards: it never delays the bind, the notify or ensure().
        void (deps.hostname?.() ?? Promise.resolve(undefined))
          .catch(() => undefined)
          .then((hostname) => {
            if (hostname === undefined || bound !== mine || closed) return;
            mine.hostname = hostname;
            setStatus({ state: "running", ip, port, hostname });
          });
      } catch (error) {
        const busy = (error as { code?: string }).code === "EADDRINUSE";
        const next: TailscaleRelayStatus = busy
          ? { state: "port-busy", ip, port }
          : { state: "not-running" };
        if (JSON.stringify(next) !== JSON.stringify(status)) {
          log(`tailscale relay: cannot bind ${ip}:${port}: ${errorMessage(error)}`);
        }
        setStatus(next);
      }
    }
    // Only now, with the relay bound (or gone): once per start, stop or rebind.
    if (!closed && urlOf() !== before) deps.onChange();
    return status;
  }

  function reconcile(): Promise<TailscaleRelayStatus> {
    const next = chain.then(run, run);
    chain = next.catch(() => undefined);
    return next;
  }

  return {
    current: () => {
      const url = urlOf();
      return url === undefined ? undefined : { url };
    },
    status: () => status,
    ensure: () => {
      forcedUntil = now() + graceMs;
      return reconcile();
    },
    reconcile,
    onStatus: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start: () => {
      if (timer !== undefined || closed) return;
      const set = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
      timer = set(() => void reconcile().catch(() => undefined), deps.pollMs ?? DEFAULT_POLL_MS);
      (timer as { unref?: () => void }).unref?.();
      void reconcile().catch(() => undefined);
    },
    close: async () => {
      closed = true;
      if (timer !== undefined) (deps.clearInterval ?? ((h) => clearInterval(h as never)))(timer);
      timer = undefined;
      await chain.catch(() => undefined);
      await stopBound();
      setStatus({ state: "not-running" });
    },
  };
}
