// PT lib/compare/compare-display.ts. The address reading and the pick defaults are PT's as they
// were; the words moved to MESSAGES (trackerCompareUi), so every function that returns text takes
// the language last. Jarvis keeps the query in the screen rather than in an address (the
// Tracker route has no URL), so readCompareQuery/toCompareQuery are kept for PT parity only.
import type {
  EnvironmentComparisonFilter,
  EnvironmentComparisonSide,
  FeatureKind,
  TrackerError,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

const FEATURE_KINDS: readonly FeatureKind[] = ["feature", "bug", "hotfix"];

/** What the compare screen keeps: PT's `?a=uat&b=master&kind=hotfix&repo=acme/backend&text=login`. */
export interface CompareQuery {
  a: string | null;
  b: string | null;
  kind: FeatureKind | null;
  /** `owner/name`, as the service's repo filter reads it. */
  repo: string | null;
  text: string | null;
}

export interface EnvironmentPicks {
  a: string | null;
  b: string | null;
}

export type ComparisonSection = "inANotB" | "inBNotA" | "heldOrNotTargeted" | "unknown";

export const COMPARISON_SECTIONS: readonly ComparisonSection[] = [
  "inANotB",
  "inBNotA",
  "heldOrNotTargeted",
  "unknown",
];

const queryText = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

const isFeatureKind = (value: string | null): value is FeatureKind =>
  FEATURE_KINDS.includes(value as FeatureKind);

/** Reads the address; an unknown kind is dropped rather than sent. */
export const readCompareQuery = (query: Record<string, unknown>): CompareQuery => {
  const kind = queryText(query.kind);
  return {
    a: queryText(query.a),
    b: queryText(query.b),
    kind: isFeatureKind(kind) ? kind : null,
    repo: queryText(query.repo),
    text: queryText(query.text),
  };
};

/** The address for `query`, without the empty parts. */
export const toCompareQuery = (query: CompareQuery): Record<string, string> =>
  Object.fromEntries(
    Object.entries(query).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "",
    ),
  );

export const toComparisonFilter = (query: CompareQuery): EnvironmentComparisonFilter => ({
  ...(query.kind === null ? {} : { kind: query.kind }),
  ...(query.repo === null ? {} : { repo: query.repo }),
  ...(query.text === null || query.text.trim() === "" ? {} : { text: query.text.trim() }),
});

/** The last promotion step, e.g. uat → master; null with fewer than two environments. */
export const defaultPicks = (names: readonly string[]): { a: string; b: string } | null => {
  const a = names.at(-2);
  const b = names.at(-1);
  return a === undefined || b === undefined ? null : { a, b };
};

/** The environment one `step` from `name` in promotion order, else one step the other way. */
const neighbour = (names: readonly string[], name: string, step: 1 | -1): string | null => {
  const index = names.indexOf(name);
  return names[index + step] ?? names[index - step] ?? null;
};

/**
 * The address's picks, with the defaults for what it leaves out: with neither, the last promotion
 * step; with only B, the environment just before it (else just after); with only A, the one just
 * after it (else just before). A pick the environments don't know gets the last step's other side,
 * and two equal picks from the address stay, for the screen to refuse.
 */
export const resolvePicks = (
  names: readonly string[],
  a: string | null,
  b: string | null,
): EnvironmentPicks => {
  const fallback = defaultPicks(names);
  if (a !== null && b !== null) {
    return { a, b };
  }
  if (a === null && b === null) {
    return { a: fallback?.a ?? null, b: fallback?.b ?? null };
  }
  if (b !== null) {
    return { a: names.includes(b) ? neighbour(names, b, -1) : (fallback?.a ?? null), b };
  }
  return { a, b: a !== null && names.includes(a) ? neighbour(names, a, 1) : (fallback?.b ?? null) };
};

export const sectionTitle = (
  section: ComparisonSection,
  a: string,
  b: string,
  language: Language,
): string => MESSAGES.trackerCompareUi(language).sectionTitle(section, a, b);

export const sectionEmptyLine = (
  section: ComparisonSection,
  a: string,
  b: string,
  language: Language,
): string => MESSAGES.trackerCompareUi(language).sectionEmpty(section, a, b);

/** The screen's one-line purpose. */
export const promotionHint = (a: string, b: string, language: Language): string =>
  MESSAGES.trackerCompareUi(language).hint(a, b);

/** Which environment set a feature aside, in words. */
export const describeSide = (
  side: EnvironmentComparisonSide,
  a: string,
  b: string,
  language: Language,
): string => {
  switch (side) {
    case "a":
      return a;
    case "b":
      return b;
    case "both":
      return MESSAGES.trackerCompareUi(language).bothSides(a, b);
  }
};

/** Plain words for a failed comparison; null when the error's own title fits. */
export const describeComparisonError = (error: TrackerError, language: Language): string | null => {
  if (error.kind !== "not-found") {
    return null;
  }
  const C = MESSAGES.trackerCompareUi(language);
  if (error.entity === "environment") {
    return C.environmentGone(error.id);
  }
  if (error.entity === "repository") {
    return C.repoGone(error.id);
  }
  return null;
};
