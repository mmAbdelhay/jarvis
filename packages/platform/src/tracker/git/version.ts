import type { GitCheck } from "@jarvis/core/tracker";

/** Patch-ids use `patch-id --verbatim`, taken to need 2.39; not run on any git that old. */
export const MIN_GIT_VERSION = "2.39.0";

export const parseGitVersion = (output: string): string | null => {
  const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/u.exec(output);
  if (!match) {
    return null;
  }
  return `${match[1]}.${match[2]}.${match[3] ?? "0"}`;
};

export const compareVersions = (left: string, right: string): number => {
  const leftParts = left.split(".").map(Number);
  const rightParts = right.split(".").map(Number);
  for (let i = 0; i < Math.max(leftParts.length, rightParts.length); i++) {
    const difference = (leftParts[i] ?? 0) - (rightParts[i] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
};

/** `output` is what `git --version` printed, or null when git could not be run. */
export const checkGitVersion = (output: string | null): GitCheck => {
  const version = output === null ? null : parseGitVersion(output);
  if (version === null) {
    return {
      ok: false,
      version: null,
      minimum: MIN_GIT_VERSION,
      message: `git was not found. Install git ${MIN_GIT_VERSION} or newer.`,
    };
  }
  if (compareVersions(version, MIN_GIT_VERSION) < 0) {
    return {
      ok: false,
      version,
      minimum: MIN_GIT_VERSION,
      message: `git ${version} is too old. The tracker needs git ${MIN_GIT_VERSION} or newer (for patch-id --verbatim).`,
    };
  }
  return { ok: true, version, minimum: MIN_GIT_VERSION, message: `git ${version}` };
};

/** `git init --ref-format=reftable` arrived in git 2.45. */
export const REFTABLE_MIN_GIT_VERSION = "2.45.0";

/** `output` is what `git --version` printed. */
export const supportsReftable = (output: string): boolean => {
  const version = parseGitVersion(output);
  return version !== null && compareVersions(version, REFTABLE_MIN_GIT_VERSION) >= 0;
};
