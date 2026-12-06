// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import {
  type BackgroundEngine,
  type BgChoice,
  CHOICE_KEY,
  choiceName,
  confidenceToAlpha,
  coverRect,
  createBackgroundController,
  fillAlpha,
  fitSize,
  framePacer,
  IMAGE_KEY,
  loadChoice,
  loadImage,
  MAX_IMAGE_URL,
  parseChoice,
  SCENE_IDS,
  saveChoice,
  saveImage,
} from "./call-background.js";

const S = MESSAGES.callExtrasUi("en").bg;
const SAR = MESSAGES.callExtrasUi("ar").bg;

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    length: 0,
  } as Storage;
}

describe("choice persistence", () => {
  it("parses every valid choice and nothing else", () => {
    expect(parseChoice('{"kind":"blur"}')).toEqual({ kind: "blur" });
    expect(parseChoice({ kind: "scene", id: "wood" })).toEqual({ kind: "scene", id: "wood" });
    for (const id of SCENE_IDS) expect(parseChoice({ kind: "scene", id }).kind).toBe("scene");
    expect(parseChoice({ kind: "scene", id: "../../x" })).toEqual({ kind: "none" });
    expect(parseChoice("{")).toEqual({ kind: "none" });
    expect(parseChoice(null)).toEqual({ kind: "none" });
    expect(parseChoice({ kind: "other" })).toEqual({ kind: "none" });
  });

  it("round-trips through a store, and survives a store that throws", () => {
    const store = memory();
    saveChoice({ kind: "scene", id: "dusk" }, store);
    expect(loadChoice(store)).toEqual({ kind: "scene", id: "dusk" });
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => undefined,
    };
    expect(loadChoice(broken)).toEqual({ kind: "none" });
    expect(() => saveChoice({ kind: "blur" }, broken)).not.toThrow();
    expect(loadChoice(undefined)).toEqual({ kind: "none" });
  });

  it("an image choice needs its picture", () => {
    const store = memory();
    store.setItem(CHOICE_KEY, '{"kind":"image"}');
    expect(loadChoice(store)).toEqual({ kind: "none" });
    expect(saveImage("data:image/jpeg;base64,AAAA", store)).toBe(true);
    expect(loadChoice(store)).toEqual({ kind: "image" });
  });

  it("keeps only small image data URLs", () => {
    const store = memory();
    expect(saveImage("https://example.com/a.jpg", store)).toBe(false);
    expect(saveImage(`data:image/jpeg;base64,${"A".repeat(MAX_IMAGE_URL)}`, store)).toBe(false);
    expect(store.getItem(IMAGE_KEY)).toBeNull();
    store.setItem(IMAGE_KEY, "javascript:alert(1)");
    expect(loadImage(store)).toBeUndefined();
  });
});

describe("sizes, pacing and the mask", () => {
  it("fits down, never up", () => {
    expect(fitSize(1920, 1080, 640, 360)).toEqual({ w: 640, h: 360 });
    expect(fitSize(320, 180, 640, 360)).toEqual({ w: 320, h: 180 });
    expect(fitSize(1000, 1000, 640, 360)).toEqual({ w: 360, h: 360 });
    expect(fitSize(0, 0, 640, 360)).toEqual({ w: 640, h: 360 });
  });

  it("covers an area with a centered crop", () => {
    expect(coverRect(1000, 1000, 160, 90)).toEqual({ sx: 0, sy: 218.75, sw: 1000, sh: 562.5 });
  });

  it("lets at most 30 frames a second through", () => {
    const p = framePacer(60);
    let passed = 0;
    for (let t = 0; t < 1000; t += 5) if (p.due(t)) passed++;
    expect(passed).toBeLessThanOrEqual(31);
    expect(passed).toBeGreaterThanOrEqual(28);
    const slow = framePacer(15);
    expect([0, 20, 40, 70].filter((t) => slow.due(t))).toEqual([0, 70]);
  });

  it("turns confidence into a soft alpha", () => {
    expect(confidenceToAlpha(0)).toBe(0);
    expect(confidenceToAlpha(0.3)).toBe(0);
    expect(confidenceToAlpha(0.5)).toBe(128);
    expect(confidenceToAlpha(0.7)).toBe(255);
    expect(confidenceToAlpha(2)).toBe(255);
  });

  it("blends with the previous frame", () => {
    const a = new Uint8ClampedArray(2);
    fillAlpha([1, 0], a, undefined);
    expect([...a]).toEqual([255, 0]);
    const b = new Uint8ClampedArray(2);
    fillAlpha([0, 0], b, a, 0.4);
    expect([...b]).toEqual([102, 0]);
  });

  it("names the tag per language", () => {
    expect(choiceName({ kind: "none" }, S)).toBeUndefined();
    expect(choiceName({ kind: "scene", id: "office" }, S)).toBe("Office background");
    expect(choiceName({ kind: "blur" }, S)).toBe("Blur background");
    expect(choiceName({ kind: "scene", id: "office" }, SAR)).toBe("خلفية مكتب");
  });
});

