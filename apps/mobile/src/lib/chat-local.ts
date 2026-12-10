// Chat settings that live on this phone only: the emoji used lately and which conversations are
// muted here. A small JSON file of its own (chat-local.json), so it never touches Settings' prefs.
import type { PrefsStore } from "./prefs";

/** "auto" follows the device's locale; it is stored as absence. */
export type TimeFormat = "auto" | "12h" | "24h";
export const DEFAULT_SOUND_VOLUME = 80;

/** `soundVolume` (0..100) and `timeFormat` are absent while they are at their defaults. */
export type ChatLocal = {
  recent: string[];
  muted: string[];
  soundVolume?: number;
  timeFormat?: "12h" | "24h";
};
export const RECENT_MAX = 24;
const EMPTY: ChatLocal = { recent: [], muted: [] };

export function parseChatLocal(text: string | undefined): ChatLocal {
  if (text === undefined) return EMPTY;
  try {
    const v = JSON.parse(text) as unknown;
    if (typeof v !== "object" || v === null) return EMPTY;
    const o = v as Record<string, unknown>;
    const strings = (x: unknown, max: number): string[] =>
      Array.isArray(x)
        ? x
            .filter((s): s is string => typeof s === "string" && s !== "" && s.length <= 64)
            .slice(0, max)
        : [];
    const vol = o.soundVolume;
    const soundVolume =
      typeof vol === "number" && Number.isInteger(vol) && vol >= 0 && vol <= 100 && vol !== 80
        ? { soundVolume: vol }
        : {};
    const timeFormat =
      o.timeFormat === "12h" || o.timeFormat === "24h"
        ? { timeFormat: o.timeFormat as "12h" | "24h" }
        : {};
    return {
      recent: strings(o.recent, RECENT_MAX),
      muted: strings(o.muted, 500),
      ...soundVolume,
      ...timeFormat,
    };
  } catch {
    return EMPTY;
  }
}

/** `emoji` first, the rest after it without a repeat, at most RECENT_MAX. */
export function noteRecent(local: ChatLocal, emoji: string): ChatLocal {
  return {
    ...local,
    recent: [emoji, ...local.recent.filter((e) => e !== emoji)].slice(0, RECENT_MAX),
  };
}

export function toggleMuted(local: ChatLocal, conv: string): ChatLocal {
  return {
    ...local,
    muted: local.muted.includes(conv)
      ? local.muted.filter((c) => c !== conv)
      : [...local.muted, conv],
  };
}

/** The notification chime's volume, 0..100 (default 80). */
export const volumeOf = (local: ChatLocal): number => local.soundVolume ?? DEFAULT_SOUND_VOLUME;

export function setSoundVolume(local: ChatLocal, volume: number): ChatLocal {
  const v = Math.max(0, Math.min(100, Math.round(volume)));
  const { soundVolume: _drop, ...rest } = local;
  return v === DEFAULT_SOUND_VOLUME ? rest : { ...rest, soundVolume: v };
}

export function setTimeFormat(local: ChatLocal, format: TimeFormat): ChatLocal {
  const { timeFormat: _drop, ...rest } = local;
  return format === "auto" ? rest : { ...rest, timeFormat: format };
}

export type ChatLocalStore = {
  get(): ChatLocal;
  subscribe(fn: (v: ChatLocal) => void): () => void;
  load(): Promise<void>;
  noteRecent(emoji: string): void;
  toggleMuted(conv: string): void;
  setSoundVolume(volume: number): void;
  setTimeFormat(format: TimeFormat): void;
};

export function createChatLocalStore(file: PrefsStore): ChatLocalStore {
  let state: ChatLocal = EMPTY;
  const listeners = new Set<(v: ChatLocal) => void>();
  let loaded = false;
  const set = (next: ChatLocal) => {
    state = next;
    for (const l of [...listeners]) l(state);
    void file.write(JSON.stringify(state)).catch(() => undefined);
  };
  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async load() {
      if (loaded) return;
      loaded = true;
      try {
        state = parseChatLocal(await file.read());
      } catch {
        state = EMPTY;
      }
      for (const l of [...listeners]) l(state);
    },
    noteRecent: (emoji) => set(noteRecent(state, emoji)),
    toggleMuted: (conv) => set(toggleMuted(state, conv)),
    setSoundVolume: (volume) => set(setSoundVolume(state, volume)),
    setTimeFormat: (format) => set(setTimeFormat(state, format)),
  };
}
