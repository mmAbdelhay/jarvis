// Collab B2: call signaling. Pure: the frame validators for the PeerLink `call` label and for
// what a device sends its own laptop, and the per-call state machine the daemon relay drives.
// Media never touches this code; it only decides who rings, who joined and who pairs with whom.

export type CallKind = "audio" | "video";
export type DeclineReason = "declined" | "busy" | "unavailable";

export const CALL_ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const MAX_CALL_MEMBERS = 4;
export const MAX_SDP_BYTES = 64 * 1024;
export const MAX_ICE_BYTES = 2 * 1024;
export const MAX_ICE_PER_SESSION = 64;
export const RING_TIMEOUT_MS = 45_000;
/** A whole `call` frame: the largest (an offer) is a 64 KiB SDP plus a few hundred bytes. */
export const MAX_CALL_FRAME_BYTES = MAX_SDP_BYTES + 4 * 1024;

const LOGIN_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
const DTLS_RE = /^sha-(?:1|224|256|384|512) [0-9a-f]{2}(?::[0-9a-f]{2}){15,63}$/;
// Ed25519: 64 bytes, unpadded base64url.
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const FP_LINE = /^a=fingerprint:(\S+) ([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2})*)$/i;
const MAX_MID = 64;
const MAX_UFRAG = 256;

export type IceCandidate = {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment?: string | null;
};

export type RingFrame = {
  t: "ring";
  call: string;
  from: string;
  kind: CallKind;
  members: string[];
};
export type AcceptFrame = { t: "accept"; call: string };
export type DeclineFrame = { t: "decline"; call: string; reason: DeclineReason };
export type SdpFrame = {
  t: "offer" | "answer";
  call: string;
  sess: string;
  sdp: string;
  dtls: string;
  sig: string;
};
export type IceFrame = { t: "ice"; call: string; sess: string; candidate: IceCandidate };
export type HangupFrame = { t: "hangup"; call: string };
export type StateFrame = { t: "state"; call: string; mic: boolean; cam: boolean; screen: boolean };
/** Asks the call's share arbiter (its creator) for the screen-share slot, or releases it. */
export type ShareFrame = { t: "share"; call: string; on: boolean };
/** The arbiter's word on who shares now; "" when nobody does. */
export type SharerFrame = { t: "sharer"; call: string; login: string };
/** A member dropped `login` from its side of a group call (a failed fingerprint): advisory,
 *  so the others leave it out of the share-arbiter choice too. */
export type LeftFrame = { t: "left"; call: string; login: string };
/** Beta 2: one of the sender's own devices is taking the call over (see call-handoff.ts): the
 *  receiver starts a fresh session with that member (a replacement leg, no ring). */
export type HandoffFrame = { t: "handoff"; call: string };
export type CallFrame =
  | HandoffFrame
  | RingFrame
  | AcceptFrame
  | DeclineFrame
  | SdpFrame
  | IceFrame
  | HangupFrame
  | StateFrame
  | ShareFrame
  | SharerFrame
  | LeftFrame;

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;
const isLogin = (v: unknown): v is string => typeof v === "string" && LOGIN_RE.test(v);
export const isCallId = (v: unknown): v is string => typeof v === "string" && CALL_ID_RE.test(v);

function exactKeys(o: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(o, k));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Lowercased, unique, valid logins; at most MAX_CALL_MEMBERS. Undefined otherwise. */
function memberList(v: unknown, min: number, max: number): string[] | undefined {
  if (!Array.isArray(v) || v.length < min || v.length > max) return undefined;
  const out: string[] = [];
  for (const m of v) {
    if (typeof m !== "string") return undefined;
    const login = m.toLowerCase();
    if (!isLogin(login) || out.includes(login)) return undefined;
    out.push(login);
  }
  return out;
}

/** call:state `repair`: the (other) members a device asks its pairs re-pushed for. */
export function parseRepairList(v: unknown): string[] | undefined {
  return memberList(v, 1, MAX_CALL_MEMBERS - 1);
}

