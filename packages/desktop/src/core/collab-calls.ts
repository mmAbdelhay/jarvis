// Collab B2: the daemon's call relay. Calls are signaled over each contact link's `call` label;
// media never passes through here. The owner's own devices (the desktop renderer over IPC, a
// paired phone over the bridge) drive it through `call:*` and hear back on `call:event`.
//
// Every frame from a contact is untrusted: parsed strictly (core/collab/call.ts), accepted only
// from an active contact, rate-limited per contact, and an offer/answer is handed to a device only
// when its DTLS fingerprint is signed by that contact's device key and matches every
// a=fingerprint line of the SDP.

import { randomBytes } from "node:crypto";
import {
  authorizeHandoff,
  type Call,
  type CallEffect,
  type CallEndReason,
  type CallFrame,
  type CallInput,
  type CallKind,
  type Contact,
  createIncomingCall,
  createOutgoingCall,
  type DeviceKind,
  type DeviceSignal,
  fingerprintSigningInput,
  glareKeepsIncoming,
  HANDOFF_TIMEOUT_MS,
  isCallId,
  isOfferer,
  HANDOFF_PER_MEMBER_MAX,
  MAX_ICE_PER_SESSION,
  deviceKind,
  type MediaState,
  type MemberStatus,
  parseCallFrame,
  RING_TIMEOUT_MS,
  type RingFrame,
  sdpDtls,
  sdpFingerprints,
  stepCall,
} from "@jarvis/core";
import {
  CALL_HISTORY_MAX,
  type CallHistoryRow,
  type CollabStore,
  type IceServer,
  type PeerLink,
  verifySsh,
} from "@jarvis/platform";

export const CALL_LABEL = "call";
/** Frames one contact may send in RATE_WINDOW_MS before the rest are dropped. */
export const CALL_RATE_MAX = 200;
export const CALL_RATE_WINDOW_MS = 10_000;
/** Rings one contact may send per minute; more are dropped (no ring spam). */
export const RING_RATE_MAX = 5;
const RING_RATE_WINDOW_MS = 60_000;
/** The owning device sends call:state at least this often while it holds a call... */
export const CALL_HEARTBEAT_MS = 10_000;
/** ...and the call ends when it has been silent this long (a crashed or cut-off device). */
export const CALL_LIVENESS_MS = 30_000;
/**
 * Android pauses JS timers in the background, so a phone sharing its screen stops beating.
 * While that device's authenticated bridge socket stays up and its last state was
 * screen:true, the call lives on — for at most this long after its last real heartbeat.
 */
export const SCREEN_BRIDGE_MAX_MS = 2 * 60 * 60_000;
/** Offers and answers per session in each direction (no renegotiation: 1 is the norm). */
export const SDP_PER_SESSION_MAX = 2;
/** Re-pushes of one pair a device may ask for (call:state `repair`). */
export const REPAIRS_PER_SESSION_MAX = 2;
const INBOX_MAX = 2 * SDP_PER_SESSION_MAX + MAX_ICE_PER_SESSION;
/** Media-state frames a second: per session inbound, per call outbound. */
export const STATE_RATE_MAX = 5;
const STATE_RATE_WINDOW_MS = 1_000;
/** How long a share request waits for the call creator's grant. */
export const SHARE_GRANT_TIMEOUT_MS = 5_000;
/** Call ids remembered after the end, so a late or replayed ring does not ring again. */
const ENDED_MAX = 256;
export const DND_PREF = "dnd";

export type CallView = {
  call: string;
  kind: CallKind;
  direction: "in" | "out";
  /** This user's own login (lowercase). */
  self: string;
  caller: string;
  members: string[];
  status: Record<string, MemberStatus>;
  phase: Call["phase"];
  /** The token of the device that holds the media, once one has. */
  owner?: string;
  /** Which kind of device holds it ("In a call ... on your laptop · Join here"). */
  device?: DeviceKind;
  /** A handoff to another of my devices is pending (see core call-handoff.ts). */
  handoff?: true;
  startedAt: number;
  /** Last media state each other member reported. */
  media: Record<string, MediaState>;
};

/** `call:event`. Media events carry `owner`: only the device that got that token acts on them. */
export type CallEvent =
  | { type: "update"; call: CallView }
  | {
      type: "pair";
      call: string;
      owner: string;
      with: string;
      offerer: boolean;
      /** Set for the offerer; the answerer learns it from the offer. */
      sess?: string;
      iceServers: IceServer[];
      /** Peers this device will have once this one joins (the mesh downgrades at 3+). */
      peers: number;
      /** A re-push the device asked for (call:state `repair`): ignored if it has this peer. */
      repair?: true;
      /** A replacement leg (a handoff): the device builds a fresh connection for this peer. */
      handoff?: true;
    }
  | { type: "unpair"; call: string; owner: string; with: string }
  | {
      type: "signal";
      call: string;
      owner: string;
      sess: string;
      from: string;
      signal: DeviceSignal;
    }
  | { type: "ended"; call: string; reason: CallEndReason }
  /** The call moved to another of my devices: the device holding `owner` lets go (no hang-up). */
  | { type: "moved"; call: string; owner: string; to: DeviceKind }
  /** The handoff to the device holding `owner` did not complete; the old device keeps the call. */
  | { type: "handoff-failed"; call: string; owner: string }
  /** The device holding the call asks my other device to take it ("Move to phone"). */
  | { type: "move-request"; call: string; to: DeviceKind }
  | { type: "history" };

