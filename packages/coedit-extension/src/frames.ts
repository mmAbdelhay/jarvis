// What the Jarvis daemon sends this extension over the loopback socket, checked before use, and
// the chunking of big Yjs updates under the frame cap (same scheme as the daemon's coedit-doc).
import {
  COEDIT_CHUNK_BYTES,
  COEDIT_MAX_CHUNKS,
  COEDIT_MAX_FILES,
  COEDIT_MAX_GENERATION,
  COEDIT_MAX_PEOPLE,
  COEDIT_MAX_SYNC_BYTES,
  type CoeditFrame,
  type CoeditPeer,
  parseCoeditFrame,
  validateSharedPath,
} from "@jarvis/core";

export type EditorSession = {
  sid: string;
  root: string;
  files: string[];
  role: "owner" | "participant";
  me: CoeditPeer;
  peers: CoeditPeer[];
};

export type FromDaemon =
  | { t: "ready" }
  | { t: "sessions"; sessions: EditorSession[] }
  | Extract<CoeditFrame, { t: "up" | "cur" | "end" | "reset" }>
  /** The daemon did not take this editor's edit to `doc` (it stays unshared). */
  | { t: "error"; sid: string; doc: string; reason: EditRefusal }
  /** The daemon's answer to each complete `up` from this editor, in order per binding
   *  generation `g`: taken (`ok`, the doc's revision after it) or dropped as stale (made
   *  against a doc since rebuilt). A stale one may carry the edit's text, the daemon's text
   *  just before and after it (kept if its binding is gone by the time it lands). */
  | {
      t: "ack";
      sid: string;
      doc: string;
      rev: number;
      ok: boolean;
      g: number;
      before?: string;
      after?: string;
    }
  /** An edit of binding `g` (an earlier, closed binding of the file; 0: another connection's)
   *  the owner dropped: the daemon's text just before and after it. */
  | { t: "lost"; sid: string; doc: string; g: number; before: string; after: string }
  /** Too many of binding `g`'s edits wait on the owner: its next ones are not taken. */
  | { t: "busy"; sid: string; doc: string; g: number }
  /** The answer to binding `g`'s `sv` follows: updates of `doc` before this were sent to an
   *  earlier binding. */
  | { t: "state"; sid: string; doc: string; g: number };

export type EditRefusal = "too-large" | "claims" | "refused" | "error";
const REFUSALS: readonly string[] = ["too-large", "claims", "refused", "error"];

const MAX_SESSIONS = 16;
const MAX_ROOT_CHARS = 4096;
const SID = /^[A-Za-z0-9_-]{22}$/;
const LOGIN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const keysAre = (o: Record<string, unknown>, keys: string[]): boolean =>
  Object.keys(o).sort().join(",") === [...keys].sort().join(",");
const sidDoc = (o: Record<string, unknown>): boolean =>
  typeof o.sid === "string" && SID.test(o.sid) && validateSharedPath(o.doc).ok;
const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isGen = (v: unknown): v is number => isCount(v) && v <= COEDIT_MAX_GENERATION;
/** A lost edit's text: a shared file's, so within the doc sanity cap. */
const isText = (v: unknown): v is string =>
  typeof v === "string" && v.length <= COEDIT_MAX_SYNC_BYTES;

function peer(v: unknown): CoeditPeer | undefined {
  if (!isObject(v) || typeof v.login !== "string" || !LOGIN.test(v.login)) return undefined;
  const c = v.color;
  if (typeof c !== "number" || !Number.isInteger(c) || c < 0 || c >= COEDIT_MAX_PEOPLE)
    return undefined;
  return { login: v.login, color: c };
}

function session(v: unknown): EditorSession | undefined {
  if (!isObject(v) || typeof v.sid !== "string" || !SID.test(v.sid)) return undefined;
  if (typeof v.root !== "string" || v.root.length > MAX_ROOT_CHARS || v.root.includes("\0"))
    return undefined;
  if (v.role !== "owner" && v.role !== "participant") return undefined;
  if (!Array.isArray(v.files) || v.files.length > COEDIT_MAX_FILES) return undefined;
  const files: string[] = [];
  for (const f of v.files) {
    if (!validateSharedPath(f).ok) return undefined;
    files.push(f as string);
  }
  const me = peer(v.me);
  if (me === undefined || !Array.isArray(v.peers) || v.peers.length > COEDIT_MAX_PEOPLE)
    return undefined;
  const peers: CoeditPeer[] = [];
  for (const p of v.peers) {
    const ok = peer(p);
    if (ok === undefined) return undefined;
    peers.push(ok);
  }
  return { sid: v.sid, root: v.root, files, role: v.role, me, peers };
}

