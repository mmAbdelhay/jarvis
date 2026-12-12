// Chat settings that live on this phone only: the emoji used lately and which conversations are
// muted here. A small JSON file of its own (chat-local.json), so it never touches Settings' prefs.
import type { PrefsStore } from "./prefs";

/** "auto" follows the device's locale; it is stored as absence. */
export type TimeFormat = "auto" | "12h" | "24h";

/** Chat text size (Settings): the chat's own fonts only, on top of the OS font scale. */
export type TextSize = "small" | "default" | "large" | "larger";
export const TEXT_SIZES: readonly TextSize[] = ["small", "default", "large", "larger"];
/** What each size multiplies the chat's fonts by. */
export const TEXT_SCALE: Record<TextSize, number> = {
  small: 0.9,
  default: 1,
  large: 1.15,
  larger: 1.3,
};

/** `messageSound` (only `false` is stored), `timeFormat` and `textSize` are absent while at
 *  their defaults. */
export type ChatLocal = {
  recent: string[];
  muted: string[];
  messageSound?: false;
  timeFormat?: "12h" | "24h";
  textSize?: "small" | "large" | "larger";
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
    const messageSound = o.messageSound === false ? { messageSound: false as const } : {};
    const timeFormat =
      o.timeFormat === "12h" || o.timeFormat === "24h"
        ? { timeFormat: o.timeFormat as "12h" | "24h" }
        : {};
    const textSize =
      o.textSize === "small" || o.textSize === "large" || o.textSize === "larger"
        ? { textSize: o.textSize as "small" | "large" | "larger" }
        : {};
    return {
      recent: strings(o.recent, RECENT_MAX),
      muted: strings(o.muted, 500),
      ...messageSound,
      ...timeFormat,
      ...textSize,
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

/** Whether a chat message that arrives while the app is open plays its sound. */
export const messageSoundOn = (local: ChatLocal): boolean => local.messageSound !== false;

export function setMessageSound(local: ChatLocal, on: boolean): ChatLocal {
  const { messageSound: _drop, ...rest } = local;
  return on ? rest : { ...rest, messageSound: false };
}

export function setTimeFormat(local: ChatLocal, format: TimeFormat): ChatLocal {
  const { timeFormat: _drop, ...rest } = local;
  return format === "auto" ? rest : { ...rest, timeFormat: format };
}

export const textSizeOf = (local: ChatLocal): TextSize => local.textSize ?? "default";

export function setTextSize(local: ChatLocal, size: TextSize): ChatLocal {
  const { textSize: _drop, ...rest } = local;
  return size === "default" ? rest : { ...rest, textSize: size };
}

export type ChatLocalStore = {
  get(): ChatLocal;
  subscribe(fn: (v: ChatLocal) => void): () => void;
  load(): Promise<void>;
  noteRecent(emoji: string): void;
  toggleMuted(conv: string): void;
  setMessageSound(on: boolean): void;
  setTimeFormat(format: TimeFormat): void;
  setTextSize(size: TextSize): void;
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
    setMessageSound: (on) => set(setMessageSound(state, on)),
    setTimeFormat: (format) => set(setTimeFormat(state, format)),
    setTextSize: (size) => set(setTextSize(state, size)),
  };
}