describe("the controller", () => {
  beforeEach(() => {
    document.body.replaceChildren();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  function setup(saved?: BgChoice, applyImpl?: BackgroundEngine["apply"]) {
    const store = memory();
    if (saved !== undefined) saveChoice(saved, store);
    const raw = { id: "raw", stop: vi.fn() } as unknown as MediaStreamTrack;
    const out = { id: "out", stop: vi.fn() } as unknown as MediaStreamTrack;
    const previewSet = vi.fn();
    const previewStop = vi.fn();
    const engine: BackgroundEngine = {
      apply: vi.fn(applyImpl ?? (async (t, c) => (c.kind === "none" ? t : out))),
      preview: vi.fn(async () => ({ set: previewSet, stop: previewStop })),
      stop: vi.fn(),
    };
    const onTrack = vi.fn();
    const notice = vi.fn();
    const render = vi.fn();
    const c = createBackgroundController({
      engine,
      strings: S,
      store,
      raw: () => raw,
      onTrack,
      notice,
      render,
    });
    return { c, engine, raw, out, onTrack, notice, store, previewSet, previewStop };
  }

  it("restores the saved choice when the camera starts", async () => {
    const t = setup({ kind: "scene", id: "office" });
    await t.c.attach();
    expect(t.engine.apply).toHaveBeenCalledWith(t.raw, { kind: "scene", id: "office" });
    expect(t.onTrack).toHaveBeenCalledWith(t.out);
    expect(t.c.track()).toBe(t.out);
    expect(t.c.tag()).toBe("Office background");
  });

  it("does nothing for none", async () => {
    const t = setup();
    await t.c.attach();
    expect(t.engine.apply).not.toHaveBeenCalled();
    expect(t.c.track()).toBeUndefined();
    expect(t.c.tag()).toBeUndefined();
  });

  it("falls back to the plain camera with a notice when segmentation fails", async () => {
    const t = setup({ kind: "blur" }, async (_t, c) => {
      if (c.kind !== "none") throw new Error("no wasm");
      return t0.raw;
    });
    const t0 = t;
    await t.c.attach();
    expect(t.notice).toHaveBeenCalledWith(S.failed);
    expect(t.onTrack).toHaveBeenCalledWith(t.raw);
    expect(t.c.track()).toBeUndefined();
    expect(t.c.tag()).toBeUndefined();
  });

  it("previews a tile, applies on Apply, and persists the choice", async () => {
    const t = setup();
    document.body.append(t.c.button());
    (document.querySelector('[data-fid="bg"]') as HTMLButtonElement).click();
    expect(t.c.open()).toBe(true);
    const wrap = t.c.button();
    document.body.replaceChildren(wrap);
    const names = [...wrap.querySelectorAll(".call-bgs button")].map((b) =>
      b.getAttribute("aria-label"),
    );
    expect(names).toEqual([
      "None",
      "Blur",
      "Office",
      "Plants",
      "Night",
      "Wood",
      "Dusk",
      "＋ Image",
    ]);
    await Promise.resolve();
    expect(t.engine.preview).toHaveBeenCalledTimes(1);
    (wrap.querySelector('[data-fid="bg-scene-wood"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(t.previewSet).toHaveBeenCalledWith({ kind: "scene", id: "wood" });
    // Nothing is applied or saved before Apply.
    expect(t.engine.apply).not.toHaveBeenCalled();
    expect(t.store.getItem(CHOICE_KEY)).toBeNull();
    const again = t.c.button();
    (again.querySelector('[data-fid="bg-apply"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    expect(t.engine.apply).toHaveBeenCalledWith(t.raw, { kind: "scene", id: "wood" });
    expect(loadChoice(t.store)).toEqual({ kind: "scene", id: "wood" });
    expect(t.previewStop).toHaveBeenCalled();
    expect(t.c.open()).toBe(false);
  });

  it("Escape and Cancel close the menu without applying", () => {
    const t = setup();
    document.body.append(t.c.button());
    (document.querySelector('[data-fid="bg"]') as HTMLButtonElement).click();
    const menu = t.c.button().querySelector(".call-bg-menu") as HTMLElement;
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(t.c.open()).toBe(false);
    expect(t.engine.apply).not.toHaveBeenCalled();
  });

  it("detach drops the effect and the preview", async () => {
    const t = setup({ kind: "blur" });
    await t.c.attach();
    t.c.detach();
    expect(t.engine.stop).toHaveBeenCalled();
    expect(t.c.track()).toBeUndefined();
  });

  it("the button names itself and says whether it is open", () => {
    const t = setup();
    const b = t.c.button().querySelector("button") as HTMLButtonElement;
    expect(b.getAttribute("aria-label")).toBe("Background");
    expect(b.getAttribute("aria-haspopup")).toBe("dialog");
    expect(b.getAttribute("aria-expanded")).toBe("false");
  });
});
