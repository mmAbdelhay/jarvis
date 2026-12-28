// One tab's chip: its name, rename, close, drag and menu. The horizontal strip
// and the project tree show the same element, so the two cannot drift apart.

import type { WorkspaceTab } from "@jarvis/core";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { isPopped } from "./popped.js";
import { colorFor, projectLabel } from "./project-look.js";
import { machineIcon } from "./where.js";

/** The tab's name as the strip shows it. A debug tab is marked, because
 *  something outside Jarvis may be driving it. */
export function tabName(tab: WorkspaceTab): string {
  const name = tab.customTitle ?? (tab.title === "" ? tab.url : tab.title);
  return tab.debug === true ? `🐞 ${name}` : name;
}

/** The name for a row already under its project: tab-host.ts titles every tab
 *  but a page's "<project> — Terminal". A name the user gave, or a page's
 *  own title, only looks like that and is left whole. */
export function tabNameInProject(tab: WorkspaceTab): string {
  const name = tabName(tab);
  if (tab.kind === "web" || tab.customTitle !== undefined) return name;
  for (const project of [tab.project, projectLabel(tab.project)]) {
    const prefix = `${project} — `;
    if (!name.startsWith(prefix) || name.length === prefix.length) continue;
    const rest = name.slice(prefix.length);
    // A Terminal also names its folder, which is often called what the project is.
    const folder = ` · ${project}`;
    return rest.endsWith(folder) ? rest.slice(0, -folder.length) : rest;
  }
  return name;
}

/** The same, telling two of a name apart: "Terminal", "Terminal 2". */
export function tabNameAmong(tab: WorkspaceTab, tabs: readonly WorkspaceTab[]): string {
  const name = tabNameInProject(tab);
  if (tab.kind === "web" || tab.customTitle !== undefined) return name;
  const same = tabs.filter(
    (other) =>
      other.project === tab.project && other.kind === tab.kind && tabNameInProject(other) === name,
  );
  const at = same.findIndex((other) => other.id === tab.id);
  return at > 0 ? `${name} ${at + 1}` : name;
}

export type TabChipActions = {
  /** Which way tabs run, so a drop knows its "after" half. Asked at each
   *  drop: a chip outlives a change of layout. */
  axis(): "x" | "y";
  open(tab: WorkspaceTab): void;
  /** Every open tab, to number those that share a name. */
  tabs(): readonly WorkspaceTab[];
};

/** One tab chip's live DOM identity plus the means to catch it up to a new
 *  WorkspaceTab, kept across renders in workspace.ts's `tabChips` (round 3) — the
 *  reconcile that replaced renderWorkspace's old
 *  `strip.replaceChildren(newTabButton)` rebuild, which tore down and
 *  recreated every chip (drag handlers, context menu, the works) on every
 *  `workspace:update`, flashing the strip and destroying an in-progress
 *  inline rename's `<input>` out from under a keystroke. */
export type TabChipHandle = {
  element: HTMLElement;
  /** `question`: what this tab's agent is waiting to be told, if anything. */
  update: (tab: WorkspaceTab, activeTabId: string | undefined, question?: string) => void;
  /** Starts this chip's inline rename input — the same one double-click
   *  starts. Bug 2: main's own tab menu has no rename UI of its own; it
   *  pushes onTabRename(tabId) after its Rename item is clicked, and
   *  initWorkspace calls this to open the input the renderer already has. */
  startRename: () => void;
  /** Saves an open rename as typed; nothing when none is open. */
  commitRename: () => void;
};

/** Builds one tab chip and the `update` closure that catches it up to a
 *  later WorkspaceTab, so the strip's reconcile (renderWorkspace) can reuse
 *  the same element — and the same drag/context-menu listeners, attached
 *  here exactly once — across every render the tab survives.
 *
 *  `tab` is a `let`, reassigned by `update`: every closure below
 *  (drag/drop, click, the context menu, startRename) reads it live rather
 *  than a value frozen at creation, so a chip built for one WorkspaceTab
 *  keeps acting on the current one after a reuse. Only `tab.id` actually
 *  needs that — it never changes for a chip kept in `tabChips` by that same
 *  id — but reading the whole object uniformly is what keeps startRename's
 *  `tab.customTitle` fallback correct after a rename or a title push. */
