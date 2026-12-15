import { describe, expect, it } from "vitest";

import type {
  CommitPresence,
  CopyDrift,
  EnvironmentStatus,
  FeatureMember,
  PullRequest,
  Repository,
  RepositoryEnvironmentStatus,
} from "../model.js";

import { featureStateChanges } from "./done.js";
import type { MemberReading } from "./environment-status.js";
import {
  featureRepositoryIds,
  featureStatus,
  type FeatureStatusInput,
  rollUpEnvironment,
  STATUS_SEVERITY,
  worstStatus,
} from "./roll-up.js";

const repository = (id: string, environments: readonly string[]): Repository => ({
  id,
  workspaceId: "workspace-1",
  owner: "acme",
  name: id,
  label: id.toUpperCase(),
  accountProfileId: "work",
  environments: environments.map((environment) => ({ environment, branch: environment })),
  enabled: true,
});

const BACKEND = repository("backend", ["dev", "uat", "master"]);
const PORTAL = repository("portal", ["dev", "uat", "master"]);
const MOBILE = repository("mobile", ["dev", "master"]);

const main = (repositoryId: string, branchName = "feature/x"): FeatureMember => ({
  featureId: "F-0001",
  repositoryId,
  branchName,
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: "2026-11-01T00:00:00Z",
});

/** One commit `sha`, present or missing in `environment`. */
const reading = (
  repositoryId: string,
  environment: string,
  states: ReadonlyArray<"present" | "missing">,
  branchName = "feature/x",
): MemberReading => ({
  repositoryId,
  branchName,
  environment,
  state: "read",
  changeSet: {
    repositoryId,
    branch: branchName,
    headSha: "head",
    forkPointSha: "fork",
    commits: states.map((_, i) => ({
      sha: `${repositoryId}-${i}`,
      subject: `commit ${i}`,
      patchId: `p-${repositoryId}-${i}`,
      cherryPickedFrom: [],
      origin: "commit",
      authoredAt: "2026-11-01T00:00:00Z",
    })),
  },
  presence: {
    repositoryId,
    branch: branchName,
    environment,
    environmentBranch: environment,
    overall: "some",
    commits: states.map(
      (state, i): CommitPresence =>
        state === "present"
          ? { sha: `${repositoryId}-${i}`, state, matchedBy: "sha" }
          : { sha: `${repositoryId}-${i}`, state },
    ),
  },
});

const cell = (
  repositoryId: string,
  status: EnvironmentStatus,
  changes: Partial<RepositoryEnvironmentStatus> = {},
): RepositoryEnvironmentStatus => ({
  repositoryId,
  environment: "dev",
  environmentBranch: "dev",
  status,
  flags: [],
  pullRequests: [],
  members: [],
  presentCommits: [],
  missingCommits: [],
  unknownCommits: [],
  copyDrift: [],
  ...changes,
});

const drift = (behind: string[]): CopyDrift => ({
  repositoryId: "backend",
  environment: "dev",
  copyBranch: "feature/x--dev",
  sourceBranch: "feature/x",
  behind: behind.map((sha) => ({ sha, subject: `subject ${sha}`, branchName: "feature/x" })),
  onlyOnCopy: [],
  unknownCommits: [],
});

const pull = (
  repositoryId: string,
  number: number,
  changes: Partial<PullRequest> = {},
): PullRequest => ({
  repositoryId,
  number,
  title: `PR ${number}`,
  body: null,
  authorLogin: "someone",
  headRef: "feature/x",
  headSha: "head",
  headRepositoryFullName: `acme/${repositoryId}`,
  baseRef: "dev",
  state: "open",
  draft: false,
  mergeableState: "clean",
  checksState: "passing",
  reviewState: "approved",
  mergeCommitSha: null,
  mergeMethodGuess: null,
  url: `https://github.com/acme/${repositoryId}/pull/${number}`,
  labels: [],
  links: [],
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  ...changes,
});

