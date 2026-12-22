// A plan's contents (PT components/approvals/plan/plan-details.vue; catalog §4.10 PlanDetails),
// shared by the Approvals queue cards and the plan dialog: per-repo send or stack parts, warnings,
// what is left out, the steps (with their lease SHA in full), the accounts it runs as, the guard's
// refusals and teammate branches, expected conflicts and unknown protection. Read from the
// plan's step kinds and note roles only (lib/approvals/approval-display.ts). Branches, SHAs, logins
// and repo labels go in left to right; no innerHTML: every word comes from git and GitHub.
import type { ActionPlan } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import { icon, type TrackerIcon } from "./icons.js";
import {
  describeRefusals,
  listedSteps,
  planNotes,
  refusedGuards,
  sendPlanSummary,
  sendRouteLabel,
  shortSha,
  stackActionLabel,
  stackPlanSummary,
  stepKindLabel,
  teammateGuards,
} from "./lib/approvals/approval-display.js";

export type PlanDetailsOptions = {
  language: "ar" | "en";
  /** A repo id's label (the settings' repos), "all repos" for none. */
  repositoryLabel(repositoryId: string | undefined): string;
  /** The level of the block headings: one below the heading around (h4 in a card, h3 in a dialog). */
  headingLevel?: 3 | 4;
};

const tagged = <T extends HTMLElement>(node: T, testid: string): T => {
  node.dataset.testid = testid;
  return node;
};

/** PT's Alert: an icon, a title and its content. */
function alertBox(
  className: string,
  iconName: TrackerIcon,
  title: string,
  content: readonly Node[],
): HTMLElement {
  const box = el("div", `tracker-alert ${className}`);
  const text = el("div", "tracker-alert-body");
  text.append(el("strong", "tracker-alert-title", title), ...content);
  box.append(icon(iconName, 16, "tracker-alert-icon"), text);
  return box;
}

const items = (lines: readonly (string | Node)[], className?: string): HTMLUListElement => {
  const list = el("ul", className);
  for (const line of lines) {
    const li = el("li");
    if (typeof line === "string") li.textContent = line;
    else li.append(line);
    list.append(li);
  }
  return list;
};

/**
 * A plan's target (describePlanTarget) in the language's direction: in Arabic "F-0001 ← dev" and
 * "يستكمل action-1" read right to left. The message isolates each id itself, so only they stay
 * left to right.
 */
export function planTargetNode(target: string, language: "ar" | "en"): HTMLElement {
  const node = el("bdi", "tracker-mono");
  node.dir = language === "ar" ? "rtl" : "ltr";
  node.textContent = target;
  return node;
}

