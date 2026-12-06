// Beta 2: the phone's live captions. Same rules as the laptop: only MY microphone is turned to
// text, on this phone (Android's on-device recognizer, never a network one), only text goes to the
// others over the call's data channel, nothing is stored after the call, and receivers may
// translate a FINAL segment into their language through the paired laptop's Claude (call:translate
// over the existing bridge). Translation is optional: without it the original shows.
//
// Pure: the recognizer is an adapter (call-speech.ts is the real one), the laptop is `ask`.

import { cleanCaptionText, type ExtMessage, MAX_CAPTION_CHARS } from "@jarvis/wire";

/** Keep in step with packages/desktop/src/call-translate.ts TRANSLATE_LANGS. */
export const TRANSLATE_LANGS = [
  "en",
  "ar",
  "fr",
  "es",
  "de",
  "tr",
  "ur",
  "hi",
  "pt",
  "ru",
] as const;
export type TranslateLang = (typeof TRANSLATE_LANGS)[number];

/** What "I speak" offers; the value is the BCP-47 tag the recognizer gets ("auto": the device language). */
export const SPOKEN_LANGS = ["ar-EG", "en-US", "auto"] as const;
export type SpokenLang = (typeof SPOKEN_LANGS)[number];

export type CaptionSettings = {
  /** "Show captions": reading others' captions, and sending mine. Off for every new call. */
  spoken: SpokenLang;
  translateTo: TranslateLang | "off";
};

export const DEFAULT_CAPTION_SETTINGS: CaptionSettings = { spoken: "ar-EG", translateTo: "off" };

export function parseCaptionSettings(text: string | undefined): CaptionSettings {
  if (text === undefined) return DEFAULT_CAPTION_SETTINGS;
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    const spoken = (SPOKEN_LANGS as readonly unknown[]).includes(v["spoken"])
      ? (v["spoken"] as SpokenLang)
      : DEFAULT_CAPTION_SETTINGS.spoken;
    const to = v["translateTo"];
    const translateTo =
      to === "off" || (TRANSLATE_LANGS as readonly unknown[]).includes(to)
        ? (to as CaptionSettings["translateTo"])
        : "off";
    return { spoken, translateTo };
  } catch {
    return DEFAULT_CAPTION_SETTINGS;
  }
}

export type KeyValueStore = {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
};

// ---- the recognizer adapter ----

export type RecognizerError = "unavailable" | "no-language-pack" | "permission" | "failed";

export type Recognizer = {
  /** Starts continuous recognition of `lang` ("auto": the device language). Never a network service. */
  start(
    lang: SpokenLang,
    on: {
      partial(text: string): void;
      final(text: string): void;
      error(kind: RecognizerError): void;
    },
  ): Promise<void>;
  stop(): void;
};

/** Interim updates are sent at most this often. */
export const PARTIAL_MS = 450;

/** Turns recognizer results into caption segments: an utterance id per sentence, throttled interims. */
export function createSegmenter(deps: {
  lang: () => string;
  send(m: Extract<ExtMessage, { t: "cap" }>): void;
  now?: () => number;
}): { partial(text: string): void; final(text: string): void; reset(): void } {
  const now = deps.now ?? Date.now;
  let id = 0;
  let lastPartial = -Infinity;
  const body = (text: string): string =>
    [...cleanCaptionText(text)].slice(0, MAX_CAPTION_CHARS).join("");
  return {
    partial(text) {
      const t = body(text);
      if (t === "" || now() - lastPartial < PARTIAL_MS) return;
      lastPartial = now();
      deps.send({ t: "cap", id, final: false, text: t, lang: deps.lang() });
    },
    final(text) {
      const t = body(text);
      if (t !== "") deps.send({ t: "cap", id, final: true, text: t, lang: deps.lang() });
      id += 1;
      lastPartial = -Infinity;
    },
    reset() {
      id += 1;
      lastPartial = -Infinity;
    },
  };
}

// ---- translation ----

export const TRANSLATE_CACHE = 200;
/** Translation requests per window: the laptop caps at 20 per 10 s; stay under it. */
const TRANSLATE_RATE = 12;
const TRANSLATE_WINDOW_MS = 10_000;

export type TranslateAsk = (input: {
  text: string;
  from: TranslateLang | "auto";
  to: TranslateLang;
}) => Promise<{ ok: true; text: string } | { ok: false }>;

const primary = (lang: string): string => lang.split("-")[0]?.toLowerCase() ?? "";

/** The wire `lang` of a segment as a translate source: a known language, else "auto". */
export function sourceLang(lang: string): TranslateLang | "auto" {
  const p = primary(lang);
  return (TRANSLATE_LANGS as readonly string[]).includes(p) ? (p as TranslateLang) : "auto";
}

export type CaptionsState = {
  on: boolean;
  settings: CaptionSettings;
  /** The recognizer is starting, running, or could not run (and why). */
  engine: "idle" | "starting" | "running" | { error: RecognizerError };
  /** Translations by "login:id" for final segments. */
  translations: Record<string, string>;
};

