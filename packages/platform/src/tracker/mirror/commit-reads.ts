import { devNull } from "node:os";

import { GitError, runGit, runGitPipeline } from "../git/run.js";
import type { RunGitOptions } from "../git/run.js";

/** A read over stored objects; only a broken or very large mirror comes near this. */
export const COMMIT_READ_TIMEOUT_MILLISECONDS = 2 * 60 * 1000;

/** Diffs every commit in the batch, so it grows with the size of the changes. */
export const PATCH_ID_TIMEOUT_MILLISECONDS = 10 * 60 * 1000;

/**
 * Room for about 12 million commits' SHAs: a full history walk is 41 bytes a commit. Stays under
 * V8's string limit (`0x1fffffe8` characters); output past that can't become a string at all.
 */
export const HISTORY_MAX_OUTPUT_BYTES = 500 * 1024 * 1024;

/** Commits per `readCommits` read: a few processes for a long range, and little to read again. */
const COMMIT_BATCH_SIZE = 2000;

/** Merges per re-merge run, so a timeout costs at most this many answers. */
const MERGE_RESOLUTION_BATCH_SIZE = 200;

/** A first-parent stop commit is usually near the tip; the pages double if it isn't. */
const FIRST_PARENT_FIRST_PAGE_COMMITS = 1024;

/** Keeps a field short in the read that leaves out a message too large to hold. */
const OVERSIZED_COMMIT_FIELD_COLUMNS = 1000;

/** `missing-commit`: a revision the mirror doesn't have, or that isn't a commit. */
export type CommitReadErrorKind = "missing-commit" | "timeout" | "failed";

/** A failed read, sorted into the cases callers treat differently. */
export class CommitReadError extends Error {
  constructor(
    readonly kind: CommitReadErrorKind,
    readonly gitError: GitError,
    message: string,
  ) {
    super(message, { cause: gitError });
    this.name = "CommitReadError";
  }
}

/** A value refused before it reached git. */
export class InvalidRevisionError extends Error {
  constructor(readonly value: string) {
    super(`Not a full commit SHA or a known ref: ${JSON.stringify(value)}`);
    this.name = "InvalidRevisionError";
  }
}

const MISSING_COMMIT =
  /^fatal: (?:bad object|bad revision|Not a valid (?:commit|object) name|Invalid revision range)/mu;

/** Turns a failed read into a `CommitReadError`. Pure: reads only the error. */
export const classifyCommitReadError = (error: GitError): CommitReadError => {
  if (error.timedOut) {
    return new CommitReadError("timeout", error, error.message);
  }
  if (error.exitCode === 128 && MISSING_COMMIT.test(error.stderr)) {
    return new CommitReadError("missing-commit", error, error.message);
  }
  return new CommitReadError("failed", error, error.message);
};

const toReadError = (error: unknown): unknown =>
  error instanceof GitError ? classifyCommitReadError(error) : error;

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const BRANCH_REF_PREFIX = "refs/heads/";
const PULL_REQUEST_HEAD_REF = /^refs\/pull\/[0-9]+\/head$/u;

