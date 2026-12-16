// Branch name and PR title comparison for grouping (docs/04 §3). Plain string work only, no regex
// over whole names or titles, so hostile input stays linear.
import type { AppSettings, RepoEnvironmentBranch } from "../model.js";

export type KindBranchPrefixes = AppSettings["kindBranchPrefixes"];

export type NameSettings = Pick<AppSettings, "kindBranchPrefixes" | "copyBranchPattern">;

export type EnvironmentNameForm =
  | "suffix-dash"
  | "suffix-underscore"
  | "suffix-double-dash"
  | "suffix-slash"
  | "prefix-slash"
  | "copy-pattern";

/** A reading of a branch name as `baseName` made for one environment. */
export interface EnvironmentNameVariant {
  baseName: string;
  environment: string;
  form: EnvironmentNameForm;
}

export interface EnvironmentNameKey {
  /** The base name without kind prefixes, comparable with `branchNameKey`. */
  key: string;
  environment: string;
}

/** Character-bigram similarity from which two PR titles count as "very similar" (docs/04 §3). */
export const SIMILAR_TITLE_THRESHOLD = 0.85;

/** Shorter normalised titles ("fix", "update deps") say too little to group on. */
export const MIN_COMPARABLE_TITLE_LENGTH = 10;

const SUFFIXES: ReadonlyArray<[string, EnvironmentNameForm]> = [
  ["-", "suffix-dash"],
  ["_", "suffix-underscore"],
  ["--", "suffix-double-dash"],
  ["/", "suffix-slash"],
];

const compareText = (first: string, second: string): number =>
  first < second ? -1 : first > second ? 1 : 0;

/** Case-sensitive like branch names; the longest prefix wins, once, and never the whole name. */
export const stripKindPrefix = (name: string, prefixes: KindBranchPrefixes): string => {
  let longest = "";
  for (const prefix of [...prefixes.feature, ...prefixes.bug, ...prefixes.hotfix]) {
    if (prefix.length > longest.length && name.length > prefix.length && name.startsWith(prefix)) {
      longest = prefix;
    }
  }
  return name.slice(longest.length);
};

/** "Same name ignoring kind prefixes": `feature/wallet-limits` and `wallet-limits` share a key. */
export const branchNameKey = (name: string, prefixes: KindBranchPrefixes): string =>
  stripKindPrefix(name, prefixes);

/** Text before and after `{branch}`, with `{env}` filled in; undefined unless `{branch}` is there once. */
const copyPatternParts = (
  pattern: string,
  environment: string,
): { before: string; after: string } | undefined => {
  const filled = pattern.replaceAll("{env}", environment);
  const at = filled.indexOf("{branch}");
  if (at === -1 || filled.includes("{branch}", at + 1)) {
    return undefined;
  }
  return { before: filled.slice(0, at), after: filled.slice(at + "{branch}".length) };
};

/**
 * Every way `name` reads as another name plus an environment: `x-dev`, `x_dev`, `x--dev`, `x/dev`,
 * `dev/x` and the copy branch pattern. Environment names and their branch names both count,
 * matched case-sensitively like branch names. Sorted, without repeats.
 */
export const environmentNameVariants = (
  name: string,
  environments: readonly RepoEnvironmentBranch[],
  copyBranchPattern: string,
): EnvironmentNameVariant[] => {
  const found = new Map<string, EnvironmentNameVariant>();
  const add = (baseName: string, environment: string, form: EnvironmentNameForm) => {
    if (baseName.length > 0) {
      found.set(`${baseName}\u0000${environment}\u0000${form}`, { baseName, environment, form });
    }
  };
  for (const { environment, branch } of environments) {
    for (const token of new Set([environment, branch])) {
      for (const [separator, form] of SUFFIXES) {
        if (name.endsWith(`${separator}${token}`)) {
          add(name.slice(0, name.length - separator.length - token.length), environment, form);
        }
      }
      if (name.startsWith(`${token}/`)) {
        add(name.slice(token.length + 1), environment, "prefix-slash");
      }
      const parts = copyPatternParts(copyBranchPattern, token);
      if (
        parts !== undefined &&
        name.length > parts.before.length + parts.after.length &&
        name.startsWith(parts.before) &&
        name.endsWith(parts.after)
      ) {
        add(
          name.slice(parts.before.length, name.length - parts.after.length),
          environment,
          "copy-pattern",
        );
      }
    }
  }
  return [...found.values()].sort(
    (first, second) =>
      compareText(first.baseName, second.baseName) ||
      compareText(first.environment, second.environment) ||
      compareText(first.form, second.form),
  );
};

/**
 * "Same base name plus an environment" within a repo: `feature/x-dev` and `dev/feature/x` both give
 * `{ key: 'x', environment: 'dev' }`, to compare with another branch's `branchNameKey`.
 */
export const environmentNameKeys = (
  name: string,
  environments: readonly RepoEnvironmentBranch[],
  settings: NameSettings,
): EnvironmentNameKey[] => {
  const found = new Map<string, EnvironmentNameKey>();
  for (const candidate of new Set([name, stripKindPrefix(name, settings.kindBranchPrefixes)])) {
    for (const variant of environmentNameVariants(
      candidate,
      environments,
      settings.copyBranchPattern,
    )) {
      const key = branchNameKey(variant.baseName, settings.kindBranchPrefixes);
      found.set(`${key}\u0000${variant.environment}`, { key, environment: variant.environment });
    }
  }
  return [...found.values()].sort(
    (first, second) =>
      compareText(first.key, second.key) || compareText(first.environment, second.environment),
  );
};

