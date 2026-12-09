// Beta 2: the phone's side of the call extras (reactions, a raised hand, captions). The same wire
// format as the laptop (call-ext.ts in @jarvis/wire) over one negotiated RTCDataChannel per peer
// connection. Pure: the channel is an adapter (a fake in tests, react-native-webrtc's in the app).
// A peer that never opens its channel (an older build) just leaves the extras silent.
//
// Whatever arrives is attributed to the peer whose channel delivered it, parsed and capped by
// parseExtMessage, and reactions are rate-limited per sender on receipt as well as on sending.

import {
  type CaptionLine,
  createCaptionBoard,
  createHandTracker,
  type ExtMessage,
  encodeExtMessage,
  parseExtMessage,
  REACTIONS,
  type Reaction,
  reactionLimiter,
} from "@jarvis/wire";

/** My own key (peers are keyed by login, which never has a NUL). */
export const SELF_KEY = "\u0000self";
export const FLOAT_MS = 3_000;
export const NOTE_MS = 5_000;
/** At most this many emoji float over the call at once. */
const MAX_FLOATING = 12;

export type ExtChannel = {
  readonly open: boolean;
  send(text: string): void;
  onMessage(fn: (data: unknown) => void): void;
  onOpen(fn: () => void): void;
  close(): void;
};

export type FloatItem = { id: number; key: string; emoji: Reaction; x: number };

export type ExtrasState = {
  /** Logins with a raised hand (SELF_KEY for mine), longest-raised first. */
  hands: string[];
  floats: FloatItem[];
  /** "@login raised their hand", for a few seconds. */
  note?: { login: string };
  captions: CaptionLine[];
};

export type CallExtrasStore = {
  get(): ExtrasState;
  subscribe(fn: (s: ExtrasState) => void): () => void;
  attach(login: string, channel: ExtChannel): void;
  detach(login: string): void;
  reset(): void;
  react(emoji: string): boolean;
  toggleHand(): void;
  /** Fed with my own speaking state; lowers my hand after sustained speech. */
  speech(speaking: boolean): void;
  /** A segment from my own caption engine: put on the board and sent to everyone. */
  sendCaption(m: Extract<ExtMessage, { t: "cap" }>): void;
  /** True when at least one peer's channel is open (captions can reach someone). */
  hasOpenChannel(): boolean;
  /** Test/debug: deliver a message as if `login` had sent it. */
  receive(login: string, data: unknown): void;
  dispose(): void;
};

export type ExtrasDeps = {
  now?: () => number;
  rng?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
  /** Someone else raised a hand: the screen chimes/vibrates. */
  onHandRaised?: (login: string) => void;
  /** A final caption from `login` arrived (the screen may translate it). */
  onCaption?: (login: string, seg: Extract<ExtMessage, { t: "cap" }>) => void;
};

/** An extras store that does nothing: reactions, hands and captions are simply unavailable. */
export function inertExtrasStore(): CallExtrasStore {
  const empty: ExtrasState = { hands: [], floats: [], captions: [] };
  return {
    get: () => empty,
    subscribe: () => () => {},
    attach: () => {},
    detach: () => {},
    reset: () => {},
    react: () => false,
    toggleHand: () => {},
    speech: () => {},
    sendCaption: () => {},
    hasOpenChannel: () => false,
    receive: () => {},
    dispose: () => {},
  };
}

/** The wire helpers this store needs; a bundle built against a stale @jarvis/wire lacks them. */
const wireReady = (): boolean =>
  typeof reactionLimiter === "function" &&
  typeof createHandTracker === "function" &&
  typeof createCaptionBoard === "function" &&
  typeof parseExtMessage === "function" &&
  typeof encodeExtMessage === "function";

