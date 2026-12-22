// Kind guessing for a new feature (docs/04 §3a), on plain data.
import type { AppSettings, FeatureKind } from "../model.js";

export type KindSettings = Pick<AppSettings, "kindLabelMap" | "kindBranchPrefixes">;

export type KindRule = "label" | "branch-prefix" | "base-heuristic" | "default";

export interface KindGuessInput {
  /** The feature's main branch. */
  branchName: string;
  /** Labels on the main branch's PR; empty without one. */
  labels: readonly string[];
  /** The main PR's base branch; null without a PR. */
  pullRequestBase: string | null;
  /** `TrackedBranch.forkedFrom`: the environment branch it forked from, or null. */
  forkedFrom: string | null;
  /** Commits in its change set; null when it has none to read. */
  commitCount: number | null;
  /** The repo's branch for its last environment (usually `master`); null when unknown. */
  productionBranch: string | null;
}

export interface KindGuess {
  kind: FeatureKind;
  /** Set only by the base heuristic, which is worth a second look (`Feature.kindGuessed`). */
  guessed: boolean;
  rule: KindRule;
  /** Plain text naming what decided it, e.g. `label "bug"`. */
  detail: string;
}

/** "Few commits" for the base heuristic: a hotfix is a small change straight off production. */
export const FEW_COMMITS_FOR_HOTFIX = 3;

// When labels disagree the most urgent kind wins, so a hotfix is never filed as a feature.
const KIND_PRIORITY: readonly FeatureKind[] = ["hotfix", "bug", "feature"];

// Trimmed and case-insensitive, like the settings store keys labels. A Map, so `constructor` or
// `__proto__` never read a kind off the object prototype.
const labelKinds = (labelMap: Record<string, FeatureKind>): Map<string, FeatureKind> =>
  new Map(Object.entries(labelMap).map(([label, kind]) => [label.trim().toLowerCase(), kind]));

const byLabel = (
  labels: readonly string[],
  labelMap: Record<string, FeatureKind>,
): KindGuess | undefined => {
  const kinds = labelKinds(labelMap);
  let best: { kind: FeatureKind; label: string } | undefined;
  for (const rawLabel of labels) {
    const label = rawLabel.trim();
    const kind = kinds.get(label.toLowerCase());
    if (
      kind !== undefined &&
      (best === undefined || KIND_PRIORITY.indexOf(kind) < KIND_PRIORITY.indexOf(best.kind))
    ) {
      best = { kind, label };
    }
  }
  return (
    best && { kind: best.kind, guessed: false, rule: "label", detail: `label "${best.label}"` }
  );
};

// Case-sensitive like branch names; the longest prefix wins and a bare prefix isn't a name.
const byPrefix = (
  branchName: string,
  prefixes: KindSettings["kindBranchPrefixes"],
): KindGuess | undefined => {
  let best: { kind: FeatureKind; prefix: string } | undefined;
  for (const kind of KIND_PRIORITY) {
    for (const prefix of prefixes[kind]) {
      if (
        branchName.length > prefix.length &&
        branchName.startsWith(prefix) &&
        (best === undefined || prefix.length > best.prefix.length)
      ) {
        best = { kind, prefix };
      }
    }
  }
  return (
    best && {
      kind: best.kind,
      guessed: false,
      rule: "branch-prefix",
      detail: `prefix "${best.prefix}"`,
    }
  );
};

const byBase = (input: KindGuessInput): KindGuess | undefined => {
  const { productionBranch, forkedFrom, pullRequestBase, commitCount } = input;
  if (
    productionBranch === null ||
    forkedFrom !== productionBranch ||
    pullRequestBase !== productionBranch ||
    commitCount === null ||
    commitCount < 1 ||
    commitCount > FEW_COMMITS_FOR_HOTFIX
  ) {
    return undefined;
  }
  return {
    kind: "hotfix",
    guessed: true,
    rule: "base-heuristic",
    detail: `forked from ${productionBranch}, PR to ${productionBranch}, ${commitCount} commit${commitCount === 1 ? "" : "s"}`,
  };
};

/** The first matching rule: PR labels, branch prefix, base heuristic, else `feature`. */
export const guessKind = (input: KindGuessInput, settings: KindSettings): KindGuess =>
  byLabel(input.labels, settings.kindLabelMap) ??
  byPrefix(input.branchName, settings.kindBranchPrefixes) ??
  byBase(input) ?? { kind: "feature", guessed: false, rule: "default", detail: "no rule matched" };