// The parts of `git check-ref-format` that could turn a ref into a revision expression.
const UNSAFE_REF_NAME = /[\p{Cc} ~^:?*[\\]|\.\.|@\{|\/\/|\/\.|\.lock(?:\/|$)|[/.]$/u;

const isBranchRef = (value: string) =>
  value.startsWith(BRANCH_REF_PREFIX) &&
  value.length > BRANCH_REF_PREFIX.length &&
  !UNSAFE_REF_NAME.test(value);

export const validatedSha = (value: string): string => {
  if (!FULL_SHA.test(value)) {
    throw new InvalidRevisionError(value);
  }
  return value;
};

// Every accepted form starts with a hex digit or `refs/`, so none can be read as an option.
export const validatedRevision = (value: string): string => {
  if (!FULL_SHA.test(value) && !isBranchRef(value) && !PULL_REQUEST_HEAD_REF.test(value)) {
    throw new InvalidRevisionError(value);
  }
  return value;
};

const asCommit = (revision: string) => `${revision}^{commit}`;

const uniqueShas = (shas: readonly string[]) => [...new Set(shas.map(validatedSha))];

const lines = (output: string) => output.split("\n").filter((line) => line !== "");

const stdinOf = (shas: readonly string[]) => `${shas.join("\n")}\n`;

/**
 * Jarvis: every read here is timed, so each takes the host OS from the entry point: `runGit` stops
 * a timed-out read by process group off `win32`.
 */
export interface CommitReadOptions {
  platform?: NodeJS.Platform | undefined;
}

/** Replaces a read's usual time limit. */
export interface CommitReadLimit extends CommitReadOptions {
  timeoutMilliseconds?: number;
}

/** Jarvis: `{ platform }` for a timed `runGit`, or nothing when none was given. */
export const platformOf = ({ platform }: CommitReadOptions) =>
  platform === undefined ? {} : { platform };

const limitOf = ({ timeoutMilliseconds, ...options }: CommitReadLimit) => ({
  ...(timeoutMilliseconds === undefined ? {} : { timeoutMilliseconds }),
  ...platformOf(options),
});

const gitDirectory = (path: string) => `--git-dir=${path}`;

// `--git-dir=` in one argument so a path starting with `-` can't be read as an option.
const readGit = async (
  path: string,
  args: readonly string[],
  options: RunGitOptions = {},
): Promise<string> => {
  try {
    return await runGit([gitDirectory(path), ...args], {
      timeoutMilliseconds: COMMIT_READ_TIMEOUT_MILLISECONDS,
      ...options,
    });
  } catch (error) {
    throw toReadError(error);
  }
};

// Each has a setting that could change what the diff looks like, and so its patch-id.
// `--full-index`: patch-id hashes a binary file's index line, abbreviated by the mirror's size.
// `--no-renames`: rename detection depends on similarity, and shows a rename as a different patch.
const STABLE_DIFF_OPTIONS = [
  "--full-index",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-relative",
  "--inter-hunk-context=0",
  "--diff-algorithm=myers",
  "--indent-heuristic",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "--submodule=short",
  "--ignore-submodules=none",
];

// Apart from the rest: `--unified` turns on patch output, which `--raw` must not get.
const STABLE_PATCH_OPTIONS = ["--patch", "--unified=3", ...STABLE_DIFF_OPTIONS];

// Settings with no option to override them. core.attributesFile stops git reading
// ~/.config/git/attributes, which it otherwise does even with no global config. A bare mirror reads
// `.gitattributes` from a tree only if attr.tree names one, so this names one that can't exist;
// git ignores attr.tree when it doesn't resolve. core.bigFileThreshold is git's own default: past
// it a file diffs as binary. --verbatim keeps whitespace, so diff.suppressBlankEmpty would change
// the id. The remerge values fix the conflict text and its labels.
const CONFIG_OVERRIDES = [
  ...["-c", `core.attributesFile=${devNull}`],
  ...["-c", "attr.tree=refs/none/none"],
  ...["-c", "core.bigFileThreshold=512m"],
  ...["-c", "core.quotePath=true"],
  ...["-c", "core.abbrev=40"],
  ...["-c", "diff.suppressBlankEmpty=false"],
  ...["-c", "merge.conflictStyle=merge"],
  ...["-c", "merge.renames=true"],
  ...["-c", "merge.directoryRenames=conflict"],
  ...["-c", "merge.renormalize=false"],
];

// Not --stable: that ignores whitespace, so `    z()` and `z()` would count as the same change.
const PATCH_ID_ARGS = ["patch-id", "--verbatim"];

const computePatchIdOutput = async (
  path: string,
  diffArgs: readonly string[],
  options: RunGitOptions = {},
): Promise<string> => {
  try {
    return await runGitPipeline(
      [gitDirectory(path), ...CONFIG_OVERRIDES, ...diffArgs],
      [gitDirectory(path), ...CONFIG_OVERRIDES, ...PATCH_ID_ARGS],
      { timeoutMilliseconds: PATCH_ID_TIMEOUT_MILLISECONDS, ...options },
    );
  } catch (error) {
    throw toReadError(error);
  }
};

/** The first field of `patch-id`'s only line, for input that holds one diff and no commit id. */
const singlePatchId = (output: string): string | undefined =>
  output === "" ? undefined : output.split(" ", 1)[0];

// Which of these are commits here. One process; `missing` covers absent objects and other types.
const partitionCommits = async (
  path: string,
  shas: readonly string[],
  options: CommitReadOptions,
): Promise<{ present: string[]; missing: string[] }> => {
  const output = await readGit(
    path,
    ["cat-file", "--buffer", "--batch-check=%(objectname) %(objecttype)"],
    { input: stdinOf(shas), ...platformOf(options) },
  );
  const present = new Set(
    lines(output).flatMap((line) => {
      const [sha, type] = line.split(" ");
      return type === "commit" && sha !== undefined ? [sha] : [];
    }),
  );
  return {
    present: shas.filter((sha) => present.has(sha)),
    missing: shas.filter((sha) => !present.has(sha)),
  };
};

export interface CommitRecord {
  sha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  /** ISO 8601 in UTC. Undefined when the commit's date can't be read. */
  authoredAt: string | undefined;
  /** ISO 8601 in UTC. Undefined when the commit's date can't be read. */
  committedAt: string | undefined;
  subject: string;
  /**
   * From whole `(cherry picked from commit <full sha>)` lines of the final paragraph, not counting
   * paragraphs after it of only `#` lines or only `Key: value` trailers. Once each, in message
   * order.
   */
  cherryPickedFrom: string[];
  /**
   * True when the message was too large to read: `cherryPickedFrom` is empty without having been
   * looked for, and the subject and author fields may be cut short, or empty if git couldn't cut
   * them.
   */
  messageOmitted: boolean;
}

export interface ReadCommitsResult {
  /** In the order asked for. */
  commits: Map<string, CommitRecord>;
  /** Asked for, but not in the mirror or not a commit. */
  missing: string[];
}

// NUL can't appear in git's output of any of these: it stops at a NUL in the stored message.
const COMMIT_FIELDS = ["%H", "%P", "%an", "%ae", "%aI", "%cI", "%s", "%B"];
const COMMIT_FORMAT = `${COMMIT_FIELDS.join("%x00")}%x00`;

// Same fields, with the message empty and anything that could hold it cut to a width.
const cutField = (field: string) => `%<(${OVERSIZED_COMMIT_FIELD_COLUMNS},trunc)${field}`;
const COMMIT_FORMAT_WITHOUT_MESSAGE = `${["%H", "%P", cutField("%an"), cutField("%ae"), "%aI", "%cI", cutField("%s"), ""].join("%x00")}%x00`;

// Git can't cut bytes that aren't UTF-8, so this leaves out every field that could hold them.
const COMMIT_FORMAT_WITHOUT_TEXT = `${["%H", "%P", "", "", "%aI", "%cI", "", ""].join("%x00")}%x00`;

// Applied to one line, with no `m` flag: `\r` and U+2028 inside a line don't start a new one.
const CHERRY_PICK_TRAILER = /^\(cherry picked from commit ([0-9a-f]{40}|[0-9a-f]{64})\)\r?$/u;
const BLANK_LINE = /^[ \t\r]*$/u;
const KEY_VALUE_TRAILER = /^[A-Za-z0-9-]+:[ \t]+[^ \t\r]/u;

// Comments that `--no-edit` or commit.cleanup=whitespace keep, and other trailers.
const canFollowTrailer = (paragraph: readonly string[]) =>
  paragraph.every((line) => line.startsWith("#")) ||
  paragraph.every((line) => KEY_VALUE_TRAILER.test(line));

// Empty when nothing is left: `every` also passes the empty slices between blank lines.
const finalParagraph = (message: string): string[] => {
  const messageLines = message.split("\n");
  let paragraphEnd = messageLines.length;
  for (let i = messageLines.length - 1; i >= -1; i--) {
    if (i === -1 || BLANK_LINE.test(messageLines[i] ?? "")) {
      const paragraph = messageLines.slice(i + 1, paragraphEnd);
      if (!canFollowTrailer(paragraph)) {
        return paragraph;
      }
      paragraphEnd = i;
    }
  }
  return [];
};

// git writes trailers in the final paragraph; the same text elsewhere is only quoted.
const readCherryPickTrailers = (message: string): string[] => [
  ...new Set(finalParagraph(message).flatMap((line) => CHERRY_PICK_TRAILER.exec(line)?.[1] ?? [])),
];

const toUtcDate = (value: string): string | undefined => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const parseCommitRecords = (output: string): CommitRecord[] => {
  const fields = output.split("\0");
  // The format ends in NUL, so one empty piece follows the last record.
  if (fields.pop() !== "" || fields.length % COMMIT_FIELDS.length !== 0) {
    throw new Error("Unexpected git rev-list output for commits");
  }
  const records: CommitRecord[] = [];
  for (let i = 0; i < fields.length; i += COMMIT_FIELDS.length) {
    const [sha = "", parents = "", authorName = "", authorEmail = ""] = fields.slice(i, i + 4);
    const [authoredAt = "", committedAt = "", subject = "", message = ""] = fields.slice(
      i + 4,
      i + 8,
    );
    // Every record after the first starts with the newline rev-list puts between records.
    const cleanSha = sha.replace(/^\n/u, "");
    if (!FULL_SHA.test(cleanSha)) {
      throw new Error(`Unexpected git rev-list commit id: ${JSON.stringify(cleanSha)}`);
    }
    records.push({
      sha: cleanSha,
      parents: parents === "" ? [] : parents.split(" "),
      authorName,
      authorEmail,
      authoredAt: toUtcDate(authoredAt),
      committedAt: toUtcDate(committedAt),
      subject,
      cherryPickedFrom: readCherryPickTrailers(message),
      messageOmitted: false,
    });
  }
  return records;
};

const readCommitRecords = async (
  path: string,
  shas: readonly string[],
  format: string,
  options: CommitReadOptions,
): Promise<CommitRecord[]> => {
  const args = [
    "rev-list",
    "--no-walk=unsorted",
    "--stdin",
    "--no-commit-header",
    "--encoding=UTF-8",
  ];
  const output = await readGit(path, [...args, `--format=${format}`], {
    input: stdinOf(shas),
    ...platformOf(options),
  });
  return parseCommitRecords(output);
};

// Git pads a cut field to its width.
const withoutMessage = (record: CommitRecord): CommitRecord => ({
  ...record,
  authorName: record.authorName.trimEnd(),
  authorEmail: record.authorEmail.trimEnd(),
  subject: record.subject.trimEnd(),
  messageOmitted: true,
});

const isOutputTooLong = (error: unknown) =>
  error instanceof CommitReadError && error.gitError.outputTooLong;

const readOversizedCommit = async (
  path: string,
  shas: readonly string[],
  options: CommitReadOptions,
) => {
  try {
    return await readCommitRecords(path, shas, COMMIT_FORMAT_WITHOUT_MESSAGE, options);
  } catch (error) {
    if (!isOutputTooLong(error)) {
      throw error;
    }
  }
  return readCommitRecords(path, shas, COMMIT_FORMAT_WITHOUT_TEXT, options);
};

// One huge message mustn't cost the rest of its batch: halve down to the commit that holds it.
const readCommitBatch = async (
  path: string,
  shas: readonly string[],
  options: CommitReadOptions,
): Promise<CommitRecord[]> => {
  try {
    return await readCommitRecords(path, shas, COMMIT_FORMAT, options);
  } catch (error) {
    if (!isOutputTooLong(error)) {
      throw error;
    }
  }
  if (shas.length === 1) {
    const records = await readOversizedCommit(path, shas, options);
    return records.map(withoutMessage);
  }
  const middle = Math.ceil(shas.length / 2);
  return [
    ...(await readCommitBatch(path, shas.slice(0, middle), options)),
    ...(await readCommitBatch(path, shas.slice(middle), options)),
  ];
};

const inBatches = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );

/**
 * Reads commits in one process per `COMMIT_BATCH_SIZE`, plus a few for any message too large to
 * hold (see `messageOmitted`). A SHA the mirror doesn't have goes in `missing` instead of failing
 * the batch, since the rest of the answer is still right.
 */
export const readCommits = async (
  path: string,
  shas: readonly string[],
  options: CommitReadOptions = {},
): Promise<ReadCommitsResult> => {
  const requested = uniqueShas(shas);
  if (requested.length === 0) {
    return { commits: new Map(), missing: [] };
  }
  const { present, missing } = await partitionCommits(path, requested, options);
  const commits = new Map<string, CommitRecord>();
  for (const batch of inBatches(present, COMMIT_BATCH_SIZE)) {
    // One at a time: together they could hold many times the output cap in memory.
    // eslint-disable-next-line no-await-in-loop
    for (const record of await readCommitBatch(path, batch, options)) {
      commits.set(record.sha, record);
    }
  }
  return { commits, missing };
};

export interface FirstParentLine {
  /** Newest first. Without `until` itself. */
  commits: string[];
  /** False when `until` wasn't given, or isn't on this line: then `commits` is the whole line. */
  reachedUntil: boolean;
}

const readFirstParentPage = async (
  path: string,
  revision: string,
  pageArgs: readonly string[],
  limit: CommitReadLimit,
) =>
  lines(
    await readGit(
      path,
      ["rev-list", "--first-parent", ...pageArgs, "--end-of-options", asCommit(revision), "--"],
      { maxBuffer: HISTORY_MAX_OUTPUT_BYTES, ...limitOf(limit) },
    ),
  );

export interface FirstParentSearch {
  /** Newest first, before the match. The whole line when nothing matched. */
  commits: string[];
  /** The first commit `isMatch` accepted, or undefined when none on the line did. */
  match: string | undefined;
}

/**
 * Walks `tip`'s `--first-parent` line in pages that double, stopping at the first commit `isMatch`
 * accepts, so a match near the tip costs one short read instead of a walk to the root.
 */
export const searchFirstParentLine = async (
  path: string,
  tip: string,
  isMatch: (sha: string) => boolean,
  limit: CommitReadLimit = {},
): Promise<FirstParentSearch> => {
  const start = validatedRevision(tip);
  let commits: string[] = [];
  let revision = start;
  let pageSize = FIRST_PARENT_FIRST_PAGE_COMMITS;
  for (;;) {
    // Each page depends on the last: whether it's needed, and where it starts.
    // eslint-disable-next-line no-await-in-loop
    const page = await readFirstParentPage(
      path,
      revision,
      [`--max-count=${pageSize}`, `--skip=${commits.length}`],
      limit,
    );
    const stop = page.findIndex(isMatch);
    if (stop !== -1) {
      return { commits: commits.concat(page.slice(0, stop)), match: page[stop] };
    }
    commits = commits.concat(page);
    if (page.length < pageSize) {
      return { commits, match: undefined };
    }
    // Later pages start from the first page's SHA: a ref could move between reads.
    revision = commits[0] ?? start;
    pageSize *= 2;
  }
};

/**
 * The `--first-parent` line from `tip`, cut exactly at `until`. Not `^until`: that would also
 * stop at any ancestor of a commit that isn't on the line, and can't tell the caller it happened.
 * With `until` it reads in pages, so a stop commit near the tip doesn't walk to the root.
 */
export const listFirstParentLine = async (
  path: string,
  tip: string,
  options: { until?: string } & CommitReadLimit = {},
): Promise<FirstParentLine> => {
  const start = validatedRevision(tip);
  const until = options.until === undefined ? undefined : validatedSha(options.until);
  if (until === undefined) {
    return { commits: await readFirstParentPage(path, start, [], options), reachedUntil: false };
  }
  const { commits, match } = await searchFirstParentLine(
    path,
    start,
    (sha) => sha === until,
    options,
  );
  return { commits, reachedUntil: match !== undefined };
};

export interface FirstParentLineAbove {
  /** Newest first: the line commits `exclude` doesn't reach. */
  commits: string[];
  /**
   * The first line commit `exclude` reaches: `exclude` itself exactly when it's on the line.
   * `tip` when `exclude` reaches `tip`; undefined when the line ends without one.
   */
  stop: string | undefined;
}

/**
 * `tip`'s first-parent line down to the first commit `exclude` reaches, in one read whose cost is
 * bounded by `exclude..tip`, not by the whole history, whether or not `exclude` is on the line.
 */
export const listFirstParentLineAbove = async (
  path: string,
  tip: string,
  exclude: string,
  options: CommitReadOptions = {},
): Promise<FirstParentLineAbove> => {
  const start = validatedSha(tip);
  const bottom = validatedSha(exclude);
  const output = await readGit(
    path,
    [
      "rev-list",
      "--first-parent",
      "--parents",
      "--end-of-options",
      `^${asCommit(bottom)}`,
      asCommit(start),
      "--",
    ],
    { maxBuffer: HISTORY_MAX_OUTPUT_BYTES, ...platformOf(options) },
  );
  const rows = lines(output).map((line) => line.split(" "));
  if (rows.length === 0) {
    return { commits: [], stop: start };
  }
  return { commits: rows.map(([sha = ""]) => sha), stop: rows.at(-1)?.[1] };
};

/**
 * The commits `tip` reaches that descend from `ancestor`, children first. Empty exactly when
 * `ancestor` isn't an ancestor of `tip` (or is `tip`). Costs a walk of `ancestor..tip` only.
 */
export const listAncestryPath = async (
  path: string,
  ancestor: string,
  tip: string,
  options: CommitReadOptions = {},
): Promise<string[]> => {
  const bottom = validatedSha(ancestor);
  const start = validatedSha(tip);
  const output = await readGit(
    path,
    [
      "rev-list",
      "--ancestry-path",
      "--end-of-options",
      `^${asCommit(bottom)}`,
      asCommit(start),
      "--",
    ],
    { maxBuffer: HISTORY_MAX_OUTPUT_BYTES, ...platformOf(options) },
  );
  return lines(output);
};

/** Which of `shas` the mirror doesn't have as commits, in one process. */
export const findMissingCommits = async (
  path: string,
  shas: readonly string[],
  options: CommitReadOptions = {},
): Promise<string[]> => {
  const requested = uniqueShas(shas);
  return requested.length === 0 ? [] : (await partitionCommits(path, requested, options)).missing;
};

export interface GraphCommit {
  sha: string;
  parents: string[];
}

const readGraphOutput = async (
  path: string,
  tips: readonly string[],
  exclude: readonly string[],
  formatArgs: readonly string[],
  options: CommitReadOptions,
): Promise<string> => {
  const included = uniqueShas(tips);
  if (included.length === 0) {
    return "";
  }
  const revisions = [
    ...uniqueShas(exclude).map((sha) => `^${asCommit(sha)}`),
    ...included.map(asCommit),
  ];
  return readGit(path, ["rev-list", "--topo-order", ...formatArgs, "--stdin"], {
    input: stdinOf(revisions),
    maxBuffer: HISTORY_MAX_OUTPUT_BYTES,
    ...platformOf(options),
  });
};

/**
 * Every commit `tips` reach and `exclude` doesn't, with its parents, children before parents
 * (`--topo-order`), in one process. Revisions go on stdin, so none can be read as an option.
 * Each must be a commit: git would otherwise skip a blob tip and answer with nothing.
 */
export const readCommitGraph = async (
  path: string,
  tips: readonly string[],
  exclude: readonly string[],
  options: CommitReadOptions = {},
): Promise<GraphCommit[]> => {
  const output = await readGraphOutput(path, tips, exclude, ["--parents"], options);
  return lines(output).map((line) => {
    const [sha = "", ...parents] = line.split(" ");
    return { sha, parents };
  });
};

export interface DatedGraphCommit extends GraphCommit {
  /** ISO 8601 in UTC. Undefined when the commit's date can't be read. */
  committedAt: string | undefined;
}

/** `readCommitGraph` with each commit's committer date, in the same one process. */
export const readDatedCommitGraph = async (
  path: string,
  tips: readonly string[],
  exclude: readonly string[],
  options: CommitReadOptions = {},
): Promise<DatedGraphCommit[]> => {
  const output = await readGraphOutput(
    path,
    tips,
    exclude,
    ["--no-commit-header", "--format=%H %cI%x00%P"],
    options,
  );
  return lines(output).map((line) => {
    const [head = "", parents = ""] = line.split("\0");
    const [sha = "", committedAt = ""] = head.split(" ");
    return {
      sha,
      parents: parents === "" ? [] : parents.split(" "),
      committedAt: toUtcDate(committedAt),
    };
  });
};

export const isAncestor = async (
  path: string,
  ancestor: string,
  descendant: string,
  options: CommitReadOptions = {},
): Promise<boolean> => {
  const args = [
    "merge-base",
    "--is-ancestor",
    "--end-of-options",
    asCommit(validatedRevision(ancestor)),
    asCommit(validatedRevision(descendant)),
  ];
  try {
    await runGit([gitDirectory(path), ...args], {
      timeoutMilliseconds: COMMIT_READ_TIMEOUT_MILLISECONDS,
      ...platformOf(options),
    });
    return true;
  } catch (error) {
    // Exit 1 means "no"; a bad revision exits 128.
    if (error instanceof GitError && error.exitCode === 1) {
      return false;
    }
    throw toReadError(error);
  }
};

/**
 * Every commit `tip` reaches. Each call walks the tip's whole history, so a caller with many
 * questions in one sync should hold one set per tip instead of walking per question. `tip` must
 * exist. A set is only good until the next fetch.
 */
export const loadReachableSet = async (
  path: string,
  tip: string,
  options: CommitReadOptions = {},
): Promise<Set<string>> => {
  const start = validatedRevision(tip);
  const output = await readGit(path, ["rev-list", "--end-of-options", asCommit(start), "--"], {
    maxBuffer: HISTORY_MAX_OUTPUT_BYTES,
    ...platformOf(options),
  });
  return new Set(lines(output));
};

/**
 * Which of `shas` the tip reaches, from one walk of its history. A SHA the mirror doesn't have
 * isn't reachable, so it just isn't in the answer. `tip` itself must exist.
 */
export const findReachable = async (
  path: string,
  shas: readonly string[],
  tip: string,
  options: CommitReadOptions = {},
): Promise<Set<string>> => {
  const requested = uniqueShas(shas);
  validatedRevision(tip);
  if (requested.length === 0) {
    return new Set();
  }
  const reachable = await loadReachableSet(path, tip, options);
  return new Set(requested.filter((sha) => reachable.has(sha)));
};

/** `exclude..include`, children before parents. */
export const listCommitsBetween = async (
  path: string,
  exclude: string,
  include: string,
  options: CommitReadOptions = {},
): Promise<string[]> => {
  const range = `${asCommit(validatedRevision(exclude))}..${asCommit(validatedRevision(include))}`;
  const output = await readGit(
    path,
    ["rev-list", "--topo-order", "--end-of-options", range, "--"],
    {
      maxBuffer: HISTORY_MAX_OUTPUT_BYTES,
      ...platformOf(options),
    },
  );
  return lines(output);
};

/** Every best common ancestor: a criss-cross has several, and unrelated histories none. */
export const mergeBases = async (
  path: string,
  a: string,
  b: string,
  options: CommitReadOptions = {},
): Promise<string[]> => {
  const args = [
    "merge-base",
    "--all",
    "--end-of-options",
    asCommit(validatedRevision(a)),
    asCommit(validatedRevision(b)),
  ];
  try {
    const output = await runGit([gitDirectory(path), ...args], {
      timeoutMilliseconds: COMMIT_READ_TIMEOUT_MILLISECONDS,
      ...platformOf(options),
    });
    return lines(output);
  } catch (error) {
    // Exit 1 with no output means no common ancestor; a bad revision exits 128.
    if (error instanceof GitError && error.exitCode === 1) {
      return [];
    }
    throw toReadError(error);
  }
};

/**
 * - `patch`: the commit's patch-id.
 * - `empty`: changes nothing, so it has none.
 * - `merge`: two or more parents. Deliberately none: see `readMergeResolutionDiff`.
 * - `missing`: not in the mirror, or not a commit.
 */
export type PatchIdResult =
  | { kind: "patch"; patchId: string }
  | { kind: "empty" }
  | { kind: "merge" }
  | { kind: "missing" };

const readParentCounts = async (
  path: string,
  shas: readonly string[],
  options: CommitReadOptions,
): Promise<Map<string, number>> => {
  const output = await readGit(path, ["rev-list", "--no-walk=unsorted", "--stdin", "--parents"], {
    input: stdinOf(shas),
    maxBuffer: HISTORY_MAX_OUTPUT_BYTES,
    ...platformOf(options),
  });
  return new Map(
    lines(output).map((line) => {
      const [sha = "", ...parents] = line.split(" ");
      return [sha, parents.length];
    }),
  );
};

/**
 * Patch-ids for a batch, in one `diff-tree | patch-id` pipeline. A SHA the mirror doesn't have
 * answers `missing` instead of failing the batch; `diff-tree --stdin` alone would skip it silently.
 */
export const computePatchIds = async (
  path: string,
  shas: readonly string[],
  options: CommitReadLimit = {},
): Promise<Map<string, PatchIdResult>> => {
  const requested = uniqueShas(shas);
  const results = new Map<string, PatchIdResult>();
  if (requested.length === 0) {
    return results;
  }
  const { present, missing } = await partitionCommits(path, requested, options);
  const parentCounts =
    present.length === 0
      ? new Map<string, number>()
      : await readParentCounts(path, present, options);
  const singles = present.filter((sha) => (parentCounts.get(sha) ?? 0) < 2);
  const output =
    singles.length === 0
      ? ""
      : await computePatchIdOutput(
          path,
          ["diff-tree", "--stdin", "--root", ...STABLE_PATCH_OPTIONS],
          { input: stdinOf(singles), ...limitOf(options) },
        );
  const patchIds = new Map(
    lines(output).map((line) => {
      const [patchId = "", sha = ""] = line.split(" ");
      return [sha, patchId];
    }),
  );
  const missingSet = new Set(missing);
  for (const sha of requested) {
    const patchId = patchIds.get(sha);
    if (missingSet.has(sha)) {
      results.set(sha, { kind: "missing" });
    } else if ((parentCounts.get(sha) ?? 0) >= 2) {
      results.set(sha, { kind: "merge" });
    } else {
      results.set(sha, patchId === undefined ? { kind: "empty" } : { kind: "patch", patchId });
    }
  }
  return results;
};

/**
 * Each commit's reverse patch-id, the id of a commit that reverts it, in one `diff-tree -R |
 * patch-id` pipeline with the forward ids' options. Merges, empty commits and SHAs the mirror
 * doesn't have get no entry: `diff-tree --stdin` prints nothing for them.
 */
export const computeReversePatchIds = async (
  path: string,
  shas: readonly string[],
  options: CommitReadLimit = {},
): Promise<Map<string, string>> => {
  const requested = uniqueShas(shas);
  if (requested.length === 0) {
    return new Map();
  }
  // `-R` swaps the prefixes too, and patch-id hashes them, so they go in swapped.
  const output = await computePatchIdOutput(
    path,
    [
      "diff-tree",
      "--stdin",
      "--root",
      "-R",
      ...STABLE_PATCH_OPTIONS,
      "--src-prefix=b/",
      "--dst-prefix=a/",
    ],
    { input: stdinOf(requested), ...limitOf(options) },
  );
  return new Map(
    lines(output).map((line) => {
      const [patchId = "", sha = ""] = line.split(" ");
      return [sha, patchId];
    }),
  );
};

/**
 * The patch-id of the diff from `base` to `head`, comparable with a squash commit's id from
 * `computePatchIds`. Undefined when the two have the same content.
 */
export const computeCombinedDiffPatchId = async (
  path: string,
  base: string,
  head: string,
  options: CommitReadOptions = {},
): Promise<string | undefined> => {
  const from = asCommit(validatedRevision(base));
  const to = asCommit(validatedRevision(head));
  const output = await computePatchIdOutput(
    path,
    ["diff-tree", ...STABLE_PATCH_OPTIONS, "--end-of-options", from, to, "--"],
    platformOf(options),
  );
  return singlePatchId(output);
};

/**
 * - `empty`: the merge's tree is what an automatic re-merge produces, even if that conflicted.
 * - `resolved`: someone changed the result; the id of that change.
 * - `octopus`: more than two parents; git can't re-merge those.
 * - `not-a-merge`: fewer than two parents.
 */
export type MergeResolution =
  | { kind: "empty" }
  | { kind: "resolved"; patchId: string }
  | { kind: "octopus" }
  | { kind: "not-a-merge" };

/**
 * A `MergeResolution`, or for one commit of a batch:
 * - `missing`: not in the mirror, or not a commit.
 * - `failed`: git couldn't re-merge it, or the run holding it timed out.
 */
export type MergeResolutionAnswer =
  | MergeResolution
  | { kind: "missing" }
  | { kind: "failed"; error: CommitReadError };

const REMERGE_ARGS = [
  "log",
  "--no-walk=unsorted",
  "--stdin",
  "--remerge-diff",
  "--format=commit %H",
  "--no-show-signature",
];

// A conflict that ended as the re-merge left it prints a header and no change; --raw skips it.
const parseChangedMerges = (output: string): string[] => {
  const changed = new Set<string>();
  let current: string | undefined;
  for (const line of lines(output)) {
    if (line.startsWith("commit ")) {
      current = line.slice("commit ".length);
    } else if (line.startsWith(":") && current !== undefined) {
      changed.add(current);
    }
  }
  return [...changed];
};

const readResolutionBatch = async (
  path: string,
  merges: readonly string[],
  options: CommitReadLimit,
): Promise<Map<string, MergeResolutionAnswer>> => {
  const raw = await readGit(
    path,
    [...CONFIG_OVERRIDES, ...REMERGE_ARGS, "--raw", ...STABLE_DIFF_OPTIONS],
    {
      input: stdinOf(merges),
      maxBuffer: HISTORY_MAX_OUTPUT_BYTES,
      timeoutMilliseconds: PATCH_ID_TIMEOUT_MILLISECONDS,
      ...limitOf(options),
    },
  );
  const changed = parseChangedMerges(raw);
  const output =
    changed.length === 0
      ? ""
      : await computePatchIdOutput(path, [...REMERGE_ARGS, ...STABLE_PATCH_OPTIONS], {
          input: stdinOf(changed),
          ...limitOf(options),
        });
  const patchIds = new Map(
    lines(output).map((line) => {
      const [patchId = "", sha = ""] = line.split(" ");
      return [sha, patchId];
    }),
  );
  return new Map(
    merges.map((sha): [string, MergeResolutionAnswer] => {
      const patchId = patchIds.get(sha);
      return [sha, patchId === undefined ? { kind: "empty" } : { kind: "resolved", patchId }];
    }),
  );
};

// One merge git can't re-merge stops the whole run, so halve down to it. Not after a timeout:
// that could take many times the limit, for a batch that's already bounded.
const answerResolutionBatch = async (
  path: string,
  merges: readonly string[],
  options: CommitReadLimit,
): Promise<Map<string, MergeResolutionAnswer>> => {
  try {
    return await readResolutionBatch(path, merges, options);
  } catch (error) {
    if (!(error instanceof CommitReadError)) {
      throw error;
    }
    if (merges.length === 1 || error.kind === "timeout") {
      return new Map(merges.map((sha) => [sha, { kind: "failed", error }]));
    }
  }
  const middle = Math.ceil(merges.length / 2);
  return new Map([
    ...(await answerResolutionBatch(path, merges.slice(0, middle), options)),
    ...(await answerResolutionBatch(path, merges.slice(middle), options)),
  ]);
};

/**
 * What each merge's author changed compared with an automatic re-merge of its parents. A fixed
 * number of processes per `MERGE_RESOLUTION_BATCH_SIZE` merges, more only when one can't be
 * re-merged. `timeoutMilliseconds` limits each re-merge run. Rejects only if the mirror can't be
 * read at all; one commit's problem is that commit's answer.
 */
export const readMergeResolutions = async (
  path: string,
  shas: readonly string[],
  options: CommitReadLimit = {},
): Promise<Map<string, MergeResolutionAnswer>> => {
  const requested = uniqueShas(shas);
  if (requested.length === 0) {
    return new Map();
  }
  const { present, missing } = await partitionCommits(path, requested, options);
  const parentCounts =
    present.length === 0
      ? new Map<string, number>()
      : await readParentCounts(path, present, options);
  const merges = present.filter((sha) => parentCounts.get(sha) === 2);
  const resolutions = new Map<string, MergeResolutionAnswer>();
  for (const batch of inBatches(merges, MERGE_RESOLUTION_BATCH_SIZE)) {
    // One at a time: each re-merge is heavy, and a sync shouldn't take every core.
    // eslint-disable-next-line no-await-in-loop
    for (const [sha, answer] of await answerResolutionBatch(path, batch, options)) {
      resolutions.set(sha, answer);
    }
  }
  const missingSet = new Set(missing);
  return new Map(
    requested.map((sha): [string, MergeResolutionAnswer] => {
      const parentCount = parentCounts.get(sha) ?? 0;
      if (missingSet.has(sha)) {
        return [sha, { kind: "missing" }];
      }
      if (parentCount > 2) {
        return [sha, { kind: "octopus" }];
      }
      return [sha, resolutions.get(sha) ?? { kind: "not-a-merge" }];
    }),
  );
};

/** `readMergeResolutions` for one commit, with `missing` and `failed` thrown as typed errors. */
export const readMergeResolutionDiff = async (
  path: string,
  mergeSha: string,
  options: CommitReadOptions = {},
): Promise<MergeResolution> => {
  const sha = validatedSha(mergeSha);
  const answer = (await readMergeResolutions(path, [sha], platformOf(options))).get(sha) ?? {
    kind: "missing",
  };
  if (answer.kind === "failed") {
    throw answer.error;
  }
  if (answer.kind === "missing") {
    throw classifyCommitReadError(new GitError(["cat-file"], 128, `fatal: bad object ${sha}\n`));
  }
  return answer;
};