export function renderPlanDetails(plan: ActionPlan, options: PlanDetailsOptions): HTMLElement {
  const { language } = options;
  const T = MESSAGES.trackerApprovalsUi(language);
  const labelOf = (id: string | undefined): string => options.repositoryLabel(id);
  const heading = `h${options.headingLevel ?? 4}` as "h3" | "h4";
  const root = tagged(el("div", "tracker-plan-details"), "plan-details");
  const block = (title: string): HTMLElement => {
    const section = el("section", "tracker-plan-block");
    section.append(el(heading, "tracker-plan-heading", title));
    return section;
  };
  const badge = (text: string): HTMLElement =>
    el("span", "tracker-badge tracker-badge--secondary", text);

  const send = sendPlanSummary(plan);
  if (send !== null && send.parts.length > 0) {
    const section = block(T.perRepo);
    const list = tagged(el("ul", "tracker-plan-parts"), "plan-send-parts");
    for (const part of send.parts) {
      const li = tagged(el("li", "tracker-plan-part"), "plan-send-part");
      li.dataset.repositoryId = part.repositoryId;
      li.dataset.route = part.route;
      const top = el("div", "tracker-plan-part-top");
      top.append(
        ltr("tracker-plan-repo", labelOf(part.repositoryId)),
        badge(sendRouteLabel(part.route, language)),
      );
      if (part.head !== null) top.append(tagged(ltr("tracker-mono", part.head), "plan-send-head"));
      li.append(top);
      for (const reason of part.reasons) li.append(el("p", "tracker-plan-muted", reason));
      if (part.commits !== null) {
        li.append(tagged(el("p", "tracker-plan-small", part.commits), "plan-send-commits"));
      }
      list.append(li);
    }
    section.append(list);
    root.append(section);
  }

  const stack = stackPlanSummary(plan);
  if (stack !== null) {
    if (stack.retargetOnly) {
      root.append(
        tagged(
          alertBox("tracker-alert--info", "info", T.retargetOnlyTitle, [
            el("p", undefined, T.retargetOnlyText),
          ]),
          "plan-stack-retarget-only",
        ),
      );
    }
    if (stack.parts.length > 0) {
      const section = block(T.perRepo);
      const list = tagged(el("ul", "tracker-plan-parts"), "plan-stack-parts");
      for (const part of stack.parts) {
        const li = tagged(el("li", "tracker-plan-part"), "plan-stack-part");
        li.dataset.repositoryId = part.repositoryId;
        li.dataset.action = part.action;
        const top = el("div", "tracker-plan-part-top");
        top.append(
          ltr("tracker-plan-repo", labelOf(part.repositoryId)),
          badge(stackActionLabel(part.action, language)),
        );
        if (part.branch !== null) {
          top.append(tagged(ltr("tracker-mono", part.branch), "plan-stack-branch"));
        }
        li.append(top);
        // What each step does is said once, under Steps.
        for (const reason of part.reasons) li.append(el("p", "tracker-plan-muted", reason));
        list.append(li);
      }
      section.append(list);
      root.append(section);
    }
    for (const result of stack.allowedGuards) {
      root.append(
        tagged(
          el(
            "p",
            "tracker-plan-muted",
            T.guardAllowed(labelOf(result.repositoryId), result.branch),
          ),
          "plan-guard-allowed",
        ),
      );
    }
  }

  // Any kind's: a send's unrelated commits, a sync's merged PR, a moved environment branch.
  const notes = planNotes(plan);
  if (notes.warnings.length > 0) {
    root.append(
      tagged(
        alertBox("tracker-alert--warn", "triangle-alert", T.warningsTitle, [items(notes.warnings)]),
        "plan-send-warnings",
      ),
    );
  }
  if (notes.notSent.length > 0) {
    const section = block(send !== null ? T.notSent : T.leftOut);
    section.append(
      tagged(items(notes.notSent, "tracker-plan-list tracker-plan-muted"), "plan-not-sent"),
    );
    root.append(section);
  }

  const steps = block(T.steps);
  const ol = tagged(el("ol", "tracker-plan-steps"), "plan-steps");
  for (const step of listedSteps(plan)) {
    const li = el("li");
    li.append(el("span", "tracker-plan-step-kind", stepKindLabel(step.kind, language)));
    if (step.repositoryId !== undefined) {
      const repo = el("span", "tracker-plan-muted");
      repo.append(
        document.createTextNode(" · "),
        ltr("tracker-plan-repo-name", labelOf(step.repositoryId)),
      );
      li.append(repo);
    }
    if (step.branch !== undefined) {
      const branch = el("span");
      branch.append(document.createTextNode(" · "), ltr("tracker-mono", step.branch));
      li.append(branch);
    }
    if (step.fastForward === true) {
      li.append(tagged(badge(T.fastForward), "plan-fast-forward"));
    }
    li.append(el("span", "tracker-plan-step-detail", step.detail));
    if (step.leaseSha !== undefined) {
      const lease = el("span", "tracker-plan-lease");
      // In full: it is the exact SHA the push expects.
      const sha = tagged(el("code", "tracker-mono select-all"), "plan-lease-sha");
      sha.dir = "ltr";
      sha.textContent = step.leaseSha;
      lease.append(document.createTextNode(`${T.leaseOnly} `), sha);
      li.append(lease);
    }
    ol.append(li);
  }
  steps.append(ol);
  root.append(steps);

  if (plan.accounts.length > 0) {
    const section = block(T.runsAs);
    section.append(
      tagged(
        items(
          plan.accounts.map((account) =>
            T.account(
              labelOf(account.repositoryId),
              account.githubLogin,
              account.commitName,
              account.commitEmail,
            ),
          ),
          "tracker-plan-accounts",
        ),
        "plan-accounts",
      ),
    );
    root.append(section);
  }

  const refused = refusedGuards(plan);
  if (refused.length > 0) {
    root.append(
      tagged(
        alertBox("tracker-alert--bad", "ban", T.refusedTitle, [
          items(
            refused.map((result) =>
              T.refusedLine(
                labelOf(result.repositoryId),
                result.branch,
                describeRefusals(result, language),
              ),
            ),
          ),
        ]),
        "plan-refused",
      ),
    );
  }

  const teammates = teammateGuards(plan);
  if (teammates.length > 0) {
    const list = el("ul", "tracker-plan-teammates");
    for (const result of teammates) {
      const li = el("li");
      const where = el("span", "tracker-plan-strong");
      where.append(
        ltr("tracker-plan-repo-name", labelOf(result.repositoryId)),
        document.createTextNode(" "),
        ltr("tracker-mono", result.branch),
      );
      li.append(where);
      if (result.teammateAuthors.length > 0) {
        li.append(
          document.createTextNode(" "),
          el("span", undefined, T.byAuthors(result.teammateAuthors)),
        );
      }
      const details = el("ul", "tracker-plan-small");
      for (const commit of result.teammateCommits) {
        const line = el("li");
        line.append(
          ltr(
            "tracker-mono",
            `${shortSha(commit.sha, language)} ${commit.authorName} <${commit.authorEmail}>`,
          ),
        );
        details.append(line);
      }
      for (const pullRequest of result.teammatePullRequests) {
        details.append(
          el("li", undefined, T.teammatePullRequest(pullRequest.number, pullRequest.authorLogin)),
        );
      }
      li.append(details);
      list.append(li);
    }
    root.append(
      tagged(
        alertBox("tracker-alert--warn", "triangle-alert", T.teammateTitle, [
          list,
          el("p", undefined, T.teammateNote),
        ]),
        "plan-teammate-warning",
      ),
    );
  }

  if (plan.expectedConflicts.length > 0) {
    const lines = plan.expectedConflicts.map((conflict) => {
      const line = el("span");
      line.append(
        ltr("tracker-plan-repo-name", labelOf(conflict.repositoryId)),
        document.createTextNode(`: ${conflict.detail}`),
      );
      if (conflict.files.length > 0) {
        line.append(
          document.createTextNode(" "),
          ltr("tracker-mono tracker-plan-small", `(${conflict.files.join(", ")})`),
        );
      }
      return line;
    });
    root.append(
      tagged(
        alertBox("tracker-alert--warn", "triangle-alert", T.expectedConflictsTitle, [items(lines)]),
        "plan-conflicts",
      ),
    );
  }

  // Before a GitHub sync the default branch counted as protected; say so rather than guess.
  const unknown = plan.guard.filter((result) => !result.protectionKnown);
  if (unknown.length > 0) {
    root.append(
      tagged(
        el(
          "p",
          "tracker-plan-muted",
          T.protectionUnknown(unknown.map((result) => labelOf(result.repositoryId))),
        ),
        "plan-protection-unknown",
      ),
    );
  }
  return root;
}
