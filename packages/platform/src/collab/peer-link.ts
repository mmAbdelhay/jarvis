// Authenticated WebRTC DataChannel between two Jarvis daemons (werift).
// Signaling travels as signed envelopes through the rendezvous relay, which
// is untrusted. Trust chain: the envelope signature (device key, matched to a
// GitHub-published key) covers the SDP and the DTLS fingerprint; the SDP's
// a=fingerprint must equal the signed `dtls`; werift's DTLS layer then
// verifies the peer certificate against that SDP fingerprint
// (RTCDtlsTransport.verifyRemoteCertificateFingerprint, which fails the
// transport on mismatch). werift exposes no public remote-certificate getter,
// so that internal check is the post-connect binding.
import { randomBytes } from "node:crypto";
import {
  encodeEnvelopeBody,
  envelopeSigningInput,
  formatEnvelope,
  parseEnvelope,
  type SignalEnvelope,
  type SignalKind,
} from "@jarvis/wire";
import { RTCPeerConnection, type RTCDataChannel } from "werift";
import { type DeviceKey, sshFingerprint, sshMailbox, verifySsh } from "./device-key.js";
import { type IceServer, RELAY_PROBE, type RendezvousClient } from "./rendezvous-client.js";

export type PeerRemote = { login: string; fp: string; mbox: string; stranger?: boolean };
export type Channel = {
  send(text: string): void;
  /** Messages that arrived before the first handler are replayed to it. */
  onMessage(cb: (text: string) => void): void;
};
export type PeerLink = {
  remote: PeerRemote;
  /** This side's own mailbox (the signing key's). */
  localMbox: string;
  channel(label: string): Channel;
  onClose(cb: () => void): void;
  /** Closes the link and every channel on it. Closing any single channel also closes the link. */
  close(): void;
};
export type ContactRef = {
  login: string;
  fp: string;
  publicSshKeys(): Promise<string[]>;
  /**
   * The invite nonce to present in an offer. The peer drops an offer from
   * someone who is not its contact unless it carries the nonce of one of its
   * own live invites (`strangerOfferAllowed`).
   */
  nonce?: string;
};

export type PeerLinksDeps = {
  key: DeviceKey;
  self(): { login: string } | undefined;
  rendezvous: RendezvousClient;
  resolveContact(mbox: string): ContactRef | undefined;
  /**
   * GitHub signing keys for a non-contact login (only used for an offer). This
   * module protects the resolver: successes are cached 10 min and failures 60 s,
   * and lookups are capped at 4 concurrent, 6/min per claimed login and 30/min
   * overall; a resolver need not add its own flood protection.
   */
  resolveStranger(login: string): Promise<string[]>;
  /**
   * A non-contact's offer must carry the nonce of an invite we issued. True only
   * for an unconsumed, unexpired one. Checked before any GitHub lookup or answer,
   * so with no outstanding invite every stranger offer is dropped for free. It may
   * answer later (a discovery-card request asks GitHub whether the sender follows us
   * or we follow them before we answer, so our addresses go to no one else).
   */
  strangerOfferAllowed(nonce: string, login: string): boolean | Promise<boolean>;
  now(): number;
  /** Diagnostics; rate limited here. Never carries keys or tokens. */
  log?(line: string): void;
  /** Takes a message that is not peer signaling; true when it was one. */
  control?(raw: string, reply: (text: string) => void): boolean;
  connectTimeoutMs?: number;
  /** Largest inbound DataChannel message before the link is closed (default 256 KiB). */
  maxMessageBytes?: number;
  /** Extra werift config (tests pin ICE to loopback). Merged over the defaults. */
  rtcConfig?: ConstructorParameters<typeof RTCPeerConnection>[0];
};

export type PeerLinks = {
  /** `hint` lets a caller connect to a non-contact whose keys it already knows. */
  connect(mbox: string, hint?: ContactRef): Promise<PeerLink>;
  onIncoming(cb: (link: PeerLink) => void): void;
  /** The live link to `mbox` was a stranger link whose peer is now an active contact: clears
   *  `remote.stranger` so it may carry any channel and stops counting against stranger caps.
   *  No-op when there is no open link; idempotent. */
  promote(mbox: string): void;
  closeAll(): void;
};

