// PT lib/approvals/approval-display.test.ts. The words moved to MESSAGES (trackerApprovalsUi), so
// each function that returns text takes the language last and PT's label tables are functions;
// the English cases are PT's, unchanged. The label tables are walked whole in both languages at
// the end (Jarvis only).
import { describe, expect, it } from "vitest";
import type {
  ActionPlanState,
  ActionState,
  ActionStepKind,
  ForcePushRefusal,
} from "@jarvis/core/tracker";

import {
  action,
  actionPlan,
  activityEntry,
  guardResult,
  mergeNextPlan,
  rebasePlan,
  retargetPlan,
  sendPlan,
  teammateGuard,
} from "../../__fixtures__/action-fixtures.js";
import { repository } from "../../__fixtures__/fake-tracker.js";
import {
  activityError,
  actionStateLabel,
  decisionFailureTitle,
  describeActionResult,
  describeActors,
  describeKind,
  describePlanTarget,
  describeRefusals,
  describeRequester,
  describeTeammateBranches,
  describeTransition,
  describeWaitingCount,
  describeWaitingLabel,
  isPlanExpired,
  isRunFinished,
  listedSteps,
  OVERRIDABLE_ACTION_KINDS,
  planNotes,
  planRepositoryIds,
  planStateLabel,
  refusalLabel,
  repositoryLabel,
  sendPlanSummary,
  sendRouteLabel,
  shortSha,
  stackActionLabel,
  stackPlanSummary,
  stepKindLabel,
} from "./approval-display.js";

const repositories = new Map([["repo-backend", repository()]]);

