// What the feature page's parts share (P3 T3): the write state they show (PT
// use-feature-writes.ts / use-feature-corrections.ts, kept in feature.ts), and the small blocks
// PT had as components/feature/common/*: CountedSection, CommitList, StatusBadge, badges and
// buttons. Plus the keyed redraw every part uses (P1 Task 11): an item whose data is unchanged
// keeps its nodes, a changed one is rebuilt with focus put back on the same control (`data-k`).
// No innerHTML: branch names, commit subjects and PR titles come from git and GitHub.
import type {
  EnvironmentStatus,
  EnvironmentStatusCommit,
  FeatureEdit,
  PrOpenFlag,
  TrackedBranch,
  TrackerError,
} from "@jarvis/core/tracker";
import type { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import { icon, type TrackerIcon } from "./icons.js";
import { defaultPanelOpen, shortSha } from "./lib/feature/feature-display.js";
import type { LinkChoice } from "./lib/feature/member-link.js";
import { statusLabel } from "./lib/matrix/status-display.js";
import { cellBadge, STATUS_APPEARANCE, statusIcon } from "./status-cell.js";

export type Language = "ar" | "en";

/** A failed write as the control that caused it shows it; `error` keeps core's field. */
export type FeatureWriteError = { message: string; error: TrackerError };

export type MemberBranch = { repositoryId: string; branchName: string };

// PT use-feature-corrections.ts keys: one per control, so each error shows where it was made.
export const EDIT_KEY = "edit";
export const LINK_KEY = "link";
export const ARCHIVE_KEY = "archive";
export const holdKey = (environment: string): string => `hold:${environment}`;
export const releaseKey = (environment: string): string => `release:${environment}`;
export const unlinkKey = (branch: MemberBranch): string =>
  `unlink:${JSON.stringify([branch.repositoryId, branch.branchName])}`;

/** PT FeatureCorrections: one local write at a time, its error kept by control. */
export interface FeatureCorrections {
  /** True while any write on the page runs, an accept or dismiss included. */
  isBusy(): boolean;
  isPending(key: string): boolean;
  errorFor(key: string): FeatureWriteError | null;
  clearError(key: string): void;
  saveEdit(edit: FeatureEdit): Promise<boolean>;
  setHold(environment: string, note: string): Promise<boolean>;
  releaseHold(environment: string): Promise<boolean>;
  unlink(member: MemberBranch): Promise<boolean>;
  link(branch: TrackedBranch, choice: LinkChoice): Promise<boolean>;
  archive(): Promise<boolean>;
}

export type ConfirmOptions = {
  title: string;
  /** Paragraphs, or nodes (a branch name left to right inside a sentence). */
  body: readonly (string | Node)[];
  confirm: string;
  /** PT's destructive-styled action (a conflict's abort). */
  destructive?: boolean;
};

/**
 * PT use-send-to-environment.ts: the plans the page starts (send, sync copy, merge next, rebase).
 * Each plans through core, then opens the plan dialog; planning runs nothing, only the dialog's
 * Confirm does. One plan at a time; its error is kept by its key until the next plan starts.
 */
export interface FeaturePlans {
  /** What is being planned: an environment for a send, else its key (syncKey, …); or null. */
  planning(): string | null;
  errorFor(key: string): string | null;
  send(environment: string): void;
  syncCopy(environment: string, repositoryId: string): void;
  mergeNext(repositoryId: string): void;
  rebase(repositoryId: string, branch: string): void;
}

/** What every part of the page reads beside its own data. */
export type PartContext = {
  language: Language;
  F: ReturnType<typeof MESSAGES.trackerFeatureScreenUi>;
  formatDateTime(iso: string): string;
  /** `owner/name`, or the id when the repo isn't loaded. */
  repositoryName(id: string): string;
  corrections: FeatureCorrections;
  /** Open states of the collapsible lists by panel key: kept across reloads of this page. */
  panels: Map<string, boolean>;
  /** The page's one confirmation dialog; true on Confirm. */
  confirm(options: ConfirmOptions): Promise<boolean>;
  plans: FeaturePlans;
};

let ids = 0;
/** A page-unique id for aria wiring. */
export const uid = (name: string): string => {
  ids += 1;
  return `tracker-feature-${name}-${ids}`;
};

export function testid<E extends HTMLElement>(node: E, id: string): E {
  node.dataset.testid = id;
  return node;
}

/** A button with an optional icon and its label in its own span, so the label can change. */
export function button(
  label: string,
  options: { className?: string; icon?: TrackerIcon; k?: string; testid?: string } = {},
): HTMLButtonElement {
  const node = el("button", `tracker-btn tracker-btn--small ${options.className ?? ""}`.trim());
  node.type = "button";
  if (options.icon !== undefined) node.append(icon(options.icon, 14));
  node.append(el("span", "tracker-btn-label", label));
  if (options.k !== undefined) node.dataset.k = options.k;
  if (options.testid !== undefined) node.dataset.testid = options.testid;
  return node;
}

/** Changes a button's label and state only where they differ. */
export function setButton(node: HTMLButtonElement, label: string, isDisabled: boolean): void {
  const span = node.querySelector<HTMLElement>(".tracker-btn-label");
  if (span !== null && span.textContent !== label) span.textContent = label;
  if (node.disabled !== isDisabled) node.disabled = isDisabled;
}

/**
 * A plan's error (PT `v-if` role="alert"): added only while there is one, so it is read out as it
 * appears; its text changes in place.
 */
export function syncAlert(slot: HTMLElement, testid: string, message: string | null): void {
  const current = slot.firstElementChild;
  if (message === null) {
    if (current !== null) slot.replaceChildren();
    return;
  }
  if (current === null) {
    const line = el("p", "tracker-feature-plan-error", message);
    line.dataset.testid = testid;
    line.setAttribute("role", "alert");
    slot.append(line);
  } else if (current.textContent !== message) {
    current.textContent = message;
  }
}

/** A line whose text may change in place (a role="status" error line stays one node). */
export function setLine(node: HTMLElement, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

/**
 * A per-control error line: always in the DOM, so its text appearing is announced (PT `empty:
 * hidden` role="status"); focusable, so a failure can take focus there.
 */
export function errorLine(id: string): HTMLParagraphElement {
  const line = el("p", "tracker-feature-error-line");
  line.dataset.testid = id;
  line.setAttribute("role", "status");
  line.tabIndex = -1;
  return line;
}

export function time(iso: string, context: PartContext): HTMLTimeElement {
  const node = el("time", undefined, context.formatDateTime(iso));
  node.dateTime = iso;
  return node;
}

export function badge(
  label: string,
  variant: "outline" | "secondary" | "bad" | "good" | "muted",
  id?: string,
): HTMLElement {
  const node = el("span", `tracker-feature-badge tracker-feature-badge--${variant}`, label);
  if (id !== undefined) node.dataset.testid = id;
  return node;
}

/** A short SHA, its full form in the title (PT CommitList, member rows). */
export function sha(full: string, className = "tracker-feature-sha"): HTMLElement {
  const node = ltr(className, shortSha(full));
  node.title = full;
  return node;
}

/** PT StatusBadge: the matrix cell's look with the status in words; not a link. */
export function statusBadge(
  status: EnvironmentStatus,
  flags: readonly PrOpenFlag[],
  drift: boolean,
  language: Language,
): HTMLElement {
  const appearance = STATUS_APPEARANCE[status];
  const frame =
    appearance.frame === "dashed"
      ? " tracker-cell--dashed"
      : appearance.frame === "none"
        ? " tracker-cell--frameless"
        : "";
  const node = el("span", `tracker-status-badge ${appearance.tone}${frame}`);
  node.dataset.testid = "status-badge";
  node.dataset.status = status;
  node.append(statusIcon(status), el("span", undefined, statusLabel(status, language)));
  for (const flag of flags) node.append(cellBadge(flag, language));
  if (drift) {
    const driftBadge = cellBadge("drift", language);
    driftBadge.dataset.testid = "drift-badge";
    node.append(driftBadge);
  }
  return node;
}

/** PT CommitList: short SHA, subject, branch, and an optional extra per commit. */
export function commitList<Commit extends EnvironmentStatusCommit>(
  commits: readonly Commit[],
  extra?: (commit: Commit) => HTMLElement,
): HTMLUListElement {
  const list = el("ul", "tracker-feature-commits");
  for (const commit of commits) {
    const item = el("li", "tracker-feature-commit");
    item.dataset.testid = "commit";
    const subject = el("span", undefined, commit.subject);
    subject.dataset.testid = "commit-subject";
    item.append(sha(commit.sha), subject, ltr("tracker-feature-commit-branch", commit.branchName));
    if (extra !== undefined) item.append(extra(commit));
    list.append(item);
  }
  return list;
}

type HeadingLevel = 3 | 4 | 5 | 6;

/**
 * PT CountedSection: a heading whose button opens a list, with its count. Starts open for 1 to
 * LONG_LIST items; the user's choice is kept by panel key across reloads. The list is built only
 * while open, as PT's collapsible drops its content when closed.
 */
export function countedSection(
  context: PartContext,
  options: {
    panelKey: string;
    title: string;
    count: number;
    level?: HeadingLevel;
    fill: () => Node;
  },
): HTMLElement {
  const { panelKey, count } = options;
  const box = el("div", "tracker-feature-section");
  box.dataset.testid = "counted-section";
  box.dataset.panelKey = panelKey;
  const heading = el(`h${options.level ?? 5}`, "tracker-feature-section-heading");
  const toggle = el("button", "tracker-feature-section-toggle");
  toggle.type = "button";
  toggle.dataset.testid = "section-toggle";
  toggle.dataset.k = `section:${panelKey}`;
  toggle.disabled = count === 0;
  const chevron = el("span", "tracker-feature-section-chevron");
  const countLine = el("span", "tracker-feature-muted", context.F.sectionCount(count));
  countLine.dataset.testid = "section-count";
  toggle.append(chevron, el("span", undefined, options.title), countLine);
  heading.append(toggle);
  const content = el("div", "tracker-feature-section-content");
  content.id = uid("section");
  toggle.setAttribute("aria-controls", content.id);
  box.append(heading, content);

  const isOpen = (): boolean => context.panels.get(panelKey) ?? defaultPanelOpen(count);
  const draw = (): void => {
    const open = isOpen();
    toggle.setAttribute("aria-expanded", String(open));
    chevron.replaceChildren(icon(open ? "chevron-down" : "chevron-right", 14));
    content.hidden = !open;
    content.replaceChildren(...(open ? [options.fill()] : []));
  };
  toggle.addEventListener("click", () => {
    context.panels.set(panelKey, !isOpen());
    draw();
  });
  draw();
  return box;
}

/** Puts `nodes` in `parent` in order, moving only what is out of place (focus inside stays). */
export function placeChildren(parent: HTMLElement, nodes: readonly Node[]): void {
  let cursor: ChildNode | null = parent.firstChild;
  for (const node of nodes) {
    if (node === cursor) cursor = cursor.nextSibling;
    else parent.insertBefore(node, cursor);
  }
  while (cursor !== null) {
    const next: ChildNode | null = cursor.nextSibling;
    cursor.remove();
    cursor = next;
  }
}

/** One drawn item of a keyed list: rebuilt when `key` changes, else only updated. */
export type Keyed = { node: HTMLElement; key: string; update?(): void };

/**
 * Draws `items` into `parent` by id. An item whose key is unchanged keeps its node; a changed
 * one is rebuilt, and focus inside it goes back to the control with the same `data-k`.
 */
export function syncKeyed<Item>(
  parent: HTMLElement,
  store: Map<string, Keyed>,
  items: readonly Item[],
  options: {
    id(item: Item): string;
    key(item: Item): string;
    make(item: Item): Keyed;
    /** Nodes to place after the items (an empty-state line). */
    after?: readonly Node[];
  },
): void {
  const seen = new Set<string>();
  const nodes: Node[] = [];
  const refocus: Array<{ node: HTMLElement; k: string }> = [];
  for (const item of items) {
    const id = options.id(item);
    seen.add(id);
    const key = options.key(item);
    let drawn = store.get(id);
    if (drawn === undefined || drawn.key !== key) {
      const active = document.activeElement;
      const k =
        drawn !== undefined && active instanceof HTMLElement && drawn.node.contains(active)
          ? active.closest<HTMLElement>("[data-k]")?.dataset.k
          : undefined;
      drawn = options.make(item);
      // The key compared next time is the one asked for now, whatever `make` filled in.
      drawn.key = key;
      store.set(id, drawn);
      if (k !== undefined) refocus.push({ node: drawn.node, k });
    }
    drawn.update?.();
    nodes.push(drawn.node);
  }
  for (const id of [...store.keys()]) if (!seen.has(id)) store.delete(id);
  placeChildren(parent, [...nodes, ...(options.after ?? [])]);
  for (const { node, k } of refocus) {
    node.querySelector<HTMLElement>(`[data-k="${CSS.escape(k)}"]`)?.focus();
  }
}
