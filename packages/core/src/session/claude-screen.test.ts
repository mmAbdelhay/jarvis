import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  readClaudeMode,
  readClaudeScreen,
  readClaudeStatus,
  readPanePrompt,
} from "./claude-screen.js";

const IDLE = "────────────\n❯\n────────────";
const MENU = [
  "Do you want to proceed?",
  "❯ 1. Yes",
  "  2. Yes, and don't ask again",
  "  3. No",
  "Esc to cancel",
].join("\n");

describe("readClaudeScreen", () => {
  it("reads a permission menu as a prompt with 3 options and keys", () => {
    expect(readClaudeScreen(MENU)).toEqual({
      mode: "default",
      prompt: {
        question: "Do you want to proceed?",
        options: [
          { label: "Yes", keys: "\r" },
          { label: "Yes, and don't ask again", keys: "\x1b[B\r" },
          { label: "No", keys: "\x1b[B\x1b[B\r" },
        ],
      },
    });
  });

  it.each([
    ["⏵⏵ auto mode on (shift+tab to cycle)", "auto"],
    ["⏸ plan mode on", "plan"],
    ["  ⏸ plan mode on (shift+tab to cycle)", "plan"],
    ["⏵⏵ accept edits on (shift+tab to cycle)", "acceptEdits"],
    ["⏵⏵ AUTO MODE ON", "auto"],
    ["⏸ PLAN MODE ON", "plan"],
    ["⏵⏵ ACCEPT EDITS ON", "acceptEdits"],
  ])("reads %s as mode %s", (marker, mode) => {
    expect(readClaudeScreen(`${IDLE}\n${marker}`).mode).toBe(mode);
  });

  // Only Claude's own status row carries the glyph; the same words in the
  // transcript, or typed into the box, are not a mode.
  it.each([
    "plan mode on",
    "auto mode on",
    "accept edits on",
    "I asked it to turn plan mode on yesterday",
    "⏵⏵ plan mode on",
    "⏸ auto mode on",
  ])("does not read %s as a mode", (text) => {
    expect(readClaudeScreen(`${text}\n${IDLE}`).mode).toBe("default");
    expect(readClaudeScreen(`${IDLE}\n${text}`).mode).toBe("default");
  });

  it("does not read a draft that says turn plan mode on as a mode", () => {
    expect(readClaudeScreen("────────────\n❯ turn ⏸ plan mode on\n────────────").mode).toBe(
      "default",
    );
  });

  it("reads a busy spinner and keeps its elapsed time", () => {
    expect(readClaudeScreen(`✻ Crunching… (5m 43s · esc to interrupt)\n${IDLE}`)).toEqual({
      mode: "default",
      working: "Crunching… 5m 43s",
    });
  });

  it("reads an idle screen with no working and no prompt", () => {
    expect(readClaudeScreen(IDLE)).toEqual({ mode: "default" });
  });

  it("reads the current spinner format, keeping only its elapsed time", () => {
    expect(readClaudeScreen(`✻ Crunching… (6s · ↓ 235 tokens · thinking)\n${IDLE}`).working).toBe(
      "Crunching… 6s",
    );
    expect(
      readClaudeScreen(`✻ Crunching… (1m 2s · ↑ 1.2k tokens · esc to interrupt)\n${IDLE}`).working,
    ).toBe("Crunching… 1m 2s");
    expect(readClaudeScreen(`✻ Crunching… (thinking)\n${IDLE}`).working).toBe("Crunching…");
  });

  // A draft makes the screen busy on its own; the spinner above the last
  // finished turn is history, not work in progress.
  it("ignores a stale spinner above a finished turn when a draft makes it busy", () => {
    const screen =
      "✻ Crunching… (6s · esc to interrupt)\n✻ Baked for 6s\n────────────\n❯ next question\n────────────";
    expect(readClaudeScreen(screen).working).toBeUndefined();
  });

  it("sets working for a ✽ spinner frame", () => {
    expect(readClaudeScreen(`✽ Crunching… 5m 43s\n${IDLE}`).working).toBe("Crunching… 5m 43s");
  });

  it("ignores markers above the last 40 rows, including blank rows", () => {
    for (const marker of ["⏸ plan mode on", MENU, "✻ Crunching… (esc to interrupt)"]) {
      expect(readClaudeScreen(`${marker}\n${"\n".repeat(37)}${IDLE}`)).toEqual({
        mode: "default",
      });
    }
  });

  it("reads a mode marker on the first of the last 40 rows", () => {
    expect(readClaudeScreen(`⏵⏵ auto mode on\n${"\n".repeat(36)}${IDLE}`).mode).toBe("auto");
  });

  it("uses the last spinner and removes a bare interrupt tail", () => {
    expect(
      readClaudeScreen(`✶ Thinking…\n  · Crunching… 5m 43s · esc to interrupt\n${IDLE}`).working,
    ).toBe("Crunching… 5m 43s");
  });

  it("does not expose a historical spinner after a completed turn", () => {
    expect(readClaudeScreen(`✻ Crunching…\n✻ Baked for 5s\n${IDLE}`).working).toBeUndefined();
  });

  it("does not expose a spinner while a permission menu is active", () => {
    expect(readClaudeScreen(`✻ Crunching…\n${MENU}`).working).toBeUndefined();
  });

  it("reads a spinner label of several words, as shown for a task in progress", () => {
    const rule = "─".repeat(40);
    const screen = ["✻ Writing the range query… (12s · ↓ 640 tokens)", "", rule, "❯", rule].join(
      "\n",
    );
    expect(readClaudeScreen(screen).working).toBe("Writing the range query… 12s");
  });
});

