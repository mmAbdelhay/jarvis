// PT lib/feature/correction-display.test.ts, with the Arabic beside PT's English.
import { describe, expect, it } from "vitest";

import { featureSummary } from "../../__fixtures__/fake-tracker.js";
import { describeCorrectionError, describeRelease, describeUnlink } from "./correction-display.js";

describe("describeCorrectionError", () => {
  it("names the action and passes core’s words through", () => {
    expect(
      describeCorrectionError(
        "link",
        {
          kind: "conflict",
          message: "F-0001 is archived; nothing is linked to an archived feature.",
        },
        false,
        "en",
      ),
    ).toBe("Couldn't link: F-0001 is archived; nothing is linked to an archived feature.");
    expect(
      describeCorrectionError("edit", { kind: "validation", message: "Enter a title" }, true, "en"),
    ).toBe("Couldn't save the changes: Enter a title The page was reloaded.");
  });

  it("says plainly when the feature is gone or the tracker is closed", () => {
    expect(
      describeCorrectionError(
        "hold",
        { kind: "not-found", message: "x", entity: "feature" },
        false,
        "en",
      ),
    ).toBe("Couldn't set the hold: this feature is gone.");
    expect(
      describeCorrectionError("archive", { kind: "service-closed", message: "x" }, false, "en"),
    ).toBe("Couldn't archive: the tracker is closed.");
  });

  it("keeps core's words for something else not found", () => {
    expect(
      describeCorrectionError(
        "unlink",
        {
          kind: "not-found",
          message: 'backend has no tracked branch "x".',
          entity: "tracked branch",
        },
        false,
        "en",
      ),
    ).toBe('Couldn\'t unlink: backend has no tracked branch "x".');
  });

  it("words every action in Arabic, keeping core's message", () => {
    const actions = ["edit", "hold", "release", "unlink", "link", "archive"] as const;
    const error = { kind: "other" as const, message: "Disk full" };
    for (const action of actions) {
      const ar = describeCorrectionError(action, error, true, "ar");
      expect(ar).toContain("Disk full");
      expect(ar).not.toContain("Couldn't");
      expect(ar).not.toContain("reloaded");
    }
  });
});

describe("unlink and release lines", () => {
  const feature = featureSummary();

  it("says when there was nothing to remove, and that the unlink is still remembered", () => {
    expect(describeUnlink("feature/x", "F-0001", { feature, removed: true }, "en")).toMatch(
      /^Unlinked feature\/x from F-0001\./u,
    );
    expect(describeUnlink("feature/x", "F-0001", { feature, removed: false }, "en")).toMatch(
      /wasn't in F-0001 any more; the unlink is still remembered/u,
    );
  });

  it("says when there was no hold to release", () => {
    expect(describeRelease("dev", { feature, released: true }, "en")).toBe(
      "Released the hold on dev.",
    );
    expect(describeRelease("dev", { feature, released: false }, "en")).toBe(
      "There was no hold on dev any more.",
    );
  });

  it("isolates the branch, feature and environment names in Arabic", () => {
    const line = describeUnlink("feature/x", "F-0001", { feature, removed: true }, "ar");
    expect(line).toContain("⁨feature/x⁩");
    expect(line).toContain("⁨F-0001⁩");
    expect(describeRelease("dev", { feature, released: false }, "ar")).toContain("⁨dev⁩");
  });
});