/** An SDP of the right size that looks like one ("v=0" first). */
export function isSdp(v: unknown): v is string {
  return typeof v === "string" && v.startsWith("v=0") && utf8Bytes(v) <= MAX_SDP_BYTES;
}

/** A candidate as RTCIceCandidate.toJSON() gives it, capped at MAX_ICE_BYTES. */
export function parseIceCandidate(v: unknown): IceCandidate | undefined {
  if (!isRecord(v)) return undefined;
  const keys = Object.keys(v);
  const allowed = ["candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"];
  if (keys.some((k) => !allowed.includes(k))) return undefined;
  const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = v;
  if (typeof candidate !== "string") return undefined;
  if (sdpMid !== null && (typeof sdpMid !== "string" || sdpMid.length > MAX_MID)) return undefined;
  if (
    sdpMLineIndex !== null &&
    (typeof sdpMLineIndex !== "number" ||
      !Number.isInteger(sdpMLineIndex) ||
      sdpMLineIndex < 0 ||
      sdpMLineIndex > 255)
  ) {
    return undefined;
  }
  if (
    usernameFragment !== undefined &&
    usernameFragment !== null &&
    (typeof usernameFragment !== "string" || usernameFragment.length > MAX_UFRAG)
  ) {
    return undefined;
  }
  const out: IceCandidate = { candidate, sdpMid, sdpMLineIndex };
  if (usernameFragment !== undefined) out.usernameFragment = usernameFragment;
  if (utf8Bytes(JSON.stringify(out)) > MAX_ICE_BYTES) return undefined;
  return out;
}

/** Parses one frame from a contact's `call` label. Anything off-shape is undefined. */
export function parseCallFrame(text: string): CallFrame | undefined {
  if (typeof text !== "string" || text.length > MAX_CALL_FRAME_BYTES) return undefined;
  if (utf8Bytes(text) > MAX_CALL_FRAME_BYTES) return undefined;
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(o) || !isCallId(o.call)) return undefined;
  const call = o.call;
  switch (o.t) {
    case "ring": {
      if (!exactKeys(o, ["t", "call", "from", "kind", "members"])) return undefined;
      if (typeof o.from !== "string") return undefined;
      const from = o.from.toLowerCase();
      if (!isLogin(from) || (o.kind !== "audio" && o.kind !== "video")) return undefined;
      const members = memberList(o.members, 2, MAX_CALL_MEMBERS);
      if (!members?.includes(from)) return undefined;
      return { t: "ring", call, from, kind: o.kind, members };
    }
    case "accept":
    case "hangup":
    case "handoff":
      if (!exactKeys(o, ["t", "call"])) return undefined;
      return { t: o.t, call };
    case "decline":
      if (!exactKeys(o, ["t", "call", "reason"])) return undefined;
      if (o.reason !== "declined" && o.reason !== "busy" && o.reason !== "unavailable") {
        return undefined;
      }
      return { t: "decline", call, reason: o.reason };
    case "offer":
    case "answer": {
      if (!exactKeys(o, ["t", "call", "sess", "sdp", "dtls", "sig"])) return undefined;
      if (!isCallId(o.sess) || !isSdp(o.sdp)) return undefined;
      if (typeof o.dtls !== "string" || !DTLS_RE.test(o.dtls)) return undefined;
      if (typeof o.sig !== "string" || !SIG_RE.test(o.sig)) return undefined;
      return { t: o.t, call, sess: o.sess, sdp: o.sdp, dtls: o.dtls, sig: o.sig };
    }
    case "ice": {
      if (!exactKeys(o, ["t", "call", "sess", "candidate"]) || !isCallId(o.sess)) return undefined;
      const candidate = parseIceCandidate(o.candidate);
      return candidate ? { t: "ice", call, sess: o.sess, candidate } : undefined;
    }
    case "state":
      if (!exactKeys(o, ["t", "call", "mic", "cam", "screen"])) return undefined;
      if (typeof o.mic !== "boolean" || typeof o.cam !== "boolean") return undefined;
      if (typeof o.screen !== "boolean") return undefined;
      return { t: "state", call, mic: o.mic, cam: o.cam, screen: o.screen };
    case "share":
      if (!exactKeys(o, ["t", "call", "on"]) || typeof o.on !== "boolean") return undefined;
      return { t: "share", call, on: o.on };
    case "sharer": {
      if (!exactKeys(o, ["t", "call", "login"]) || typeof o.login !== "string") return undefined;
      const login = o.login.toLowerCase();
      if (login !== "" && !isLogin(login)) return undefined;
      return { t: "sharer", call, login };
    }
    case "left": {
      if (!exactKeys(o, ["t", "call", "login"]) || typeof o.login !== "string") return undefined;
      const login = o.login.toLowerCase();
      if (!isLogin(login)) return undefined;
      return { t: "left", call, login };
    }
    default:
      return undefined;
  }
}

