// Task 5: mode-aware key bytes for the terminal key bar, and the Ctrl
// latch's one-character mapping to a control byte. Byte tables come from
// the brief (ruling 4) — the same bytes xterm 6 sends for the same keys,
// so a key tap is indistinguishable on the wire from typing it at a real
// terminal. See
// the mobile milestone 7, task 5 plan (docs/superpowers/plans).

/** The key bar's two latches: armed by a tap, applied to the next input. */
export type Latch = "ctrl" | "alt";

export type KeyName =
  | "esc"
  | "tab"
  | "shiftTab"
  | "ctrlC"
  | "ctrlR"
  | "left"
  | "up"
  | "down"
  | "right"
  | "backspace"
  | "enter"
  | "ctrlD"
  | "ctrlL"
  | "ctrlZ"
  | "home"
  | "end"
  | "pageUp"
  | "pageDown";

// Display order per the brief: esc, tab, shiftTab, ctrl, alt, ctrlC, left,
// up, down, right, backspace, enter.
export const KEY_BAR: readonly (KeyName | Latch)[] = [
  "esc",
  "tab",
  "shiftTab",
  "ctrl",
  "alt",
  "ctrlC",
  "left",
  "up",
  "down",
  "right",
  "backspace",
  "enter",
];

/** Keys that type a character rather than send a control sequence. */
export type TextKey = "pipe" | "tilde" | "slash" | "dash" | "quote" | "dquote";

/** Anything a key bar can show. */
export type BarKey = KeyName | Latch | TextKey;

export const TEXT_KEY_VALUE: Readonly<Record<TextKey, string>> = {
  pipe: "|",
  tilde: "~",
  slash: "/",
  dash: "-",
  quote: "'",
  dquote: '"',
};

export function isTextKey(key: BarKey): key is TextKey {
  return key in TEXT_KEY_VALUE;
}

/** The Session screen's own bar: the mockup's five keys. */
export const SESSION_KEYS: readonly BarKey[] = ["esc", "tab", "up", "down", "ctrlC"];

/** What the session bar's "more keys" row adds, so no key is lost. */
export const MORE_KEYS: readonly BarKey[] = [
  "shiftTab",
  "ctrl",
  "alt",
  "ctrlR",
  "left",
  "right",
  "backspace",
  "enter",
  "pipe",
  "tilde",
];

/** The terminal pane's footer: the mockup's six keys. */
export const TERMINAL_KEYS: readonly BarKey[] = ["esc", "tab", "up", "down", "ctrlC", "ctrlR"];

/** The footer in navigation mode (the arrow pad's ← → and ⌫ ⏎ live beside it). */
export const NAV_KEYS: readonly BarKey[] = [
  "ctrl",
  "alt",
  "esc",
  "tab",
  "shiftTab",
  "pipe",
  "tilde",
];

/** The keys the terminal footer shows for the current mode. */
export function terminalFooterKeys(navMode: boolean): readonly BarKey[] {
  return navMode ? NAV_KEYS : TERMINAL_KEYS;
}

/** The phone's first key row: it fits the screen's width, with "⋯" after it. */
export const PHONE_KEYS: readonly BarKey[] = ["esc", "tab", "ctrl", "up", "down", "ctrlC"];

/** What the phone's "⋯" panel adds, above the text box. */
export const PANEL_KEYS: readonly BarKey[] = [
  "alt",
  "shiftTab",
  "ctrlR",
  "ctrlD",
  "ctrlL",
  "ctrlZ",
  "pipe",
  "tilde",
  "slash",
  "dash",
  "quote",
  "dquote",
  "left",
  "up",
  "down",
  "right",
  "home",
  "end",
  "pageUp",
  "pageDown",
  "backspace",
  "enter",
];

/** Keys that repeat while held. */
export const REPEAT_KEYS: ReadonlySet<BarKey> = new Set([
  "left",
  "up",
  "down",
  "right",
  "backspace",
]);

/** Whether Send also presses Enter: always for Claude, which can be full-screen too, and for a
 *  shell on this phone. Never for another full-screen program (vim), where the text is
 *  keystrokes and a newline would act on its own. */
export function sendEnters(state: {
  onPhone: boolean;
  fullScreen: boolean;
  claude: boolean;
}): boolean {
  return state.claude || (state.onPhone && !state.fullScreen);
}

/** A line this screen typed whose Enter did not go. `landed` false: the text
 *  itself may or may not have arrived. */
export type UnsentLine = { current: { text: string; landed: boolean } | undefined };

/** The person's own keys reached the line meanwhile: Enter or Ctrl+C ended
 *  it, anything else means it must be cleared before it is typed again. */
export function keysBetween(left: UnsentLine, key?: BarKey): void {
  if (left.current === undefined) return;
  left.current =
    key === "enter" || key === "ctrlC" ? undefined : { ...left.current, landed: false };
}

/** Ctrl+U: clears the line being typed, in a shell and in Claude. In a longer
 *  text it takes one press for a line and one for the break before it. */
const CLEAR_LINE = "\x15";

/** Type a line and run it. An armed Ctrl or Alt means a chord, not a line, so no Enter then.
 *  Text and Enter are two sends: many programs take one chunk ending in a
 *  newline as a paste and never run it. So `left` remembers text whose Enter
 *  was lost, and sending it again presses only Enter: nothing is typed or run
 *  twice. `hold` is asked before the text and before Enter; an answer stops there. */
