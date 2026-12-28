import type { Session } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import {
  findRow,
  firstOpenableRow,
  historyRow,
  selectedRow,
  isActiveRow,
  canOpenRow,
  mergeSessions,
  recentRows,
  withOther,
} from "./sessions-merge";
import type { SessionRowView } from "./sessions-store";

function live(overrides: Partial<SessionRowView> = {}): SessionRowView {
  return {
    id: "a",
    label: "api",
    summary: "live one",
    state: "running",
    agentId: "claude-main",
    project: "api",
    projectPath: "/code/api",
    startedAt: 1000,
    lastActivityAt: 2000,
    ...overrides,
  };
}

function saved(overrides: Partial<Session> = {}): Session {
  return {
    id: "h",
    project: "web",
    projectPath: "/code/web",
    agentId: "copilot",
    state: "done",
    summary: "saved one",
    startedAt: 100,
    lastActivityAt: 500,
    ...overrides,
  };
}

describe("mergeSessions", () => {
  it("keeps the live row when an id is in both lists", () => {
    const rows = mergeSessions([live({ id: "x", summary: "from live" })], [saved({ id: "x" })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ summary: "from live", source: "live" });
  });

  it("shows a running agent once, not again as a finished conversation to resume", () => {
    const agent = { id: "ext-7", origin: "external", transcriptPath: "/t/s1.jsonl" } as const;
    const conversation = saved({ id: "s1", transcriptPath: "/t/s1.jsonl" });
    const ids = (row: SessionRowView) => mergeSessions([row], [conversation]).map((r) => r.id);
    expect(ids(live({ ...agent, transcriptBy: "pid" }))).toEqual(["ext-7"]);
    // Only a guess, or no longer running: the saved conversation stays.
    expect(ids(live({ ...agent, transcriptBy: "dir" }))).toEqual(["ext-7", "s1"]);
    expect(ids(live({ ...agent, transcriptBy: "pid", state: "done" }))).toContain("s1");
  });

  it("opens an outside agent only when it runs in a Jarvis terminal", () => {
    expect(canOpenRow(live())).toBe(true);
    expect(canOpenRow(live({ origin: "external" }))).toBe(false);
    expect(canOpenRow(live({ origin: "external", terminalPaneKey: "tab-3" }))).toBe(true);
  });

  it("flags history-only rows", () => {
    const rows = mergeSessions([live()], [saved()]);
    expect(rows.find((row) => row.id === "h")?.source).toBe("history");
    expect(rows.find((row) => row.id === "a")?.source).toBe("live");
  });

  it("marks a row imported when it has a transcript path", () => {
    const rows = mergeSessions([], [saved({ transcriptPath: "/t.jsonl" }), saved({ id: "i" })]);
    expect(rows.find((row) => row.id === "h")?.imported).toBe(true);
    expect(rows.find((row) => row.id === "i")?.imported).toBe(false);
  });

  it("puts waiting first, then running, then ended newest first", () => {
    const rows = mergeSessions(
      [
        live({ id: "run", lastActivityAt: 9000 }),
        live({ id: "wait", state: "waiting", lastActivityAt: 100 }),
        live({ id: "old", state: "done", endedAt: 300 }),
      ],
      [saved({ id: "new", endedAt: 800 })],
    );
    expect(rows.map((row) => row.id)).toEqual(["wait", "run", "new", "old"]);
  });

  it("shows a saved row that claims to be running as ended", () => {
    const rows = mergeSessions([], [saved({ state: "running" })]);
    expect(rows[0]?.state).toBe("dead");
    expect(rows[0] && isActiveRow(rows[0])).toBe(false);
  });
});

describe("historyRow", () => {
  it("falls back to the project path for the label and keeps git totals", () => {
    const row = historyRow(saved({ project: null, insertions: 4, deletions: 1, changedFiles: 2 }));
    expect(row).toMatchObject({ label: "web", insertions: 4, deletions: 1, changedFiles: 2 });
  });
});

describe("findRow", () => {
  it("finds history-only rows, so a selection counts as present", () => {
    const rows = mergeSessions([live()], [saved()]);
    expect(findRow(rows, "h")?.source).toBe("history");
    expect(findRow(rows, "nope")).toBeUndefined();
    expect(findRow(rows, undefined)).toBeUndefined();
  });
});

describe("selectedRow", () => {
  it("keeps a remembered row of the same id once the rows no longer hold it", () => {
    const remembered = findRow(mergeSessions([live()], [saved()]), "h");
    const rows = mergeSessions([live()], []);
    expect(selectedRow(rows, "h", remembered)).toBe(remembered);
    expect(selectedRow(rows, "other", remembered)).toBeUndefined();
    expect(selectedRow(rows, undefined, remembered)).toBeUndefined();
    expect(selectedRow(mergeSessions([live()], [saved()]), "h", undefined)?.id).toBe("h");
  });
});

describe("firstOpenableRow", () => {
  it("picks the first row, skipping one outside Jarvis", () => {
    const rows = mergeSessions([live({ id: "ext", origin: "external" }), live({ id: "own" })], []);
    expect(firstOpenableRow(rows)?.id).toBe("own");
  });

  it("is undefined for an empty list", () => {
    expect(firstOpenableRow([])).toBeUndefined();
  });
});

describe("recentRows", () => {
  const row = (id: string, state: string, endedAt?: number) =>
    ({
      id,
      state,
      source: "live",
      project: "shop",
      lastActivityAt: 0,
      ...(endedAt && { endedAt }),
    }) as never;

  it("keeps the running ones and a day of finished ones", () => {
    const now = 100 * 60 * 60 * 1000;
    const rows = [
      row("run", "running"),
      row("new", "done", now - 1000),
      row("old", "done", now - 25 * 60 * 60 * 1000),
    ];
    expect(recentRows(rows, "shop", now).map((r) => r.id)).toEqual(["run", "new"]);
    expect(recentRows(rows, "other", now)).toEqual([]);
  });
});

describe("both machines' sessions", () => {
  const at = (id: string, state: string, lastActivityAt: number, patch: object = {}) =>
    ({
      id,
      label: "shop-api",
      summary: id,
      state,
      agentId: "claude",
      project: "shop-api",
      projectPath: "/p",
      startedAt: 0,
      lastActivityAt,
      ...patch,
    }) as never;

  it("is one list in the usual order, each row with its machine", () => {
    const own = mergeSessions([at("a", "running", 1), at("b", "done", 9)], []);
    const rows = withOther(own, [at("c", "waiting", 0), at("d", "done", 10)], "laptop");
    expect(rows.map((row) => [row.id, row.side, row.elsewhere === true])).toEqual([
      ["c", "phone", true],
      ["a", "laptop", false],
      ["d", "phone", true],
      ["b", "laptop", false],
    ]);
  });

  it("shows a chat that moved once, on the machine where it runs", () => {
    const ended = mergeSessions([at("a", "done", 1)], []);
    expect(withOther(ended, [at("a", "running", 2)], "laptop")).toMatchObject([
      { id: "a", side: "phone", state: "running" },
    ]);
    const live = mergeSessions([at("a", "running", 1)], []);
    expect(withOther(live, [at("a", "done", 2)], "phone")).toMatchObject([
      { id: "a", side: "phone", state: "running" },
    ]);
  });
});