/** Normalised "alg hex" (lowercase) of every a=fingerprint line; undefined if any is malformed. */
export function sdpFingerprints(sdp: string): string[] | undefined {
  const out: string[] = [];
  for (const line of sdp.split("\n")) {
    const t = line.replace(/\r$/, "");
    if (!t.toLowerCase().startsWith("a=fingerprint:")) continue;
    const m = FP_LINE.exec(t);
    if (!m) return undefined;
    out.push(`${m[1]} ${m[2]}`.toLowerCase());
  }
  return out;
}

/** The one DTLS fingerprint an SDP carries (every line equal), or undefined. */
export function sdpDtls(sdp: string): string | undefined {
  const fps = sdpFingerprints(sdp);
  if (!fps || fps.length === 0 || fps.some((f) => f !== fps[0])) return undefined;
  const fp = fps[0] as string;
  return DTLS_RE.test(fp) ? fp : undefined;
}

/** What the sending daemon signs: binds the fingerprint to this call, session, direction. */
export function fingerprintSigningInput(b: {
  t: "offer" | "answer";
  call: string;
  sess: string;
  dtls: string;
  from: string;
  to: string;
}): string {
  return `jarvis-call-v1|${b.t}|${b.call}|${b.sess}|${b.dtls}|${b.from}|${b.to}`;
}

// ---- what a device asks its own laptop --------------------------------------

export type DeviceSignal =
  | { type: "offer" | "answer"; sdp: string }
  | { type: "ice"; candidate: IceCandidate }
  /** The device's peer connection for this session failed or closed (never relayed). */
  | { type: "state"; state: "failed" | "closed" };

export type StartRequest = { logins: string[]; kind: CallKind };
export type MediaState = { mic: boolean; cam: boolean; screen: boolean };

/** `call:start`'s argument: 1..3 other logins and a kind. */
export function parseStartRequest(v: unknown): StartRequest | undefined {
  if (!isRecord(v) || !exactKeys(v, ["logins", "kind"])) return undefined;
  if (v.kind !== "audio" && v.kind !== "video") return undefined;
  const logins = memberList(v.logins, 1, MAX_CALL_MEMBERS - 1);
  return logins ? { logins, kind: v.kind } : undefined;
}

/** `call:signal`'s payload. */
export function parseDeviceSignal(v: unknown): DeviceSignal | undefined {
  if (!isRecord(v)) return undefined;
  if (v.type === "offer" || v.type === "answer") {
    if (!exactKeys(v, ["type", "sdp"]) || !isSdp(v.sdp)) return undefined;
    return { type: v.type, sdp: v.sdp };
  }
  if (v.type === "ice") {
    if (!exactKeys(v, ["type", "candidate"])) return undefined;
    const candidate = parseIceCandidate(v.candidate);
    return candidate ? { type: "ice", candidate } : undefined;
  }
  if (v.type === "state") {
    if (!exactKeys(v, ["type", "state"])) return undefined;
    if (v.state !== "failed" && v.state !== "closed") return undefined;
    return { type: "state", state: v.state };
  }
  return undefined;
}

