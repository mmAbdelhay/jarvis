import { describe, expect, it } from "vitest";
import {
  SCROLLBACK_FILE_PATTERN,
  SCROLLBACK_MAX_BYTES,
  SCROLLBACK_MAX_LINES,
  parseWorkspace,
  sanitizeScrollback,
  serializeWorkspace,
  trimScrollback,
} from "./persist.js";
import type { WorkspaceState, WorkspaceTab } from "./types.js";

function tab(overrides: Partial<WorkspaceTab>): WorkspaceTab {
  return {
    id: "t",
    project: "acme",
    url: "https://example.com",
    kind: "web",
    title: "Example",
    loading: true,
    canGoBack: true,
    canGoForward: true,
    error: "boom",
    hasPlayingVideo: true,
    pageFullscreen: true,
    suspended: false,
    ...overrides,
  };
}

const options = {
  savedAt: 1,
  restorable: () => true,
  terminalInfo: () => undefined,
};

describe("serializeWorkspace / parseWorkspace", () => {
  const state: WorkspaceState = {
    tabs: [
      tab({ id: "a", customTitle: "Mine", detail: "docs" }),
      tab({ id: "b", kind: "editor", url: "http://127.0.0.1:1" }),
      tab({ id: "c", url: "https://c.example" }),
    ],
    activeTabId: "b",
  };

  it("round-trips order, active tab, custom title and detail", () => {
    const { workspace } = serializeWorkspace(state, options);
    const parsed = parseWorkspace(JSON.stringify(workspace));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.workspace.tabs.map((t) => t.url)).toEqual([
      "https://example.com",
      "http://127.0.0.1:1",
      "https://c.example",
    ]);
    expect(parsed.workspace.active).toBe(1);
    expect(parsed.workspace.tabs[0]).toMatchObject({ customTitle: "Mine", detail: "docs" });
  });

  it("never writes transient fields", () => {
    const { workspace } = serializeWorkspace(state, options);
    const text = JSON.stringify(workspace);
    for (const key of [
      "loading",
      "error",
      "canGoBack",
      "canGoForward",
      "hasPlayingVideo",
      "pageFullscreen",
      "suspended",
    ]) {
      expect(text).not.toContain(`"${key}"`);
    }
    expect(workspace.version).toBe(1);
  });

  it("skips tabs that are not restorable and keeps active pointing at the right one", () => {
    const { workspace } = serializeWorkspace(state, {
      ...options,
      restorable: (t) => t.id !== "a",
    });
    expect(workspace.tabs).toHaveLength(2);
    expect(workspace.active).toBe(0);
  });

  it("stores terminal cwd, session and a scrollback file, not inline", () => {
    const { workspace, scrollbacks } = serializeWorkspace(
      { tabs: [tab({ id: "t1", kind: "terminal", url: "" })], activeTabId: "t1" },
      {
        ...options,
        terminalInfo: () => ({
          cwd: "/p",
          session: { sessionId: "s1", agentId: "claude" },
          scrollback: "hello\n",
        }),
      },
    );
    const terminal = workspace.tabs[0]?.terminal;
    expect(terminal).toMatchObject({ cwd: "/p", session: { sessionId: "s1", agentId: "claude" } });
    expect(JSON.stringify(workspace)).not.toContain("hello");
    expect(scrollbacks.get(terminal?.scrollback ?? "")).toBe("hello\n");
  });

  it("round-trips whether a terminal's sidebar and plan panel were open", () => {
    const { workspace } = serializeWorkspace(
      {
        tabs: [
          tab({
            id: "a",
            kind: "terminal",
            url: "",
            explorerOpen: false,
            planOpen: true,
            cwd: "/start",
          }),
          tab({ id: "b", kind: "terminal", url: "" }),
        ],
        activeTabId: "a",
      },
      options,
    );
    const parsed = parseWorkspace(JSON.stringify(workspace));
    expect(parsed.ok && parsed.workspace.tabs[0]?.terminal).toMatchObject({
      explorerOpen: false,
      planOpen: true,
    });
    expect(parsed.ok && parsed.workspace.tabs[1]?.terminal?.explorerOpen).toBeUndefined();
    // The tab's starting directory is not the saved cwd: that comes from the shell.
    expect(JSON.stringify(workspace)).not.toContain("/start");
  });

  it("round-trips the sidebar choice of the vertical layout, apart from the horizontal one", () => {
    const { workspace } = serializeWorkspace(
      {
        tabs: [
          tab({
            id: "a",
            kind: "terminal",
            url: "",
            explorerOpen: false,
            explorerOpenVertical: true,
          }),
        ],
        activeTabId: "a",
      },
      options,
    );
    const parsed = parseWorkspace(JSON.stringify(workspace));
    expect(parsed.ok && parsed.workspace.tabs[0]?.terminal).toMatchObject({
      explorerOpen: false,
      explorerOpenVertical: true,
    });
  });

  it("ignores a vertical sidebar choice that is not a boolean", () => {
    const { workspace } = serializeWorkspace(
      {
        tabs: [tab({ id: "a", kind: "terminal", url: "", explorerOpenVertical: true })],
        activeTabId: "a",
      },
      options,
    );
    const json = JSON.stringify(workspace).replace(
      '"explorerOpenVertical":true',
      '"explorerOpenVertical":"yes"',
    );
    const parsed = parseWorkspace(json);
    expect(parsed.ok && parsed.workspace.tabs[0]?.terminal?.explorerOpenVertical).toBeUndefined();
  });

  it("refuses corrupt JSON and unknown versions without throwing", () => {
    expect(parseWorkspace("{nope").ok).toBe(false);
    expect(parseWorkspace('{"version":99,"tabs":[]}').ok).toBe(false);
    expect(parseWorkspace("[]").ok).toBe(false);
  });

  it("drops malformed entries and unknown kinds", () => {
    const parsed = parseWorkspace(
      JSON.stringify({
        version: 1,
        active: null,
        tabs: [
          { project: "a", kind: "bogus" },
          7,
          { project: "a", kind: "web", url: "u", title: "" },
        ],
      }),
    );
    expect(parsed.ok && parsed.workspace.tabs).toHaveLength(1);
  });
});