const WRAPPING = new Set(["[", "]", "(", ")", "{", "}", ":", ",", ".", ";"]);
const LEADING_MARKERS = new Set(["wip", "draft"]);

const unwrap = (token: string): string => {
  let start = 0;
  let end = token.length;
  while (start < end && WRAPPING.has(token.charAt(start))) {
    start += 1;
  }
  while (end > start && WRAPPING.has(token.charAt(end - 1))) {
    end -= 1;
  }
  return token.slice(start, end);
};

const isDigit = (character: string): boolean => character >= "0" && character <= "9";
const isUpperLetter = (character: string): boolean => character >= "A" && character <= "Z";

// `ABC-123` or `#123`. Upper-case keys only, so `Covid-19` stays a word.
const isTicket = (token: string): boolean => {
  if (token.startsWith("#")) {
    return token.length > 1 && [...token.slice(1)].every(isDigit);
  }
  const dash = token.indexOf("-");
  if (dash < 1 || dash === token.length - 1 || !isUpperLetter(token.charAt(0))) {
    return false;
  }
  const key = token.slice(0, dash);
  const number = token.slice(dash + 1);
  return (
    [...key].every((character) => isUpperLetter(character) || isDigit(character)) &&
    [...number].every(isDigit)
  );
};

// One character at a time: a fixed-width test, so no backtracking whatever the title.
const LETTER_OR_NUMBER = /^[\p{L}\p{N}]$/u;

/**
 * Lower case, letters and numbers only, single spaces; without leading `[WIP]`/`Draft:` markers and
 * without ticket keys (`ABC-123`, `#123`) anywhere, so the comparison doesn't hinge on tickets.
 */
export const normaliseTitle = (title: string): string => {
  const tokens = title
    .normalize("NFKC")
    .split(/\s/u)
    .filter((token) => token.length > 0);
  let start = 0;
  while (start < tokens.length && LEADING_MARKERS.has(unwrap(tokens[start] ?? "").toLowerCase())) {
    start += 1;
  }
  const kept = tokens.slice(start).filter((token) => !isTicket(unwrap(token)));
  let normalised = "";
  let pendingSpace = false;
  for (const character of kept.join(" ").toLowerCase()) {
    if (LETTER_OR_NUMBER.test(character)) {
      if (pendingSpace && normalised.length > 0) {
        normalised += " ";
      }
      normalised += character;
      pendingSpace = false;
    } else {
      pendingSpace = true;
    }
  }
  return normalised;
};

const isTicketKey = (token: string): boolean => !token.startsWith("#") && isTicket(token);

/** The `ABC-123` keys in a title. `#123` is left out: it names a PR or issue of one repo only. */
export const titleTicketKeys = (title: string): ReadonlySet<string> =>
  new Set(
    title
      .normalize("NFKC")
      .split(/\s/u)
      .map((token) => unwrap(token))
      .filter((token) => isTicketKey(token)),
  );

/** Both titles carry ticket keys and share none: they are about different tickets. */
export const haveDifferentTickets = (
  first: ReadonlySet<string>,
  second: ReadonlySet<string>,
): boolean => first.size > 0 && second.size > 0 && ![...first].some((key) => second.has(key));

/** The normalised title, or null when it's too short to group on. */
export const comparableTitle = (title: string): string | null => {
  const normalised = normaliseTitle(title);
  return normalised.length >= MIN_COMPARABLE_TITLE_LENGTH ? normalised : null;
};

const bigrams = (text: string): Map<string, number> => {
  const characters = [...text];
  const counts = new Map<string, number>();
  for (let i = 0; i + 1 < characters.length; i += 1) {
    const pair = `${characters[i]}${characters[i + 1]}`;
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
};

/** Dice coefficient over character bigrams of two already normalised titles, from 0 to 1. */
export const titleSimilarity = (first: string, second: string): number => {
  if (first === second) {
    return 1;
  }
  const firstPairs = bigrams(first);
  const secondPairs = bigrams(second);
  let firstTotal = 0;
  let shared = 0;
  for (const [pair, count] of firstPairs) {
    firstTotal += count;
    shared += Math.min(count, secondPairs.get(pair) ?? 0);
  }
  let secondTotal = 0;
  for (const count of secondPairs.values()) {
    secondTotal += count;
  }
  return firstTotal + secondTotal === 0 ? 0 : (2 * shared) / (firstTotal + secondTotal);
};

/**
 * Raw titles: both long enough after normalising, at least `SIMILAR_TITLE_THRESHOLD` alike, and not
 * about different tickets.
 */
export const areTitlesSimilar = (first: string, second: string): boolean => {
  const firstComparable = comparableTitle(first);
  const secondComparable = comparableTitle(second);
  return (
    firstComparable !== null &&
    secondComparable !== null &&
    !haveDifferentTickets(titleTicketKeys(first), titleTicketKeys(second)) &&
    titleSimilarity(firstComparable, secondComparable) >= SIMILAR_TITLE_THRESHOLD
  );
};
