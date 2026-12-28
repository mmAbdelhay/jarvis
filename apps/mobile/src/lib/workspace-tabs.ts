// Wide layout (2026-09-28 spec §3): the desktop-style Workspace. A tab
// strip of every laptop tab the selected project has open, then the tools
// the user opened here (Docker, API, Changes). Terminal, Docker and API
// tabs render inline, the active one below the strip; the rest (web pages,
// chats, sidecars) do on a press exactly what the phone's list does. The selection is the `?tab=`
// search param (and `?pane=` for a terminal tab's pane). A phone keeps
// pushing each view's own full-screen route. Pure so the rules are unit
// tested.

import type { MobileWorkspaceTab, TerminalPaneInfo } from "@jarvis/wire";
import { t, type Language } from "./i18n";
import type { LayoutClass } from "./layout-class";

export type WorkspaceTabKind = "terminal" | "docker" | "api" | "changes";
export type WorkspaceToolKind = "docker" | "api" | "changes";

/** Laptop tabs a wide screen cannot show inline. */
export type LaptopOnlyKind = "web" | "chat" | "editor" | "database" | "cluster" | "room";

export type WorkspaceTabItem = {
  id: string;
  title: string;
  /** Tools opened here can be closed; the laptop's own tabs cannot (a
   *  phone never rearranges the laptop's window). */
  closable: boolean;
} & (
  | { inline: true; kind: WorkspaceTabKind }
  | {
      /** Never selected: a press opens it the phone's way (a browser tab,
       *  or the sidecars screen). */
      inline: false;
      kind: LaptopOnlyKind;
    }
);

/** A tool opened here, with the project it was opened for. */
export type WorkspaceOpenTool = { kind: WorkspaceToolKind; project: string };

const TOOL_PREFIX = "tool:";
const TOOL_KINDS: readonly WorkspaceToolKind[] = ["docker", "api", "changes"];
const TOOL_TITLE_KEYS = {
  docker: "docker.title",
  api: "api.title",
  changes: "dashboard.changes",
} as const;

/** The laptop tab kinds a wide screen renders inline. */
function inlineKind(kind: MobileWorkspaceTab["kind"]): kind is "terminal" | "docker" | "api" {
  return kind === "terminal" || kind === "docker" || kind === "api";
}

/** A tab the laptop owns (as opposed to a tool opened only on the phone). */
export function isLaptopTabId(id: string): boolean {
  return !id.startsWith(TOOL_PREFIX);
}

export function toolTabId(kind: WorkspaceToolKind): string {
  return `${TOOL_PREFIX}${kind}`;
}

function toolFromTabId(id: string | undefined): WorkspaceToolKind | undefined {
  if (id === undefined || !id.startsWith(TOOL_PREFIX)) return undefined;
  const kind = id.slice(TOOL_PREFIX.length);
  return TOOL_KINDS.find((tool) => tool === kind);
}

/** The strip: the snapshot's tabs in its own order, then the open tools in
 *  the order they were opened. */
export function workspaceTabsFrom(
  snapshot: { tabs: readonly MobileWorkspaceTab[] },
  openTools: readonly WorkspaceOpenTool[],
  language: Language,
): WorkspaceTabItem[] {
  const tabs: WorkspaceTabItem[] = [];
  for (const tab of snapshot.tabs) {
    // Server-originated text: shown verbatim.
    if (inlineKind(tab.kind)) {
      tabs.push({ id: tab.id, kind: tab.kind, inline: true, title: tab.title, closable: false });
    } else {
      tabs.push({ id: tab.id, kind: tab.kind, inline: false, title: tab.title, closable: false });
    }
  }
  for (const { kind: tool } of openTools) {
    tabs.push({
      id: toolTabId(tool),
      kind: tool,
      inline: true,
      title: t(language, TOOL_TITLE_KEYS[tool]),
      closable: true,
    });
  }
  return tabs;
}

/** A wide strip tab: any project's tab, labelled with its project. */
export type WorkspaceStripTab = WorkspaceTabItem & {
  project: string;
  /** "project · title". */
  label: string;
};

/** A tab's project and name, once: the laptop titles a terminal
 *  "app — Terminal · app", which already says the project twice. */
export function tabLabel(project: string, title: string): string {
  let name = title;
  if (name.startsWith(`${project} — `)) name = name.slice(project.length + 3);
  if (name.endsWith(` · ${project}`)) name = name.slice(0, -(project.length + 3));
  return name === "" || name === project ? project : `${project} · ${name}`;
}