export function parseFromDaemon(text: string): FromDaemon | undefined {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(o)) return undefined;
  if (o.t === "ready") return { t: "ready" };
  if (o.t === "sessions") {
    if (!Array.isArray(o.sessions) || o.sessions.length > MAX_SESSIONS) return undefined;
    const out: EditorSession[] = [];
    for (const s of o.sessions) {
      const ok = session(s);
      if (ok === undefined) return undefined;
      out.push(ok);
    }
    return { t: "sessions", sessions: out };
  }
  if (o.t === "error") {
    const keys = Object.keys(o);
    if (keys.length !== 4 || !["t", "sid", "doc", "reason"].every((k) => k in o)) return undefined;
    if (typeof o.sid !== "string" || !SID.test(o.sid)) return undefined;
    if (!validateSharedPath(o.doc).ok || typeof o.reason !== "string") return undefined;
    if (!REFUSALS.includes(o.reason)) return undefined;
    return { t: "error", sid: o.sid, doc: o.doc as string, reason: o.reason as EditRefusal };
  }
  if (o.t === "ack") {
    const base = ["t", "sid", "doc", "rev", "ok", "g"];
    const intent = keysAre(o, [...base, "before", "after"]);
    if ((!intent && !keysAre(o, base)) || !sidDoc(o)) return undefined;
    if (!isCount(o.rev) || !isGen(o.g) || typeof o.ok !== "boolean") return undefined;
    const ack = {
      t: "ack",
      sid: o.sid as string,
      doc: o.doc as string,
      rev: o.rev,
      ok: o.ok,
      g: o.g,
    } as const;
    if (!intent) return ack;
    if (o.ok || !isText(o.before) || !isText(o.after)) return undefined;
    return { ...ack, before: o.before, after: o.after };
  }
  if (o.t === "lost") {
    if (!keysAre(o, ["t", "sid", "doc", "g", "before", "after"]) || !sidDoc(o)) return undefined;
    if (!isGen(o.g) || !isText(o.before) || !isText(o.after)) return undefined;
    return {
      t: "lost",
      sid: o.sid as string,
      doc: o.doc as string,
      g: o.g,
      before: o.before,
      after: o.after,
    };
  }
  if (o.t === "state") {
    if (!keysAre(o, ["t", "sid", "doc", "g"]) || !sidDoc(o) || !isGen(o.g)) return undefined;
    return { t: "state", sid: o.sid as string, doc: o.doc as string, g: o.g };
  }
  if (o.t === "busy") {
    if (!keysAre(o, ["t", "sid", "doc", "g"]) || !sidDoc(o) || !isGen(o.g)) return undefined;
    return { t: "busy", sid: o.sid as string, doc: o.doc as string, g: o.g };
  }
  const f = parseCoeditFrame(text);
  return f !== undefined && (f.t === "up" || f.t === "cur" || f.t === "end" || f.t === "reset")
    ? f
    : undefined;
}

export const toB64 = (u: Uint8Array): string => Buffer.from(u).toString("base64");
export const fromB64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"));

export type UpChunk = { d: string; part?: number; of?: number };

export function chunkUpdate(update: Uint8Array): UpChunk[] {
  if (update.byteLength <= COEDIT_CHUNK_BYTES) return [{ d: toB64(update) }];
  const of = Math.ceil(update.byteLength / COEDIT_CHUNK_BYTES);
  const out: UpChunk[] = [];
  for (let part = 0; part < of; part++) {
    const slice = update.subarray(part * COEDIT_CHUNK_BYTES, (part + 1) * COEDIT_CHUNK_BYTES);
    out.push({ d: toB64(slice), part, of });
  }
  return out;
}

/** Joins chunked `up` frames per doc key; a gap or an oversized total drops the partial. A full
 *  state may exceed the 4 MiB edit cap, so the sanity cap is COEDIT_MAX_SYNC_BYTES. */
export function createReassembler(): {
  push(key: string, c: UpChunk): Uint8Array | undefined;
  clear(key: string): void;
} {
  const open = new Map<string, { of: number; parts: Uint8Array[]; bytes: number }>();
  return {
    clear(key) {
      open.delete(key);
    },
    push(key, c) {
      const bytes = fromB64(c.d);
      if (c.part === undefined || c.of === undefined) {
        open.delete(key);
        return bytes;
      }
      if (c.of > COEDIT_MAX_CHUNKS) return undefined;
      let cur = open.get(key);
      if (c.part === 0) {
        cur = { of: c.of, parts: [], bytes: 0 };
        open.set(key, cur);
      }
      if (cur === undefined || cur.of !== c.of || cur.parts.length !== c.part) {
        open.delete(key);
        return undefined;
      }
      cur.parts.push(bytes);
      cur.bytes += bytes.byteLength;
      if (cur.bytes > COEDIT_MAX_SYNC_BYTES + COEDIT_CHUNK_BYTES) {
        open.delete(key);
        return undefined;
      }
      if (cur.parts.length < cur.of) return undefined;
      open.delete(key);
      const out = new Uint8Array(cur.bytes);
      let at = 0;
      for (const p of cur.parts) {
        out.set(p, at);
        at += p.byteLength;
      }
      return out;
    },
  };
}
