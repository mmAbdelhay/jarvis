import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createGitHubClient, type GitHubClient } from "../github/client.js";
import {
  GitHubApiError,
  type GitHubApiErrorKind,
  type GitHubMergeRefusalReason,
} from "../github/errors.js";

import {
  createFakeGitHubRepository,
  type FakeCreatePullFailure,
  type FakeGitHubRepository,
  type FakeWritePullFailure,
} from "./fake-github-repository.js";

const input = { title: "Send x → uat", body: "Feature F-1", head: "copy/x-uat", base: "uat" };

const failure = async (promise: Promise<unknown>): Promise<GitHubApiError> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(GitHubApiError);
    return error as GitHubApiError;
  }
  throw new Error("Expected the call to fail");
};

describe("fake GitHub repository: creating a PR", () => {
  let github: FakeGitHubRepository;
  let client: GitHubClient;

  beforeEach(async () => {
    github = await createFakeGitHubRepository("acme", "widgets");
    client = createGitHubClient({ token: "ghp_fake", baseUrl: github.server.url });
  });

  afterEach(async () => {
    await github.close();
  });

  it("stores the created PR so later get and list calls see it", async () => {
    github.setPull({ number: 3, updatedAt: "2026-01-01T00:00:00Z" });
    github.branches = { uat: "b".repeat(40), "copy/x-uat": "c".repeat(40) };

    const created = await client.createPullRequest("acme", "widgets", input);

    expect(created).toMatchObject({
      number: 4,
      title: input.title,
      body: input.body,
      state: "open",
      draft: false,
      head: { ref: "copy/x-uat", sha: "c".repeat(40), repositoryFullName: "acme/widgets" },
      base: { ref: "uat" },
      url: "https://github.com/acme/widgets/pull/4",
      mergeable: null,
    });
    expect(github.createdPulls.map(({ number }) => number)).toEqual([4]);

    const fetched = await client.getPullRequest("acme", "widgets", 4);
    expect(fetched.notModified ? undefined : fetched.data.title).toBe(input.title);
    const listed = await client.listPullRequests("acme", "widgets");
    expect(listed.notModified ? [] : listed.data.map(({ number }) => number)).toEqual([4, 3]);
  });

  it("keeps createdPulls as created when the PR changes later", async () => {
    const { number } = await client.createPullRequest("acme", "widgets", input);
    github.setPull({ number, updatedAt: "2030-01-01T00:00:00Z", state: "closed" });

    expect(github.createdPulls[0]?.state).toBe("open");
  });

  it.each([
    ["head", { uat: "b".repeat(40) }],
    ["base", { "copy/x-uat": "c".repeat(40) }],
  ] as const)('answers an unknown %s with GitHub\'s 422 "invalid"', async (field, branches) => {
    github.branches = { ...branches };

    // Raw, on the local fake server only, to see the body the client doesn't keep.
    const response = await fetch(`${github.server.url}/repos/acme/widgets/pulls`, {
      method: "POST",
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      message: "Validation Failed",
      errors: [{ resource: "PullRequest", field, code: "invalid" }],
    });

    const error = await failure(client.createPullRequest("acme", "widgets", input));
    expect(error.kind).toBe("unexpected-response");
    expect(error.status).toBe(422);
    expect(github.createdPulls).toHaveLength(0);
  });

  it("treats the same branch name from a fork as another head", async () => {
    await client.createPullRequest("acme", "widgets", input);

    const fromFork = await client.createPullRequest("acme", "widgets", {
      ...input,
      head: "someone:copy/x-uat",
    });
    expect(fromFork.head.repositoryFullName).toBe("someone/widgets");
    expect(
      (
        await failure(
          client.createPullRequest("acme", "widgets", { ...input, head: "ACME:copy/x-uat" }),
        )
      ).kind,
    ).toBe("pull-request-exists");
  });

  it("keeps draft", async () => {
    expect(
      (await client.createPullRequest("acme", "widgets", { ...input, draft: true })).draft,
    ).toBe(true);
  });

  it("refuses a second open PR for the same head and base", async () => {
    await client.createPullRequest("acme", "widgets", input);

    expect((await failure(client.createPullRequest("acme", "widgets", input))).kind).toBe(
      "pull-request-exists",
    );
    expect(github.createdPulls).toHaveLength(1);
  });

  it("refuses a head whose tip is the base tip", async () => {
    github.branches.uat = "d".repeat(40);
    github.branches["copy/x-uat"] = "d".repeat(40);

    expect((await failure(client.createPullRequest("acme", "widgets", input))).kind).toBe(
      "no-commits",
    );
    expect(github.createdPulls).toHaveLength(0);
  });

  it.each([
    ["exists", "pull-request-exists"],
    ["no-commits", "no-commits"],
    ["unauthorized", "bad-credentials"],
    ["forbidden", "forbidden"],
    // The client reads a plain 403's body and spots the rate limit there.
    ["secondary-rate-limit", "rate-limited"],
    ["not-found", "not-found"],
    ["server-error", "server-error"],
  ] as const)(
    "fails the next create on request: %s",
    async (kind: FakeCreatePullFailure, errorKind: GitHubApiErrorKind) => {
      github.failNextCreate(kind);

      expect((await failure(client.createPullRequest("acme", "widgets", input))).kind).toBe(
        errorKind,
      );
      expect(github.createdPulls).toHaveLength(0);
      // Only the next one: the retry the caller chooses to make goes through.
      expect((await client.createPullRequest("acme", "widgets", input)).number).toBe(1);
    },
  );
});

