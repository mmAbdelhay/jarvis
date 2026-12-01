// Our home relay and the sockets to other people's relays.
//
// Every Jarvis listens on one home relay (an authenticated mailbox there). To reach a contact we
// send through THEIR relay, opening a socket to it on demand; they answer through ours. The
// router below is a RendezvousClient, so PeerLinks needs no change: `send` picks the socket for
// the destination, `deliver` frames from every socket reach the same handler (PeerLinks checks
// each envelope against the relay-reported sender exactly as before), and state and ICE servers
// are the home relay's.
import { isIPv4, isIPv6 } from "node:net";
import type { DeviceKey, IceServer, RendezvousClient, RendezvousState } from "@jarvis/platform";
import { parseRelayUrl } from "@jarvis/wire";

/** How this Jarvis is reached (jarvis.yaml collab.network). */
export type CollabNetwork = "cloudflare" | "tailscale" | "custom";
export const COLLAB_NETWORKS: readonly CollabNetwork[] = ["cloudflare", "tailscale", "custom"];
export const DEFAULT_TAILSCALE_PORT = 8787;

/** The connection settings (jarvis.yaml `collab:`), as given: URLs are validated on use. */
export type NetworkSettings = {
  /** Absent: today's behaviour, `rendezvousUrl` when set, else unconfigured. */
  network?: CollabNetwork;
  /** cloudflare: the relay URL setup wrote. */
  relayUrl?: string;
  /** custom (and no network): the relay URL the user typed. */
  rendezvousUrl?: string;
  /** tailscale: the embedded relay's port (default 8787). */
  tailscalePort?: number;
};

/**
 * The embedded Tailscale relay (Task 3): its mailbox URL while it is running on this Mac's
 * Tailscale address, else undefined. Called whenever the home relay is resolved; after it starts,
 * stops or moves, the owner calls CollabService.refreshNetwork().
 */
export type TailscaleRelay = () => { url: string } | undefined;

/** Why there is no home relay: nothing set, a set value that is not a relay URL, or tailscale
 *  mode with the embedded relay not running. */
export type HomeRelayIssue = "not-set" | "invalid" | "tailscale-not-running";
export type HomeRelay =
  | { url: string; issue?: undefined }
  | { url?: undefined; issue: HomeRelayIssue };

/** Canonical form of a relay URL (lowercase host, no default port), the key sockets are shared
 *  by: two spellings of one relay must never open two sockets with our key (the relay would close
 *  the first as "replaced"). Undefined when it is not a valid relay URL. */
export function relayKey(url: unknown): string | undefined {
  const valid = parseRelayUrl(url);
  if (valid === undefined) return undefined;
  const u = new URL(valid);
  return `${u.protocol}//${u.host}${u.pathname}`;
}

export function resolveHomeRelay(
  settings: NetworkSettings | undefined,
  tailscale?: TailscaleRelay,
): HomeRelay {
  let raw: string | undefined;
  switch (settings?.network) {
    case "cloudflare":
      raw = settings.relayUrl;
      break;
    case "tailscale": {
      const running = tailscale?.();
      if (running === undefined) return { issue: "tailscale-not-running" };
      raw = running.url;
      break;
    }
    default:
      raw = settings?.rendezvousUrl;
  }
  if (raw === undefined || raw.trim() === "") return { issue: "not-set" };
  const url = relayKey(raw);
  return url === undefined ? { issue: "invalid" } : { url };
}

/** IPv4 loopback, private, link-local and Tailscale (100.64.0.0/10) ranges; IPv6 loopback,
 *  unique-local (fc00::/7) and link-local (fe80::/10). No DNS: any other name is not local. */
function isLocalHost(hostname: string): boolean {
  if (hostname === "localhost") return true;
  if (isIPv4(hostname)) {
    const [a = -1, b = -1] = hostname.split(".").map(Number);
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const v6 = (
    hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname
  ).toLowerCase();
  if (!isIPv6(v6)) return false;
  return v6 === "::1" || /^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6);
}

/**
 * May we open a socket to this relay? A contact's stored relay can name any address, so plain
 * `ws://` is dialled only on this machine, the LAN or the tailnet, or when it is our own home
 * relay; `wss://` may be any host. A relay that fails this is not dialled (the contact is reached
 * through our home relay instead).
 */
