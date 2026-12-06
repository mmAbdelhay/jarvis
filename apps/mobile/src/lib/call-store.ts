// B2 Task 3: the phone's half of a call. Media runs on the phone
// (react-native-webrtc, behind the `CallMedia` adapter below so this file is
// pure and unit-tested with a fake); signaling goes through the paired laptop
// over the bridge (call:* channels, ruling R-B2-1). The laptop's daemon signs
// and checks every DTLS fingerprint, so this file only ever sees verified SDP.
//
// The same rules as packages/desktop/renderer/call-window.ts, which this
// mirrors:
// - One peer connection per other member (a mesh of up to 4), each with one
//   audio and one video transceiver, so camera on/off and screen share are a
//   replaceTrack with no renegotiation.
// - Pair/signal events carry an owner token; only the device that accepted or
//   started the call acts on them (the phone and the desktop never both answer).
// - Hanging up, the call ending, leaving the screen and the app going to the
//   background all stop every track.
// - Everything from the laptop is parsed field by field; display text is
//   cleaned once, here.
//
// The phone imports no desktop/platform code: CallView and CallEvent mirror
// packages/desktop/src/core/collab-calls.ts structurally.

import type {
  CallEndReason,
  CallKind,
  Contact,
  IceCandidate,
  MediaState,
  MemberStatus,
} from "@jarvis/core";
import {
  type CaptionsController,
  createCaptionsController,
  type KeyValueStore,
  type Recognizer,
  type TranslateAsk,
} from "./call-captions";
import {
  type CallExtrasStore,
  createCallExtrasStore,
  type ExtChannel,
  SELF_KEY,
} from "./call-extras-store";
import { type AppStateLike, clean, parseContacts } from "./collab-store";
import type { MessageKey } from "./i18n";
import type { RpcClient } from "./rpc-client";

// ---- The WebRTC adapter (react-native-webrtc in the app, a fake in tests) ----

export type VideoQuality = {
  width: { ideal: number };
  height: { ideal: number };
  frameRate: { ideal: number; max: number };
};

export type RtcTrack = {
  readonly kind: string;
  enabled: boolean;
  stop(): void;
  applyConstraints?(constraints: VideoQuality): Promise<void>;
  /** The camera's front/back flip (react-native-webrtc's track._switchCamera). */
  _switchCamera?(): void;
};

export type RtcStream = {
  getTracks(): RtcTrack[];
  getAudioTracks(): RtcTrack[];
  getVideoTracks(): RtcTrack[];
  addTrack(track: RtcTrack): void;
  removeTrack(track: RtcTrack): void;
  /** The handle an RTCView renders. */
  toURL(): string;
};

export type RtcTransceiver = {
  readonly kind: string;
  setSendRecv(): void;
  replaceTrack(track: RtcTrack | null): Promise<void>;
  setStream?(stream: RtcStream): void;
};

export type RtcPeer = {
  addTransceiver(kind: "audio" | "video", track: RtcTrack | undefined, stream?: RtcStream): void;
  transceivers(): RtcTransceiver[];
  createOffer(): Promise<string>;
  createAnswer(): Promise<string>;
  setLocal(type: "offer" | "answer", sdp: string): Promise<void>;
  setRemote(type: "offer" | "answer", sdp: string): Promise<void>;
  addIce(candidate: IceCandidate): Promise<void>;
  close(): void;
  /** The negotiated call-extras data channel (reactions, hand, captions); absent in a fake. */
  openExt?(): ExtChannel | undefined;
  /** My own microphone's level 0-1 from the connection's stats, when the platform reports it. */
  localAudioLevel?(): Promise<number | undefined>;
  onIce(fn: (candidate: IceCandidate) => void): void;
  onTrack(fn: (track: RtcTrack, stream: RtcStream | undefined) => void): void;
  onState(fn: (state: string) => void): void;
};

export type IceServerConfig = { urls: string | string[]; username?: string; credential?: string };

export type CallMedia = {
  getUserMedia(constraints: { audio: boolean; video: false | VideoQuality }): Promise<RtcStream>;
  /** Android: MediaProjection. iOS: the ReplayKit extension, only when the build has it. */
  getDisplayMedia(): Promise<RtcStream>;
  canShareScreen(): boolean;
  createPeer(iceServers: IceServerConfig[]): RtcPeer;
  newStream(tracks: RtcTrack[]): RtcStream;
  onEnded(track: RtcTrack, fn: () => void): void;
};

/** R-B2-3: Android always; iOS only in a build with `collab.iosScreenShare`
 *  (app.config.ts `extra`), which adds the ReplayKit broadcast extension. */
export function screenShareSupported(platform: string, extra: unknown): boolean {
  if (platform === "android") return true;
  if (platform !== "ios" || typeof extra !== "object" || extra === null) return false;
  const collab = (extra as { collab?: unknown }).collab;
  return (
    typeof collab === "object" &&
    collab !== null &&
    (collab as { iosScreenShare?: unknown }).iosScreenShare === true
  );
}

// ---- Wire shapes (mirroring collab-calls.ts) ----

export type CallView = {
  call: string;
  kind: CallKind;
  direction: "in" | "out";
  self: string;
  caller: string;
  members: string[];
  status: Record<string, MemberStatus>;
  phase: "ringing" | "connected" | "ended";
  owner?: string;
  /** Which kind of device holds the call ("In a call ... on your laptop"). */
  device?: "desktop" | "phone";
  startedAt: number;
  media: Record<string, MediaState>;
};

export type DeviceSignal =
  | { type: "offer" | "answer"; sdp: string }
  | { type: "ice"; candidate: IceCandidate };
/** What this device sends: a signal, or that its connection to that peer failed/closed. */
type OutSignal = DeviceSignal | { type: "state"; state: "failed" | "closed" };

