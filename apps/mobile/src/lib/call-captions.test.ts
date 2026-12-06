import { describe, expect, it, vi } from "vitest";
import {
  type CaptionsController,
  createCaptionsController,
  createSegmenter,
  DEFAULT_CAPTION_SETTINGS,
  PARTIAL_MS,
  parseCaptionSettings,
  type Recognizer,
  sourceLang,
} from "./call-captions";

describe("settings", () => {
  it("defaults, validates and ignores junk", () => {
    expect(parseCaptionSettings(undefined)).toEqual(DEFAULT_CAPTION_SETTINGS);
    expect(parseCaptionSettings('{"spoken":"en-US","translateTo":"fr"}')).toEqual({
      spoken: "en-US",
      translateTo: "fr",
    });
    expect(parseCaptionSettings('{"spoken":"xx","translateTo":"klingon"}')).toEqual(
      DEFAULT_CAPTION_SETTINGS,
    );
    expect(parseCaptionSettings("{")).toEqual(DEFAULT_CAPTION_SETTINGS);
  });
});

describe("segmenter", () => {
  it("throttles interims, keeps one id per utterance and closes it with a final", () => {
    let t = 0;
    const sent: unknown[] = [];
    const s = createSegmenter({ lang: () => "ar-EG", send: (m) => sent.push(m), now: () => t });
    s.partial("hel");
    t = 100;
    s.partial("hell");
    t = PARTIAL_MS + 1;
    s.partial("hello");
    s.final("hello there");
    s.partial("next");
    expect(sent).toEqual([
      { t: "cap", id: 0, final: false, text: "hel", lang: "ar-EG" },
      { t: "cap", id: 0, final: false, text: "hello", lang: "ar-EG" },
      { t: "cap", id: 0, final: true, text: "hello there", lang: "ar-EG" },
      { t: "cap", id: 1, final: false, text: "next", lang: "ar-EG" },
    ]);
  });

  it("drops empty text and caps the length", () => {
    const sent: { text: string }[] = [];
    const s = createSegmenter({ lang: () => "en-US", send: (m) => sent.push(m) });
    s.final("   ");
    s.final("x".repeat(1000));
    expect(sent).toHaveLength(1);
    expect([...(sent[0] as { text: string }).text]).toHaveLength(320);
  });
});

describe("sourceLang", () => {
  it("maps a tag to a translate language, else auto", () => {
    expect(sourceLang("ar-EG")).toBe("ar");
    expect(sourceLang("en")).toBe("en");
    expect(sourceLang("auto")).toBe("auto");
    expect(sourceLang("zh-CN")).toBe("auto");
  });
});

function setup(over: { micOn?: boolean; ask?: ReturnType<typeof vi.fn> } = {}) {
  const handlers: {
    partial(t: string): void;
    final(t: string): void;
    error(k: "unavailable"): void;
  }[] = [];
  const recognizer: Recognizer = {
    start: vi.fn(async (_l, on) => {
      handlers.push(on as never);
    }),
    stop: vi.fn(),
  };
  const sent: unknown[] = [];
  const written: string[] = [];
  const ask =
    over.ask ?? vi.fn(async (i: { text: string }) => ({ ok: true as const, text: `T(${i.text})` }));
  let mic = over.micOn !== false;
  const c: CaptionsController = createCaptionsController({
    recognizer,
    store: { read: async () => undefined, write: async (t) => void written.push(t) },
    ask: ask as never,
    send: (m) => sent.push(m),
    micOn: () => mic,
  });
  return { c, recognizer, handlers, sent, written, ask, setMic: (v: boolean) => (mic = v) };
}

describe("controller", () => {
  it("runs the recognizer only while on and the mic is on, and sends its segments", async () => {
    const t = setup();
    t.c.setOn(true);
    await Promise.resolve();
    expect(t.recognizer.start).toHaveBeenCalledWith("ar-EG", expect.anything());
    expect(t.c.get().engine).toBe("running");
    t.handlers[0]?.final("مرحبا");
    expect(t.sent).toHaveLength(1);
    t.setMic(false);
    t.c.micChanged(false);
    expect(t.recognizer.stop).toHaveBeenCalled();
    t.handlers[0]?.final("late");
    expect(t.sent).toHaveLength(1);
    t.setMic(true);
    t.c.micChanged(true);
    await Promise.resolve();
    expect(t.recognizer.start).toHaveBeenCalledTimes(2);
    t.c.setOn(false);
    expect(t.c.get().engine).toBe("idle");
  });

  it("never starts with the toggle off or a muted mic", async () => {
    const t = setup({ micOn: false });
    t.c.setOn(true);
    await Promise.resolve();
    expect(t.recognizer.start).not.toHaveBeenCalled();
  });

  it("reports a recognizer that cannot run", async () => {
    const t = setup();
    t.c.setOn(true);
    await Promise.resolve();
    t.handlers[0]?.error("unavailable");
    expect(t.c.get().engine).toEqual({ error: "unavailable" });
  });

  it("translates only final segments in another language, caches, and ignores a changed target", async () => {
    const t = setup();
    t.c.setTranslateTo("en");
    t.c.setOn(true);
    await Promise.resolve();
    t.c.onCaption("bob", { t: "cap", id: 1, final: false, text: "interim", lang: "ar-EG" });
    expect(t.ask).not.toHaveBeenCalled();
    t.c.onCaption("bob", { t: "cap", id: 1, final: true, text: "مرحبا", lang: "ar-EG" });
    await vi.waitFor(() => expect(t.c.get().translations["bob:1"]).toBe("T(مرحبا)"));
    t.c.onCaption("carol", { t: "cap", id: 5, final: true, text: "مرحبا", lang: "ar-EG" });
    expect(t.ask).toHaveBeenCalledTimes(1);
    expect(t.c.get().translations["carol:5"]).toBe("T(مرحبا)");
    // Already English: nothing to translate.
    t.c.onCaption("bob", { t: "cap", id: 2, final: true, text: "hi", lang: "en" });
    expect(t.ask).toHaveBeenCalledTimes(1);
  });

  it("does nothing when translation is off, and shows the original when the laptop says no", async () => {
    const t = setup({ ask: vi.fn(async () => ({ ok: false as const })) });
    t.c.setOn(true);
    t.c.onCaption("bob", { t: "cap", id: 1, final: true, text: "x", lang: "ar" });
    expect(t.ask).not.toHaveBeenCalled();
    t.c.setTranslateTo("en");
    t.c.onCaption("bob", { t: "cap", id: 2, final: true, text: "y", lang: "ar" });
    await Promise.resolve();
    await Promise.resolve();
    expect(t.c.get().translations).toEqual({});
  });

  it("rate-limits translation requests", async () => {
    const t = setup();
    t.c.setTranslateTo("en");
    t.c.setOn(true);
    for (let i = 0; i < 30; i++)
      t.c.onCaption("bob", { t: "cap", id: i, final: true, text: `s${i}`, lang: "ar" });
    expect(t.ask.mock.calls.length).toBeLessThanOrEqual(12);
  });

  it("persists settings changes", async () => {
    const t = setup();
    t.c.setSpoken("en-US");
    t.c.setTranslateTo("fr");
    await Promise.resolve();
    expect(JSON.parse(t.written.at(-1) as string)).toEqual({ spoken: "en-US", translateTo: "fr" });
  });
});
