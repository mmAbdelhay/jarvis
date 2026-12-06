// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import {
  createCaptions,
  loadCaptionSettings,
  saveCaptionSettings,
  whisperLang,
} from "./call-captions.js";

const mem = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
};

describe("settings", () => {
  it("defaults, round-trips and survives garbage", () => {
    const s = mem();
    expect(loadCaptionSettings(s)).toEqual({ spoken: "auto", to: "off" });
    saveCaptionSettings({ spoken: "ar-EG", to: "en" }, s);
    expect(loadCaptionSettings(s)).toEqual({ spoken: "ar-EG", to: "en" });
    s.setItem("jarvis.call.captions", '{"spoken":"klingon","to":5}');
    expect(loadCaptionSettings(s)).toEqual({ spoken: "auto", to: "off" });
    s.setItem("jarvis.call.captions", "{");
    expect(loadCaptionSettings(s)).toEqual({ spoken: "auto", to: "off" });
    expect(whisperLang("ar-EG")).toBe("ar");
  });
});

function setup(translate = vi.fn(async () => ({ ok: true as const, text: "مرحبا" }))) {
  const render = vi.fn();
  const c = createCaptions({
    api: {
      callCaptionModelStatus: vi.fn(async () => ({
        installed: false,
        name: "m",
        totalBytes: 81_000_000,
        rootUrl: "file:///x/",
        downloading: false,
      })),
      callCaptionModelDownload: vi.fn(async () => true),
      callCaptionModelCancel: vi.fn(),
      callCaptionModelDelete: vi.fn(),
      callTranslateCaption: translate,
      onCallCaptionModel: vi.fn(),
    } as never,
    strings: MESSAGES.callExtrasUi("en").captions,
    broadcast: () => true,
    mic: () => undefined,
    micOn: () => true,
    render,
    storage: mem(),
  });
  return { c, render, translate };
}

describe("caption bar", () => {
  it("shows nothing while off and ignores segments", () => {
    const { c } = setup();
    c.receive("alice", { t: "cap", id: 1, final: true, text: "hi", lang: "en" });
    expect(c.bar()).toBeUndefined();
  });

  it("shows the original, then the translation with the original below, final lines only translated", async () => {
    const { c, translate } = setup();
    c.forceOn();
    c.receive("alice", { t: "cap", id: 1, final: false, text: "hel", lang: "en" });
    expect(translate).not.toHaveBeenCalled();
    expect(c.bar()?.textContent).toContain("@alice");
    // choose a target through the popover's select
    c.toolbar().querySelector<HTMLButtonElement>("button")?.click();
    const sel = c.toolbar().querySelector<HTMLSelectElement>('[data-fid="cc-to"]');
    sel!.value = "ar";
    sel!.dispatchEvent(new Event("change"));
    c.receive("alice", { t: "cap", id: 1, final: true, text: "hello", lang: "en" });
    await new Promise((r) => setTimeout(r, 0));
    const bar = c.bar()!;
    expect(bar.querySelector(".call-caption-text")?.textContent).toBe("مرحبا");
    expect(bar.querySelector(".call-caption-orig")?.textContent).toBe("hello");
    expect(c.latestCaption()).toEqual({ name: "@alice", text: "مرحبا" });
  });

  it("does not translate into the language it was spoken in", async () => {
    const { c, translate } = setup();
    c.forceOn();
    c.receive("bob", { t: "cap", id: 1, final: true, text: "hi", lang: "en" });
    expect(translate).not.toHaveBeenCalled();
  });

  it("drops a stale translation when the line moved on", async () => {
    let release: (v: { ok: true; text: string }) => void = () => {};
    const translate = vi.fn(() => new Promise<{ ok: true; text: string }>((r) => (release = r)));
    const { c } = setup(translate as never);
    c.forceOn();
    c.toolbar().querySelector<HTMLButtonElement>("button")?.click();
    const sel = c.toolbar().querySelector<HTMLSelectElement>('[data-fid="cc-to"]')!;
    sel.value = "ar";
    sel.dispatchEvent(new Event("change"));
    c.receive("alice", { t: "cap", id: 1, final: true, text: "one", lang: "en" });
    c.receive("alice", { t: "cap", id: 2, final: false, text: "two", lang: "en" });
    release({ ok: true, text: "واحد" });
    await new Promise((r) => setTimeout(r, 0));
    expect(c.bar()?.textContent).not.toContain("واحد");
  });

  it("names the button and the switch for assistive tech", () => {
    const { c } = setup();
    const btn = c.toolbar().querySelector("button");
    expect(btn?.getAttribute("aria-label")).toBe("Captions");
    expect(btn?.getAttribute("aria-pressed")).toBe("false");
    btn?.click();
    const toggle = c.toolbar().querySelector('[role="switch"]');
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
  });
});
