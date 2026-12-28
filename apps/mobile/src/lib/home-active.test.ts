import { describe, expect, it } from "vitest";
import type { SessionSummary } from "./dashboard-store";
import {
  type ActiveRow,
  activeRows,
  activeSubtitle,
  activeTitle,
  sessionTitle,
  countsUnknown,
  workingCount,
} from "./home-active";

function session(overrides: Partial<SessionSummary>): SessionSummary {
  return {
    id: "s",
    project: "api",
    agentId: "claude-main",
    state: "running",
    summary: "Add orders migration",
    startedAt: 0,
    ...overrides,
  };
}

function only(summary: SessionSummary): ActiveRow {
  const [row] = activeRows([summary], {});
  if (row === undefined) throw new Error("expected a live row");
  return row;
}

describe("activeRows", () => {
  it("lists live sessions only, waiting first, then newest first", () => {
    const rows = activeRows(
      [
        session({ id: "old", startedAt: 1 }),
        session({ id: "new", startedAt: 5 }),
        session({ id: "wait", state: "waiting", startedAt: 0 }),
        session({ id: "done", state: "done", startedAt: 9 }),
        session({ id: "start", state: "starting", startedAt: 3 }),
      ],
      {},
    );
    expect(rows.map((row) => row.id)).toEqual(["wait", "new", "start", "old"]);
  });

  it("attaches counts only when the store has the session", () => {
    const rows = activeRows([session({ id: "a" }), session({ id: "b" })], {
      a: { files: 1, insertions: 84, deletions: 12 },
    });
    expect(rows[0]?.counts ?? rows[1]?.counts).toEqual({
      files: 1,
      insertions: 84,
      deletions: 12,
    });
    expect(rows.filter((row) => row.counts === undefined)).toHaveLength(1);
  });

  it("marks process-scan rows external", () => {
    expect(activeRows([session({ origin: "external" })], {})[0]?.external).toBe(true);
  });
});

describe("activeSubtitle", () => {
  const now = 14 * 60_000;
  it("composes project, agent and status", () => {
    expect(activeSubtitle("en", only(session({})), now)).toBe("api · claude-main · running 14m");
    expect(activeSubtitle("en", only(session({ state: "waiting" })), now)).toBe(
      "api · claude-main · waiting",
    );
  });

  it("skips a null project and says outside Jarvis for external rows", () => {
    const row = only(session({ project: null, origin: "external" }));
    expect(activeSubtitle("en", row, now)).toBe("claude-main · outside Jarvis");
  });

  it("leaves the project out of an external row's sub line: it is the title", () => {
    const row = only(
      session({
        project: "video-streaming",
        agentId: "codex",
        summary: "Running outside Jarvis",
        origin: "external",
      }),
    );
    expect(activeSubtitle("en", row, now)).toBe("codex · outside Jarvis");
  });
});

describe("activeTitle", () => {
  it("keeps a Jarvis session's summary", () => {
    expect(activeTitle(only(session({})))).toBe("Add orders migration");
  });

  it("titles an external row by its project, else its agent", () => {
    const summary = "Running outside Jarvis";
    expect(
      activeTitle(only(session({ project: "video-streaming", summary, origin: "external" }))),
    ).toBe("video-streaming");
    expect(
      activeTitle(only(session({ project: null, agentId: "codex", summary, origin: "external" }))),
    ).toBe("codex");
  });
});

describe("an external row once its transcript is matched", () => {
  it("is titled by its work, with the project under it", () => {
    const row = only(session({ summary: "Fix the total", origin: "external" }));
    expect(activeTitle(row)).toBe("Fix the total");
    expect(activeSubtitle("en", row, 0)).toContain("api · claude-main");
  });
});

describe("sessionTitle", () => {
  it("names one found by the scan after its folder, else its agent", () => {
    const row = { summary: "Running outside Jarvis", label: "shop-api", agentId: "claude" };
    expect(sessionTitle(row)).toBe("shop-api");
    expect(sessionTitle({ ...row, label: "" })).toBe("claude");
    expect(sessionTitle({ ...row, summary: "Fix it" })).toBe("Fix it");
  });

  it("uses the folder on Home too, for a project the laptop does not know", () => {
    const row = only(
      session({
        project: null,
        projectPath: "/home/sam/web-store",
        summary: "Running outside Jarvis",
        origin: "external",
      }),
    );
    expect(activeTitle(row)).toBe("web-store");
  });
});

describe("workingCount", () => {
  it("counts running and waiting sessions, external ones included", () => {
    expect(
      workingCount([
        session({ id: "a", origin: "external" }),
        session({ id: "b", origin: "external", state: "waiting" }),
        session({ id: "c" }),
        session({ id: "d", state: "done" }),
        session({ id: "e", state: "starting" }),
      ]),
    ).toBe(3);
  });
});

describe("an agent typed into a Jarvis terminal", () => {
  const typed = session({ id: "ext-7", origin: "external", terminalPaneKey: "tab-3:p2" });
  it("opens its terminal and says where it is", () => {
    expect(only(typed).openId).toBe("pane:tab-3:p2");
    expect(activeSubtitle("en", only(typed), 0)).toContain("in Jarvis terminal");
  });
  it("leaves one outside Jarvis closed, and opens a session as itself", () => {
    expect(only(session({ id: "ext-8", origin: "external" })).openId).toBeUndefined();
    expect(only(session({ id: "s1" })).openId).toBe("s1");
  });
  it("is not counted as surely working", () => {
    expect(countsUnknown([typed])).toBe(true);
    expect(countsUnknown([session({})])).toBe(false);
  });
});