export function createCallExtrasStore(deps: ExtrasDeps = {}): CallExtrasStore {
  // Never take the call screen down for an optional feature: without the wire helpers
  // (a stale build) the extras are off and the call itself works.
  if (!wireReady()) return inertExtrasStore();
  const now = deps.now ?? Date.now;
  const rng = deps.rng ?? Math.random;
  const startTimer = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const stopTimer = deps.clearTimeout ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const listeners = new Set<(s: ExtrasState) => void>();
  const channels = new Map<string, ExtChannel>();
  const limits = new Map<string, { allow(): boolean }>();
  const sendLimit = reactionLimiter(now);
  const hands = createHandTracker();
  const board = createCaptionBoard(now);
  const timers = new Set<unknown>();
  let floats: FloatItem[] = [];
  let nextFloat = 1;
  let note: { login: string } | undefined;
  let noteTimer: unknown;
  let captionTimer: unknown;
  let state = snapshot();

  function snapshot(): ExtrasState {
    return {
      hands: hands.raised(),
      floats,
      ...(note === undefined ? {} : { note }),
      captions: board.lines(),
    };
  }
  function emit(): void {
    state = snapshot();
    for (const fn of [...listeners]) fn(state);
  }
  function later(fn: () => void, ms: number): void {
    const h = startTimer(() => {
      timers.delete(h);
      fn();
    }, ms);
    timers.add(h);
  }

  function float(key: string, emoji: Reaction): void {
    const item: FloatItem = { id: nextFloat++, key, emoji, x: Math.round(10 + rng() * 70) };
    floats = [...floats, item].slice(-MAX_FLOATING);
    later(() => {
      floats = floats.filter((f) => f.id !== item.id);
      emit();
    }, FLOAT_MS);
  }

  function armCaptionExpiry(): void {
    if (captionTimer !== undefined) stopTimer(captionTimer);
    // The board drops a line 6 s after its last update; repaint just after.
    captionTimer = startTimer(() => {
      captionTimer = undefined;
      emit();
    }, 6_100);
  }

  function sendTo(ch: ExtChannel, text: string): boolean {
    if (!ch.open) return false;
    try {
      ch.send(text);
      return true;
    } catch {
      return false;
    }
  }

  function broadcast(m: ExtMessage): boolean {
    let text: string;
    try {
      text = encodeExtMessage(m);
    } catch {
      return false;
    }
    let any = false;
    for (const ch of channels.values()) any = sendTo(ch, text) || any;
    return any;
  }

  function receive(login: string, data: unknown): void {
    const m = parseExtMessage(data);
    if (m === undefined) return;
    switch (m.t) {
      case "react": {
        let lim = limits.get(login);
        if (lim === undefined) {
          lim = reactionLimiter(now);
          limits.set(login, lim);
        }
        if (!lim.allow()) return;
        float(login, m.e);
        emit();
        return;
      }
      case "hand":
        if (m.up) {
          if (!hands.isUp(login)) {
            hands.raise(login, now());
            note = { login };
            if (noteTimer !== undefined) stopTimer(noteTimer);
            noteTimer = startTimer(() => {
              noteTimer = undefined;
              note = undefined;
              emit();
            }, NOTE_MS);
            deps.onHandRaised?.(login);
          }
        } else hands.lower(login);
        emit();
        return;
      case "cap":
        board.put(login, m);
        armCaptionExpiry();
        deps.onCaption?.(login, m);
        emit();
        return;
    }
  }

  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    attach(login, channel) {
      channels.get(login)?.close();
      channels.set(login, channel);
      channel.onMessage((data) => {
        if (channels.get(login) === channel) receive(login, data);
      });
      const hello = (): void => {
        // A hand raised before this peer's channel opened (a late joiner) is told now.
        if (hands.isUp(SELF_KEY)) sendTo(channel, encodeExtMessage({ t: "hand", up: true }));
      };
      channel.onOpen(hello);
      if (channel.open) hello();
    },
    detach(login) {
      const ch = channels.get(login);
      channels.delete(login);
      limits.delete(login);
      try {
        ch?.close();
      } catch {
        // Already closed.
      }
      board.drop(login);
      hands.lower(login);
      emit();
    },
    reset() {
      for (const login of [...channels.keys()]) {
        try {
          channels.get(login)?.close();
        } catch {
          // Already closed.
        }
      }
      channels.clear();
      limits.clear();
      hands.clear();
      board.clear();
      floats = [];
      note = undefined;
      for (const t of timers) stopTimer(t);
      timers.clear();
      if (noteTimer !== undefined) stopTimer(noteTimer);
      noteTimer = undefined;
      if (captionTimer !== undefined) stopTimer(captionTimer);
      captionTimer = undefined;
      emit();
    },
    react(emoji) {
      if (!(REACTIONS as readonly string[]).includes(emoji)) return false;
      if (!sendLimit.allow()) return false;
      float(SELF_KEY, emoji as Reaction);
      broadcast({ t: "react", e: emoji as Reaction });
      emit();
      return true;
    },
    toggleHand() {
      const up = !hands.isUp(SELF_KEY);
      if (up) hands.raise(SELF_KEY, now());
      else hands.lower(SELF_KEY);
      broadcast({ t: "hand", up });
      emit();
    },
    speech(speaking) {
      if (hands.speech(SELF_KEY, speaking, now())) {
        broadcast({ t: "hand", up: false });
        emit();
      }
    },
    sendCaption(m) {
      board.put(SELF_KEY, m);
      armCaptionExpiry();
      broadcast(m);
      emit();
    },
    hasOpenChannel: () => [...channels.values()].some((c) => c.open),
    receive,
    dispose() {
      listeners.clear();
      for (const t of timers) stopTimer(t);
      timers.clear();
    },
  };
}
