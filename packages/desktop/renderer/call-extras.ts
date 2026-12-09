// Beta 2: the call's extras that ride the peers' data channels: reactions, raised hands and the
// caption segments of whoever has captions on. The channel plumbing and the small state live
// here; call-window.ts owns the peer connections and calls `attach`/`detach`, asks for the
// toolbar buttons, and decorates each tile.
//
// Rules: whatever arrives is attributed to the peer whose channel delivered it; every message
// goes through parseExtMessage (size, shape, whitelist) and reactions through a per-sender rate
// limit on receipt as well as on sending; everything is painted with textContent.

import type { ExtMessage } from "../src/call-ext.js";
import {
  createHandTracker,
  encodeExtMessage,
  parseExtMessage,
  REACTIONS,
  reactionLimiter,
} from "../src/call-ext.js";
import type { MESSAGES } from "../src/messages.js";
import type { CallAudio } from "./call-audio.js";
import { icon } from "./collab-icons.js";

type Strings = ReturnType<typeof MESSAGES.callExtrasUi>;

/** My own key, as call-window.ts names it (peers are keyed by login). */
export const SELF_KEY = "\u0000self";

const FLOAT_MS = 3_000;
const BANNER_MS = 5_000;
/** At most this many emoji float over one tile at once. */
const MAX_FLOATING = 12;

export type ExtrasDeps = {
  strings: Strings;
  /** Repaint the call window (the toolbar or a badge changed). */
  render(): void;
  audio?: CallAudio;
  reducedMotion?(): boolean;
  rng?(): number;
  now?(): number;
  /** A caption segment from `login` (the captions feature paints it). */
  onCaption?(login: string, segment: Extract<ExtMessage, { t: "cap" }>): void;
};

