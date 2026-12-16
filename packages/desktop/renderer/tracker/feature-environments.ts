// The feature page's environments (PT components/feature/environment/environment-panel.vue,
// repository-part.vue, copy-drift-detail.vue; catalog §4.5.7, §4.5.8b): one panel per
// environment cell in promotion order, each repo's part with its reason, PRs and commit lists,
// the copies' drift, then "Other copies" for drift no part shows. Panels are keyed by their data;
// a changed one is rebuilt with its lists' open states (kept by panel key) and focus on the same
// control. P4 T6: "Send to {env}" and each part's "Sync copy" (PT send-display.ts rules), their
// role="alert" plan errors, and this feature's kept conflicts as conflict panels under the head.
// What planning changes (labels, disabled, errors, the conflicts) is updated in place on every
// redraw; the conflict panels are kept by conflict across panel rebuilds.
import type {
  ActionConflictDetails,
  CopyDrift,
  FeatureEnvironmentStatus,
  FeatureHold,
  FeatureStatusReport,
  RepositoryEnvironmentStatus,
  TrackerError,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { ActionHub } from "./action-hub.js";
import {
  type ConflictPanel,
  type ConflictPanelApi,
  createConflictPanel,
} from "./conflict-panel.js";
import { el, ltr } from "./dom.js";
import {
  button,
  commitList,
  countedSection,
  type Keyed,
  type PartContext,
  placeChildren,
  setButton,
  statusBadge,
  syncAlert,
  syncKeyed,
  uid,
} from "./feature-parts.js";
import { createErrorState } from "./feedback.js";
import { sameError } from "./ipc.js";
import { conflictsInEnvironment } from "./lib/approvals/conflict-display.js";
import { canSendTo, canSyncCopy, isCopyConflicted, syncKey } from "./lib/feature/send-display.js";
import { describeHold } from "./lib/feature/feature-display.js";
import {
  copyDriftOutsideParts,
  describeDriftUnknown,
  describeMatch,
  describeStatusFlags,
  unknownCommitReason,
} from "./lib/feature/status-detail-display.js";
import { describeUnknown, statusDescription } from "./lib/matrix/status-display.js";

export type EnvironmentsPart = {
  readonly element: HTMLElement;
  update(report: FeatureStatusReport, holds: readonly FeatureHold[], featureId: string): void;
  dispose(): void;
};

/** What the conflict panels need beside the page's parts. */
export type EnvironmentActions = {
  api: ConflictPanelApi;
  actions: ActionHub;
  /** A repo's label, as the conflict panels name it (PT repositoryLabel). */
  repositoryLabel(id: string): string;
  /** A continue's plan, for the page's plan dialog. */
  showPlan(planId: string): void;
};

/** What a panel's update reads: the feature shown and its kept conflicts. */
type Shown = { featureId: string; conflicts: readonly ActionConflictDetails[] };

/** PT CopyDriftDetail: a copy against its source, at h5 in a part or h4 under Other copies. */
function copyDriftDetail(
  context: PartContext,
  drift: CopyDrift,
  panelKey: string,
  level: 4 | 5,
): HTMLElement {
  const { F, language } = context;
  const box = el("div", "tracker-feature-drift");
  box.dataset.testid = "copy-drift";
  const heading = el(`h${level}`, "tracker-feature-drift-heading");
  heading.dataset.testid = "copy-drift-heading";
  heading.append(
    document.createTextNode(`${F.copy} `),
    ltr("tracker-feature-branch", drift.copyBranch),
    document.createTextNode(` ${F.of} `),
    drift.sourceBranch === null
      ? document.createTextNode(F.unknownSource)
      : ltr("tracker-feature-branch", drift.sourceBranch),
  );
  if (drift.behind.length > 0) {
    heading.append(
      document.createTextNode(" "),
      el("span", "tracker-feature-drift-behind", F.behindSource),
    );
  }
  box.append(heading);
  if (drift.unknown !== undefined) {
    box.append(el("p", "tracker-feature-unknown", describeDriftUnknown(drift.unknown, language)));
    return box;
  }
  const listLevel = level === 4 ? 5 : 6;
  box.append(
    countedSection(context, {
      panelKey: `${panelKey}:behind`,
      title: F.behind,
      count: drift.behind.length,
      level: listLevel,
      fill: () => commitList(drift.behind),
    }),
    countedSection(context, {
      panelKey: `${panelKey}:only-on-copy`,
      title: F.onlyOnCopy,
      count: drift.onlyOnCopy.length,
      level: listLevel,
      fill: () => commitList(drift.onlyOnCopy),
    }),
    countedSection(context, {
      panelKey: `${panelKey}:unknown`,
      title: F.cantCompare,
      count: drift.unknownCommits.length,
      level: listLevel,
      fill: () =>
        commitList(drift.unknownCommits, (commit) =>
          el("span", "tracker-feature-muted", unknownCommitReason(commit.reason, language)),
        ),
    }),
  );
  return box;
}

/** PT RepositoryPart: one repo's part of an environment cell. */
function repositoryPart(
  context: PartContext,
  part: RepositoryEnvironmentStatus,
): { box: HTMLElement; update(conflicts: readonly ActionConflictDetails[]): void } {
  const { F, language, plans } = context;
  const S = MESSAGES.trackerStatusUi(language);
  const key = `part:${part.environment}:${part.repositoryId}`;
  const box = el("div", "tracker-feature-part");
  box.dataset.testid = "repository-part";
  box.dataset.repositoryId = part.repositoryId;

  const head = el("div", "tracker-feature-panel-head");
  const heading = el("h4", "tracker-feature-part-heading");
  const into = el("span", "tracker-feature-muted");
  into.append(
    document.createTextNode(`${F.into} `),
    ltr("tracker-feature-branch", part.environmentBranch),
  );
  heading.append(
    ltr("tracker-feature-repo", context.repositoryName(part.repositoryId)),
    document.createTextNode(" "),
    into,
  );
  // An `in` part may have a PR left open; its flags say nothing about what's still to do.
  const flags = part.status === "in" ? [] : part.flags;
  const drifting = part.copyDrift.some((drift) => drift.behind.length > 0);
  head.append(heading, statusBadge(part.status, flags, drifting, language));
  box.append(head);
  // PT: "Sync copy" where one of its copies is behind its source.
  const planKey = syncKey(part.environment, part.repositoryId);
  const repo = context.repositoryName(part.repositoryId);
  let sync: HTMLButtonElement | undefined;
  const blocked = el("p", "tracker-feature-muted", F.syncBlocked);
  blocked.dataset.testid = "sync-blocked";
  blocked.id = uid("sync-blocked");
  const syncErrorSlot = el("div");
  if (canSyncCopy(part)) {
    const made = button(F.syncCopy, {
      icon: "refresh-cw",
      testid: "sync-copy",
      k: planKey,
      className: "tracker-feature-push-end",
    });
    made.dataset.repositoryId = part.repositoryId;
    made.addEventListener("click", () => {
      if (!made.disabled) plans.syncCopy(part.environment, part.repositoryId);
    });
    sync = made;
    head.append(made);
    box.append(syncErrorSlot);
  }

  const reason = el(
    "p",
    "tracker-feature-reason",
    part.unknown === undefined
      ? statusDescription(part.status, language)
      : describeUnknown(part.unknown, language),
  );
  reason.dataset.testid = "part-reason";
  box.append(reason);
  if (part.hold !== undefined) {
    const hold = el("p", undefined, describeHold(part.hold.note, language));
    hold.dataset.testid = "part-hold";
    box.append(hold);
  }
  if (part.members.length > 0) {
    const checked = el("p", "tracker-feature-muted tracker-feature-small");
    checked.append(document.createTextNode(`${F.checked} `));
    part.members.forEach((member, index) => {
      if (index > 0) checked.append(document.createTextNode(S.listSeparator));
      checked.append(ltr("tracker-feature-branch", member.branchName));
    });
    box.append(checked);
  }
  if (part.pullRequests.length > 0) {
    const list = el("ul", "tracker-feature-prs");
    list.setAttribute("aria-label", F.openPullRequests);
    for (const pullRequest of part.pullRequests) {
      const item = el("li", "tracker-feature-pr");
      item.dataset.testid = "part-pull-request";
      const line = el("p", "tracker-feature-line");
      const from = el("span", "tracker-feature-muted");
      from.append(
        document.createTextNode(`${F.from} `),
        ltr("tracker-feature-branch", pullRequest.headRef),
      );
      line.append(
        ltr("tracker-feature-mono", S.pullRequestNumber(pullRequest.number)),
        el("span", undefined, pullRequest.title),
        from,
      );
      if (part.status === "in") {
        line.append(el("span", "tracker-feature-muted", S.leftOpen));
      } else {
        for (const flag of describeStatusFlags(pullRequest, language)) {
          const word = el("span", "tracker-feature-muted", flag);
          word.dataset.testid = "part-pull-request-flag";
          line.append(word);
        }
      }
      item.append(line, ltr("tracker-feature-url", pullRequest.url));
      list.append(item);
    }
    box.append(list);
  }
  box.append(
    countedSection(context, {
      panelKey: `${key}:present`,
      title: F.present,
      count: part.presentCommits.length,
      fill: () =>
        commitList(part.presentCommits, (commit) => {
          const match = el("span", "tracker-feature-muted", describeMatch(commit, language));
          match.dataset.testid = "commit-match";
          return match;
        }),
    }),
    countedSection(context, {
      panelKey: `${key}:missing`,
      title: F.missing,
      count: part.missingCommits.length,
      fill: () => commitList(part.missingCommits),
    }),
    countedSection(context, {
      panelKey: `${key}:unknown`,
      title: F.cantBeTold,
      count: part.unknownCommits.length,
      fill: () =>
        commitList(part.unknownCommits, (commit) =>
          el("span", "tracker-feature-muted", unknownCommitReason(commit.reason, language)),
        ),
    }),
  );
  const carried = part.carriedCommits;
  if (carried !== undefined) {
    box.append(
      countedSection(context, {
        panelKey: `${key}:carried`,
        title: F.carried,
        count: carried.length,
        fill: () => commitList(carried),
      }),
    );
  }
  for (const drift of part.copyDrift) {
    box.append(
      copyDriftDetail(
        context,
        drift,
        `drift:${part.environment}:${part.repositoryId}:${drift.copyBranch}`,
        5,
      ),
    );
  }
  return {
    box,
    update(conflicts) {
      if (sync === undefined) return;
      const planning = plans.planning();
      const mine = planning === planKey;
      const isBlocked = isCopyConflicted(part, conflicts);
      setButton(sync, mine ? F.planning : F.syncCopy, planning !== null || isBlocked);
      const label = mine ? F.syncPlanningLabel(repo) : F.syncLabel(repo);
      if (sync.getAttribute("aria-label") !== label) sync.setAttribute("aria-label", label);
      if (isBlocked) sync.setAttribute("aria-describedby", blocked.id);
      else sync.removeAttribute("aria-describedby");
      if (isBlocked && blocked.parentElement !== box) box.insertBefore(blocked, syncErrorSlot);
      else if (!isBlocked) blocked.remove();
      syncAlert(syncErrorSlot, "sync-error", plans.errorFor(planKey));
    },
  };
}

/** PT EnvironmentPanel: one environment's cell and its repo parts. */
function environmentPanel(
  context: PartContext,
  cell: FeatureEnvironmentStatus,
  holds: readonly FeatureHold[],
  shown: Shown,
  panelsFor: (conflicts: readonly ActionConflictDetails[]) => HTMLElement[],
): Keyed {
  const { language, F, plans } = context;
  const box = el("div", "tracker-feature-card");
  box.dataset.testid = "environment-panel";
  box.dataset.environment = cell.environment;
  const head = el("div", "tracker-feature-panel-head");
  const heading = el("h3", "tracker-feature-card-title");
  heading.dataset.testid = "environment-heading";
  heading.tabIndex = -1;
  heading.append(ltr("tracker-feature-env-name", cell.environment));
  head.append(heading, statusBadge(cell.status, cell.flags, cell.copyDrift, language));
  box.append(head);
  let send: HTMLButtonElement | undefined;
  const sendErrorSlot = el("div");
  if (canSendTo(cell, holds)) {
    const made = button(F.sendTo(cell.environment), {
      icon: "send",
      testid: "send-to-environment",
      k: `send:${cell.environment}`,
      className: "tracker-feature-push-end",
    });
    made.dataset.environment = cell.environment;
    made.addEventListener("click", () => {
      if (!made.disabled) plans.send(cell.environment);
    });
    send = made;
    head.append(made);
    box.append(sendErrorSlot);
  }
  const conflictsSlot = el("div", "tracker-feature-conflicts");
  box.append(conflictsSlot);
  const parts = cell.repositories.map((part) => repositoryPart(context, part));
  if (parts.length > 0) {
    for (const part of parts) box.append(part.box);
  } else {
    // With no repo part, the feature's own hold explains a held cell.
    box.append(el("p", "tracker-feature-muted", MESSAGES.trackerStatusUi(language).noRepository));
    const hold = holds.find((candidate) => candidate.environment === cell.environment);
    if (cell.status === "held" && hold !== undefined) {
      box.append(el("p", undefined, describeHold(hold.note, language)));
    }
  }
  return {
    node: box,
    key: "",
    update() {
      const conflicts = conflictsInEnvironment(shown.conflicts, shown.featureId, cell.environment);
      if (send !== undefined) {
        const planning = plans.planning();
        setButton(
          send,
          planning === cell.environment ? F.planning : F.sendTo(cell.environment),
          planning !== null,
        );
        syncAlert(sendErrorSlot, "send-error", plans.errorFor(cell.environment));
      }
      placeChildren(conflictsSlot, panelsFor(conflicts));
      for (const part of parts) part.update(conflicts);
    },
  };
}

export function createEnvironments(
  context: PartContext,
  extra: EnvironmentActions,
): EnvironmentsPart {
  const { F, language } = context;
  const element = el("section", "tracker-feature-block");
  element.dataset.testid = "feature-environments";
  const heading = el("h2", "tracker-feature-block-title", F.environments);
  heading.id = uid("environments-heading");
  element.setAttribute("aria-labelledby", heading.id);
  const conflictsErrorSlot = el("div");
  let shownConflictsError: TrackerError | undefined;
  const panelsBox = el("div", "tracker-feature-cards");
  const panels = new Map<string, Keyed>();
  const other = el("div", "tracker-feature-card");
  other.dataset.testid = "other-copies";
  let otherKey: string | undefined;
  element.append(heading, conflictsErrorSlot, panelsBox);

  // The kept conflicts' panels, by conflict: a reload or a panel rebuild keeps each one.
  const shown: Shown = { featureId: "", conflicts: [] };
  const conflictPanels = new Map<string, ConflictPanel>();
  /** The environment whose panel was just aborted: its heading takes focus once it's gone. */
  let aborted: { environment: string; key: string } | undefined;
  const panelKey = (conflict: ActionConflictDetails): string =>
    JSON.stringify([conflict.actionId, conflict.repositoryId]);
  function panelsFor(conflicts: readonly ActionConflictDetails[]): HTMLElement[] {
    return conflicts.map((conflict) => {
      const key = panelKey(conflict);
      const label = extra.repositoryLabel(conflict.repositoryId);
      let panel = conflictPanels.get(key);
      if (panel === undefined) {
        panel = createConflictPanel({
          conflict,
          api: extra.api,
          language,
          actions: extra.actions,
          repositoryLabel: label,
          headingLevel: 4,
          confirm: (options) => context.confirm(options),
          onPlanned: (planId) => extra.showPlan(planId),
          onAborted: () => {
            aborted = { environment: conflict.environment, key };
          },
        });
        conflictPanels.set(key, panel);
      } else panel.update(conflict, label);
      return panel.element;
    });
  }

  return {
    element,
    update(report, holds, featureId) {
      const names = (ids: readonly string[]): string[] => ids.map(context.repositoryName);
      const state = extra.actions.conflicts.state();
      shown.featureId = featureId;
      shown.conflicts = extra.actions.conflicts
        .conflicts()
        .filter((conflict) => conflict.featureId === featureId);
      if (!sameError(state.error, shownConflictsError)) {
        shownConflictsError = state.error;
        if (state.error === undefined) conflictsErrorSlot.replaceChildren();
        else {
          const box = createErrorState({
            error: state.error,
            title: MESSAGES.trackerApprovalsUi(language).conflictsLoadFailed,
            onRetry: () => void extra.actions.conflicts.load(),
            language,
          });
          box.dataset.testid = "feature-conflicts-error";
          conflictsErrorSlot.replaceChildren(box);
        }
      }
      syncKeyed(panelsBox, panels, report.status.environments, {
        id: (cell) => cell.environment,
        key: (cell) =>
          JSON.stringify([
            cell,
            holds.filter((hold) => hold.environment === cell.environment),
            names(cell.repositories.map(({ repositoryId }) => repositoryId)),
          ]),
        make: (cell) => environmentPanel(context, cell, holds, shown, panelsFor),
      });
      // Panels of conflicts no longer kept go.
      const kept = new Set(shown.conflicts.map(panelKey));
      for (const [key, panel] of conflictPanels) {
        if (!kept.has(key)) {
          panel.dispose();
          conflictPanels.delete(key);
        }
      }
      // An aborted panel took its focused button with it: the environment's heading, which
      // stays, takes focus once the panel is gone (PT environment-panel.vue focusAfterAbort).
      if (aborted !== undefined && !kept.has(aborted.key)) {
        const gone = aborted.environment;
        aborted = undefined;
        panelsBox
          .querySelector<HTMLElement>(
            `[data-environment="${CSS.escape(gone)}"] [data-testid="environment-heading"]`,
          )
          ?.focus();
      }

      const outside = copyDriftOutsideParts(report);
      const key = JSON.stringify([outside, names(outside.map(({ repositoryId }) => repositoryId))]);
      if (key !== otherKey) {
        otherKey = key;
        const title = el("h3", "tracker-feature-card-title", F.otherCopies);
        const entries = outside.map((drift) => {
          const entry = el("div", "tracker-feature-other-copy");
          const place = el("p", "tracker-feature-muted tracker-feature-small");
          place.dataset.testid = "other-copy-place";
          place.append(
            ltr("tracker-feature-repo", context.repositoryName(drift.repositoryId)),
            document.createTextNode(" · "),
            ltr("tracker-feature-env-name", drift.environment),
          );
          entry.append(
            place,
            copyDriftDetail(
              context,
              drift,
              `drift:other:${drift.environment}:${drift.repositoryId}:${drift.copyBranch}`,
              4,
            ),
          );
          return entry;
        });
        other.replaceChildren(title, ...entries);
      }
      placeChildren(element, [
        heading,
        conflictsErrorSlot,
        panelsBox,
        ...(outside.length > 0 ? [other] : []),
      ]);
    },
    dispose() {
      for (const panel of conflictPanels.values()) panel.dispose();
      conflictPanels.clear();
    },
  };
}
