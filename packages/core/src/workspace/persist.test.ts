import { describe, expect, it } from "vitest";
import {
  SCROLLBACK_MAX_BYTES,
  SCROLLBACK_MAX_LINES,
  parseWorkspace,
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
    const text = `${"x".repeat(100)}\n`.repeat(5000);
    const out = trimScrollback(text);
    expect(out.length).toBeLessThanOrEqual(SCROLLBACK_MAX_BYTES);
    expect(out.startsWith("x".repeat(100))).toBe(true);
  });

  it("leaves short text alone", () => {
    expect(trimScrollback("a\nb")).toBe("a\nb");
  });
});
