// The feature page's environments (PT components/feature/environment/environment-panel.vue,
// repository-part.vue, copy-drift-detail.vue; catalog §4.5.7, §4.5.8b): one panel per
// environment cell in promotion order, each repo's part with its reason, PRs and commit lists,
// the copies' drift, then "Other copies" for drift no part shows. Read only in P3. Panels are
// keyed by their data; a changed one is rebuilt with its lists' open states (kept by panel key)
// and focus on the same toggle.
import type {
  CopyDrift,
  FeatureEnvironmentStatus,
  FeatureHold,
  FeatureStatusReport,
  RepositoryEnvironmentStatus,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import {
  commitList,
  countedSection,
  type Keyed,
  type PartContext,
  placeChildren,
  statusBadge,
  syncKeyed,
  uid,
} from "./feature-parts.js";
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
  update(report: FeatureStatusReport, holds: readonly FeatureHold[]): void;
};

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
function repositoryPart(context: PartContext, part: RepositoryEnvironmentStatus): HTMLElement {
  const { F, language } = context;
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
  // P4: "Sync copy" (send-display canSyncCopy / isCopyConflicted, its role="alert" plan error
  // and the kept-conflict reason) goes here, at the end of the head row.
  box.append(head);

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
  return box;
}

/** PT EnvironmentPanel: one environment's cell and its repo parts. */
function environmentPanel(
  context: PartContext,
  cell: FeatureEnvironmentStatus,
  holds: readonly FeatureHold[],
): HTMLElement {
  const { language } = context;
  const box = el("div", "tracker-feature-card");
  box.dataset.testid = "environment-panel";
  box.dataset.environment = cell.environment;
  const head = el("div", "tracker-feature-panel-head");
  const heading = el("h3", "tracker-feature-card-title");
  heading.dataset.testid = "environment-heading";
  heading.tabIndex = -1;
  heading.append(ltr("tracker-feature-env-name", cell.environment));
  head.append(heading, statusBadge(cell.status, cell.flags, cell.copyDrift, language));
  // P4: "Send to {env}" (send-display canSendTo, "Planning…", its role="alert" error) goes here,
  // at the end of the head row; the kept-conflict panels (ConflictPanel) go under the head.
  box.append(head);
  if (cell.repositories.length > 0) {
    for (const part of cell.repositories) box.append(repositoryPart(context, part));
  } else {
    // With no repo part, the feature's own hold explains a held cell.
    box.append(el("p", "tracker-feature-muted", MESSAGES.trackerStatusUi(language).noRepository));
    const hold = holds.find((candidate) => candidate.environment === cell.environment);
    if (cell.status === "held" && hold !== undefined) {
      box.append(el("p", undefined, describeHold(hold.note, language)));
    }
  }
  return box;
}

export function createEnvironments(context: PartContext): EnvironmentsPart {
  const { F } = context;
  const element = el("section", "tracker-feature-block");
  element.dataset.testid = "feature-environments";
  const heading = el("h2", "tracker-feature-block-title", F.environments);
  heading.id = uid("environments-heading");
  element.setAttribute("aria-labelledby", heading.id);
  // P4: the "Could not load the kept conflicts" error state (listConflictDetails) goes here.
  const panelsBox = el("div", "tracker-feature-cards");
  const panels = new Map<string, Keyed>();
  const other = el("div", "tracker-feature-card");
  other.dataset.testid = "other-copies";
  let otherKey: string | undefined;
  element.append(heading, panelsBox);

  return {
    element,
    update(report, holds) {
      const names = (ids: readonly string[]): string[] => ids.map(context.repositoryName);
      syncKeyed(panelsBox, panels, report.status.environments, {
        id: (cell) => cell.environment,
        key: (cell) =>
          JSON.stringify([
            cell,
            holds.filter((hold) => hold.environment === cell.environment),
            names(cell.repositories.map(({ repositoryId }) => repositoryId)),
          ]),
        make: (cell) => ({ node: environmentPanel(context, cell, holds), key: "" }),
      });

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
      placeChildren(element, [heading, panelsBox, ...(outside.length > 0 ? [other] : [])]);
    },
  };
}
