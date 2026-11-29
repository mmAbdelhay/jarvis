// Yjs plumbing for live co-editing (B4): what a remote update may contain, base64 framing,
// chunking big updates under the frame cap and putting them back together. Every shared file is
// one Y.Doc holding one root Y.Text named "t"; an update that touches anything else (another root,
// a nested type, maps, embeds, formatting, subdocs) is refused before it reaches a doc.
import { COEDIT_CHUNK_BYTES, COEDIT_MAX_CHUNKS, COEDIT_MAX_DOC_BYTES } from "@jarvis/core";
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
 *  relay over ordered channels never produces them, so they are dropped and reported. */
export function applyChecked(
  doc: Y.Doc,
  update: Uint8Array,
  origin: unknown,
): { pending: boolean } {
  Y.applyUpdate(doc, update, origin);
  const pending = doc.store.pendingStructs !== null || doc.store.pendingDs !== null;
  if (pending) {
    doc.store.pendingStructs = null;
    doc.store.pendingDs = null;
  }
  return { pending };
}

export function textOf(doc: Y.Doc): Y.Text {
  return doc.getText(TEXT_KEY);
}

/** Room left under the doc cap for an update that inserts `inserted` characters. */
export function fitsDocCap(doc: Y.Doc, inserted: number, updateBytes: number): boolean {
  return textOf(doc).length + inserted + updateBytes <= COEDIT_MAX_DOC_BYTES;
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
export function createReassembler(): {
  push(doc: string, c: UpChunk): Uint8Array | undefined | "bad";
  clear(): void;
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
      if (cur.bytes > COEDIT_MAX_DOC_BYTES + COEDIT_CHUNK_BYTES) {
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
    clear: () => open.clear(),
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
