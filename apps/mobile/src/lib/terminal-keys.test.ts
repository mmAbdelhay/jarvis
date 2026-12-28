// Task 5: mode-aware key bytes for the terminal key bar and the Ctrl
// latch's character mapping. See
// the mobile milestone 7, task 5 plan (docs/superpowers/plans).

import { describe, expect, it } from "vitest";
import type { KeyName, TerminalModes } from "./terminal-keys";
import {
  altKeyBytes,
  ctrlByte,
  KEY_BAR,
  keyBytes,
  MORE_KEYS,
  SESSION_KEYS,
  sgrWheelSequence,
  NAV_KEYS,
  TERMINAL_KEYS,
  sendEnters,
  keysBetween,
  sendLine,
  type UnsentLine,
  PHONE_KEYS,
  PANEL_KEYS,
  REPEAT_KEYS,
  terminalFooterKeys,
  TEXT_KEY_VALUE,
  isTextKey,
} from "./terminal-keys";

const NORMAL: TerminalModes = { applicationCursor: false };
const APP_CURSOR: TerminalModes = { applicationCursor: true };

describe("keyBytes", () => {
  // Each byte string here is what xterm.js's `evaluateKeyboardEvent`
  // (upstream: src/common/input/Keyboard.ts, vendored minified at
  // packages/desktop/renderer/vendor/xterm.mjs) returns for the same key
  // in DECCKM-reset/-set mode; each `it` below cites the specific case.
  it("esc -> ESC (xterm Keyboard: case 27 'Escape' -> key = C0.ESC = \\x1b)", () => {
    expect(keyBytes("esc", NORMAL)).toBe("\x1b");
    expect(keyBytes("esc", APP_CURSOR)).toBe("\x1b");
  });

  it("tab -> TAB (xterm Keyboard: case 9 'Tab', no modifiers -> key = \"\\t\")", () => {
    expect(keyBytes("tab", NORMAL)).toBe("\t");
    expect(keyBytes("tab", APP_CURSOR)).toBe("\t");
  });

  it("shiftTab -> ESC [ Z (xterm Keyboard: case 9 'Tab' with shiftKey -> key = C0.ESC + '[Z')", () => {
    expect(keyBytes("shiftTab", NORMAL)).toBe("\x1b[Z");
    expect(keyBytes("shiftTab", APP_CURSOR)).toBe("\x1b[Z");
  });

  it("ctrlC -> ETX (xterm Keyboard: case 67 'KeyC' with ctrlKey -> key = String.fromCharCode(3))", () => {
    expect(keyBytes("ctrlC", NORMAL)).toBe("\x03");
    expect(keyBytes("ctrlC", APP_CURSOR)).toBe("\x03");
  });

  it("backspace -> DEL (xterm Keyboard: case 8 'Backspace', no modifiers -> key = C0.DEL = \\x7f)", () => {
    expect(keyBytes("backspace", NORMAL)).toBe("\x7f");
    expect(keyBytes("backspace", APP_CURSOR)).toBe("\x7f");
  });

  it("enter -> CR (xterm Keyboard: case 13 'Enter'/'NumpadEnter' -> key = C0.CR = \\r)", () => {
    expect(keyBytes("enter", NORMAL)).toBe("\r");
    expect(keyBytes("enter", APP_CURSOR)).toBe("\r");
  });

  it("arrows send CSI in normal mode, SS3 in application-cursor mode (xterm Keyboard: cases 37-40 'Arrow*' -> key = C0.ESC + (applicationCursorMode ? 'O' : '[') + letter)", () => {
    expect(keyBytes("up", NORMAL)).toBe("\x1b[A");
    expect(keyBytes("down", NORMAL)).toBe("\x1b[B");
    expect(keyBytes("right", NORMAL)).toBe("\x1b[C");
    expect(keyBytes("left", NORMAL)).toBe("\x1b[D");

    // [bite-proof: ignore modes; up in application-cursor mode must differ
    // from up in normal mode, or this row fails]
    expect(keyBytes("up", APP_CURSOR)).toBe("\x1bOA");
    expect(keyBytes("down", APP_CURSOR)).toBe("\x1bOB");
    expect(keyBytes("right", APP_CURSOR)).toBe("\x1bOC");
    expect(keyBytes("left", APP_CURSOR)).toBe("\x1bOD");
  });
});

