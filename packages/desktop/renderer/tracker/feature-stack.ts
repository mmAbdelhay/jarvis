// The feature page's stacks (PT components/feature/stack/stack-panel.vue; catalog §4.5.9): one
// panel per repo's stack tree with its nodes (indented by depth), merge order, next mergeable,
// warnings and problems. Panels are keyed by their tree. P4 T6: "Merge next" while a node is left
// in merge order (core plans it, a retarget only when the PR must move first, or says why not)
// and "Rebase" on each node that needs one and isn't abandoned, with their role="alert" plan
// errors; what planning changes is updated in place on every redraw.
import type { StackNode, StackTree } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import {
  badge,
  button,
  commitList,
  countedSection,
  type Keyed,
  type PartContext,
  placeChildren,
  setButton,
  syncAlert,
  syncKeyed,
  uid,
} from "./feature-parts.js";
import { icon } from "./icons.js";
import {
  canMergeNext,
  collapseLabel,
  describeDepth,
  describeMerged,
  describeProblem,
  describeRebase,
  describeWarning,
  mergeNextKey,
  onMainLabel,
  rebaseKey,
} from "./lib/feature/stack-display.js";
import { describeStatusFlags } from "./lib/feature/status-detail-display.js";

export type StacksPart = {
  readonly element: HTMLElement;
  update(trees: readonly StackTree[]): void;
};

type Updates = Array<() => void>;

function stackNode(
  context: PartContext,
  tree: StackTree,
  node: StackNode,
  updates: Updates,
): HTMLElement {
  const { F, language, plans } = context;
  const item = el("li", "tracker-feature-stack-node");
  item.dataset.testid = "stack-node";
  item.dataset.branch = node.branchName;
  // Indent by depth with a margin, so each node's start rule shows where its own block starts.
  item.style.marginInlineStart = `${(node.depth ?? 0) * 1.25}rem`;
  const line = el("p", "tracker-feature-line");
  const on = el("span", "tracker-feature-muted");
  on.append(
    document.createTextNode(`${F.on} `),
    node.parentBranch === null
      ? document.createTextNode(F.noParent)
      : ltr("tracker-feature-branch", node.parentBranch),
  );
  line.append(
    ltr("tracker-feature-branch tracker-feature-strong", node.branchName),
    on,
    el("span", "tracker-feature-muted", describeDepth(node.depth, language)),
  );
  if (node.conflict) line.append(badge(F.conflict, "bad"));
  if (node.abandoned) line.append(badge(F.abandoned, "muted"));
  if (node.mergeable) line.append(badge(F.mergeable, "good"));
  item.append(line);
  if (node.pullRequest !== null) {
    const pr = el("p", "tracker-feature-line");
    pr.append(
      ltr(
        "tracker-feature-mono",
        MESSAGES.trackerStatusUi(language).pullRequestNumber(node.pullRequest.number),
      ),
      el("span", undefined, node.pullRequest.title),
      el("span", "tracker-feature-muted", F.githubSays(node.pullRequest.mergeableState)),
    );
    for (const flag of describeStatusFlags(node.pullRequest, language)) {
      pr.append(el("span", "tracker-feature-muted", flag));
    }
    item.append(pr);
  } else {
    item.append(el("p", "tracker-feature-muted", F.noOpenPullRequest));
  }
  item.append(
    el(
      "p",
      undefined,
      `${describeMerged(node.merged, language)} · ${onMainLabel(node.onMain, language)}`,
    ),
  );
  if (node.needsRebase !== null) {
    const row = el("div", "tracker-feature-actions");
    row.append(el("p", "tracker-feature-partial", describeRebase(node.needsRebase, language)));
    item.append(row);
    // An abandoned node's branch is gone: there's nothing to rebase.
    if (!node.abandoned) {
      const key = rebaseKey(tree.repositoryId, node.branchName);
      const rebase = button(F.rebase, { icon: "git-branch", testid: "stack-rebase", k: key });
      rebase.dataset.branch = node.branchName;
      rebase.addEventListener("click", () => {
        if (!rebase.disabled) plans.rebase(tree.repositoryId, node.branchName);
      });
      row.append(rebase);
      const errorSlot = el("div");
      item.append(errorSlot);
      updates.push(() => {
        const planning = plans.planning();
        setButton(rebase, planning === key ? F.planning : F.rebase, planning !== null);
        const label =
          planning === key
            ? F.rebasePlanningLabel(node.branchName)
            : F.rebaseLabel(node.branchName);
        if (rebase.getAttribute("aria-label") !== label) rebase.setAttribute("aria-label", label);
        syncAlert(errorSlot, "stack-rebase-error", plans.errorFor(key));
      });
    }
  }
  if (node.unreadable !== undefined) {
    item.append(
      el(
        "p",
        "tracker-feature-unknown",
        MESSAGES.trackerStatusUi(language).unreadableWithDetail(
          node.unreadable.branchName,
          node.unreadable.detail,
        ),
      ),
    );
  }
  const own = node.ownCommits;
  if (own !== null) {
    item.append(
      countedSection(context, {
        panelKey: `stack:${tree.repositoryId}:${node.branchName}:own`,
        title: F.ownCommits,
        count: own.length,
        level: 4,
        fill: () => commitList(own),
      }),
    );
  }
  if (node.parentAhead.length > 0) {
    item.append(
      countedSection(context, {
        panelKey: `stack:${tree.repositoryId}:${node.branchName}:parent-ahead`,
        title: F.parentAhead,
        count: node.parentAhead.length,
        level: 4,
        fill: () => commitList(node.parentAhead),
      }),
    );
  }
  return item;
}