describe("fake GitHub repository: merging and retargeting a PR", () => {
  let github: FakeGitHubRepository;
  let client: GitHubClient;
  const headSha = "c".repeat(40);
  const pinned = { sha: headSha, mergeMethod: "merge" } as const;

  beforeEach(async () => {
    github = await createFakeGitHubRepository("acme", "widgets");
    client = createGitHubClient({ token: "ghp_fake", baseUrl: github.server.url });
    github.setPull({
      number: 5,
      updatedAt: "2026-01-01T00:00:00Z",
      headRef: "feat-a",
      headSha,
      baseRef: "feat-main",
    });
  });

  afterEach(async () => {
    await github.close();
  });

  it("merges a PR: closed with a merge commit, the base moved, and logged", async () => {
    github.branches = { "feat-main": "b".repeat(40), "feat-a": headSha };

    const result = await client.mergePullRequest("acme", "widgets", 5, {
      ...pinned,
      commitTitle: "Merge feat-a",
    });

    expect(result.merged).toBe(true);
    expect(result.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(github.branches["feat-main"]).toBe(result.sha);
    expect(github.mergedPulls).toEqual([
      {
        number: 5,
        sha: headSha,
        mergeMethod: "merge",
        commitTitle: "Merge feat-a",
        commitMessage: undefined,
        mergeCommitSha: result.sha,
      },
    ]);
    const fetched = await client.getPullRequest("acme", "widgets", 5);
    const merged = fetched.notModified ? undefined : fetched.data;
    expect(merged).toMatchObject({ state: "closed", mergeCommitSha: result.sha });
    expect(merged?.mergedAt).not.toBeNull();
  });

  it("leaves branches alone when they are not set", async () => {
    await client.mergePullRequest("acme", "widgets", 5, pinned);
    expect(github.branches).toEqual({});
  });

  it("refuses a SHA other than the head with 409", async () => {
    const error = await failure(
      client.mergePullRequest("acme", "widgets", 5, { ...pinned, sha: "d".repeat(40) }),
    );
    expect(error.kind).toBe("head-moved");
    expect(error.status).toBe(409);
    expect(github.mergedPulls).toHaveLength(0);
  });

  it.each([
    ["a draft", { draft: true }, "draft"],
    ["a head behind its base", { mergeableState: "behind" }, "behind"],
    // GitHub's generic text: the reason can't be told from it.
    ["a conflict", { mergeable: false, mergeableState: "dirty" }, "other"],
    ["blocked checks or reviews", { mergeableState: "blocked" }, "other"],
    ["a closed PR", { state: "closed" as const, closedAt: "2026-01-02T00:00:00Z" }, "other"],
    [
      "a merged PR",
      {
        state: "closed" as const,
        mergedAt: "2026-01-02T00:00:00Z",
        closedAt: "2026-01-02T00:00:00Z",
      },
      "other",
    ],
  ] as const)("refuses %s with 405", async (_label, change, reason) => {
    github.setPull({ number: 5, updatedAt: "2026-01-03T00:00:00Z", ...change });

    const error = await failure(client.mergePullRequest("acme", "widgets", 5, pinned));
    expect(error.kind).toBe("not-mergeable");
    expect(error.status).toBe(405);
    expect(error.refusalReason).toBe(reason);
    expect(github.mergedPulls).toHaveLength(0);
  });

  it("allows all three merge methods by default, like a new GitHub repo", async () => {
    expect(github.settings).toMatchObject({
      allow_merge_commit: true,
      allow_squash_merge: true,
      allow_rebase_merge: true,
    });
    const squashed = await client.mergePullRequest("acme", "widgets", 5, {
      ...pinned,
      mergeMethod: "squash",
    });
    expect(squashed.merged).toBe(true);
  });

  it.each([
    ["merge", "allow_merge_commit"],
    ["squash", "allow_squash_merge"],
    ["rebase", "allow_rebase_merge"],
  ] as const)(
    "refuses %s with 405 once the repo settings turn it off",
    async (mergeMethod, setting) => {
      github.settings = { ...github.settings, [setting]: false };

      const error = await failure(
        client.mergePullRequest("acme", "widgets", 5, { ...pinned, mergeMethod }),
      );
      expect(error.kind).toBe("not-mergeable");
      expect(error.refusalReason).toBe("method-not-allowed");
    },
  );

  it("merges once: a second merge of the same PR is refused", async () => {
    await client.mergePullRequest("acme", "widgets", 5, pinned);

    expect((await failure(client.mergePullRequest("acme", "widgets", 5, pinned))).kind).toBe(
      "not-mergeable",
    );
    expect(github.mergedPulls).toHaveLength(1);
  });

  it("answers an unknown PR with 404", async () => {
    expect((await failure(client.mergePullRequest("acme", "widgets", 6, pinned))).kind).toBe(
      "not-found",
    );
    github.setPull({ number: 6, updatedAt: "2026-01-01T00:00:00Z" });
    github.removePull(6);
    expect((await failure(client.updatePullRequestBase("acme", "widgets", 6, "dev"))).kind).toBe(
      "not-found",
    );
  });

  it("retargets a PR and logs it", async () => {
    const retargeted = await client.updatePullRequestBase("acme", "widgets", 5, "master");

    expect(retargeted.base.ref).toBe("master");
    expect(retargeted.mergeableState).toBe("unknown");
    expect(github.retargetedPulls).toEqual([{ number: 5, from: "feat-main", to: "master" }]);
    const fetched = await client.getPullRequest("acme", "widgets", 5);
    expect(fetched.notModified ? undefined : fetched.data.base.ref).toBe("master");
  });

  it("refuses an unknown base once branches are set, and a closed PR", async () => {
    github.branches = { master: "b".repeat(40) };
    expect((await failure(client.updatePullRequestBase("acme", "widgets", 5, "nope"))).kind).toBe(
      "validation-failed",
    );

    github.setPull({ number: 5, updatedAt: "2026-01-02T00:00:00Z", state: "closed" });
    expect((await failure(client.updatePullRequestBase("acme", "widgets", 5, "master"))).kind).toBe(
      "validation-failed",
    );
    expect(github.retargetedPulls).toHaveLength(0);
  });

  it("refuses a base where the same head already has an open PR", async () => {
    github.setPull({ number: 7, updatedAt: "2026-01-01T00:00:00Z", headRef: "feat-a" });

    expect((await failure(client.updatePullRequestBase("acme", "widgets", 5, "dev"))).kind).toBe(
      "pull-request-exists",
    );
  });

  it.each([
    ["not-mergeable", "other"],
    ["draft", "draft"],
    ["method-not-allowed", "method-not-allowed"],
    ["checks", "checks"],
    ["reviews", "reviews"],
    ["behind", "behind"],
    ["conflict", "conflict"],
  ] as const)(
    "fails the next merge as not mergeable on request: %s",
    async (kind: FakeWritePullFailure, reason: GitHubMergeRefusalReason) => {
      github.failNextMerge(kind);

      const error = await failure(client.mergePullRequest("acme", "widgets", 5, pinned));
      expect(error.kind).toBe("not-mergeable");
      expect(error.status).toBe(405);
      expect(error.refusalReason).toBe(reason);
      expect(error.outcomeUnknown).toBe(false);
      expect(github.mergedPulls).toHaveLength(0);
    },
  );

  it.each([
    ["not-mergeable", "not-mergeable", false],
    ["head-moved", "head-moved", false],
    ["invalid", "validation-failed", false],
    ["unauthorized", "bad-credentials", false],
    ["forbidden", "forbidden", false],
    ["secondary-rate-limit", "rate-limited", false],
    ["not-found", "not-found", false],
    ["server-error", "server-error", true],
  ] as const)(
    "fails the next merge on request: %s",
    async (kind: FakeWritePullFailure, errorKind: GitHubApiErrorKind, outcomeUnknown) => {
      github.failNextMerge(kind);

      const error = await failure(client.mergePullRequest("acme", "widgets", 5, pinned));
      expect(error.kind).toBe(errorKind);
      expect(error.outcomeUnknown).toBe(outcomeUnknown);
      expect(github.mergedPulls).toHaveLength(0);
      // Only the next one: the retry the caller chooses to make goes through.
      expect((await client.mergePullRequest("acme", "widgets", 5, pinned)).merged).toBe(true);
    },
  );

  it.each([
    ["invalid", "validation-failed", false],
    ["unauthorized", "bad-credentials", false],
    ["forbidden", "forbidden", false],
    ["secondary-rate-limit", "rate-limited", false],
    ["not-found", "not-found", false],
    ["server-error", "server-error", true],
  ] as const)(
    "fails the next retarget on request: %s",
    async (kind: FakeWritePullFailure, errorKind: GitHubApiErrorKind, outcomeUnknown) => {
      github.failNextRetarget(kind);

      const error = await failure(client.updatePullRequestBase("acme", "widgets", 5, "dev"));
      expect(error.kind).toBe(errorKind);
      expect(error.outcomeUnknown).toBe(outcomeUnknown);
      expect(github.retargetedPulls).toHaveLength(0);
      expect((await client.updatePullRequestBase("acme", "widgets", 5, "dev")).base.ref).toBe(
        "dev",
      );
    },
  );
});