describe("KEY_BAR", () => {
  it("contains every KeyName exactly once, plus the two latches, in the specified display order", () => {
    const expected: (KeyName | "ctrl" | "alt")[] = [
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
    expect(KEY_BAR).toEqual(expected);
    expect(new Set(KEY_BAR).size).toBe(KEY_BAR.length);
  });
});

describe("ctrlByte", () => {
  it("maps letters case-insensitively to their control byte", () => {
    expect(ctrlByte("c")).toBe("\x03");
    expect(ctrlByte("C")).toBe("\x03");
    expect(ctrlByte("d")).toBe("\x04");
  });

  it("maps the punctuation set", () => {
    expect(ctrlByte("@")).toBe("\x00");
    expect(ctrlByte(" ")).toBe("\x00");
    expect(ctrlByte("[")).toBe("\x1b");
    expect(ctrlByte("\\")).toBe("\x1c");
    expect(ctrlByte("]")).toBe("\x1d");
    expect(ctrlByte("^")).toBe("\x1e");
    expect(ctrlByte("_")).toBe("\x1f");
    expect(ctrlByte("?")).toBe("\x7f");
  });

  it("returns undefined for anything not exactly one UTF-16 unit mappable by the table", () => {
    expect(ctrlByte("ab")).toBeUndefined();
    expect(ctrlByte("")).toBeUndefined();
    expect(ctrlByte("1")).toBeUndefined();
    expect(ctrlByte("é")).toBeUndefined();
  });
});

// Bug 9: a touch-drag scroll gesture, in the alternate screen buffer while
// a program has mouse tracking on, is sent as an SGR mouse-wheel escape —
// button code 64 (up) / 65 (down), terminated "M" for a press.
describe("sgrWheelSequence", () => {
  it("encodes wheel-up as button 64", () => {
    expect(sgrWheelSequence("up")).toBe("\x1b[<64;1;1M");
  });

  it("encodes wheel-down as button 65", () => {
    expect(sgrWheelSequence("down")).toBe("\x1b[<65;1;1M");
  });
});

describe("altKeyBytes", () => {
  it("puts the Alt modifier on arrows whatever the cursor mode", () => {
    expect(altKeyBytes("left", { applicationCursor: false })).toBe("\x1b[1;3D");
    expect(altKeyBytes("up", { applicationCursor: true })).toBe("\x1b[1;3A");
  });

  it("puts ESC before every other key's bytes", () => {
    expect(altKeyBytes("backspace", { applicationCursor: false })).toBe("\x1b\x7f");
    expect(altKeyBytes("enter", { applicationCursor: false })).toBe("\x1b\r");
  });
});

describe("ctrlR", () => {
  it("is DC2, and Alt+ctrlR follows the Alt rule (ESC first)", () => {
    expect(keyBytes("ctrlR", NORMAL)).toBe("\x12");
    expect(altKeyBytes("ctrlR", NORMAL)).toBe("\x1b\x12");
  });
});

describe("key sets", () => {
  const valid = new Set<string>([...KEY_BAR, "ctrlR", ...Object.keys(TEXT_KEY_VALUE)]);

  it.each([
    ["SESSION_KEYS", SESSION_KEYS],
    ["MORE_KEYS", MORE_KEYS],
    ["TERMINAL_KEYS", TERMINAL_KEYS],
    ["NAV_KEYS", NAV_KEYS],
  ])("%s holds only known keys, each once", (_name, keys) => {
    for (const key of keys) expect(valid.has(key)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("the session bar and its more row together lose no former key-bar key", () => {
    const shown = new Set<string>([...SESSION_KEYS, ...MORE_KEYS]);
    for (const key of KEY_BAR) expect(shown.has(key)).toBe(true);
    expect(SESSION_KEYS.filter((key) => MORE_KEYS.includes(key))).toEqual([]);
  });

  it("switches the terminal footer's key set on navigation mode", () => {
    expect(terminalFooterKeys(false)).toBe(TERMINAL_KEYS);
    expect(terminalFooterKeys(true)).toBe(NAV_KEYS);
    expect(TERMINAL_KEYS).toEqual(["esc", "tab", "up", "down", "ctrlC", "ctrlR"]);
    expect(NAV_KEYS).toContain("ctrl");
    expect(NAV_KEYS).toContain("alt");
  });

  it("sends | and ~ as text, not as control keys", () => {
    expect(TEXT_KEY_VALUE).toMatchObject({ pipe: "|", tilde: "~" });
    expect(isTextKey("pipe")).toBe(true);
    expect(isTextKey("esc")).toBe(false);
  });
});

describe("a shell on this phone", () => {
  const input = (latched = false) => {
    const calls: string[] = [];
    return {
      calls,
      sendText: async (text: string) => {
        calls.push(`text:${text}`);
        return { kind: "sent" };
      },
      sendKey: async (key: "enter") => {
        calls.push(`key:${key}`);
        return { kind: "sent" };
      },
      ctrlArmed: () => latched,
      altArmed: () => false,
    };
  };

  it("runs the line, and presses Enter for an empty field", async () => {
    const line = input();
    await sendLine(line, "ls");
    await sendLine(line, "");
    expect(line.calls).toEqual(["text:ls", "key:enter", "key:enter"]);
  });

  it("presses no Enter after a chord or a failed send", async () => {
    const chord = input(true);
    await sendLine(chord, "c");
    expect(chord.calls).toEqual(["text:c"]);
    const failing = { ...input(), sendText: async () => ({ kind: "offline" }) };
    await sendLine(failing, "ls");
    expect(failing.calls).toEqual([]);
  });

  // A line whose text went but whose Enter did not, tried again.
  const dropping = (answers: Record<string, string[]>) => {
    const calls: string[] = [];
    const answer = (call: string) => {
      calls.push(call);
      return { kind: answers[call]?.shift() ?? "sent" };
    };
    return {
      calls,
      sendText: async (text: string) => answer(text === "\x15" ? "wipe" : text),
      sendKey: async (key: "enter") => answer(key),
      ctrlArmed: () => false,
      altArmed: () => false,
    };
  };

  it.each(["offline", "uncertain", "rateLimited"])(
    "presses only Enter when the same line is sent again after Enter was %s",
    async (kind) => {
      const line = dropping({ enter: [kind] });
      const left: UnsentLine = { current: undefined };
      expect(await sendLine(line, "git push", left)).toEqual({ kind });
      expect(await sendLine(line, "git push", left)).toEqual({ kind: "sent" });
      expect(line.calls).toEqual(["git push", "enter", "enter"]);
      // Sent whole: the next one is a new command.
      await sendLine(line, "git push", left);
      expect(line.calls.slice(3)).toEqual(["git push", "enter"]);
    },
  );

  it("clears the waiting text before a different line", async () => {
    const line = dropping({ enter: ["offline"] });
    const left: UnsentLine = { current: undefined };
    await sendLine(line, "git push", left);
    await sendLine(line, "git status", left);
    expect(line.calls).toEqual(["git push", "enter", "wipe", "git status", "enter"]);
  });

  it("clears text that may have landed before typing it again", async () => {
    const line = dropping({ "git push": ["uncertain"] });
    const left: UnsentLine = { current: undefined };
    await sendLine(line, "git push", left);
    await sendLine(line, "git push", left);
    expect(line.calls).toEqual(["git push", "wipe", "git push", "enter"]);
  });

  it("clears and types again once other keys went between, never doubling the line", async () => {
    const line = dropping({ enter: ["offline"] });
    const left: UnsentLine = { current: undefined };
    await sendLine(line, "git push", left);
    keysBetween(left, "left");
    await sendLine(line, "git push", left);
    expect(line.calls).toEqual(["git push", "enter", "wipe", "git push", "enter"]);
  });

  it("forgets a waiting line the person ran or cancelled", () => {
    for (const key of ["enter", "ctrlC"] as const) {
      const left: UnsentLine = { current: { text: "git push", landed: true } };
      keysBetween(left, key);
      expect(left.current).toBeUndefined();
    }
  });

  it("types nothing over waiting text it could not clear", async () => {
    const line = dropping({ enter: ["offline"], wipe: ["uncertain"] });
    const left: UnsentLine = { current: undefined };
    await sendLine(line, "git push", left);
    expect(await sendLine(line, "git status", left)).toEqual({ kind: "uncertain" });
    await sendLine(line, "git push", left);
    expect(line.calls).toEqual(["git push", "enter", "wipe", "wipe", "git push", "enter"]);
  });

  it("asks before the text and again before Enter", async () => {
    const line = dropping({});
    const left: UnsentLine = { current: undefined };
    const no = { kind: "asking" };
    expect(await sendLine(line, "/model opus", left, async () => no)).toEqual(no);
    expect(line.calls).toEqual([]);
    const answers = [undefined, no];
    expect(await sendLine(line, "/model opus", left, async () => answers.shift())).toEqual(no);
    expect(line.calls).toEqual(["/model opus"]);
    // A question may have swallowed the text, so Enter alone could send nothing.
    await sendLine(line, "/model opus", left);
    expect(line.calls).toEqual(["/model opus", "wipe", "/model opus", "enter"]);
  });

  it("clears every line of a longer text before typing it again", async () => {
    const line = dropping({ "one\ntwo": ["uncertain"] });
    const left: UnsentLine = { current: undefined };
    await sendLine(line, "one\ntwo", left);
    await sendLine(line, "one\ntwo", left);
    expect(line.calls).toEqual(["one\ntwo", "wipe", "wipe", "wipe", "one\ntwo", "enter"]);
  });

  it("keeps laptops and full-screen programs as they were", () => {
    expect(sendEnters({ onPhone: true, fullScreen: false, claude: false })).toBe(true);
    expect(sendEnters({ onPhone: true, fullScreen: true, claude: false })).toBe(false);
    expect(sendEnters({ onPhone: false, fullScreen: false, claude: false })).toBe(false);
  });

  it("presses Enter for Claude, full-screen or not, on either machine", () => {
    for (const onPhone of [true, false]) {
      for (const fullScreen of [true, false]) {
        expect(sendEnters({ onPhone, fullScreen, claude: true })).toBe(true);
      }
    }
  });
});

describe("the phone's key row and panel", () => {
  it("keeps the first row short enough to fit a 360 wide phone, without Enter", () => {
    expect(PHONE_KEYS).toEqual(["esc", "tab", "ctrl", "up", "down", "ctrlC"]);
    // Six caps and "more", 44 each with 4 between, inside 340.
    expect((PHONE_KEYS.length + 1) * 48 - 4).toBeLessThanOrEqual(340);
  });

  it("has Enter and the rest in the panel, with arrows and Backspace repeating", () => {
    for (const key of ["alt", "shiftTab", "ctrlD", "ctrlZ", "slash", "home", "pageDown", "enter"]) {
      expect(PANEL_KEYS).toContain(key);
    }
    expect([...REPEAT_KEYS].sort()).toEqual(["backspace", "down", "left", "right", "up"]);
  });

  it("sends what a terminal expects for the added keys", () => {
    expect(keyBytes("ctrlD", NORMAL)).toBe("\x04");
    expect(keyBytes("ctrlL", NORMAL)).toBe("\x0c");
    expect(keyBytes("ctrlZ", NORMAL)).toBe("\x1a");
    expect(keyBytes("home", NORMAL)).toBe("\x1b[H");
    expect(keyBytes("end", APP_CURSOR)).toBe("\x1bOF");
    expect(keyBytes("pageUp", NORMAL)).toBe("\x1b[5~");
    expect(keyBytes("pageDown", NORMAL)).toBe("\x1b[6~");
    expect(isTextKey("dquote")).toBe(true);
    expect(isTextKey("esc")).toBe(false);
  });
});
