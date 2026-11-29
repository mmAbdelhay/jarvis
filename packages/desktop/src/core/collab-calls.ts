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
  type Call,
  type CallEffect,
  type CallEndReason,
  type CallFrame,
  type CallInput,
  type CallKind,
  type Contact,
  createIncomingCall,
  createOutgoingCall,
  type DeviceSignal,
  fingerprintSigningInput,
  glareKeepsIncoming,
  isCallId,
  isOfferer,
  MAX_ICE_PER_SESSION,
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
  | { type: "history" };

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
  | "screen-busy";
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
  /** Desktop notification plus phone push; the text is "@login is calling", never more. */
  notify(body: string): void;
  now(): number;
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
  state(origin: string, call: string, media: MediaState): Promise<CallOk>;
  status(): CallStatus;
  setDnd(on: boolean): CallStatus;
  /** Hangs up every call and stops the timers (daemon shutdown). */
  close(): void;
};

type Session = { sess?: string; iceIn: number; iceOut: number };
type Live = {
  call: Call;
  startedAt: number;
  owner?: { origin: string; token: string };
  timer?: unknown;
  sessions: Map<string, Session>;
  media: Record<string, MediaState>;
};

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
  function logLimited(reason: string, login: string): void {
    const now = deps.now();
    if (now - (logged.get(reason) ?? -Infinity) < 60_000) return;
    logged.set(reason, now);
    deps.log?.(`call: dropped a frame from @${login} (${reason})`);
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
      ...(live.owner ? { owner: live.owner.token } : {}),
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
      history: deps.store.callHistory(50),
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

  function record(live: Live, reason: CallEndReason): void {
    const c = live.call;
    const incoming = c.caller !== c.self;
    const peer = incoming ? c.caller : (c.members.find((m) => m !== c.self) ?? c.caller);
    try {
      deps.store.putCallHistory({
        call: c.id,
        direction: incoming ? "in" : "out",
        peer,
        members: c.members.join(","),
        kind: c.kind,
        outcome: reason,
        startedAt: live.startedAt,
        endedAt: deps.now(),
      });
    } catch (e) {
      deps.log?.(`call: history write failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function forget(id: string): void {
    const live = calls.get(id);
    if (live?.timer !== undefined) timers.clearTimeout(live.timer);
    calls.delete(id);
    ended.push(id);
    if (ended.length > ENDED_MAX) ended.shift();
  }

  /** Runs one state-machine step and carries out its effects. */
  function apply(live: Live, input: CallInput): void {
    const { call, effects } = stepCall(live.call, input);
    live.call = call;
    run(live, effects);
  }

  function run(live: Live, effects: CallEffect[]): void {
    const c = live.call;
    let changed = effects.length > 0;
    for (const e of effects) {
      switch (e.t) {
        case "send":
          for (const to of e.to) void sendTo(to, e.frame);
          break;
        case "pair": {
          const offerer = isOfferer(c.self, e.with);
          const session: Session = { iceIn: 0, iceOut: 0 };
          if (offerer) session.sess = newId();
          live.sessions.set(e.with, session);
          if (live.owner) {
            deps.push({
              type: "pair",
              call: c.id,
              owner: live.owner.token,
              with: e.with,
              offerer,
              ...(session.sess ? { sess: session.sess } : {}),
              iceServers: deps.iceServers(),
              peers: c.members.filter((m) => m !== c.self && c.status[m] === "joined").length,
            });
          }
          break;
        }
        case "unpair":
          live.sessions.delete(e.with);
          delete live.media[e.with];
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

  function liveCall(): Live | undefined {
    for (const l of calls.values()) if (l.call.phase !== "ended") return l;
    return undefined;
  }

  /** A ring that did not ring (busy, DND): recorded as missed without a live call. */
  function recordMissed(ring: RingFrame, self: string): void {
    const c = createIncomingCall(ring, self);
    if (!c) return;
    record({ call: c, startedAt: deps.now(), sessions: new Map(), media: {} }, "missed");
    ended.push(ring.call);
    if (ended.length > ENDED_MAX) ended.shift();
    deps.push({ type: "history" });
  }

  async function onRing(from: string, ring: RingFrame, self: string): Promise<void> {
    if (ring.from !== from) return logLimited("ring-from", from);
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
    const live: Live = { call, startedAt: deps.now(), sessions: new Map(), media: {} };
    calls.set(call.id, live);
    armTimer(live);
    deps.push({ type: "update", call: view(live) });
    const who = activeContact(from)?.displayLogin ?? from;
    deps.notify(`@${who} is calling`);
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
        if (!verified(from, me.login, frame)) {
          // A forged or swapped fingerprint: drop it and end this peer's session cleanly.
          logLimited("fingerprint", from);
          void sendTo(from, { t: "hangup", call: live.call.id });
          return apply(live, { t: "peer-failed", from });
        }
        session.sess = frame.sess;
        deps.push({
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
        deps.push({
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
        live.media[from] = { mic: frame.mic, cam: frame.cam, screen: frame.screen };
        deps.push({ type: "update", call: view(live) });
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

  function owned(origin: string, id: string): Live | CallError {
    if (!isCallId(id)) return "unknown-call";
    const live = calls.get(id);
    if (!live) return "unknown-call";
    if (live.owner?.origin !== origin) return "not-owner";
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
      const live: Live = {
        call,
        startedAt: deps.now(),
        owner: { origin, token },
        sessions: new Map(),
        media: {},
      };
      calls.set(id, live);
      armTimer(live);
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
      const live = owned(origin, id);
      if (typeof live === "string") return { ok: false, error: live };
      const me = await deps.identity();
      if (!me) return { ok: false, error: "not-signed-in" };
      const peer = [...live.sessions].find(([, s]) => s.sess === sess && isCallId(sess))?.[0];
      if (peer === undefined) return { ok: false, error: "unknown-session" };
      const session = live.sessions.get(peer) as Session;
      if (signal.type === "ice") {
        if (session.iceOut >= MAX_ICE_PER_SESSION) return { ok: false, error: "ice-limit" };
        session.iceOut++;
        void sendTo(peer, { t: "ice", call: id, sess, candidate: signal.candidate });
        return { ok: true };
      }
      const dtls = sdpDtls(signal.sdp);
      if (dtls === undefined) return { ok: false, error: "bad-sdp" };
      const sig = me.sign(
        fingerprintSigningInput({ t: signal.type, call: id, sess, dtls, from: me.login, to: peer }),
      );
      void sendTo(peer, { t: signal.type, call: id, sess, sdp: signal.sdp, dtls, sig });
      return { ok: true };
    },

    async state(origin, id, media) {
      const live = owned(origin, id);
      if (typeof live === "string") return { ok: false, error: live };
      // One screen share per call.
      if (media.screen && Object.values(live.media).some((m) => m.screen)) {
        return { ok: false, error: "screen-busy" };
      }
      const c = live.call;
      for (const m of c.members) {
        if (m === c.self || c.status[m] !== "joined") continue;
        void sendTo(m, { t: "state", call: id, ...media });
      }
      return { ok: true };
    },

    status,

    setDnd(on) {
      deps.store.setCallPref(DND_PREF, on ? "1" : "0");
      return status();
    },

    close() {
      closed = true;
      for (const live of [...calls.values()]) {
        const c = live.call;
        for (const m of c.members) {
          if (m !== c.self) void sendTo(m, { t: "hangup", call: c.id });
        }
        forget(c.id);
      }
    },
  };
}
