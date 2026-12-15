// PT lib/feature/feature-edit.test.ts; the two worded results take the language.
import { describe, expect, it } from "vitest";

import { featureSummary } from "../../__fixtures__/fake-tracker.js";
import {
  changedSinceOpened,
  editDiff,
  editFieldOf,
  firstEditError,
  formFromFeature,
  selectedTargets,
  snapshotOf,
  toggleTarget,
  validateEditForm,
} from "./feature-edit.js";

const NAMES = ["dev", "uat", "master"];

describe("formFromFeature", () => {
  it('starts "all" with every box ticked, ready to narrow down', () => {
    const form = formFromFeature(featureSummary({ targetEnvironments: "all" }), NAMES);

    expect(form.allTargets).toBe(true);
    expect(form.targets).toEqual(NAMES);
  });

  it("keeps only targets the settings know, in promotion order", () => {
    const form = formFromFeature(
      featureSummary({ targetEnvironments: ["master", "staging", "dev"] }),
      NAMES,
    );

    expect(form.allTargets).toBe(false);
    expect(form.targets).toEqual(["dev", "master"]);
  });
});

describe("target selection", () => {
  it("ticks and unticks in promotion order", () => {
    expect(toggleTarget(["master"], "dev", true, NAMES)).toEqual(["dev", "master"]);
    expect(toggleTarget(["dev", "master"], "dev", false, NAMES)).toEqual(["master"]);
  });

  it('reads "all" or the ticked list', () => {
    expect(selectedTargets({ allTargets: true, targets: ["dev"] }, NAMES)).toBe("all");
    expect(selectedTargets({ allTargets: false, targets: ["uat", "dev"] }, NAMES)).toEqual([
      "dev",
      "uat",
    ]);
  });
});

describe("editDiff", () => {
  const feature = featureSummary({
    title: "Login page",
    kind: "feature",
    targetEnvironments: ["dev", "uat"],
    notes: "Old notes",
  });

  it("sends nothing when nothing changed", () => {
    expect(editDiff(feature, formFromFeature(feature, NAMES), NAMES)).toEqual({});
  });

  it("sends only the changed fields, the title trimmed", () => {
    const form = {
      ...formFromFeature(feature, NAMES),
      title: "  Login screen ",
      kind: "bug" as const,
    };

    expect(editDiff(feature, form, NAMES)).toEqual({ title: "Login screen", kind: "bug" });
  });

  it("counts a reordered target list as no change, and a switch to all as one", () => {
    const reordered = { ...formFromFeature(feature, NAMES), targets: ["uat", "dev"] };
    const all = { ...formFromFeature(feature, NAMES), allTargets: true };

    expect(editDiff(feature, reordered, NAMES)).toEqual({});
    expect(editDiff(feature, all, NAMES)).toEqual({ targetEnvironments: "all" });
  });

  it("sends a narrowed list in promotion order", () => {
    const form = { ...formFromFeature(feature, NAMES), targets: ["master", "dev"] };

    expect(editDiff(feature, form, NAMES)).toEqual({ targetEnvironments: ["dev", "master"] });
  });

  it("doesn't count a target the settings no longer know as a change on its own", () => {
    const withUnknown = featureSummary({ ...feature, targetEnvironments: ["dev", "staging"] });

    expect(editDiff(withUnknown, formFromFeature(withUnknown, NAMES), NAMES)).toEqual({});
  });

  it("sends notes as typed, cleared ones too", () => {
    const form = { ...formFromFeature(feature, NAMES), notes: "" };

    expect(editDiff(feature, form, NAMES)).toEqual({ notes: "" });
  });
});

describe("editDiff against the opening snapshot", () => {
  const opened = snapshotOf(
    featureSummary({ title: "Login page", kind: "feature", notes: "", kindGuessed: true }),
  );

  it("confirms a guessed kind the user picked again, and leaves an untouched one alone", () => {
    const form = formFromFeature(opened, NAMES);

    expect(editDiff(opened, form, NAMES)).toEqual({});
    expect(editDiff(opened, { ...form, kindTouched: true }, NAMES)).toEqual({ kind: "feature" });
    expect(
      editDiff({ ...opened, kindGuessed: false }, { ...form, kindTouched: true }, NAMES),
    ).toEqual({});
  });

  it("names the fields the user changed that also changed in the live feature", () => {
    const live = { ...opened, title: "Auto title", notes: "Theirs" };
    const form = { ...formFromFeature(opened, NAMES), notes: "Mine" };
    const edit = editDiff(opened, form, NAMES);

    expect(edit).toEqual({ notes: "Mine" });
    expect(changedSinceOpened(opened, live, edit, NAMES, "en")).toEqual(["notes"]);
    expect(changedSinceOpened(opened, opened, edit, NAMES, "en")).toEqual([]);
    expect(changedSinceOpened(opened, live, edit, NAMES, "ar")).not.toEqual(["notes"]);
  });

  it("sends an empty target list", () => {
    const form = { ...formFromFeature(opened, NAMES), allTargets: false, targets: [] };

    expect(editDiff(opened, form, NAMES)).toEqual({ targetEnvironments: [] });
  });
});

describe("validateEditForm", () => {
  const form = formFromFeature(featureSummary(), NAMES);

  it("wants a title, and allows targeting no environment", () => {
    expect(
      validateEditForm({ ...form, title: "  ", allTargets: false, targets: [] }, "en"),
    ).toEqual({
      title: "Enter a title.",
    });
    expect(validateEditForm({ ...form, allTargets: false, targets: [] }, "en")).toEqual({});
    expect(validateEditForm(form, "en")).toEqual({});
    expect(validateEditForm({ ...form, title: "" }, "ar").title).not.toBe("Enter a title.");
  });

  it("finds the first field in error in form order", () => {
    expect(firstEditError({ notes: "x", title: "y" })).toBe("title");
    expect(firstEditError({})).toBeNull();
  });
});

describe("editFieldOf", () => {
  it("maps core's validation fields to the form's", () => {
    expect(editFieldOf({ kind: "validation", message: "x", field: "title" })).toBe("title");
    expect(editFieldOf({ kind: "validation", message: "x", field: "targetEnvironments.1" })).toBe(
      "targets",
    );
    expect(editFieldOf({ kind: "validation", message: "x", field: "" })).toBeNull();
    expect(editFieldOf({ kind: "conflict", message: "x", field: "title" })).toBeNull();
  });
});