export type CaptionsController = {
  get(): CaptionsState;
  subscribe(fn: (s: CaptionsState) => void): () => void;
  load(): Promise<void>;
  setOn(on: boolean): void;
  setSpoken(l: SpokenLang): void;
  setTranslateTo(l: TranslateLang | "off"): void;
  /** My microphone was muted/unmuted: a muted mic produces nothing. */
  micChanged(on: boolean): void;
  /** Wire this to the extras store's onCaption. */
  onCaption(login: string, seg: Extract<ExtMessage, { t: "cap" }>): void;
  /** The call ended. */
  reset(): void;
};

export function createCaptionsController(deps: {
  recognizer: Recognizer;
  store: KeyValueStore;
  ask: TranslateAsk;
  send(m: Extract<ExtMessage, { t: "cap" }>): void;
  /** The mic is on right now. */
  micOn(): boolean;
  now?: () => number;
}): CaptionsController {
  const now = deps.now ?? Date.now;
  const listeners = new Set<(s: CaptionsState) => void>();
  const cache = new Map<string, string>();
  const stamps: number[] = [];
  let inFlight = 0;
  let generation = 0;
  let state: CaptionsState = {
    on: false,
    settings: DEFAULT_CAPTION_SETTINGS,
    engine: "idle",
    translations: {},
  };
  const segmenter = createSegmenter({
    lang: () => (state.settings.spoken === "auto" ? "auto" : state.settings.spoken),
    send: (m) => deps.send(m),
    now,
  });

  /** Keeps the newest translations only (a long call must not grow without bound). */
  const withTranslation = (key: string, text: string): Record<string, string> => {
    const next = { ...state.translations, [key]: text };
    const keys = Object.keys(next);
    for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete next[k];
    return next;
  };

  const set = (patch: Partial<CaptionsState>): void => {
    state = { ...state, ...patch };
    for (const fn of [...listeners]) fn(state);
  };

  async function startEngine(): Promise<void> {
    if (!state.on || !deps.micOn() || state.engine === "running" || state.engine === "starting")
      return;
    const gen = ++generation;
    set({ engine: "starting" });
    try {
      await deps.recognizer.start(state.settings.spoken, {
        partial: (t) => gen === generation && segmenter.partial(t),
        final: (t) => gen === generation && segmenter.final(t),
        error: (kind) => {
          if (gen !== generation) return;
          set({ engine: { error: kind } });
        },
      });
      if (gen === generation && (state.engine as CaptionsState["engine"]) === "starting")
        set({ engine: "running" });
    } catch {
      if (gen === generation) set({ engine: { error: "failed" } });
    }
  }

  function stopEngine(): void {
    generation += 1;
    try {
      deps.recognizer.stop();
    } catch {
      // Already stopped.
    }
    segmenter.reset();
    if (state.engine !== "idle") set({ engine: "idle" });
  }

  function allowed(): boolean {
    const t = now();
    while (stamps.length > 0 && t - (stamps[0] as number) >= TRANSLATE_WINDOW_MS) stamps.shift();
    if (stamps.length >= TRANSLATE_RATE || inFlight >= 3) return false;
    stamps.push(t);
    return true;
  }

  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async load() {
      const text = await deps.store.read().catch(() => undefined);
      set({ settings: parseCaptionSettings(text) });
    },
    setOn(on) {
      if (on === state.on) return;
      set({ on });
      if (on) void startEngine();
      else stopEngine();
    },
    setSpoken(l) {
      set({ settings: { ...state.settings, spoken: l } });
      void deps.store.write(JSON.stringify(state.settings)).catch(() => undefined);
      if (state.engine !== "idle") {
        stopEngine();
        void startEngine();
      }
    },
    setTranslateTo(l) {
      cache.clear();
      set({ settings: { ...state.settings, translateTo: l }, translations: {} });
      void deps.store.write(JSON.stringify(state.settings)).catch(() => undefined);
    },
    micChanged(on) {
      if (!state.on) return;
      if (on) void startEngine();
      else stopEngine();
    },
    onCaption(login, seg) {
      const to = state.settings.translateTo;
      if (!state.on || to === "off" || !seg.final) return;
      const from = sourceLang(seg.lang);
      if (from === to) return;
      const key = `${login}:${seg.id}`;
      const ck = `${to}\u0000${seg.text}`;
      const hit = cache.get(ck);
      if (hit !== undefined) {
        set({ translations: withTranslation(key, hit) });
        return;
      }
      if (!allowed()) return;
      inFlight++;
      const asked = to;
      void deps
        .ask({ text: seg.text, from, to })
        .then((r) => {
          // A late answer for a language the user has since changed is dropped.
          if (!r.ok || state.settings.translateTo !== asked) return;
          cache.set(ck, r.text);
          if (cache.size > TRANSLATE_CACHE) cache.delete(cache.keys().next().value as string);
          set({ translations: withTranslation(key, r.text) });
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight--;
        });
    },
    reset() {
      stopEngine();
      cache.clear();
      set({ on: false, translations: {} });
    },
  };
}
