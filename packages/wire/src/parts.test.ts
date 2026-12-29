import { describe, expect, it } from "vitest";
import {
  callInParts,
  createParts,
  cutParts,
  fitsFrame,
  MAX_PARTED_CHARS,
  PART_CHANNEL,
  PART_CHARS,
  utf8Length,
  WHOLE_CHARS,
} from "./parts.js";
import { COPY_CHUNK_BASE64 } from "./project-copy.js";
import { MAX_SETUP_FILE_BYTES } from "./phone-secrets.js";
import { MAX_TEXT_FRAME_BYTES } from "./protocol.js";

const isChannel = (ch: unknown): ch is string => typeof ch === "string" && ch.includes(":");

/** A bridge with one handler; every frame it is sent is measured. */
function bridge(handle: (ch: string, a: unknown[]) => unknown, now = () => 0) {
  const parts = createParts(now, 64);
  const frames: { ch: string; bytes: number }[] = [];
  const bad = (code: string) => ({ ok: false as const, error: { kind: "remote", code } });
  const call = async (ch: string, a: unknown[]) => {
    const text = JSON.stringify({ t: "req", id: 999_999, ch, a });
    frames.push({ ch, bytes: utf8Length(text) });
    const args = (JSON.parse(text) as { a: unknown[] }).a;
    if (ch === PART_CHANNEL) {
      const taken = parts.take(args[0], isChannel);
      if (taken.kind === "refused") return bad(taken.code);
      if (taken.kind === "more") return { ok: true as const, value: taken };
      return { ok: true as const, value: parts.answer(handle(taken.ch, taken.a)) };
    }
    if (ch === "rpc:rest") {
      const part = parts.rest(args[0], args[1]);
      return part === undefined ? bad("bad-request") : { ok: true as const, value: part };
    }
    return { ok: true as const, value: handle(ch, args) };
  };
  return { call, frames, parts };
}

const echo = (_ch: string, a: unknown[]) => a;

describe("callInParts", () => {
  it.each([
    ["a file just past what one frame holds", "A".repeat(1_217_436)],
    ["the largest setup file", "A".repeat(Math.ceil(MAX_SETUP_FILE_BYTES / 3) * 4)],
    ["Arabic", "مرحبا ".repeat(120_000)],
    ["characters of two halves", `a${"😀".repeat(400_000)}`],
    ["what JSON escapes", '"\\\n\u0001'.repeat(150_000)],
  ])("carries %s there and back unchanged, in frames that fit", async (_name, data) => {
    const { call, frames } = bridge(echo);
    const result = await callInParts(call, "secrets:put", [{ data }], undefined, true);
    expect(result.ok && (result.value as [{ data: string }])[0].data === data).toBe(true);
    expect(frames.length).toBeGreaterThan(2);
    expect(Math.max(...frames.map((frame) => frame.bytes))).toBeLessThanOrEqual(
      MAX_TEXT_FRAME_BYTES,
    );
  });

  it("sends a small request, and a project's own chunk, in one frame", async () => {
    const { call, frames } = bridge(() => null);
    await callInParts(call, "secrets:state", ["x"], undefined, true);
    const chunk = "A".repeat(COPY_CHUNK_BASE64);
    await callInParts(call, "copy:receiveAppend", ["id", 0, chunk], undefined, true);
    expect(frames).toHaveLength(2);
  });

  it("asks an older bridge as before, and never sends it a frame that is too long", async () => {
    const { call, frames } = bridge(echo);
    expect(await callInParts(call, "a:b", [1], undefined, false)).toEqual({ ok: true, value: [1] });
    const long = ["A".repeat(MAX_TEXT_FRAME_BYTES)];
    expect(await callInParts(call, "a:b", long, undefined, false)).toEqual({
      ok: false,
      error: { kind: "unsupported" },
    });
    expect(frames.map((frame) => frame.ch)).toEqual(["a:b"]);
  });

  it("asks to be run again when the connection changed on the way", async () => {
    for (const lostAt of [2, 6]) {
      let handled = 0;
      const { call, parts } = bridge((_ch, a) => {
        handled += 1;
        return a;
      });
      let calls = 0;
      const dropping = async (ch: string, a: unknown[]) => {
        calls += 1;
        if (calls === lostAt) parts.clear();
        return call(ch, a);
      };
      const args = ["A".repeat(PART_CHARS * 3)];
      expect(await callInParts(dropping, "a:b", args, undefined, true)).toEqual({
        ok: false,
        error: { kind: "offline" },
      });
      expect(handled).toBe(lostAt === 2 ? 0 : 1);
    }
  });

  it("refuses what is past the limit without sending it", async () => {
    const { call, frames } = bridge(echo);
    const result = await callInParts(call, "a:b", ["A".repeat(MAX_PARTED_CHARS)], undefined, true);
    expect(result).toEqual({ ok: false, error: { kind: "unsupported" } });
    expect(frames).toEqual([]);
  });
});