export function relayDialAllowed(url: string, home: string | undefined): boolean {
  const key = relayKey(url);
  if (key === undefined) return false;
  if (home !== undefined && key === relayKey(home)) return true;
  const u = new URL(key);
  return u.protocol === "wss:" || isLocalHost(u.hostname);
}

export type RelayTimers = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type RelayRouterDeps = {
  key: DeviceKey;
  /** Our home relay, already resolved (see resolveHomeRelay). */
  home: string;
  /** One authenticated socket to `url`; it reconnects on its own with backoff (cap 60 s). */
  create(opts: { url: string; key: DeviceKey }): RendezvousClient;
  /** The relay a mailbox is reached through (a contact's, a request card's or a hint's stored
   *  relay); undefined when none is known. */
  relayOf(mbox: string): string | undefined;
  now(): number;
  timers: RelayTimers;
  log?(line: string): void;
};

export type RelaySocketStatus = { url: string; home: boolean; state: RendezvousState };

export type RelayRouter = RendezvousClient & {
  /** The home relay the router listens on. */
  home(): string;
  /** Moves to another home relay: every socket is closed and the new home opened. False (and
   *  nothing touched) when it is the same relay. */
  setHome(url: string): boolean;
  /** Closes contact-relay sockets idle for 5 minutes, or given up on by their relay. */
  sweep(): void;
  sockets(): RelaySocketStatus[];
};

export const RELAY_IDLE_MS = 5 * 60_000;
/** How long a send waits for a socket that is still connecting. */
export const RELAY_READY_WAIT_MS = 15_000;
const SEEN_MAX = 1000;

type Sock = {
  url: string;
  client: RendezvousClient;
  lastUse: number;
  offs: (() => void)[];
  stateAttached: boolean;
};

