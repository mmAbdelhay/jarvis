// The project tree: the vertical layout's first column. It draws the rows of
// workspace-tree-model.ts, one element per row kept across every redraw, and
// says what was asked of a row through TreeActions.
//
// Project names, tab titles and an agent's question are text from outside:
// textContent and attributes only.

import type { WorkspaceTab } from "@jarvis/core";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import type { AgentStatus } from "./agent-status.js";
import { isPopped } from "./popped.js";
import { colorFor, projectLabel } from "./project-look.js";
import { tabNameInProject } from "./workspace-tab-chip.js";
import type { AgentRow, ProjectRow, TabRow } from "./workspace-tree-model.js";

export type TreeActions = {
  selectProject(project: string): void;
  toggleProject(project: string): void;
  newTab(project: string, x: number, y: number): void;
  openAgent(tabId: string, paneKey: string): void;
  chipFor(tab: WorkspaceTab): HTMLElement;
  roomUnread(project: string): number;
  /** Takes the keys out of the tree, to where typing goes. */
  releaseKeys(): void;
  tabMenu(tabId: string, x: number, y: number): void;
};

type Level = 1 | 2 | 3;

type RowView = {
  element: HTMLElement;
  level: Level;
  /** A project row's "+": in the tab order only beside the focused row. */
  add?: HTMLButtonElement;
  /** Whether it is unfolded; undefined for a row that cannot fold. */
  expanded?: boolean | undefined;
  toggle?: () => void;
  open: () => void;
};

type RowState = {
  /** What the row is called, then what else is true of it, in words. */
  words: string[];
  /** The tooltip. */
  title: string;
  status?: AgentStatus | undefined;
  unavailable?: boolean;
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  return element;
}

/** The child of `parent` with this class, there only while `text` is given. */
function setText(parent: HTMLElement, className: string, text: string | undefined): void {
  let child = parent.querySelector<HTMLElement>(`:scope > .${className}`);
  if (text === undefined) {
    child?.remove();
    return;
  }
  if (child === null) {
    child = el("span", className);
    parent.prepend(child);
  }
  child.textContent = text;
}