export function parseMediaState(v: unknown): MediaState | undefined {
  if (!isRecord(v) || !exactKeys(v, ["mic", "cam", "screen"])) return undefined;
  const { mic, cam, screen } = v;
  if (typeof mic !== "boolean" || typeof cam !== "boolean" || typeof screen !== "boolean") {
    return undefined;
  }
  return { mic, cam, screen };
}

// ---- the per-call state machine ---------------------------------------------

export type CallPhase = "ringing" | "connected" | "ended";
export type MemberStatus = "ringing" | "joined" | "declined" | "left" | "missed";
/** Why a call ended, from this side's point of view. */
export type CallEndReason =
  | "completed"
  | "cancelled"
  | "declined"
  | "missed"
  | "no-answer"
  | "busy"
  | "failed";

export type Call = {
  id: string;
  kind: CallKind;
  self: string;
  caller: string;
  /** Every participant, the caller included. */
  members: string[];
  status: Record<string, MemberStatus>;
  phase: CallPhase;
  /** Someone besides us joined at some point. */
  everConnected: boolean;
  endReason?: CallEndReason;
};

export type CallInput =
  | { t: "local-accept" }
  | { t: "local-decline" }
  | { t: "local-hangup" }
  | { t: "remote-accept"; from: string }
  | { t: "remote-decline"; from: string; reason: DeclineReason }
  | { t: "remote-hangup"; from: string }
  /** A peer's fingerprint did not verify: the whole call ends as failed. */
  | { t: "peer-failed"; from: string }
  | { t: "timeout" };

export type CallEffect =
  | { t: "send"; to: string[]; frame: CallFrame }
  /** Start a media session with this member (both sides have joined). */
  | { t: "pair"; with: string }
  /** That member's session is over. */
  | { t: "unpair"; with: string }
  | { t: "ended"; reason: CallEndReason };

export function createOutgoingCall(o: {
  id: string;
  self: string;
  kind: CallKind;
  others: string[];
}): { call: Call; effects: CallEffect[] } {
  const members = [o.self, ...o.others.filter((l) => l !== o.self)];
  const status: Record<string, MemberStatus> = {};
  for (const m of members) status[m] = m === o.self ? "joined" : "ringing";
  const call: Call = {
    id: o.id,
    kind: o.kind,
    self: o.self,
    caller: o.self,
    members,
    status,
    phase: "ringing",
    everConnected: false,
  };
  const frame: RingFrame = { t: "ring", call: o.id, from: o.self, kind: o.kind, members };
  return { call, effects: [{ t: "send", to: others(call), frame }] };
}

/** A validated ring addressed to `self`; undefined when self is not a member. */
export function createIncomingCall(ring: RingFrame, self: string): Call | undefined {
  if (!ring.members.includes(self) || ring.from === self) return undefined;
  const status: Record<string, MemberStatus> = {};
  for (const m of ring.members) status[m] = m === ring.from ? "joined" : "ringing";
  return {
    id: ring.call,
    kind: ring.kind,
    self,
    caller: ring.from,
    members: [...ring.members],
    status,
    phase: "ringing",
    everConnected: false,
  };
}

const others = (c: Call): string[] => c.members.filter((m) => m !== c.self);
const joinedOthers = (c: Call): string[] => others(c).filter((m) => c.status[m] === "joined");

/**
 * Glare: we are ringing `peer` 1:1 while `peer` rings us 1:1 with another call id. Both sides
 * keep the call with the smaller id, so they agree without another round trip.
 */
export function glareKeepsIncoming(outgoingId: string, incomingId: string): boolean {
  return incomingId < outgoingId;
}

/** Of two members, the one that creates the offer (stable on both ends). */
export function isOfferer(self: string, peer: string): boolean {
  return self < peer;
}

function end(c: Call, reason: CallEndReason, effects: CallEffect[]): void {
  for (const m of joinedOthers(c)) effects.push({ t: "unpair", with: m });
  c.phase = "ended";
  c.endReason = reason;
  effects.push({ t: "ended", reason });
}