describe("readClaudeMode", () => {
  it.each([
    ["⏵⏵ auto mode on (shift+tab to cycle)", "auto"],
    ["⏸ plan mode on", "plan"],
    ["⏵⏵ accept edits on", "acceptEdits"],
    ["  ? for shortcuts", "default"],
  ])("reads %s as %s", (row, mode) => {
    expect(readClaudeMode(`${IDLE}\n${row}`)).toBe(mode);
  });

  it("is undefined when the screen shows no mode row and no default hint", () => {
    expect(readClaudeMode(IDLE)).toBeUndefined();
    expect(readClaudeMode("plan mode on\n? for shortcuts at the shell")).toBe("default");
    expect(readClaudeMode("")).toBeUndefined();
  });
});

describe("readClaudeStatus", () => {
  it("shows a retry countdown, even wrapped on a narrow pane", () => {
    const screen = "✻ Waiting for API response · will retry in 2m 14s · check\n  your network\n";
    expect(readClaudeStatus(screen)).toMatchObject({ kind: "waiting", retry: "2m 14s" });
  });

  it("is working while Claude can be interrupted, with the spinner's time", () => {
    expect(readClaudeStatus("✻ Crunching… (5m 43s · esc to interrupt)")).toMatchObject({
      kind: "working",
      time: "5m 43s",
    });
    expect(readClaudeStatus("  ⏵⏵ auto mode on · esc to interrupt")).toEqual({
      kind: "working",
    });
  });

  it("reports an API error, and nothing when idle", () => {
    expect(readClaudeStatus("⎿  API Error: 500 overloaded\n> ")).toMatchObject({
      kind: "error",
      detail: "API Error: 500 overloaded",
    });
    expect(readClaudeStatus("? for shortcuts")).toBeUndefined();
  });
});

