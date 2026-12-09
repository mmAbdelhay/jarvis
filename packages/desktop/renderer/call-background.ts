// Beta 2: camera background effects for a call (design/collab/beta2/call-extras.html, "02").
//
// The person is cut out of each camera frame ON THIS COMPUTER (MediaPipe selfie segmentation,
// its wasm and model vendored under vendor/call-bg, loaded lazily the first time an effect is
// chosen) and composited over a blur, a drawn scene or a picture the user chose; the finished
// canvas.captureStream() track is what call-window sends to the peers. Nothing here ever
// touches the network, and a chosen picture stays in this window's localStorage.
//
// The loop runs on a timer, not requestAnimationFrame: a minimized or popped-out call window
// must keep producing frames. At most 30 fps; the segmentation input is 640x360.

import type { MESSAGES } from "../src/messages.js";
import { icon } from "./collab-icons.js";

type Strings = ReturnType<typeof MESSAGES.callExtrasUi>["bg"];

// ---- the choice and its persistence (pure) ----

export const SCENE_IDS = ["office", "plants", "night", "wood", "dusk"] as const;
export type SceneId = (typeof SCENE_IDS)[number];

export type BgChoice =
  | { kind: "none" }
  | { kind: "blur" }
  | { kind: "scene"; id: SceneId }
  | { kind: "image" };

export const NO_BACKGROUND: BgChoice = { kind: "none" };
export const CHOICE_KEY = "jarvis.call.background";
export const IMAGE_KEY = "jarvis.call.background.image";
/** The picture the user chose, as stored: a JPEG data URL, at most this long. */
export const MAX_IMAGE_URL = 900_000;
export const MAX_FPS = 30;
export const SEGMENT_W = 640;
export const SEGMENT_H = 360;
/** The composited output never exceeds this width (CPU). */
export const OUT_MAX_W = 1280;
export const OUT_MAX_H = 720;

export function sameChoice(a: BgChoice, b: BgChoice): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === "scene" && b.kind === "scene" ? a.id === b.id : true;
}

/** A stored value as a choice; anything unexpected is "none". */
export function parseChoice(raw: unknown): BgChoice {
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return NO_BACKGROUND;
    }
  }
  if (typeof v !== "object" || v === null) return NO_BACKGROUND;
  const o = v as { kind?: unknown; id?: unknown };
  if (o.kind === "blur") return { kind: "blur" };
  if (o.kind === "image") return { kind: "image" };
  if (o.kind === "scene" && (SCENE_IDS as readonly unknown[]).includes(o.id))
    return { kind: "scene", id: o.id as SceneId };
  return NO_BACKGROUND;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const browserStore = (): Store | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

export function loadChoice(store: Store | undefined = browserStore()): BgChoice {
  try {
    const c = parseChoice(store?.getItem(CHOICE_KEY) ?? null);
    // A picture choice without its picture is no choice.
    if (c.kind === "image" && loadImage(store) === undefined) return NO_BACKGROUND;
    return c;
  } catch {
    return NO_BACKGROUND;
  }
}

export function saveChoice(c: BgChoice, store: Store | undefined = browserStore()): void {
  try {
    store?.setItem(CHOICE_KEY, JSON.stringify(c));
  } catch {
    // Private mode or full: the choice just does not persist.
  }
}

export function loadImage(store: Store | undefined = browserStore()): string | undefined {
  try {
    const v = store?.getItem(IMAGE_KEY);
    return typeof v === "string" && v.startsWith("data:image/") && v.length <= MAX_IMAGE_URL
      ? v
      : undefined;
  } catch {
    return undefined;
  }
}

/** False when the picture is not an image data URL, is too big, or the store refused it. */
export function saveImage(url: string, store: Store | undefined = browserStore()): boolean {
  if (!url.startsWith("data:image/") || url.length > MAX_IMAGE_URL || store === undefined)
    return false;
  try {
    store.setItem(IMAGE_KEY, url);
    return true;
  } catch {
    return false;
  }
}