const input = (changes: Partial<FeatureStatusInput> = {}): FeatureStatusInput => ({
  feature: { id: "F-0001", targetEnvironments: "all", holds: [], extraRepositoryIds: [] },
  members: [main("backend")],
  repositories: [BACKEND, PORTAL, MOBILE],
  environments: ["dev", "uat", "master"],
  readings: [
    reading("backend", "dev", ["present"]),
    reading("backend", "uat", ["missing"]),
    reading("backend", "master", ["missing"]),
  ],
  pullRequests: [],
  ...changes,
});

describe("STATUS_SEVERITY and worstStatus", () => {
  it("orders every status from worst to best", () => {
    expect(STATUS_SEVERITY).toEqual([
      "unknown",
      "blocked-by-stack",
      "partial",
      "pr-open",
      "missing",
      "held",
      "in",
      "not-targeted",
    ]);
  });

  it("picks the worse of each neighbouring pair", () => {
    for (let i = 0; i + 1 < STATUS_SEVERITY.length; i++) {
      const worse = STATUS_SEVERITY[i] as EnvironmentStatus;
      const better = STATUS_SEVERITY[i + 1] as EnvironmentStatus;
      expect(worstStatus([better, worse])).toBe(worse);
      expect(worstStatus([worse, better])).toBe(worse);
    }
  });

  it("never lets unknown hide behind in", () => {
    expect(worstStatus(["in", "in", "unknown"])).toBe("unknown");
  });

  it("has no answer for no statuses", () => {
    expect(worstStatus([])).toBeUndefined();
  });
});

describe("featureRepositoryIds", () => {
  it("takes the members repos plus the extra repos, in the repo list order, once each", () => {
    const ids = featureRepositoryIds(
      { extraRepositoryIds: ["backend"] },
      [main("mobile"), main("backend"), main("mobile", "feature/y")],
      [BACKEND, PORTAL, MOBILE],
    );
    expect(ids).toEqual(["backend", "mobile"]);
  });

  it("leaves out a repo that is no longer in the list", () => {
    expect(
      featureRepositoryIds({ extraRepositoryIds: ["gone"] }, [main("backend")], [BACKEND]),
    ).toEqual(["backend"]);
  });

  it("is empty for a feature with no members and no extra repos", () => {
    expect(featureRepositoryIds({ extraRepositoryIds: [] }, [], [BACKEND])).toEqual([]);
  });
});

describe("rollUpEnvironment", () => {
  it("is in only when every repo is in", () => {
    expect(
      rollUpEnvironment("dev", [cell("backend", "in"), cell("portal", "in")], "missing").status,
    ).toBe("in");
    expect(
      rollUpEnvironment("dev", [cell("backend", "in"), cell("portal", "missing")], "missing")
        .status,
    ).toBe("missing");
  });

  it("shows the worst repo and keeps the breakdown", () => {
    const repositories = [
      cell("backend", "pr-open"),
      cell("portal", "partial"),
      cell("mobile", "in"),
    ];
    const rolled = rollUpEnvironment("dev", repositories, "missing");
    expect(rolled.status).toBe("partial");
    expect(rolled.repositories).toEqual(repositories);
    expect(rolled.environment).toBe("dev");
  });

  it("unions the flags of every repo in a fixed order", () => {
    const rolled = rollUpEnvironment(
      "dev",
      [
        cell("backend", "pr-open", { flags: ["draft", "review-pending"] }),
        cell("portal", "pr-open", { flags: ["conflict", "draft"] }),
      ],
      "missing",
    );
    expect(rolled.flags).toEqual(["conflict", "review-pending", "draft"]);
  });

  it("leaves out the flags of a repo that is in, though that repo keeps them", () => {
    const backend = cell("backend", "in", { flags: ["draft"] });
    const rolled = rollUpEnvironment(
      "dev",
      [backend, cell("portal", "missing", { flags: ["conflict"] })],
      "missing",
    );
    expect(rolled.flags).toEqual(["conflict"]);
    expect(rolled.repositories[0]?.flags).toEqual(["draft"]);
    expect(rollUpEnvironment("dev", [backend], "missing").flags).toEqual([]);
  });

  it("raises copy drift when some copy is behind, not for an empty drift entry", () => {
    expect(
      rollUpEnvironment("dev", [cell("backend", "in", { copyDrift: [drift(["a2"])] })], "missing")
        .copyDrift,
    ).toBe(true);
    expect(
      rollUpEnvironment("dev", [cell("backend", "in", { copyDrift: [drift([])] })], "missing")
        .copyDrift,
    ).toBe(false);
    expect(rollUpEnvironment("dev", [cell("backend", "in")], "missing").copyDrift).toBe(false);
  });

  it("takes the given status when no repo counts", () => {
    const rolled = rollUpEnvironment("dev", [], "not-targeted");
    expect(rolled).toEqual({
      environment: "dev",
      status: "not-targeted",
      flags: [],
      copyDrift: false,
      repositories: [],
    });
  });
});

