// Beta 2: call extras. KEEP BYTE-IDENTICAL (after this header) with packages/desktop/src/call-ext.ts: the desktop renderer has
// no bundler and imports only relative modules, so it keeps its own copy; the phone imports this one from @jarvis/wire
// (desktop/src/call-ext-copy.test.ts fails if they drift). Reactions, a raised hand and live captions travel over one
// RTCDataChannel per peer connection (negotiated, fixed id), never through the daemon:
// the peer connection is already DTLS-authenticated by the signed fingerprint, so the
// channel needs no frames of its own. Pure: parse/validate, size caps, rate limits and
// the small state machines; the renderer owns the channel and the painting.
//
// Whatever arrives is attributed to the peer whose channel delivered it, never to a
// field of the message, and is checked here the same way it was checked on sending.

/** The data channel's label and its negotiated id (both sides create it before the offer). */
export const EXT_CHANNEL_LABEL = "jarvis-call-ext";
export const EXT_CHANNEL_ID = 1;

/** The reactions, in picker order (keys 1-6). */
export const REACTIONS = ["👍", "❤️", "😂", "😮", "👏", "🎉"] as const;
export type Reaction = (typeof REACTIONS)[number];

/** A whole message, as UTF-8 JSON text. */
export const MAX_EXT_BYTES = 1024;
/** One caption segment's text, in code points. */
export const MAX_CAPTION_CHARS = 320;
export const MAX_CAPTION_LANG = 16;
/** Reactions: this many per window, per sender (applied on send and again on receive). */
export const REACTION_BURST = 5;
export const REACTION_WINDOW_MS = 3_000;
/** A caption segment older than this with no news is dropped from the screen. */
export const CAPTION_LIFETIME_MS = 6_000;
/** A hand lowers itself once the raiser has spoken this long without a pause. */
export const HAND_SPEECH_MS = 1_500;

export type ExtMessage =
  | { t: "react"; e: Reaction }
  | { t: "hand"; up: boolean }
  | {
      t: "cap";
      /** One utterance: interim updates share an id, the final one closes it. */
      id: number;
      final: boolean;
      text: string;
      /** The language the speaker said it in (a BCP-47 tag or "auto"). */
      lang: string;
    };

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

function exactKeys(o: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(o, k));
}

const LANG_RE = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,3}$/;

/** Caption text with control characters and bidi overrides taken out, trimmed, capped. */
export function cleanCaptionText(text: string): string {
  // Format characters (U+202A..202E, U+2066..2069) could reorder the surrounding UI.
  const cleaned = text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
    .replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...cleaned].slice(0, MAX_CAPTION_CHARS).join("");
}

/** The text of one message from a data channel, or undefined when it is not one of ours. */
export function parseExtMessage(raw: unknown): ExtMessage | undefined {
  if (typeof raw !== "string" || utf8Bytes(raw) > MAX_EXT_BYTES) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  switch (o["t"]) {
    case "react":
      if (!exactKeys(o, ["t", "e"])) return undefined;
      return (REACTIONS as readonly unknown[]).includes(o["e"])
        ? { t: "react", e: o["e"] as Reaction }
        : undefined;
    case "hand":
      if (!exactKeys(o, ["t", "up"]) || typeof o["up"] !== "boolean") return undefined;
      return { t: "hand", up: o["up"] };
    case "cap": {
      if (!exactKeys(o, ["t", "id", "final", "text", "lang"])) return undefined;
      const { id, final, text, lang } = o;
      if (typeof id !== "number" || !Number.isInteger(id) || id < 0 || id > 0x7fffffff)
        return undefined;
      if (typeof final !== "boolean" || typeof text !== "string" || typeof lang !== "string")
        return undefined;
      if (lang.length > MAX_CAPTION_LANG || (lang !== "auto" && !LANG_RE.test(lang)))
        return undefined;
      if ([...text].length > MAX_CAPTION_CHARS) return undefined;
      const clean = cleanCaptionText(text);
      if (clean === "") return undefined;
      return { t: "cap", id, final, text: clean, lang };
    }
    default:
      return undefined;
  }
}