export type CallEvent =
  | { type: "update"; call: CallView }
  | {
      type: "pair";
      call: string;
      owner: string;
      with: string;
      offerer: boolean;
      sess?: string;
      iceServers: IceServerConfig[];
      peers: number;
      /** A re-push this device asked for: ignored if it already has this peer. */
      repair?: true;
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
  /** The call moved to my other device: the device holding `owner` lets go (no hang-up). */
  | { type: "moved"; call: string; owner: string; to: "desktop" | "phone" }
  /** The move to the device holding `owner` failed; the old device keeps the call. */
  | { type: "handoff-failed"; call: string; owner: string }
  /** My other device asks this one to take the call. */
  | { type: "move-request"; call: string; to: "desktop" | "phone" }
  | { type: "history" };

export type CallHistoryRow = {
  call: string;
  direction: "in" | "out";
  peer: string;
  kind: CallKind;
  outcome: CallEndReason;
  startedAt: number;
  endedAt: number;
  /** When someone answered (talk time); absent: never, or recorded before the laptop kept it. */
  answeredAt?: number;
  /** A screen was shared during it. */
  screen?: true;
};

export type HistoryFilter = "all" | "missed" | "incoming" | "outgoing" | "video";
export const HISTORY_FILTERS: readonly HistoryFilter[] = [
  "all",
  "missed",
  "incoming",
  "outgoing",
  "video",
];

const MISSED_REASONS = new Set(["missed", "cancelled", "no-answer"]);
export const isMissedCall = (r: Pick<CallHistoryRow, "direction" | "outcome">): boolean =>
  r.direction === "in" && MISSED_REASONS.has(r.outcome);

/** The laptop's Calls page filters, for the phone's recent calls. */
export function filterCallHistory(
  rows: readonly CallHistoryRow[],
  f: HistoryFilter,
): CallHistoryRow[] {
  return rows.filter((r) =>
    f === "all"
      ? true
      : f === "missed"
        ? isMissedCall(r)
        : f === "incoming"
          ? r.direction === "in"
          : f === "outgoing"
            ? r.direction === "out"
            : r.kind === "video",
  );
}

/** "23m 08s" / "1h 02m", or "" when nobody answered (or it predates talk times). */
export function talkTime(r: Pick<CallHistoryRow, "answeredAt" | "endedAt">): string {
  if (r.answeredAt === undefined) return "";
  const sec = Math.max(0, Math.round((r.endedAt - r.answeredAt) / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const p = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${h}h ${p(m)}m` : `${m}m ${p(sec % 60)}s`;
}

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
  | "share-unreachable"
  | "rate-limited";

/** R-B2-2: 720p/30 by default, 360p once the call has 3 or more people (2+ remote peers). */
export const VIDEO_HD: VideoQuality = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 },
};
export const VIDEO_LOW: VideoQuality = {
  width: { ideal: 640 },
  height: { ideal: 360 },
  frameRate: { ideal: 30, max: 30 },
};
const LOW_AT_PEERS = 2;
/** The laptop ends a call whose owning device has been silent for 30 s. */
export const HEARTBEAT_MS = 10_000;
/** A dropped bridge gets this long to come back before the call's media is torn down. */
export const RECONNECT_GRACE_MS = 10_000;
/** The daemon's own caps; sending more would only be refused. */
export const MAX_ICE = 64;
const MAX_SDP_BYTES = 64 * 1024;
const MAX_ICE_BYTES = 2 * 1024;
const MAX_BUFFERED = 64;
/** A handoff to this phone is given up after this long (the laptop's own limit is 15 s). */
const HANDOFF_WAIT_MS = 14_000;

type HandoffResult = {
  call: string;
  owner: string;
  kind: CallKind;
  media: { mic: boolean; cam: boolean };
};
function parseHandoffResult(v: unknown): HandoffResult | undefined {
  if (!isRecord(v) || v.ok !== true || !isCallId(v.call) || !isCallId(v.owner)) return undefined;
  if (v.kind !== "audio" && v.kind !== "video") return undefined;
  const m = parseMedia(v.media);
  return m
    ? { call: v.call, owner: v.owner, kind: v.kind, media: { mic: m.mic, cam: m.cam } }
    : undefined;
}
const MAX_MEMBERS = 4;
const MAX_ICE_SERVERS = 8;
const MAX_URL_LENGTH = 512;
export const HISTORY_SHOWN = 100;
export const BANNER_MS = 5_000;
/** How long after the app is left the system has to put the call into picture-in-picture. */
export const PIP_GRACE_MS = 1_500;

const CALL_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const LOGIN_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
const ICE_URL_RE = /^(stun|stuns|turn|turns):[^\s]+$/;
const END_REASONS = new Set<string>([
  "completed",
  "cancelled",
  "declined",
  "missed",
  "no-answer",
  "busy",
  "failed",
]);
const MEMBER_STATUSES = new Set<string>(["ringing", "joined", "declined", "left", "missed"]);
const CALL_ERRORS = new Set<string>([
  "not-signed-in",
  "not-a-contact",
  "busy",
  "unknown-call",
  "not-owner",
  "bad-state",
  "unknown-session",
  "bad-sdp",
  "ice-limit",
  "screen-busy",
  "share-unreachable",
  "rate-limited",
]);

export const END_KEY: Record<CallEndReason, MessageKey> = {
  completed: "call.end.completed",
  cancelled: "call.end.cancelled",
  declined: "call.end.declined",
  missed: "call.end.missed",
  "no-answer": "call.end.no-answer",
  busy: "call.end.busy",
  failed: "call.end.failed",
};

export const ERROR_KEY: Record<CallError, MessageKey> = {
  "not-signed-in": "call.err.not-signed-in",
  "not-a-contact": "call.err.not-a-contact",
  busy: "call.err.busy",
  "unknown-call": "call.err.unknown-call",
  "not-owner": "call.err.not-owner",
  "bad-state": "call.err.bad-state",
  "unknown-session": "call.err.unknown-session",
  "bad-sdp": "call.err.setup",
  "ice-limit": "call.err.setup",
  "screen-busy": "call.err.screen-busy",
  "share-unreachable": "call.err.share-unreachable",
  "rate-limited": "call.err.setup",
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const isCallId = (v: unknown): v is string => typeof v === "string" && CALL_ID_RE.test(v);
const isLogin = (v: unknown): v is string => typeof v === "string" && LOGIN_RE.test(v);
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const utf8Length = (s: string): number => new TextEncoder().encode(s).length;

function parseMedia(v: unknown): MediaState | undefined {
  if (!isRecord(v)) return undefined;
  const { mic, cam, screen } = v;
  if (typeof mic !== "boolean" || typeof cam !== "boolean" || typeof screen !== "boolean")
    return undefined;
  return { mic, cam, screen };
}

export function parseCallView(v: unknown): CallView | undefined {
  if (!isRecord(v) || !isCallId(v.call)) return undefined;
  if (v.kind !== "audio" && v.kind !== "video") return undefined;
  if (v.direction !== "in" && v.direction !== "out") return undefined;
  if (v.phase !== "ringing" && v.phase !== "connected" && v.phase !== "ended") return undefined;
  if (!isLogin(v.self) || !isLogin(v.caller) || !isTime(v.startedAt)) return undefined;
  if (!Array.isArray(v.members) || v.members.length < 2 || v.members.length > MAX_MEMBERS)
    return undefined;
  const members: string[] = [];
  for (const m of v.members) {
    if (!isLogin(m) || members.includes(m)) return undefined;
    members.push(m);
  }
  if (v.owner !== undefined && !isCallId(v.owner)) return undefined;
  if (v.device !== undefined && v.device !== "desktop" && v.device !== "phone") return undefined;
  if (!isRecord(v.status) || !isRecord(v.media)) return undefined;
  const status: Record<string, MemberStatus> = Object.create(null);
  for (const m of members) {
    const s = v.status[m];
    if (s !== undefined && (typeof s !== "string" || !MEMBER_STATUSES.has(s))) return undefined;
    if (s !== undefined) status[m] = s as MemberStatus;
  }
  const media: Record<string, MediaState> = Object.create(null);
  for (const m of members) {
    if (v.media[m] === undefined) continue;
    const parsed = parseMedia(v.media[m]);
    if (!parsed) return undefined;
    media[m] = parsed;
  }
  return {
    call: v.call,
    kind: v.kind,
    direction: v.direction,
    self: v.self,
    caller: v.caller,
    members,
    status,
    phase: v.phase,
    ...(v.owner === undefined ? {} : { owner: v.owner }),
    ...(v.device === undefined ? {} : { device: v.device }),
    startedAt: v.startedAt,
    media,
  };
}

function parseIceServers(v: unknown): IceServerConfig[] | undefined {
  if (!Array.isArray(v) || v.length > MAX_ICE_SERVERS) return undefined;
  const out: IceServerConfig[] = [];
  for (const s of v) {
    if (!isRecord(s)) return undefined;
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    if (urls.length === 0 || urls.length > MAX_ICE_SERVERS) return undefined;
    for (const u of urls) {
      if (typeof u !== "string" || u.length > MAX_URL_LENGTH || !ICE_URL_RE.test(u))
        return undefined;
    }
    for (const k of ["username", "credential"] as const) {
      const x = s[k];
      if (x !== undefined && (typeof x !== "string" || x.length > MAX_URL_LENGTH)) return undefined;
    }
    out.push({
      urls: Array.isArray(s.urls) ? [...(urls as string[])] : (s.urls as string),
      ...(typeof s.username === "string" ? { username: s.username } : {}),
      ...(typeof s.credential === "string" ? { credential: s.credential } : {}),
    });
  }
  return out;
}

function parseCandidate(v: unknown): IceCandidate | undefined {
  if (!isRecord(v) || typeof v.candidate !== "string") return undefined;
  if (utf8Length(v.candidate) > MAX_ICE_BYTES) return undefined;
  const sdpMid = v.sdpMid ?? null;
  const sdpMLineIndex = v.sdpMLineIndex ?? null;
  if (sdpMid !== null && (typeof sdpMid !== "string" || sdpMid.length > 64)) return undefined;
  if (
    sdpMLineIndex !== null &&
    (typeof sdpMLineIndex !== "number" ||
      !Number.isInteger(sdpMLineIndex) ||
      sdpMLineIndex < 0 ||
      sdpMLineIndex > 255)
  )
    return undefined;
  const frag = v.usernameFragment;
  if (frag !== undefined && frag !== null && (typeof frag !== "string" || frag.length > 256))
    return undefined;
  return {
    candidate: v.candidate,
    sdpMid,
    sdpMLineIndex,
    ...(typeof frag === "string" ? { usernameFragment: frag } : {}),
  };
}

function parseSignal(v: unknown): DeviceSignal | undefined {
  if (!isRecord(v)) return undefined;
  if (v.type === "offer" || v.type === "answer") {
    if (typeof v.sdp !== "string" || v.sdp === "" || utf8Length(v.sdp) > MAX_SDP_BYTES)
      return undefined;
    return { type: v.type, sdp: v.sdp };
  }
  if (v.type === "ice") {
    const candidate = parseCandidate(v.candidate);
    return candidate ? { type: "ice", candidate } : undefined;
  }
  return undefined;
}

export function parseCallEvent(v: unknown): CallEvent | undefined {
  if (!isRecord(v)) return undefined;
  switch (v.type) {
    case "update": {
      const call = parseCallView(v.call);
      return call ? { type: "update", call } : undefined;
    }
    case "pair": {
      if (!isCallId(v.call) || !isCallId(v.owner) || !isLogin(v.with)) return undefined;
      if (typeof v.offerer !== "boolean") return undefined;
      if (v.sess !== undefined && !isCallId(v.sess)) return undefined;
      const peers = v.peers;
      if (
        typeof peers !== "number" ||
        !Number.isInteger(peers) ||
        peers < 1 ||
        peers >= MAX_MEMBERS
      )
        return undefined;
      const iceServers = parseIceServers(v.iceServers);
      if (!iceServers) return undefined;
      return {
        type: "pair",
        call: v.call,
        owner: v.owner,
        with: v.with,
        offerer: v.offerer,
        ...(v.sess === undefined ? {} : { sess: v.sess }),
        iceServers,
        peers,
        ...(v.repair === true ? { repair: true as const } : {}),
      };
    }
    case "unpair":
      if (!isCallId(v.call) || !isCallId(v.owner) || !isLogin(v.with)) return undefined;
      return { type: "unpair", call: v.call, owner: v.owner, with: v.with };
    case "signal": {
      if (!isCallId(v.call) || !isCallId(v.owner) || !isCallId(v.sess) || !isLogin(v.from))
        return undefined;
      const signal = parseSignal(v.signal);
      if (!signal) return undefined;
      return { type: "signal", call: v.call, owner: v.owner, sess: v.sess, from: v.from, signal };
    }
    case "ended":
      if (!isCallId(v.call) || typeof v.reason !== "string" || !END_REASONS.has(v.reason))
        return undefined;
      return { type: "ended", call: v.call, reason: v.reason as CallEndReason };
    case "moved":
      if (!isCallId(v.call) || !isCallId(v.owner)) return undefined;
      if (v.to !== "desktop" && v.to !== "phone") return undefined;
      return { type: "moved", call: v.call, owner: v.owner, to: v.to };
    case "handoff-failed":
      if (!isCallId(v.call) || !isCallId(v.owner)) return undefined;
      return { type: "handoff-failed", call: v.call, owner: v.owner };
    case "move-request":
      if (!isCallId(v.call) || (v.to !== "desktop" && v.to !== "phone")) return undefined;
      return { type: "move-request", call: v.call, to: v.to };
    case "history":
      return { type: "history" };
    default:
      return undefined;
  }
}

function parseHistory(v: unknown): CallHistoryRow[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: CallHistoryRow[] = [];
  for (const r of v.slice(0, HISTORY_SHOWN)) {
    if (
      !isRecord(r) ||
      !isCallId(r.call) ||
      (r.direction !== "in" && r.direction !== "out") ||
      !isLogin(r.peer) ||
      (r.kind !== "audio" && r.kind !== "video") ||
      typeof r.outcome !== "string" ||
      !END_REASONS.has(r.outcome) ||
      !isTime(r.startedAt) ||
      !isTime(r.endedAt)
    )
      continue;
    out.push({
      call: r.call,
      direction: r.direction,
      peer: r.peer,
      kind: r.kind,
      outcome: r.outcome as CallEndReason,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      ...(isTime(r.answeredAt) ? { answeredAt: r.answeredAt } : {}),
      ...(r.screen === true ? { screen: true as const } : {}),
    });
  }
  return out;
}

/** `call:status`. A malformed call or history row is dropped, not the whole status. */
export function parseCallStatus(
  v: unknown,
): { dnd: boolean; calls: CallView[]; history: CallHistoryRow[] } | undefined {
  if (!isRecord(v) || typeof v.dnd !== "boolean" || !Array.isArray(v.calls)) return undefined;
  const calls: CallView[] = [];
  for (const c of v.calls.slice(0, 16)) {
    const parsed = parseCallView(c);
    if (parsed) calls.push(parsed);
  }
  return { dnd: v.dnd, calls, history: parseHistory(v.history) ?? [] };
}

type StartResult = { ok: true; call: string; owner: string } | { ok: false; error: CallError };

function parseStartResult(v: unknown): StartResult {
  if (isRecord(v) && v.ok === true && isCallId(v.call) && isCallId(v.owner))
    return { ok: true, call: v.call, owner: v.owner };
  if (isRecord(v) && v.ok === false && typeof v.error === "string" && CALL_ERRORS.has(v.error))
    return { ok: false, error: v.error as CallError };
  return { ok: false, error: "bad-state" };
}

// ---- The store ----

export type PeerView = {
  login: string;
  /** RTCView handle for this member's video, once a track arrived. */
  url?: string;
  state: "connecting" | "connected" | "failed";
  media?: MediaState;
};

export type ActiveCall = {
  call: string;
  kind: CallKind;
  mic: boolean;
  cam: boolean;
  screen: boolean;
  localUrl?: string;
  /** Members other than this user, with their status from the laptop. */
  members: { login: string; status?: MemberStatus }[];
  phase: CallView["phase"];
  peers: PeerView[];
};

/** `others`: the members besides the caller and this user (a group call). */
export type IncomingCall = { call: string; kind: CallKind; caller: string; others: string[] };

export type CallContact = { login: string; displayLogin: string; name?: string };

/** A live call another of the user's devices holds (or a crashed one left behind). */
export type ElsewhereCall = {
  call: string;
  members: string[];
  /** Which kind of device holds it, when the laptop said. */
  device?: "desktop" | "phone";
};

export type CallScreenState = {
  phase: "idle" | "loading" | "ready";
  dnd: boolean;
  incoming: IncomingCall[];
  elsewhere: ElsewhereCall[];
  active?: ActiveCall;
  contacts: CallContact[];
  history: CallHistoryRow[];
  /** A start/accept is in flight. */
  pending: boolean;
  error?: MessageKey;
  banner?: MessageKey;
  canShareScreen: boolean;
};

export type CallStore = {
  get(): CallScreenState;
  subscribe(fn: (state: CallScreenState) => void): () => void;
  open(): void;
  close(): void;
  refresh(): void;
  start(login: string, kind: CallKind): Promise<void>;
  accept(call: string): Promise<void>;
  decline(call: string): Promise<void>;
  hangup(): void;
  /** Hangs up a call held by another device. */
  hangupCall(call: string): Promise<void>;
  /** "Join here": takes a live call my laptop holds over to this phone (call-handoff). */
  moveHere(call: string): Promise<void>;
  /** "Move to laptop": asks the laptop to take the live call back. */
  moveToLaptop(): void;
  toggleMic(): void;
  toggleCam(): Promise<void>;
  /** Front/back camera. */
  flipCamera(): void;
  /** The PiP button: shrink the call into the floating window (Android; false elsewhere). */
  enterPip(): boolean;
  /** Whether this phone can show the PiP button. */
  pipAvailable(): boolean;
  toggleScreen(): Promise<void>;
  /** Reactions, raised hands and caption lines of the live call (call-extras-store.ts). */
  extras: CallExtrasStore;
  /** Captions: my own on-device recognizer and the translation of others' (call-captions.ts). */
  captions: CaptionsController;
  setDnd(on: boolean): Promise<void>;
};

type Peer = {
  with: string;
  offerer: boolean;
  sess?: string;
  pc: RtcPeer;
  remoteSet: boolean;
  pendingIce: IceCandidate[];
  sentIce: number;
  chain: Promise<void>;
  remote?: RtcStream;
  state: PeerView["state"];
  /** We closed it: its "closed" state is not news for the laptop. */
  closing: boolean;
};

type Active = { call: string; owner: string; kind: CallKind };

const noop = (): void => {};

export function createCallStore(deps: {
  client: RpcClient;
  media: CallMedia;
  appState?: AppStateLike;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  /** A call started (true) or ended (false) on this phone: the idle lock pauses meanwhile. */
  onCallActive?: (active: boolean) => void;
  /** The laptop just confirmed the live call (heartbeat reply, call event, re-sync). */
  onCallConfirmed?: () => void;
  /** Registers a hook run right before the phone locks itself (returns unsubscribe). */
  onBeforeLock?: (fn: () => void) => () => void;
  /** On-device speech recognition for my own captions (call-speech.ts); captions can only be read without it. */
  recognizer?: Recognizer;
  /** Where the caption settings are kept (this phone only). */
  captionStore?: KeyValueStore;
  /** Someone raised a hand: chime or vibrate. */
  onHandRaised?: (login: string) => void;
  /** Android picture-in-picture (call-pip.ts): keeps a live call up while the app is left. */
  pip?: {
    available(): boolean;
    arm(on: boolean): void;
    isInPip(): boolean;
    enter?(): boolean;
    onChange(fn: (inPip: boolean) => void): () => void;
  };
}): CallStore {
  const { client, media } = deps;
  const startTimer = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const stopTimer = deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const listeners = new Set<(state: CallScreenState) => void>();
  const views = new Map<string, CallView>();
  const peers = new Map<string, Peer>();
  let contacts: CallContact[] = [];
  let history: CallHistoryRow[] = [];
  let dnd = false;
  let phase: CallScreenState["phase"] = "idle";
  let error: MessageKey | undefined;
  let banner: MessageKey | undefined;
  let bannerTimer: unknown;
  let heartbeat: unknown;
  let grace: unknown;
  let active: Active | undefined;
  let pending = 0;
  let buffered: CallEvent[] = [];
  let local: RtcStream | undefined;
  let camTrack: RtcTrack | undefined;
  let screenTrack: RtcTrack | undefined;
  let mic = false;
  let cam = false;
  let low = false;
  let visible = false;
  let attached = false;
  let generation = 0;
  let unsubscribePush: (() => void) | undefined;
  let unsubscribeState: (() => void) | undefined;
  let appStateSub: { remove(): void } | undefined;
  let unsubscribeBeforeLock: (() => void) | undefined;
  let pipGrace: unknown;
  let pipUnsub: (() => void) | undefined;
  let lastAppState = "active";
  let speechTimer: unknown;
  const noRecognizer: Recognizer = {
    start: async (_l, on) => on.error("unavailable"),
    stop: noop,
  };
  const ask: TranslateAsk = async (input) => {
    const r = await client.call("call:translate", [input], { whenNotOpen: "reject" });
    const v = r.ok ? (r.value as { ok?: unknown; text?: unknown } | null) : null;
    return v !== null && v.ok === true && typeof v.text === "string"
      ? { ok: true, text: v.text }
      : { ok: false };
  };
  const captions: CaptionsController = createCaptionsController({
    recognizer: deps.recognizer ?? noRecognizer,
    store: deps.captionStore ?? { read: async () => undefined, write: async () => {} },
    ask,
    send: (m) => extras.sendCaption(m),
    micOn: () => mic,
  });
  const extras: CallExtrasStore = createCallExtrasStore({
    now: () => Date.now(),
    onHandRaised: (l) => deps.onHandRaised?.(l),
    onCaption: (l, seg) => captions.onCaption(l, seg),
  });
  /** While my hand is up and my mic is on, my own level lowers it after sustained speech. */
  function syncSpeechWatch(): void {
    const want = active !== undefined && mic && extras.get().hands.includes(SELF_KEY);
    if (want === (speechTimer !== undefined)) return;
    if (!want) {
      stopTimer(speechTimer);
      speechTimer = undefined;
      return;
    }
    const tick = (): void => {
      const pc = [...peers.values()][0]?.pc;
      void (pc?.localAudioLevel?.() ?? Promise.resolve(undefined))
        .then((lvl) => {
          if (lvl !== undefined) extras.speech(lvl > 0.05);
        })
        .catch(noop)
        .finally(() => {
          if (speechTimer !== undefined) speechTimer = startTimer(tick, 250);
        });
    };
    speechTimer = startTimer(tick, 250);
  }
  extras.subscribe(syncSpeechWatch);
  let state = snapshot();

  function snapshot(): CallScreenState {
    const incoming: IncomingCall[] = [];
    for (const v of views.values()) {
      if (
        v.direction === "in" &&
        v.phase === "ringing" &&
        v.owner === undefined &&
        v.status[v.self] === "ringing" &&
        v.call !== active?.call
      )
        incoming.push({
          call: v.call,
          kind: v.kind,
          caller: v.caller,
          others: v.members.filter((m) => m !== v.caller && m !== v.self),
        });
    }
    const elsewhere: ElsewhereCall[] = [];
    if (pending === 0) {
      for (const v of views.values()) {
        if (v.phase === "ended" || v.owner === undefined || v.owner === active?.owner) continue;
        elsewhere.push({
          call: v.call,
          members: v.members.filter((m) => m !== v.self),
          ...(v.device === undefined ? {} : { device: v.device }),
        });
      }
    }
    let activeView: ActiveCall | undefined;
    if (active !== undefined) {
      const v = views.get(active.call);
      const others = v ? v.members.filter((m) => m !== v.self) : [];
      activeView = {
        call: active.call,
        kind: active.kind,
        mic,
        cam,
        screen: screenTrack !== undefined,
        ...(local === undefined || camTrack === undefined ? {} : { localUrl: local.toURL() }),
        members: others.map((login) => ({
          login,
          ...(v?.status[login] === undefined ? {} : { status: v.status[login] }),
        })),
        phase: v?.phase ?? "ringing",
        peers: [...peers.values()].map((p) => ({
          login: p.with,
          ...(p.remote === undefined ? {} : { url: p.remote.toURL() }),
          state: p.state,
          ...(v?.media[p.with] === undefined ? {} : { media: v.media[p.with] }),
        })),
      };
    }
    return {
      phase,
      dnd,
      incoming,
      elsewhere,
      ...(activeView === undefined ? {} : { active: activeView }),
      contacts,
      history,
      pending: pending > 0,
      ...(error === undefined ? {} : { error }),
      ...(banner === undefined ? {} : { banner }),
      canShareScreen: media.canShareScreen(),
    };
  }

  function emit(): void {
    state = snapshot();
    for (const fn of [...listeners]) fn(state);
  }

  function setError(key: MessageKey | undefined): void {
    error = key;
    emit();
  }

  function showBanner(key: MessageKey): void {
    banner = key;
    if (bannerTimer !== undefined) stopTimer(bannerTimer);
    bannerTimer = startTimer(() => {
      banner = undefined;
      bannerTimer = undefined;
      emit();
    }, BANNER_MS);
  }

  const call = (channel: string, arg?: unknown) =>
    client.call(channel, arg === undefined ? [] : [arg], { whenNotOpen: "reject" });

  const stopStream = (s: RtcStream | undefined): void => {
    for (const t of s?.getTracks() ?? []) t.stop();
  };

  // ---- Loading and subscriptions ----

  function attach(): void {
    if (!visible || attached) return;
    attached = true;
    generation += 1;
    unsubscribePush = client.onPush("call:event", (payload) => {
      const e = parseCallEvent(payload);
      if (e) onEvent(e);
    });
    client.subscribe("call:event");
    if (active !== undefined) client.pinSubscription?.("call:event", true);
    unsubscribeState = client.onState((s) => {
      if (s === "open") {
        stopGrace();
        // Back (a reconnect, or the app's return to the foreground): re-sync, re-pair.
        loadAll(true);
        return;
      }
      // A locked connection (the idle lock, paused during a call anyway, or the laptop's
      // own) is still a connection: the call stays up and resyncs on unlock.
      if (s === "locked") {
        stopGrace();
        return;
      }
      // A brief reconnect gets a grace period before the media goes.
      if (s === "reconnecting" || s === "connecting" || s === "authenticating") {
        armGrace();
        return;
      }
      // Unpaired, incompatible, closed: the laptop can no longer relay for us.
      lost();
    });
    loadAll();
  }

  function armGrace(): void {
    if (active === undefined || grace !== undefined) return;
    grace = startTimer(() => {
      grace = undefined;
      lost();
    }, RECONNECT_GRACE_MS);
  }

  function stopGrace(): void {
    if (grace !== undefined) stopTimer(grace);
    grace = undefined;
  }

  function detach(): void {
    if (!attached) return;
    attached = false;
    generation += 1;
    client.unsubscribe("call:event");
    unsubscribePush?.();
    unsubscribeState?.();
    unsubscribePush = undefined;
    unsubscribeState = undefined;
  }

  function loadAll(resync = false): void {
    const gen = generation;
    // Only a call we already had when the status was asked for can be judged by it.
    const before = active;
    error = undefined;
    void Promise.all([
      call("call:status").then((r) => {
        if (!attached || gen !== generation) return;
        const status = r.ok ? parseCallStatus(r.value) : undefined;
        if (!status) {
          error = "call.err.load";
          return;
        }
        dnd = status.dnd;
        history = status.history;
        views.clear();
        for (const v of status.calls) views.set(v.call, v);
      }),
      call("collab:contacts").then((r) => {
        if (!attached || gen !== generation || !r.ok) return;
        const parsed = parseContacts(r.value);
        if (parsed) contacts = activeContacts(parsed);
      }),
    ]).then(() => {
      if (!attached || gen !== generation) return;
      phase = "ready";
      if (resync && before !== undefined && active === before) resyncActive();
      emit();
    });
  }

  /** After a reconnect or resume: drop a call that ended meanwhile, close peers that left,
   *  and ask the laptop to re-push the pairs we missed. */
  function resyncActive(): void {
    const a = active;
    if (a === undefined || error !== undefined) return;
    const v = views.get(a.call);
    if (v === undefined || v.phase === "ended") {
      lost();
      return;
    }
    deps.onCallConfirmed?.();
    for (const p of [...peers.values()]) {
      if (v.status[p.with] === "joined") continue;
      closePeer(p);
      peers.delete(p.with);
    }
    setQuality(peers.size);
    const missing = v.members.filter(
      (m) => m !== v.self && v.status[m] === "joined" && !peers.has(m),
    );
    if (missing.length === 0) return;
    void call("call:state", {
      call: a.call,
      mic,
      cam,
      screen: screenTrack !== undefined,
      repair: missing,
    }).catch(noop);
  }

  function activeContacts(list: Contact[]): CallContact[] {
    return list
      .filter((c) => c.state === "active" && isLogin(c.login.toLowerCase()))
      .map((c) => ({
        login: c.login.toLowerCase(),
        displayLogin: clean(c.displayLogin),
        ...(c.name === undefined ? {} : { name: c.name }),
      }));
  }

  function refreshHistory(): void {
    const gen = generation;
    void call("call:status").then((r) => {
      if (!attached || gen !== generation || !r.ok) return;
      const status = parseCallStatus(r.value);
      if (!status) return;
      history = status.history;
      dnd = status.dnd;
      emit();
    });
  }

  // ---- Media ----

  async function openMedia(audio: boolean, video: boolean): Promise<RtcStream | undefined> {
    try {
      return await media.getUserMedia({
        audio,
        video: video ? (low ? VIDEO_LOW : VIDEO_HD) : false,
      });
    } catch {
      setError(video ? "call.err.permission" : "call.err.permissionAudio");
      return undefined;
    }
  }

  function sendState(): void {
    if (active === undefined) return;
    void call("call:state", {
      call: active.call,
      mic,
      cam,
      screen: screenTrack !== undefined,
    }).catch(noop);
  }

  /** The laptop is unreachable or no longer knows our call. */
  function lost(): void {
    if (active === undefined) return;
    teardown();
    showBanner("call.end.lost");
    emit();
  }

  function armHeartbeat(): void {
    if (heartbeat !== undefined) stopTimer(heartbeat);
    heartbeat = startTimer(beat, HEARTBEAT_MS);
  }

  function beat(): void {
    heartbeat = undefined;
    const a = active;
    if (a === undefined) return;
    armHeartbeat();
    void call("call:state", {
      call: a.call,
      mic,
      cam,
      screen: screenTrack !== undefined,
    }).then((r) => {
      if (active !== a) return;
      if (!r.ok) {
        // While reconnecting (or locked) the state handler's grace decides, not one lost beat.
        if ((r.error.kind === "offline" || r.error.kind === "timeout") && client.state() === "open")
          lost();
        return;
      }
      const v = r.value;
      if (isRecord(v) && v.ok === false && (v.error === "unknown-call" || v.error === "not-owner"))
        lost();
      else deps.onCallConfirmed?.();
    }, noop);
  }

  // ---- moving a call between my own devices (core/collab/call-handoff.ts) ----
  // Same flow as the laptop window: ask the laptop (call:handoff), open media, join with the
  // candidate token, report done once every leg is connected; the laptop falls back after 15 s.

  let handoff: { call: string; expect: number; timer: unknown } | undefined;

  function finishHandoff(ok: boolean): void {
    const h = handoff;
    if (h === undefined) return;
    stopTimer(h.timer);
    handoff = undefined;
    void call("call:handoffDone", { call: h.call, ok }).catch(noop);
  }

  function checkHandoff(): void {
    const h = handoff;
    if (h === undefined || active?.call !== h.call) return;
    const all = [...peers.values()];
    if (all.length >= h.expect && all.every((p) => p.state === "connected")) finishHandoff(true);
  }

  async function moveHere(callId: string): Promise<void> {
    const v = views.get(callId);
    if (v === undefined || active !== undefined || pending > 0) return;
    pending++;
    error = undefined;
    emit();
    let stream: RtcStream | undefined;
    try {
      const r = await call("call:handoff", { call: callId });
      const parsed = r.ok ? parseHandoffResult(r.value) : undefined;
      if (parsed === undefined) {
        buffered = [];
        error = "call.err.handoff";
        return;
      }
      stream = await openMedia(true, parsed.media.cam);
      if (stream === undefined || !visible) {
        stopStream(stream);
        buffered = [];
        void call("call:handoffDone", { call: callId, ok: false }).catch(noop);
        return;
      }
      handoff = {
        call: callId,
        expect: v.members.filter((m) => m !== v.self && v.status[m] === "joined").length,
        timer: startTimer(() => {
          if (handoff?.call !== callId) return;
          finishHandoff(false);
          if (active?.call === callId) {
            teardown();
            error = "call.err.handoff";
            emit();
          }
        }, HANDOFF_WAIT_MS),
      };
      join(parsed.call, parsed.owner, parsed.kind, stream);
      if (!parsed.media.mic) {
        const t = local?.getAudioTracks()[0];
        if (t !== undefined) {
          t.enabled = false;
          mic = false;
          sendState();
        }
      }
      checkHandoff();
    } finally {
      pending--;
      if (pending === 0) buffered = [];
      emit();
    }
  }

  function join(callId: string, owner: string, kind: CallKind, stream: RtcStream): void {
    local = stream;
    camTrack = stream.getVideoTracks()[0];
    mic = stream.getAudioTracks().length > 0;
    cam = camTrack !== undefined;
    active = { call: callId, owner, kind };
    // Hang-ups and signals still reach a backgrounded screen share.
    client.pinSubscription?.("call:event", true);
    deps.onCallActive?.(true);
    deps.pip?.arm(true);
    const held = buffered;
    buffered = [];
    for (const e of held) onEvent(e);
    armHeartbeat();
    sendState();
  }

  async function begin(kind: CallKind, run: () => Promise<StartResult>): Promise<void> {
    if (active !== undefined || pending > 0) return;
    pending++;
    error = undefined;
    emit();
    try {
      const stream = await openMedia(true, kind === "video");
      if (stream === undefined) return;
      let r: StartResult;
      try {
        r = await run();
      } catch {
        r = { ok: false, error: "bad-state" };
      }
      if (!r.ok || !visible) {
        stopStream(stream);
        buffered = [];
        if (!r.ok) error = ERROR_KEY[r.error];
        return;
      }
      join(r.call, r.owner, kind, stream);
    } finally {
      pending--;
      if (pending === 0) buffered = [];
      emit();
    }
  }

  function closePeer(p: Peer): void {
    p.closing = true;
    extras.detach(p.with);
    try {
      p.pc.close();
    } catch {
      // Already closed.
    }
  }

  function teardown(): void {
    if (heartbeat !== undefined) stopTimer(heartbeat);
    heartbeat = undefined;
    stopGrace();
    if (active !== undefined) {
      client.pinSubscription?.("call:event", false);
      deps.onCallActive?.(false);
    }
    for (const p of peers.values()) closePeer(p);
    peers.clear();
    extras.reset();
    captions.reset();
    deps.pip?.arm(false);
    if (pipGrace !== undefined) stopTimer(pipGrace);
    pipGrace = undefined;
    stopStream(local);
    camTrack?.stop();
    screenTrack?.stop();
    local = undefined;
    camTrack = undefined;
    screenTrack = undefined;
    mic = false;
    cam = false;
    low = false;
    active = undefined;
    buffered = [];
  }

  function hangup(): void {
    if (active === undefined) return;
    const callId = active.call;
    teardown();
    emit();
    void call("call:hangup", { call: callId }).catch(noop);
  }

  function sendVideo(track: RtcTrack | null): void {
    for (const p of peers.values()) {
      for (const t of p.pc.transceivers()) {
        if (t.kind === "video") void t.replaceTrack(track).catch(noop);
      }
    }
  }

  function setQuality(count: number): void {
    const want = count >= LOW_AT_PEERS;
    if (want === low) return;
    low = want;
    void camTrack?.applyConstraints?.(low ? VIDEO_LOW : VIDEO_HD).catch(noop);
  }

  function failPeer(p: Peer): void {
    p.state = "failed";
    emit();
  }

  function signal(p: Peer, payload: OutSignal): void {
    if (active === undefined || p.sess === undefined) return;
    void call("call:signal", { call: active.call, sess: p.sess, payload }).catch(noop);
  }

  async function flushIce(p: Peer): Promise<void> {
    const queued = p.pendingIce;
    p.pendingIce = [];
    for (const c of queued) await p.pc.addIce(c);
  }

  function onPair(e: Extract<CallEvent, { type: "pair" }>): void {
    const old = peers.get(e.with);
    // A repair we asked for that crossed the original pair: keep the peer we have.
    if (old !== undefined && e.repair === true) return;
    if (old !== undefined) closePeer(old);
    const pc = media.createPeer(e.iceServers);
    const p: Peer = {
      with: e.with,
      offerer: e.offerer,
      ...(e.sess !== undefined ? { sess: e.sess } : {}),
      pc,
      remoteSet: false,
      pendingIce: [],
      sentIce: 0,
      chain: Promise.resolve(),
      state: "connecting",
      closing: false,
    };
    peers.set(e.with, p);
    const ext = pc.openExt?.();
    if (ext !== undefined) extras.attach(e.with, ext);
    pc.onIce((c) => {
      if (peers.get(p.with) !== p || c.candidate === "" || p.sentIce >= MAX_ICE) return;
      p.sentIce++;
      signal(p, { type: "ice", candidate: c });
    });
    pc.onTrack((track, stream) => {
      if (peers.get(p.with) !== p) return;
      // An answerer that can't set its stream ids sends tracks with none: collect them here.
      if (stream !== undefined) p.remote = stream;
      else if (p.remote === undefined) p.remote = media.newStream([track]);
      else p.remote.addTrack(track);
      emit();
    });
    pc.onState((s) => {
      if (peers.get(p.with) !== p) return;
      if ((s === "failed" || s === "closed") && !p.closing) {
        // Tell the laptop: it drops this peer from the call (a 1:1 ends).
        signal(p, { type: "state", state: s });
        failPeer(p);
      } else if (s === "connected") {
        p.state = "connected";
        emit();
        checkHandoff();
      }
    });
    setQuality(Math.max(e.peers, peers.size));
    if (e.offerer) {
      const audio = local?.getAudioTracks()[0];
      const video = screenTrack ?? camTrack;
      pc.addTransceiver("audio", audio, local);
      pc.addTransceiver("video", video, local);
      p.chain = p.chain
        .then(async () => {
          const sdp = await pc.createOffer();
          await pc.setLocal("offer", sdp);
          signal(p, { type: "offer", sdp });
        })
        .catch(() => failPeer(p));
    }
    emit();
  }

  async function answer(p: Peer, sdp: string): Promise<void> {
    await p.pc.setRemote("offer", sdp);
    p.remoteSet = true;
    const audio = local?.getAudioTracks()[0];
    const video = screenTrack ?? camTrack;
    for (const t of p.pc.transceivers()) {
      t.setSendRecv();
      const track = t.kind === "audio" ? audio : t.kind === "video" ? video : undefined;
      if (track !== undefined) await t.replaceTrack(track);
      if (local !== undefined) t.setStream?.(local);
    }
    const ans = await p.pc.createAnswer();
    await p.pc.setLocal("answer", ans);
    signal(p, { type: "answer", sdp: ans });
    await flushIce(p);
  }

  function onSignal(e: Extract<CallEvent, { type: "signal" }>): void {
    const p = peers.get(e.from);
    if (p === undefined) return;
    const s = e.signal;
    p.chain = p.chain
      .then(async () => {
        if (s.type === "ice") {
          if (p.sess !== undefined && e.sess !== p.sess) return;
          if (p.remoteSet) await p.pc.addIce(s.candidate);
          else if (p.pendingIce.length < MAX_ICE) p.pendingIce.push(s.candidate);
        } else if (s.type === "offer") {
          if (p.offerer || p.remoteSet) return;
          p.sess = e.sess;
          await answer(p, s.sdp);
        } else {
          if (!p.offerer || p.remoteSet || e.sess !== p.sess) return;
          await p.pc.setRemote("answer", s.sdp);
          p.remoteSet = true;
          await flushIce(p);
        }
      })
      .catch(() => failPeer(p));
  }

  function onUnpair(e: Extract<CallEvent, { type: "unpair" }>): void {
    const p = peers.get(e.with);
    if (p === undefined) return;
    closePeer(p);
    peers.delete(e.with);
    setQuality(peers.size);
    emit();
  }

  function onEvent(e: CallEvent): void {
    if (!attached) return;
    switch (e.type) {
      case "update":
        if (e.call.phase === "ended") views.delete(e.call.call);
        else {
          views.set(e.call.call, e.call);
          if (e.call.call === active?.call) deps.onCallConfirmed?.();
        }
        emit();
        return;
      case "pair":
      case "unpair":
      case "signal":
        if (active === undefined || e.owner !== active.owner || e.call !== active.call) {
          if (pending > 0 && buffered.length < MAX_BUFFERED) buffered.push(e);
          return;
        }
        deps.onCallConfirmed?.();
        if (e.type === "pair") onPair(e);
        else if (e.type === "unpair") onUnpair(e);
        else onSignal(e);
        return;
      case "ended":
        views.delete(e.call);
        if (active?.call === e.call) {
          teardown();
          showBanner(END_KEY[e.reason]);
        }
        emit();
        return;
      case "moved":
        // The laptop now holds the call: let go of the legs without hanging up.
        if (active !== undefined && e.owner === active.owner) {
          handoff = undefined;
          teardown();
          showBanner("call.moved.laptop");
          emit();
        }
        return;
      case "handoff-failed":
        if (active !== undefined && e.owner === active.owner) {
          if (handoff !== undefined) stopTimer(handoff.timer);
          handoff = undefined;
          teardown();
          error = "call.err.handoff";
          emit();
        }
        return;
      case "move-request":
        // The laptop asks this phone to take the call: the banner already offers "Join here".
        if (e.to === "phone") loadAll(true);
        return;
      case "history":
        refreshHistory();
        return;
    }
  }

  function onAppState(next: string): void {
    lastAppState = next;
    if (next === "active") {
      if (pipGrace !== undefined) stopTimer(pipGrace);
      pipGrace = undefined;
      attach();
      return;
    }
    // "inactive" is transient on iOS (Control Center, an incoming phone call): keep going.
    if (next !== "background") return;
    // While the screen is shared the call stays up: Android's media-projection foreground
    // service, and on iOS the call's audio session (UIBackgroundModes audio) while the
    // broadcast extension runs, keep the app alive.
    if (screenTrack !== undefined) return;
    // Picture-in-picture: leaving the app during a call shrinks it to a floating window instead.
    // The system enters it just after the app pauses, so ask again a moment later.
    if (active !== undefined && deps.pip?.available() === true) {
      if (pipGrace !== undefined) stopTimer(pipGrace);
      pipGrace = startTimer(() => {
        pipGrace = undefined;
        if (deps.pip?.isInPip() === true) return;
        hangup();
        detach();
      }, PIP_GRACE_MS);
      return;
    }
    // Otherwise no background calling in v1: the OS would suspend the media and the bridge.
    hangup();
    detach();
  }

  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    open() {
      if (visible) return;
      visible = true;
      phase = "loading";
      emit();
      appStateSub = deps.appState?.addEventListener("change", onAppState);
      // The floating window was closed (not expanded): the call goes with it.
      pipUnsub = deps.pip?.onChange((inPip) => {
        if (!inPip && lastAppState === "background" && active !== undefined) {
          hangup();
          detach();
        }
      });
      // A lock would cut the bridge: hang up first, while the laptop can still hear it.
      unsubscribeBeforeLock = deps.onBeforeLock?.(hangup);
      attach();
    },
    close() {
      if (!visible) return;
      hangup();
      detach();
      visible = false;
      appStateSub?.remove();
      appStateSub = undefined;
      pipUnsub?.();
      pipUnsub = undefined;
      unsubscribeBeforeLock?.();
      unsubscribeBeforeLock = undefined;
      if (bannerTimer !== undefined) stopTimer(bannerTimer);
      bannerTimer = undefined;
      banner = undefined;
      phase = "idle";
      emit();
    },
    refresh() {
      if (attached) loadAll();
    },
    start(login, kind) {
      const target = login.toLowerCase();
      if (!isLogin(target)) return Promise.resolve();
      return begin(kind, async () =>
        call("call:start", { logins: [target], kind }).then((r) =>
          r.ok ? parseStartResult(r.value) : { ok: false, error: "bad-state" },
        ),
      );
    },
    accept(callId) {
      const v = views.get(callId);
      if (v === undefined) return Promise.resolve();
      return begin(v.kind, async () =>
        call("call:accept", { call: callId }).then((r) =>
          r.ok ? parseStartResult(r.value) : { ok: false, error: "bad-state" },
        ),
      );
    },
    async decline(callId) {
      if (!isCallId(callId)) return;
      const r = await call("call:decline", { call: callId });
      if (!r.ok) setError("call.err.bad-state");
    },
    hangup,
    moveHere,
    moveToLaptop() {
      if (active === undefined) return;
      void call("call:moveRequest", { call: active.call }).then((r) => {
        if (!r.ok) return;
        showBanner("call.moved.asked");
        emit();
      }, noop);
    },
    async hangupCall(callId) {
      if (!isCallId(callId) || callId === active?.call) return;
      const r = await call("call:hangup", { call: callId });
      if (!r.ok) setError("call.err.bad-state");
    },
    toggleMic() {
      const t = local?.getAudioTracks()[0];
      if (t === undefined) return;
      mic = !mic;
      t.enabled = mic;
      captions.micChanged(mic);
      sendState();
      emit();
    },
    enterPip: () => deps.pip?.enter?.() === true,
    pipAvailable: () => deps.pip?.available() === true,
    flipCamera() {
      camTrack?._switchCamera?.();
    },
    extras,
    captions,
    async toggleCam() {
      if (active === undefined) return;
      if (cam && camTrack !== undefined) {
        const t = camTrack;
        t.stop();
        local?.removeTrack(t);
        camTrack = undefined;
        cam = false;
        if (screenTrack === undefined) sendVideo(null);
        sendState();
        emit();
        return;
      }
      const s = await openMedia(false, true);
      const t = s?.getVideoTracks()[0];
      if (t === undefined) return;
      if (active === undefined) {
        t.stop();
        return;
      }
      camTrack = t;
      local?.addTrack(t);
      cam = true;
      error = undefined;
      if (screenTrack === undefined) sendVideo(t);
      sendState();
      emit();
    },
    async toggleScreen() {
      if (active === undefined || !media.canShareScreen()) return;
      if (screenTrack !== undefined) {
        screenTrack.stop();
        screenTrack = undefined;
        sendVideo(camTrack ?? null);
        sendState();
        emit();
        return;
      }
      error = undefined;
      let track: RtcTrack | undefined;
      try {
        track = (await media.getDisplayMedia()).getVideoTracks()[0];
      } catch {
        track = undefined;
      }
      if (track === undefined) {
        setError("call.err.screen");
        return;
      }
      if (active === undefined) {
        track.stop();
        return;
      }
      const r = await call("call:state", { call: active.call, mic, cam, screen: true });
      const ok = r.ok && isRecord(r.value) && r.value.ok === true;
      if (!ok) {
        track.stop();
        const code = r.ok && isRecord(r.value) ? r.value.error : undefined;
        setError(
          typeof code === "string" && CALL_ERRORS.has(code)
            ? ERROR_KEY[code as CallError]
            : "call.err.screen",
        );
        return;
      }
      if (active === undefined) {
        track.stop();
        return;
      }
      const shared = track;
      screenTrack = shared;
      media.onEnded(shared, () => {
        if (screenTrack !== shared) return;
        screenTrack = undefined;
        sendVideo(camTrack ?? null);
        sendState();
        emit();
      });
      sendVideo(shared);
      emit();
    },
    async setDnd(on) {
      const r = await call("call:setDnd", { on });
      const status = r.ok ? parseCallStatus(r.value) : undefined;
      if (!status) {
        setError("call.err.dnd");
        return;
      }
      dnd = status.dnd;
      emit();
    },
  };
}
