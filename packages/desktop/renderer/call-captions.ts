// Beta 2 captions: the call window's half. The toggle and its popover, my own microphone through
// the on-device Whisper worker, the caption lines of everyone (mine and the segments that arrive
// over the data channel), and the translation of the others' final lines into my language.
//
// Only text leaves this computer, only while the toggle is on, and only to the people in the call.
// Everything from the network is painted with textContent.

import { createCaptionBoard, type ExtMessage } from "../src/call-ext.js";
import type { RendererApi } from "../src/ipc.js";
import type { MESSAGES } from "../src/messages.js";
import { createPipeline, type Pipeline, SAMPLE_RATE } from "./call-captions-engine.js";
import { icon } from "./collab-icons.js";

type Strings = ReturnType<typeof MESSAGES.callExtrasUi>["captions"];
type Seg = Extract<ExtMessage, { t: "cap" }>;

export const SPOKEN = ["auto", "ar-EG", "en"] as const;
export const TARGETS = ["off", "en", "ar", "fr", "es", "de", "tr", "ur", "hi", "pt", "ru"] as const;
export type CaptionSettings = { spoken: (typeof SPOKEN)[number]; to: (typeof TARGETS)[number] };
const KEY = "jarvis.call.captions";
const DEFAULTS: CaptionSettings = { spoken: "auto", to: "off" };

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** Per computer (this window's localStorage); a damaged or missing value is the default. */
export function loadCaptionSettings(storage?: StorageLike): CaptionSettings {
  try {
    const raw = JSON.parse((storage ?? localStorage).getItem(KEY) ?? "{}") as Record<
      string,
      unknown
    >;
    const spoken = (SPOKEN as readonly unknown[]).includes(raw["spoken"])
      ? (raw["spoken"] as CaptionSettings["spoken"])
      : DEFAULTS.spoken;
    const to = (TARGETS as readonly unknown[]).includes(raw["to"])
      ? (raw["to"] as CaptionSettings["to"])
      : DEFAULTS.to;
    return { spoken, to };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveCaptionSettings(s: CaptionSettings, storage?: StorageLike): void {
  try {
    (storage ?? localStorage).setItem(KEY, JSON.stringify(s));
  } catch {
    // Storage blocked: the choice lasts until the window closes.
  }
}

/** Whisper's code for a setting. */
export const whisperLang = (s: CaptionSettings["spoken"]): string => (s === "ar-EG" ? "ar" : s);

type CaptionApi = Pick<
  RendererApi,
  | "callCaptionModelStatus"
  | "callCaptionModelDownload"
  | "callCaptionModelCancel"
  | "callCaptionModelDelete"
  | "callTranslateCaption"
  | "onCallCaptionModel"
>;

export type CaptionsDeps = {
  api: CaptionApi;
  strings: Strings;
  /** Tells the other people (CallExtras.broadcast). */
  broadcast(m: ExtMessage): boolean;
  /** My own microphone track, or undefined; and whether the mic is on. */
  mic(): MediaStreamTrack | undefined;
  micOn(): boolean;
  render(): void;
  storage?: StorageLike;
  now?(): number;
  /** Tests: a stand-in worker. */
  createWorker?(): Worker;
};

export type Captions = {
  enabled(): boolean;
  /** The `cc` button and, while open, its popover. */
  toolbar(): HTMLElement;
  /** The caption bar, or undefined when there is nothing to show. */
  bar(): HTMLElement | undefined;
  /** A segment from another person (CallExtras onCaption). */
  receive(login: string, seg: Seg): void;
  /** The newest caption line for the PiP window. */
  latestCaption(): { name: string; text: string } | undefined;
  /** The microphone changed or was muted/unmuted. */
  micChanged(): void;
  popoverOpen(): boolean;
  /** Screenshot harness only: shows the bar without the model (no engine is started). */
  forceOn(): void;
  closePopover(): void;
  /** The call ended or the window closed: engine, lines and translations go. */
  reset(): void;
};

const SELF = "\u0000self";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (className !== undefined) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

export function createCaptions(deps: CaptionsDeps): Captions {
  const T = deps.strings;
  const now = deps.now ?? Date.now;
  const board = createCaptionBoard(now);
  let settings = loadCaptionSettings(deps.storage);
  let on = false;
  let open = false;
  let model: { installed: boolean; totalBytes: number; rootUrl: string; name: string } | undefined;
  let progress: { done: number; total: number } | "failed" | undefined;
  let engine: "idle" | "loading" | "ready" | "failed" = "idle";
  let worker: Worker | undefined;
  let pipeline: Pipeline | undefined;
  let stopAudio: (() => void) | undefined;
  const translations = new Map<string, string>();
  const asked = new Set<string>();
  let expiry: ReturnType<typeof setTimeout> | undefined;
  /** Announced to screen readers: finals only, one node kept across renders. */
  const live = el("div", "call-captions-live");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("role", "log");
  let progressEl: HTMLElement | undefined;
  let jobs = 0;
  const waiting = new Map<number, { ok(t: string): void; bad(): void }>();

  const stopListening = (() => {
    deps.api.onCallCaptionModel?.((p) => {
      if (p.state === "downloading") {
        progress = { done: p.done, total: p.total };
        if (progressEl !== undefined && open) paintProgress();
        return;
      }
      progress = p.state === "failed" ? "failed" : undefined;
      void refreshModel().then(() => {
        if (p.state === "installed" && on) startEngine();
        deps.render();
      });
    });
    return () => undefined;
  })();
  void stopListening;

  async function refreshModel(): Promise<void> {
    try {
      const s = await deps.api.callCaptionModelStatus();
      if (s !== undefined) model = s;
    } catch {
      // Not in a desktop host.
    }
  }

  function paintProgress(): void {
    if (progressEl === undefined || progress === undefined || progress === "failed") return;
    const pct = Math.min(100, Math.floor((progress.done / Math.max(1, progress.total)) * 100));
    progressEl.textContent = T.model.progress(pct);
  }

  // ---- the engine: my microphone → worker → segments ----

  function transcribe(audio: Float32Array, lang: string): Promise<string> {
    return new Promise((resolve, reject) => {
      if (worker === undefined) return reject(new Error("no worker"));
      const job = ++jobs;
      waiting.set(job, { ok: resolve, bad: () => reject(new Error("failed")) });
      worker.postMessage({ type: "run", job, audio, lang }, [audio.buffer]);
    });
  }

  function startEngine(): void {
    if (
      !on ||
      model === undefined ||
      !model.installed ||
      engine === "loading" ||
      engine === "ready"
    )
      return;
    const track = deps.mic();
    if (track === undefined) return;
    engine = "loading";
    deps.render();
    try {
      worker =
        deps.createWorker?.() ??
        new Worker(new URL("./call-captions-worker.js", import.meta.url), { type: "module" });
    } catch {
      engine = "failed";
      deps.render();
      return;
    }
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as { type?: string; job?: number; text?: string };
      if (m.type === "ready") {
        engine = "ready";
        beginCapture(track);
        deps.render();
      } else if (m.type === "error") {
        engine = "failed";
        stopEngine(false);
        deps.render();
      } else if (typeof m.job === "number") {
        const w = waiting.get(m.job);
        waiting.delete(m.job);
        if (m.type === "result") w?.ok(m.text ?? "");
        else w?.bad();
      }
    };
    worker.postMessage({ type: "init", rootUrl: model.rootUrl, model: model.name });
  }

  function beginCapture(track: MediaStreamTrack): void {
    pipeline = createPipeline({
      transcribe,
      lang: () => whisperLang(settings.spoken),
      send: (m) => {
        if (on && deps.micOn()) deps.broadcast(m);
      },
      onOwn: (m) => {
        if (on) {
          board.put(SELF, m);
          scheduleExpiry();
          deps.render();
        }
      },
      onFail: () => {
        engine = "failed";
        stopEngine(false);
        deps.render();
      },
    });
    try {
      const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
      const src = ctx.createMediaStreamSource(new MediaStream([track]));
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const mute = ctx.createGain();
      mute.gain.value = 0;
      proc.onaudioprocess = (ev) => {
        if (!deps.micOn() || !on) return;
        pipeline?.feed(new Float32Array(ev.inputBuffer.getChannelData(0)));
      };
      src.connect(proc);
      proc.connect(mute);
      mute.connect(ctx.destination);
      stopAudio = () => {
        proc.onaudioprocess = null;
        try {
          src.disconnect();
          proc.disconnect();
          mute.disconnect();
        } catch {
          // Already disconnected.
        }
        void ctx.close().catch(() => undefined);
      };
    } catch {
      engine = "failed";
      stopEngine(false);
    }
  }

  function stopEngine(resetState = true): void {
    stopAudio?.();
    stopAudio = undefined;
    pipeline?.dispose();
    pipeline = undefined;
    for (const w of waiting.values()) w.bad();
    waiting.clear();
    worker?.terminate();
    worker = undefined;
    if (resetState) engine = "idle";
  }

  // ---- lines and translation ----

  function scheduleExpiry(): void {
    if (expiry !== undefined) clearTimeout(expiry);
    expiry = setTimeout(() => {
      expiry = undefined;
      deps.render();
    }, 6_100);
  }

  function baseLang(l: string): string {
    return l.split("-")[0]?.toLowerCase() ?? l;
  }

  function receive(login: string, seg: Seg): void {
    if (!on) return;
    board.put(login, seg);
    scheduleExpiry();
    if (seg.final) {
      live.textContent = `${login}: ${seg.text}`;
      void translate(login, seg);
    }
    deps.render();
  }

  async function translate(login: string, seg: Seg): Promise<void> {
    const to = settings.to;
    if (to === "off") return;
    const from = baseLang(seg.lang);
    if (from === to) return;
    const key = `${login}:${seg.id}`;
    if (asked.has(key)) return;
    asked.add(key);
    try {
      const r = await deps.api.callTranslateCaption({
        text: seg.text,
        from: from === "auto" ? "auto" : from,
        to,
      });
      if (r?.ok !== true) return;
      // Stale guard: the line may have moved on, or the target changed, while this was away.
      const cur = board.lines().find((l) => l.login === login);
      if (cur === undefined || cur.id !== seg.id || cur.text !== seg.text || settings.to !== to)
        return;
      translations.set(key, r.text);
      deps.render();
    } catch {
      // Original only.
    }
  }

  function lineParts(l: { login: string; id: number; text: string }): {
    main: string;
    orig?: string;
  } {
    const t = translations.get(`${l.login}:${l.id}`);
    return t !== undefined && settings.to !== "off" ? { main: t, orig: l.text } : { main: l.text };
  }

  function bar(): HTMLElement | undefined {
    if (!on) return undefined;
    const lines = board.lines();
    const status =
      engine === "loading"
        ? T.model.loading
        : engine === "failed"
          ? T.model.engineFailed
          : undefined;
    if (lines.length === 0 && status === undefined) return undefined;
    const box = el("div", "call-captions");
    box.setAttribute("aria-label", T.live);
    for (const l of lines) {
      const row = el("div", "call-caption");
      const name = el("bdi", "call-caption-name", l.login === SELF ? T.you : `@${l.login}`);
      const { main, orig } = lineParts(l);
      const text = el("span", "call-caption-text", main);
      text.dir = "auto";
      if (!l.final) text.classList.add("call-caption-text--interim");
      row.append(name, text);
      box.append(row);
      if (orig !== undefined) {
        const o = el("div", "call-caption-orig", orig);
        o.dir = "auto";
        box.append(o);
      }
    }
    if (status !== undefined) {
      const s = el("div", "call-caption-status", status);
      s.setAttribute("role", "status");
      box.append(s);
    }
    box.append(live);
    return box;
  }

  // ---- the toolbar button and popover ----

  function setOn(v: boolean): void {
    on = v;
    if (on) {
      void refreshModel().then(() => {
        startEngine();
        deps.render();
      });
    } else {
      stopEngine();
      board.clear();
      translations.clear();
      asked.clear();
      live.textContent = "";
    }
    deps.render();
  }

  function select<T extends string>(
    fid: string,
    label: string,
    values: readonly T[],
    current: T,
    name: (v: T) => string,
    onChange: (v: T) => void,
  ): HTMLElement {
    const row = el("label", "call-cap-row");
    row.append(el("span", "call-cap-label", label));
    const sel = el("select", "call-cap-select");
    sel.dataset["fid"] = fid;
    for (const v of values) {
      const o = el("option", undefined, name(v));
      o.value = v;
      o.selected = v === current;
      sel.append(o);
    }
    sel.addEventListener("change", () => onChange(sel.value as T));
    row.append(sel);
    return row;
  }

  function modelRow(): HTMLElement {
    const row = el("div", "call-cap-model");
    const mb = Math.round((model?.totalBytes ?? 0) / 1_000_000);
    row.append(el("div", "call-cap-model-title", T.model.title(mb)));
    const status = el("div", "call-cap-model-status");
    progressEl = status;
    const actions = el("div", "call-cap-model-actions");
    const btn = (fid: string, label: string, fn: () => void): HTMLButtonElement => {
      const b = el("button", "call-btn", label);
      b.type = "button";
      b.dataset["fid"] = fid;
      b.addEventListener("click", fn);
      return b;
    };
    const downloading = progress !== undefined && progress !== "failed";
    if (model?.installed === true) {
      status.textContent = T.model.ready;
      actions.append(
        btn("cc-delete", T.model.remove, () => {
          void deps.api.callCaptionModelDelete().then(async () => {
            stopEngine();
            await refreshModel();
            deps.render();
          });
        }),
      );
    } else if (downloading) {
      paintProgress();
      actions.append(
        btn("cc-cancel", T.model.cancel, () => void deps.api.callCaptionModelCancel()),
      );
    } else {
      status.textContent = progress === "failed" ? T.model.failed : T.model.missing;
      actions.append(
        btn("cc-download", T.model.download, () => {
          progress = { done: 0, total: model?.totalBytes ?? 1 };
          void deps.api.callCaptionModelDownload().then(() => deps.render());
          deps.render();
        }),
      );
    }
    row.append(status, actions);
    return row;
  }

  function popover(): HTMLElement {
    const pop = el("div", "call-popover call-cap-pop");
    pop.setAttribute("role", "group");
    pop.setAttribute("aria-label", T.panel);
    const toggle = el("button", "call-cap-toggle");
    toggle.type = "button";
    toggle.dataset["fid"] = "cc-toggle";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", String(on));
    toggle.append(
      el("span", "call-cap-label", T.show),
      el("span", on ? "call-switch call-switch--on" : "call-switch"),
    );
    toggle.addEventListener("click", () => setOn(!on));
    pop.append(toggle);
    pop.append(
      select(
        "cc-to",
        T.translateTo,
        TARGETS,
        settings.to,
        (v) => (v === "off" ? T.off : T.language(v)),
        (v) => {
          settings = { ...settings, to: v };
          saveCaptionSettings(settings, deps.storage);
          deps.render();
        },
      ),
      select(
        "cc-from",
        T.iSpeak,
        SPOKEN,
        settings.spoken,
        (v) => (v === "auto" ? T.auto : T.language(v)),
        (v) => {
          settings = { ...settings, spoken: v };
          saveCaptionSettings(settings, deps.storage);
        },
      ),
    );
    pop.append(modelRow(), el("div", "call-cap-note", T.note));
    pop.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        open = false;
        deps.render();
      }
    });
    return pop;
  }

  function toolbar(): HTMLElement {
    const wrap = el("span", "call-react call-caps");
    const b = el("button", `call-ctl${on ? " call-ctl--on" : ""}`);
    b.type = "button";
    b.dataset["fid"] = "cc";
    b.title = T.button;
    b.setAttribute("aria-label", T.button);
    b.setAttribute("aria-haspopup", "true");
    b.setAttribute("aria-expanded", String(open));
    b.setAttribute("aria-pressed", String(on));
    b.append(icon("cc", 18));
    b.addEventListener("click", () => {
      open = !open;
      if (open) void refreshModel().then(() => deps.render());
      deps.render();
    });
    wrap.append(b);
    if (open) wrap.append(popover());
    return wrap;
  }

  return {
    enabled: () => on,
    toolbar,
    bar,
    receive,
    latestCaption() {
      const lines = board.lines();
      const l = lines[lines.length - 1];
      if (!on || l === undefined) return undefined;
      return { name: l.login === SELF ? T.you : `@${l.login}`, text: lineParts(l).main };
    },
    micChanged() {
      if (on && engine === "idle") startEngine();
    },
    popoverOpen: () => open,
    forceOn() {
      on = true;
    },
    closePopover() {
      if (!open) return;
      open = false;
      deps.render();
    },
    reset() {
      on = false;
      open = false;
      stopEngine();
      board.clear();
      translations.clear();
      asked.clear();
      live.textContent = "";
      if (expiry !== undefined) clearTimeout(expiry);
    },
  };
}
