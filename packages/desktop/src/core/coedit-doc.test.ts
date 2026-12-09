import { COEDIT_CHUNK_BYTES } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  applyChecked,
  checkUpdate,
  chunkUpdate,
  createReassembler,
  minimalReplace,
  needsCompaction,
  sizeTracker,
} from "./coedit-doc.js";

const capture = (doc: Y.Doc, fn: () => void): Uint8Array => {
  let out: Uint8Array = new Uint8Array();
  doc.once("update", (u: Uint8Array) => {
    out = u;
  });
  fn();
  return out;
};

describe("checkUpdate", () => {
  it("accepts text inserts and deletes in the root text", () => {
    const d = new Y.Doc();
    const ins = capture(d, () => d.getText("t").insert(0, "hello"));
    expect(checkUpdate(ins)).toMatchObject({ ok: true, inserted: 5 });
    const del = capture(d, () => d.getText("t").delete(0, 2));
    expect(checkUpdate(del)).toMatchObject({ ok: true, inserted: 0 });
  });

  it("refuses other roots, maps, formatting, embeds and garbage", () => {
    const d = new Y.Doc();
    expect(checkUpdate(capture(d, () => d.getText("x").insert(0, "a")))).toEqual({
      ok: false,
      reason: "content",
    });
    expect(checkUpdate(capture(d, () => d.getMap("t2").set("a", 1))).ok).toBe(false);
    d.getText("t").insert(0, "ab");
    expect(checkUpdate(capture(d, () => d.getText("t").format(0, 1, { bold: true }))).ok).toBe(
      false,
    );
    expect(checkUpdate(capture(d, () => d.getText("t").insertEmbed(0, { x: 1 }))).ok).toBe(false);
    expect(checkUpdate(new Uint8Array([200, 1, 2, 3]))).toMatchObject({ ok: false });
  });

  it("drops structs whose history is missing instead of keeping them pending", () => {
    const a = new Y.Doc();
    a.getText("t").insert(0, "one");
    const second = capture(a, () => a.getText("t").insert(3, "two"));
    const b = new Y.Doc();
    expect(applyChecked(b, second, null)).toEqual({ ok: true, pending: true });
    expect(b.store.pendingStructs).toBeNull();
  });
});

describe("chunking", () => {
  it("round-trips a big update through in-order parts and rejects gaps", () => {
    const d = new Y.Doc();
    const u = capture(d, () => d.getText("t").insert(0, "x".repeat(COEDIT_CHUNK_BYTES * 2 + 10)));
    const parts = chunkUpdate(u);
    expect(parts).toHaveLength(3);
    const r = createReassembler();
    expect(r.push("a", parts[0] as never)).toBeUndefined();
    expect(r.push("a", parts[1] as never)).toBeUndefined();
    expect(r.push("a", parts[2] as never)).toEqual(u);
    expect(r.push("a", parts[0] as never)).toBeUndefined();
    expect(r.push("a", parts[2] as never)).toBe("bad");
  });
});

describe("minimalReplace", () => {
  it("keeps the common prefix and suffix", () => {
    expect(minimalReplace("hello world", "hello there world")).toEqual({
      index: 6,
      remove: 0,
      insert: "there ",
    });
    expect(minimalReplace("abc", "abc")).toEqual({ index: 3, remove: 0, insert: "" });
  });

  it("never splits a surrogate pair", () => {
    const r = minimalReplace("a😀b", "a😃b");
    expect(r.index).toBe(1);
    expect(r.remove).toBe(2);
  });
});

describe("size tracking", () => {
  it("estimates high and measures exactly only when the estimate says no", () => {
    const doc = new Y.Doc();
    const size = sizeTracker(doc);
    doc.on("update", (u: Uint8Array) => size.grew(u.byteLength));
    for (let i = 0; i < 50; i++) {
      doc.getText("t").insert(0, "x".repeat(100));
      doc.getText("t").delete(0, 100);
    }
    const exact = Y.encodeStateAsUpdate(doc).byteLength;
    expect(size.estimate).toBeGreaterThan(exact);
    expect(size.fits(10, size.estimate + 10)).toBe(true);
    expect(size.fits(10, exact + 10)).toBe(true);
    expect(size.estimate).toBe(exact);
    expect(size.fits(11, exact + 10)).toBe(false);
  });

  it("compacts only when history outweighs the text, past a minimum", () => {
    expect(needsCompaction(64 * 1024, 0)).toBe(false);
    expect(needsCompaction(100 * 1024, 10)).toBe(true);
    expect(needsCompaction(100 * 1024, 30 * 1024)).toBe(false);
  });

  it("a reassembler refuses more than its byte cap", () => {
    const big = new Uint8Array(COEDIT_CHUNK_BYTES * 3);
    const r = createReassembler(COEDIT_CHUNK_BYTES);
    let out: ReturnType<typeof r.push> | undefined;
    for (const c of chunkUpdate(big)) out = r.push("a", c);
    expect(out).toBe("bad");
    const roomy = createReassembler(COEDIT_CHUNK_BYTES * 4);
    for (const c of chunkUpdate(big)) out = roomy.push("a", c);
    expect(out).toEqual(big);
  });
});
