import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type FeatureStoreSeed, seedFeatureStore } from "../__fixtures__/feature-store.js";
import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";

import {
  getMember,
  isManuallyUnlinked,
  setAutomaticMember,
  setManualMember,
  unlinkManually,
} from "./feature-members.js";
import { createFeature, mergeFeatures } from "./features.js";
import {
  acceptSuggestion,
  dismissSuggestion,
  getSuggestion,
  listSuggestions,
  openSuggestion,
  type SuggestionInput,
  withdrawSuggestion,
} from "./grouping-suggestions.js";
import { listEvidence } from "./link-evidence.js";

const first = new Date("2026-11-01T10:00:00.000Z");
const second = new Date("2026-11-02T10:00:00.000Z");
const third = new Date("2026-11-03T10:00:00.000Z");

describe("grouping suggestions store", () => {
  let store: TestDatabase;
  let seed: FeatureStoreSeed;
  let input: SuggestionInput;

  beforeEach(async () => {
    store = await createTestDatabase();
    seed = seedFeatureStore(store.database);
    seed.track(seed.repositoryId, "feature/login", "feature/login-dev", "feature/base");
    seed.track(seed.otherRepositoryId, "feature/login");
    createFeature(store.database, { source: "auto", title: "Login", kind: "feature" }, first);
    createFeature(store.database, { source: "auto", title: "Login dev", kind: "feature" }, first);
    setAutomaticMember(
      store.database,
      {
        repositoryId: seed.repositoryId,
        branchName: "feature/login",
        featureId: "F-0001",
        role: "main",
      },
      first,
    );
    setAutomaticMember(
      store.database,
      {
        repositoryId: seed.repositoryId,
        branchName: "feature/login-dev",
        featureId: "F-0002",
        role: "main",
      },
      first,
    );
    input = {
      repositoryId: seed.repositoryId,
      branchName: "feature/login-dev",
      target: { type: "feature", featureId: "F-0001" },
      role: "env-copy",
      forEnvironment: "dev",
      sourceBranch: "feature/login",
      kind: "env-suffix-name",
      confidence: "medium",
      detail: "feature/login plus -dev",
    };
  });

  afterEach(async () => {
    await store.close();
  });

  const open = (changes: Partial<SuggestionInput> = {}, at = first) => {
    const result = openSuggestion(store.database, { ...input, ...changes }, at);
    if (result.outcome !== "opened") {
      throw new Error(`Expected the suggestion to open, got ${result.reason}`);
    }
    return result;
  };

  describe("pointless targets", () => {
    const base = { repositoryId: "", branchName: "feature/base" };

    beforeEach(() => {
      base.repositoryId = seed.repositoryId;
    });

    const placeBase = (): void => {
      setAutomaticMember(store.database, { ...base, featureId: "F-0001", role: "main" }, first);
    };

    const toLogin = (): Partial<SuggestionInput> => ({
      ...base,
      target: { type: "branch", repositoryId: seed.repositoryId, branchName: "feature/login" },
      role: "main",
      forEnvironment: null,
      sourceBranch: null,
      kind: "same-pr-title",
    });

    it.each<[string, () => Partial<SuggestionInput>, () => void]>([
      ["a feature", () => ({ target: { type: "feature", featureId: "F-0002" } }), () => {}],
      ["a branch's feature", toLogin, placeBase],
    ])("opens nothing when the branch is already in %s", (_label, changes, arrange) => {
      arrange();

      expect(openSuggestion(store.database, { ...input, ...changes() }, first)).toEqual({
        outcome: "skipped",
        reason: "already-member",
      });
      expect(listSuggestions(store.database)).toEqual([]);
    });

    it.each<[string, () => Partial<SuggestionInput>, string]>([
      ["a feature", () => ({}), "feature/login-dev"],
      ["a branch's feature", toLogin, "feature/base"],
    ])("opens nothing when the branch was unlinked from %s", (_label, changes, branchName) => {
      unlinkManually(
        store.database,
        { repositoryId: seed.repositoryId, branchName },
        "F-0001",
        first,
      );

      expect(openSuggestion(store.database, { ...input, ...changes() }, first)).toEqual({
        outcome: "skipped",
        reason: "manually-unlinked",
      });
      expect(listSuggestions(store.database)).toEqual([]);
    });
  });

  describe("opening", () => {
    it("opens a suggestion and reads it back", () => {
      const { suggestion, raised } = open();

      expect(raised).toBe(true);
      expect(suggestion).toEqual({
        id: 1,
        repositoryId: seed.repositoryId,
        branchName: "feature/login-dev",
        target: { type: "feature", featureId: "F-0001" },
        role: "env-copy",
        forEnvironment: "dev",
        sourceBranch: "feature/login",
        parentBranch: null,
        kind: "env-suffix-name",
        confidence: "medium",
        detail: "feature/login plus -dev",
        state: "open",
        createdAt: first.toISOString(),
        decidedAt: null,
      });
      expect(getSuggestion(store.database, 1)).toEqual(suggestion);
      expect(listSuggestions(store.database, { state: "open" })).toEqual([suggestion]);
    });

    it("opens one with a branch in another repo as the target", () => {
      const { suggestion } = open({
        repositoryId: seed.otherRepositoryId,
        branchName: "feature/login",
        target: { type: "branch", repositoryId: seed.repositoryId, branchName: "feature/login" },
        role: "main",
        forEnvironment: null,
        sourceBranch: null,
        kind: "cross-repo-branch-name",
      });

      expect(suggestion.target).toEqual({
        type: "branch",
        repositoryId: seed.repositoryId,
        branchName: "feature/login",
      });
    });

    it("refreshes an open suggestion instead of raising it again", () => {
      open();

      const again = open({ detail: "newer detail", confidence: "weak" }, second);

      expect(again.raised).toBe(false);
      expect(again.suggestion).toMatchObject({
        id: 1,
        detail: "newer detail",
        confidence: "weak",
        createdAt: first.toISOString(),
      });
      expect(listSuggestions(store.database)).toHaveLength(1);
    });

    it("targets the survivor when given a merged feature", () => {
      seed.track(seed.repositoryId, "feature/x");
      createFeature(store.database, { source: "auto", title: "X", kind: "feature" }, first);
      mergeFeatures(store.database, "F-0001", "F-0003", first);

      expect(open({ target: { type: "feature", featureId: "F-0003" } }).suggestion.target).toEqual({
        type: "feature",
        featureId: "F-0001",
      });
    });

    it.each<[string, Partial<SuggestionInput>]>([
      ["a manual kind", { kind: "manual" as never }],
      ["an untracked branch", { branchName: "feature/unknown" }],
      ["an unknown target feature", { target: { type: "feature", featureId: "F-0042" } }],
      [
        "an untracked target branch",
        { target: { type: "branch", repositoryId: "r", branchName: "feature/unknown" } },
      ],
      [
        "the branch as its own target",
        { target: { type: "branch", repositoryId: "", branchName: "feature/login-dev" } },
      ],
      [
        "a stack suggestion without a parent",
        { role: "stack", forEnvironment: null, sourceBranch: null },
      ],
      ["an unknown environment", { forEnvironment: "qa" }],
    ])("refuses %s", (_label, changes) => {
      const target = changes.target;
      if (target?.type === "branch" && target.repositoryId !== "r") {
        target.repositoryId = seed.repositoryId;
      }
      expect(() => open(changes)).toThrow(/Refusing/u);
      expect(listSuggestions(store.database)).toEqual([]);
    });
  });

  describe("dismissal memory", () => {
    it("dismisses a suggestion and never raises it again", () => {
      open();

      expect(dismissSuggestion(store.database, 1, second)).toMatchObject({
        outcome: "dismissed",
        suggestion: { state: "dismissed", decidedAt: second.toISOString() },
      });

      const again = open({ detail: "found again" }, third);
      expect(again.raised).toBe(false);
      expect(again.suggestion).toMatchObject({
        state: "dismissed",
        detail: "feature/login plus -dev",
      });
      expect(listSuggestions(store.database, { state: "open" })).toEqual([]);
    });

    it("still raises the same branch and target for another kind", () => {
      open();
      dismissSuggestion(store.database, 1, second);

      expect(open({ kind: "same-pr-title" }, third).raised).toBe(true);
    });

    it("remembers a dismissal across a merge of the target", () => {
      createFeature(store.database, { source: "auto", title: "Older", kind: "feature" }, first);
      open({ target: { type: "feature", featureId: "F-0003" } });
      dismissSuggestion(store.database, 1, second);
      mergeFeatures(store.database, "F-0001", "F-0003", second);

      expect(open({ target: { type: "feature", featureId: "F-0001" } }, third).raised).toBe(false);
    });

    it("reports a dismissal of an unknown or decided suggestion", () => {
      expect(dismissSuggestion(store.database, 99, second)).toEqual({ outcome: "not-found" });
      open();
      dismissSuggestion(store.database, 1, second);
      expect(dismissSuggestion(store.database, 1, third)).toMatchObject({ outcome: "not-open" });
      expect(getSuggestion(store.database, 1)?.decidedAt).toBe(second.toISOString());
    });
  });

  describe("accepting", () => {
    it("links the branch manually with the suggestion as evidence", () => {
      open();

      const result = acceptSuggestion(store.database, 1, second);

      expect(result).toMatchObject({
        outcome: "accepted",
        suggestion: { state: "accepted", decidedAt: second.toISOString() },
        member: {
          featureId: "F-0001",
          role: "env-copy",
          forEnvironment: "dev",
          sourceBranch: "feature/login",
          source: "manual",
        },
      });
      expect(getMember(store.database, seed.repositoryId, "feature/login-dev")).toMatchObject({
        featureId: "F-0001",
        source: "manual",
      });
      expect(listEvidence(store.database, "F-0001")).toMatchObject([
        {
          branchName: "feature/login-dev",
          source: "manual",
          kind: "env-suffix-name",
          confidence: "medium",
          detail: "feature/login plus -dev",
        },
      ]);
    });

    it("links into the feature the target branch is in", () => {
      open({
        repositoryId: seed.otherRepositoryId,
        branchName: "feature/login",
        target: { type: "branch", repositoryId: seed.repositoryId, branchName: "feature/login" },
        role: "main",
        forEnvironment: null,
        sourceBranch: null,
        kind: "cross-repo-branch-name",
      });

      expect(acceptSuggestion(store.database, 1, second)).toMatchObject({
        outcome: "accepted",
        member: { featureId: "F-0001", repositoryId: seed.otherRepositoryId },
      });
    });

    it("reports a target branch that is in no feature, changing nothing", () => {
      seed.track(seed.repositoryId, "feature/loose");
      open({
        target: { type: "branch", repositoryId: seed.repositoryId, branchName: "feature/loose" },
      });

      expect(acceptSuggestion(store.database, 1, second)).toMatchObject({
        outcome: "target-unplaced",
      });
      expect(getSuggestion(store.database, 1)?.state).toBe("open");
    });

    it("refuses a target branch that has since moved into a feature the user unlinked it from", () => {
      const other = { repositoryId: seed.otherRepositoryId, branchName: "feature/login" };
      open({
        ...other,
        target: { type: "branch", repositoryId: seed.repositoryId, branchName: "feature/base" },
        role: "main",
        forEnvironment: null,
        sourceBranch: null,
        kind: "cross-repo-branch-name",
      });
      unlinkManually(store.database, other, "F-0001", first);
      setAutomaticMember(
        store.database,
        {
          repositoryId: seed.repositoryId,
          branchName: "feature/base",
          featureId: "F-0001",
          role: "main",
        },
        first,
      );

      expect(acceptSuggestion(store.database, 1, second)).toMatchObject({
        outcome: "manually-unlinked",
        suggestion: { id: 1, state: "open" },
      });
      expect(getSuggestion(store.database, 1)?.state).toBe("open");
      expect(getMember(store.database, seed.otherRepositoryId, "feature/login")).toBeUndefined();
      expect(isManuallyUnlinked(store.database, other, "F-0001")).toBe(true);
    });

    it("reports an unknown or decided suggestion", () => {
      expect(acceptSuggestion(store.database, 99, second)).toEqual({ outcome: "not-found" });
      open();
      acceptSuggestion(store.database, 1, second);
      expect(acceptSuggestion(store.database, 1, third)).toMatchObject({ outcome: "not-open" });
    });

    it("wins over an earlier manual placement because the user chose it", () => {
      setManualMember(
        store.database,
        {
          repositoryId: seed.repositoryId,
          branchName: "feature/login-dev",
          featureId: "F-0002",
          role: "main",
        },
        first,
      );
      open();

      acceptSuggestion(store.database, 1, second);

      expect(getMember(store.database, seed.repositoryId, "feature/login-dev")?.featureId).toBe(
        "F-0001",
      );
    });
  });

  describe("withdrawing", () => {
    it("deletes an open suggestion whose evidence is gone, but never a dismissed one", () => {
      open();
      open({ kind: "same-pr-title" });
      dismissSuggestion(store.database, 2, second);

      expect(withdrawSuggestion(store.database, 1)).toBe(true);
      expect(withdrawSuggestion(store.database, 2)).toBe(false);
      expect(listSuggestions(store.database).map(({ id }) => id)).toEqual([2]);
    });
  });

  it("hides a row whose required fields are damaged", () => {
    open();
    store.database.exec("PRAGMA ignore_check_constraints = ON");
    store.database.exec(`UPDATE grouping_suggestions SET state = 'snoozed'`);
    store.database.exec("PRAGMA ignore_check_constraints = OFF");

    expect(getSuggestion(store.database, 1)).toBeUndefined();
    expect(listSuggestions(store.database)).toEqual([]);
  });
});
