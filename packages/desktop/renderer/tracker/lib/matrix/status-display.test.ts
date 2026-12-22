// PT lib/matrix/status-display.test.ts. The words moved to MESSAGES (trackerStatusUi), so each
// table is read through a language; the English cases are PT's, the Arabic ones are Jarvis's.
import { describe, expect, it } from "vitest";
import type {
  EnvironmentStatus,
  FeatureKind,
  FeatureState,
  PrOpenFlag,
} from "@jarvis/core/tracker";

import {
  compareStatusSeverity,
  countCommits,
  describeUnknown,
  driftDescription,
  driftLabel,
  flagDescription,
  flagLabel,
  kindLabel,
  STATUS_SEVERITY_ORDER,
  stateLabel,
  statusDescription,
  statusLabel,
  statusSeverity,
} from "./status-display.js";

const EVERY_STATUS: EnvironmentStatus[] = [
  "in",
  "partial",
  "pr-open",
  "blocked-by-stack",
  "missing",
  "held",
  "not-targeted",
  "unknown",
];
const EVERY_FLAG: PrOpenFlag[] = ["conflict", "checks-failing", "review-pending", "draft"];
const EVERY_KIND: FeatureKind[] = ["feature", "bug", "hotfix"];
const EVERY_STATE: FeatureState[] = ["active", "done", "archived"];

describe("status severity", () => {
  it("follows the docs/03 roll-up, worst first", () => {
    expect(STATUS_SEVERITY_ORDER).toEqual([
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

  it("ranks every status, worse ones lower", () => {
    expect(EVERY_STATUS.every((status) => statusSeverity(status) >= 0)).toBe(true);
    expect(statusSeverity("unknown")).toBeLessThan(statusSeverity("missing"));
    expect(statusSeverity("missing")).toBeLessThan(statusSeverity("in"));
  });

  it("sorts a list worst first", () => {
    const sorted = [...EVERY_STATUS].sort(compareStatusSeverity);

    expect(sorted).toEqual(STATUS_SEVERITY_ORDER);
  });
});

describe("status words", () => {
  it("names every status differently, so unknown never reads like in or missing", () => {
    for (const language of ["en", "ar"] as const) {
      const labels = EVERY_STATUS.map((status) => statusLabel(status, language));
      expect(new Set(labels).size).toBe(EVERY_STATUS.length);
    }
    expect(statusLabel("unknown", "en")).toBe("Unknown");
  });

  it("keeps PT's English labels and descriptions", () => {
    expect(EVERY_STATUS.map((status) => statusLabel(status, "en"))).toEqual([
      "In",
      "Partly in",
      "PR open",
      "Blocked by stack",
      "Missing",
      "Held",
      "Not targeted",
      "Unknown",
    ]);
    expect(statusDescription("in", "en")).toBe("All of its changes are in the environment branch");
    expect(statusDescription("unknown", "en")).toBe("Couldn’t be told, so never shown as in");
  });

  it("names every PR flag", () => {
    expect(Object.fromEntries(EVERY_FLAG.map((flag) => [flag, flagLabel(flag, "en")]))).toEqual({
      conflict: "conflict",
      "checks-failing": "checks failing",
      "review-pending": "review pending",
      draft: "draft",
    });
    expect(flagDescription("conflict", "en")).toBe("The PR has a merge conflict");
  });

  it("names drift, kinds and states", () => {
    expect(driftLabel("en")).toBe("drift");
    expect(driftDescription("en")).toBe("An environment copy is behind the branch it copies");
    expect(EVERY_KIND.map((kind) => kindLabel(kind, "en"))).toEqual(["Feature", "Bug", "Hotfix"]);
    expect(EVERY_STATE.map((state) => stateLabel(state, "en"))).toEqual([
      "Active",
      "Done",
      "Archived",
    ]);
  });

  it("has an Arabic word for each, never the English one", () => {
    const pairs: Array<[string, string]> = [
      ...EVERY_STATUS.map((s): [string, string] => [statusLabel(s, "en"), statusLabel(s, "ar")]),
      ...EVERY_STATUS.map((s): [string, string] => [
        statusDescription(s, "en"),
        statusDescription(s, "ar"),
      ]),
      ...EVERY_FLAG.map((f): [string, string] => [flagLabel(f, "en"), flagLabel(f, "ar")]),
      ...EVERY_FLAG.map((f): [string, string] => [
        flagDescription(f, "en"),
        flagDescription(f, "ar"),
      ]),
      ...EVERY_KIND.map((k): [string, string] => [kindLabel(k, "en"), kindLabel(k, "ar")]),
      ...EVERY_STATE.map((s): [string, string] => [stateLabel(s, "en"), stateLabel(s, "ar")]),
      [driftLabel("en"), driftLabel("ar")],
      [driftDescription("en"), driftDescription("ar")],
    ];
    for (const [en, ar] of pairs) {
      expect(ar).not.toBe("");
      expect(ar).not.toBe(en);
    }
  });
});

describe("why a status is unknown", () => {
  it("words each reason", () => {
    expect(describeUnknown({ reason: "unreadable", branchName: "feature/x" }, "en")).toBe(
      "Couldn't read feature/x",
    );
    expect(
      describeUnknown(
        { reason: "unreadable", branchName: "feature/x", detail: "no-boundary" },
        "en",
      ),
    ).toBe("Couldn't read feature/x (no-boundary)");
    expect(describeUnknown({ reason: "no-commits", branchName: "feature/x" }, "en")).toBe(
      "feature/x has no commits of its own",
    );
    expect(describeUnknown({ reason: "unknown-commits", branchName: "feature/x" }, "en")).toBe(
      "Some commits of feature/x can't be told",
    );
  });

  it("keeps the branch name in the Arabic line", () => {
    const line = describeUnknown({ reason: "no-commits", branchName: "feature/x" }, "ar");
    expect(line).toContain("feature/x");
    expect(line).not.toContain("has no commits");
  });
});

describe("commit counts", () => {
  it("says 1 commit or n commits", () => {
    expect(countCommits(1, "en")).toBe("1 commit");
    expect(countCommits(3, "en")).toBe("3 commits");
  });

  it("counts in Arabic with the dual and plural forms and Arabic digits", () => {
    expect(countCommits(1, "ar")).toBe("إيداع واحد");
    expect(countCommits(2, "ar")).toBe("إيداعان");
    expect(countCommits(3, "ar")).toBe("٣ إيداعات");
    expect(countCommits(12, "ar")).toBe("١٢ إيداعًا");
  });
});
