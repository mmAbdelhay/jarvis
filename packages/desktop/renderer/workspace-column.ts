// The vertical layout's first column as a piece of furniture: how wide it is,
// the thin strip it shrinks to, and what of it is remembered. What stands in
// it (the switcher, the tree, the status line) is workspace.ts's.
//
// Project names and the status line are text from outside: textContent and
// attributes only.

import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { TREE_SCALE_DEFAULT, TREE_SCALE_MAX } from "../src/tree-scale.js";
import { hostPlatform, keyLabel } from "./keys.js";
import { colorFor, projectLabel } from "./project-look.js";
import type { ProjectRow } from "./workspace-tree-model.js";

// The default and the maximum grow with the tree size; the minimum does not.
const DEFAULT_WIDTH_PX = 240;
const MIN_WIDTH_PX = 180;
const MAX_WIDTH_PX = 480;
const KEY_STEP_PX = 16;
/** How far a press on the edge has to go to be a drag, not a shaky click. */
const DRAG_START_PX = 3;
/** The column's share of the Workspace at most; its max-width in styles.css. */
const MAX_SHARE = 0.5;

const MAX_COLLAPSED = 200;

/** Remembered per machine rather than written to jarvis.yaml, as where
 *  DevTools dock is. */
const KEY = "jarvis.workspaceColumn";

export type ColumnState = {
  /** Undefined until the owner drags the edge: the default for the scale. */
  width: number | undefined;
  strip: boolean;
  /** Projects folded in the tree, the one folded last at the end. */
  collapsed: string[];
  bookmarks: boolean;
};

function scaled(px: number, scale: number): number {
  return Math.round((px * scale) / 100);
}

/** `scale` is the tree size, in percent. */
export function clampColumnWidth(width: number, scale = TREE_SCALE_DEFAULT): number {
  return Math.min(scaled(MAX_WIDTH_PX, scale), Math.max(MIN_WIDTH_PX, Math.round(width)));
}

/** Field by field, so that one bad value costs only itself. */
export function loadColumnState(): ColumnState {
  let saved: { [field in keyof ColumnState]?: unknown } = {};
  try {
    saved = JSON.parse(window.localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    // Unreadable or unavailable storage is a first run: the defaults stand.
  }
  const { width, collapsed } = saved;
  return {
    // The scale is not known yet, and a width it has no room for is still kept.
    width: typeof width === "number" ? clampColumnWidth(width, TREE_SCALE_MAX) : undefined,
    strip: saved.strip === true,
    collapsed: Array.isArray(collapsed)
      ? collapsed.filter((name) => typeof name === "string").slice(-MAX_COLLAPSED)
      : [],
    bookmarks: saved.bookmarks === true,
  };
}

export function saveColumnState(state: ColumnState): void {
  try {
    // A project with no tab left keeps its fold, since its tabs may return;
    // the cap is what stops projects long gone from piling up.
    const collapsed = state.collapsed.slice(-MAX_COLLAPSED);
    window.localStorage.setItem(KEY, JSON.stringify({ ...state, collapsed }));
  } catch {
    // Not remembering is not worth interrupting anyone over.
  }
}

export type ColumnActions = {
  selectProject(project: string): void;
  /** Takes the keys out of the column, to where typing goes. */
  releaseKeys(): void;
  /** The column takes a different share of the Workspace now. */
  resized(): void;
  /** `state` holds something new to save. */
  remember(): void;
};

export type WorkspaceColumn = {
  render(rows: readonly ProjectRow[]): void;
  toggleStrip(): void;
  /** Says the width again, for a view that has changed size. */
  fit(): void;
  /** Takes the tree size, in percent. */
  setScale(percent: number): void;
  dispose(): void;
};

function button(className: string): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = className;
  return element;
}

function setLabel(element: HTMLElement, label: string): void {
  element.title = label;
  element.setAttribute("aria-label", label);
}

/** A project's first letter or digit, with the accents written after it. */
function initialOf(label: string): string {
  return label.match(/[\p{L}\p{N}]\p{M}*/u)?.[0] ?? "?";
}

/** Adds the edge, the shrink button and the strip to `column`, and keeps
 *  `state`'s width and strip. `scale` is the tree size, in percent. `dispose`
 *  takes them out again. */
