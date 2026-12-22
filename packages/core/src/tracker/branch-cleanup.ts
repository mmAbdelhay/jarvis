// Branch cleanup (spec 021): what core and the window must agree on. Pure: no runtime APIs.

/** One delete plan's most branches (decision 5). */
export const MAX_DELETE_BRANCHES = 50;

/** One POSIX shell word: single-quoted, each `'` inside written as `'\''`. */
export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * What to run by hand in a clone once the mirror no longer keeps a deleted branch's commit: fetch
 * the commit, then create the branch at it only while no branch has that name (an empty lease).
 * Every value is quoted, so a branch name can't run anything. The fetch needs the commit still on
 * GitHub; a clone that already has it needs only the push.
 */
export const manualRestoreCommand = (branch: string, sha: string): string =>
  [
    `git fetch origin ${shellQuote(sha)}`,
    `git push --force-with-lease=${shellQuote(`refs/heads/${branch}:`)} origin ${shellQuote(`${sha}:refs/heads/${branch}`)}`,
  ].join(" && ");
