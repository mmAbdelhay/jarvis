// The feature page's members (PT components/feature/members/feature-members.vue,
// member-pull-request.vue, member-evidence.vue; catalog §4.5.4, §4.5.11): Link a branch with its
// inline form, one card per repo in the feature's repo order, each member's role, source, head,
// PRs (the URL as selectable text: there is no safe way to open links), evidence, and Unlink
// after a confirmation. Cards and rows are keyed, so a reload keeps unchanged nodes and focus.
import type { FeatureDetail, FeatureDetailMember, PullRequest } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import { createLinkForm, type LinkFormPart, type UnassignedState } from "./feature-link-form.js";
import {
  badge,
  button,
  countedSection,
  errorLine,
  type Keyed,
  type PartContext,
  placeChildren,
  setButton,
  setLine,
  sha,
  syncKeyed,
  time,
  uid,
  unlinkKey,
} from "./feature-parts.js";
import { confidenceLabel, evidenceKindLabel } from "./lib/feature/evidence-display.js";
import {
  describeRole,
  evidenceOf,
  groupMembersByRepository,
  pullRequestFlags,
  pullRequestStateLabel,
  pullRequestsOf,
  sourceLabel,
} from "./lib/feature/member-display.js";

export type MembersPart = {
  readonly element: HTMLElement;
  update(detail: FeatureDetail, environmentNames: readonly string[]): void;
};

