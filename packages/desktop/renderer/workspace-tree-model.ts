// The project tree's model: which projects and tabs get a row, and what each
// row says about its agents. Pure — no DOM.

import type { WorkspaceTab } from "@jarvis/core";
import type { OfficeActivity, OfficeEntry } from "../src/office-activity.js";
import { type AgentStatus, mostUrgent, statusOf } from "./agent-status.js";

export type AgentRow = {
  paneKey: string;
  /** "" when the watcher has no name; the view supplies a translated one. */
  name: string;
  status: AgentStatus;
  question?: string;
  unavailable: boolean;
};

export type TabRow = {
  tab: WorkspaceTab;
  /** Absent: no agent in this tab. */
  status?: AgentStatus;
  question?: string;
  unavailable: boolean;
  /** Empty unless two or more agents run here: one agent is the tab itself. */
  agents: AgentRow[];
};

export type ProjectRow = {
  project: string;
  expanded: boolean;
  selected: boolean;
  status?: AgentStatus;
  tabs: TabRow[];
};

function agentRow(paneKey: string, entry: OfficeEntry): AgentRow {
  return {
    paneKey,
    name: entry.agent ?? "",
    status: statusOf(entry),
    ...(entry.question === undefined ? {} : { question: entry.question }),
    unavailable: entry.state === "unknown",
  };
}

/** Each tab's agent panes, in pane order. */
function agentsByTab(panes: OfficeActivity["panes"]): Map<string, AgentRow[]> {
  const byTab = new Map<string, AgentRow[]>();
  for (const [paneKey, entry] of Object.entries(panes)) {
    const tabId = paneKey.split(":")[0] ?? paneKey;
    const agents = byTab.get(tabId) ?? [];
    byTab.set(tabId, agents);
    // A tab's first pane has the bare tab id, and leads wherever it was read.
    if (paneKey === tabId) agents.unshift(agentRow(paneKey, entry));
    else agents.push(agentRow(paneKey, entry));
  }
  for (const [tabId, agents] of byTab) {
    // A plain shell whose first read failed is "unknown" as well. Beside an
    // agent known by name it is taken for the shell it most likely is.
    if (!agents.some((agent) => agent.name !== "")) continue;
    byTab.set(
      tabId,
      agents.filter((agent) => agent.name !== "" || !agent.unavailable),
    );
  }
  return byTab;
}

function tabRow(tab: WorkspaceTab, agents: readonly AgentRow[]): TabRow {
  const status = mostUrgent(agents.map((agent) => agent.status));
  const question = agents.find((agent) => agent.status === "waiting")?.question;
  return {
    tab,
    ...(status === undefined ? {} : { status }),
    ...(question === undefined ? {} : { question }),
    unavailable: agents.length > 0 && agents.every((agent) => agent.unavailable),
    agents: agents.length > 1 ? [...agents] : [],
  };
}

export function buildTree(input: {
  tabs: readonly WorkspaceTab[];
  /** Every project's place, open or not. One missing from it goes last. The
   *  tabs cannot say: they are one list for all projects, so a project would
   *  move whenever its first tab was closed or opened again. */
  order: readonly string[];
  selected: string;
  activity: OfficeActivity;
  collapsed: ReadonlySet<string>;
}): ProjectRow[] {
  const agents = agentsByTab(input.activity.panes);
  // A Map, not an object: a project may be named anything, "__proto__" included.
  const projects = new Map<string, TabRow[]>(input.order.map((project) => [project, []]));
  for (const tab of input.tabs) {
    const rows = projects.get(tab.project) ?? [];
    projects.set(tab.project, rows);
    rows.push(tabRow(tab, agents.get(tab.id) ?? []));
  }
  if (input.selected !== "" && !projects.has(input.selected)) projects.set(input.selected, []);
  // The selected project is listed even with no tabs, or there would be no
  // row to open its first one from.
  const listed = [...projects].filter(
    ([project, tabs]) => tabs.length > 0 || project === input.selected,
  );

  return listed.map(([project, tabs]) => {
    const status = mostUrgent(tabs.flatMap((row) => row.status ?? []));
    return {
      project,
      expanded: !input.collapsed.has(project),
      selected: project === input.selected,
      ...(status === undefined ? {} : { status }),
      tabs,
    };
  });
}