describe("approval display", () => {
  it("names kinds, falling back to the raw kind for one this version does not know", () => {
    expect(describeKind("test-noop", "en")).toBe("Test action");
    expect(describeKind("send-to-environment", "en")).toBe("Send to environment");
    expect(describeKind("sync-copy", "en")).toBe("Sync copy branch");
    expect(describeKind("continue-conflict", "en")).toBe("Continue a conflicted copy");
    expect(describeKind("merge-stack-next", "en")).toBe("Merge next in a stack");
    expect(describeKind("rebase-stack-child", "en")).toBe("Rebase a stack branch");
    expect(describeKind("merge-next", "en")).toBe("merge-next");
  });

  it("names the step kinds of stack plans", () => {
    expect(stepKindLabel("rebase", "en")).toBe("Rebase");
    expect(stepKindLabel("retarget-pr", "en")).toBe("Retarget PR");
    expect(stepKindLabel("merge-pr", "en")).toBe("Merge PR");
  });

  it("names who asked", () => {
    expect(describeRequester({ type: "user" }, "en")).toBe("you");
    expect(describeRequester({ type: "agent", name: "claude-code" }, "en")).toBe(
      "agent claude-code",
    );
    expect(describeRequester({ type: "agent" }, "en")).toBe("an agent");
  });

  it("counts waiting requests only when there are some", () => {
    expect(describeWaitingCount(0, "en")).toBeNull();
    expect(describeWaitingCount(2, "en")).toBe("2 waiting");
    expect(describeWaitingLabel(1, "en")).toBe("1 approval request waiting");
    expect(describeWaitingLabel(2, "en")).toBe("2 approval requests waiting");
  });

  it("describes a state change and who took part", () => {
    expect(describeTransition(activityEntry(), "en")).toBe("created, waiting for approval");
    expect(
      describeTransition(activityEntry({ fromState: "running", toState: "succeeded" }), "en"),
    ).toBe("running → succeeded");
    expect(describeActors(activityEntry({ approvedBy: "self" }), "en")).toBe(
      "asked by agent claude-code, approved by the agent itself",
    );
  });

  it("lists every repo a plan touches once, the target first", () => {
    const plan = actionPlan({
      target: { repositoryId: "repo-portal" },
      steps: [
        { kind: "push", repositoryId: "repo-backend", detail: "Push" },
        { kind: "note", detail: "About the whole plan" },
      ],
    });
    expect(planRepositoryIds(plan)).toEqual(["repo-portal", "repo-backend"]);
  });

  it("names teammate branches with their authors, and refusals by reason", () => {
    expect(describeTeammateBranches([teammateGuard()], repositories, "en")).toEqual([
      "backend feature/shared (by sam@example.com, sam-dev)",
    ]);
    expect(
      describeRefusals(
        guardResult({ verdict: "refused", refusals: ["environment-branch", "protected-branch"] }),
        "en",
      ),
    ).toBe("it is an environment branch; it is protected on GitHub");
  });

  it("treats a plan as expired once core says so or its time is up", () => {
    const now = Date.parse("2026-11-10T10:00:00.000Z");
    expect(isPlanExpired(actionPlan({ expiresAt: "2026-11-10T10:30:00.000Z" }), now)).toBe(false);
    expect(isPlanExpired(actionPlan({ expiresAt: "2026-11-10T10:00:00.000Z" }), now)).toBe(true);
    expect(
      isPlanExpired(actionPlan({ state: "expired", expiresAt: "2026-11-10T10:30:00.000Z" }), now),
    ).toBe(true);
  });

  it("words the confirm result per state", () => {
    expect(describeActionResult(action({ state: "running" }), "en").title).toBe("Running");
    expect(describeActionResult(action({ state: "awaiting-approval" }), "en").title).toBe(
      "Waiting for your approval",
    );
    expect(
      describeActionResult(action({ state: "awaiting-approval", needsGuardOverride: true }), "en")
        .title,
    ).toBe("Waiting for your override");
    expect(
      describeActionResult(action({ state: "awaiting-approval", needsGuardOverride: true }), "en")
        .detail,
    ).toMatch(/override the guard in Approvals/u);
    expect(
      describeActionResult(action({ state: "failed", error: "Push rejected." }), "en"),
    ).toEqual({
      title: "Failed",
      detail: "Push rejected.",
    });
  });

  it("shows a failed send's summary, not its error that repeats the failed lines", () => {
    const summary = "Sending F-0001 to dev failed in 1 of 2 repos.";
    const failed = action({
      state: "failed",
      error: `${summary} mobile: failed: GitHub refused the PR.`,
      outcome: {
        summary,
        details: ["backend: opened PR #31.", "mobile: failed: GitHub refused the PR."],
      },
    });
    expect(describeActionResult(failed, "en")).toEqual({ title: "Failed", detail: summary });
  });

  it("leaves out an activity error that only repeats the outcome's summary", () => {
    const summary = "Sending F-0001 to dev failed in 1 of 2 repos.";
    const outcome = { summary, details: [] };
    expect(
      activityError(activityEntry({ error: `${summary} mobile: failed.`, outcome })),
    ).toBeNull();
    expect(activityError(activityEntry({ error: "The disk is full.", outcome }))).toBe(
      "The disk is full.",
    );
    expect(activityError(activityEntry({ error: "Push rejected." }))).toBe("Push rejected.");
    expect(activityError(activityEntry())).toBeNull();
  });

  it("reads a send plan per repo from its steps: copy branch, direct PR, warnings, not sent", () => {
    const summary = sendPlanSummary(sendPlan());

    expect(summary?.parts).toEqual([
      {
        repositoryId: "repo-backend",
        route: "copy",
        head: "feature/login--dev",
        reasons: [expect.stringContaining("would conflict in src/login.ts")],
        commits: expect.stringContaining(
          "222222222222 Login form; 333333333333 Login tests",
        ) as string,
      },
      {
        repositoryId: "repo-mobile",
        route: "direct-pr",
        head: "feature/login",
        reasons: [],
        commits: null,
      },
    ]);
    expect(summary?.warnings).toEqual([
      expect.stringContaining("would also bring 1 commit"),
      expect.stringContaining("not copied: 1 merge resolution"),
    ]);
    expect(summary?.notSent).toEqual(["Not sent: portal: already in dev."]);
  });

  it("reads notes by their role, never their words: an old plan without roles has plain notes only", () => {
    const plan = sendPlan();
    const old = sendPlan({ steps: plan.steps.map(({ note: _role, ...step }) => step) });
    const summary = sendPlanSummary(old);

    expect(summary?.warnings).toEqual([]);
    expect(summary?.notSent).toEqual([]);
    expect(summary?.parts[0]?.reasons).toEqual([]);
    expect(summary?.parts.map(({ route }) => route)).toEqual(["copy", "direct-pr"]);
    // Nothing is shown apart, so every note stays in the steps, words like "warning:" and all.
    expect(listedSteps(old)).toEqual(old.steps);
  });

  it("reads no send summary off another kind, and lists its steps as they are", () => {
    const plan = actionPlan();
    expect(sendPlanSummary(plan)).toBeNull();
    expect(listedSteps(plan)).toEqual(plan.steps);
  });

  it("lists a send plan's steps without the warnings and notes shown apart", () => {
    const steps = listedSteps(sendPlan());
    expect(steps.map((step) => step.kind)).toEqual([
      "note",
      "create-branch",
      "cherry-pick",
      "push",
      "open-pr",
      "note",
      "open-pr",
    ]);
    expect(steps.some((step) => step.detail.includes("warning:"))).toBe(false);
    expect(steps.some((step) => step.detail.startsWith("Not sent:"))).toBe(false);
  });

  it("names the feature and environment a plan targets, when it has them", () => {
    expect(describePlanTarget(sendPlan(), "en")).toBe("F-0001 → dev");
    expect(describePlanTarget(actionPlan({ target: { featureId: "F-0002" } }), "en")).toBe(
      "F-0002",
    );
    expect(describePlanTarget(actionPlan(), "en")).toBeNull();
    expect(describePlanTarget(actionPlan({ target: { actionId: "action-1" } }), "en")).toBe(
      "continues action-1",
    );
    expect(describePlanTarget(mergeNextPlan(), "en")).toBe("F-0001");
    expect(describePlanTarget(rebasePlan(), "en")).toBe("F-0001: feature/login-ui");
  });

  it("reads a merge next per repo from its step kinds: the merge, its reasons, notes apart", () => {
    expect(stackPlanSummary(mergeNextPlan())).toEqual({
      parts: [
        {
          repositoryId: "repo-backend",
          action: "merge",
          branch: "feature/login-ok",
          reasons: [expect.stringContaining("skipped earlier in merge order")],
        },
      ],
      retargetOnly: false,
      allowedGuards: [],
    });
    expect(planNotes(mergeNextPlan())).toEqual({
      warnings: ["backend: this repo disallows merge commits; squash will be used."],
      notSent: [expect.stringContaining("deletes merged branches automatically")],
    });
  });

  it("tells a retarget-only merge next, and a rebase with its commits and allowed guard", () => {
    expect(stackPlanSummary(retargetPlan())).toMatchObject({
      parts: [{ action: "retarget", branch: "feature/login-ui" }],
      retargetOnly: true,
    });
    const rebase = stackPlanSummary(rebasePlan());
    expect(rebase).toMatchObject({
      parts: [
        {
          action: "rebase",
          branch: "feature/login-ui",
          reasons: [expect.stringContaining("squash-merged")],
        },
      ],
      retargetOnly: false,
      allowedGuards: [expect.objectContaining({ branch: "feature/login-ui" })],
    });
    // A teammate's branch shows as the teammate warning, not as allowed.
    expect(stackPlanSummary(rebasePlan({ guard: [teammateGuard()] }))?.allowedGuards).toEqual([]);
    expect(stackPlanSummary(sendPlan())).toBeNull();
  });

  it("counts a run as finished once it succeeded, failed or stopped on a conflict", () => {
    expect(isRunFinished(action({ state: "succeeded" }))).toBe(true);
    expect(isRunFinished(action({ state: "failed" }))).toBe(true);
    // Its other parts may have opened PRs beside the conflict.
    expect(isRunFinished(action({ state: "conflict" }))).toBe(true);
    expect(isRunFinished(action({ state: "running" }))).toBe(false);
    expect(isRunFinished(action({ state: "awaiting-approval" }))).toBe(false);
  });

  it("reads conflict states well, and a same-state entry as a change inside it", () => {
    expect(
      describeTransition(activityEntry({ fromState: "running", toState: "conflict" }), "en"),
    ).toBe("running → stopped on a conflict");
    expect(
      describeTransition(activityEntry({ fromState: "conflict", toState: "conflict" }), "en"),
    ).toBe("still stopped on a conflict");
    expect(
      describeTransition(activityEntry({ fromState: "conflict", toState: "aborted" }), "en"),
    ).toBe("stopped on a conflict → aborted");
    expect(
      describeTransition(activityEntry({ fromState: "conflict", toState: "continued" }), "en"),
    ).toBe("stopped on a conflict → continued in another action");
  });

  it("lets approval overrides be set for every real kind, never the test one", () => {
    expect(OVERRIDABLE_ACTION_KINDS).toEqual([
      "send-to-environment",
      "continue-conflict",
      "sync-copy",
      "merge-stack-next",
      "rebase-stack-child",
    ]);
  });

  it("shows any kind's warnings and left-out notes apart from its steps", () => {
    const plan = actionPlan({
      kind: "sync-copy",
      steps: [
        { kind: "note", note: "not-sent", detail: "Not synced: portal: no copy in dev." },
        { kind: "push", repositoryId: "repo-backend", fastForward: true, detail: "Push." },
        {
          kind: "note",
          note: "warning",
          repositoryId: "repo-backend",
          detail: "PR #7 is merged already, so a new PR is opened.",
        },
      ],
    });
    expect(planNotes(plan)).toEqual({
      warnings: ["PR #7 is merged already, so a new PR is opened."],
      notSent: ["Not synced: portal: no copy in dev."],
    });
    expect(listedSteps(plan).map(({ detail }) => detail)).toEqual(["Push."]);
  });
});