export async function sendLine<R extends { kind: string }>(
  input: {
    sendText(text: string): Promise<R>;
    sendKey(key: "enter"): Promise<R>;
    ctrlArmed(): boolean;
    altArmed(): boolean;
  },
  text: string,
  left: UnsentLine = { current: undefined },
  hold: () => Promise<R | undefined> = async () => undefined,
): Promise<R> {
  const held = await hold();
  if (held !== undefined) return held;
  if (input.ctrlArmed() || input.altArmed()) {
    keysBetween(left);
    return input.sendText(text);
  }
  const waiting = left.current;
  if (text !== "" && !(waiting?.landed === true && waiting.text === text)) {
    if (waiting !== undefined) {
      for (let press = 2 * waiting.text.split("\n").length - 1; press > 0; press--) {
        const cleared = await input.sendText(CLEAR_LINE);
        if (cleared.kind !== "sent") {
          if (cleared.kind === "uncertain") left.current = { ...waiting, landed: false };
          return cleared;
        }
        left.current = { ...waiting, landed: false };
      }
      left.current = undefined;
    }
    const typed = await input.sendText(text);
    if (typed.kind === "uncertain") left.current = { text, landed: false };
    if (typed.kind !== "sent") return typed;
    left.current = { text, landed: true };
    const stopped = await hold();
    if (stopped !== undefined) {
      // A question may have come up first and swallowed the text.
      left.current = { text, landed: false };
      return stopped;
    }
  }
  const entered = await input.sendKey("enter");
  if (entered.kind === "sent") left.current = undefined;
  return entered;
}

/** `alternate`: a full-screen program (vim, htop) owns the screen. */
export type TerminalModes = { applicationCursor: boolean; alternate?: boolean };

const CURSOR_KEY_LETTER: Record<"up" | "down" | "right" | "left", string> = {
  up: "A",
  down: "B",
  right: "C",
  left: "D",
};

export function keyBytes(key: KeyName, modes: TerminalModes): string {
  switch (key) {
    case "esc":
      return "\x1b";
    case "tab":
      return "\t";
    case "shiftTab":
      return "\x1b[Z";
    case "ctrlC":
      return "\x03";
    case "ctrlR":
      return "\x12";
    case "backspace":
      return "\x7f";
    case "enter":
      return "\r";
    case "ctrlD":
      return "\x04";
    case "ctrlL":
      return "\x0c";
    case "ctrlZ":
      return "\x1a";
    case "home":
      return modes.applicationCursor ? "\x1bOH" : "\x1b[H";
    case "end":
      return modes.applicationCursor ? "\x1bOF" : "\x1b[F";
    case "pageUp":
      return "\x1b[5~";
    case "pageDown":
      return "\x1b[6~";
    case "up":
    case "down":
    case "right":
    case "left": {
      const letter = CURSOR_KEY_LETTER[key];
      return modes.applicationCursor ? `\x1bO${letter}` : `\x1b[${letter}`;
    }
  }
}

/**
 * The bytes for Alt+<key>, as xterm sends them with Alt as Meta: an arrow
 * carries the modifier parameter (`ESC [ 1 ; 3 D`, whatever the cursor
 * mode), every other key is its usual bytes behind an ESC — so Alt+⌫
 * deletes a word and Alt+← moves back one in a shell.
 */
export function altKeyBytes(key: KeyName, modes: TerminalModes): string {
  switch (key) {
    case "up":
    case "down":
    case "right":
    case "left":
      return `\x1b[1;3${CURSOR_KEY_LETTER[key]}`;
    default:
      return `\x1b${keyBytes(key, modes)}`;
  }
}

// M3: a `Map`, not a plain object indexed by user text — defence in depth
// against prototype-key lookups (moot today, since the length-1 guard
// below means no `Object.prototype` key, none of which is one character
// long, could ever be reached, but a `Map` makes that structurally true
// rather than incidentally true).
const CTRL_PUNCTUATION = new Map<string, string>([
  ["@", "\x00"],
  [" ", "\x00"],
  ["[", "\x1b"],
  ["\\", "\x1c"],
  ["]", "\x1d"],
  ["^", "\x1e"],
  ["_", "\x1f"],
  ["?", "\x7f"],
]);

/**
 * Maps a single character to the control byte a terminal would send for
 * Ctrl+<character>. `undefined` for anything not exactly one UTF-16 unit,
 * or not in the a-z/A-Z/punctuation table.
 */
export function ctrlByte(character: string): string | undefined {
  if (character.length !== 1) return undefined;
  const code = character.charCodeAt(0);
  if (
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x41 && code <= 0x5a) // A-Z
  ) {
    return String.fromCharCode(code & 0x1f);
  }
  return CTRL_PUNCTUATION.get(character);
}

// Bug 9: SGR (1006) mouse-wheel button codes — 64 for wheel-up, 65 for
// wheel-down, the same encoding xterm.js's own mouse handling sends for a
// real wheel event. Column/row are fixed at the top-left cell: the touch
// page (terminal-page.ts) tracks only a scroll direction, never a cell
// position, so a wheel event's exact coordinates are not meaningful here —
// what a mouse-tracking program reads off this is the direction, same as
// every other terminal's "scroll" mouse wheel report.
const SGR_WHEEL_BUTTON: Record<"up" | "down", number> = { up: 64, down: 65 };

/** The exact bytes a real terminal sends for a mouse wheel scroll, SGR
 *  (`\x1b[<...M`) encoded — `\x1b[<64;1;1M` for up, `\x1b[<65;1;1M` for
 *  down. */
export function sgrWheelSequence(direction: "up" | "down"): string {
  return `\x1b[<${SGR_WHEEL_BUTTON[direction]};1;1M`;
}
