// PT lib/approvals/conflict-display.test.ts. The words moved to MESSAGES (trackerApprovalsUi), so
// each function that returns text takes the language last; the English cases are PT's, unchanged.
import { describe, expect, it } from "vitest";

import { conflictDetails } from "../../__fixtures__/action-fixtures.js";
import {
  conflictsInEnvironment,
  conflictsOfAction,
  describeAbortError,
  describeConflictedPick,
  describeContinueError,
  describeRemainingPicks,
} from "./conflict-display.js";

describe("conflict display", () => {
  it("says which pick conflicted and how many are left after it", () => {
    expect(describeConflictedPick(conflictDetails(), "en")).toBe(
      "Cherry-picking c0ffee1 onto feature/login--dev conflicts.",
    );
    expect(describeRemainingPicks(conflictDetails(), "en")).toBe("1 commit left to pick after it");
    expect(
      describeRemainingPicks(
        conflictDetails({
          remainingPicks: [
            { sha: "a".repeat(40), subject: "One" },
            { sha: "b".repeat(40), subject: "Two" },
          ],
        }),
        "en",
      ),
    ).toBe("2 commits left to pick after it");
    expect(describeRemainingPicks(conflictDetails({ remainingPicks: [] }), "en")).toBeNull();
  });

  it("picks an action's conflicts, and a feature's in one environment", () => {
    const backend = conflictDetails();
    const portal = conflictDetails({ repositoryId: "repo-portal", environment: "uat" });
    const other = conflictDetails({ actionId: "action-2", featureId: "F-0002" });

    expect(conflictsOfAction([backend, portal, other], "action-1")).toEqual([backend, portal]);
    expect(conflictsInEnvironment([backend, portal, other], "F-0001", "dev")).toEqual([backend]);
    expect(conflictsInEnvironment([backend, portal, other], "F-0001", "uat")).toEqual([portal]);
  });

  it("words a failed continue or abort, saying the tracker is closed when it is", () => {
    expect(
      describeContinueError({ kind: "conflict", message: "backend: it isn't resolved yet." }, "en"),
    ).toBe("Couldn't plan the continue: backend: it isn't resolved yet.");
    expect(describeAbortError({ kind: "service-closed", message: "closed" }, "en")).toBe(
      "Couldn't abort: the tracker is closed.",
    );
  });
});