export function createWorkspaceColumn(
  parts: { column: HTMLElement; foot: HTMLElement; status: HTMLElement },
  state: ColumnState,
  actions: ColumnActions,
  scale = TREE_SCALE_DEFAULT,
): WorkspaceColumn {
  const { column, foot, status } = parts;
  /** What the strip stands in for. */
  const contents = [...column.children].filter((child) => child instanceof HTMLElement);
  const keys = keyLabel("toggleColumn", hostPlatform());

  const shrink = button("workspace-column-button workspace-column-shrink");
  shrink.textContent = "«";
  setLabel(shrink, MESSAGES.columnShrink(keys, PRIMARY_LANGUAGE));
  foot.append(shrink);

  const strip = document.createElement("div");
  strip.className = "workspace-column-strip";
  const expand = button("workspace-column-button workspace-column-expand");
  expand.textContent = "»";
  const list = document.createElement("div");
  list.className = "workspace-column-badges";
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", MESSAGES.columnProjects(PRIMARY_LANGUAGE));
  strip.append(expand, list);

  const handle = document.createElement("div");
  handle.className = "workspace-column-handle";
  handle.tabIndex = 0;
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", MESSAGES.columnWidth(PRIMARY_LANGUAGE));
  column.append(strip, handle);

  const hasKeys = (): boolean => column.contains(document.activeElement);
  const isRtl = (): boolean => getComputedStyle(column).direction === "rtl";

  /** As in the tree, only the keyboard brings the keys here: a pointer is done
   *  once it lets go, and the terminal must still be typed into. */
  function onPress(event: MouseEvent): void {
    event.preventDefault();
    if (hasKeys()) actions.releaseKeys();
  }
  const added: readonly HTMLElement[] = [shrink, strip, handle];
  for (const element of added) element.addEventListener("mousedown", onPress);

  // ---- the width ----

  /** The owner's width, or the default, as far as the scale allows. The one
   *  remembered is left as it is, for a scale that has room for it. */
  function wanted(): number {
    return clampColumnWidth(state.width ?? scaled(DEFAULT_WIDTH_PX, scale), scale);
  }

  /** The widest the window has room for. A view not laid out measures zero. */
  function room(): number {
    const widest = scaled(MAX_WIDTH_PX, scale);
    const available = column.parentElement?.getBoundingClientRect().width ?? 0;
    if (available === 0) return widest;
    return Math.min(widest, Math.floor(available * MAX_SHARE));
  }

  function fit(): void {
    // The whole width: styles.css holds it to the room there is, so a wider
    // window gives back what a narrow one took.
    column.style.setProperty("--workspace-column-width", `${wanted()}px`);
    const max = room();
    handle.setAttribute("aria-valuemin", String(Math.min(MIN_WIDTH_PX, max)));
    handle.setAttribute("aria-valuemax", String(max));
    handle.setAttribute("aria-valuenow", String(Math.min(wanted(), max)));
  }

  /** False when the column would look the same: pushing at the limit of a
   *  narrow window, or of the scale, does not lose the width remembered. */
  function setWidth(width: number): boolean {
    const max = room();
    const next = clampColumnWidth(Math.min(width, max), scale);
    if (Math.min(next, max) === Math.min(wanted(), max)) return false;
    state.width = next;
    fit();
    actions.resized();
    return true;
  }

  /** Stops following the pointer. Saving is the caller's to decide. */
  let endDrag = (): void => {};

  // Followed on the window rather than the handle, so a fast drag that leaves
  // the thin edge does not stop resizing.
  handle.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return;
    endDrag();
    // From where it was pressed: the edge is a few pixels thick, and must not
    // jump to the pointer.
    const from = event.clientX;
    const widthBefore = Math.min(wanted(), room());
    let dragging = false;
    const onMove = (move: MouseEvent): void => {
      // Released where the window could not see it: the edge must not go on
      // following a pointer that holds nothing.
      if (move.buttons === 0) {
        onUp();
        return;
      }
      const moved = isRtl() ? from - move.clientX : move.clientX - from;
      if (Math.abs(moved) >= DRAG_START_PX) dragging = true;
      if (dragging) setWidth(widthBefore + moved);
    };
    const onUp = (): void => {
      endDrag();
      if (dragging) actions.remember();
    };
    endDrag = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
  handle.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const wider = (event.key === "ArrowRight") !== isRtl();
    const shown = Math.min(wanted(), room());
    if (setWidth(shown + (wider ? KEY_STEP_PX : -KEY_STEP_PX))) actions.remember();
  });
  handle.addEventListener("dblclick", () => {
    // Not through setWidth: in a narrow window the default can look the same
    // and still be what was asked for. Forgotten rather than set, so that it
    // goes on following the scale.
    state.width = undefined;
    fit();
    actions.resized();
    actions.remember();
  });

  // ---- the strip ----

  function showStrip(): void {
    column.classList.toggle("workspace-column--strip", state.strip);
    for (const element of [...contents, handle]) element.hidden = state.strip;
    strip.hidden = !state.strip;
  }

  function toggleStrip(): void {
    // The edge goes with the contents. The width it reached is saved below.
    endDrag();
    // The keyboard is about to lose what it is on. One that is elsewhere, in a
    // terminal, stays there.
    const follow = hasKeys();
    state.strip = !state.strip;
    showStrip();
    fit();
    if (follow) (state.strip ? expand : shrink).focus();
    actions.resized();
    actions.remember();
  }
  shrink.addEventListener("click", toggleStrip);
  expand.addEventListener("click", toggleStrip);

  /** The status line is out of sight in the strip, and a tab that failed to
   *  open must not be silent. */
  function showError(): void {
    const text = status.textContent ?? "";
    const failed = text !== "" && status.classList.contains("workspace-tool-status--error");
    const label = MESSAGES.columnExpand(keys, PRIMARY_LANGUAGE);
    expand.classList.toggle("workspace-column-expand--error", failed);
    setLabel(expand, failed ? MESSAGES.treeRowName([label, text], PRIMARY_LANGUAGE) : label);
  }
  // Watched, because every way of opening a tab writes to the line itself.
  const statusWatch = new MutationObserver(showError);
  statusWatch.observe(status, {
    attributeFilter: ["class"],
    characterData: true,
    childList: true,
    subtree: true,
  });

  const badges = new Map<string, HTMLButtonElement>();

  function badgeFor(project: string): HTMLButtonElement {
    const existing = badges.get(project);
    if (existing !== undefined) return existing;
    const badge = button("workspace-column-badge");
    badge.style.setProperty("--tab-color", colorFor(project));
    const initial = document.createElement("span");
    initial.className = "workspace-column-initial";
    initial.textContent = initialOf(projectLabel(project));
    badge.append(initial);
    badge.addEventListener("click", () => actions.selectProject(project));
    badges.set(project, badge);
    return badge;
  }

  function setStatus(badge: HTMLElement, { project, status: agents }: ProjectRow): void {
    const words = [projectLabel(project)];
    let mark = badge.querySelector(".workspace-tree-mark");
    if (agents === undefined) {
      mark?.remove();
      delete badge.dataset["status"];
    } else {
      if (mark === null) {
        mark = document.createElement("span");
        mark.className = "workspace-tree-mark";
        mark.setAttribute("aria-hidden", "true");
        badge.append(mark);
      }
      badge.dataset["status"] = agents;
      words.push(MESSAGES.treeStatus(agents, PRIMARY_LANGUAGE));
    }
    setLabel(badge, MESSAGES.treeRowName(words, PRIMARY_LANGUAGE));
  }

  function render(rows: readonly ProjectRow[]): void {
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const live = new Set(rows.map((row) => row.project));
    for (const [project, badge] of badges) {
      if (live.has(project)) continue;
      badge.remove();
      badges.delete(project);
    }
    rows.forEach((row, index) => {
      const badge = badgeFor(row.project);
      setStatus(badge, row);
      if (row.selected) badge.setAttribute("aria-current", "true");
      else badge.removeAttribute("aria-current");
      // Moving a badge blurs it, so one already in its place is left alone.
      if (list.children[index] !== badge) list.insertBefore(badge, list.children[index] ?? null);
    });
    // The keys were on a badge that was moved, or whose project is gone.
    if (focused === null || document.activeElement === focused) return;
    if (focused.isConnected && focused instanceof HTMLElement) focused.focus();
    else expand.focus();
  }

  showStrip();
  showError();
  fit();

  return {
    render,
    toggleStrip,
    fit,
    setScale(percent) {
      scale = percent;
      fit();
    },
    dispose() {
      endDrag();
      statusWatch.disconnect();
      for (const element of added) element.remove();
      for (const element of contents) element.hidden = false;
      column.classList.remove("workspace-column--strip");
      column.style.removeProperty("--workspace-column-width");
    },
  };
}
