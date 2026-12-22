import type { GitError } from "../git/run.js";

/** `ssh-denied`: the SSH key can't reach the repo. ssh refused it, or GitHub hides the repo from its account. */
export type MirrorErrorKind =
  | "case-collision"
  | "unsupported-format"
  | "timeout"
  | "ssh-denied"
  | "failed";

/** A failed mirror fetch, sorted into the cases the UI explains differently. */
export class MirrorError extends Error {
  constructor(
    readonly kind: MirrorErrorKind,
    readonly gitError: GitError,
    message: string,
    /** For `case-collision`: the refs whose names differ only in case. */
    readonly collidingRefs: readonly string[] = [],
  ) {
    super(message, { cause: gitError });
    this.name = "MirrorError";
  }
}

const LOCK_FAILURE = /cannot lock ref|unable to create|exists; cannot create/iu;

// Refs named in a failure line: quoted (`'refs/heads/x'`) or inside a quoted lock-file path.
const quotedRefs = (line: string): string[] =>
  [...line.matchAll(/'([^']+)'/gu)].flatMap(([, quoted = ""]) => {
    const inPath = quoted.indexOf(".git/refs/");
    const ref = quoted.startsWith("refs/")
      ? quoted
      : inPath >= 0
        ? quoted.slice(inPath + ".git/".length)
        : undefined;
    return ref === undefined ? [] : [ref.replace(/\.lock$/u, "")];
  });

// Local side of fetch's summary lines, e.g. ` * [new branch]  Hotfix/a -> Hotfix/a`.
const summaryRef = (line: string): string | undefined => {
  const match = /^\s*\S\s+\[[^\]]+\]\s+\S+\s+->\s+(\S+)/u.exec(line);
  const name = match?.[1];
  if (name === undefined) {
    return undefined;
  }
  return name.startsWith("refs/") ? name : `refs/heads/${name}`;
};

/** Pairs of refs where one failed to lock and the other has the same name in another case. */
export const findCaseCollisions = (stderr: string): string[] => {
  const lines = stderr.split("\n");
  const failed = new Set(lines.filter((line) => LOCK_FAILURE.test(line)).flatMap(quotedRefs));
  const mentioned = new Set([
    ...failed,
    ...lines.flatMap((line) => summaryRef(line) ?? []),
    ...lines.flatMap(quotedRefs),
  ]);
  const colliding = new Set<string>();
  for (const ref of failed) {
    for (const other of mentioned) {
      if (other !== ref && other.toLowerCase() === ref.toLowerCase()) {
        colliding.add(ref);
        colliding.add(other);
      }
    }
  }
  return [...colliding].sort();
};

const isUnsupportedFormat = (stderr: string) =>
  /unknown repository extensions? found/iu.test(stderr) && /refstorage/iu.test(stderr);

// ssh's own whole line, with or without `user@host: `, so a hook's `remote:` text or a path can't match.
const SSH_DENIED_LINE =
  /^(?:[^\s@]+@\S+: )?Permission denied \((?:[a-z0-9@.-]+,)*publickey(?:,[a-z0-9@.-]+)*\)\.?\r?$/mu;

// GitHub's whole line over SSH for a repo the key's account can't see; `remote: ` text is a hook's.
const REPOSITORY_NOT_FOUND_LINE = /^ERROR: Repository not found\.\r?$/mu;

/** Turns a failed `git fetch` into a `MirrorError`. Pure: reads only the error. */
export const classifyFetchError = (error: GitError): MirrorError => {
  if (error.timedOut) {
    return new MirrorError("timeout", error, error.message);
  }
  if (isUnsupportedFormat(error.stderr)) {
    return new MirrorError(
      "unsupported-format",
      error,
      "This mirror was created by a newer git than the one installed. Rebuild the mirror or update git.",
    );
  }
  if (SSH_DENIED_LINE.test(error.stderr) || REPOSITORY_NOT_FOUND_LINE.test(error.stderr)) {
    return new MirrorError(
      "ssh-denied",
      error,
      "The SSH key for this repo's remote can't reach it: SSH refused the key, or the key's account can't see the repo. Check the repo's account: run the repo check again in Settings → Tracker.",
    );
  }
  const collisions = findCaseCollisions(error.stderr);
  if (collisions.length > 0) {
    return new MirrorError(
      "case-collision",
      error,
      `The remote has branches whose names differ only in case (${collisions.join(", ")}) and this filesystem can't store both. Update git to 2.45 or newer so new mirrors use reftable, then rebuild the mirror.`,
      collisions,
    );
  }
  return new MirrorError("failed", error, error.message);
};
