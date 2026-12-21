import type {
  PullRequestChecksState,
  PullRequestLink,
  PullRequestMergeMethodGuess,
  PullRequestReviewState,
} from "./model.js";

import type {
  GitHubCheckRun,
  GitHubCombinedStatus,
  GitHubPullRequestReview,
} from "./github-types.js";

// Neutral and skipped don't block a merge on GitHub either.
const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);
const FAILING_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
  "startup_failure",
]);

const checkRunState = (run: GitHubCheckRun): PullRequestChecksState => {
  if (run.status !== "completed" || run.conclusion === null) {
    return "pending";
  }
  if (FAILING_CONCLUSIONS.has(run.conclusion)) {
    return "failing";
  }
  // `stale` or a value GitHub adds later: it hasn't passed, and calling it failed would be a false alarm.
  return PASSING_CONCLUSIONS.has(run.conclusion) ? "passing" : "pending";
};

const commitStatusState = (state: string): PullRequestChecksState => {
  if (state === "failure" || state === "error") {
    return "failing";
  }
  return state === "success" ? "passing" : "pending";
};

/** A source the token can't read is left out: pass `[]` or undefined. */
export const rollUpChecks = (
  checkRuns: readonly GitHubCheckRun[],
  combinedStatus: GitHubCombinedStatus | undefined,
): PullRequestChecksState => {
  const statuses = combinedStatus?.statuses ?? [];
  const states = [
    ...checkRuns.map(checkRunState),
    ...statuses.map((status) => commitStatusState(status.state)),
    // GitHub says `pending` when a commit has no statuses at all, so it only counts with some. It
    // also covers statuses past the listed page.
    ...(combinedStatus !== undefined && statuses.length > 0
      ? [commitStatusState(combinedStatus.state)]
      : []),
  ];
  for (const state of ["failing", "pending", "passing"] as const) {
    if (states.includes(state)) {
      return state;
    }
  }
  return "none";
};

const submittedTime = (review: GitHubPullRequestReview): number => {
  const time = Date.parse(review.submittedAt ?? "");
  return Number.isNaN(time) ? 0 : time;
};

/** Deleted accounts have no identity to take a later verdict from, so they don't count. */
export const rollUpReviews = (
  reviews: readonly GitHubPullRequestReview[],
): PullRequestReviewState => {
  const verdicts = new Map<string, "CHANGES_REQUESTED" | "APPROVED">();
  // `toSorted` is stable, so reviews with the same time keep GitHub's chronological order.
  for (const review of reviews.toSorted((a, b) => submittedTime(a) - submittedTime(b))) {
    if (review.userLogin !== null) {
      const reviewer = review.userLogin.toLowerCase();
      const state = review.state.toUpperCase();
      if (state === "APPROVED" || state === "CHANGES_REQUESTED") {
        verdicts.set(reviewer, state);
      } else if (state === "DISMISSED") {
        verdicts.delete(reviewer);
      }
      // COMMENTED leaves the verdict alone; PENDING is a draft only its author can see.
    }
  }
  const values = [...verdicts.values()];
  if (values.includes("CHANGES_REQUESTED")) {
    return "changes-requested";
  }
  return values.includes("APPROVED") ? "approved" : "pending";
};

// GitHub doesn't autolink inside these, and PR templates often keep examples in comments. With the
// `m` flag `$` means a line end, so `(?![\s\S])` is the end of the text. A backtick fence's opening
// line can't hold another backtick: that's inline code. `(?!`)` stops backtracking through shorter
// runs of a long one, each of which would rescan the line.
const NOT_LINKED_TEXT =
  /^[ \t]*(?<fence>`{3,}(?!`)(?![^\n]*`)|~{3,})[^\n]*[\s\S]*?(?:^[ \t]*\k<fence>[`~]*[ \t]*$|(?![\s\S]))|`[^`\n]*`|<!--[\s\S]*?(?:-->|(?![\s\S]))/gmu;

// Far beyond any real PR URL; bounds what a hostile body can make the punctuation trim and match walk.
const URL_MAX_CHARACTERS = 2048;

// A URL is consumed whole, so nothing inside it can match as a shorter form.
const REFERENCE = new RegExp(
  [
    String.raw`(?<!\w)(?<url>https?://[^\s<>()\[\],|]{1,${URL_MAX_CHARACTERS}})`,
    String.raw`(?<![\w./#-])(?<owner>[a-z\d][a-z\d-]*)/(?<repo>[\w.-]+)#(?<qualified>[1-9]\d*)(?![\w-])`,
    // `(#12)` is how squash-merge titles link a PR, but `](#12)` is a Markdown link to an anchor.
    String.raw`(?<![\w/#&.\\-])(?<!\]\()#(?<local>[1-9]\d*)(?![\w-])`,
  ].join("|"),
  "giu",
);

const PULL_REQUEST_URL =
  /^https?:\/\/(?:www\.)?github\.com\/(?<owner>[a-z\d][a-z\d-]*)\/(?<repo>[\w.-]+)\/pull\/(?<number>[1-9]\d*)(?:[/?#]\S*)?$/iu;

const toLink = (owner: string, repo: string, digits: string): PullRequestLink | undefined => {
  const number = Number(digits);
  return Number.isSafeInteger(number) && repo !== "." && repo !== ".."
    ? { owner, repo, number }
    : undefined;
};

const TRAILING_PUNCTUATION = new Set(".,;:!?'\"*_~");

// A loop, not a regex: `[...]+$` retries from every position of a long run, which is quadratic.
const withoutTrailingPunctuation = (url: string): string => {
  let end = url.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(url.charAt(end - 1))) {
    end -= 1;
  }
  return url.slice(0, end);
};

const linkFromUrl = (url: string): PullRequestLink | undefined => {
  const groups = PULL_REQUEST_URL.exec(withoutTrailingPunctuation(url))?.groups;
  return groups === undefined
    ? undefined
    : toLink(groups.owner ?? "", groups.repo ?? "", groups.number ?? "");
};

const linksInText = (text: string, own: { owner: string; repo: string }): PullRequestLink[] =>
  [...text.replace(NOT_LINKED_TEXT, " ").matchAll(REFERENCE)].flatMap((match) => {
    const { url, owner, repo, qualified, local } = match.groups ?? {};
    if (url !== undefined) {
      return linkFromUrl(url) ?? [];
    }
    if (qualified !== undefined) {
      return toLink(owner ?? "", repo ?? "", qualified) ?? [];
    }
    return toLink(own.owner, own.repo, local ?? "") ?? [];
  });

const linkKey = ({ owner, repo, number }: PullRequestLink): string =>
  `${owner}/${repo}#${number}`.toLowerCase();

/** Other PRs named in `texts`, in order of appearance. `#123` resolves against `own`, the PR being read. */
export const extractPullRequestLinks = (
  texts: ReadonlyArray<string | null>,
  own: PullRequestLink,
): PullRequestLink[] => {
  const links = new Map<string, PullRequestLink>();
  for (const text of texts) {
    for (const link of linksInText(text ?? "", own)) {
      const key = linkKey(link);
      if (key !== linkKey(own) && !links.has(key)) {
        links.set(key, link);
      }
    }
  }
  return [...links.values()];
};

/** Two parents mean a merge commit. A squash or rebase leaves a single-parent commit. */
export const guessMergeMethod = (
  parentCount: number | undefined,
): PullRequestMergeMethodGuess | null => {
  if (parentCount === undefined) {
    return null;
  }
  return parentCount === 2 ? "merge" : "squash-or-rebase";
};