export type CallExtras = {
  /** A peer's data channel: start listening, and tell the peer my hand if it is up. */
  attach(login: string, channel: RTCDataChannel): void;
  /** The peer is gone: its channel, hand and floating emoji go with it. */
  detach(login: string): void;
  /** The call ended. */
  reset(): void;
  /** Sends one message to every open channel; false when nobody could receive it. */
  broadcast(m: ExtMessage): boolean;
  /** My reaction: rate-limited; floats over my tile at once. */
  react(emoji: string): boolean;
  toggleHand(): void;
  handUp(key: string): boolean;
  /** Fed with each speaker's level (call-window's meters); lowers my hand after sustained speech. */
  speech(key: string, speaking: boolean): void;
  /** The reaction button with its picker, and the hand toggle. */
  toolbar(): HTMLElement[];
  /** The float layer and hand badge to put inside a tile. */
  decorate(tile: HTMLElement, key: string, label: string): void;
  /** The "X raised their hand" live note, or undefined. */
  note(): HTMLElement | undefined;
  pickerOpen(): boolean;
  closePicker(): void;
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

export function createCallExtras(deps: ExtrasDeps): CallExtras {
  const T = deps.strings;
  const now = deps.now ?? Date.now;
  const rng = deps.rng ?? Math.random;
  const reduced =
    deps.reducedMotion ??
    ((): boolean =>
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  const channels = new Map<string, RTCDataChannel>();
  const limits = new Map<string, { allow(): boolean }>();
  const sendLimit = reactionLimiter(now);
  const hands = createHandTracker();
  /** One float layer per tile key, kept across renders so an emoji is not cut off mid-flight. */
  const layers = new Map<string, HTMLElement>();
  let picker = false;
  let noteText: string | undefined;
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const layer = (key: string): HTMLElement => {
    let l = layers.get(key);
    if (l === undefined) {
      l = el("div", "call-floats");
      l.setAttribute("aria-hidden", "true");
      layers.set(key, l);
    }
    return l;
  };

  function float(key: string, emoji: string): void {
    const l = layer(key);
    while (l.childElementCount >= MAX_FLOATING) l.firstElementChild?.remove();
    const node = el("span", reduced() ? "call-float call-float--still" : "call-float", emoji);
    node.style.insetInlineStart = `${Math.round(10 + rng() * 70)}%`;
    node.style.setProperty("--float-drift", `${Math.round((rng() - 0.5) * 60)}px`);
    l.append(node);
    const t = setTimeout(() => {
      timers.delete(t);
      node.remove();
    }, FLOAT_MS);
    timers.add(t);
  }

  function showNote(text: string): void {
    noteText = text;
    if (noteTimer !== undefined) clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
      noteTimer = undefined;
      noteText = undefined;
      deps.render();
    }, BANNER_MS);
  }

  function sendTo(ch: RTCDataChannel, text: string): boolean {
    if (ch.readyState !== "open") return false;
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
        return;
      }
      case "hand":
        if (m.up) {
          if (!hands.isUp(login)) {
            hands.raise(login, now());
            showNote(T.hand.raised(`@${login}`));
            deps.audio?.cue("chime");
          }
        } else hands.lower(login);
        deps.render();
        return;
      case "cap":
        deps.onCaption?.(login, m);
        return;
    }
  }

  function attach(login: string, channel: RTCDataChannel): void {
    channels.get(login)?.close();
    channels.set(login, channel);
    channel.onmessage = (ev) => {
      if (channels.get(login) === channel) receive(login, (ev as MessageEvent).data);
    };
    channel.onopen = () => {
      // A hand raised before this peer's channel opened (a late joiner) is told now.
      if (hands.isUp(SELF_KEY)) sendTo(channel, encodeExtMessage({ t: "hand", up: true }));
    };
    // The channel may already be open (a fake in tests; a re-attach).
    if (channel.readyState === "open") channel.onopen?.(new Event("open"));
  }

  function detach(login: string): void {
    const ch = channels.get(login);
    channels.delete(login);
    limits.delete(login);
    try {
      ch?.close();
    } catch {
      // Already closed.
    }
    layers.get(login)?.replaceChildren();
    layers.delete(login);
    if (hands.isUp(login)) {
      hands.lower(login);
      deps.render();
    }
  }

  function react(emoji: string): boolean {
    if (!(REACTIONS as readonly string[]).includes(emoji)) return false;
    if (!sendLimit.allow()) return false;
    float(SELF_KEY, emoji);
    broadcast({ t: "react", e: emoji as (typeof REACTIONS)[number] });
    return true;
  }

  function toggleHand(): void {
    const up = !hands.isUp(SELF_KEY);
    if (up) hands.raise(SELF_KEY, now());
    else hands.lower(SELF_KEY);
    broadcast({ t: "hand", up });
    deps.render();
  }

  function speech(key: string, speaking: boolean): void {
    if (key !== SELF_KEY) return;
    if (hands.speech(SELF_KEY, speaking, now())) {
      broadcast({ t: "hand", up: false });
      deps.render();
    }
  }

  const setPicker = (open: boolean): void => {
    if (picker === open) return;
    picker = open;
    deps.render();
  };

  function toolbar(): HTMLElement[] {
    const wrap = el("span", "call-react");
    const trigger = el("button", `call-ctl${picker ? " call-ctl--on" : ""}`);
    trigger.type = "button";
    trigger.dataset["fid"] = "react";
    trigger.title = T.reactions.button;
    trigger.setAttribute("aria-label", T.reactions.button);
    trigger.setAttribute("aria-haspopup", "true");
    trigger.setAttribute("aria-expanded", String(picker));
    trigger.append(icon("smile", 18));
    trigger.addEventListener("click", () => setPicker(!picker));
    wrap.append(trigger);
    if (picker) {
      const pop = el("div", "call-popover call-emoji");
      pop.setAttribute("role", "group");
      pop.setAttribute("aria-label", T.reactions.group);
      REACTIONS.forEach((e, i) => {
        const b = el("button", "call-emoji-btn", e);
        b.type = "button";
        b.dataset["fid"] = `emoji-${i}`;
        b.setAttribute("aria-label", T.reactions.send(e));
        b.setAttribute("aria-keyshortcuts", String(i + 1));
        b.title = `${T.reactions.send(e)} (${i + 1})`;
        b.addEventListener("click", () => {
          react(e);
        });
        pop.append(b);
      });
      pop.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.stopPropagation();
          setPicker(false);
          return;
        }
        const n = Number(ev.key);
        if (Number.isInteger(n) && n >= 1 && n <= REACTIONS.length) {
          ev.preventDefault();
          react(REACTIONS[n - 1] as string);
          return;
        }
        if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
          const all = [...pop.querySelectorAll<HTMLButtonElement>("button")];
          const at = all.indexOf(ev.target as HTMLButtonElement);
          const rtl = getComputedStyle(pop).direction === "rtl";
          const step = (ev.key === "ArrowRight") !== rtl ? 1 : -1;
          all[(at + step + all.length) % all.length]?.focus();
          ev.preventDefault();
        }
      });
      wrap.append(pop);
    }
    const up = hands.isUp(SELF_KEY);
    const hand = el("button", `call-ctl${up ? " call-ctl--warn" : ""}`);
    hand.type = "button";
    hand.dataset["fid"] = "hand";
    const label = up ? T.hand.lower : T.hand.raise;
    hand.title = label;
    hand.setAttribute("aria-label", label);
    hand.setAttribute("aria-pressed", String(up));
    hand.append(icon("hand", 18));
    hand.addEventListener("click", toggleHand);
    return [wrap, hand];
  }

  function decorate(tile: HTMLElement, key: string, label: string): void {
    tile.append(layer(key));
    if (hands.isUp(key)) {
      const badge = el("span", "call-hand-badge");
      badge.setAttribute("role", "img");
      badge.setAttribute("aria-label", `${label}: ${T.hand.badge}`);
      badge.title = T.hand.badge;
      badge.append(icon("hand", 14));
      tile.append(badge);
    }
  }

  function note(): HTMLElement | undefined {
    const text = noteText;
    if (text === undefined) return undefined;
    const n = el("div", "call-hand-note");
    n.setAttribute("role", "status");
    n.append(icon("hand", 14), el("bdi", undefined, text));
    return n;
  }

  function reset(): void {
    for (const login of [...channels.keys()]) detach(login);
    hands.clear();
    for (const l of layers.values()) l.replaceChildren();
    layers.clear();
    picker = false;
    noteText = undefined;
    if (noteTimer !== undefined) clearTimeout(noteTimer);
    noteTimer = undefined;
  }

  return {
    attach,
    detach,
    reset,
    broadcast,
    react,
    toggleHand,
    handUp: (key) => hands.isUp(key),
    speech,
    toolbar,
    decorate,
    note,
    pickerOpen: () => picker,
    closePicker: () => setPicker(false),
    dispose() {
      reset();
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
  };
}
