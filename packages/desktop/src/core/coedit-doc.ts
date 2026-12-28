// Yjs plumbing for live co-editing (B4): what a remote update may contain, base64 framing,
// chunking big updates under the frame cap and putting them back together. Every shared file is
// one Y.Doc holding one root Y.Text named "t"; an update that touches anything else (another root,
// a nested type, maps, embeds, formatting, subdocs) is refused before it reaches a doc.
import { COEDIT_CHUNK_BYTES, COEDIT_MAX_CHUNKS, COEDIT_MAX_DOC_BYTES } from "@jarvis/core";

export { minimalReplace } from "@jarvis/core";
import * as Y from "yjs";

export const TEXT_KEY = "t";
/** yjs content refs (structs/Item.js contentRefs): only plain text and its tombstones. */
const CONTENT_DELETED = 1;
const CONTENT_STRING = 4;

export type UpdateCheck =
  | { ok: true; inserted: number; clients: Set<number> }
  | { ok: false; reason: "malformed" | "content" };

/** Structural check of a V1 update: decodable, and every struct is text in the root "t". */
export function checkUpdate(update: Uint8Array): UpdateCheck {
  let decoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  let inserted = 0;
  const clients = new Set<number>();
  for (const s of decoded.structs) {
    clients.add(s.id.client);
    if (!(s instanceof Y.Item)) continue; // GC and Skip carry no content
    const ref = s.content.getRef();
    if (ref !== CONTENT_STRING && ref !== CONTENT_DELETED) return { ok: false, reason: "content" };
    if (s.parentSub !== null) return { ok: false, reason: "content" };
    // With no origins the parent is spelled out: it must be the root text itself.
    const parent: unknown = s.parent;
    if (parent !== null && parent !== TEXT_KEY) return { ok: false, reason: "content" };
    if (ref === CONTENT_STRING) inserted += s.length;
  }
  return { ok: true, inserted, clients };
}

/** Applies a checked update. Structs whose dependencies are missing are not kept waiting: a
 *  relay over ordered channels never produces them, so they are dropped and reported. A throw
 *  from Yjs is caught: the doc may then hold part of the update, and the caller must rebuild it
 *  (`threw`). */
export function applyChecked(
  doc: Y.Doc,
  update: Uint8Array,
  origin: unknown,
): { ok: true; pending: boolean } | { ok: false; threw: true } {
  try {
    Y.applyUpdate(doc, update, origin);
  } catch {
    return { ok: false, threw: true };
  }
  const pending = doc.store.pendingStructs !== null || doc.store.pendingDs !== null;
  if (pending) {
    doc.store.pendingStructs = null;
    doc.store.pendingDs = null;
  }
  return { ok: true, pending };
}

/** Whether `doc` holds all the history `update` builds on. `doc` is left as it is. */
export function fits(doc: Y.Doc, update: Uint8Array): boolean {
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
    const r = applyChecked(scratch, update, undefined);
    return r.ok && !r.pending;
  } catch {
    return false;
  } finally {
    scratch.destroy();
  }
}

/** The text an update inserts, read without the doc it was made against. */
export function insertedText(update: Uint8Array): string {
  try {
    return Y.decodeUpdate(update)
      .structs.map((s) =>
        "content" in s && s.content instanceof Y.ContentString ? s.content.str : "",
      )
      .join("");
  } catch {
    return "";
  }
}

/** Bytes of a doc's full encoded state, or undefined when Yjs throws. */
export function encodedSize(doc: Y.Doc): number | undefined {
  try {
    return Y.encodeStateAsUpdate(doc).byteLength;
  } catch {
    return undefined;
  }
}

/** Keeps an upper estimate of a doc's encoded size cheap: every update adds its own length,
 *  and the exact size is measured only when the estimate nears the cap (or on `measure`). */
export type SizeTracker = {
  /** Room for `bytes` more under `cap`, measuring exactly when the estimate says no. */
  fits(bytes: number, cap: number): boolean;
  /** Call from the doc's "update" handler. */
  grew(bytes: number): void;
  measure(): number | undefined;
  /** The exact size, measured by the caller. */
  set(bytes: number): void;
  readonly estimate: number;
};

export function sizeTracker(doc: Y.Doc): SizeTracker {
  let est = encodedSize(doc) ?? 0;
  return {
    fits(bytes, cap) {
      if (est + bytes <= cap) return true;
      const exact = encodedSize(doc);
      if (exact === undefined) return false;
      est = exact;
      return est + bytes <= cap;
    },
    grew(bytes) {
      est += bytes;
    },
    measure() {
      const exact = encodedSize(doc);
      if (exact !== undefined) est = exact;
      return exact;
    },
    set(bytes) {
      est = bytes;
    },
    get estimate() {
      return est;
    },
  };
}

/** A doc compacts when its history outweighs its text this many times (and the minimum). */
export const COMPACT_RATIO = 4;
export const COMPACT_MIN_BYTES = 64 * 1024;

export function needsCompaction(
  encoded: number,
  textChars: number,
  minBytes: number = COMPACT_MIN_BYTES,
): boolean {
  return encoded > minBytes && encoded > COMPACT_RATIO * Math.max(textChars, 1);
}

/** The Yjs client ids present in a doc (its state vector's keys). */
export function clientsOf(doc: Y.Doc): Set<number> {
  return new Set(doc.store.clients.keys());
}

export function textOf(doc: Y.Doc): Y.Text {
  return doc.getText(TEXT_KEY);
}

export const toB64 = (u: Uint8Array): string => Buffer.from(u).toString("base64");
export const fromB64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"));

export type UpChunk = { d: string; part?: number; of?: number };

/** One update as `up` payloads, each under COEDIT_CHUNK_BYTES of raw bytes. */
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

/** Puts chunked `up` frames back together, per doc. Parts must arrive in order; anything else
 *  (a gap, a changed count, too many bytes) throws the partial update away. */
export function createReassembler(maxBytes: number = COEDIT_MAX_DOC_BYTES): {
  push(doc: string, c: UpChunk): Uint8Array | undefined | "bad";
  /** Drops the partial upload of `doc`, or of every doc. */
  clear(doc?: string): void;
} {
  const open = new Map<string, { of: number; next: number; parts: Uint8Array[]; bytes: number }>();
  return {
    push(doc, c) {
      const bytes = fromB64(c.d);
      if (c.part === undefined || c.of === undefined) {
        if (open.delete(doc)) return "bad";
        return bytes;
      }
      if (c.of > COEDIT_MAX_CHUNKS) return "bad";
      let cur = open.get(doc);
      if (c.part === 0) {
        if (cur !== undefined) open.delete(doc);
        cur = { of: c.of, next: 0, parts: [], bytes: 0 };
        open.set(doc, cur);
      }
      if (cur === undefined || cur.of !== c.of || cur.next !== c.part) {
        open.delete(doc);
        return "bad";
      }
      cur.parts.push(bytes);
      cur.bytes += bytes.byteLength;
      cur.next += 1;
      if (cur.bytes > maxBytes + COEDIT_CHUNK_BYTES) {
        open.delete(doc);
        return "bad";
      }
      if (cur.next < cur.of) return undefined;
      open.delete(doc);
      const out = new Uint8Array(cur.bytes);
      let at = 0;
      for (const p of cur.parts) {
        out.set(p, at);
        at += p.byteLength;
      }
      return out;
    },
    clear(doc) {
      if (doc === undefined) open.clear();
      else open.delete(doc);
    },
  };
}