/** The JSON text to put on the channel; throws when it would not pass `parseExtMessage`. */
export function encodeExtMessage(m: ExtMessage): string {
  const text = JSON.stringify(m.t === "cap" ? { ...m, text: cleanCaptionText(m.text) } : m);
  if (parseExtMessage(text) === undefined) throw new Error("not a call-extras message");
  return text;
}

/** A sliding window: `allow()` is true for at most `max` calls per `windowMs`. */
export function createRateLimiter(
  max: number,
  windowMs: number,
  now: () => number = Date.now,
): { allow(): boolean } {
  let stamps: number[] = [];
  return {
    allow() {
      const t = now();
      stamps = stamps.filter((s) => t - s < windowMs);
      if (stamps.length >= max) return false;
      stamps.push(t);
      return true;
    },
  };
}

/** One reaction limiter (5 per 3 s); one is kept for sending and one per peer for receiving. */
export const reactionLimiter = (now?: () => number): { allow(): boolean } =>
  createRateLimiter(REACTION_BURST, REACTION_WINDOW_MS, now);

/**
 * The raised hands of a call. A hand is the raiser's own state, set by their message (and
 * dropped with the peer); mine is kept here too. `speech(login, speaking, now)` lowers a hand
 * once its owner has spoken without a pause for HAND_SPEECH_MS.
 */
export type HandTracker = {
  raise(login: string, now?: number): void;
  lower(login: string): void;
  /** Feed a speaker's level state; true when it just lowered that person's hand. */
  speech(login: string, speaking: boolean, now?: number): boolean;
  isUp(login: string): boolean;
  /** Raised hands, longest-raised first. */
  raised(): string[];
  clear(): void;
};

export function createHandTracker(): HandTracker {
  const up = new Map<string, number>();
  const talking = new Map<string, number>();
  return {
    raise(login, now = Date.now()) {
      if (!up.has(login)) up.set(login, now);
      talking.delete(login);
    },
    lower(login) {
      up.delete(login);
      talking.delete(login);
    },
    speech(login, speaking, now = Date.now()) {
      if (!up.has(login)) return false;
      if (!speaking) {
        talking.delete(login);
        return false;
      }
      const since = talking.get(login) ?? now;
      talking.set(login, since);
      if (now - since < HAND_SPEECH_MS) return false;
      up.delete(login);
      talking.delete(login);
      return true;
    },
    isUp: (login) => up.has(login),
    raised: () => [...up.entries()].sort((a, b) => a[1] - b[1]).map(([l]) => l),
    clear() {
      up.clear();
      talking.clear();
    },
  };
}

/** What a speaker's caption looks like right now. */
export type CaptionLine = { login: string; id: number; text: string; final: boolean; lang: string };

/**
 * The latest caption line per speaker. An interim update replaces its utterance's line, a new id
 * starts a new line, a final closes it; a line with no news for CAPTION_LIFETIME_MS is dropped.
 * Updates for an older id than the one shown are ignored (messages arrive in order on the
 * channel, so that only guards against a peer that restarts its ids).
 */
export function createCaptionBoard(now: () => number = Date.now): {
  put(login: string, c: Extract<ExtMessage, { t: "cap" }>): CaptionLine;
  lines(): CaptionLine[];
  drop(login: string): void;
  clear(): void;
} {
  const byLogin = new Map<string, CaptionLine & { at: number }>();
  const live = (): [string, CaptionLine & { at: number }][] => {
    const t = now();
    for (const [k, v] of byLogin) if (t - v.at > CAPTION_LIFETIME_MS) byLogin.delete(k);
    return [...byLogin.entries()];
  };
  return {
    put(login, c) {
      const line = { login, id: c.id, text: c.text, final: c.final, lang: c.lang, at: now() };
      byLogin.set(login, line);
      return line;
    },
    lines: () =>
      live()
        .map(([, v]) => ({ ...v }))
        .map(({ at: _at, ...rest }) => rest),
    drop: (login) => void byLogin.delete(login),
    clear: () => byLogin.clear(),
  };
}
