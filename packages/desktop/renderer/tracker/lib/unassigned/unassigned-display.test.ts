// PT lib/unassigned/unassigned-display.test.ts. The words moved to MESSAGES (trackerUnassignedUi),
// so each function that returns text takes the language last; the English cases are PT's,
// unchanged. The Arabic cases are Jarvis's: counted nouns and Arabic digits.
import { describe, expect, it } from "vitest";

import { featureSummary, repository } from "../../__fixtures__/fake-tracker.js";
import {
  branchKey,
  describeCreateError,
  describeLinkError,
  describeLinkOutcome,
  describeSelection,
  memberReference,
  searchFeatures,
  shortSha,
  summariseLinks,
  titleFromBranch,
} from "./unassigned-display.js";

describe("branchKey", () => {
  it("tells apart branches whose repo and name would join the same way", () => {
    expect(branchKey({ repositoryId: "a:b", name: "c" })).not.toBe(
      branchKey({ repositoryId: "a", name: "b:c" }),
    );
  });
});

describe("memberReference", () => {
  it("writes owner/name:branch", () => {
    expect(memberReference(repository(), "feature/login")).toBe("acme/backend:feature/login");
  });

  it("is null when the repo is unknown", () => {
    expect(memberReference(undefined, "feature/login")).toBeNull();
  });
});

describe("shortSha", () => {
  it("keeps 7 characters", () => {
    expect(shortSha("abcdef1234567890")).toBe("abcdef1");
  });
});

describe("titleFromBranch", () => {
  it.each([
    ["feature/login-page", "Login page"],
    ["hotfix/JIRA_12_fix.cart", "JIRA 12 fix cart"],
    ["main-menu", "Main menu"],
    ["feature/", ""],
    ["feature/---", ""],
  ])("%s → %s", (branchName, title) => {
    expect(titleFromBranch(branchName)).toBe(title);
  });
});

describe("describeSelection", () => {
  it("counts the selection", () => {
    expect(describeSelection(3, "en")).toBe("3 selected");
  });

  it("counts it in Arabic digits in Arabic", () => {
    expect(describeSelection(3, "ar")).toContain("٣");
    expect(describeSelection(3, "ar")).not.toMatch(/[0-9]/);
  });
});

describe("errors", () => {
  it("words a failed create and a failed link", () => {
    expect(describeCreateError({ kind: "validation", message: "Enter a title" }, false, "en")).toBe(
      "Couldn't create the feature: Enter a title",
    );
    expect(describeLinkError({ kind: "conflict", message: "F-0002 is archived." }, "en")).toBe(
      "Couldn't link: F-0002 is archived.",
    );
  });

  it("says the tracker is closed", () => {
    const closed = { kind: "service-closed" as const, message: "closed" };
    expect(describeCreateError(closed, false, "en")).toBe(
      "Couldn't create the feature: the tracker is closed.",
    );
    expect(describeLinkError(closed, "en")).toBe("Couldn't link: the tracker is closed.");
  });

  it("says the list was reloaded when it was", () => {
    expect(describeCreateError({ kind: "conflict", message: "Taken." }, true, "en")).toBe(
      "Couldn't create the feature: Taken. The list was reloaded.",
    );
  });

  it("words them in Arabic, keeping core's message", () => {
    const text = describeCreateError({ kind: "conflict", message: "Taken." }, true, "ar");
    expect(text).toContain("Taken.");
    expect(text).not.toContain("Couldn't");
    expect(describeLinkError({ kind: "other", message: "boom" }, "ar")).toContain("boom");
  });
});

describe("summariseLinks", () => {
  const linked = { repositoryLabel: "backend", branchName: "feature/a", error: null };
  const failed = { repositoryLabel: "portal", branchName: "feature/b", error: "Couldn't link: x" };

  it("says all linked only when none failed", () => {
    expect(summariseLinks([linked, linked], "F-0001", "en")).toBe("Linked 2 branches to F-0001.");
    expect(summariseLinks([linked], "F-0001", "en")).toBe("Linked 1 branch to F-0001.");
  });

  it("counts a partial failure", () => {
    expect(summariseLinks([linked, failed, failed], "F-0001", "en")).toBe(
      "Linked 1 of 3 branches to F-0001; 2 failed.",
    );
  });

  it("says nothing was linked when all failed", () => {
    expect(summariseLinks([failed], "F-0001", "en")).toBe(
      "Nothing was linked to F-0001: 1 branch failed.",
    );
  });

  it("describes each branch", () => {
    expect(describeLinkOutcome(linked, "en")).toBe("backend feature/a: linked");
    expect(describeLinkOutcome(failed, "en")).toBe("portal feature/b: Couldn't link: x");
  });

  it("counts in Arabic digits and isolates the feature id in Arabic", () => {
    const text = summariseLinks(
      Array.from({ length: 12 }, () => linked),
      "F-0001",
      "ar",
    );
    expect(text).toContain("١٢");
    expect(text).toContain("⁨F-0001⁩");
    expect(text).not.toMatch(/[0-9](?![^⁨]*⁩)/);
    expect(describeLinkOutcome(linked, "ar")).toContain("⁨feature/a⁩");
  });
});

describe("searchFeatures", () => {
  const features = [
    featureSummary({ id: "F-0001", title: "Login page" }),
    featureSummary({ id: "F-0012", title: "Checkout" }),
  ];

  it("matches id or title, ignoring case", () => {
    expect(searchFeatures(features, "f-0012").map(({ id }) => id)).toEqual(["F-0012"]);
    expect(searchFeatures(features, " LOGIN ").map(({ id }) => id)).toEqual(["F-0001"]);
  });

  it("lists all for an empty search", () => {
    expect(searchFeatures(features, "  ")).toHaveLength(2);
  });
});
