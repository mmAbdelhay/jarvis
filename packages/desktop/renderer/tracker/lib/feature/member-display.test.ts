// PT lib/feature/member-display.test.ts, the part P3 T1 needs (`describeRole`, used by
// attention-display); the rest of the file and its cases come with the feature screen (T3).
import { describe, expect, it } from "vitest";
import type { FeatureMember } from "@jarvis/core/tracker";

import { describeRole } from "./member-display.js";

const member = (overrides: Partial<FeatureMember> = {}): FeatureMember => ({
  featureId: "F-0001",
  repositoryId: "repo-backend",
  branchName: "feature/login",
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: "2026-11-01T10:00:00.000Z",
  ...overrides,
});

describe("describeRole", () => {
  it("words each role with what it records", () => {
    expect(describeRole(member(), "en")).toBe("Main");
    expect(
      describeRole(
        member({ role: "env-copy", forEnvironment: "uat", sourceBranch: "feature/login" }),
        "en",
      ),
    ).toBe("Copy for uat of feature/login");
    expect(describeRole(member({ role: "env-copy" }), "en")).toBe(
      "Copy for an unknown environment of an unknown branch",
    );
    expect(describeRole(member({ role: "stack", parentBranch: "feature/base" }), "en")).toBe(
      "Stack on feature/base",
    );
    expect(describeRole(member({ role: "stack" }), "en")).toBe("Stack on an unknown parent");
  });

  it("words each role in Arabic, keeping the branch names", () => {
    expect(describeRole(member(), "ar")).not.toBe("Main");
    const copy = describeRole(
      member({ role: "env-copy", forEnvironment: "uat", sourceBranch: "feature/login" }),
      "ar",
    );
    expect(copy).toContain("uat");
    expect(copy).toContain("feature/login");
    expect(copy).not.toContain("Copy for");
    expect(describeRole(member({ role: "stack" }), "ar")).not.toContain("unknown");
  });
});