// Jarvis only: PT's label tables, now MESSAGES functions, walked whole in both languages.
describe("approval display labels", () => {
  const STATES: ActionState[] = [
    "awaiting-approval",
    "approved",
    "running",
    "conflict",
    "succeeded",
    "failed",
    "aborted",
    "continued",
    "rejected",
    "expired",
  ];
  const PLAN_STATES: ActionPlanState[] = ["planned", "confirmed", "expired"];
  const STEPS: ActionStepKind[] = [
    "create-branch",
    "cherry-pick",
    "rebase",
    "push",
    "open-pr",
    "retarget-pr",
    "merge-pr",
    "delete-branch",
    "note",
  ];
  const REFUSALS: ForcePushRefusal[] = [
    "environment-branch",
    "protected-branch",
    "default-branch-unknown",
  ];

  it("has PT's English for every state, step, refusal, route, stack action and decision", () => {
    expect(STATES.map((state) => actionStateLabel(state, "en"))).toEqual([
      "waiting for approval",
      "approved",
      "running",
      "stopped on a conflict",
      "succeeded",
      "failed",
      "aborted",
      "continued in another action",
      "rejected",
      "expired",
    ]);
    expect(PLAN_STATES.map((state) => planStateLabel(state, "en"))).toEqual([
      "planned",
      "confirmed",
      "expired",
    ]);
    expect(STEPS.map((kind) => stepKindLabel(kind, "en"))).toEqual([
      "Create branch",
      "Cherry-pick",
      "Rebase",
      "Push",
      "Open PR",
      "Retarget PR",
      "Merge PR",
      "Delete branch",
      "Note",
    ]);
    expect(REFUSALS.map((refusal) => refusalLabel(refusal, "en"))).toEqual([
      "it is an environment branch",
      "it is protected on GitHub",
      "the default branch is not known until a GitHub sync",
    ]);
    expect([sendRouteLabel("direct-pr", "en"), sendRouteLabel("copy", "en")]).toEqual([
      "Direct PR",
      "Copy branch",
    ]);
    expect(
      (["merge", "retarget", "rebase"] as const).map((each) => stackActionLabel(each, "en")),
    ).toEqual(["Merge", "Retarget only", "Rebase"]);
    expect(
      (["approve", "override", "reject"] as const).map((each) => decisionFailureTitle(each, "en")),
    ).toEqual([
      "Could not approve the request",
      "Could not override the guard",
      "Could not reject the request",
    ]);
    expect(shortSha(null, "en")).toBe("none");
    expect(shortSha("abcdef0123456789", "en")).toBe("abcdef0");
    expect(repositoryLabel(repositories, undefined, "en")).toBe("all repos");
    expect(repositoryLabel(repositories, "repo-gone", "en")).toBe("repo-gone");
  });

  it("has a distinct Arabic form of each", () => {
    const pairs: Array<[string, string]> = [
      ...STATES.map((s): [string, string] => [
        actionStateLabel(s, "en"),
        actionStateLabel(s, "ar"),
      ]),
      ...PLAN_STATES.map((s): [string, string] => [
        planStateLabel(s, "en"),
        planStateLabel(s, "ar"),
      ]),
      ...STEPS.map((s): [string, string] => [stepKindLabel(s, "en"), stepKindLabel(s, "ar")]),
      ...REFUSALS.map((s): [string, string] => [refusalLabel(s, "en"), refusalLabel(s, "ar")]),
    ];
    for (const [en, ar] of pairs) {
      expect(ar).not.toBe("");
      expect(ar).not.toBe(en);
    }
    expect(describeKind("send-to-environment", "ar")).not.toBe("Send to environment");
  });
});
