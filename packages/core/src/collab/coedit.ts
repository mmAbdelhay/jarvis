// Live co-editing (B4): the pure rules both ends share. Which paths may be shared, which files
// count as text, who may join a session and edit in it, and the exact shape of every frame that
// crosses the `coedit` PeerLink label. Everything a contact sends is untrusted: a frame is size
// capped before it is parsed and then checked key by key; anything else is dropped unanswered.
import { decide } from "./roles.js";
import type { Role } from "./types.js";

export const COEDIT_MAX_FILE_BYTES = 1024 * 1024;
/** Whole JSON frame on the wire (PeerLink also closes a link above 256 KiB). */
export const COEDIT_MAX_FRAME_BYTES = 256 * 1024;
export const COEDIT_MAX_FRAMES_PER_SEC = 200;
/** Encoded Yjs state of one shared doc (text plus history), checked after every update. */
export const COEDIT_MAX_DOC_BYTES = 4 * 1024 * 1024;
/** Sanity cap on a doc's full state as a participant receives it from the owner. */
export const COEDIT_MAX_SYNC_BYTES = 16 * 1024 * 1024;
/** People in one session, the owner included. */
export const COEDIT_MAX_PEOPLE = 4;
export const COEDIT_MAX_FILES = 64;
export const COEDIT_WRITE_DEBOUNCE_MS = 300;
/** Raw update bytes per `up` chunk (base64 adds a third; well under the frame cap). */
export const COEDIT_CHUNK_BYTES = 128 * 1024;
export const COEDIT_MAX_CHUNKS = Math.ceil(COEDIT_MAX_SYNC_BYTES / COEDIT_CHUNK_BYTES) + 1;
export const COEDIT_MAX_SELECTIONS = 8;
const MAX_PATH_CHARS = 512;
const MAX_RELPOS_CHARS = 256;

export type PathRejection = "empty" | "too-long" | "absolute" | "traversal" | "git" | "invalid";

// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to refuse them.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A project-relative POSIX path as it may be shared: no dot segments, nothing under `.git`. The
 *  disk side still checks containment with realpath; this is the name-level rule. */
export function validateSharedPath(
  p: unknown,
): { ok: true; path: string } | { ok: false; reason: PathRejection } {
  const bad = (reason: PathRejection) => ({ ok: false as const, reason });
  if (typeof p !== "string") return bad("invalid");
  if (p === "") return bad("empty");
  if (p.length > MAX_PATH_CHARS) return bad("too-long");
  if (CONTROL.test(p) || p.includes("\\")) return bad("invalid");
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return bad("absolute");
  const segments = p.split("/");
  if (segments.some((s) => s === "." || s === "..")) return bad("traversal");
  if (segments.some((s) => s === "")) return bad("invalid");
  if (segments.some((s) => s.toLowerCase() === ".git")) return bad("git");
  return { ok: true, path: p };
}

export type TextRejection = "too-large" | "binary" | "crlf";

/** Why `bytes` cannot be shared, or undefined for UTF-8 text with LF line endings. CRLF files are
 *  refused: VS Code rewrites inserted line breaks to a document's own EOL, which would make the
 *  editor and the CRDT disagree. */
export function textFileRejection(bytes: Uint8Array): TextRejection | undefined {
  if (bytes.byteLength > COEDIT_MAX_FILE_BYTES) return "too-large";
  if (bytes.includes(0)) return "binary";
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "binary";
  }
  if (text.includes("\r")) return "crlf";
  return undefined;
}

export type CoeditPeer = { login: string; color: number };
export type CoeditParticipant = { login: string; state: "invited" | "joined"; color: number };
export type InviteRejection = "ended" | "full" | "self" | "already";
export type JoinRejection = "ended" | "not-invited" | "no-role" | "full";

export type CoeditSession = {
  readonly sid: string;
  readonly owner: string;
  readonly projectKey: string;
  readonly files: readonly string[];
  state(): "active" | "ended";
  invite(login: string): { ok: true } | { ok: false; reason: InviteRejection };
  join(
    login: string,
    role: Role | undefined,
  ): { ok: true; color: number } | { ok: false; reason: JoinRejection };
  /** True when `login` is joined, the session is live, and `role` still grants live-edit. */
  mayEdit(login: string, role: Role | undefined): boolean;
  isJoined(login: string): boolean;
  isInvited(login: string): boolean;
  leave(login: string): boolean;
  kick(login: string): boolean;
  end(): void;
  participants(): CoeditParticipant[];
};