describe("featureStatus", () => {
  it("gives one cell per environment, in the given order", () => {
    const status = featureStatus(input());
    expect(status.featureId).toBe("F-0001");
    expect(status.repositoryIds).toEqual(["backend"]);
    expect(status.environments.map((each) => [each.environment, each.status])).toEqual([
      ["dev", "in"],
      ["uat", "missing"],
      ["master", "missing"],
    ]);
  });

  it("counts a touched repo still without a branch as missing", () => {
    const status = featureStatus(
      input({
        feature: {
          id: "F-0001",
          targetEnvironments: "all",
          holds: [],
          extraRepositoryIds: ["portal"],
        },
      }),
    );
    const dev = status.environments[0];
    expect(status.repositoryIds).toEqual(["backend", "portal"]);
    expect(dev?.status).toBe("missing");
    expect(dev?.repositories.map((each) => [each.repositoryId, each.status])).toEqual([
      ["backend", "in"],
      ["portal", "missing"],
    ]);
  });

  it("leaves out a repo that lacks the environment", () => {
    const status = featureStatus(
      input({
        members: [main("backend"), main("mobile")],
        readings: [
          reading("backend", "dev", ["present"]),
          reading("backend", "uat", ["present"]),
          reading("backend", "master", ["missing"]),
          reading("mobile", "dev", ["present"]),
          reading("mobile", "master", ["missing"]),
        ],
      }),
    );
    const uat = status.environments[1];
    expect(uat?.status).toBe("in");
    expect(uat?.repositories.map((each) => each.repositoryId)).toEqual(["backend"]);
    expect(status.environments[0]?.repositories.map((each) => each.repositoryId)).toEqual([
      "backend",
      "mobile",
    ]);
  });

  it("shows the worst repo across a multi-repo feature, with the PR flags of each", () => {
    const status = featureStatus(
      input({
        members: [main("backend"), main("portal")],
        readings: [reading("backend", "dev", ["present"]), reading("portal", "dev", ["missing"])],
        pullRequests: [pull("portal", 4, { checksState: "failing" })],
        environments: ["dev"],
      }),
    );
    const dev = status.environments[0];
    expect(dev?.status).toBe("pr-open");
    expect(dev?.flags).toEqual(["checks-failing"]);
    expect(dev?.repositories.map((each) => [each.repositoryId, each.status])).toEqual([
      ["backend", "in"],
      ["portal", "pr-open"],
    ]);
  });

  it("compares PR head repos with each repo synced name, when known", () => {
    const status = featureStatus(
      input({
        readings: [reading("backend", "dev", ["missing"])],
        pullRequests: [pull("backend", 4, { headRepositoryFullName: "acme/api" })],
        environments: ["dev"],
        syncedFullNames: { backend: "acme/api" },
      }),
    );
    expect(status.environments[0]?.status).toBe("pr-open");
    expect(
      status.environments[0]?.repositories[0]?.pullRequests.map((each) => each.number),
    ).toEqual([4]);
  });

  it("never reads in with an unknown repo", () => {
    const status = featureStatus(
      input({
        members: [main("backend"), main("portal")],
        readings: [reading("backend", "dev", ["present"])],
        environments: ["dev"],
      }),
    );
    expect(status.environments[0]?.status).toBe("unknown");
  });

  it("applies targets and holds to every repo", () => {
    const status = featureStatus(
      input({
        feature: {
          id: "F-0001",
          targetEnvironments: ["dev", "uat"],
          holds: [{ environment: "uat", note: "later", createdAt: "2026-11-02" }],
          extraRepositoryIds: ["portal"],
        },
      }),
    );
    // dev: portal has no branch yet, so missing outweighs backend's in.
    expect(status.environments.map((each) => each.status)).toEqual([
      "missing",
      "held",
      "not-targeted",
    ]);
    expect(status.environments[1]?.repositories.map((each) => each.status)).toEqual([
      "held",
      "held",
    ]);
  });

  it("reads a held environment that already has the change as in, so auto done ignores the hold", () => {
    const allIn = [
      reading("backend", "dev", ["present"]),
      reading("backend", "uat", ["present"]),
      reading("backend", "master", ["present"]),
    ];
    const hold = { environment: "master", note: "after the freeze", createdAt: "2026-11-02" };
    const held = featureStatus(
      input({
        feature: { id: "F-0001", targetEnvironments: "all", holds: [hold], extraRepositoryIds: [] },
        readings: allIn,
      }),
    );
    const heldNotIn = featureStatus(
      input({
        feature: { id: "F-0001", targetEnvironments: "all", holds: [hold], extraRepositoryIds: [] },
      }),
    );
    const now = new Date("2026-12-01T00:00:00Z");
    const autoDone = (state: "active" | "done") =>
      featureStateChanges({
        features: [{ id: "F-0001", state, doneAt: "2026-11-20T00:00:00Z" }],
        statuses: [held],
        members: [main("backend")],
        activity: [
          {
            repositoryId: "backend",
            branchName: "feature/x",
            lastCommitAt: "2026-11-01T00:00:00Z",
          },
        ],
        pullRequests: [],
        stackTrees: [],
        repositories: [BACKEND],
        now,
        doneAfterDays: 14,
      });

    expect(held.environments.map((each) => each.status)).toEqual(["in", "in", "in"]);
    expect(heldNotIn.environments.map((each) => each.status)).toEqual(["in", "missing", "held"]);
    expect(autoDone("done")).toEqual([]);
    expect(autoDone("active").map((each) => each.to)).toEqual(["done"]);
  });

  it("feeds blocked-by-stack and copy drift to the matching repo and environment only", () => {
    const status = featureStatus(
      input({
        blockedByStack: [{ repositoryId: "backend", environment: "uat" }],
        copyDrift: [drift(["a2"])],
      }),
    );
    expect(status.environments.map((each) => each.status)).toEqual([
      "in",
      "blocked-by-stack",
      "missing",
    ]);
    expect(status.environments.map((each) => each.copyDrift)).toEqual([true, false, false]);
  });

  it("uses only this feature members", () => {
    const stranger = { ...main("portal"), featureId: "F-0002" };
    const status = featureStatus(input({ members: [main("backend"), stranger] }));
    expect(status.repositoryIds).toEqual(["backend"]);
  });

  describe("a feature with no members at all", () => {
    const empty = {
      id: "F-0001",
      targetEnvironments: "all" as const,
      holds: [],
      extraRepositoryIds: [],
    };

    it("touches no repo and is missing where targeted", () => {
      const status = featureStatus(input({ feature: empty, members: [], readings: [] }));
      expect(status.repositoryIds).toEqual([]);
      expect(status.environments.map((each) => each.status)).toEqual([
        "missing",
        "missing",
        "missing",
      ]);
      expect(status.environments.every((each) => each.repositories.length === 0)).toBe(true);
    });

    it("still follows targets and holds", () => {
      const status = featureStatus(
        input({
          feature: {
            ...empty,
            targetEnvironments: ["dev", "uat"],
            holds: [{ environment: "dev", note: "", createdAt: "2026-11-02" }],
          },
          members: [],
          readings: [],
        }),
      );
      expect(status.environments.map((each) => each.status)).toEqual([
        "held",
        "missing",
        "not-targeted",
      ]);
    });
  });

  it("is not-targeted where none of the touched repos has the environment", () => {
    const status = featureStatus(
      input({
        members: [main("mobile")],
        readings: [reading("mobile", "dev", ["present"]), reading("mobile", "master", ["present"])],
      }),
    );
    expect(status.environments.map((each) => each.status)).toEqual(["in", "not-targeted", "in"]);
  });
});