const FRESH_MS = 120_000;
const REPLAY_MS = 10 * 60_000;
const REPLAY_MAX = 10_000;
const MAX_MESSAGE = 256 * 1024;
const MAX_CONNECTING = 8;
const MAX_STRANGER_PER_LOGIN = 2;
const MAX_STRANGER_TOTAL = 4;
const MAX_STRANGER_LOOKUPS = 4;
const NEG_CACHE_MS = 60_000;
const NEG_CACHE_MAX = 1000;
const POS_CACHE_MS = 10 * 60_000;
const MAX_LOOKUPS_PER_LOGIN_MIN = 6;
const MAX_LOOKUPS_GLOBAL_MIN = 30;
const MAX_BACKLOG_BYTES = 1024 * 1024;
const MAX_BACKLOG_MSGS = 1000;
const MAX_ICE = 32;
/** Signaling sends this side allows itself per minute (the relay allows 30). */
const SEND_BUDGET_PER_MIN = 24;
/** ice and bye give way to offers and answers: they stop earlier. */
const LOW_PRIORITY_BUDGET = 16;
const DIAL_BACKOFF_MIN_MS = 10_000;
const DIAL_BACKOFF_MAX_MS = 5 * 60_000;
/** Offers re-sent after an attempt timed out with no answer at all. */
const MAX_BLIND_RETRIES = 1;
const LOG_EVERY_MS = 60_000;
const MAX_CANDIDATE_CHARS = 1024;

type Internal = {
  mbox: string;
  remote: PeerRemote;
  pc: RTCPeerConnection;
  role: "offerer" | "answerer";
  /** Signer key verified for this link; used for stranger ice/bye. */
  signerKey: string;
  /** Id of the offer envelope that started this session; answer/ice/bye must carry it. */
  session: string;
  /** ts of that offer; a replacing offer must be newer. */
  offerTs: number;
  iceCount: number;
  /** Labels this side accepts from the remote (ctl plus locally registered). */
  allowed: Set<string>;
  state: "connecting" | "open" | "closed";
  /** The remote answer (offerer) was accepted: the peer is alive and cooperating. */
  answered: boolean;
  /** werift reported ICE/DTLS failure (as opposed to nothing happening). */
  iceFailed: boolean;
  haveRemote: boolean;
  sdpSent: boolean;
  queuedIce: { candidate: string; sdpMid?: string; sdpMLineIndex?: number }[];
  channels: Map<string, ChannelImpl>;
  closeCbs: (() => void)[];
  timer?: ReturnType<typeof setTimeout>;
  opened: Promise<PeerLink>;
  resolveOpen(): void;
  rejectOpen(e: Error): void;
  api: PeerLink;
};

type ChannelImpl = {
  api: Channel;
  bind(dc: RTCDataChannel, primary: boolean): void;
  /** True once a duplicate (the first-send race) was accepted for this label. */
  dupBound?: boolean;
  dc?: RTCDataChannel;
};

const FP_LINE = /^a=fingerprint:(\S+) ([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2})*)$/i;

/** Normalised "alg hex" for every a=fingerprint line; undefined if any such line is malformed. */
function fingerprintsOf(sdp: string): string[] | undefined {
  const out: string[] = [];
  for (const line of sdp.split("\n")) {
    const t = line.replace(/\r$/, "");
    if (!/^a=fingerprint:/i.test(t)) continue;
    const m = FP_LINE.exec(t);
    if (!m) return undefined;
    out.push(`${m[1]} ${m[2]}`.toLowerCase());
  }
  return out;
}