describe("createParts", () => {
  const part = (id: number, i: number, n: number, d = "x", ch = "a:b") => ({ id, ch, i, n, d });

  it("refuses parts out of order, repeated, of another request, or that are not JSON", () => {
    const parts = createParts(() => 0, 64);
    const bad = { kind: "refused", code: "bad-request" };
    expect(parts.take(part(1, 1, 3), isChannel)).toEqual(bad);
    parts.take(part(2, 0, 3), isChannel);
    expect(parts.take(part(2, 2, 3), isChannel)).toEqual(bad);
    parts.take(part(3, 0, 3), isChannel);
    expect(parts.take(part(3, 1, 3, "x", "c:d"), isChannel)).toEqual(bad);
    expect(parts.take(part(4, 0, 1, "{"), isChannel)).toEqual(bad);
    expect(parts.take(part(5, 0, 1, '{"a":1}'), isChannel)).toEqual(bad);
    for (const odd of [
      undefined,
      null,
      1,
      {},
      part(-1, 0, 1),
      part(6, 0, 0),
      part(6, 0, 1, "[]", "x"),
    ]) {
      expect(parts.take(odd, isChannel)).toEqual(bad);
    }
  });

  it("keeps several at once apart", () => {
    const parts = createParts(() => 0, 64);
    parts.take(part(1, 0, 2, "[1"), isChannel);
    parts.take(part(2, 0, 2, "[2"), isChannel);
    expect(parts.take(part(1, 1, 2, ",1]"), isChannel)).toEqual({
      kind: "call",
      ch: "a:b",
      a: [1, 1],
    });
    expect(parts.take(part(2, 1, 2, ",2]"), isChannel)).toEqual({
      kind: "call",
      ch: "a:b",
      a: [2, 2],
    });
  });

  it("holds only so much, and lets go of what was left", () => {
    let now = 0;
    const parts = createParts(() => now, 64);
    const kinds = Array.from({ length: 12 }, (_, id) => parts.take(part(id, 0, 2), isChannel).kind);
    expect(kinds).toContain("refused");
    now = 60_001;
    expect(parts.take(part(50, 0, 2), isChannel).kind).toBe("more");
  });

  it("gives each part of an answer until the last was read", () => {
    const parts = createParts(() => 0, 64);
    const answer = parts.answer("A".repeat(WHOLE_CHARS)) as { rest: number; n: number };
    expect(answer.n).toBe(2);
    expect(parts.rest(answer.rest, 0)).toHaveLength(PART_CHARS);
    expect(parts.rest(answer.rest, 0)).toHaveLength(PART_CHARS);
    expect(parts.rest(answer.rest, 1)).toBeDefined();
    expect(parts.rest(answer.rest, 1)).toBeUndefined();
    expect(parts.rest("x", 0)).toBeUndefined();
  });
});

it("measures and cuts as UTF-8 does", () => {
  for (const text of ["", "abc", "é", "مرحبا", "😀a😀", "\ud800"]) {
    expect(utf8Length(text)).toBe(new TextEncoder().encode(text).length);
  }
  expect(cutParts("a😀b", 2)).toEqual(["a", "😀", "b"]);
  expect(fitsFrame("é".repeat(MAX_TEXT_FRAME_BYTES / 2))).toBe(true);
  expect(fitsFrame(`${"é".repeat(MAX_TEXT_FRAME_BYTES / 2)}a`)).toBe(false);
});
