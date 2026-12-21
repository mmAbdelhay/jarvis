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
  out.push(select);

  const open = deps.options.find((o) => o.workspaceId === deps.openId);
  if (open === undefined) return out;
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
      actions.append(start);
    }
  } else {
    const unlink = makeButton(T.unlink, () => deps.onUnlink(), { k: "ws:unlink" });
    unlink.disabled = deps.pending;
    actions.append(unlink);
  }
  const del = makeButton(T.deleteTracker, () => deps.onDelete(), {
    kind: "danger",
    k: "ws:delete",
  });
  del.disabled = deps.pending || deps.deleteBlock !== null || deps.deleteUnknown === true;
  actions.append(del);
  out.push(actions);
  if (deps.deleteBlock !== null) {
    const note = el("p", "settings-note", T.cantDeleteReason(deps.deleteBlock));
    note.dataset["testid"] = "delete-reason";
    note.id = `settings-tracker-delete-reason`;
    del.setAttribute("aria-describedby", note.id);
    out.push(note);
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