/** What call:handoff answers: the candidate owner token and the state to carry over. */
export type HandoffResult =
  | { ok: true; call: string; owner: string; kind: CallKind; media: MediaState }
  | { ok: false; error: CallError };

export type CallStatus = { dnd: boolean; calls: CallView[]; history: CallHistoryRow[] };

export type CallResult =
  | { ok: true; call: string; owner: string }
  | { ok: false; error: CallError };
export type CallError =
  | "not-signed-in"
  | "not-a-contact"
  | "busy"
  | "unknown-call"
  | "not-owner"
  | "bad-state"
  | "unknown-session"
  | "bad-sdp"
  | "ice-limit"
  | "screen-busy"
  /** The call host's daemon did not answer a screen-share request in time. */
  | "share-unreachable"
  | "rate-limited";
export type CallOk = { ok: true } | { ok: false; error: CallError };

type Timers = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
};

export type CallsDeps = {
  store: Pick<
    CollabStore,
    "contacts" | "contactKey" | "callHistory" | "putCallHistory" | "callPref" | "setCallPref"
  >;
  /** The signed-in login (lowercase) and the device key; undefined when signed out. */
  identity(): Promise<{ login: string; sign(data: string): string } | undefined>;
  /** The live link to a contact's mailbox, dialling when needed. */
  link(mbox: string): Promise<PeerLink>;
  iceServers(): IceServer[];
  push(event: CallEvent): void;
  /** Desktop notification plus phone push; the text is "@login is calling", never more.
   *  `ring` is set only for an incoming ring: its call id and kind, which a phone that gets
   *  its push through the user's Firebase project rings from. */
  notify(body: string, ring?: { call: string; video: boolean }): void;
  /** A ring that never rang here (Do not disturb, busy in another call): already in the call
   *  history as missed; the Activity log keeps it. */
  missed?(from: string, kind: "audio" | "video"): void;
  now(): number;
  /** Whether the device behind a call origin (`remote:<deviceId>`) has an owner-unlocked
   *  bridge connection right now (open but locked does not count). The desktop never counts. */
  ownerConnected?(origin: string): boolean;
  verify?(publicSsh: string, data: string, sig: string): boolean;
  randomId?(): string;
  timers?: Timers;
  log?(line: string): void;
};

export type CollabCalls = {
  /** Registers the `call` label on a contact link (collab-peer's onLink). Idempotent. */
  attach(link: PeerLink): void;
  start(origin: string, req: { logins: string[]; kind: CallKind }): Promise<CallResult>;
  accept(origin: string, call: string): Promise<CallResult>;
  decline(origin: string, call: string): Promise<CallOk>;
  hangup(origin: string, call: string): Promise<CallOk>;
  signal(origin: string, call: string, sess: string, signal: DeviceSignal): Promise<CallOk>;
  /** `repair`: joined members the device has no peer for (it missed their pair while away). */
  state(origin: string, call: string, media: MediaState, repair?: string[]): Promise<CallOk>;
  status(): CallStatus;
  setDnd(on: boolean): CallStatus;
  /** Ends the part of every call with members who are no longer active contacts (block/remove). */
  reconcile(): void;
  /** Beta 2: another of my devices takes the call over (core/collab/call-handoff.ts). */
  handoff(origin: string, call: string): Promise<HandoffResult>;
  /** The device taking the call over connected all its legs (ok) or gave up (not ok). */
  handoffDone(origin: string, call: string, ok: boolean): Promise<CallOk>;
  /** "Move to phone/laptop": asks my other device to take the live call (a push + an event). */
  moveRequest(origin: string, call: string): Promise<CallOk>;
  /** The bridge socket of the device behind `origin` closed: re-check its calls' liveness now. */
  ownerDisconnected(origin: string): void;
  /** A bridge connection of that device locked: its screen-share keep-alive ends, liveness
   *  is re-checked now. */
  ownerLocked(origin: string): void;
  /** Hangs up every call and stops the timers (daemon shutdown). */
  close(): void;
};

type Session = {
  sess?: string;
  iceIn: number;
  iceOut: number;
  sdpIn: { offer: number; answer: number };
  sdpOut: { offer: number; answer: number };
  stateIn: number[];
  offerer: boolean;
  /** The signals pushed to the device for this session, kept for a repair (capped). */
  inbox: Extract<CallEvent, { type: "signal" }>[];
  repairs: number;
};
type ShareVerdict = "granted" | "busy" | "unreachable";
type Live = {
  call: Call;
  startedAt: number;
  owner?: { origin: string; token: string };
  /** A handoff in flight: the candidate device, and its timer. */
  handoff?: { origin: string; token: string; timer: unknown };
  /** Handoffs started (capped), and handoff frames each member sent us (capped). */
  handoffs: number;
  handoffIn: Map<string, number>;
  /** The owning device's last granted media state (carried to the next device). */
  lastMedia: MediaState;
  timer?: unknown;
  /** Liveness: the owning device's last call:state, and the timer that checks it. */
  lastBeat: number;
  beatTimer?: unknown;
  /** The owning device's last granted state had screen:true. */
  ownerScreen: boolean;
  sessions: Map<string, Session>;
  media: Record<string, MediaState>;
  stateOut: number[];
  /** Who holds the call's one screen-share slot ("" nobody), as the arbiter last said. */
  sharer: string;
  /** Members another member dropped (a failed fingerprint, its `left` notice): they no longer
   *  count for the share arbiter, so every remaining member computes the same one. */
  excluded: Set<string>;
  /** Our pending request to the arbiter for the slot. */
  shareWait?: { done(r: ShareVerdict): void; promise: Promise<ShareVerdict>; timer: unknown };
  /** For the call history (Calls page): when it first connected, and whether a screen was
   *  shared at any point. */
  connectedAt?: number;
  screenShared?: boolean;
};