describe("trimScrollback", () => {
  it("keeps only the last lines", () => {
    const text = Array.from({ length: SCROLLBACK_MAX_LINES + 50 }, (_, i) => `l${i}`).join("\n");
    const out = trimScrollback(text).split("\n");
    expect(out).toHaveLength(SCROLLBACK_MAX_LINES);
    expect(out.at(-1)).toBe(`l${SCROLLBACK_MAX_LINES + 49}`);
  });

  it("caps bytes and starts on a line boundary", () => {
    // Three lines of 200 K: far under the line cap, far over the byte cap.
    const text = `${"a".repeat(200_000)}\n${"b".repeat(200_000)}\n${"c".repeat(200_000)}`;
    const out = trimScrollback(text);
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(SCROLLBACK_MAX_BYTES);
    expect(out.startsWith("c")).toBe(true);
    expect(out).toBe("c".repeat(200_000));
  });

  it("counts UTF-8 bytes, not characters", () => {
    const text = `${"ب".repeat(100_000)}\n${"ب".repeat(100_000)}`;
    const out = trimScrollback(text);
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(SCROLLBACK_MAX_BYTES);
  });

  it("leaves short text alone", () => {
    expect(trimScrollback("a\nb")).toBe("a\nb");
  });
});

describe("sanitizeScrollback", () => {
  const ESC = "\x1b";

  it("keeps text and SGR colour, and closes colour at the end of a line", () => {
    expect(sanitizeScrollback(`${ESC}[31mred${ESC}[0m plain\nnext`)).toBe(
      `${ESC}[31mred${ESC}[0m plain\nnext`,
    );
    expect(sanitizeScrollback(`${ESC}[1;32mbold green\nnext`)).toBe(
      `${ESC}[1;32mbold green${ESC}[0m\n${ESC}[1;32mnext${ESC}[0m`,
    );
  });

  it("drops OSC 52 clipboard writes (BEL and ST terminated) and title changes", () => {
    const text = `a${ESC}]52;c;c2VjcmV0${"\x07"}b${ESC}]0;title${ESC}\\c`;
    expect(sanitizeScrollback(text)).toBe("abc");
  });

  it("drops queries: device attributes, cursor position, colour query", () => {
    const text = `x${ESC}[c${ESC}[>0c${ESC}[6n${ESC}]11;?${"\x07"}${ESC}[?u${ESC}[=c y`;
    expect(sanitizeScrollback(text)).toBe("x y");
  });

  it("drops mode set/reset: mouse tracking, bracketed paste, focus, alt screen", () => {
    const modes = ["1000", "1002", "1003", "1006", "1004", "2004", "1049", "47", "1047", "2026"];
    const text = modes.map((m) => `${ESC}[?${m}h${ESC}[?${m}l`).join("");
    expect(sanitizeScrollback(`a${text}b`)).toBe("ab");
  });

  it("drops cursor movement, erase, scroll region, charset and reset sequences", () => {
    const text = `a${ESC}[2J${ESC}[H${ESC}[5;10H${ESC}[1;24r${ESC}(0${ESC}(B${ESC}[!p${ESC}c${ESC}7${ESC}8${ESC}[?25lb`;
    expect(sanitizeScrollback(text)).toBe("ab");
  });

  it("drops DCS, APC and PM strings", () => {
    const text = `a${ESC}Pqpayload${ESC}\\${ESC}_apc${ESC}\\${ESC}^pm${ESC}\\b`;
    expect(sanitizeScrollback(text)).toBe("ab");
  });

  it("drops an escape sequence split at the end instead of keeping half of it", () => {
    expect(sanitizeScrollback(`keep${ESC}[3`)).toBe("keep");
    expect(sanitizeScrollback(`keep${ESC}]52;c;AAAA`)).toBe("keep");
    expect(sanitizeScrollback(`keep${ESC}`)).toBe("keep");
  });

  it("does not trust the first line of output retention cut", () => {
    expect(sanitizeScrollback("38;5;12mjunk\nreal", { dropFirstLine: true })).toBe("real");
  });

  it("models a line: CR returns to column 0 and later text overwrites in place", () => {
    expect(sanitizeScrollback("abcdef\rxy")).toBe("xycdef");
    expect(sanitizeScrollback("abc\r\x1b[2Kxy")).toBe("xy");
  });

  it("cursor-forward leaves spaces", () => {
    expect(sanitizeScrollback(`a${ESC}[5Cb`)).toBe("a     b");
    expect(sanitizeScrollback(`a${ESC}[Cb`)).toBe("a b");
  });

  it("erase-in-line after a CR clears the rest of the line", () => {
    expect(sanitizeScrollback(`long line here\r${ESC}[Kshort`)).toBe("short");
    expect(sanitizeScrollback(`abcdef\r${ESC}[Kxy\n`)).toBe("xy\n");
    expect(sanitizeScrollback(`abcdef${ESC}[3D${ESC}[0K`)).toBe("abc");
    expect(sanitizeScrollback(`abcdef${ESC}[3D${ESC}[1K`)).toBe("    ef");
  });

  it("lets a redraw (erase line, cursor up) replace its earlier frame", () => {
    const frame = (spin: string) => `${spin} Thinking\r\n> input\r\n`;
    const redraw = `${ESC}[2K${ESC}[1A${ESC}[2K${ESC}[1A${ESC}[2K${ESC}[G`;
    const text = `answer\r\n${frame("a")}${redraw}${frame("b")}${redraw}${frame("c")}`;
    expect(sanitizeScrollback(text)).toBe("answer\nc Thinking\n> input\n");
  });

  it("collapses runs of three or more identical lines into one, not two", () => {
    expect(sanitizeScrollback("x\nx\nx\nx\ny")).toBe("x\ny");
    expect(sanitizeScrollback("x\nx\ny")).toBe("x\nx\ny");
    expect(sanitizeScrollback("a\nb\nb\nb\nb\nb\nc")).toBe("a\nb\nc");
  });

  it("ends an unterminated string sequence at a newline, and never swallows the buffer", () => {
    expect(sanitizeScrollback(`a${ESC}]0;title\nkeep this\nand this`)).toBe(
      "a\nkeep this\nand this",
    );
    expect(sanitizeScrollback(`a${ESC}Pdata\nkeep`)).toBe("a\nkeep");
    const long = `a${ESC}]0;${"x".repeat(10_000)}tail\nrest`;
    const out = sanitizeScrollback(long);
    expect(out.endsWith("rest")).toBe(true);
    // Capped at 4 KB: what follows the cap is ordinary text again.
    expect(out.length).toBeGreaterThan(5000);
    expect(out.length).toBeLessThan(6500);
  });

  it("treats a bare 8-bit CSI like ESC [", () => {
    expect(sanitizeScrollback("a\u009b?1049hb\u009b?1049lc")).toBe("ac");
  });

  it("turns carriage-return overwrites into the final visible line", () => {
    expect(sanitizeScrollback("10%\r50%\r100%\nnext")).toBe("100%\nnext");
    expect(sanitizeScrollback("line one\r\nline two\r\n")).toBe("line one\nline two\n");
    expect(sanitizeScrollback("spin\rdone\r")).toBe("done");
  });

  it("drops everything drawn on the alternate screen", () => {
    const text = `before\n${ESC}[?1049h${ESC}[2J${ESC}[1;1Hfull screen\r\nmore${ESC}[?1049lafter`;
    const out = sanitizeScrollback(text);
    expect(out).toBe("before\nafter");
  });

  it("leaves no escape other than SGR, whatever it is fed", () => {
    const hostile = Array.from({ length: 400 }, (_, i) => String.fromCharCode(i % 128)).join("");
    const out = sanitizeScrollback(`${hostile}${ESC}[1m${hostile}`);
    const bare = out.split(`${ESC}[`).join("").split("");
    for (const ch of bare) {
      const code = ch.charCodeAt(0);
      const allowed = code === 0x0a || code === 0x09 || (code >= 0x20 && code !== 0x7f);
      expect(allowed, `char ${code}`).toBe(true);
    }
    expect(out).not.toContain(`${ESC}]`);
  });
});

describe("scrollback file names", () => {
  it("are tied to content, so changed text never reuses a name", () => {
    const a = serializeWorkspace(
      { tabs: [tab({ id: "t", kind: "terminal", url: "" })], activeTabId: "t" },
      { ...options, terminalInfo: () => ({ scrollback: "one\n" }) },
    );
    const b = serializeWorkspace(
      { tabs: [tab({ id: "t", kind: "terminal", url: "" })], activeTabId: "t" },
      { ...options, terminalInfo: () => ({ scrollback: "two\n" }) },
    );
    const [fileA] = [...a.scrollbacks.keys()];
    const [fileB] = [...b.scrollbacks.keys()];
    expect(fileA).toMatch(SCROLLBACK_FILE_PATTERN);
    expect(fileA).not.toBe(fileB);
  });
});
