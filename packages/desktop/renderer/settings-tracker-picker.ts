// Settings → Tracker: the project picker (which tracker the screen is on, link / unlink / delete)
// and the per-repo branch table. DOM helpers come in through `deps`, so this file imports nothing
// from settings-tracker.ts. No innerHTML: every name is text.
import type { MESSAGES } from "../src/messages.js";
import type { BranchTable, TrackerOption } from "./project-trackers.js";

type Strings = ReturnType<typeof MESSAGES.trackerSettingsUi>;

export interface PickerDeps {
  el: <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ) => HTMLElementTagNameMap[K];
  makeButton: (
    label: string,
    onClick: () => void,
    opts?: { kind?: "primary" | "danger"; aria?: string; k?: string },
  ) => HTMLButtonElement;
  T: Strings;
  options: TrackerOption[];
  openId: string | undefined;
  projectRemovedLabel: (name: string) => string;
  linkable: Array<{ name: string; key: string }>;
  linking: boolean;
  pending: boolean;
  /** The repo count isn't known yet: Delete stays disabled, with no reason. */
  deleteUnknown?: boolean;
  deleteBlock: { kind: "default" } | { kind: "repositories"; count: number } | null;
  /** The ⋯ menu is open. */
  menuOpen: boolean;
  /** Menu items placed ahead of link / unlink / delete (the rename button). */
  extraItems?: HTMLButtonElement[];
  /** `how` says what asked: the button (click), ArrowDown/Up on it (key), Escape, an item, or Tab. */
  onToggleMenu(open: boolean, how: "click" | "key" | "escape" | "item" | "away"): void;
  onPick(workspaceId: string): void;
  onStartLink(): void;
  onCancelLink(): void;
  onLink(projectKey: string): void;
  onUnlink(): void;
  onDelete(): void;
}