export function createTabChip(
  initialTab: WorkspaceTab,
  activeTabId: string | undefined,
  actions: TabChipActions,
): TabChipHandle {
  let tab = initialTab;
  // True while the inline rename `<input>` has replaced `title` in the DOM
  // — update() must not touch `title`'s text then, or it would overwrite
  // what the user is mid-typing the moment an unrelated push (a loading
  // flag, another tab's title) triggers a re-render.
  let renaming = false;
  let commitRename = (): void => {};

  const element = document.createElement("div");
  element.className = "workspace-tab";
  // Reviews (Task 12): what reviews-dock.ts's applyTabPrBadge finds it by.
  element.dataset["tabId"] = initialTab.id;
  element.draggable = true;
  element.addEventListener("dragstart", (event) => {
    event.dataTransfer?.setData("text/x-jarvis-tab", tab.id);
    if (event.dataTransfer !== null) event.dataTransfer.effectAllowed = "move";
  });
  element.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("text/x-jarvis-tab")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  });
  element.addEventListener("drop", (event) => {
    const source = event.dataTransfer?.getData("text/x-jarvis-tab");
    if (!source || source === tab.id) return;
    event.preventDefault();
    const box = element.getBoundingClientRect();
    const after =
      actions.axis() === "y"
        ? event.clientY >= box.top + element.clientHeight / 2
        : event.clientX >= box.left + element.clientWidth / 2;
    void window.jarvis.moveTab(source, tab.id, after);
  });
  element.addEventListener("click", () => actions.open(tab));

  const title = document.createElement("span");
  title.className = "workspace-tab-title";

  // The strip shows one project's tabs and the tree draws each under its project, so neither
  // says the project again.
  const currentTitle = (): string => tabNameAmong(tab, actions.tabs());

  // Shared by the double-click below and the menu's own Rename item, so
  // there is exactly one way an inline rename actually starts.
  const startRename = (): void => {
    // A double-click to select a word in the open field asks again.
    if (renaming) return;
    const input = document.createElement("input");
    input.className = "workspace-tab-rename";
    input.setAttribute("aria-label", MESSAGES.renameTab(PRIMARY_LANGUAGE));
    const initial = tab.customTitle ?? tabName(tab);
    input.value = initial;
    title.replaceWith(input);
    element.draggable = false;
    renaming = true;
    input.focus();
    input.select();
    let done = false;
    const finish = (save: boolean): void => {
      if (done) return;
      done = true;
      // Left as it was, the whole title would be saved as the user's own name
      // and the short label would grow back into it.
      const untouched = input.value === initial;
      if (save && !untouched) void window.jarvis.renameTab(tab.id, input.value);
      input.replaceWith(title);
      element.draggable = true;
      renaming = false;
      // A push may have landed while the field was open and been withheld
      // from `title` the whole time (see update() below) — catch it up now
      // that the span is back in the DOM.
      title.textContent = currentTitle();
    };
    commitRename = () => finish(true);
    input.addEventListener("keydown", (key) => {
      key.stopPropagation();
      if (key.key === "Enter") finish(true);
      if (key.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("click", (click) => click.stopPropagation());
  };

  element.addEventListener("dblclick", (event) => {
    if ((event.target as HTMLElement).closest(".workspace-tab-close") !== null) return;
    event.stopPropagation();
    startRename();
  });

  const close = document.createElement("span");
  close.className = "workspace-tab-close";
  close.textContent = "×";
  close.addEventListener("click", (event) => {
    // Without this the tab underneath also receives the click and gets
    // activated on its way out.
    event.stopPropagation();
    void window.jarvis.closeTab(tab.id);
  });

  // Bug 2: a native Electron context menu (Rename/Reload/Close), not a DOM
  // popover — a hosted tab's WebContentsView paints above the whole
  // renderer regardless of any popover's top layer, so the old DOM menu had
  // to be sunk under it and vanished the instant it opened. main pops the
  // menu at this exact point and runs Reload/Close itself; Rename comes
  // back on onTabRename (see initWorkspace) since only the renderer owns
  // the inline rename input.
  element.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    void window.jarvis.tabMenu(tab.id, event.clientX, event.clientY);
  });

  // A tab shown in another window keeps its place in the strip, marked.
  const windowMark = document.createElement("span");
  windowMark.className = "workspace-tab-window";
  windowMark.textContent = "\u29c9";
  windowMark.title = MESSAGES.popoutTabMark(PRIMARY_LANGUAGE);
  windowMark.setAttribute("role", "img");
  windowMark.setAttribute("aria-label", MESSAGES.popoutTabMark(PRIMARY_LANGUAGE));
  windowMark.hidden = true;

  const machine = document.createElement("span");
  machine.className = "workspace-tab-machine only-phone";
  machine.append(machineIcon("laptop", 12));

  element.append(machine, title, windowMark, close);

  const update = (
    nextTab: WorkspaceTab,
    nextActiveTabId: string | undefined,
    question?: string,
  ): void => {
    tab = nextTab;
    // Right-click reaches the same rename the double-click above starts, plus
    // Reload and Close — discoverable without knowing double-click renames at
    // all, which this hint says outright. An agent's question outranks it:
    // the chip covers its row in the tree, so a hover is answered here.
    element.title = question ?? MESSAGES.tabRenameHint(PRIMARY_LANGUAGE);
    element.style.setProperty("--tab-color", colorFor(tab.project));
    element.classList.toggle("workspace-tab--on", tab.id === nextActiveTabId);
    element.classList.toggle("workspace-tab--loading", tab.loading);
    const popped = isPopped(tab.id);
    element.classList.toggle("workspace-tab--popped", popped);
    windowMark.hidden = !popped;
    // A page picks its own title; it is text here and nothing else — but
    // never while the rename input is standing in for this span (see
    // `renaming` above).
    if (!renaming) title.textContent = currentTitle();
  };
  update(tab, activeTabId);

  return { element, update, startRename, commitRename: () => commitRename() };
}