/** Tabs that would read the same get a number, from the second one on. */
function numbered(tabs: readonly WorkspaceStripTab[]): WorkspaceStripTab[] {
  const seen = new Map<string, number>();
  return tabs.map((tab) => {
    const count = (seen.get(tab.label) ?? 0) + 1;
    seen.set(tab.label, count);
    return count === 1 ? tab : { ...tab, label: `${tab.label} ${count}` };
  });
}

/** The wide strip, across every project: each project's tabs in the
 *  snapshot's order (projects in their own order), then the tools opened
 *  here, each labelled and routed by the project it was opened for. */
export function workspaceTabsAll(
  projects: readonly { name: string; tabs: readonly MobileWorkspaceTab[] }[],
  openTools: readonly WorkspaceOpenTool[],
  language: Language,
): WorkspaceStripTab[] {
  const all: WorkspaceStripTab[] = [];
  for (const project of projects) {
    for (const tab of workspaceTabsFrom({ tabs: project.tabs }, [], language)) {
      all.push({ ...tab, project: project.name, label: tabLabel(project.name, tab.title) });
    }
  }
  for (const tool of openTools) {
    for (const tab of workspaceTabsFrom({ tabs: [] }, [tool], language)) {
      all.push({ ...tab, project: tool.project, label: tabLabel(tool.project, tab.title) });
    }
  }
  return numbered(all);
}

/** The dot on a strip tab: drawn only for a terminal tab whose panes have
 *  been read and include one that exited (there is no tab-to-session link
 *  for a "waiting" dot). */
export function tabStatusDot(
  tab: Pick<WorkspaceTabItem, "id" | "kind">,
  panes: readonly TerminalPaneInfo[],
  panesTabId: string | undefined,
): "exited" | undefined {
  if (tab.kind !== "terminal" || panesTabId !== tab.id) return undefined;
  return panes.some((pane) => pane.exited) ? "exited" : undefined;
}

/** The open tools, plus the one a `?tab=` param names (a reload or a
 *  shared link keeps its tool open, for `project`). */
export function openToolsWith(
  openTools: readonly WorkspaceOpenTool[],
  param: string | undefined,
  project: string,
): WorkspaceOpenTool[] {
  const tool = toolFromTabId(param);
  if (tool === undefined || openTools.some((open) => open.kind === tool)) return [...openTools];
  return [...openTools, { kind: tool, project }];
}

/** Opens a tool for a project; a tool of the same kind opened for another
 *  project is re-pointed there (a tool's tab id is its kind). */
export function withTool(
  openTools: readonly WorkspaceOpenTool[],
  kind: WorkspaceToolKind,
  project: string,
): WorkspaceOpenTool[] {
  const index = openTools.findIndex((open) => open.kind === kind);
  if (index < 0) return [...openTools, { kind, project }];
  return openTools.map((open, at) => (at === index ? { kind, project } : open));
}

export function withoutTool(
  openTools: readonly WorkspaceOpenTool[],
  id: string,
): WorkspaceOpenTool[] {
  const tool = toolFromTabId(id);
  return openTools.filter((open) => open.kind !== tool);
}

/** The project a tool tab id was opened for. */
export function toolProjectOf(
  openTools: readonly WorkspaceOpenTool[],
  id: string | undefined,
): string | undefined {
  const tool = toolFromTabId(id);
  return openTools.find((open) => open.kind === tool)?.project;
}

/** The selected tab: the param when it names an inline tab, otherwise the
 *  first inline tab. */
export function activeTab(tabs: readonly WorkspaceTabItem[], param?: string): string | undefined {
  const inline = tabs.filter((tab) => tab.inline);
  if (param !== undefined && inline.some((tab) => tab.id === param)) return param;
  return inline[0]?.id;
}

/** The React key of the active tab's inline content: the pane for a
 *  terminal (a placeholder key until its inventory is read), else the tab
 *  and project. Never the layout, so crossing the breakpoint keeps the
 *  same mounted content (Review Focus 2). */
export function workspaceHostKey(
  active: WorkspaceTabItem | undefined,
  paneKey: string | undefined,
  project: string,
): string | undefined {
  if (active === undefined || !active.inline) return undefined;
  if (active.kind === "terminal") return paneKey ?? `loading:${active.id}`;
  return `${active.id}@${project}`;
}

export type WorkspaceTargetTab = {
  id: string;
  kind: WorkspaceTabKind;
  project?: string;
  paneKey?: string;
};

export type WorkspaceTarget =
  | {
      action: "push";
      href: "/terminal/[paneKey]";
      params: { paneKey: string; tabId: string };
    }
  | { action: "push"; href: "/docker/[project]" | "/api/[project]"; params: { project: string } }
  | { action: "push"; href: "/changes"; params: Record<string, never> }
  | { action: "setParams"; params: { tab: string; pane: string | undefined } };