export function createWorkspaceTree(
  host: HTMLElement,
  actions: TreeActions,
): { render(rows: readonly ProjectRow[]): void; dispose(): void } {
  host.setAttribute("role", "tree");
  host.setAttribute("aria-label", MESSAGES.treeLabel(PRIMARY_LANGUAGE));

  const views = new Map<string, RowView>();
  /** The rows of the last render, top to bottom, folded ones included. */
  let order: RowView[] = [];
  /** The one row in the tab order. */
  let current: RowView | undefined;

  /** Forgets the press on a chip that is under way, if there is one. */
  let endPress = (): void => {};

  /** Only the keyboard brings the keys here: a pointer is done with the tree
   *  once it lets go, and the terminal must still be typed into. */
  function onPress(event: MouseEvent): void {
    const target = event.target as Element;
    if (target.closest("input") !== null) return;
    // Only the main button drags, and the menu another one opens may keep its
    // release to itself.
    if (event.button !== 0 || target.closest(".workspace-tab") === null) {
      if (host.contains(document.activeElement)) actions.releaseKeys();
      event.preventDefault();
      return;
    }
    followPress();
  }

  /** A press on a chip may become a drag, which Chromium gives up as soon as
   *  the press is prevented or the focus is moved under it. So its row takes
   *  the focus, and hands it on only once the press is over. */
  function followPress(): void {
    endPress();
    const onEnd = (): void => {
      endPress();
      const focused = document.activeElement;
      // A rename that opened meanwhile is wanted where it is.
      if (host.contains(focused) && !(focused instanceof HTMLInputElement)) actions.releaseKeys();
    };
    // A drag sends no mouseup, and the menu of a Ctrl+click may keep it. On the
    // window and before the chip, which stops some of these.
    const ends = ["mouseup", "dragend", "contextmenu"] as const;
    for (const type of ends) window.addEventListener(type, onEnd, true);
    // Read by workspace-terminal.ts, whose redraws would take the keys.
    host.dataset["pressed"] = "";
    endPress = () => {
      for (const type of ends) window.removeEventListener(type, onEnd, true);
      delete host.dataset["pressed"];
      endPress = () => {};
    };
  }

  const visible = (): RowView[] => order.filter((view) => !view.element.hidden);

  function setCurrent(view: RowView | undefined): void {
    current = view;
    for (const each of order) {
      const tabIndex = each === view ? 0 : -1;
      each.element.tabIndex = tabIndex;
      if (each.add !== undefined) each.add.tabIndex = tabIndex;
    }
  }

  function onKey(view: RowView, event: KeyboardEvent): void {
    // The "+" button and a rename have keys of their own.
    if (event.target !== view.element) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const rows = visible();
    const at = rows.indexOf(view);
    const next = rows[at + 1];
    // In a right-to-left language the tree's "in" and "out" keys swap, as in
    // the WAI-ARIA tree pattern and the column's resize handle.
    const rtl = getComputedStyle(view.element).direction === "rtl";
    const key =
      rtl && event.key === "ArrowRight"
        ? "ArrowLeft"
        : rtl && event.key === "ArrowLeft"
          ? "ArrowRight"
          : event.key;
    switch (key) {
      case "ArrowDown":
        next?.element.focus();
        break;
      case "ArrowUp":
        rows[at - 1]?.element.focus();
        break;
      case "ArrowRight":
        if (view.expanded === false) view.toggle?.();
        else if (next !== undefined && next.level > view.level) next.element.focus();
        break;
      case "ArrowLeft":
        if (view.expanded === true) view.toggle?.();
        else rows.findLast((row, i) => i < at && row.level < view.level)?.element.focus();
        break;
      case "Enter":
        view.open();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  /** The row kept under `key`, built the first time it is asked for. */
  function viewOf(
    key: string,
    level: Level,
    build: (element: HTMLElement) => Omit<RowView, "element" | "level">,
  ): RowView {
    const existing = views.get(key);
    if (existing !== undefined) return existing;
    const element = el("div", "workspace-tree-row");
    element.setAttribute("role", "treeitem");
    element.setAttribute("aria-level", String(level));
    const view: RowView = { element, level, ...build(element) };
    element.addEventListener("mousedown", onPress);
    element.addEventListener("focusin", () => setCurrent(view));
    element.addEventListener("keydown", (event) => onKey(view, event));
    views.set(key, view);
    return view;
  }

  function setState(element: HTMLElement, state: RowState): void {
    const { status, unavailable = false } = state;
    const words = [...state.words];
    let mark = element.querySelector<HTMLElement>(".workspace-tree-mark");
    if (status === undefined) {
      mark?.remove();
      delete element.dataset["status"];
    } else {
      if (mark === null) {
        mark = el("span", "workspace-tree-mark");
        mark.setAttribute("aria-hidden", "true");
        element.querySelector(".workspace-tree-trail")?.append(mark);
      }
      element.dataset["status"] = status;
      const said = unavailable
        ? MESSAGES.treeStatusUnavailable(PRIMARY_LANGUAGE)
        : MESSAGES.treeStatus(status, PRIMARY_LANGUAGE);
      mark.title = unavailable ? said : "";
      words.push(said);
    }
    element.title = state.title;
    element.setAttribute("aria-label", MESSAGES.treeRowName(words, PRIMARY_LANGUAGE));
  }

  function projectView(row: ProjectRow): RowView {
    const { project, tabs } = row;
    const view = viewOf(`project:${project}`, 1, (element) => {
      element.style.setProperty("--tab-color", colorFor(project));
      const toggle = (): void => actions.toggleProject(project);
      const open = (): void => actions.selectProject(project);

      // Left and Right are the arrow's keys, and aria-expanded its words.
      const arrow = el("span", "workspace-tree-arrow");
      arrow.setAttribute("aria-hidden", "true");
      arrow.addEventListener("click", (event) => {
        event.stopPropagation();
        toggle();
      });
      const name = el("span", "workspace-tree-name");
      name.dir = "auto";
      const add = el("button", "workspace-tree-add");
      add.type = "button";
      add.textContent = "+";
      add.title = MESSAGES.treeNewTab(projectLabel(project), PRIMARY_LANGUAGE);
      add.setAttribute("aria-label", add.title);
      add.addEventListener("click", (event) => {
        event.stopPropagation();
        // The button's own edge, not the pointer: a key press has none.
        const box = add.getBoundingClientRect();
        actions.newTab(project, Math.round(box.left), Math.round(box.bottom));
      });
      element.append(
        arrow,
        el("span", "workspace-tree-color"),
        name,
        el("span", "workspace-tree-trail"),
        add,
      );
      element.addEventListener("click", open);
      // The "+" button's menu, from anywhere on the row. The Menu key and
      // Shift+F10 arrive as this event too, with no pointer to open it at.
      element.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        const box = element.getBoundingClientRect();
        const [x, y] = event.button === 2 ? [event.clientX, event.clientY] : [box.left, box.bottom];
        actions.newTab(project, Math.round(x), Math.round(y));
      });
      return { add, toggle, open };
    });

    const { element } = view;
    const label = projectLabel(project);
    // A project with no tabs has nothing to fold.
    view.expanded = tabs.length === 0 ? undefined : row.expanded;
    if (view.expanded === undefined) element.removeAttribute("aria-expanded");
    else element.setAttribute("aria-expanded", String(view.expanded));
    element.classList.toggle("workspace-tree-row--project-on", row.selected);
    if (row.selected) element.setAttribute("aria-current", "true");
    else element.removeAttribute("aria-current");
    const name = element.querySelector(".workspace-tree-name");
    if (name !== null) name.textContent = label;
    const trail = element.querySelector<HTMLElement>(".workspace-tree-trail");
    const folded = view.expanded === false;
    if (trail !== null) {
      setText(trail, "workspace-tree-count", folded ? `(${tabs.length})` : undefined);
    }
    setState(element, {
      words: folded ? [label, MESSAGES.treeTabs(tabs.length, PRIMARY_LANGUAGE)] : [label],
      title: tabs.find((tab) => tab.question !== undefined)?.question ?? label,
      status: row.status,
    });
    return view;
  }

  function tabView(row: TabRow, hidden: boolean): RowView {
    const { tab } = row;
    const chip = actions.chipFor(tab);
    const view = viewOf(`tab:${tab.id}`, 2, (element) => {
      element.append(el("span", "workspace-tree-trail"));
      // The chip opens its tab itself; the mark beside it should as well.
      const open = (): void =>
        element.querySelector<HTMLElement>(":scope > .workspace-tab")?.click();
      element.addEventListener("click", (event) => {
        if ((event.target as Element).closest(".workspace-tab") === null) open();
      });
      // The Menu key and Shift+F10 arrive as this event on the focused row; a
      // right-click lands on the chip, which answers for itself.
      element.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        const box = element.getBoundingClientRect();
        actions.tabMenu(tab.id, Math.round(box.left), Math.round(box.bottom));
      });
      return { open };
    });

    const { element } = view;
    // Only when it is elsewhere: moving a chip ends a rename open in it.
    if (chip.parentElement !== element) element.prepend(chip);
    element.hidden = hidden;
    const on = chip.classList.contains("workspace-tab--on");
    element.setAttribute("aria-selected", String(on));
    element.classList.toggle("workspace-tree-row--on", on);

    const words = [tabNameInProject(tab)];
    if (isPopped(tab.id)) words.push(MESSAGES.popoutTabMark(PRIMARY_LANGUAGE));
    const unread = tab.kind === "room" ? actions.roomUnread(tab.project) : 0;
    if (unread > 0) words.push(MESSAGES.treeUnread(unread, PRIMARY_LANGUAGE));
    const trail = element.querySelector<HTMLElement>(".workspace-tree-trail");
    if (trail !== null) {
      const count = unread > 99 ? "99+" : String(unread);
      setText(trail, "workspace-tree-unread", unread > 0 ? count : undefined);
    }
    setState(element, {
      words,
      title: row.question ?? "",
      status: row.status,
      unavailable: row.unavailable,
    });
    return view;
  }

  function agentView(tabId: string, row: AgentRow, hidden: boolean): RowView {
    const view = viewOf(`pane:${row.paneKey}`, 3, (element) => {
      const open = (): void => actions.openAgent(tabId, row.paneKey);
      element.append(el("span", "workspace-tree-name"), el("span", "workspace-tree-trail"));
      element.addEventListener("click", open);
      return { open };
    });
    const { element } = view;
    element.hidden = hidden;
    const label = row.name === "" ? MESSAGES.officeAnAgent(PRIMARY_LANGUAGE) : row.name;
    const name = element.querySelector(".workspace-tree-name");
    if (name !== null) name.textContent = label;
    setState(element, {
      words: [label],
      title: row.question ?? label,
      status: row.status,
      unavailable: row.unavailable,
    });
    return view;
  }

  function render(rows: readonly ProjectRow[]): void {
    const focused = host.contains(document.activeElement) ? document.activeElement : null;

    // A folded project's rows stay, hidden: what finds a chip in the page (a
    // PR badge) still does.
    order = rows.flatMap((row) => [
      projectView(row),
      ...row.tabs.flatMap((tab) => [
        tabView(tab, !row.expanded),
        ...tab.agents.map((agent) => agentView(tab.tab.id, agent, !row.expanded)),
      ]),
    ]);

    const live = new Set(order);
    for (const [key, view] of views) {
      if (live.has(view)) continue;
      view.element.remove();
      views.delete(key);
    }
    // Read afresh at each place, so a row already where it belongs is never
    // moved: moving one blurs what is focused in it.
    order.forEach(({ element }, index) => {
      if (host.children[index] !== element) {
        host.insertBefore(element, host.children[index] ?? null);
      }
    });

    const shown = visible();
    // Tab lands on the active tab, unless the keys are already somewhere here.
    if (focused === null || current === undefined || !shown.includes(current)) {
      current =
        shown.find(({ element }) => element.classList.contains("workspace-tree-row--on")) ??
        shown.find(({ element }) => element.classList.contains("workspace-tree-row--project-on")) ??
        shown[0];
    }
    setCurrent(current);

    // The keys were in the tree and their row was moved, folded or closed.
    if (focused === null) return;
    const kept = focused.isConnected && focused.closest("[hidden]") === null;
    if (kept && document.activeElement === focused) return;
    if (kept && focused instanceof HTMLElement) focused.focus();
    else current?.element.focus();
  }

  return { render, dispose: () => endPress() };
}
