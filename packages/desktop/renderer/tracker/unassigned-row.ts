// One unassigned branch (PT components/unassigned/unassigned-row.vue; catalog §4.7 "Row"): its
// checkbox (the whole name toggles it), repo label, branch, short head, first and last seen, the
// per-row link error, and its suggestions with Accept and Dismiss. A row a Needs attention jump
// asked for is highlighted: aria-current and an sr-only "(from Needs attention)" the checkbox
// points to. The row is drawn once per branch and data; update() changes only its state.
import type { TrackedBranch, UnassignedBranch } from "@jarvis/core/tracker";
import type { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import { errorLine, type Keyed, setLine } from "./feature-parts.js";
import { shortSha } from "./lib/unassigned/unassigned-display.js";
import { type SuggestionActions, suggestionRow } from "./suggestion-actions.js";

let ids = 0;
/** A page-unique id for aria wiring. */
export const unassignedUid = (name: string): string => {
  ids += 1;
  return `tracker-unassigned-${name}-${ids}`;
};

export type RowContext = {
  language: "ar" | "en";
  U: ReturnType<typeof MESSAGES.trackerUnassignedUi>;
  noSuggestions: string;
  formatDateTime(iso: string): string;
  repositoryLabel(id: string): string;
  actions: SuggestionActions;
  isSelected(branch: TrackedBranch): boolean;
  setSelected(branch: TrackedBranch, on: boolean): void;
  /** A write on the selection is running, so the selection can't change. */
  isDisabled(): boolean;
  isHighlighted(branch: TrackedBranch): boolean;
  /** Why this branch couldn't be linked in the last run. */
  errorFor(branch: TrackedBranch): string | null;
};

function time(iso: string, context: RowContext, words: (when: string) => string, id: string) {
  const node = el("span", undefined);
  node.dataset.testid = id;
  const stamp = el("time", undefined, context.formatDateTime(iso));
  stamp.dateTime = iso;
  // The words around the date are the sentence's; the date is Intl's in the same language.
  const [before, after] = words("\u0000").split("\u0000");
  node.append(document.createTextNode(before ?? ""), stamp, document.createTextNode(after ?? ""));
  return node;
}

export function drawUnassignedRow(context: RowContext, entry: UnassignedBranch): Keyed {
  const { U } = context;
  const { branch } = entry;
  const label = context.repositoryLabel(branch.repositoryId);
  const node = el("li", "tracker-unassigned-row");
  node.dataset.testid = "unassigned-row";
  node.dataset.repositoryId = branch.repositoryId;
  node.dataset.branchName = branch.name;

  const head = el("label", "tracker-unassigned-row-label");
  const box = el("input", "tracker-filter-checkbox tracker-unassigned-check");
  box.type = "checkbox";
  box.id = unassignedUid("select");
  box.dataset.testid = "unassigned-select";
  box.dataset.k = "select";
  // The box's own name keeps the spaces between the parts.
  box.setAttribute("aria-label", U.selectBranch(label, branch.name));
  box.addEventListener("change", () => context.setSelected(branch, box.checked));
  head.htmlFor = box.id;
  const names = el("span", "tracker-unassigned-names");
  const repository = ltr("tracker-unassigned-repo", label);
  repository.dataset.testid = "unassigned-repository";
  const name = ltr("tracker-unassigned-branch", branch.name);
  name.dataset.testid = "unassigned-branch";
  names.append(repository, name);
  const note = el("span", "sr-only", U.fromAttention);
  note.id = unassignedUid("highlight-note");
  note.dataset.testid = "unassigned-highlight-note";
  head.append(box, names);

  const body = el("div", "tracker-unassigned-row-body");
  const facts = el("p", "tracker-unassigned-facts");
  const headPart = el("span");
  const sha = ltr("tracker-unassigned-sha", shortSha(branch.headSha));
  sha.dataset.testid = "unassigned-sha";
  sha.title = branch.headSha;
  headPart.append(document.createTextNode(`${U.head} `), sha);
  facts.append(
    headPart,
    time(branch.firstSeenAt, context, U.firstSeen, "unassigned-first-seen"),
    time(branch.lastSeenAt, context, U.lastSeen, "unassigned-last-seen"),
  );
  // Always present so screen readers announce the error appearing.
  const error = errorLine("unassigned-row-error");
  body.append(facts, error);

  const rows = entry.suggestions.map((suggestion) =>
    suggestionRow(suggestion, context.actions, context.language),
  );
  const suggestions = el("div", "tracker-unassigned-suggestions");
  if (rows.length > 0) suggestions.append(...rows.map((row) => row.node));
  else suggestions.append(el("p", "tracker-unassigned-none", context.noSuggestions));

  node.append(head, body, suggestions);

  return {
    node,
    key: "",
    update() {
      const on = context.isSelected(branch);
      if (box.checked !== on) box.checked = on;
      const off = context.isDisabled();
      if (box.disabled !== off) box.disabled = off;
      const highlighted = context.isHighlighted(branch);
      node.classList.toggle("tracker-unassigned-row--highlighted", highlighted);
      if (highlighted) {
        node.dataset.highlighted = "true";
        node.setAttribute("aria-current", "true");
        box.setAttribute("aria-describedby", note.id);
        if (!note.isConnected) names.append(note);
      } else {
        delete node.dataset.highlighted;
        node.removeAttribute("aria-current");
        box.removeAttribute("aria-describedby");
        note.remove();
      }
      setLine(error, context.errorFor(branch) ?? "");
      for (const row of rows) row.update();
    },
  };
}