/** Where opening a workspace tab goes: a phone pushes the view's own
 *  route; a wide screen selects the tab in place. */
export function workspaceTarget(kind: LayoutClass, tab: WorkspaceTargetTab): WorkspaceTarget {
  if (kind === "wide") return { action: "setParams", params: { tab: tab.id, pane: tab.paneKey } };
  switch (tab.kind) {
    case "terminal":
      return {
        action: "push",
        href: "/terminal/[paneKey]",
        params: { paneKey: tab.paneKey ?? tab.id, tabId: tab.id },
      };
    case "docker":
      return { action: "push", href: "/docker/[project]", params: { project: tab.project ?? "" } };
    case "api":
      return { action: "push", href: "/api/[project]", params: { project: tab.project ?? "" } };
    case "changes":
      return { action: "push", href: "/changes", params: {} };
  }
}

export type WorkspaceRouter = {
  push(href: { pathname: string; params: Record<string, string> }): void;
  setParams(params: { tab: string; pane: string | undefined }): void;
};

export function openWorkspaceTab(router: WorkspaceRouter, target: WorkspaceTarget): void {
  if (target.action === "push") router.push({ pathname: target.href, params: target.params });
  else router.setParams(target.params);
}

/** Opening a laptop terminal from a screen other than the Workspace
 *  (Resume, on History and the session screen). Always the terminal route:
 *  a wide screen's in-place `setParams` would land on the screen the
 *  button is on, while the route redirects to the Workspace tab itself
 *  (workspaceRedirectFor below). */
export function terminalTargetFromElsewhere(tabId: string): WorkspaceTarget {
  return workspaceTarget("phone", { id: tabId, kind: "terminal", paneKey: tabId });
}

/** The `/terminal/[paneKey]` route on a wide screen shows the pane inline
 *  in the Workspace instead (left by `dismissTo`, as the session route
 *  does). A fresh tab's main pane key is its own tab id. */
export function workspaceRedirectFor(
  kind: LayoutClass,
  tabId: string | undefined,
  paneKey: string | undefined,
): string | undefined {
  if (kind !== "wide") return undefined;
  const tab = tabId ?? paneKey;
  if (tab === undefined) return "/workspace";
  const pane = paneKey ?? tab;
  return `/workspace?tab=${encodeURIComponent(tab)}&pane=${encodeURIComponent(pane)}`;
}

/** Which pane of a terminal tab is shown: the `?pane=` param when the
 *  tab's inventory has it, else the tab's main pane, else its first.
 *  Undefined until that tab's own inventory has been read. */
export function terminalPaneFor(input: {
  tabId: string;
  panes: readonly TerminalPaneInfo[];
  panesTabId: string | undefined;
  pane?: string;
}): string | undefined {
  if (input.panesTabId !== input.tabId) return undefined;
  const has = (key: string | undefined) =>
    key !== undefined && input.panes.some((pane) => pane.paneKey === key);
  if (has(input.pane)) return input.pane;
  if (has(input.tabId)) return input.tabId;
  return input.panes[0]?.paneKey;
}

export type WorkspaceLayout = {
  /** Wide: the project picker, tool buttons and the tab strip. */
  showTools: boolean;
  /** A phone showing a tab it inherited from a wide layout: a way back. */
  showBack: boolean;
  /** The phone's own Workspace list. */
  showList: boolean;
  /** The React key of the inline pane: the pane (or tab) alone, never the
   *  layout, so crossing the breakpoint keeps the same mounted pane and
   *  its one `terminal:attach`. */
  paneKey: string | undefined;
  /** Wide with nothing to show. */
  showEmpty: boolean;
};

export function workspaceLayout(kind: LayoutClass, paneKey: string | undefined): WorkspaceLayout {
  const wide = kind === "wide";
  return {
    showTools: wide,
    showBack: !wide && paneKey !== undefined,
    showList: !wide && paneKey === undefined,
    paneKey,
    showEmpty: wide && paneKey === undefined,
  };
}

/** The phone route a laptop tab opens (the Room tab opens the Rooms screen); undefined when it opens
 *  another way (a terminal, a browser). */
export function laptopTabRoute(
  project: string,
  kind: MobileWorkspaceTab["kind"],
): string | undefined {
  const p = encodeURIComponent(project);
  if (kind === "room") return "/rooms";
  if (kind === "editor" || kind === "database" || kind === "cluster") return `/sidecars/${p}`;
  if (kind === "docker") return `/docker/${p}`;
  if (kind === "api") return `/api/${p}`;
  return undefined;
}