export function createMembers(context: PartContext, unassigned: UnassignedState): MembersPart {
  const { F, corrections, language } = context;
  const element = el("section", "tracker-feature-block");
  element.dataset.testid = "feature-members";
  const heading = el("h2", "tracker-feature-block-title", F.members);
  heading.id = uid("members-heading");
  heading.tabIndex = -1;
  element.setAttribute("aria-labelledby", heading.id);
  const linkButton = button(F.linkBranch, {
    icon: "link",
    k: "link-branch-open",
    testid: "link-branch-open",
  });
  linkButton.addEventListener("click", () => openLink());
  const top = el("div", "tracker-feature-block-top");
  const formSlot = el("div", "tracker-feature-form-slot");
  const empty = el("p", "tracker-feature-muted");
  empty.dataset.testid = "members-empty";
  const groupsBox = el("div", "tracker-feature-cards");
  element.append(top, formSlot, groupsBox);

  const groups = new Map<string, Keyed>();
  let detail: FeatureDetail | undefined;
  let names: readonly string[] = [];
  let linking: LinkFormPart | undefined;
  let shownId: string | undefined;

  function openLink(): void {
    if (detail === undefined) return;
    linking = createLinkForm(context, unassigned, {
      linked: () => closeLink(),
      cancel: () => closeLink(),
    });
    formSlot.replaceChildren(linking.element);
    draw();
    linking.opened();
  }

  function closeLink(): void {
    linking = undefined;
    formSlot.replaceChildren();
    draw();
    linkButton.focus();
  }

  async function askUnlink(member: FeatureDetailMember): Promise<void> {
    if (detail === undefined) return;
    const key = unlinkKey(member);
    corrections.clearError(key);
    draw();
    const repository = context.repositoryName(member.repositoryId);
    const yes = await context.confirm({
      title: F.unlinkTitle(member.branchName),
      body: [
        F.unlinkBody(member.branchName, repository, detail.id),
        // A deleted branch isn't listed on Unassigned.
        ...(member.deletedAt === null ? [F.unlinkUnassigned] : []),
        F.unlinkGitHub,
      ],
      confirm: F.unlink,
    });
    if (!yes) return;
    const unlinked = await corrections.unlink(member);
    // A failure reads out where it shows; a success (or a row a reload removed) goes to the heading.
    const error = unlinked
      ? null
      : groupsBox.querySelector<HTMLElement>(
          `[data-testid="member"][data-unlink-key="${CSS.escape(key)}"] [data-testid="member-unlink-error"]`,
        );
    if (error?.isConnected && (error.textContent ?? "").trim() !== "") {
      error.focus();
    } else {
      heading.focus();
    }
  }

  function pullRequestItem(pullRequest: PullRequest): HTMLElement {
    const item = el("li", "tracker-feature-pr");
    item.dataset.testid = "member-pull-request";
    const line = el("p", "tracker-feature-line");
    line.append(
      ltr(
        "tracker-feature-mono",
        MESSAGES.trackerStatusUi(language).pullRequestNumber(pullRequest.number),
      ),
      badge(pullRequestStateLabel(pullRequest.state, language), "secondary"),
      el("span", undefined, pullRequest.title),
    );
    const into = el("span", "tracker-feature-muted");
    into.append(
      document.createTextNode(`${F.into} `),
      ltr("tracker-feature-mono", pullRequest.baseRef),
    );
    const head = el("span", "tracker-feature-muted");
    head.append(document.createTextNode(`${F.head} `), sha(pullRequest.headSha));
    line.append(into, head);
    for (const flag of pullRequestFlags(pullRequest, language)) {
      line.append(badge(flag, "outline", "pull-request-flag"));
    }
    // Text only: the app has no safe way to open links yet.
    const url = ltr("tracker-feature-url", pullRequest.url);
    url.dataset.testid = "pull-request-url";
    item.append(line, url);
    return item;
  }

  function evidenceSection(member: FeatureDetailMember, shown: FeatureDetail): HTMLElement {
    const evidence = evidenceOf(member, shown.evidence);
    return countedSection(context, {
      panelKey: `evidence:${member.repositoryId}:${member.branchName}`,
      title: F.whyHere,
      count: evidence.length,
      level: 4,
      fill: () => {
        const list = el("ul", "tracker-feature-evidence");
        for (const each of evidence) {
          const item = el("li");
          item.dataset.testid = "evidence";
          const line = el("p", "tracker-feature-line");
          line.append(
            el("strong", undefined, evidenceKindLabel(each.kind, language)),
            el("span", "tracker-feature-muted", confidenceLabel(each.confidence, language)),
            el("span", "tracker-feature-muted", sourceLabel(each.source, language)),
            time(each.createdAt, context),
          );
          item.append(line, el("p", "tracker-feature-detail", each.detail));
          list.append(item);
        }
        return list;
      },
    });
  }

  function memberRow(member: FeatureDetailMember, shown: FeatureDetail): Keyed {
    const key = unlinkKey(member);
    const item = el("li", "tracker-feature-member");
    item.dataset.testid = "member";
    item.dataset.branch = member.branchName;
    item.dataset.unlinkKey = key;
    const top = el("div", "tracker-feature-member-top");
    const line = el("p", "tracker-feature-line");
    const branch = ltr("tracker-feature-branch", member.branchName);
    branch.dataset.testid = "member-branch";
    const role = el("span", "tracker-feature-muted", describeRole(member, language));
    role.dataset.testid = "member-role";
    line.append(
      branch,
      role,
      badge(sourceLabel(member.source, language), "outline", "member-source"),
    );
    if (member.deletedAt !== null) line.append(badge(F.deleted, "secondary", "member-deleted"));
    if (member.headSha !== null) {
      const head = sha(member.headSha);
      head.dataset.testid = "member-head";
      line.append(head);
    }
    const unlink = button(F.unlink, {
      className: "tracker-btn--ghost",
      icon: "unlink",
      k: `unlink:${member.branchName}`,
      testid: "member-unlink",
    });
    unlink.setAttribute("aria-label", F.unlinkLabel(member.branchName));
    unlink.addEventListener("click", () => void askUnlink(member));
    top.append(line, unlink);
    // Always present so screen readers announce the error appearing.
    const error = errorLine("member-unlink-error");
    item.append(top, error);
    const pullRequests = pullRequestsOf(member, shown.pullRequests);
    if (pullRequests.length > 0) {
      const list = el("ul", "tracker-feature-prs");
      list.setAttribute("aria-label", F.pullRequests);
      list.append(...pullRequests.map(pullRequestItem));
      item.append(list);
    } else {
      item.append(el("p", "tracker-feature-muted tracker-feature-indent", F.noPullRequests));
    }
    const evidence = el("div", "tracker-feature-indent");
    evidence.append(evidenceSection(member, shown));
    item.append(evidence);
    return {
      node: item,
      key: memberKey(member, shown),
      update() {
        setButton(
          unlink,
          corrections.isPending(key) ? F.unlinking : F.unlink,
          corrections.isBusy(),
        );
        setLine(error, corrections.errorFor(key)?.message ?? "");
      },
    };
  }

  const memberKey = (member: FeatureDetailMember, shown: FeatureDetail): string =>
    JSON.stringify([
      member,
      pullRequestsOf(member, shown.pullRequests),
      evidenceOf(member, shown.evidence),
      context.repositoryName(member.repositoryId),
    ]);

  const groupKey = (repositoryId: string): string =>
    JSON.stringify([repositoryId, context.repositoryName(repositoryId)]);

  /** A repo's card; its rows follow the latest detail on each update. */
  function groupCard(repositoryId: string): Keyed {
    const card = el("div", "tracker-feature-card");
    card.dataset.testid = "member-group";
    card.dataset.repositoryId = repositoryId;
    const title = el("h3", "tracker-feature-card-title");
    title.append(ltr("tracker-feature-repo", context.repositoryName(repositoryId)));
    const none = el("p", "tracker-feature-muted", F.noBranchHere);
    const list = el("ul", "tracker-feature-members");
    const rows = new Map<string, Keyed>();
    return {
      node: card,
      key: groupKey(repositoryId),
      update() {
        const shown = detail;
        if (shown === undefined) return;
        const members = currentGroups.get(repositoryId) ?? [];
        placeChildren(card, [title, members.length === 0 ? none : list]);
        syncKeyed(list, rows, members, {
          id: (member) => member.branchName,
          key: (member) => memberKey(member, shown),
          make: (member) => memberRow(member, shown),
        });
      },
    };
  }

  function draw(): void {
    const shown = detail;
    if (shown === undefined) return;
    // Core links nothing into an archived feature.
    const canLink = shown.state !== "archived";
    if (!canLink && linking !== undefined) {
      linking = undefined;
      formSlot.replaceChildren();
    }
    setButton(linkButton, F.linkBranch, corrections.isBusy());
    placeChildren(top, [heading, ...(canLink && linking === undefined ? [linkButton] : [])]);
    // Archive is offered only on a feature not archived yet.
    setLine(empty, canLink ? F.membersEmpty : F.membersEmptyArchived);
    syncKeyed(groupsBox, groups, [...currentGroups.keys()], {
      id: (repositoryId) => repositoryId,
      key: groupKey,
      make: groupCard,
      after: shown.members.length === 0 ? [empty] : [],
    });
    linking?.update(shown, names);
  }

  let currentGroups = new Map<string, FeatureDetailMember[]>();

  return {
    element,
    update(next, environmentNames) {
      // A reload can show another feature under the same address; its link picks don't carry over.
      if (shownId !== undefined && next.id !== shownId && linking !== undefined) {
        linking = undefined;
        formSlot.replaceChildren();
      }
      shownId = next.id;
      detail = next;
      names = environmentNames;
      currentGroups = new Map(
        groupMembersByRepository(next.members, next.repositoryIds).map((group) => [
          group.repositoryId,
          group.members,
        ]),
      );
      draw();
    },
  };
}