export function renderTrackerPicker(deps: PickerDeps): Node[] {
  const { el, makeButton, T } = deps;
  const out: Node[] = [];
  const select = el("select");
  select.dataset["k"] = "ws:pick";
  select.setAttribute("aria-label", T.partTitle("workspaces"));
  select.disabled = deps.pending;
  const groups = [
    { name: "projects" as const, label: T.projectsGroup },
    { name: "other" as const, label: T.otherGroup },
  ];
  for (const group of groups) {
    const members = deps.options.filter((o) => o.group === group.name);
    if (members.length === 0) continue;
    const optgroup = el("optgroup");
    optgroup.label = group.label;
    for (const option of members) {
      const node = el(
        "option",
        undefined,
        option.projectRemoved ? deps.projectRemovedLabel(option.label) : option.label,
      );
      node.value = option.workspaceId;
      node.selected = option.workspaceId === deps.openId;
      optgroup.append(node);
    }
    select.append(optgroup);
  }
  select.addEventListener("change", () => deps.onPick(select.value));
  const row = el("div", "tkr-picker-row");
  row.append(select);
  out.push(row);

  const open = deps.options.find((o) => o.workspaceId === deps.openId);
  if (open === undefined) return out;

  // The ⋯ menu: rename, link / unlink and delete for the open tracker.
  const menuId = "settings-tracker-menu";
  const toggle = makeButton("⋯", () => deps.onToggleMenu(!deps.menuOpen, "click"), {
    aria: T.trackerActions,
    k: "ws:menu",
  });
  toggle.classList.add("tkr-menu-toggle");
  toggle.setAttribute("aria-haspopup", "menu");
  toggle.setAttribute("aria-expanded", String(deps.menuOpen));
  toggle.setAttribute("aria-controls", menuId);
  const menu = el("div", "tkr-menu");
  menu.id = menuId;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", T.trackerActions);
  menu.hidden = !deps.menuOpen;
  const items: HTMLButtonElement[] = [...(deps.extraItems ?? [])];
  const actions = el("div", "settings-tracker-inline-form");
  if (open.projectKey === undefined) {
    if (deps.linking) {
      const choose = el("select");
      choose.dataset["k"] = "ws:link-pick";
      choose.setAttribute("aria-label", T.linkToProject);
      for (const project of deps.linkable) {
        const node = el("option", undefined, project.name);
        node.value = project.key;
        choose.append(node);
      }
      const confirm = makeButton(T.link, () => deps.onLink(choose.value), {
        kind: "primary",
        k: "ws:link-confirm",
      });
      confirm.disabled = deps.pending || deps.linkable.length === 0;
      actions.append(
        choose,
        confirm,
        makeButton(T.cancel, () => deps.onCancelLink(), { k: "ws:link-cancel" }),
      );
    } else {
      const start = makeButton(T.linkToProject, () => deps.onStartLink(), { k: "ws:link" });
      start.disabled = deps.pending || deps.linkable.length === 0;
      items.push(start);
    }
  } else {
    const unlink = makeButton(T.unlink, () => deps.onUnlink(), { k: "ws:unlink" });
    unlink.disabled = deps.pending;
    items.push(unlink);
  }
  const del = makeButton(T.deleteTracker, () => deps.onDelete(), {
    kind: "danger",
    k: "ws:delete",
  });
  del.disabled = deps.pending || deps.deleteBlock !== null || deps.deleteUnknown === true;
  items.push(del);
  for (const item of items) {
    item.setAttribute("role", "menuitem");
    item.tabIndex = -1;
    menu.append(item);
  }
  menu.addEventListener("keydown", (event) => {
    const live = items.filter((i) => !i.disabled);
    const at = live.indexOf(document.activeElement as HTMLButtonElement);
    const go = (to: number): void => {
      event.preventDefault();
      live[(to + live.length) % live.length]?.focus();
    };
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      deps.onToggleMenu(false, "escape");
    } else if (event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowUp") go(at < 0 ? -1 : at - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(-1);
    else if (event.key === "Tab") deps.onToggleMenu(false, "away");
  });
  toggle.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (deps.menuOpen) items.find((i) => !i.disabled)?.focus();
      else deps.onToggleMenu(true, "key");
    }
  });
  // An item has done its work (its own handler ran first): the menu closes behind it.
  menu.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("button") !== null) {
      deps.onToggleMenu(false, "item");
    }
  });
  const wrap = el("div", "tkr-menu-wrap");
  wrap.append(toggle, menu);
  row.append(wrap);
  if (actions.childElementCount > 0) out.push(actions);
  if (deps.deleteBlock !== null) {
    // Inside the menu, so the reason shows beside the disabled Delete it explains.
    const note = el("p", "settings-note tkr-menu-note", T.cantDeleteReason(deps.deleteBlock));
    note.dataset["testid"] = "delete-reason";
    note.id = `settings-tracker-delete-reason`;
    del.setAttribute("aria-describedby", note.id);
    menu.append(note);
  }
  return out;
}

export function renderBranchTable(
  table: BranchTable,
  T: Strings,
  el: PickerDeps["el"],
): HTMLElement {
  const wrap = el("div", "settings-tracker-branches");
  const grid = el("table", "settings-tracker-branch-table");
  const caption = el("caption", undefined, T.branchTableTitle);
  const head = el("tr");
  head.append(el("th"));
  for (const name of table.environments) {
    const th = el("th", undefined, name);
    th.scope = "col";
    th.dir = "ltr";
    head.append(th);
  }
  const thead = el("thead");
  thead.append(head);
  const tbody = el("tbody");
  for (const row of table.rows) {
    const tr = el("tr");
    const label = el("th", undefined, row.label);
    label.scope = "row";
    label.dir = "ltr";
    tr.append(label);
    for (const branch of row.branches) {
      const td = el("td", undefined, branch ?? "—");
      td.dir = "ltr";
      if (branch === null) td.title = T.notInRepo;
      tr.append(td);
    }
    tbody.append(tr);
  }
  grid.append(caption, thead, tbody);
  wrap.append(grid);
  return wrap;
}
