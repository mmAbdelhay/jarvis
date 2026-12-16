import type { GitCheck } from "@jarvis/core/tracker";

import { runGit } from "./run.js";
import { checkGitVersion, supportsReftable } from "./version.js";

/** Standalone so the apps can check git before (or without) opening the store. */
export const checkGitInstallation = async (): Promise<GitCheck> => {
  const output = await runGit(["--version"]).catch(() => null);
  return checkGitVersion(output);
};

// Cached for the process lifetime: a git upgrade or downgrade takes effect after a restart.
let reftableSupport: Promise<boolean> | undefined;

/** Whether the installed git can create reftable repositories. Cached once git answered. */
export const gitSupportsReftable = (): Promise<boolean> => {
  reftableSupport ??= runGit(["--version"]).then(supportsReftable, () => {
    // Not cached: git may be installed later; until then nothing else works either.
    reftableSupport = undefined;
    return false;
  });
  return reftableSupport;
};