/** The owner's view of one session. Colour 0 is the owner's; each seat takes the lowest free one. */
export function createCoeditSession(init: {
  sid: string;
  owner: string;
  projectKey: string;
  files: readonly string[];
}): CoeditSession {
  const owner = init.owner.toLowerCase();
  const people = new Map<string, CoeditParticipant>();
  let ended = false;
  const freeColor = (): number => {
    const used = new Set([...people.values()].map((p) => p.color));
    for (let c = 1; c < COEDIT_MAX_PEOPLE; c++) if (!used.has(c)) return c;
    return -1;
  };
  const drop = (login: string): boolean => people.delete(login.toLowerCase());
  return {
    sid: init.sid,
    owner,
    projectKey: init.projectKey,
    files: [...init.files],
    state: () => (ended ? "ended" : "active"),
    invite(raw) {
      const login = raw.toLowerCase();
      if (ended) return { ok: false, reason: "ended" };
      if (login === owner) return { ok: false, reason: "self" };
      if (people.has(login)) return { ok: false, reason: "already" };
      const color = freeColor();
      if (color < 0) return { ok: false, reason: "full" };
      people.set(login, { login, state: "invited", color });
      return { ok: true };
    },
    join(raw, role) {
      const login = raw.toLowerCase();
      if (ended) return { ok: false, reason: "ended" };
      const p = people.get(login);
      if (p === undefined) return { ok: false, reason: "not-invited" };
      if (decide(role, "live-edit") !== "allow") return { ok: false, reason: "no-role" };
      p.state = "joined";
      return { ok: true, color: p.color };
    },
    mayEdit(raw, role) {
      const p = people.get(raw.toLowerCase());
      return !ended && p?.state === "joined" && decide(role, "live-edit") === "allow";
    },
    isJoined: (raw) => !ended && people.get(raw.toLowerCase())?.state === "joined",
    isInvited: (raw) => !ended && people.get(raw.toLowerCase())?.state === "invited",
    leave: drop,
    kick: drop,
    end() {
      ended = true;
      people.clear();
    },
    participants: () => [...people.values()].map((p) => ({ ...p })),
  };
}

export type KickReason = "kicked" | "no-role" | "rate";
export type DenyReason = JoinRejection | "unknown";
export type Selection = { a: string; h: string };

export type CoeditFrame =
  | { t: "invite"; sid: string; project: string; files: string[] }
  | { t: "join"; sid: string }
  | { t: "joined"; sid: string; files: string[]; color: number; peers: CoeditPeer[] }
  | { t: "denied"; sid: string; reason: DenyReason }
  | { t: "leave"; sid: string }
  | { t: "kicked"; sid: string; reason: KickReason }
  | { t: "end"; sid: string }
  | { t: "peers"; sid: string; peers: CoeditPeer[] }
  | { t: "sv"; sid: string; doc: string; d: string }
  /** Owner: this doc was rebuilt (compacted or restored); drop yours and ask again with `sv`.
   *  `h`: sha256 (hex) of the text the new doc was built with, so an editor re-applies its
   *  unconfirmed edits only onto exactly the text it knew. */
  | { t: "reset"; sid: string; doc: string; h?: string }
  /** `q`/`e` (participant -> owner only): the update's sequence number, which the owner
   *  answers with an `ack`, and how many resets of this doc the participant had seen when it
   *  made the update (an update made before the latest reset is stale). */
  | {
      t: "up";
      sid: string;
      doc: string;
      d: string;
      part?: number;
      of?: number;
      q?: number;
      e?: number;
    }
  /** Owner -> participant: whether the participant's update `q` was taken (`ok`) or dropped
   *  (stale, made against an older doc). Every update carrying a `q` is answered, in order. */
  | { t: "ack"; sid: string; doc: string; q: number; ok: boolean }
  | { t: "cur"; sid: string; doc: string; sel: Selection[]; who?: string; color?: number };

const SID = /^[A-Za-z0-9_-]{22}$/;
const LOGIN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const PROJECT_KEY = /^[a-z0-9._-]+(?:\/[a-z0-9._-]+)+$/;
const KICK: readonly string[] = ["kicked", "no-role", "rate"];
const DENY: readonly string[] = ["ended", "not-invited", "no-role", "full", "unknown"];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const keysAre = (o: Record<string, unknown>, keys: string[]): boolean =>
  Object.keys(o).sort().join(",") === [...keys].sort().join(",");