// ---- sizes, pacing and the mask (pure) ----

/** `w`x`h` scaled down to fit inside `maxW`x`maxH`, never up; whole pixels, at least 1. */
export function fitSize(
  w: number,
  h: number,
  maxW: number,
  maxH: number,
): { w: number; h: number } {
  if (!(w > 0) || !(h > 0)) return { w: maxW, h: maxH };
  const k = Math.min(1, maxW / w, maxH / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Where a `sw`x`sh` picture lands to cover a `dw`x`dh` area (centered crop). */
export function coverRect(
  sw: number,
  sh: number,
  dw: number,
  dh: number,
): { sx: number; sy: number; sw: number; sh: number } {
  if (!(sw > 0) || !(sh > 0)) return { sx: 0, sy: 0, sw: 1, sh: 1 };
  const k = Math.max(dw / sw, dh / sh);
  const cw = dw / k;
  const ch = dh / k;
  return { sx: (sw - cw) / 2, sy: (sh - ch) / 2, sw: cw, sh: ch };
}

/** Lets through at most `fps` frames a second: `due(now)` says whether to process this one. */
export function framePacer(fps: number): { due(now: number): boolean } {
  const gap = 1000 / Math.min(MAX_FPS, Math.max(1, fps));
  let last = Number.NEGATIVE_INFINITY;
  return {
    due(now) {
      if (now - last < gap - 1) return false;
      last = now;
      return true;
    },
  };
}

/** A person-confidence (0-1) as an alpha byte, with a soft edge between 0.3 and 0.7. */
export function confidenceToAlpha(c: number): number {
  const t = Math.min(1, Math.max(0, (c - 0.3) / 0.4));
  return Math.round(t * t * (3 - 2 * t) * 255);
}

/** Fills `alpha` from the model's confidences, blended with the previous frame's to calm flicker. */
export function fillAlpha(
  conf: ArrayLike<number>,
  alpha: Uint8ClampedArray,
  prev: Uint8ClampedArray | undefined,
  keep = 0.4,
): void {
  const n = Math.min(conf.length, alpha.length);
  for (let i = 0; i < n; i++) {
    const a = confidenceToAlpha(conf[i] ?? 0);
    alpha[i] = prev === undefined ? a : Math.round(a * (1 - keep) + (prev[i] ?? 0) * keep);
  }
}

/** The tag on my own tile: "Office background", or undefined with no effect. */
export function choiceName(c: BgChoice, s: Strings): string | undefined {
  switch (c.kind) {
    case "none":
      return undefined;
    case "blur":
      return s.tag(s.blur);
    case "scene":
      return s.tag(s.scenes[c.id]);
    case "image":
      return s.tag(s.yourImage);
  }
}

// ---- the scenes (drawn, so there is nothing to license and nothing to ship) ----

type Ctx = CanvasRenderingContext2D;

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function gradient(ctx: Ctx, w: number, h: number, stops: [number, string][]): void {
  const g = ctx.createLinearGradient(0, 0, w, h);
  for (const [at, color] of stops) g.addColorStop(at, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

export const SCENE_PAINTERS: Record<SceneId, (ctx: Ctx, w: number, h: number) => void> = {
  office(ctx, w, h) {
    gradient(ctx, w, h, [
      [0, "#7aa2d6"],
      [0.4, "#3c5d8a"],
      [1, "#1d2f4d"],
    ]);
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    for (let i = 0; i < 3; i++) ctx.fillRect(w * (0.08 + i * 0.16), h * 0.12, w * 0.12, h * 0.34);
    ctx.fillStyle = "rgba(10,20,40,0.45)";
    ctx.fillRect(w * 0.62, h * 0.18, w * 0.3, h * 0.04);
    ctx.fillRect(w * 0.62, h * 0.36, w * 0.3, h * 0.04);
    ctx.fillRect(0, h * 0.82, w, h * 0.18);
  },
  plants(ctx, w, h) {
    gradient(ctx, w, h, [
      [0, "#2c5e45"],
      [1, "#0f2a1d"],
    ]);
    const r = seeded(7);
    for (let i = 0; i < 26; i++) {
      ctx.fillStyle = `rgba(${40 + Math.round(r() * 40)},${110 + Math.round(r() * 80)},${70 + Math.round(r() * 40)},0.55)`;
      ctx.beginPath();
      ctx.ellipse(
        r() * w,
        r() * h,
        w * 0.04 + r() * w * 0.05,
        h * 0.1,
        r() * Math.PI,
        0,
        2 * Math.PI,
      );
      ctx.fill();
    }
  },
  night(ctx, w, h) {
    gradient(ctx, w, h, [
      [0, "#3a2f5c"],
      [1, "#141026"],
    ]);
    const r = seeded(11);
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    for (let i = 0; i < 70; i++) ctx.fillRect(r() * w, r() * h * 0.8, 2, 2);
    ctx.fillStyle = "rgba(240,235,210,0.9)";
    ctx.beginPath();
    ctx.arc(w * 0.82, h * 0.2, h * 0.08, 0, 2 * Math.PI);
    ctx.fill();
  },
  wood(ctx, w, h) {
    gradient(ctx, w, h, [
      [0, "#a3764c"],
      [1, "#4d331c"],
    ]);
    ctx.strokeStyle = "rgba(30,15,5,0.4)";
    ctx.lineWidth = 3;
    for (let i = 1; i < 8; i++) {
      ctx.beginPath();
      ctx.moveTo((w / 8) * i, 0);
      ctx.lineTo((w / 8) * i, h);
      ctx.stroke();
    }
    const r = seeded(3);
    ctx.strokeStyle = "rgba(30,15,5,0.18)";
    ctx.lineWidth = 1;
    for (let i = 0; i < 40; i++) {
      const x = r() * w;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + 12, h * 0.3, x - 12, h * 0.6, x + 6, h);
      ctx.stroke();
    }
  },
  dusk(ctx, w, h) {
    gradient(ctx, w, h, [
      [0, "#e0885a"],
      [0.55, "#8a4a78"],
      [1, "#2a1c4a"],
    ]);
    ctx.fillStyle = "rgba(255,225,170,0.9)";
    ctx.beginPath();
    ctx.arc(w * 0.3, h * 0.55, h * 0.1, 0, 2 * Math.PI);
    ctx.fill();
    ctx.fillStyle = "rgba(25,15,45,0.85)";
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.quadraticCurveTo(w * 0.25, h * 0.68, w * 0.5, h * 0.85);
    ctx.quadraticCurveTo(w * 0.75, h * 0.7, w, h * 0.82);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  },
};

/** Thumbnail background for the menu's tiles, kept in CSS-free form: the same scene, small. */
export function paintScene(canvas: HTMLCanvasElement, id: SceneId): void {
  const ctx = canvas.getContext("2d");
  if (ctx !== null) SCENE_PAINTERS[id](ctx, canvas.width, canvas.height);
}

// ---- the engine ----

export type Segmenter = {
  segmentForVideo(
    image: CanvasImageSource,
    timestampMs: number,
    callback: (result: {
      confidenceMasks?: { getAsFloat32Array(): Float32Array; close?(): void }[];
    }) => void,
  ): void;
  close?(): void;
};

export type BackgroundEngine = {
  /** The track to send for `choice`: the original for none, else a composited canvas track. */
  apply(track: MediaStreamTrack, choice: BgChoice): Promise<MediaStreamTrack>;
  /** A live preview of `choice` on `canvas`; rejects when effects are unavailable. */
  preview(
    track: MediaStreamTrack,
    choice: BgChoice,
    canvas: HTMLCanvasElement,
  ): Promise<{ set(choice: BgChoice): void; stop(): void }>;
  stop(): void;
};

export type EngineDeps = {
  loadSegmenter(): Promise<Segmenter>;
  /** The picture for an "image" choice. */
  image?(): string | undefined;
  now?(): number;
};

type Surface = CanvasImageSource & { width: number; height: number };

/** The real MediaPipe segmenter, loaded from the vendored copy the first time it is needed. */
export function loadMediapipeSegmenter(): Promise<Segmenter> {
  const base = "./vendor/call-bg/";
  return (async () => {
    const mp = (await import(/* webpackIgnore: true */ `${base}vision_bundle.mjs`)) as {
      FilesetResolver: { forVisionTasks(path: string): Promise<unknown> };
      ImageSegmenter: {
        createFromOptions(fileset: unknown, options: unknown): Promise<Segmenter>;
      };
    };
    const fileset = await mp.FilesetResolver.forVisionTasks(`${base}wasm`);
    return mp.ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${base}selfie_segmenter.tflite`, delegate: "CPU" },
      runningMode: "VIDEO",
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    });
  })();
}

/** Whether this window can produce a processed track at all (jsdom and old engines cannot). */
export function backgroundSupported(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof HTMLCanvasElement !== "undefined" &&
    typeof HTMLCanvasElement.prototype.captureStream === "function" &&
    typeof MediaStream !== "undefined"
  );
}

class Pipeline {
  readonly video: HTMLVideoElement;
  private readonly proc = document.createElement("canvas");
  private readonly maskCanvas = document.createElement("canvas");
  private readonly person = document.createElement("canvas");
  private alpha: Uint8ClampedArray | undefined;
  private surfaceKey = "";
  private surface: Surface | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private readonly pacer: { due(now: number): boolean };
  private readonly gap: number;
  /** The first frame that failed to segment fails the whole pipeline. */
  onError: (() => void) | undefined;

  constructor(
    source: MediaStreamTrack,
    readonly out: HTMLCanvasElement,
    private choice: BgChoice,
    private readonly seg: Segmenter,
    private readonly deps: EngineDeps,
    fps: number,
    private readonly maxOut: { w: number; h: number },
  ) {
    this.video = document.createElement("video");
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = new MediaStream([source]);
    void this.video.play().catch(() => undefined);
    this.pacer = framePacer(fps);
    this.gap = 1000 / fps;
  }

  start(): void {
    const tick = (): void => {
      if (this.stopped) return;
      const t0 = (this.deps.now ?? Date.now)();
      try {
        if (this.pacer.due(t0)) this.frame();
      } catch {
        this.stopped = true;
        this.onError?.();
        return;
      }
      const spent = (this.deps.now ?? Date.now)() - t0;
      this.timer = setTimeout(tick, Math.max(1, this.gap - spent));
    };
    tick();
  }

  set(choice: BgChoice): void {
    this.choice = choice;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.video.srcObject = null;
  }

  private background(): Surface | undefined {
    const c = this.choice;
    const key =
      c.kind === "scene"
        ? `scene:${c.id}`
        : c.kind === "image"
          ? `image:${this.deps.image?.()?.length ?? 0}`
          : "";
    if (key === "") return undefined;
    if (key !== this.surfaceKey) {
      this.surfaceKey = key;
      this.surface = undefined;
      if (c.kind === "scene") {
        const cv = document.createElement("canvas");
        cv.width = 640;
        cv.height = 360;
        paintScene(cv, c.id);
        this.surface = cv;
      } else {
        const url = this.deps.image?.();
        if (url !== undefined) {
          // Decoded into a canvas of our own: a canvas the page drew only from its own pixels
          // stays readable for captureStream.
          const img = new Image();
          img.addEventListener("load", () => {
            if (this.surfaceKey !== key) return;
            const cv = document.createElement("canvas");
            cv.width = img.naturalWidth;
            cv.height = img.naturalHeight;
            cv.getContext("2d")?.drawImage(img, 0, 0);
            this.surface = cv;
          });
          img.src = url;
        }
      }
    }
    return this.surface;
  }

  private frame(): void {
    const v = this.video;
    if (v.readyState < 2 || v.videoWidth === 0) return;
    const size = fitSize(v.videoWidth, v.videoHeight, this.maxOut.w, this.maxOut.h);
    const out = this.out;
    if (out.width !== size.w || out.height !== size.h) {
      out.width = size.w;
      out.height = size.h;
    }
    const octx = out.getContext("2d");
    if (octx === null) throw new Error("no 2d context");
    if (this.choice.kind === "none") {
      octx.drawImage(v, 0, 0, size.w, size.h);
      return;
    }
    const sz = fitSize(v.videoWidth, v.videoHeight, SEGMENT_W, SEGMENT_H);
    if (this.proc.width !== sz.w || this.proc.height !== sz.h) {
      this.proc.width = this.maskCanvas.width = sz.w;
      this.proc.height = this.maskCanvas.height = sz.h;
      this.alpha = undefined;
    }
    const pctx = this.proc.getContext("2d");
    const mctx = this.maskCanvas.getContext("2d");
    if (pctx === null || mctx === null) throw new Error("no 2d context");
    pctx.drawImage(v, 0, 0, sz.w, sz.h);
    let conf: Float32Array | undefined;
    this.seg.segmentForVideo(this.proc, performance.now(), (r) => {
      const m = r.confidenceMasks?.[0];
      if (m !== undefined) conf = Float32Array.from(m.getAsFloat32Array());
    });
    if (conf === undefined) return;
    const data = mctx.createImageData(sz.w, sz.h);
    const alpha = new Uint8ClampedArray(sz.w * sz.h);
    fillAlpha(conf, alpha, this.alpha);
    this.alpha = alpha;
    for (let i = 0; i < alpha.length; i++) data.data[i * 4 + 3] = alpha[i] ?? 0;
    mctx.putImageData(data, 0, 0);

    // The person: the frame cut by the soft mask.
    this.person.width = size.w;
    this.person.height = size.h;
    const person = this.person.getContext("2d");
    if (person === null) throw new Error("no 2d context");
    person.globalCompositeOperation = "source-over";
    person.clearRect(0, 0, size.w, size.h);
    person.drawImage(v, 0, 0, size.w, size.h);
    person.globalCompositeOperation = "destination-in";
    person.drawImage(this.maskCanvas, 0, 0, size.w, size.h);

    // The background under it.
    if (this.choice.kind === "blur") {
      octx.filter = "blur(14px)";
      octx.drawImage(v, -24, -24, size.w + 48, size.h + 48);
      octx.filter = "none";
    } else {
      const s = this.background();
      if (s !== undefined) {
        const r = coverRect(s.width, s.height, size.w, size.h);
        octx.drawImage(s, r.sx, r.sy, r.sw, r.sh, 0, 0, size.w, size.h);
      } else {
        octx.fillStyle = "#000";
        octx.fillRect(0, 0, size.w, size.h);
      }
    }
    octx.drawImage(this.person, 0, 0);
  }
}

export function createBackgroundEngine(deps: EngineDeps): BackgroundEngine {
  let seg: Promise<Segmenter> | undefined;
  const segmenter = (): Promise<Segmenter> => {
    seg ??= deps.loadSegmenter().catch((e) => {
      seg = undefined;
      throw e;
    });
    return seg;
  };
  let main: { pipe: Pipeline; source: MediaStreamTrack; track: MediaStreamTrack } | undefined;
  const previews = new Set<Pipeline>();

  const dropMain = (): void => {
    if (main === undefined) return;
    main.pipe.stop();
    main.track.stop();
    main = undefined;
  };

  return {
    async apply(track, choice) {
      if (choice.kind === "none") {
        dropMain();
        return track;
      }
      if (main !== undefined && main.source === track) {
        main.pipe.set(choice);
        return main.track;
      }
      dropMain();
      const s = await segmenter();
      const canvas = document.createElement("canvas");
      const pipe = new Pipeline(track, canvas, choice, s, deps, MAX_FPS, {
        w: OUT_MAX_W,
        h: OUT_MAX_H,
      });
      // Size the canvas before capturing so the track has dimensions from the start.
      const settings = track.getSettings?.() ?? {};
      const size = fitSize(settings.width ?? 640, settings.height ?? 360, OUT_MAX_W, OUT_MAX_H);
      canvas.width = size.w;
      canvas.height = size.h;
      const out = canvas.captureStream(MAX_FPS).getVideoTracks()[0];
      if (out === undefined) throw new Error("no output track");
      pipe.onError = () => {
        if (main?.pipe === pipe) dropMain();
      };
      pipe.start();
      main = { pipe, source: track, track: out };
      return out;
    },
    async preview(track, choice, canvas) {
      const s = await segmenter();
      const pipe = new Pipeline(track, canvas, choice, s, deps, 15, { w: 320, h: 180 });
      previews.add(pipe);
      pipe.start();
      return {
        set: (c) => pipe.set(c),
        stop() {
          pipe.stop();
          previews.delete(pipe);
        },
      };
    },
    stop() {
      dropMain();
      for (const p of previews) p.stop();
      previews.clear();
    },
  };
}

/** The real engine for this window, or undefined where it cannot work. */
export function browserBackgroundEngine(): BackgroundEngine | undefined {
  if (!backgroundSupported()) return undefined;
  return createBackgroundEngine({
    loadSegmenter: loadMediapipeSegmenter,
    image: () => loadImage(),
  });
}

/** A picked picture as a stored JPEG data URL (cover-cropped to 16:9, at most 1280x720). */
export async function readImageFile(file: Blob): Promise<string | undefined> {
  if (!file.type.startsWith("image/") || file.size > 25_000_000) return undefined;
  try {
    const bmp = await createImageBitmap(file);
    const r = coverRect(bmp.width, bmp.height, 16, 9);
    const size = fitSize(r.sw, r.sh, OUT_MAX_W, OUT_MAX_H);
    const cv = document.createElement("canvas");
    cv.width = size.w;
    cv.height = size.h;
    cv.getContext("2d")?.drawImage(bmp, r.sx, r.sy, r.sw, r.sh, 0, 0, size.w, size.h);
    bmp.close?.();
    for (const q of [0.85, 0.7, 0.55]) {
      const url = cv.toDataURL("image/jpeg", q);
      if (url.length <= MAX_IMAGE_URL) return url;
    }
  } catch {
    // Not a picture this window can decode.
  }
  return undefined;
}

// ---- the controller call-window talks to ----

export type BackgroundDeps = {
  engine: BackgroundEngine;
  strings: Strings;
  /** The processed (or raw) track to send changed: replace it on the peers and the self view. */
  onTrack(track: MediaStreamTrack): void;
  notice(text: string): void;
  render(): void;
  /** The raw camera track, if the camera is on. */
  raw(): MediaStreamTrack | undefined;
  store?: Store;
  pickImage?(): Promise<Blob | undefined>;
};

export type BackgroundController = {
  /** The camera started (or restarted): restore the saved choice. Resolves once it is applied. */
  attach(): Promise<void>;
  /** The camera stopped or the call ended. */
  detach(): void;
  /** The processed track, while an effect is on. */
  track(): MediaStreamTrack | undefined;
  /** "Office background" for my tile's tag. */
  tag(): string | undefined;
  choice(): BgChoice;
  /** The button for the control bar, with the menu when open. */
  button(): HTMLElement;
  open(): boolean;
  close(): void;
  dispose(): void;
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createBackgroundController(deps: BackgroundDeps): BackgroundController {
  const S = deps.strings;
  let applied: BgChoice = NO_BACKGROUND;
  let processed: MediaStreamTrack | undefined;
  let menuOpen = false;
  /** The tile the user clicked, not yet applied. */
  let pending: BgChoice = NO_BACKGROUND;
  let preview: { set(c: BgChoice): void; stop(): void } | undefined;
  let previewCanvas: HTMLCanvasElement | undefined;
  let previewNote: string | undefined;
  let menu: HTMLElement | undefined;
  let epoch = 0;

  const stopPreview = (): void => {
    preview?.stop();
    preview = undefined;
    previewCanvas = undefined;
    previewNote = undefined;
  };

  async function run(choice: BgChoice): Promise<boolean> {
    const raw = deps.raw();
    if (raw === undefined) return false;
    const mine = ++epoch;
    try {
      const out = await deps.engine.apply(raw, choice);
      if (mine !== epoch || deps.raw() !== raw) return true;
      applied = choice;
      processed = out === raw ? undefined : out;
      deps.onTrack(out);
      deps.render();
      return true;
    } catch {
      if (mine !== epoch) return true;
      // Segmentation could not run: the camera as it is, and say so.
      applied = NO_BACKGROUND;
      processed = undefined;
      try {
        await deps.engine.apply(raw, NO_BACKGROUND);
      } catch {
        // Nothing to undo.
      }
      deps.onTrack(raw);
      deps.notice(S.failed);
      deps.render();
      return false;
    }
  }

  async function startPreview(): Promise<void> {
    const raw = deps.raw();
    if (raw === undefined || previewCanvas === undefined) return;
    const canvas = previewCanvas;
    try {
      const p = await deps.engine.preview(raw, pending, canvas);
      if (previewCanvas !== canvas) {
        p.stop();
        return;
      }
      preview = p;
      p.set(pending);
    } catch {
      previewNote = S.failed;
      deps.render();
    }
  }

  function choose(c: BgChoice): void {
    pending = c;
    preview?.set(c);
    if (preview === undefined && previewCanvas !== undefined && previewNote === undefined)
      void startPreview();
    deps.render();
  }

  async function addImage(): Promise<void> {
    const file = await (deps.pickImage ?? pickFile)();
    if (file === undefined) return;
    const url = await readImageFile(file);
    if (url === undefined || !saveImage(url, deps.store ?? browserStore())) {
      deps.notice(S.imageFailed);
      return;
    }
    choose({ kind: "image" });
  }

  function closeMenu(): void {
    if (!menuOpen) return;
    menuOpen = false;
    stopPreview();
    menu = undefined;
    deps.render();
  }

  async function apply(): Promise<void> {
    const c = pending;
    saveChoice(c, deps.store ?? browserStore());
    closeMenu();
    await run(c);
  }

  const tileLabel = (c: BgChoice): string =>
    c.kind === "none"
      ? S.none
      : c.kind === "blur"
        ? S.blur
        : c.kind === "scene"
          ? S.scenes[c.id]
          : S.yourImage;

  function tile(c: BgChoice): HTMLButtonElement {
    const b = el("button", "call-bg-tile");
    b.type = "button";
    b.dataset["fid"] = `bg-${c.kind}${c.kind === "scene" ? `-${c.id}` : ""}`;
    const on = sameChoice(pending, c);
    b.classList.toggle("call-bg-tile--on", on);
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", tileLabel(c));
    b.classList.add(`call-bg-tile--${c.kind}`);
    if (c.kind === "scene") {
      const cv = el("canvas", "call-bg-thumb");
      cv.width = 64;
      cv.height = 44;
      cv.setAttribute("aria-hidden", "true");
      try {
        paintScene(cv, c.id);
      } catch {
        // No canvas here (tests): the tile keeps its name.
      }
      b.append(cv);
    } else if (c.kind === "image") {
      const url = loadImage(deps.store ?? browserStore());
      if (url !== undefined) b.style.backgroundImage = `url("${url}")`;
    }
    b.append(el("span", "call-bg-name", tileLabel(c)));
    b.addEventListener("click", () => choose(c));
    return b;
  }

  function buildMenu(): HTMLElement {
    const box = el("div", "call-popover call-bg-menu");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", S.menu);
    const wrap = el("div", "call-bg-preview");
    if (previewCanvas === undefined) {
      previewCanvas = el("canvas", "call-bg-canvas");
      previewCanvas.width = 320;
      previewCanvas.height = 180;
      previewCanvas.setAttribute("role", "img");
      previewCanvas.setAttribute("aria-label", S.preview);
      void startPreview();
    }
    wrap.append(previewCanvas);
    if (previewNote !== undefined) wrap.append(el("span", "call-bg-previewnote", previewNote));
    box.append(wrap);
    const grid = el("div", "call-bgs");
    grid.append(tile({ kind: "none" }), tile({ kind: "blur" }));
    for (const id of SCENE_IDS) grid.append(tile({ kind: "scene", id }));
    const add = el("button", "call-bg-tile call-bg-tile--add");
    add.type = "button";
    add.dataset["fid"] = "bg-add";
    add.setAttribute("aria-label", S.addImage);
    add.append(el("span", "call-bg-name", S.addImage));
    add.addEventListener("click", () => void addImage());
    const saved = loadImage(deps.store ?? browserStore());
    if (saved !== undefined) grid.append(tile({ kind: "image" }));
    grid.append(add);
    box.append(grid);
    box.append(el("p", "call-bg-note", S.note));
    const actions = el("div", "call-bg-actions");
    const cancel = el("button", "call-btn", S.cancel);
    cancel.type = "button";
    cancel.dataset["fid"] = "bg-cancel";
    cancel.addEventListener("click", closeMenu);
    const ok = el("button", "call-btn call-btn--primary", S.apply);
    ok.type = "button";
    ok.dataset["fid"] = "bg-apply";
    ok.addEventListener("click", () => void apply());
    actions.append(cancel, ok);
    box.append(actions);
    box.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        closeMenu();
      }
    });
    return box;
  }

  return {
    async attach() {
      const saved = loadChoice(deps.store ?? browserStore());
      if (saved.kind !== "none") await run(saved);
    },
    detach() {
      epoch++;
      stopPreview();
      menuOpen = false;
      menu = undefined;
      deps.engine.stop();
      applied = NO_BACKGROUND;
      processed = undefined;
    },
    track: () => processed,
    tag: () => choiceName(applied, S),
    choice: () => applied,
    button() {
      const wrap = el("span", "call-bgwrap");
      const on = applied.kind !== "none";
      const b = el("button", `call-ctl${menuOpen || on ? " call-ctl--on" : ""}`);
      b.type = "button";
      b.dataset["fid"] = "bg";
      b.title = S.button;
      b.setAttribute("aria-label", S.button);
      b.setAttribute("aria-haspopup", "dialog");
      b.setAttribute("aria-expanded", String(menuOpen));
      b.append(icon("background", 18));
      b.addEventListener("click", () => {
        if (menuOpen) {
          closeMenu();
          return;
        }
        pending = applied;
        menuOpen = true;
        deps.render();
      });
      wrap.append(b);
      if (menuOpen) {
        menu = buildMenu();
        wrap.append(menu);
      }
      return wrap;
    },
    open: () => menuOpen,
    close: closeMenu,
    dispose() {
      epoch++;
      stopPreview();
      deps.engine.stop();
    },
  };
}

function pickFile(): Promise<Blob | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.addEventListener("change", () => resolve(input.files?.[0]));
    input.addEventListener("cancel", () => resolve(undefined));
    input.click();
  });
}