function stackPanel(context: PartContext, tree: StackTree): Keyed {
  const { F, language, plans } = context;
  const updates: Updates = [];
  const S = MESSAGES.trackerStatusUi(language);
  const box = el("div", "tracker-feature-card");
  box.dataset.testid = "stack-panel";
  box.dataset.repositoryId = tree.repositoryId;
  const title = el("h3", "tracker-feature-card-title");
  title.append(ltr("tracker-feature-repo", context.repositoryName(tree.repositoryId)));
  const root = el("p");
  root.dataset.testid = "stack-root";
  root.append(document.createTextNode(`${F.rootedAt} `));
  tree.mainBranches.forEach((branch, index) => {
    if (index > 0) root.append(document.createTextNode(S.listSeparator));
    root.append(ltr("tracker-feature-branch", branch));
  });
  const collapse = el("p", undefined, collapseLabel(tree.collapse, language));
  collapse.dataset.testid = "stack-collapse";
  const nodes = el("ul", "tracker-feature-stack-tree");
  nodes.setAttribute("aria-label", F.stackTree);
  for (const node of tree.nodes) nodes.append(stackNode(context, tree, node, updates));
  box.append(title, root, collapse, nodes);

  const order = el("div", "tracker-feature-stack-order");
  const note = el("p", "tracker-feature-muted", F.mergeOrderNote);
  note.dataset.testid = "merge-order-note";
  order.append(el("h4", "tracker-feature-part-heading", F.mergeOrder), note);
  if (tree.mergeOrder.length > 0) {
    const list = el("ol", "tracker-feature-merge-order");
    for (const branch of tree.mergeOrder) {
      const item = el("li");
      item.dataset.testid = "merge-order-item";
      item.append(ltr("tracker-feature-branch", branch));
      list.append(item);
    }
    order.append(list);
  } else {
    order.append(el("p", "tracker-feature-muted", F.nothingToMerge));
  }
  const next = el("p");
  next.dataset.testid = "next-mergeable";
  next.append(
    document.createTextNode(`${F.nextMergeable} `),
    tree.nextMergeable === null
      ? el("span", "tracker-feature-muted", F.noneRightNow)
      : ltr("tracker-feature-branch", tree.nextMergeable),
  );
  order.append(next);
  // Whether it can go now (or needs a retarget first) is core's call when planning.
  if (canMergeNext(tree)) {
    const key = mergeNextKey(tree.repositoryId);
    const repo = context.repositoryName(tree.repositoryId);
    const merge = button(F.mergeNext, { icon: "git-merge", testid: "stack-merge-next", k: key });
    merge.addEventListener("click", () => {
      if (!merge.disabled) plans.mergeNext(tree.repositoryId);
    });
    const errorSlot = el("div");
    order.append(merge, errorSlot);
    updates.push(() => {
      const planning = plans.planning();
      setButton(merge, planning === key ? F.planning : F.mergeNext, planning !== null);
      const label = planning === key ? F.mergePlanningLabel(repo) : F.mergeNextLabel(repo);
      if (merge.getAttribute("aria-label") !== label) merge.setAttribute("aria-label", label);
      syncAlert(errorSlot, "stack-merge-error", plans.errorFor(key));
    });
  }
  box.append(order);

  if (tree.warnings.length > 0) {
    const warnings = el("div", "tracker-feature-stack-order");
    const list = el("ul", "tracker-feature-plain-list");
    for (const warning of tree.warnings) {
      const item = el("li", "tracker-feature-partial tracker-feature-warning");
      item.dataset.testid = "stack-warning";
      item.append(
        icon("triangle-alert", 14),
        el("span", undefined, describeWarning(warning, language)),
      );
      list.append(item);
    }
    warnings.append(el("h4", "tracker-feature-part-heading", F.warnings), list);
    box.append(warnings);
  }
  if (tree.problems.length > 0) {
    const problems = el("div", "tracker-feature-stack-order");
    const list = el("ul", "tracker-feature-plain-list");
    for (const problem of tree.problems) {
      const item = el("li", "tracker-feature-bad", describeProblem(problem, language));
      item.dataset.testid = "stack-problem";
      list.append(item);
    }
    problems.append(el("h4", "tracker-feature-part-heading", F.problems), list);
    box.append(problems);
  }
  return {
    node: box,
    key: "",
    update: () => {
      for (const update of updates) update();
    },
  };
}

export function createStacks(context: PartContext): StacksPart {
  const { F } = context;
  const element = el("section", "tracker-feature-block");
  element.dataset.testid = "feature-stacks";
  const heading = el("h2", "tracker-feature-block-title", F.stacks);
  heading.id = uid("stacks-heading");
  element.setAttribute("aria-labelledby", heading.id);
  const panelsBox = el("div", "tracker-feature-cards");
  const none = el("p", "tracker-feature-muted", F.noStacks);
  const panels = new Map<string, Keyed>();
  element.append(heading, panelsBox);
  return {
    element,
    update(trees) {
      syncKeyed(panelsBox, panels, trees, {
        id: (tree) => tree.repositoryId,
        key: (tree) => JSON.stringify([tree, context.repositoryName(tree.repositoryId)]),
        make: (tree) => stackPanel(context, tree),
      });
      placeChildren(element, [heading, panelsBox, ...(trees.length === 0 ? [none] : [])]);
    },
  };
}