const isSid = (v: unknown): v is string => typeof v === "string" && SID.test(v);
const isDoc = (v: unknown): v is string => validateSharedPath(v).ok;
const isB64 = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length <= max && BASE64.test(v);
const isColor = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v < COEDIT_MAX_PEOPLE;
const isLogin = (v: unknown): v is string => typeof v === "string" && LOGIN.test(v);
const isIndex = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isSeq = (v: unknown): v is number => isIndex(v) && Number.isSafeInteger(v);

export function isCoeditProjectKey(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 200 || !PROJECT_KEY.test(v)) return false;
  return !v.split("/").some((s) => s === "." || s === "..");
}

function files(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length > COEDIT_MAX_FILES || !v.every(isDoc)) return undefined;
  return new Set(v).size === v.length ? [...v] : undefined;
}

function peers(v: unknown): CoeditPeer[] | undefined {
  if (!Array.isArray(v) || v.length > COEDIT_MAX_PEOPLE) return undefined;
  const out: CoeditPeer[] = [];
  for (const p of v) {
    if (!isObject(p) || !keysAre(p, ["login", "color"]) || !isLogin(p.login) || !isColor(p.color))
      return undefined;
    out.push({ login: p.login, color: p.color });
  }
  return out;
}

function selections(v: unknown): Selection[] | undefined {
  if (!Array.isArray(v) || v.length > COEDIT_MAX_SELECTIONS) return undefined;
  const out: Selection[] = [];
  for (const s of v) {
    if (!isObject(s) || !keysAre(s, ["a", "h"])) return undefined;
    if (!isB64(s.a, MAX_RELPOS_CHARS) || !isB64(s.h, MAX_RELPOS_CHARS)) return undefined;
    out.push({ a: s.a, h: s.h });
  }
  return out;
}