export function createRelayRouter(deps: RelayRouterDeps): RelayRouter {
  const deliverCbs = new Set<(env: string, fromMbox: string) => void>();
  const stateCbs = new Set<(s: RendezvousState, reason?: string) => void>();
  const remote = new Map<string, Sock>();
  /** The socket each mailbox last reached us on: a stranger (no stored relay yet) is answered
   *  there, and a contact whose stored relay fails is tried there once. */
  const seenOn = new Map<string, string>();
  const lastLog = new Map<string, number>();
  const logLimited = (key: string, line: string): void => {
    const t = deps.now();
    const last = lastLog.get(key);
    if (last !== undefined && t - last < 60_000) return;
    lastLog.set(key, t);
    if (lastLog.size > 100) lastLog.delete(lastLog.keys().next().value as string);
    deps.log?.(line);
  };
  let closed = false;

  const homeKey0 = relayKey(deps.home);
  if (homeKey0 === undefined) throw new Error("bad-url");
  let homeUrl = homeKey0;

  const isCurrent = (s: Sock): boolean => homeSock === s || remote.get(s.url) === s;

  function open(url: string): Sock {
    const client = deps.create({ url, key: deps.key });
    const s: Sock = { url, client, lastUse: deps.now(), offs: [], stateAttached: false };
    s.offs.push(
      client.onDeliver((env, fromMbox) => {
        if (closed || !isCurrent(s)) return;
        s.lastUse = deps.now();
        seenOn.delete(fromMbox);
        seenOn.set(fromMbox, url);
        if (seenOn.size > SEEN_MAX) seenOn.delete(seenOn.keys().next().value as string);
        for (const cb of [...deliverCbs]) {
          try {
            cb(env, fromMbox);
          } catch {
            // a faulty subscriber must not stop the others
          }
        }
      }),
    );
    return s;
  }

  /** The home socket's state reaches subscribers. Attached on first subscription, not at open:
   *  the caller subscribes once its own wiring exists. */
  function attachState(s: Sock): void {
    if (s.stateAttached || stateCbs.size === 0) return;
    s.stateAttached = true;
    s.offs.push(
      s.client.onState((st, reason) => {
        if (closed || homeSock !== s) return;
        for (const cb of [...stateCbs]) {
          try {
            cb(st, reason);
          } catch {
            // ignore subscriber errors
          }
        }
      }),
    );
  }

  function shut(s: Sock): void {
    for (const off of s.offs) off();
    s.offs = [];
    s.client.close();
  }

  let homeSock: Sock = open(homeUrl);

  function sockFor(url: string): Sock {
    if (url === homeUrl) return homeSock;
    let s = remote.get(url);
    if (!s) {
      s = open(url);
      remote.set(url, s);
    }
    return s;
  }

  /** Where `to` is reached first: its stored relay when we may dial it, else the socket it last
   *  reached us on, else our home relay. */
  function route(to: string): string {
    const stored = deps.relayOf(to);
    if (stored !== undefined) {
      const key = relayKey(stored);
      if (key !== undefined && relayDialAllowed(key, homeUrl)) return key;
      logLimited(`deny:${to}`, "collab relay: a contact's relay is not dialled; using ours");
      return homeUrl;
    }
    const seen = seenOn.get(to);
    if (seen !== undefined && (seen === homeUrl || remote.has(seen))) return seen;
    return homeUrl;
  }

  /** Resolves once the socket is ready, or false when it went offline or took too long. */
  function whenReady(s: Sock): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      let off: () => void = () => undefined;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        off();
        deps.timers.clearTimeout(timer);
        resolve(ok);
      };
      const timer = deps.timers.setTimeout(() => finish(false), RELAY_READY_WAIT_MS);
      off = s.client.onState((st) => {
        if (st === "ready") finish(true);
        else if (st === "offline") finish(false);
      });
      // It may have settled between the caller's check and the subscription.
      const now = s.client.state().state;
      if (now === "ready") finish(true);
      else if (now === "offline") finish(false);
    });
  }

  async function sendVia(url: string, to: string, env: string): Promise<"sent" | "offline"> {
    const s = sockFor(url);
    s.lastUse = deps.now();
    const st = s.client.state().state;
    // Offline means it is backing off after a failure: fail now, never queue behind it.
    if (st === "offline") throw new Error("not-ready");
    if (st === "connecting" && !(await whenReady(s))) throw new Error("not-ready");
    if (closed || !isCurrent(s)) throw new Error("not-ready");
    s.lastUse = deps.now();
    return s.client.send(to, env);
  }

  const isReady = (url: string): boolean => {
    const s = url === homeUrl ? homeSock : remote.get(url);
    return s !== undefined && s.client.state().state === "ready";
  };

  return {
    async send(to, env) {
      if (closed) throw new Error("not-ready");
      const first = route(to);
      let failure: unknown;
      try {
        const r = await sendVia(first, to, env);
        if (r === "sent") return r;
        failure = undefined;
      } catch (e) {
        if (e instanceof Error && e.message === "too-large") throw e;
        failure = e;
      }
      // The stored relay did not take it: where they last reached us, if that is another socket.
      const seen = seenOn.get(to);
      if (seen !== undefined && seen !== first && isReady(seen)) return sendVia(seen, to, env);
      if (failure !== undefined) throw failure;
      return "offline";
    },
    onDeliver(cb) {
      deliverCbs.add(cb);
      return () => deliverCbs.delete(cb);
    },
    onState(cb) {
      stateCbs.add(cb);
      attachState(homeSock);
      return () => stateCbs.delete(cb);
    },
    iceServers: (): IceServer[] => homeSock.client.iceServers(),
    state: () => homeSock.client.state(),
    close() {
      if (closed) return;
      closed = true;
      for (const s of remote.values()) shut(s);
      remote.clear();
      shut(homeSock);
      seenOn.clear();
    },
    home: () => homeUrl,
    setHome(url) {
      const key = relayKey(url);
      if (key === undefined) throw new Error("bad-url");
      if (closed || key === homeUrl) return false;
      for (const s of remote.values()) shut(s);
      remote.clear();
      shut(homeSock);
      seenOn.clear();
      homeUrl = key;
      homeSock = open(key);
      attachState(homeSock);
      const first = homeSock.client.state();
      for (const cb of [...stateCbs]) {
        try {
          cb(first.state, first.reason);
        } catch {
          // ignore subscriber errors
        }
      }
      return true;
    },
    sweep() {
      const now = deps.now();
      for (const [url, s] of [...remote]) {
        const given = s.client.state().reason === "replaced";
        if (!given && now - s.lastUse <= RELAY_IDLE_MS) continue;
        remote.delete(url);
        shut(s);
      }
    },
    sockets: () => [
      { url: homeUrl, home: true, state: homeSock.client.state().state },
      ...[...remote.values()].map((s) => ({
        url: s.url,
        home: false,
        state: s.client.state().state,
      })),
    ],
  };
}
