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

export const isCollabNetwork = (v: unknown): v is CollabNetwork =>
  COLLAB_NETWORKS.some((n) => n === v);

/** The connection settings (jarvis.yaml `collab:`), as given: nothing here is validated until
 *  the home relay is resolved, so a bad value is reported, never a reason not to start. */
export type NetworkSettings = {
  /** A CollabNetwork; any other text resolves to issue "invalid". Absent: today's behaviour,
   *  `rendezvousUrl` when set, else unconfigured. */
  network?: CollabNetwork | (string & {});
  /** cloudflare: the relay URL setup wrote. */
  relayUrl?: string;
  /** custom (and no network): the relay URL the user typed. */
  rendezvousUrl?: string;
  /** tailscale: the embedded relay's port (default 8787); outside 1..65535 resolves to
   *  issue "invalid" in tailscale mode. */
  tailscalePort?: number;
};

/** The port the embedded Tailscale relay listens on; undefined when the setting is out of range. */
export function tailscalePortOf(settings: NetworkSettings | undefined): number | undefined {
  const p = settings?.tailscalePort;
  if (p === undefined) return DEFAULT_TAILSCALE_PORT;
  return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : undefined;
}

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
  const network = settings?.network;
  if (network !== undefined && !isCollabNetwork(network)) return { issue: "invalid" };
  switch (network) {
    case "cloudflare":
      raw = settings?.relayUrl;
      break;
    case "tailscale": {
      if (tailscalePortOf(settings) === undefined) return { issue: "invalid" };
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

/** Reachable only from this LAN or tailnet: a phone on another network cannot use it. */
export function relayIsLocal(url: string): boolean {
  const key = relayKey(url);
  return key !== undefined && isLocalHost(new URL(key).hostname);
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
  /** Where a mailbox is reached first: the stored relay of a contact we answered or approved
   *  (active, or our request is pending with them). Undefined: our home relay. */
  relayOf(mbox: string): string | undefined;
  /** A relay to try only after the first route failed: a request card's, a hint's, or a contact
   *  that is still only asking us (their offer reached us on our home relay). */
  fallbackRelayOf?(mbox: string): string | undefined;
  now(): number;
  timers: RelayTimers;
  log?(line: string): void;
};

export type RelaySocketStatus = {
  url: string;
  /** "home": our home relay; "contact": a contact's relay; "previous-home": the home relay we
   *  just left, kept receiving for RELAY_GRACE_MS. */
  role: "home" | "contact" | "previous-home";
  state: RendezvousState;
};

export type RelayRouter = RendezvousClient & {
  /** The home relay the router listens on; undefined while it has none (suspended). */
  home(): string | undefined;
  /**
   * Moves to another home relay, or to none (undefined: every socket closed, sends refused,
   * state "offline" with reason "unconfigured"; the PeerLinks on top stay up). On a move the
   * contact-relay sockets close, and the old home socket keeps receiving for RELAY_GRACE_MS so
   * a contact still holding our old relay can reach us. False (nothing touched) when unchanged.
   */
  setHome(url: string | undefined): boolean;
  /** Closes the previous-home socket to `url` now, before its grace period ends (our embedded
   *  Tailscale relay stopped: nobody can reach us there). False when there is none. */
  dropPrevious(url: string): boolean;
  /** Closes contact-relay sockets idle for 5 minutes or given up on by their relay, and a
   *  previous home socket past its grace period. */
  sweep(): void;
  sockets(): RelaySocketStatus[];
};

export const RELAY_IDLE_MS = 5 * 60_000;
/** How long the home relay we left keeps receiving after a switch. */
export const RELAY_GRACE_MS = 10 * 60_000;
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
  /** Home sockets we left, receive-only until their grace period ends. */
  const previous = new Map<string, { sock: Sock; since: number }>();
  /** The socket each mailbox last reached us on (as the relay reports it): a send whose own
   *  routes did not take it is tried there once. Never a first choice: any relay we hold a
   *  socket to could claim a mailbox. */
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
  let homeUrl: string | undefined = homeKey0;

  const isCurrent = (s: Sock): boolean =>
    homeSock === s || remote.get(s.url) === s || previous.get(s.url)?.sock === s;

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

  function emitState(st: RendezvousState, reason?: string): void {
    for (const cb of [...stateCbs]) {
      try {
        cb(st, reason);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  /** The home socket's state reaches subscribers. Attached on first subscription, not at open:
   *  the caller subscribes once its own wiring exists. */
  function attachState(s: Sock | undefined): void {
    if (!s || s.stateAttached || stateCbs.size === 0) return;
    s.stateAttached = true;
    s.offs.push(
      s.client.onState((st, reason) => {
        if (closed || homeSock !== s) return;
        emitState(st, reason);
      }),
    );
  }

  function shut(s: Sock): void {
    for (const off of s.offs) off();
    s.offs = [];
    s.client.close();
  }

  let homeSock: Sock | undefined = open(homeKey0);

  /** `adopt`: a contact's own relay that is the home we just left takes that socket over as a
   *  contact socket. A last-resort send through a previous home leaves it where it is, so its
   *  receive grace is not cut short by the contact idle sweep. */
  function sockFor(url: string, adopt = true): Sock {
    if (url === homeUrl && homeSock) return homeSock;
    let s = remote.get(url);
    if (s) return s;
    // A contact on the relay we just left: that socket is already authenticated there.
    const prev = previous.get(url);
    if (prev && !adopt) return prev.sock;
    if (prev) {
      previous.delete(url);
      s = prev.sock;
    } else {
      s = open(url);
    }
    remote.set(url, s);
    return s;
  }

  /** A relay we may dial, canonical; undefined otherwise (logged). */
  function dialable(to: string, stored: string | undefined): string | undefined {
    if (stored === undefined) return undefined;
    const key = relayKey(stored);
    if (key !== undefined && relayDialAllowed(key, homeUrl)) return key;
    logLimited(`deny:${to}`, "collab relay: a contact's relay is not dialled; using ours");
    return undefined;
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

  async function sendVia(
    url: string,
    to: string,
    env: string,
    adopt = true,
  ): Promise<"sent" | "offline"> {
    const s = sockFor(url, adopt);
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
    const s = url === homeUrl ? homeSock : (remote.get(url) ?? previous.get(url)?.sock);
    return s !== undefined && s.client.state().state === "ready";
  };

  function closeAllSockets(keepPrevious: boolean): void {
    for (const s of remote.values()) shut(s);
    remote.clear();
    if (!keepPrevious) {
      for (const p of previous.values()) shut(p.sock);
      previous.clear();
    }
    seenOn.clear();
  }

  return {
    async send(to, env) {
      const home = homeUrl;
      if (closed || home === undefined) throw new Error("not-ready");
      const tried = new Set<string>();
      let offline = false;
      let failure: unknown;
      const attempt = async (url: string, adopt = true): Promise<boolean> => {
        tried.add(url);
        try {
          if ((await sendVia(url, to, env, adopt)) === "sent") return true;
          offline = true;
        } catch (e) {
          if (e instanceof Error && e.message === "too-large") throw e;
          failure = e;
        }
        return false;
      };
      // 1. The contact's own relay, else ours.
      if (await attempt(dialable(to, deps.relayOf(to)) ?? home)) return "sent";
      // 2. Someone still only asking us: the relay their request named.
      const fallback = dialable(to, deps.fallbackRelayOf?.(to));
      if (fallback !== undefined && !tried.has(fallback) && (await attempt(fallback))) {
        return "sent";
      }
      // 3. Where they last reached us, when that socket is up.
      const seen = seenOn.get(to);
      if (seen !== undefined && !tried.has(seen) && isReady(seen) && (await attempt(seen, false))) {
        return "sent";
      }
      // 4. The home relays we just left, while their grace lasts: a contact with no stored
      //    relay (or one that has not heard of our move) is still there, and reaching them is
      //    how the PeerLink gets to tell them our new relay.
      for (const url of [...previous.keys()]) {
        if (!tried.has(url) && isReady(url) && (await attempt(url, false))) return "sent";
      }
      if (offline || failure === undefined) return "offline";
      throw failure;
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
    iceServers: (): IceServer[] => homeSock?.client.iceServers() ?? [],
    state: () => homeSock?.client.state() ?? { state: "offline", reason: "unconfigured" },
    close() {
      if (closed) return;
      closed = true;
      closeAllSockets(false);
      if (homeSock) shut(homeSock);
      homeSock = undefined;
    },
    home: () => homeUrl,
    setHome(url) {
      const key = url === undefined ? undefined : relayKey(url);
      if (url !== undefined && key === undefined) throw new Error("bad-url");
      if (closed || key === homeUrl) return false;
      const old = homeSock;
      closeAllSockets(key !== undefined);
      if (old) {
        if (key === undefined) shut(old);
        else previous.set(old.url, { sock: old, since: deps.now() });
      }
      homeUrl = key;
      homeSock = undefined;
      if (key === undefined) {
        emitState("offline", "unconfigured");
        return true;
      }
      // Back to a relay we just left: its socket is still open.
      const prev = previous.get(key);
      if (prev) {
        previous.delete(key);
        homeSock = prev.sock;
      } else {
        homeSock = open(key);
      }
      attachState(homeSock);
      const first = homeSock.client.state();
      emitState(first.state, first.reason);
      return true;
    },
    dropPrevious(url) {
      const key = relayKey(url);
      const p = key === undefined ? undefined : previous.get(key);
      if (key === undefined || p === undefined) return false;
      previous.delete(key);
      shut(p.sock);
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
      for (const [url, p] of [...previous]) {
        if (now - p.since <= RELAY_GRACE_MS) continue;
        previous.delete(url);
        shut(p.sock);
      }
    },
    sockets: () => [
      ...(homeUrl !== undefined && homeSock
        ? [{ url: homeUrl, role: "home" as const, state: homeSock.client.state().state }]
        : []),
      ...[...remote.values()].map((s) => ({
        url: s.url,
        role: "contact" as const,
        state: s.client.state().state,
      })),
      ...[...previous.values()].map((p) => ({
        url: p.sock.url,
        role: "previous-home" as const,
        state: p.sock.client.state().state,
      })),
    ],
  };
}
