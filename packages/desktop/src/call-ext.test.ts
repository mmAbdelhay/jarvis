import { describe, expect, it } from "vitest";
import {
  CAPTION_LIFETIME_MS,
  createCaptionBoard,
  createHandTracker,
  createRateLimiter,
  encodeExtMessage,
  HAND_SPEECH_MS,
  MAX_CAPTION_CHARS,
  MAX_EXT_BYTES,
  parseExtMessage,
  REACTIONS,
  reactionLimiter,
} from "./call-ext.js";

const cap = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ t: "cap", id: 1, final: false, text: "hello", lang: "en", ...over });

describe("parseExtMessage", () => {
  it("accepts every reaction in the picker and nothing else", () => {
    for (const e of REACTIONS)
      expect(parseExtMessage(JSON.stringify({ t: "react", e }))).toEqual({ t: "react", e });
    expect(parseExtMessage(JSON.stringify({ t: "react", e: "💣" }))).toBeUndefined();
    expect(parseExtMessage(JSON.stringify({ t: "react", e: "👍", x: 1 }))).toBeUndefined();
  });

  it("accepts a hand and rejects a non-boolean", () => {
    expect(parseExtMessage('{"t":"hand","up":true}')).toEqual({ t: "hand", up: true });
    expect(parseExtMessage('{"t":"hand","up":"yes"}')).toBeUndefined();
  });

  it("accepts a caption segment and cleans its text", () => {
    expect(parseExtMessage(cap({ text: "  hi‮   there\n" }))).toEqual({
      t: "cap",
      id: 1,
      final: false,
      text: "hi there",
      lang: "en",
    });
    expect(parseExtMessage(cap({ lang: "ar-EG" }))).toMatchObject({ lang: "ar-EG" });
    expect(parseExtMessage(cap({ lang: "auto" }))).toMatchObject({ lang: "auto" });
  });

  it("rejects malformed captions", () => {
    expect(parseExtMessage(cap({ id: -1 }))).toBeUndefined();
    expect(parseExtMessage(cap({ id: 1.5 }))).toBeUndefined();
    expect(parseExtMessage(cap({ text: "   " }))).toBeUndefined();
    expect(parseExtMessage(cap({ lang: "x".repeat(40) }))).toBeUndefined();
    expect(parseExtMessage(cap({ lang: "en<script>" }))).toBeUndefined();
    expect(parseExtMessage(cap({ final: "no" }))).toBeUndefined();
  });

  it("caps text length and message size", () => {
    expect(parseExtMessage(cap({ text: "a".repeat(MAX_CAPTION_CHARS) }))).toBeDefined();
    expect(parseExtMessage(cap({ text: "a".repeat(MAX_CAPTION_CHARS + 1) }))).toBeUndefined();
    expect(
      parseExtMessage(`{"t":"hand","up":true,"pad":"${"x".repeat(MAX_EXT_BYTES)}"}`),
    ).toBeUndefined();
    // 320 four-byte characters pass the character cap but not the byte cap.
    expect(parseExtMessage(cap({ text: "𝒜".repeat(MAX_CAPTION_CHARS) }))).toBeUndefined();
  });

  it("rejects non-strings, bad JSON and unknown kinds", () => {
    expect(parseExtMessage(new Uint8Array(3))).toBeUndefined();
    expect(parseExtMessage("{")).toBeUndefined();
    expect(parseExtMessage("[]")).toBeUndefined();
    expect(parseExtMessage('{"t":"who"}')).toBeUndefined();
  });
});

describe("encodeExtMessage", () => {
  it("round-trips and refuses what the parser would refuse", () => {
    const m = { t: "cap", id: 3, final: true, text: "ok", lang: "en" } as const;
    expect(parseExtMessage(encodeExtMessage(m))).toEqual(m);
    expect(() => encodeExtMessage({ ...m, text: "" })).toThrow();
  });
});

describe("rate limit", () => {
  it("allows 5 reactions per 3 s and recovers", () => {
    let t = 0;
    const lim = reactionLimiter(() => t);
    for (let i = 0; i < 5; i++) expect(lim.allow()).toBe(true);
    expect(lim.allow()).toBe(false);
    t = 2_999;
    expect(lim.allow()).toBe(false);
    t = 3_000;
    expect(lim.allow()).toBe(true);
  });

  it("does not count refused attempts", () => {
    let t = 0;
    const lim = createRateLimiter(1, 100, () => t);
    expect(lim.allow()).toBe(true);
    t = 50;
    expect(lim.allow()).toBe(false);
    t = 100;
    expect(lim.allow()).toBe(true);
  });
});

describe("hand tracker", () => {
  it("raises, lowers and orders by time raised", () => {
    const h = createHandTracker();
    h.raise("b", 2);
    h.raise("a", 1);
    expect(h.raised()).toEqual(["a", "b"]);
    h.raise("a", 9);
    expect(h.raised()).toEqual(["a", "b"]);
    h.lower("a");
    expect(h.isUp("a")).toBe(false);
  });

  it("lowers after sustained speech only", () => {
    const h = createHandTracker();
    h.raise("a", 0);
    expect(h.speech("a", true, 100)).toBe(false);
    expect(h.speech("a", true, 100 + HAND_SPEECH_MS - 1)).toBe(false);
    expect(h.speech("a", false, 100 + HAND_SPEECH_MS)).toBe(false); // a pause resets
    expect(h.speech("a", true, 5_000)).toBe(false);
    expect(h.speech("a", true, 5_000 + HAND_SPEECH_MS)).toBe(true);
    expect(h.isUp("a")).toBe(false);
  });

  it("ignores speech from someone whose hand is down", () => {
    const h = createHandTracker();
    expect(h.speech("a", true, 0)).toBe(false);
    expect(h.speech("a", true, 99_999)).toBe(false);
  });
});

describe("caption board", () => {
  it("keeps the latest line per speaker and expires it", () => {
    let t = 0;
    const b = createCaptionBoard(() => t);
    b.put("a", { t: "cap", id: 1, final: false, text: "he", lang: "en" });
    t = 100;
    b.put("a", { t: "cap", id: 1, final: true, text: "hello", lang: "en" });
    b.put("b", { t: "cap", id: 7, final: false, text: "yo", lang: "en" });
    expect(b.lines().map((l) => `${l.login}:${l.text}`)).toEqual(["a:hello", "b:yo"]);
    t = 100 + CAPTION_LIFETIME_MS + 1;
    expect(b.lines()).toEqual([]);
  });

  it("drops a speaker who left", () => {
    const b = createCaptionBoard(() => 0);
    b.put("a", { t: "cap", id: 1, final: false, text: "x", lang: "en" });
    b.drop("a");
    expect(b.lines()).toEqual([]);
  });
});