describe("readPanePrompt", () => {
  it("reads a boxed numbered menu of another agent", () => {
    const screen = [
      "● Run the tests",
      "╭──────────────────────────────╮",
      "│ Do you want to run this command? │",
      "│ ❯ 1. Yes                     │",
      "│   2. No, and tell it why     │",
      "╰──────────────────────────────╯",
    ].join("\n");
    expect(readPanePrompt(screen)?.options.map((o) => o.label)).toEqual([
      "Yes",
      "No, and tell it why",
    ]);
  });

  it("reads a yes/no question", () => {
    expect(readPanePrompt("Apply this patch? (y/n)")?.options).toHaveLength(2);
  });

  it("is silent on a lone Enter, an answered question and ordinary output", () => {
    expect(readPanePrompt("Press Enter to continue")).toBeUndefined();
    expect(readPanePrompt("Apply? (y/n) y\napplied\ndone\nrunning\nok\n> ")).toBeUndefined();
    expect(readPanePrompt("Which do you prefer?\n1. tabs\n2. spaces\n> ")).toBeUndefined();
  });

  const capture = (name: string) =>
    readFileSync(new URL(`./__fixtures__/agent-input/${name}.txt`, import.meta.url), "utf8");

  it("reads the captured Claude and Codex menus, with what they are about", () => {
    const claude = readPanePrompt(capture("claude-approval"));
    expect(claude?.options.map((o) => o.keys)).toEqual([
      "\r",
      "\x1b[B\r",
      "\x1b[B\x1b[B\r",
      "\x1b[B\x1b[B\x1b[B\r",
    ]);
    expect(claude?.about).toContain("touch e2e-approval-probe.txt");
    expect(claude?.about.join()).not.toContain("sleep 40");
    const codex = readPanePrompt(capture("codex-approval"));
    expect(codex?.options[0]).toEqual({ label: "Yes, proceed (y)", keys: "\r" });
    expect(codex?.about).toContain("$ rm -rf packages/desktop/dist");
  });

  it("reads a step of several questions, with a rule before the last option", () => {
    const screen = [
      "← ☐ Scope  ☐ Style  ✔ Submit →",
      "Which scope?",
      "❯ 1. One",
      "     Only this folder",
      "  2. Two",
      "────────────────",
      "  3. Chat about this",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ].join("\n");
    expect(readPanePrompt(screen)?.options.map((o) => o.label)).toEqual([
      "One",
      "Two",
      "Chat about this",
    ]);
  });

  it("reads the whole of an option that wraps in a narrow pane, also the last one", () => {
    const rule = "─".repeat(53);
    const screen = [
      rule,
      " Bash command",
      "",
      " touch approval-check.txt",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. Yes, and always allow access to",
      "      /home/sam/projects/acme-shop-phone from this",
      "      project",
      "   3. Yes, and switch to auto mode · auto mode handles",
      "      these prompts for you",
      "   4. No, and tell the agent what it should be doing",
      "      differently from what it proposed just now, and",
      "      why",
      "",
      " tab to amend · esc to cancel",
    ].join("\n");
    expect(readPanePrompt(screen)?.options).toEqual([
      { label: "Yes", keys: "\r" },
      {
        label:
          "Yes, and always allow access to /home/sam/projects/acme-shop-phone from this project",
        keys: "\x1b[B\r",
      },
      {
        label: "Yes, and switch to auto mode · auto mode handles these prompts for you",
        keys: "\x1b[B\x1b[B\r",
      },
      {
        label:
          "No, and tell the agent what it should be doing differently from what it proposed just now, and why",
        keys: "\x1b[B\x1b[B\x1b[B\r",
      },
    ]);
  });

  it("counts from another CLI's pointer", () => {
    const screen = "Do you want to run it?\n  1. Yes\n  2. Always\n› 3. No\nEsc to cancel";
    expect(readPanePrompt(screen)?.options[0]?.keys).toBe("\x1b[A\x1b[A\r");
  });

  const RULE = "─".repeat(20);
  const MODE = "  ⏵⏵ auto mode on (shift+tab to cycle)";
  it.each([
    ["no pointer", "Do you want to go?\n  1. Yes\n  2. No\nEsc to cancel"],
    ["an unknown pointer", "Do you want to go?\n  1. Yes\n  2. All\n● 3. No\nEsc to cancel"],
    ["two pointers", "Do you want to go?\n❯ 1. Yes\n❯ 2. No\nEsc to cancel"],
    [
      "a list in Claude's reply above a draft",
      `⏺ Do you want to keep it?\n  1. Keep\n  2. Remove\n${RULE}\n❯ delete the branch\n${RULE}\n${MODE}`,
    ],
    [
      "a numbered draft",
      `⏺ Do you want to start?\n${RULE}\n❯ 1. do this\n  2. then that\n${RULE}\n${MODE}`,
    ],
    [
      "a numbered draft without a box",
      "Do you want to start?\n\n› 1. do this\n  2. then that\n\n  100% context left",
    ],
    ["an old menu above an idle box", `${MENU}\n${RULE}\n❯\n${RULE}`],
    ["a yes/no above an idle box", `Overwrite it? (y/n)\n${RULE}\n❯\n${RULE}`],
    ["the trust dialog, which has no numbers", capture("claude-trust")],
    ["an idle screen", capture("claude-idle")],
  ])("reads no question from %s", (_name, screen) => {
    expect(readPanePrompt(screen)).toBeUndefined();
  });
});