function parseJson(text: string): unknown {
  if (text.length > COEDIT_MAX_FRAME_BYTES) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** One frame from the `coedit` label, or undefined for anything malformed or oversized. */
export function parseCoeditFrame(text: string): CoeditFrame | undefined {
  return frameOf(parseJson(text));
}

/** Largest binding generation an editor may use (one per bind; 2^31 is decades of binds). */
export const COEDIT_MAX_GENERATION = 2 ** 31;

/** What the local editor extension sends: a coedit frame (where `sv` and `up` may carry the
 *  binding generation `g`, which bind of the file on that connection sent it; absent: 0), or
 *  `unbind` when that binding ends. */
export type EditorFrame =
  | { f: CoeditFrame; g: number }
  | { t: "unbind"; sid: string; doc: string; g: number };

export function parseEditorFrame(text: string): EditorFrame | undefined {
  const o = parseJson(text);
  if (!isObject(o)) return undefined;
  if (o.t === "unbind") {
    if (!keysAre(o, ["t", "sid", "doc", "g"]) || !isSid(o.sid) || !isDoc(o.doc)) return undefined;
    if (!isSeq(o.g) || o.g > COEDIT_MAX_GENERATION) return undefined;
    return { t: "unbind", sid: o.sid, doc: o.doc, g: o.g };
  }
  let g = 0;
  if ("g" in o) {
    if (o.t !== "sv" && o.t !== "up") return undefined;
    if (!isSeq(o.g) || o.g < 1 || o.g > COEDIT_MAX_GENERATION) return undefined;
    g = o.g;
    delete o.g;
  }
  const f = frameOf(o);
  return f === undefined ? undefined : { f, g };
}

function frameOf(o: unknown): CoeditFrame | undefined {
  if (!isObject(o) || !isSid(o.sid)) return undefined;
  const sid = o.sid;
  switch (o.t) {
    case "join":
    case "leave":
    case "end":
      return keysAre(o, ["t", "sid"]) ? { t: o.t, sid } : undefined;
    case "invite": {
      if (!keysAre(o, ["t", "sid", "project", "files"]) || !isCoeditProjectKey(o.project))
        return undefined;
      const f = files(o.files);
      return f && { t: "invite", sid, project: o.project, files: f };
    }
    case "joined": {
      if (!keysAre(o, ["t", "sid", "files", "color", "peers"]) || !isColor(o.color))
        return undefined;
      const f = files(o.files);
      const p = peers(o.peers);
      return f && p && { t: "joined", sid, files: f, color: o.color, peers: p };
    }
    case "peers": {
      if (!keysAre(o, ["t", "sid", "peers"])) return undefined;
      const p = peers(o.peers);
      return p && { t: "peers", sid, peers: p };
    }
    case "denied":
      if (!keysAre(o, ["t", "sid", "reason"]) || typeof o.reason !== "string") return undefined;
      return DENY.includes(o.reason)
        ? { t: "denied", sid, reason: o.reason as DenyReason }
        : undefined;
    case "kicked":
      if (!keysAre(o, ["t", "sid", "reason"]) || typeof o.reason !== "string") return undefined;
      return KICK.includes(o.reason)
        ? { t: "kicked", sid, reason: o.reason as KickReason }
        : undefined;
    case "reset": {
      if (!isDoc(o.doc)) return undefined;
      if (keysAre(o, ["t", "sid", "doc"])) return { t: "reset", sid, doc: o.doc };
      if (!keysAre(o, ["t", "sid", "doc", "h"])) return undefined;
      return typeof o.h === "string" && SHA256_HEX.test(o.h)
        ? { t: "reset", sid, doc: o.doc, h: o.h }
        : undefined;
    }
    case "sv":
      if (!keysAre(o, ["t", "sid", "doc", "d"]) || !isDoc(o.doc)) return undefined;
      return isB64(o.d, COEDIT_MAX_FRAME_BYTES) ? { t: "sv", sid, doc: o.doc, d: o.d } : undefined;
    case "up": {
      const chunked = "part" in o || "of" in o;
      const sequenced = "q" in o || "e" in o;
      const keys = ["t", "sid", "doc", "d"];
      if (chunked) keys.push("part", "of");
      if (sequenced) keys.push("q", "e");
      if (!keysAre(o, keys) || !isDoc(o.doc) || !isB64(o.d, COEDIT_MAX_FRAME_BYTES))
        return undefined;
      const f: CoeditFrame & { t: "up" } = { t: "up", sid, doc: o.doc, d: o.d };
      if (chunked) {
        const { part, of } = o;
        if (!isIndex(part) || !isIndex(of) || of < 2 || of > COEDIT_MAX_CHUNKS || part >= of)
          return undefined;
        f.part = part;
        f.of = of;
      }
      if (sequenced) {
        if (!isSeq(o.q) || !isSeq(o.e)) return undefined;
        f.q = o.q;
        f.e = o.e;
      }
      return f;
    }
    case "ack":
      if (!keysAre(o, ["t", "sid", "doc", "q", "ok"]) || !isDoc(o.doc) || !isSeq(o.q))
        return undefined;
      return typeof o.ok === "boolean"
        ? { t: "ack", sid, doc: o.doc, q: o.q, ok: o.ok }
        : undefined;
    case "cur": {
      const stamped = "who" in o || "color" in o;
      const keys = stamped
        ? ["t", "sid", "doc", "sel", "who", "color"]
        : ["t", "sid", "doc", "sel"];
      if (!keysAre(o, keys) || !isDoc(o.doc)) return undefined;
      const sel = selections(o.sel);
      if (sel === undefined) return undefined;
      if (!stamped) return { t: "cur", sid, doc: o.doc, sel };
      if (!isLogin(o.who) || !isColor(o.color)) return undefined;
      return { t: "cur", sid, doc: o.doc, sel, who: o.who, color: o.color };
    }
    default:
      return undefined;
  }
}

export type CoeditRateLimiter = { take(now: number): boolean };

/** A token bucket: `perSec` frames a second, bursting to the same number. */
export function createCoeditRateLimiter(opts: { perSec: number }): CoeditRateLimiter {
  let tokens = opts.perSec;
  let last: number | undefined;
  return {
    take(now) {
      if (last !== undefined && now > last) {
        tokens = Math.min(opts.perSec, tokens + ((now - last) * opts.perSec) / 1000);
      }
      if (last === undefined || now > last) last = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}

/** The single replacement turning `from` into `to`: common prefix and suffix kept. */
export function minimalReplace(
  from: string,
  to: string,
): { index: number; remove: number; insert: string } {
  let p = 0;
  const max = Math.min(from.length, to.length);
  while (p < max && from.charCodeAt(p) === to.charCodeAt(p)) p++;
  // Never split a surrogate pair: back off onto its high half.
  if (p > 0 && isHigh(from.charCodeAt(p - 1))) p--;
  let s = 0;
  while (s < max - p && from.charCodeAt(from.length - 1 - s) === to.charCodeAt(to.length - 1 - s))
    s++;
  if (s > 0 && isLow(from.charCodeAt(from.length - s))) s--;
  return { index: p, remove: from.length - p - s, insert: to.slice(p, to.length - s) };
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