export function createPeerLinks(deps: PeerLinksDeps): PeerLinks {
  const { key, rendezvous } = deps;
  const timeoutMs = deps.connectTimeoutMs ?? 45_000;
  const maxMessage = deps.maxMessageBytes ?? MAX_MESSAGE;
  const links = new Map<string, Internal>();
  const incomingCbs: ((l: PeerLink) => void)[] = [];
  const seen = new Map<string, number>();
  let closedAll = false;

  const sweepSeen = (): void => {
    const cutoff = deps.now() - REPLAY_MS;
    for (const [id, ts] of seen) {
      if (ts < cutoff || seen.size > REPLAY_MAX) seen.delete(id);
      else break; // insertion order is chronological
    }
  };

  const sendLog: number[] = [];
  const logTimes = new Map<string, number>();
  const logLimited = (key: string, line: string): void => {
    if (!deps.log) return;
    const t = deps.now();
    const last = logTimes.get(key);
    if (last !== undefined && t - last < LOG_EVERY_MS) return;
    logTimes.delete(key);
    logTimes.set(key, t);
    if (logTimes.size > 200) logTimes.delete(logTimes.keys().next().value as string);
    deps.log(line);
  };
  /** Per-contact dial back-off after a failed connect. */
  const dialState = new Map<string, { fails: number; nextAt: number }>();

  const sendEnv = async (
    to: string,
    kind: SignalKind,
    body: Record<string, unknown>,
    fixed?: { id: string; ts: number },
  ): Promise<"sent" | "offline" | "failed"> => {
    const me = deps.self();
    if (!me) return "failed";
    const t = deps.now();
    while (sendLog.length > 0 && (sendLog[0] ?? 0) <= t - 60_000) sendLog.shift();
    const budget =
      kind === "offer" || kind === "answer" ? SEND_BUDGET_PER_MIN : LOW_PRIORITY_BUDGET;
    if (sendLog.length >= budget) {
      logLimited("budget", "collab signaling: send budget used up, holding back");
      return "failed";
    }
    sendLog.push(t);
    const env: SignalEnvelope = {
      v: 1,
      kind,
      from: { login: me.login, fp: key.fp, mbox: key.mbox },
      to,
      id: fixed?.id ?? randomBytes(16).toString("base64url"),
      ts: fixed?.ts ?? deps.now(),
      body,
    };
    const b64 = encodeEnvelopeBody(env);
    const text = formatEnvelope(b64, key.sign(envelopeSigningInput(b64)));
    try {
      return await rendezvous.send(to, text);
    } catch {
      return "failed";
    }
  };

  const pendingHints = new Map<string, ContactRef>();

  const teardown = (l: Internal, reason?: Error): void => {
    if (l.state === "closed") return;
    const was = l.state;
    l.state = "closed";
    if (l.timer) clearTimeout(l.timer);
    if (links.get(l.mbox) === l) links.delete(l.mbox);
    // A timed-out offer attempt tells the peer to drop the half-open session.
    // Only when the peer ever answered: otherwise it likely never saw the offer.
    if (reason?.message === "connect-timeout" && l.role === "offerer" && l.answered)
      void sendEnv(l.mbox, "bye", { session: l.session });
    if (was === "connecting") l.rejectOpen(reason ?? new Error("closed"));
    try {
      void l.pc.close().catch(() => {});
    } catch {
      // already closed
    }
    for (const cb of l.closeCbs.splice(0)) {
      try {
        cb();
      } catch {
        // subscriber error
      }
    }
  };

  const markOpen = (l: Internal): void => {
    if (l.state !== "connecting") return;
    l.state = "open";
    dialState.delete(l.mbox);
    if (l.timer) clearTimeout(l.timer);
    l.resolveOpen();
    if (l.role === "answerer") {
      for (const cb of incomingCbs) {
        try {
          cb(l.api);
        } catch {
          // subscriber error
        }
      }
    }
  };

  // Closed on a later tick: werift queues the DCEP ACK right after our onDataChannel
  // handler returns, and a reset sent before it makes the peer's werift throw an
  // unhandled "channel not found" when the ACK arrives.
  const closeLater = (dc: RTCDataChannel): void => {
    setTimeout(() => {
      try {
        dc.close();
      } catch {
        // already closed
      }
    }, 0);
  };

  // Note: a peer opening and closing raw channels in a loop costs only CPU here.
  // Rejected channels are closed at once and never bound, so no per-channel state
  // (wrappers, handlers, backlog) accumulates; werift reuses stream ids.
  const bindChannel = (l: Internal, dc: RTCDataChannel): void => {
    // Remote-opened labels must be allow-listed; anything else is closed unbound.
    if (!l.allowed.has(dc.label)) {
      closeLater(dc);
      return;
    }
    const ch = l.channels.get(dc.label) ?? makeChannel(l, dc.label);
    if (ch.dc !== undefined) {
      // At most one duplicate per label; a peer cannot make us keep more.
      if (ch.dupBound) {
        closeLater(dc);
        return;
      }
      ch.dupBound = true;
    }
    // Both sides opened the same label at once: the smaller mbox keeps its own
    // channel for sending, the other adopts the received one. The loser stays
    // receive-only on the other, so nothing already in flight is lost. Messages
    // on the two streams are not ordered relative to each other (SCTP orders per
    // stream), so a message sent just before the switch can arrive after one sent
    // just after it; channels that need strict order must not race the first send.
    const adopt = ch.dc !== undefined && !(key.mbox < l.mbox);
    ch.bind(dc, ch.dc === undefined || adopt);
    if (dc.label === "ctl") {
      if (dc.readyState === "open") markOpen(l);
      else dc.stateChanged.subscribe((s) => s === "open" && markOpen(l));
    }
  };

  const makeChannel = (l: Internal, label: string): ChannelImpl => {
    let handler: ((t: string) => void) | undefined;
    let backlog: string[] = [];
    let backlogBytes = 0;
    const outbox: string[] = [];
    const impl: ChannelImpl = {
      api: {
        send(text) {
          if (impl.dc?.readyState === "open") impl.dc.send(text);
          else {
            outbox.push(text);
            // Non-ctl channels are created lazily on first use.
            if (!impl.dc && label !== "ctl" && l.state !== "closed")
              bindChannel(l, l.pc.createDataChannel(label));
          }
        },
        onMessage(cb) {
          handler = cb;
          const pending = backlog;
          backlog = [];
          backlogBytes = 0;
          for (const m of pending) cb(m);
        },
      },
      bind(dc, primary) {
        if (primary) impl.dc = dc;
        dc.onMessage.subscribe((data) => {
          const size = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
          if (size > maxMessage) {
            teardown(l);
            return;
          }
          const text = typeof data === "string" ? data : data.toString("utf8");
          if (handler) handler(text);
          else {
            backlog.push(text);
            backlogBytes += size;
            if (backlogBytes > MAX_BACKLOG_BYTES || backlog.length > MAX_BACKLOG_MSGS) teardown(l);
          }
        });
        const flush = (): void => {
          if (impl.dc !== dc) return;
          for (const m of outbox.splice(0)) dc.send(m);
        };
        if (dc.readyState === "open") flush();
        dc.stateChanged.subscribe((s) => {
          if (s === "open") flush();
          // Only the channel we send on ties the link's life; a discarded duplicate does not.
          if (s === "closed" && impl.dc === dc) teardown(l);
        });
      },
    };
    l.channels.set(label, impl);
    return impl;
  };

  const newLink = (
    mbox: string,
    remote: PeerRemote,
    role: "offerer" | "answerer",
    signerKey: string,
    lifetimeMs: number,
    session: string,
    offerTs: number,
  ): Internal => {
    const pc = new RTCPeerConnection({
      iceServers: nodeIceServers(rendezvous.iceServers()),
      // Never fall back to werift's built-in public STUN server: only relay-provided ICE.
      iceUseDefaultStunServer: false,
      maxMessageSize: MAX_MESSAGE,
      ...deps.rtcConfig,
    });
    let resolveOpen!: () => void;
    let rejectOpen!: (e: Error) => void;
    const opened = new Promise<PeerLink>((resolve, reject) => {
      resolveOpen = () => resolve(l.api);
      rejectOpen = reject;
    });
    opened.catch(() => {}); // surfaced through connect()
    const l: Internal = {
      mbox,
      remote,
      pc,
      role,
      signerKey,
      session,
      offerTs,
      iceCount: 0,
      allowed: new Set(["ctl"]),
      state: "connecting",
      answered: false,
      iceFailed: false,
      haveRemote: false,
      sdpSent: false,
      queuedIce: [],
      channels: new Map(),
      closeCbs: [],
      opened,
      resolveOpen,
      rejectOpen,
      api: undefined as unknown as PeerLink,
    };
    l.api = {
      remote,
      localMbox: key.mbox,
      channel(label) {
        if (l.remote.stranger && label !== "ctl") throw new Error("stranger-link");
        l.allowed.add(label);
        let ch = l.channels.get(label);
        if (!ch) {
          ch = makeChannel(l, label);
          // "ctl" is created by the offerer at negotiation time and received by the
          // answerer; every other label is created lazily on first send.
          if (l.state !== "closed" && label === "ctl" && l.role === "offerer")
            bindChannel(l, pc.createDataChannel(label));
        }
        return ch.api;
      },
      onClose(cb) {
        if (l.state === "closed") queueMicrotask(cb);
        else l.closeCbs.push(cb);
      },
      close() {
        if (l.state === "closed") return;
        if (l.role === "answerer" ? l.sdpSent : l.answered)
          void sendEnv(mbox, "bye", { session: l.session });
        teardown(l);
      },
    };
    l.timer = setTimeout(() => teardown(l, new Error("connect-timeout")), lifetimeMs);
    pc.connectionStateChange.subscribe((s) => {
      if (s === "failed") l.iceFailed = true;
      if (s === "failed" || s === "closed" || s === "disconnected") teardown(l);
    });
    pc.onDataChannel.subscribe((dc) => bindChannel(l, dc));
    pc.onIceCandidate.subscribe((c) => {
      // Candidates already inside the SDP we sent are not trickled again.
      if (!c || !l.sdpSent) return;
      void sendEnv(mbox, "ice", { candidate: c.toJSON(), session: l.session });
    });
    links.set(mbox, l);
    return l;
  };

  const localDtls = (sdp: string): string | undefined => fingerprintsOf(sdp)?.[0];

  const flushIce = async (l: Internal): Promise<void> => {
    l.haveRemote = true;
    for (const c of l.queuedIce.splice(0)) await l.pc.addIceCandidate(c).catch(() => {});
  };

  const connectingCount = (exceptMbox: string): number => {
    let n = 0;
    for (const l of links.values()) if (l.state === "connecting" && l.mbox !== exceptMbox) n++;
    return n;
  };

  /** Caps on concurrent half-open links and on stranger links. `mbox`'s own link is not counted. */
  const admit = (mbox: string, stranger: boolean, login: string): boolean => {
    if (connectingCount(mbox) >= MAX_CONNECTING) return false;
    if (!stranger) return true;
    let total = 0;
    let mine = 0;
    for (const l of links.values()) {
      if (l.mbox === mbox || l.state === "closed" || !l.remote.stranger) continue;
      total++;
      if (l.remote.login.toLowerCase() === login.toLowerCase()) mine++;
    }
    return total < MAX_STRANGER_TOTAL && mine < MAX_STRANGER_PER_LOGIN;
  };

  const negCache = new Map<string, number>();
  const posCache = new Map<string, { keys: string[]; until: number }>();
  const lookupLog = new Map<string, number[]>();
  const globalLog: number[] = [];
  let lookups = 0;
  const bound = <V>(m: Map<string, V>): void => {
    if (m.size > NEG_CACHE_MAX) {
      const oldest = m.keys().next().value;
      if (oldest !== undefined) m.delete(oldest);
    }
  };
  /**
   * undefined = lookup skipped (cached failure, rate limit, or saturated): the
   * envelope is dropped and no failure is cached. Successes are cached 10 min;
   * only a lookup that actually ran and returned nothing, or threw, is
   * negatively cached. A key mismatch is never cached: an attacker could
   * otherwise claim someone else's login to block them. Lookups per claimed
   * login are rate limited so a real resolver cannot be flooded.
   */
  const lookupStranger = async (
    login: string,
    bypassCache = false,
  ): Promise<{ keys: string[]; cached: boolean } | undefined> => {
    const k = login.toLowerCase();
    const t0 = deps.now();
    const pos = posCache.get(k);
    if (!bypassCache && pos && pos.until > t0) return { keys: pos.keys, cached: true };
    const until = negCache.get(k);
    if (until !== undefined && until > t0) return undefined;
    if (lookups >= MAX_STRANGER_LOOKUPS) return undefined;
    const recent = (lookupLog.get(k) ?? []).filter((t) => t > t0 - 60_000);
    if (recent.length >= MAX_LOOKUPS_PER_LOGIN_MIN) return undefined;
    // Global token bucket (sliding minute) across all claimed logins.
    while (globalLog.length > 0 && (globalLog[0] ?? 0) <= t0 - 60_000) globalLog.shift();
    if (globalLog.length >= MAX_LOOKUPS_GLOBAL_MIN) return undefined;
    globalLog.push(t0);
    recent.push(t0);
    lookupLog.delete(k);
    lookupLog.set(k, recent);
    bound(lookupLog);
    lookups++;
    try {
      const keys = await deps.resolveStranger(login);
      if (keys.length === 0) failStranger(k);
      else {
        posCache.delete(k);
        posCache.set(k, { keys, until: deps.now() + POS_CACHE_MS });
        bound(posCache);
      }
      return { keys, cached: false };
    } catch {
      failStranger(k);
      return { keys: [], cached: false };
    } finally {
      lookups--;
    }
  };
  const failStranger = (k: string): void => {
    negCache.delete(k);
    negCache.set(k, deps.now() + NEG_CACHE_MS);
    bound(negCache);
  };

  const attemptConnect = async (
    mbox: string,
    contact: ContactRef,
    lifetimeMs: number,
    progress: { link?: Internal },
  ): Promise<PeerLink> => {
    let stale = links.get(mbox);
    if (stale?.state === "open") return stale.opened;
    if (stale?.role === "answerer" && stale.state === "connecting") {
      // The peer's session is being answered: let it finish (bounded by our deadline).
      let t: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      try {
        return await Promise.race([
          stale.opened,
          new Promise<never>((_, rej) => {
            t = setTimeout(() => {
              timedOut = true;
              rej(new Error("connect-timeout"));
            }, lifetimeMs);
          }),
        ]);
      } catch {
        // The answered link failed (try our own offer) or our slice ran out.
        if (timedOut) throw new Error("connect-timeout");
      } finally {
        if (t) clearTimeout(t);
      }
      stale = links.get(mbox);
      if (stale?.state === "open") return stale.opened;
    }
    if (stale) teardown(stale);
    const session = randomBytes(16).toString("base64url");
    const ts = deps.now();
    // Slice-1 I1: a link we dial on a hint (no contact record, e.g. a decline we owe) is a
    // stranger link like one they dialled: ctl only, until promote().
    const stranger = deps.resolveContact(mbox) === undefined;
    const l = newLink(
      mbox,
      { login: contact.login, fp: contact.fp, mbox, ...(stranger ? { stranger: true } : {}) },
      "offerer",
      "",
      lifetimeMs,
      session,
      ts,
    );
    progress.link = l;
    try {
      l.api.channel("ctl");
      const offer = await l.pc.createOffer();
      await l.pc.setLocalDescription(offer);
      const sdp = l.pc.localDescription?.sdp ?? offer.sdp;
      const dtls = localDtls(sdp);
      if (!dtls) throw new Error("no-fingerprint");
      const res = await sendEnv(
        mbox,
        "offer",
        { sdp, dtls, ...(contact.nonce === undefined ? {} : { nonce: contact.nonce }) },
        { id: session, ts },
      );
      l.sdpSent = true;
      if (res !== "sent") throw new Error(res === "offline" ? "peer-offline" : "send-failed");
    } catch (e) {
      teardown(l, e instanceof Error ? e : new Error(String(e)));
    }
    return l.opened;
  };

  const connecting = new Map<string, Promise<PeerLink>>();

  const connect = (mbox: string, hint?: ContactRef): Promise<PeerLink> => {
    if (closedAll) return Promise.reject(new Error("closed"));
    const existing = links.get(mbox);
    if (existing && existing.state === "open") return existing.opened;
    const inflight = connecting.get(mbox);
    if (inflight) return inflight;
    if (existing && existing.state === "connecting") return existing.opened;
    if (!deps.self()) return Promise.reject(new Error("no-identity"));
    const dial = dialState.get(mbox);
    if (dial && deps.now() < dial.nextAt) return Promise.reject(new Error("backoff"));
    if (connectingCount(mbox) >= MAX_CONNECTING)
      return Promise.reject(new Error("too-many-connecting"));
    const contact = deps.resolveContact(mbox) ?? hint;
    if (!contact) return Promise.reject(new Error("unknown-contact"));
    // The hint lives until the whole connect() settles, across retried attempts.
    const hinted = !deps.resolveContact(mbox);
    if (hinted) pendingHints.set(mbox, contact);
    // ICE over a freshly negotiated pair occasionally stalls (the answerer starts
    // checking before the offerer has the answer), so retry with a new offer
    // inside the overall deadline.
    const deadline = Date.now() + timeoutMs;
    const attemptMs = Math.max(500, Math.floor(timeoutMs / 3));
    let blindRetries = 0;
    const run = (async (): Promise<PeerLink> => {
      for (;;) {
        const left = deadline - Date.now();
        if (left <= 0 || closedAll) throw new Error("connect-timeout");
        const progress: { link?: Internal } = {};
        try {
          return await attemptConnect(mbox, contact, Math.min(attemptMs, left), progress);
        } catch (e) {
          const msg = e instanceof Error ? e.message : "";
          if (msg === "glare") {
            // We lost the glare tie-break; the peer's offer is being answered.
            // If that link fails, fall through to another attempt of our own.
            await new Promise((r) => setTimeout(r, 200 + Math.random() * 300));
            const winner = links.get(mbox);
            if (winner) {
              try {
                return await winner.opened;
              } catch {
                continue;
              }
            }
            continue;
          }
          if (msg !== "connect-timeout" && msg !== "closed") throw e;
          if (closedAll) throw e;
          // Re-offer only when the peer answered or ICE really failed. A timeout
          // with no answer at all is retried once, never blindly in a loop: each
          // offer costs the relay budget.
          const l = progress.link;
          if (!l?.answered && !l?.iceFailed && ++blindRetries > MAX_BLIND_RETRIES) throw e;
        }
      }
    })();
    connecting.set(mbox, run);
    const clear = (): void => {
      if (connecting.get(mbox) === run) connecting.delete(mbox);
      if (hinted && pendingHints.get(mbox) === contact) pendingHints.delete(mbox);
    };
    run.then(clear, clear);
    run.then(
      () => dialState.delete(mbox),
      () => {
        const fails = (dialState.get(mbox)?.fails ?? 0) + 1;
        dialState.delete(mbox);
        dialState.set(mbox, {
          fails,
          nextAt:
            deps.now() + Math.min(DIAL_BACKOFF_MAX_MS, DIAL_BACKOFF_MIN_MS * 2 ** (fails - 1)),
        });
        if (dialState.size > NEG_CACHE_MAX)
          dialState.delete(dialState.keys().next().value as string);
      },
    );
    return run;
  };

  const handle = async (raw: string, fromMbox: string): Promise<void> => {
    const parsed = parseEnvelope(raw);
    if (!parsed) return;
    const { env, b64, sig } = parsed;
    if (fromMbox !== env.from.mbox) return;
    if (env.to !== key.mbox) return;
    const now = deps.now();
    if (Math.abs(now - env.ts) > FRESH_MS) {
      logLimited(
        "skew",
        "collab peer clock skew: dropped signaling that is more than 2 minutes off",
      );
      return;
    }
    sweepSeen();
    if (seen.has(env.id)) return;

    const link = links.get(env.from.mbox);
    // Resolve candidate signer keys.
    let keys: string[];
    let stranger = false;
    let login = env.from.login;
    const contact = deps.resolveContact(env.from.mbox) ?? pendingHints.get(env.from.mbox);
    if (env.kind === "offer" && !admit(env.from.mbox, !contact, env.from.login)) return;
    if (contact) {
      if (contact.login.toLowerCase() !== env.from.login.toLowerCase()) return;
      keys = await contact.publicSshKeys();
      login = contact.login;
    } else if (env.kind === "offer") {
      // Before any GitHub lookup: a stranger must present a live invite nonce.
      const nonce = env.body.nonce;
      if (typeof nonce !== "string") return;
      if (!(await deps.strangerOfferAllowed(nonce, env.from.login))) return;
      const found = await lookupStranger(env.from.login);
      if (found === undefined) return;
      keys = found.keys;
      stranger = true;
      // A rotated key: nothing cached matches the claimed fingerprint, so look
      // again once, bypassing the positive cache (still rate limited).
      if (found.cached && !keys.some((k) => sshFingerprint(k) === env.from.fp)) {
        const fresh = await lookupStranger(env.from.login, true);
        if (fresh === undefined) return;
        keys = fresh.keys;
      }
    } else if (link?.signerKey && (env.kind === "ice" || env.kind === "bye")) {
      keys = [link.signerKey]; // key verified when this stranger link started
      stranger = link.remote.stranger === true;
    } else return;

    const signer = keys.find(
      (k) => sshFingerprint(k) === env.from.fp && sshMailbox(k) === env.from.mbox,
    );
    if (!signer) {
      if (contact)
        logLimited(
          `key:${env.from.mbox}`,
          `collab peer: dropped signaling from ${login}: its key is not the one on record (a rotated key or a second device; one device per login is supported)`,
        );
      return;
    }
    if (!verifySsh(signer, envelopeSigningInput(b64), sig)) return;
    if (seen.has(env.id)) return; // raced while awaiting keys
    seen.set(env.id, env.ts > now ? now : env.ts);
    if (seen.size > REPLAY_MAX) {
      const oldest = seen.keys().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    const remote: PeerRemote = { login, fp: env.from.fp, mbox: env.from.mbox };
    if (stranger) remote.stranger = true;

    const session = typeof env.body.session === "string" ? env.body.session : undefined;
    // Everything below acts on the link as it is NOW (state may have changed while awaiting keys).
    if (env.kind === "bye") {
      const cur = links.get(env.from.mbox);
      if (cur && session !== undefined && session === cur.session) teardown(cur);
      return;
    }
    if (env.kind === "ice") {
      const cur = links.get(env.from.mbox);
      if (!cur || session === undefined || session !== cur.session) return;
      const c = env.body.candidate;
      if (typeof c !== "object" || c === null) return;
      const cand = c as { candidate?: unknown; sdpMid?: unknown; sdpMLineIndex?: unknown };
      if (typeof cand.candidate !== "string" || cand.candidate.length > MAX_CANDIDATE_CHARS) return;
      if (cur.iceCount >= MAX_ICE) return;
      cur.iceCount++;
      const init = {
        candidate: cand.candidate,
        sdpMid: typeof cand.sdpMid === "string" ? cand.sdpMid : undefined,
        sdpMLineIndex: typeof cand.sdpMLineIndex === "number" ? cand.sdpMLineIndex : undefined,
      };
      if (!cur.haveRemote) cur.queuedIce.push(init);
      else await cur.pc.addIceCandidate(init).catch(() => {});
      return;
    }

    const { sdp, dtls } = env.body;
    if (typeof sdp !== "string" || typeof dtls !== "string") return;
    const fps = fingerprintsOf(sdp);
    const signed = dtls.toLowerCase();
    if (!fps || fps.length === 0 || fps.some((f) => f !== signed)) return;

    if (env.kind === "answer") {
      const cur = links.get(env.from.mbox);
      if (
        cur?.role !== "offerer" ||
        cur.state !== "connecting" ||
        cur.haveRemote ||
        session === undefined ||
        session !== cur.session
      )
        return;
      cur.signerKey = signer;
      cur.answered = true;
      cur.offerTs = env.ts; // one clock (the peer's) for the replacement rule
      try {
        await cur.pc.setRemoteDescription({ type: "answer", sdp });
        await flushIce(cur);
      } catch {
        teardown(cur);
      }
      return;
    }

    // offer: the decision, teardown of whatever is there, and newLink are one synchronous step.
    const cur = links.get(env.from.mbox);
    if (!admit(env.from.mbox, stranger, login)) return;
    if (cur) {
      if (cur.role === "offerer" && cur.state === "connecting") {
        // Glare: the smaller mbox keeps its offer.
        if (key.mbox < env.from.mbox) return;
        teardown(cur, new Error("glare"));
      } else {
        // A replay of an older offer must not kill a live session.
        if (env.ts <= cur.offerTs) return;
        teardown(cur);
      }
    }
    const l = newLink(env.from.mbox, remote, "answerer", signer, timeoutMs, env.id, env.ts);
    try {
      await l.pc.setRemoteDescription({ type: "offer", sdp });
      await flushIce(l);
      const answer = await l.pc.createAnswer();
      await l.pc.setLocalDescription(answer);
      const asdp = l.pc.localDescription?.sdp ?? answer.sdp;
      const adtls = localDtls(asdp);
      if (!adtls) throw new Error("no-fingerprint");
      const res = await sendEnv(env.from.mbox, "answer", {
        sdp: asdp,
        dtls: adtls,
        session: env.id,
      });
      l.sdpSent = true;
      if (res !== "sent") teardown(l);
    } catch {
      teardown(l);
    }
  };

  const unsubscribe = rendezvous.onDeliver((raw, fromMbox) => {
    if (raw === RELAY_PROBE) return;
    const reply = (text: string): void => {
      void rendezvous.send(fromMbox, text).catch(() => {});
    };
    // Another of this person's devices asking about the mailbox (it proves it holds the key).
    if (deps.control?.(raw, reply)) return;
    void handle(raw, fromMbox).catch(() => {});
  });

  return {
    connect,
    onIncoming(cb) {
      incomingCbs.push(cb);
    },
    promote(mbox) {
      const l = links.get(mbox);
      if (l && l.state !== "closed") delete l.remote.stranger;
    },
    closeAll() {
      closedAll = true;
      unsubscribe();
      for (const l of [...links.values()]) teardown(l);
    },
  };
}

/**
 * ICE servers as this Node-side PeerLink (werift) should use them. werift gathers
 * every candidate before the offer can be sent, so one unreachable server stalls
 * the whole offer: Cloudflare lists TURN over UDP on port 443, which many office
 * firewalls drop silently, and that alone held gathering for ~12 s (longer than a
 * connect attempt), so no offer ever left. UDP TURN is kept on its standard port
 * only; TCP and TLS TURN cover networks that block UDP.
 */
export function nodeIceServers(servers: readonly IceServer[]): IceServer[] {
  const out: IceServer[] = [];
  for (const s of servers) {
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => {
      const m = /^turns?:[^?]*:(\d+)(\?transport=(udp|tcp))?$/i.exec(u);
      if (!m || !u.toLowerCase().startsWith("turn:")) return true;
      const udp = (m[3] ?? "udp").toLowerCase() === "udp";
      return !udp || m[1] === "3478";
    });
    if (urls.length > 0) out.push({ ...s, urls });
  }
  return out;
}
