// Jarvis-only: PT has no run-status test of its own (the service and scenario tests cover it, T5).
// This checks the entry point's platform reaches every timed git read of a status run.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createIdentityHarness,
  ENVIRONMENT_BRANCHES,
  type IdentityHarness,
} from "../__fixtures__/identity-harness.js";
import { replaceEnvironments } from "../settings/environments.js";
import { setAutomaticMember } from "../settings/feature-members.js";
import { createFeature } from "../settings/features.js";
import { replaceRepositoryEnvironments, setRepositoryEnabled } from "../settings/repositories.js";

import { runStatus } from "./run-status.js";

const timedGitPlatforms = vi.hoisted(() => [] as Array<NodeJS.Platform | undefined>);

// Records the platform of each timed run; the real git still runs.
vi.mock("../git/run.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../git/run.js")>();
  const record = (options: { timeoutMilliseconds?: number; platform?: NodeJS.Platform } = {}) => {
    if (options.timeoutMilliseconds !== undefined) {
      timedGitPlatforms.push(options.platform);
    }
  };
  return {
    ...actual,
    runGit: (...args: Parameters<typeof actual.runGit>) => {
      record(args[1]);
      return actual.runGit(...args);
    },
    runGitPipeline: (...args: Parameters<typeof actual.runGitPipeline>) => {
      record(args[2]);
      return actual.runGitPipeline(...args);
    },
  };
});

describe("runStatus", () => {
  let h: IdentityHarness;

  beforeEach(async () => {
    h = await createIdentityHarness();
    replaceEnvironments(
      h.database,
      ENVIRONMENT_BRANCHES.map((name, order) => ({ name, order })),
    );
    replaceRepositoryEnvironments(
      h.database,
      h.repositoryId,
      ENVIRONMENT_BRANCHES.map((branch) => ({ environment: branch, branch })),
    );
    // A repo starts disabled until its account check passes; a status run reads enabled ones.
    setRepositoryEnabled(h.database, h.repositoryId, true);
  });

  afterEach(async () => {
    // Unset when createIdentityHarness threw: it removed what it had made before it did.
    await (h as IdentityHarness | undefined)?.dispose();
  });

  it("passes the given platform to every timed git run", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.c("A2");
    await h.sync();
    const platform = "linux" as const;
    const at = new Date("2026-11-02T00:00:00Z");
    const { id: featureId } = createFeature(
      h.database,
      { source: "auto", title: "A", kind: "feature" },
      at,
    );
    expect(
      setAutomaticMember(
        h.database,
        { featureId, repositoryId: h.repositoryId, branchName: "a", role: "main" },
        at,
      ),
    ).toEqual({ outcome: "linked" });
    timedGitPlatforms.length = 0;

    const result = await runStatus({
      database: h.database,
      mirrorPathOf: () => h.mirrorPath,
      gitVersion: h.gitVersion,
      now: at,
      platform,
    });

    // The branch's change set, its presence and carried commits were read, not skipped.
    expect(result.statuses).toHaveLength(1);
    expect(result.statuses[0]?.environments.map(({ status }) => status)).toEqual([
      "missing",
      "missing",
      "missing",
    ]);
    expect(timedGitPlatforms.length).toBeGreaterThan(0);
    expect(new Set(timedGitPlatforms)).toEqual(new Set(["linux"]));
  });
});