/** Ends the call when nobody else is left in it. */
function settle(c: Call, effects: CallEffect[]): void {
  if (c.phase === "ended") return;
  const live = others(c).filter((m) => c.status[m] === "joined" || c.status[m] === "ringing");
  if (c.caller === c.self) {
    if (live.length > 0) return;
    const missed = others(c).some((m) => c.status[m] === "missed");
    end(c, c.everConnected ? "completed" : missed ? "no-answer" : "declined", effects);
    return;
  }
  if (c.phase === "connected" && joinedOthers(c).length === 0) end(c, "completed", effects);
}

/** Applies one input. Mutates a copy; the returned call replaces the old one. */
export function stepCall(prev: Call, input: CallInput): { call: Call; effects: CallEffect[] } {
  const c: Call = { ...prev, members: [...prev.members], status: { ...prev.status } };
  const effects: CallEffect[] = [];
  if (c.phase === "ended") return { call: c, effects };
  const ringing = c.phase === "ringing";
  const incoming = c.caller !== c.self;
  switch (input.t) {
    case "local-accept": {
      if (!incoming || !ringing) break;
      c.status[c.self] = "joined";
      c.phase = "connected";
      effects.push({ t: "send", to: others(c), frame: { t: "accept", call: c.id } });
      for (const m of joinedOthers(c)) effects.push({ t: "pair", with: m });
      c.everConnected = true;
      break;
    }
    case "local-decline": {
      if (!incoming || !ringing) break;
      c.status[c.self] = "declined";
      effects.push({
        t: "send",
        to: others(c),
        frame: { t: "decline", call: c.id, reason: "declined" },
      });
      end(c, "declined", effects);
      break;
    }
    case "local-hangup": {
      c.status[c.self] = "left";
      effects.push({ t: "send", to: others(c), frame: { t: "hangup", call: c.id } });
      if (incoming && ringing) {
        end(c, "declined", effects);
      } else {
        end(c, c.everConnected ? "completed" : "cancelled", effects);
      }
      break;
    }
    case "remote-accept": {
      const from = input.from;
      if (!others(c).includes(from) || c.status[from] !== "ringing") break;
      c.status[from] = "joined";
      if (c.status[c.self] === "joined") {
        c.phase = "connected";
        c.everConnected = true;
        effects.push({ t: "pair", with: from });
      }
      break;
    }
    case "remote-decline": {
      const from = input.from;
      if (!others(c).includes(from) || c.status[from] !== "ringing") break;
      c.status[from] = "declined";
      if (input.reason === "busy" && !incoming && others(c).length === 1) {
        end(c, "busy", effects);
        break;
      }
      settle(c, effects);
      break;
    }
    case "peer-failed": {
      const from = input.from;
      if (!others(c).includes(from)) break;
      const was = c.status[from];
      if (was !== "joined" && was !== "ringing") break;
      c.status[c.self] = "left";
      effects.push({ t: "send", to: others(c), frame: { t: "hangup", call: c.id } });
      end(c, "failed", effects);
      c.status[from] = "left";
      break;
    }
    case "remote-hangup": {
      const from = input.from;
      if (!others(c).includes(from)) break;
      const was = c.status[from];
      if (was !== "joined" && was !== "ringing") break;
      c.status[from] = "left";
      if (was === "joined" && c.status[c.self] === "joined") {
        effects.push({ t: "unpair", with: from });
      }
      // The caller gave up before we answered: a missed call.
      if (incoming && ringing && from === c.caller) {
        end(c, "missed", effects);
        break;
      }
      settle(c, effects);
      break;
    }
    case "timeout": {
      if (incoming) {
        if (!ringing) break;
        c.status[c.self] = "missed";
        end(c, "missed", effects);
        break;
      }
      const unanswered = others(c).filter((m) => c.status[m] === "ringing");
      if (unanswered.length === 0) break;
      for (const m of unanswered) c.status[m] = "missed";
      effects.push({ t: "send", to: unanswered, frame: { t: "hangup", call: c.id } });
      settle(c, effects);
      break;
    }
  }
  return { call: c, effects };
}