const newSession = (offerer: boolean): Session => ({
  offerer,
  inbox: [],
  repairs: 0,
  iceIn: 0,
  iceOut: 0,
  sdpIn: { offer: 0, answer: 0 },
  sdpOut: { offer: 0, answer: 0 },
  stateIn: [],
});

/** Sliding-window rate check on a list of timestamps (mutated). */
function allow(times: number[], now: number, max: number, ms: number): boolean {
  while (times.length > 0 && now - (times[0] as number) >= ms) times.shift();
  if (times.length >= max) return false;
  times.push(now);
  return true;
}

const randomCallId = (): string => randomBytes(16).toString("base64url").slice(0, 22);

export function createCollabCalls(deps: CallsDeps): CollabCalls {
  const timers: Timers = deps.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  const verify = deps.verify ?? verifySsh;
  const newId = deps.randomId ?? randomCallId;
  const attached = new WeakSet<PeerLink>();
  const calls = new Map<string, Live>();
  const ended: string[] = [];
  const frameTimes = new Map<string, number[]>();
  const ringTimes = new Map<string, number[]>();
  const logged = new Map<string, number>();
  let closed = false;

  /** One line per reason per minute: a hostile contact must not flood the log. */
  function logOnce(reason: string, line: string): void {
    const now = deps.now();
    if (now - (logged.get(reason) ?? -Infinity) < 60_000) return;
    logged.set(reason, now);
    deps.log?.(line);
  }
  function logLimited(reason: string, login: string): void {
    logOnce(reason, `call: dropped a frame from @${login} (${reason})`);
  }

  function within(map: Map<string, number[]>, login: string, max: number, ms: number): boolean {
    const now = deps.now();
    const times = (map.get(login) ?? []).filter((t) => now - t < ms);
    if (times.length >= max) {
      map.set(login, times);
      return false;
    }
    times.push(now);
    map.set(login, times);
    return true;
  }

  function activeContact(login: string): Contact | undefined {
    return deps.store.contacts().find((c) => c.login === login && c.state === "active");
  }

  function view(live: Live): CallView {
    const c = live.call;
    return {
      call: c.id,
      kind: c.kind,
      direction: c.caller === c.self ? "out" : "in",
      self: c.self,
      caller: c.caller,
      members: [...c.members],
      status: { ...c.status },
      phase: c.phase,
      ...(live.owner ? { owner: live.owner.token, device: deviceKind(live.owner.origin) } : {}),
      ...(live.handoff ? { handoff: true as const } : {}),
      startedAt: live.startedAt,
      media: { ...live.media },
    };
  }

  function dnd(): boolean {
    return deps.store.callPref(DND_PREF) === "1";
  }

  function status(): CallStatus {
    return {
      dnd: dnd(),
      calls: [...calls.values()].map(view),
      history: deps.store.callHistory(CALL_HISTORY_MAX),
    };
  }

  async function sendTo(login: string, frame: CallFrame): Promise<void> {
    const contact = activeContact(login);
    if (!contact) return;
    try {
      const link = await deps.link(contact.mbox);
      attach(link);
      link.channel(CALL_LABEL).send(JSON.stringify(frame));
    } catch {
      // Offline or the link dropped: the ring times out, a hangup is implied by media failing.
    }
  }

  /** Notes, for the history, that the call connected and whether a screen is being shared. */
  function noteHistory(live: Live): void {
    if (live.call.phase === "connected" && live.connectedAt === undefined) {
      live.connectedAt = deps.now();
    }
    if (live.sharer !== "" || live.ownerScreen || Object.values(live.media).some((m) => m.screen)) {
      live.screenShared = true;
    }
  }

  function record(live: Live, reason: CallEndReason): void {
    noteHistory(live);
    const c = live.call;
    const incoming = c.caller !== c.self;
    const peer = incoming ? c.caller : (c.members.find((m) => m !== c.self) ?? c.caller);
    try {
      deps.store.putCallHistory({
        call: c.id,
        caller: c.caller,
        direction: incoming ? "in" : "out",
        peer,
        members: c.members.join(","),
        kind: c.kind,
        outcome: reason,
        startedAt: live.startedAt,
        endedAt: deps.now(),
        ...(live.connectedAt === undefined ? {} : { answeredAt: live.connectedAt }),
        ...(live.screenShared ? { screen: true as const } : {}),
      });
    } catch (e) {
      deps.log?.(`call: history write failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function forget(id: string): void {
    const live = calls.get(id);
    if (live?.timer !== undefined) timers.clearTimeout(live.timer);
    if (live?.beatTimer !== undefined) timers.clearTimeout(live.beatTimer);
    if (live?.handoff !== undefined) timers.clearTimeout(live.handoff.timer);
    live?.shareWait?.done("unreachable");
    calls.delete(id);
    ended.push(id);
    if (ended.length > ENDED_MAX) ended.shift();
  }

  function pushPair(
    live: Live,
    peer: string,
    session: Session,
    repair: boolean,
    token: string | undefined = live.owner?.token,
    handoff = false,
  ): void {
    if (token === undefined) return;
    const c = live.call;
    deps.push({
      type: "pair",
      call: c.id,
      owner: token,
      with: peer,
      offerer: session.offerer,
      ...(session.sess && session.offerer ? { sess: session.sess } : {}),
      iceServers: deps.iceServers(),
      peers: c.members.filter((m) => m !== c.self && c.status[m] === "joined").length,
      ...(repair ? { repair: true as const } : {}),
      ...(handoff ? { handoff: true as const } : {}),
    });
  }

  function pushSignal(session: Session, event: Extract<CallEvent, { type: "signal" }>): void {
    if (session.inbox.length < INBOX_MAX) session.inbox.push(event);
    deps.push(event);
  }

  /** Re-pushes the pairs a device missed (e.g. its bridge was down), then what it was sent since. */
  function repairPairs(live: Live, logins: readonly string[]): void {
    const c = live.call;
    for (const login of new Set(logins)) {
      const session = live.sessions.get(login);
      if (!session || c.status[login] !== "joined") continue;
      if (session.repairs >= REPAIRS_PER_SESSION_MAX) {
        logOnce("repair-limit", "call: refused a pair repair (limit)");
        continue;
      }
      session.repairs++;
      pushPair(live, login, session, true);
      for (const event of session.inbox) deps.push(event);
    }
  }

  /** Runs one state-machine step and carries out its effects. */
  function apply(live: Live, input: CallInput): void {
    const { call, effects } = stepCall(live.call, input);
    live.call = call;
    run(live, effects);
  }

  function run(live: Live, effects: CallEffect[]): void {
    const c = live.call;
    noteHistory(live);
    let changed = effects.length > 0;
    for (const e of effects) {
      switch (e.t) {
        case "send":
          for (const to of e.to) void sendTo(to, e.frame);
          break;
        case "pair": {
          const offerer = isOfferer(c.self, e.with);
          const session = newSession(offerer);
          if (offerer) session.sess = newId();
          live.sessions.set(e.with, session);
          pushPair(live, e.with, session, false);
          break;
        }
        case "unpair":
          live.sessions.delete(e.with);
          delete live.media[e.with];
          if (live.sharer === e.with) {
            live.sharer = "";
            if (c.phase !== "ended" && arbiter(c) === c.self) broadcastSharer(live);
          }
          if (live.owner) {
            deps.push({ type: "unpair", call: c.id, owner: live.owner.token, with: e.with });
          }
          break;
        case "ended":
          record(live, e.reason);
          forget(c.id);
          deps.push({ type: "update", call: view(live) });
          deps.push({ type: "ended", call: c.id, reason: e.reason });
          deps.push({ type: "history" });
          changed = false;
          break;
      }
    }
    if (changed && c.phase !== "ended") deps.push({ type: "update", call: view(live) });
  }

  function armTimer(live: Live): void {
    live.timer = timers.setTimeout(() => {
      live.timer = undefined;
      if (calls.get(live.call.id) === live) apply(live, { t: "timeout" });
    }, RING_TIMEOUT_MS);
  }

  /** Owner set: from now on the owning device must keep sending call:state. */
  function armLiveness(live: Live): void {
    live.lastBeat = deps.now();
    const check = (wait: number): void => {
      live.beatTimer = timers.setTimeout(() => {
        live.beatTimer = undefined;
        if (calls.get(live.call.id) !== live) return;
        const now = deps.now();
        // A ring has its own timeout; liveness counts from when the call connects.
        if (live.call.phase !== "connected") live.lastBeat = Math.max(live.lastBeat, now);
        const idle = now - live.lastBeat;
        if (idle >= CALL_LIVENESS_MS) {
          if (bridgeKeepsAlive(live, now)) return check(CALL_LIVENESS_MS);
          deps.log?.("call: the device holding the call went silent; ending it");
          apply(live, { t: "local-hangup" });
          return;
        }
        check(CALL_LIVENESS_MS - idle);
      }, wait);
    };
    if (live.beatTimer !== undefined) timers.clearTimeout(live.beatTimer);
    check(CALL_LIVENESS_MS);
  }

  /** A silent owner sharing its screen counts as alive while its bridge socket is up. */
  function bridgeKeepsAlive(live: Live, now: number): boolean {
    const origin = live.owner?.origin;
    if (origin === undefined || !live.ownerScreen) return false;
    if (now - live.lastBeat >= SCREEN_BRIDGE_MAX_MS) return false;
    return deps.ownerConnected?.(origin) === true;
  }

  /** The member whose daemon grants the screen-share slot: the creator while in the call,
   *  else the smallest joined login (every member computes the same). */
  function arbiter(c: Call): string | undefined {
    const excluded = calls.get(c.id)?.excluded;
    const eligible = (m: string): boolean => c.status[m] === "joined" && !excluded?.has(m);
    if (eligible(c.caller)) return c.caller;
    return c.members.filter(eligible).sort()[0];
  }

  function broadcastSharer(live: Live): void {
    const c = live.call;
    for (const m of c.members) {
      if (m === c.self || c.status[m] !== "joined") continue;
      void sendTo(m, { t: "sharer", call: c.id, login: live.sharer });
    }
  }

  /** Asks for the share slot: granted at once by our own daemon when we are the arbiter. */
  async function claimShare(live: Live): Promise<ShareVerdict> {
    const c = live.call;
    if (live.sharer === c.self) return "granted";
    if (live.sharer !== "" && c.status[live.sharer] === "joined") return "busy";
    const arb = arbiter(c);
    if (arb === undefined) return "busy";
    if (arb === c.self) {
      live.sharer = c.self;
      broadcastSharer(live);
      return "granted";
    }
    if (!live.shareWait) {
      let done: (r: ShareVerdict) => void = () => {};
      const promise = new Promise<ShareVerdict>((resolve) => {
        done = resolve;
      });
      const wait = {
        promise,
        timer: undefined as unknown,
        done(r: ShareVerdict) {
          if (live.shareWait !== wait) return;
          live.shareWait = undefined;
          timers.clearTimeout(wait.timer);
          done(r);
        },
      };
      wait.timer = timers.setTimeout(() => wait.done("unreachable"), SHARE_GRANT_TIMEOUT_MS);
      live.shareWait = wait;
      void sendTo(arb, { t: "share", call: c.id, on: true });
    }
    return live.shareWait.promise;
  }

  function releaseShare(live: Live): void {
    const c = live.call;
    if (live.sharer !== c.self) return;
    live.sharer = "";
    const arb = arbiter(c);
    if (arb === c.self) broadcastSharer(live);
    else if (arb !== undefined) void sendTo(arb, { t: "share", call: c.id, on: false });
  }

  /**
   * Fresh sessions with every joined member for the device holding `token` (a handoff, or its
   * rollback): each member is told with a `handoff` frame, resets its session with us and pushes
   * a new pair to its own device; ours goes to the device named by the token.
   */
  function repairLegs(live: Live, token: string): void {
    const c = live.call;
    for (const m of c.members) {
      if (m === c.self || c.status[m] !== "joined") continue;
      const offerer = isOfferer(c.self, m);
      const session = newSession(offerer);
      if (offerer) session.sess = newId();
      live.sessions.set(m, session);
      void sendTo(m, { t: "handoff", call: c.id });
      pushPair(live, m, session, false, token, true);
    }
  }

  /** The handoff did not complete: the new device is told, and the old one gets its legs back. */
  function failHandoff(live: Live): void {
    const h = live.handoff;
    if (h === undefined || calls.get(live.call.id) !== live) return;
    timers.clearTimeout(h.timer);
    live.handoff = undefined;
    deps.push({ type: "handoff-failed", call: live.call.id, owner: h.token });
    if (live.owner && live.call.phase === "connected") {
      repairLegs(live, live.owner.token);
      live.lastBeat = deps.now();
    }
    deps.push({ type: "update", call: view(live) });
  }

  function ownerDisconnected(origin: string): void {
    for (const live of [...calls.values()]) {
      if (live.handoff?.origin === origin) failHandoff(live);
    }
    for (const live of [...calls.values()]) {
      if (live.owner?.origin !== origin || live.call.phase !== "connected") continue;
      if (deps.now() - live.lastBeat < CALL_LIVENESS_MS) continue;
      if (bridgeKeepsAlive(live, deps.now())) continue;
      deps.log?.("call: the device holding the call went silent and offline; ending it");
      apply(live, { t: "local-hangup" });
    }
  }

  function liveCall(): Live | undefined {
    for (const l of calls.values()) if (l.call.phase !== "ended") return l;
    return undefined;
  }

  /** A ring that did not ring (busy, DND): recorded as missed without a live call. */
  function recordMissed(ring: RingFrame, self: string): void {
    const c = createIncomingCall(ring, self);
    if (!c) return;
    record(newLive(c), "missed");
    ended.push(ring.call);
    if (ended.length > ENDED_MAX) ended.shift();
    deps.push({ type: "history" });
    deps.missed?.(c.caller, c.kind);
  }

  function newLive(call: Call): Live {
    return {
      call,
      startedAt: deps.now(),
      lastBeat: deps.now(),
      ownerScreen: false,
      handoffs: 0,
      handoffIn: new Map(),
      lastMedia: { mic: true, cam: false, screen: false },
      sessions: new Map(),
      media: {},
      stateOut: [],
      sharer: "",
      excluded: new Set(),
    };
  }

  async function onRing(from: string, theirs: RingFrame, self: string): Promise<void> {
    if (theirs.from !== from) return logLimited("ring-from", from);
    // Only members who are our own contacts: we never show, pair with, or send to strangers.
    const ring: RingFrame = {
      ...theirs,
      members: theirs.members.filter((m) => m === self || m === from || activeContact(m)),
    };
    if (calls.has(ring.call) || ended.includes(ring.call)) return;
    if (!within(ringTimes, from, RING_RATE_MAX, RING_RATE_WINDOW_MS)) {
      return logLimited("ring-rate", from);
    }
    const call = createIncomingCall(ring, self);
    if (!call) return logLimited("ring-not-member", from);
    const current = liveCall();
    if (current) {
      const c = current.call;
      const glare =
        c.caller === c.self &&
        c.phase === "ringing" &&
        c.members.length === 2 &&
        c.members.includes(from) &&
        ring.members.length === 2;
      if (glare) {
        // Both sides keep the smaller id: theirs wins, ours ends quietly; else drop theirs.
        if (!glareKeepsIncoming(c.id, ring.call)) return;
        if (current.timer !== undefined) timers.clearTimeout(current.timer);
        current.call = { ...c, phase: "ended", endReason: "cancelled" };
        run(current, [{ t: "ended", reason: "cancelled" }]);
      } else {
        void sendTo(from, { t: "decline", call: ring.call, reason: "busy" });
        recordMissed(ring, self);
        return;
      }
    }
    if (dnd()) {
      void sendTo(from, { t: "decline", call: ring.call, reason: "unavailable" });
      recordMissed(ring, self);
      return;
    }
    const live = newLive(call);
    calls.set(call.id, live);
    armTimer(live);
    deps.push({ type: "update", call: view(live) });
    deps.notify(`@${from} is calling`, { call: call.id, video: call.kind === "video" });
  }

  function verified(
    from: string,
    self: string,
    f: Extract<CallFrame, { t: "offer" | "answer" }>,
  ): boolean {
    const key = deps.store.contactKey(from);
    if (key === undefined) return false;
    const input = fingerprintSigningInput({
      t: f.t,
      call: f.call,
      sess: f.sess,
      dtls: f.dtls,
      from,
      to: self,
    });
    if (!verify(key, input, f.sig)) return false;
    const fps = sdpFingerprints(f.sdp);
    return fps !== undefined && fps.length > 0 && fps.every((fp) => fp === f.dtls);
  }

  async function onFrame(from: string, frame: CallFrame): Promise<void> {
    const me = await deps.identity();
    if (!me || closed) return;
    if (!activeContact(from)) return;
    if (frame.t === "ring") return onRing(from, frame, me.login);
    const live = calls.get(frame.call);
    if (!live?.call.members.includes(from)) return;
    switch (frame.t) {
      case "accept":
        return apply(live, { t: "remote-accept", from });
      case "decline":
        return apply(live, { t: "remote-decline", from, reason: frame.reason });
      case "hangup":
        return apply(live, { t: "remote-hangup", from });
      case "offer":
      case "answer": {
        const session = live.sessions.get(from);
        if (!session || !live.owner) return logLimited("sdp-unpaired", from);
        if (session.sess !== undefined && session.sess !== frame.sess) {
          return logLimited("sdp-session", from);
        }
        if (session.sdpIn[frame.t] >= SDP_PER_SESSION_MAX) return logLimited("sdp-limit", from);
        session.sdpIn[frame.t]++;
        if (!verified(from, me.login, frame)) {
          logLimited("fingerprint", from);
          const c = live.call;
          const others = c.members.filter((m) => m !== c.self && c.status[m] === "joined");
          if (others.length > 1) {
            // A group: only that member is dropped; the rest of the call goes on. The others
            // hear it too, so they all leave it out of the share-arbiter choice as we do.
            void sendTo(from, { t: "hangup", call: c.id });
            for (const m of others) {
              if (m !== from) void sendTo(m, { t: "left", call: c.id, login: from });
            }
            return apply(live, { t: "remote-hangup", from });
          }
          // A forged or swapped fingerprint in a 1:1 ends it as failed (it tells the peer).
          return apply(live, { t: "peer-failed", from });
        }
        session.sess = frame.sess;
        pushSignal(session, {
          type: "signal",
          call: live.call.id,
          owner: live.owner.token,
          sess: frame.sess,
          from,
          signal: { type: frame.t, sdp: frame.sdp },
        });
        return;
      }
      case "ice": {
        const session = live.sessions.get(from);
        if (!session || !live.owner || session.sess !== frame.sess) {
          return logLimited("ice-session", from);
        }
        if (session.iceIn >= MAX_ICE_PER_SESSION) return logLimited("ice-limit", from);
        session.iceIn++;
        pushSignal(session, {
          type: "signal",
          call: live.call.id,
          owner: live.owner.token,
          sess: frame.sess,
          from,
          signal: { type: "ice", candidate: frame.candidate },
        });
        return;
      }
      case "state": {
        const c = live.call;
        if (c.status[from] !== "joined" || c.status[c.self] !== "joined") return;
        const session = live.sessions.get(from);
        if (!session) return;
        if (!allow(session.stateIn, deps.now(), STATE_RATE_MAX, STATE_RATE_WINDOW_MS)) {
          return logLimited("state-rate", from);
        }
        live.media[from] = { mic: frame.mic, cam: frame.cam, screen: frame.screen };
        noteHistory(live);
        deps.push({ type: "update", call: view(live) });
        return;
      }
      case "share": {
        const c = live.call;
        if (arbiter(c) !== c.self || c.status[from] !== "joined") {
          return logLimited("share-not-arbiter", from);
        }
        if (frame.on) {
          if (live.sharer === "" || c.status[live.sharer] !== "joined") live.sharer = from;
        } else if (live.sharer === from) {
          live.sharer = "";
        }
        // Always answer, so the asker learns the verdict either way.
        broadcastSharer(live);
        return;
      }
      case "sharer": {
        const c = live.call;
        if (arbiter(c) !== from) return logLimited("sharer-not-arbiter", from);
        if (frame.login !== "" && c.status[frame.login] !== "joined") {
          return logLimited("sharer-member", from);
        }
        live.sharer = frame.login;
        // Someone else holds the slot now: our device's screen no longer keeps the call alive.
        if (frame.login !== c.self) live.ownerScreen = false;
        live.shareWait?.done(frame.login === c.self ? "granted" : "busy");
        return;
      }
      case "handoff": {
        // One of that member's own devices is taking the call over: a fresh session, no ring.
        // The frame came over that member's authenticated link, so it is the same identity;
        // the new leg's offer/answer is still checked against their signed fingerprint.
        const c = live.call;
        if (c.status[from] !== "joined" || c.status[c.self] !== "joined" || !live.owner) {
          return logLimited("handoff-state", from);
        }
        const n = (live.handoffIn.get(from) ?? 0) + 1;
        if (n > HANDOFF_PER_MEMBER_MAX) return logLimited("handoff-limit", from);
        live.handoffIn.set(from, n);
        const offerer = isOfferer(c.self, from);
        const session = newSession(offerer);
        if (offerer) session.sess = newId();
        live.sessions.set(from, session);
        pushPair(live, from, session, false, undefined, true);
        return;
      }
      case "left": {
        const c = live.call;
        // Advisory only: it changes no one's status or media, just the arbiter choice.
        // About us: that member dropped us and told us so with a hangup already.
        if (frame.login === c.self) return;
        if (c.status[from] !== "joined" || frame.login === from) {
          return logLimited("left-member", from);
        }
        if (!c.members.includes(frame.login)) return logLimited("left-member", from);
        const before = arbiter(c);
        live.excluded.add(frame.login);
        const freed = live.sharer === frame.login;
        if (freed) live.sharer = "";
        const after = arbiter(c);
        if (after === c.self && (before !== after || freed)) broadcastSharer(live);
        return;
      }
    }
  }

  function attach(link: PeerLink): void {
    if (attached.has(link) || link.remote.stranger) return;
    attached.add(link);
    const from = link.remote.login.toLowerCase();
    link.channel(CALL_LABEL).onMessage((text) => {
      if (closed) return;
      if (!activeContact(from)) return;
      if (!within(frameTimes, from, CALL_RATE_MAX, CALL_RATE_WINDOW_MS)) {
        return logLimited("rate", from);
      }
      const frame = parseCallFrame(text);
      if (!frame) return logLimited("malformed", from);
      void onFrame(from, frame).catch((e: unknown) => {
        deps.log?.(`call: ${e instanceof Error ? e.message : String(e)}`);
      });
    });
  }

  function owned(origin: string, id: string, allowPending = false): Live | CallError {
    if (!isCallId(id)) return "unknown-call";
    const live = calls.get(id);
    if (!live) return "unknown-call";
    if (live.owner?.origin !== origin && !(allowPending && live.handoff?.origin === origin)) {
      return "not-owner";
    }
    return live;
  }

  return {
    attach,

    async start(origin, req) {
      const me = await deps.identity();
      if (!me) return { ok: false, error: "not-signed-in" };
      const others = req.logins.filter((l) => l !== me.login);
      if (others.length === 0 || others.some((l) => !activeContact(l))) {
        return { ok: false, error: "not-a-contact" };
      }
      if (liveCall()) return { ok: false, error: "busy" };
      const id = newId();
      const { call, effects } = createOutgoingCall({ id, self: me.login, kind: req.kind, others });
      const token = newId();
      const live = newLive(call);
      live.owner = { origin, token };
      calls.set(id, live);
      armTimer(live);
      armLiveness(live);
      run(live, effects);
      return { ok: true, call: id, owner: token };
    },

    async accept(origin, id) {
      if (!isCallId(id)) return { ok: false, error: "unknown-call" };
      const live = calls.get(id);
      if (!live) return { ok: false, error: "unknown-call" };
      const c = live.call;
      if (c.caller === c.self || c.phase !== "ringing") return { ok: false, error: "bad-state" };
      if (live.timer !== undefined) timers.clearTimeout(live.timer);
      live.timer = undefined;
      const token = newId();
      live.owner = { origin, token };
      armLiveness(live);
      apply(live, { t: "local-accept" });
      return { ok: true, call: id, owner: token };
    },

    async decline(_origin, id) {
      // Any of the owner's devices may decline a ringing call.
      const live = isCallId(id) ? calls.get(id) : undefined;
      if (!live) return { ok: false, error: "unknown-call" };
      if (live.call.caller === live.call.self || live.call.phase !== "ringing") {
        return { ok: false, error: "bad-state" };
      }
      apply(live, { t: "local-decline" });
      return { ok: true };
    },

    async hangup(_origin, id) {
      // Any of the owner's devices may hang up (a crashed window must not strand a call).
      const live = isCallId(id) ? calls.get(id) : undefined;
      if (!live) return { ok: false, error: "unknown-call" };
      apply(live, { t: "local-hangup" });
      return { ok: true };
    },

    async signal(origin, id, sess, signal) {
      const live = owned(origin, id, true);
      if (typeof live === "string") return { ok: false, error: live };
      const me = await deps.identity();
      if (!me) return { ok: false, error: "not-signed-in" };
      // During a handoff the peers closed the old device's legs on purpose: its "failed" reports
      // are not news (a failed rollback is the new device's to report).
      if (signal.type === "state" && live.handoff !== undefined && origin === live.owner?.origin) {
        return { ok: true };
      }
      const peer = [...live.sessions].find(([, s]) => s.sess === sess && isCallId(sess))?.[0];
      if (peer === undefined) return { ok: false, error: "unknown-session" };
      const session = live.sessions.get(peer) as Session;
      if (signal.type === "state") {
        // This device's connection to `peer` is gone: that peer leaves the call (a 1:1 ends).
        deps.log?.(`call: the connection to @${peer} ${signal.state}; dropping them from the call`);
        void sendTo(peer, { t: "hangup", call: id });
        apply(live, { t: "remote-hangup", from: peer });
        return { ok: true };
      }
      if (signal.type === "ice") {
        if (session.iceOut >= MAX_ICE_PER_SESSION) return { ok: false, error: "ice-limit" };
        session.iceOut++;
        void sendTo(peer, { t: "ice", call: id, sess, candidate: signal.candidate });
        return { ok: true };
      }
      if (session.sdpOut[signal.type] >= SDP_PER_SESSION_MAX) {
        logOnce("sdp-out", `call: dropped an extra ${signal.type} for @${peer} (limit)`);
        return { ok: false, error: "rate-limited" };
      }
      const dtls = sdpDtls(signal.sdp);
      if (dtls === undefined) return { ok: false, error: "bad-sdp" };
      session.sdpOut[signal.type]++;
      const sig = me.sign(
        fingerprintSigningInput({ t: signal.type, call: id, sess, dtls, from: me.login, to: peer }),
      );
      void sendTo(peer, { t: signal.type, call: id, sess, sdp: signal.sdp, dtls, sig });
      return { ok: true };
    },

    async state(origin, id, media, repair) {
      const live = owned(origin, id, true);
      if (typeof live === "string") return { ok: false, error: live };
      // Every call:state is the owning device's heartbeat, even one over the rate.
      if (origin === live.owner?.origin) live.lastBeat = deps.now();
      if (!allow(live.stateOut, deps.now(), STATE_RATE_MAX, STATE_RATE_WINDOW_MS)) {
        logOnce("state-out", "call: dropped a media-state update from this device (rate)");
        return { ok: false, error: "rate-limited" };
      }
      if (repair !== undefined) repairPairs(live, repair);
      // One screen share per call, granted by the arbiter so two can't claim it at once.
      if (media.screen) {
        const verdict = await claimShare(live);
        if (calls.get(id) !== live) return { ok: false, error: "unknown-call" };
        if (verdict === "busy") return { ok: false, error: "screen-busy" };
        if (verdict === "unreachable") return { ok: false, error: "share-unreachable" };
        live.ownerScreen = true;
      } else {
        live.ownerScreen = false;
        releaseShare(live);
      }
      live.lastMedia = { mic: media.mic, cam: media.cam, screen: media.screen };
      const c = live.call;
      for (const m of c.members) {
        if (m === c.self || c.status[m] !== "joined") continue;
        void sendTo(m, { t: "state", call: id, ...media });
      }
      return { ok: true };
    },

    async handoff(origin, id) {
      const live = isCallId(id) ? calls.get(id) : undefined;
      if (!live) return { ok: false, error: "unknown-call" };
      const refused = authorizeHandoff({
        connected: live.call.phase === "connected",
        ...(live.owner ? { owner: { origin: live.owner.origin } } : {}),
        pending: live.handoff !== undefined,
        started: live.handoffs,
        origin,
        deviceConnected: deps.ownerConnected?.(origin) === true,
      });
      if (refused !== undefined) return { ok: false, error: refused };
      live.handoffs++;
      const token = newId();
      live.handoff = {
        origin,
        token,
        timer: timers.setTimeout(() => failHandoff(live), HANDOFF_TIMEOUT_MS),
      };
      repairLegs(live, token);
      deps.push({ type: "update", call: view(live) });
      // The screen share does not move; mic and camera are carried by the new device opening them.
      return {
        ok: true,
        call: id,
        owner: token,
        kind: live.call.kind,
        media: { ...live.lastMedia, screen: false },
      };
    },

    async handoffDone(origin, id, ok) {
      const live = isCallId(id) ? calls.get(id) : undefined;
      if (!live) return { ok: false, error: "unknown-call" };
      const h = live.handoff;
      if (h === undefined || h.origin !== origin) return { ok: false, error: "bad-state" };
      if (!ok) {
        failHandoff(live);
        return { ok: true };
      }
      timers.clearTimeout(h.timer);
      live.handoff = undefined;
      const old = live.owner as { origin: string; token: string };
      live.owner = { origin: h.origin, token: h.token };
      live.ownerScreen = false;
      live.lastMedia = { ...live.lastMedia, screen: false };
      releaseShare(live);
      live.lastBeat = deps.now();
      armLiveness(live);
      deps.push({ type: "moved", call: id, owner: old.token, to: deviceKind(h.origin) });
      deps.push({ type: "update", call: view(live) });
      return { ok: true };
    },

    async moveRequest(origin, id) {
      const live = owned(origin, id);
      if (typeof live === "string") return { ok: false, error: live };
      if (live.call.phase !== "connected") return { ok: false, error: "bad-state" };
      const to: DeviceKind = deviceKind(origin) === "desktop" ? "phone" : "desktop";
      deps.push({ type: "move-request", call: id, to });
      // The phone is told by a push (text only: no names), the laptop by the event above.
      if (to === "phone") deps.notify("Your call is on your laptop. Tap to join here.");
      return { ok: true };
    },

    status,

    setDnd(on) {
      deps.store.setCallPref(DND_PREF, on ? "1" : "0");
      return status();
    },

    reconcile() {
      for (const live of [...calls.values()]) {
        const c = live.call;
        for (const m of c.members) {
          if (m === c.self || activeContact(m)) continue;
          if (c.status[m] !== "joined" && c.status[m] !== "ringing") continue;
          if (calls.get(c.id) === live) apply(live, { t: "remote-hangup", from: m });
        }
      }
    },

    ownerDisconnected,

    ownerLocked(origin) {
      for (const live of calls.values()) {
        if (live.owner?.origin === origin) live.ownerScreen = false;
      }
      ownerDisconnected(origin);
    },

    close() {
      // Each call ends the normal way, so devices hear `ended` and history is recorded.
      for (const live of [...calls.values()]) {
        if (calls.get(live.call.id) === live) apply(live, { t: "local-hangup" });
      }
      closed = true;
    },
  };
}
