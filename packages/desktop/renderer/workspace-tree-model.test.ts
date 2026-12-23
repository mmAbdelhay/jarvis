import type { WorkspaceTab } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import type { OfficeActivity } from "../src/office-activity.js";
import { buildTree } from "./workspace-tree-model.js";

const tab = (id: string, project = "alpha"): WorkspaceTab => ({
  id,
  project,
  url: "",
  kind: "terminal",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: undefined,
  hasPlayingVideo: false,
  pageFullscreen: false,
  suspended: false,
});

const tree = (
  input: {
    tabs?: WorkspaceTab[];
    order?: string[];
    selected?: string;
    panes?: OfficeActivity["panes"];
    collapsed?: string[];
  } = {},
) =>
  buildTree({
    tabs: input.tabs ?? [tab("t1")],
    order: input.order ?? [],
    selected: input.selected ?? "",
    activity: { panes: input.panes ?? {}, sessions: {} },
    collapsed: new Set(input.collapsed),
  });

const firstTab = (panes: OfficeActivity["panes"]) => tree({ panes })[0]?.tabs[0];

describe("buildTree rows", () => {
  it("lists projects in the order given, whichever tab came first, and keeps the tabs' order", () => {
    const rows = tree({
      tabs: [tab("t3", "beta"), tab("t1"), tab("t2", "beta")],
      order: ["alpha", "unopened", "beta"],
    });
    expect(rows.map((row) => row.project)).toEqual(["alpha", "beta"]);
    expect(rows[1]?.tabs.map((row) => row.tab.id)).toEqual(["t3", "t2"]);
  });

  it("keeps a selected project in its place when its last tab closes", () => {
    const rows = tree({ tabs: [tab("t2", "beta")], order: ["alpha", "beta"], selected: "alpha" });
    expect(rows.map((row) => row.project)).toEqual(["alpha", "beta"]);
    expect(rows[0]?.tabs).toEqual([]);
  });

  it("lists projects missing from the order last, by their first tab", () => {
    const rows = tree({
      tabs: [tab("t1", "gone"), tab("t2", "lost"), tab("t3")],
      order: ["alpha"],
    });
    expect(rows.map((row) => row.project)).toEqual(["alpha", "gone", "lost"]);
  });

  it("lists a selected project with no tabs and no place in the order last", () => {
    const rows = tree({ selected: "empty" });
    expect(rows.map((row) => [row.project, row.selected])).toEqual([
      ["alpha", false],
      ["empty", true],
    ]);
    expect(rows[1]?.tabs).toEqual([]);
  });

  it("does not repeat a selected project that has tabs", () => {
    const rows = tree({ selected: "alpha" });
    expect(rows.map((row) => [row.project, row.selected])).toEqual([["alpha", true]]);
  });

  it("adds no row while nothing is selected", () => {
    expect(tree({ tabs: [], selected: "" })).toEqual([]);
  });

  it("expands every project that is not collapsed", () => {
    const rows = tree({ tabs: [tab("t1"), tab("t2", "beta")], collapsed: ["beta", "gone"] });
    expect(rows.map((row) => [row.project, row.expanded])).toEqual([
      ["alpha", true],
      ["beta", false],
    ]);
  });

  it("lists a project by any name, configured or not", () => {
    const rows = tree({ tabs: [tab("t1", "__proto__"), tab("t2", "not-in-config")] });
    expect(rows.map((row) => row.project)).toEqual(["__proto__", "not-in-config"]);
  });
});

describe("buildTree status", () => {
  it("gives a tab with no agent no status", () => {
    const row = firstTab({});
    expect(row).toEqual({ tab: tab("t1"), unavailable: false, agents: [] });
    expect(tree()[0]?.status).toBeUndefined();
  });

  it("puts a single agent's status and question on the tab, with no agent rows", () => {
    const row = firstTab({ t1: { agent: "Codex", state: "question", question: "Run it?" } });
    expect(row).toMatchObject({ status: "waiting", question: "Run it?", unavailable: false });
    expect(row?.agents).toEqual([]);
  });

  it("marks a single agent that could not be read as unavailable", () => {
    expect(firstTab({ t1: { state: "unknown" } })).toMatchObject({
      status: "idle",
      unavailable: true,
    });
  });

  it("adds no agent rows for a plain split", () => {
    // A shell pane has no entry in the activity at all.
    expect(firstTab({ "t1:p2": { agent: "Codex", state: "busy" } })).toMatchObject({
      status: "working",
      agents: [],
    });
  });

  it("gives no agent row to a shell whose read failed beside a named agent", () => {
    const row = firstTab({
      t1: { state: "unknown" },
      "t1:p2": { agent: "Codex", state: "busy" },
    });
    expect(row).toMatchObject({ status: "working", unavailable: false, agents: [] });
  });

  it("keeps a named agent whose read failed", () => {
    const row = firstTab({
      t1: { agent: "Claude Code", state: "unknown" },
      "t1:p2": { agent: "Codex", state: "busy" },
    });
    expect(row?.agents.map((agent) => [agent.name, agent.unavailable])).toEqual([
      ["Claude Code", true],
      ["Codex", false],
    ]);
  });

  it("lists two agents in pane order, the tab's first pane leading", () => {
    const row = firstTab({
      "t1:p2": { agent: "Codex", state: "question", question: "Second?" },
      t1: { state: "busy" },
    });
    expect(row?.agents).toEqual([
      { paneKey: "t1", name: "", status: "working", unavailable: false },
      {
        paneKey: "t1:p2",
        name: "Codex",
        status: "waiting",
        question: "Second?",
        unavailable: false,
      },
    ]);
    expect(row).toMatchObject({ status: "waiting", question: "Second?" });
  });

  it("takes the question of the first waiting agent", () => {
    const row = firstTab({
      "t1:p3": { state: "question", question: "Third pane" },
      "t1:p2": { state: "question", question: "Second pane" },
    });
    expect(row?.question).toBe("Third pane");
    expect(row?.agents.map((agent) => agent.paneKey)).toEqual(["t1:p3", "t1:p2"]);
  });

  it("is unavailable only when every agent is", () => {
    expect(firstTab({ t1: { state: "unknown" }, "t1:p2": { state: "idle" } })?.unavailable).toBe(
      false,
    );
    expect(firstTab({ t1: { state: "unknown" }, "t1:p2": { state: "unknown" } })?.unavailable).toBe(
      true,
    );
  });

  it("never counts a pane of t10 under t1", () => {
    const rows = tree({
      tabs: [tab("t1"), tab("t10")],
      panes: { t10: { state: "question" }, "t10:p2": { state: "busy" } },
    });
    expect(rows[0]?.tabs[0]?.status).toBeUndefined();
    expect(rows[0]?.tabs[1]?.agents.map((agent) => agent.paneKey)).toEqual(["t10", "t10:p2"]);
  });

  it("shows a project the most urgent of its tabs, collapsed or not", () => {
    const rows = tree({
      tabs: [tab("t1"), tab("t2"), tab("t3")],
      panes: { t1: { state: "busy" }, t2: { state: "idle", unseen: true } },
      collapsed: ["alpha"],
    });
    expect(rows[0]?.status).toBe("done");
  });
});
