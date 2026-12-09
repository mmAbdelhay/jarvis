import { describe, expect, it } from "vitest";
import {
  createPipeline,
  createSegmenter,
  END_SILENCE_MS,
  FRAME,
  INTERIM_MS,
  isNoise,
  MAX_UTTERANCE_MS,
} from "./call-captions-engine.js";

const frames = (n: number, level: number): Float32Array => new Float32Array(n * FRAME).fill(level);

describe("segmenter", () => {
  it("ignores silence and clicks", () => {
    const s = createSegmenter();
    expect(s.push(frames(50, 0.001))).toEqual([]);
    expect(s.push(frames(2, 0.2))).toEqual([]);
    expect(s.push(frames(10, 0))).toEqual([]);
  });

  it("emits interim windows of the same utterance, then one final on a pause", () => {
    const s = createSegmenter(7);
    const out = [...s.push(frames(40, 0.2))];
    expect(out.length).toBeGreaterThanOrEqual(2);
    expect(out.every((r) => !r.final && r.id === 7)).toBe(true);
    expect(out[1]!.audio.length).toBeGreaterThan(out[0]!.audio.length);
    const end = s.push(frames(END_SILENCE_MS / 100 + 1, 0));
    expect(end).toHaveLength(1);
    expect(end[0]).toMatchObject({ id: 7, final: true });
    // The next utterance gets the next id.
    const next = s.push(frames(INTERIM_MS / 100 + 4, 0.2));
    expect(next[0]?.id).toBe(8);
  });

  it("closes a monologue at the cap", () => {
    const s = createSegmenter();
    const out = s.push(frames(MAX_UTTERANCE_MS / 100 + 5, 0.2));
    expect(out.some((r) => r.final)).toBe(true);
  });

  it("flush closes an open utterance (mute)", () => {
    const s = createSegmenter();
    s.push(frames(8, 0.2));
    expect(s.flush().map((r) => r.final)).toEqual([true]);
    expect(s.flush()).toEqual([]);
  });
});

describe("noise filter", () => {
  it("drops empty, punctuation-only and bracketed sounds", () => {
    expect(isNoise("  ")).toBe(true);
    expect(isNoise("...")).toBe(true);
    expect(isNoise("[BLANK_AUDIO]")).toBe(true);
    expect(isNoise("(music)")).toBe(true);
    expect(isNoise("hello")).toBe(false);
  });
});

describe("pipeline", () => {
  it("sends interim then final segments with one id, cleaned and capped", async () => {
    const sent: unknown[] = [];
    const p = createPipeline({
      transcribe: async () => "  hello‮ there ",
      send: (m) => sent.push(m),
      lang: () => "en",
    });
    p.feed(frames(30, 0.2));
    p.feed(frames(10, 0));
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.at(-1)).toMatchObject({ t: "cap", final: true, text: "hello there", lang: "en" });
    const ids = new Set(sent.map((m) => (m as { id: number }).id));
    expect(ids.size).toBe(1);
  });

  it("sends nothing after dispose and gives up after repeated failures", async () => {
    const sent: unknown[] = [];
    const p = createPipeline({
      transcribe: async () => "x",
      send: (m) => sent.push(m),
      lang: () => "auto",
    });
    p.dispose();
    p.feed(frames(40, 0.2));
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toEqual([]);

    let failed = 0;
    const q = createPipeline({
      transcribe: async () => {
        throw new Error("x");
      },
      send: () => {},
      lang: () => "auto",
      onFail: () => failed++,
    });
    for (let i = 0; i < 6; i++) {
      q.feed(frames(30, 0.2));
      q.feed(frames(10, 0));
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(failed).toBe(1);
  });
});
