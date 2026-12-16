import { dirname } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Environment } from "@jarvis/core/tracker";

import { type FeatureStoreSeed, seedFeatureStore } from "../__fixtures__/feature-store.js";
import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";
import { openDatabase } from "../store/database.js";

import { renameEnvironment, replaceEnvironments } from "./environments.js";
import {
  getMember,
  isManuallyUnlinked,
  listMembers,
  setAutomaticMember,
  setManualMember,
  unlinkManually,
} from "./feature-members.js";
import {
  applyAutomaticFeatureUpdate,
  applyAutomaticStateChanges,
  applyManualFeatureUpdate,
  archiveFeature,
  createFeature,
  type FeatureCreation,
  getFeature,
  listFeatures,
  mergeFeatures,
  releaseFeatureHold,
  resolveFeatureId,
  setFeatureHold,
} from "./features.js";
import {
  getSuggestion,
  listSuggestions,
  openSuggestion,
  type OpenSuggestionResult,
} from "./grouping-suggestions.js";
import { listEvidence } from "./link-evidence.js";
import { defaultWorkspaceId, insertWorkspace } from "./workspaces.js";

const created = new Date("2026-11-01T10:00:00.000Z");
const later = new Date("2026-11-02T10:00:00.000Z");
const latest = new Date("2026-11-03T10:00:00.000Z");

const automatic: FeatureCreation = { source: "auto", title: "Add login", kind: "feature" };

const suggestionOf = (result: OpenSuggestionResult) => {
  if (result.outcome !== "opened") {
    throw new Error(`Expected the suggestion to open, got ${result.reason}`);
  }
  return result.suggestion;
};

describe("features store", () => {
  let store: TestDatabase;
  let seed: FeatureStoreSeed;

  beforeEach(async () => {
    store = await createTestDatabase();
    seed = seedFeatureStore(store.database);
  });

  afterEach(async () => {
    await store.close();
  });

  const create = (creation: Partial<FeatureCreation> = {}, at = created) =>
    createFeature(store.database, { ...automatic, ...creation }, at);

  const writeUnchecked = (sql: string): void => {
    store.database.exec("PRAGMA ignore_check_constraints = ON");
    try {
      store.database.exec(sql);
    } finally {
      store.database.exec("PRAGMA ignore_check_constraints = OFF");
    }
  };

  describe("create and read", () => {
    it("creates an automatic feature with defaults and reads it back", () => {
      const feature = create({ originBase: "dev" });

      expect(feature).toEqual({
        id: "F-0001",
        workspaceId: defaultWorkspaceId(store.database),
        title: "Add login",
        titleManual: false,
        kind: "feature",
        kindManual: false,
        kindGuessed: false,
        originBase: "dev",
        extraRepositoryIds: [],
        targetEnvironments: "all",
        holds: [],
        state: "active",
        notes: "",
        createdAt: created.toISOString(),
        updatedAt: created.toISOString(),
        doneAt: null,
      });
      expect(getFeature(store.database, "F-0001")).toEqual(feature);
    });

    it("marks a feature the user created as manual in title and kind", () => {
      const feature = create({ source: "manual", kind: "bug" });

      expect(feature).toMatchObject({ titleManual: true, kindManual: true, kindGuessed: false });
    });

    it("records a guessed kind on an automatic feature", () => {
      expect(create({ kind: "hotfix", kindGuessed: true }).kindGuessed).toBe(true);
    });

    it.each<[string, Partial<FeatureCreation>]>([
      ["an empty title", { title: "" }],
      ["a blank title", { title: "   " }],
      ["an unknown kind", { kind: "chore" as never }],
      ["a guessed kind on a manual feature", { source: "manual", kindGuessed: true }],
      ["an empty origin base", { originBase: "" }],
    ])("refuses %s", (_label, creation) => {
      expect(() => create(creation)).toThrow(/Refusing/u);
      expect(listFeatures(store.database)).toEqual([]);
    });

    it("returns undefined for an unknown id", () => {
      expect(getFeature(store.database, "F-0042")).toBeUndefined();
      expect(resolveFeatureId(store.database, "F-0042")).toBeUndefined();
    });

    it("lists active and done features by number, archived ones only when asked", () => {
      const ids = Array.from({ length: 3 }, () => create().id);
      archiveFeature(store.database, ids[1] ?? "", later);

      expect(listFeatures(store.database).map(({ id }) => id)).toEqual(["F-0001", "F-0003"]);
      expect(listFeatures(store.database, { includeArchived: true }).map(({ id }) => id)).toEqual([
        "F-0001",
        "F-0002",
        "F-0003",
      ]);
    });

    it("orders past F-9999 by number, not text", () => {
      store.database.exec("UPDATE feature_id_counter SET last_number = 9998");
      create();
      create();

      expect(listFeatures(store.database).map(({ id }) => id)).toEqual(["F-9999", "F-10000"]);
    });

    it("hides a row whose required fields are damaged and reads bad optional ones as absent", () => {
      create();
      create();
      writeUnchecked(`UPDATE features SET kind = 'chore' WHERE id = 'F-0001'`);
      writeUnchecked(
        `UPDATE features SET origin_base = '', updated_at = 'yesterday' WHERE id = 'F-0002'`,
      );

      expect(getFeature(store.database, "F-0001")).toBeUndefined();
      expect(getFeature(store.database, "F-0002")).toMatchObject({
        originBase: null,
        updatedAt: created.toISOString(),
      });
      expect(listFeatures(store.database).map(({ id }) => id)).toEqual(["F-0002"]);
    });
  });

  describe("the id counter", () => {
    it("counts up from F-0001", () => {
      expect([create().id, create().id, create().id]).toEqual(["F-0001", "F-0002", "F-0003"]);
    });

    it("never reuses the id of a deleted feature", () => {
      create();
      create();
      store.database.exec("DELETE FROM features WHERE id = 'F-0002'");

      expect(create().id).toBe("F-0003");
    });

    it("never reuses the id of a merged feature", () => {
      create();
      create();
      mergeFeatures(store.database, "F-0001", "F-0002", later);

      expect(create().id).toBe("F-0003");
    });

    it("skips past an id already taken when the counter is behind", () => {
      create();
      store.database.exec("UPDATE feature_id_counter SET last_number = 0");

      expect(create().id).toBe("F-0002");
    });

    it("hands out distinct ids to two connections creating in turn", () => {
      const other = openDatabase(dirname(store.database.location() ?? ""));
      try {
        const ids = [
          create().id,
          createFeature(other, automatic, created).id,
          create().id,
          createFeature(other, automatic, created).id,
        ];

        expect(ids).toEqual(["F-0001", "F-0002", "F-0003", "F-0004"]);
      } finally {
        other.close();
      }
    });

    it("does not move the counter when a creation is refused", () => {
      expect(() => create({ title: "" })).toThrow(/Refusing/u);

      expect(create().id).toBe("F-0001");
    });
  });

  describe("automatic and manual updates", () => {
    it("applies an automatic update to automatic fields", () => {
      create();

      const updated = applyAutomaticFeatureUpdate(
        store.database,
        "F-0001",
        { title: "Login page", kind: "hotfix", kindGuessed: true, originBase: "master" },
        later,
      );

      expect(updated).toMatchObject({
        title: "Login page",
        kind: "hotfix",
        kindGuessed: true,
        originBase: "master",
        updatedAt: later.toISOString(),
      });
    });

    it("never lets an automatic update overwrite a manual title or kind", () => {
      create();
      applyManualFeatureUpdate(store.database, "F-0001", { title: "Mine", kind: "bug" }, later);

      const updated = applyAutomaticFeatureUpdate(
        store.database,
        "F-0001",
        { title: "From the PR", kind: "hotfix", kindGuessed: true },
        latest,
      );

      expect(updated).toMatchObject({
        title: "Mine",
        titleManual: true,
        kind: "bug",
        kindManual: true,
        kindGuessed: false,
      });
    });

    it("keeps a manual title while an automatic update still sets an automatic kind", () => {
      create();
      applyManualFeatureUpdate(store.database, "F-0001", { title: "Mine" }, later);

      const updated = applyAutomaticFeatureUpdate(
        store.database,
        "F-0001",
        { title: "From the PR", kind: "bug" },
        latest,
      );

      expect(updated).toMatchObject({ title: "Mine", kind: "bug", kindManual: false });
    });

    it("leaves the update time alone when an automatic update changes nothing", () => {
      create();

      const updated = applyAutomaticFeatureUpdate(
        store.database,
        "F-0001",
        { title: "Add login", kind: "feature" },
        later,
      );

      expect(updated?.updatedAt).toBe(created.toISOString());
    });

    it("clears the guess flag when a manual kind is set", () => {
      create({ kind: "hotfix", kindGuessed: true });

      expect(
        applyManualFeatureUpdate(store.database, "F-0001", { kind: "hotfix" }, later),
      ).toMatchObject({ kind: "hotfix", kindManual: true, kindGuessed: false });
    });

    it("writes notes, target environments and extra repos manually", () => {
      create();

      const updated = applyManualFeatureUpdate(
        store.database,
        "F-0001",
        {
          notes: "mobile part still to do",
          targetEnvironments: ["uat", "dev"],
          extraRepositoryIds: [seed.otherRepositoryId],
        },
        later,
      );

      expect(updated).toMatchObject({
        notes: "mobile part still to do",
        targetEnvironments: ["dev", "uat"],
        extraRepositoryIds: [seed.otherRepositoryId],
        titleManual: false,
        kindManual: false,
      });

      const cleared = applyManualFeatureUpdate(
        store.database,
        "F-0001",
        { targetEnvironments: "all", extraRepositoryIds: [] },
        latest,
      );
      expect(cleared).toMatchObject({ targetEnvironments: "all", extraRepositoryIds: [] });
    });

    it("targets every environment by default and can target none", () => {
      expect(create().targetEnvironments).toBe("all");

      expect(
        applyManualFeatureUpdate(store.database, "F-0001", { targetEnvironments: [] }, later)
          ?.targetEnvironments,
      ).toEqual([]);
    });

    it("never widens a restriction to every environment when its environments are deleted", () => {
      create();
      applyManualFeatureUpdate(store.database, "F-0001", { targetEnvironments: ["uat"] }, later);

      replaceEnvironments(store.database, [{ name: "dev" }, { name: "master" }] as Environment[]);

      expect(getFeature(store.database, "F-0001")?.targetEnvironments).toEqual([]);
    });

    it("follows an environment rename in its targets", () => {
      create();
      applyManualFeatureUpdate(store.database, "F-0001", { targetEnvironments: ["uat"] }, later);

      renameEnvironment(store.database, "uat", "staging");

      expect(getFeature(store.database, "F-0001")?.targetEnvironments).toEqual(["staging"]);
    });

    it.each([
      ["an empty title", { title: "" }],
      ["an unknown environment", { targetEnvironments: ["qa"] }],
      ["an environment twice", { targetEnvironments: ["dev", "dev"] }],
      ["an unknown repo", { extraRepositoryIds: ["no-such-repo"] }],
    ])("refuses a manual update with %s, writing nothing", (_label, update) => {
      create();
      expect(() =>
        applyManualFeatureUpdate(store.database, "F-0001", { notes: "x", ...update }, later),
      ).toThrow(/Refusing/u);
      expect(getFeature(store.database, "F-0001")?.notes).toBe("");
    });

    it("refuses an extra repo of another workspace, writing nothing", () => {
      const mobile = insertWorkspace(store.database, "Mobile");
      const feature = create({ workspaceId: mobile.id });

      expect(() =>
        applyManualFeatureUpdate(
          store.database,
          feature.id,
          { notes: "x", extraRepositoryIds: [seed.otherRepositoryId] },
          later,
        ),
      ).toThrow(/Refusing to store a feature with invalid fields: extraRepositoryIds/u);
      expect(getFeature(store.database, feature.id)).toMatchObject({
        notes: "",
        extraRepositoryIds: [],
      });
    });

    it("refuses an automatic update with an empty title", () => {
      create();
      expect(() =>
        applyAutomaticFeatureUpdate(store.database, "F-0001", { title: " " }, later),
      ).toThrow(/Refusing/u);
    });

    it("returns undefined when updating an unknown feature", () => {
      expect(
        applyAutomaticFeatureUpdate(store.database, "F-0009", { title: "x" }, later),
      ).toBeUndefined();
      expect(
        applyManualFeatureUpdate(store.database, "F-0009", { title: "x" }, later),
      ).toBeUndefined();
    });
  });

  describe("holds and archiving", () => {
    it("sets, replaces and releases a hold", () => {
      create();
      setFeatureHold(store.database, "F-0001", "uat", "after QA", later);
      const replaced = setFeatureHold(store.database, "F-0001", "uat", "after the demo", latest);

      expect(replaced?.holds).toEqual([
        { environment: "uat", note: "after the demo", createdAt: latest.toISOString() },
      ]);
      expect(releaseFeatureHold(store.database, "F-0001", "uat", latest)?.holds).toEqual([]);
    });

    it("refuses a hold on an unknown environment", () => {
      create();
      expect(() => setFeatureHold(store.database, "F-0001", "qa", "", later)).toThrow(/Refusing/u);
    });

    it("archives a feature", () => {
      create();
      expect(archiveFeature(store.database, "F-0001", later)).toMatchObject({
        state: "archived",
        updatedAt: later.toISOString(),
      });
      expect(archiveFeature(store.database, "F-0009", later)).toBeUndefined();
    });
  });

  describe("automatic state changes", () => {
    const done = (featureId: string) => ({ featureId, from: "active", to: "done" }) as const;
    const reopen = (featureId: string) => ({ featureId, from: "done", to: "active" }) as const;

    it("writes done with when it became done, and clears it on reopening", () => {
      create();

      expect(applyAutomaticStateChanges(store.database, [done("F-0001")], later)).toEqual({
        applied: [done("F-0001")],
        refused: [],
      });
      expect(getFeature(store.database, "F-0001")).toMatchObject({
        state: "done",
        doneAt: later.toISOString(),
        updatedAt: later.toISOString(),
      });

      applyAutomaticStateChanges(store.database, [reopen("F-0001")], latest);
      expect(getFeature(store.database, "F-0001")).toMatchObject({ state: "active", doneAt: null });
    });

    it("refuses a change whose feature moved on, was archived, merged away or is unknown", () => {
      create();
      create();
      create();
      create();
      archiveFeature(store.database, "F-0002", later);
      mergeFeatures(store.database, "F-0003", "F-0004", later);

      const result = applyAutomaticStateChanges(
        store.database,
        [reopen("F-0001"), done("F-0002"), done("F-0004"), done("F-0042")],
        latest,
      );

      expect(result.applied).toEqual([]);
      expect(result.refused.map(({ featureId }) => featureId)).toEqual([
        "F-0001",
        "F-0002",
        "F-0004",
        "F-0042",
      ]);
      expect(listFeatures(store.database, { includeArchived: true })).toMatchObject([
        { id: "F-0001", state: "active", doneAt: null },
        { id: "F-0002", state: "archived", doneAt: null },
        { id: "F-0003", state: "active", doneAt: null },
      ]);
    });

    it("applies the rest when one change is refused", () => {
      create();
      create();

      const result = applyAutomaticStateChanges(
        store.database,
        [reopen("F-0001"), done("F-0002")],
        later,
      );

      expect(result).toEqual({ applied: [done("F-0002")], refused: [reopen("F-0001")] });
    });

    it("refuses every change when the store moved since the run, asking inside the write", () => {
      create();
      create();
      const asked: boolean[] = [];

      const result = applyAutomaticStateChanges(
        store.database,
        [done("F-0001"), done("F-0002")],
        later,
        () => {
          asked.push(store.database.isTransaction);
          return false;
        },
      );

      expect(asked).toEqual([true]);
      expect(result).toEqual({ applied: [], refused: [done("F-0001"), done("F-0002")] });
      expect(listFeatures(store.database).map(({ state }) => state)).toEqual(["active", "active"]);
    });

    it.each([
      ["to archived", { featureId: "F-0001", from: "active", to: "archived" }],
      ["from archived", { featureId: "F-0001", from: "archived", to: "active" }],
      ["to the same state", { featureId: "F-0001", from: "active", to: "active" }],
    ] as const)("refuses a change %s, writing nothing", (_label, change) => {
      create();

      expect(() => applyAutomaticStateChanges(store.database, [change], later)).toThrow(
        /Refusing/u,
      );
      expect(getFeature(store.database, "F-0001")?.state).toBe("active");
    });

    it("clears when it became done when archived, or reopened by a merge", () => {
      create();
      create();
      create();
      applyAutomaticStateChanges(store.database, [done("F-0001"), done("F-0002")], later);

      expect(archiveFeature(store.database, "F-0001", latest)?.doneAt).toBeNull();
      expect(mergeFeatures(store.database, "F-0002", "F-0003", latest)).toMatchObject({
        state: "active",
        doneAt: null,
      });
    });

    it("keeps when it became done through a manual edit", () => {
      create();
      applyAutomaticStateChanges(store.database, [done("F-0001")], later);

      expect(
        applyManualFeatureUpdate(store.database, "F-0001", { notes: "shipped" }, latest),
      ).toMatchObject({ state: "done", doneAt: later.toISOString() });
    });
  });

  describe("merging", () => {
    const track = (...names: string[]): void => {
      seed.track(seed.repositoryId, ...names);
    };

    it("keeps the older id whichever order it is given in, and the old id resolves", () => {
      create();
      create();

      const survivor = mergeFeatures(store.database, "F-0002", "F-0001", later);

      expect(survivor.id).toBe("F-0001");
      expect(resolveFeatureId(store.database, "F-0002")).toBe("F-0001");
      expect(getFeature(store.database, "F-0002")).toEqual(survivor);
      expect(listFeatures(store.database).map(({ id }) => id)).toEqual(["F-0001"]);
    });

    it("moves members, evidence, suggestions, holds and unlinks to the survivor", () => {
      track("feature/login", "feature/login-dev", "feature/other", "feature/gone");
      create();
      create();
      const branch = (branchName: string) => ({ repositoryId: seed.repositoryId, branchName });
      setAutomaticMember(
        store.database,
        { ...branch("feature/login-dev"), featureId: "F-0002", role: "main" },
        created,
        { source: "auto", kind: "pr-base", confidence: "strong", detail: "evidence" },
      );
      setFeatureHold(store.database, "F-0002", "uat", "after QA", created);
      unlinkManually(store.database, branch("feature/gone"), "F-0002", created);
      const suggestion = suggestionOf(
        openSuggestion(
          store.database,
          {
            ...branch("feature/other"),
            target: { type: "feature", featureId: "F-0002" },
            role: "main",
            kind: "same-pr-title",
            confidence: "medium",
            detail: "same title",
          },
          created,
        ),
      );

      mergeFeatures(store.database, "F-0001", "F-0002", later);

      expect(getMember(store.database, seed.repositoryId, "feature/login-dev")?.featureId).toBe(
        "F-0001",
      );
      expect(listEvidence(store.database, "F-0001").map(({ detail }) => detail)).toEqual([
        "evidence",
      ]);
      expect(getSuggestion(store.database, suggestion.id)?.target).toEqual({
        type: "feature",
        featureId: "F-0001",
      });
      expect(getFeature(store.database, "F-0001")?.holds).toEqual([
        { environment: "uat", note: "after QA", createdAt: created.toISOString() },
      ]);
      expect(isManuallyUnlinked(store.database, branch("feature/gone"), "F-0001")).toBe(true);
      const leftOnMerged = [
        ["feature_members", "feature_id"],
        ["link_evidence", "feature_id"],
        ["feature_holds", "feature_id"],
        ["manual_unlinks", "feature_id"],
        ["grouping_suggestions", "target_feature_id"],
      ].map(([table, column]) =>
        Number(
          store.database
            .prepare(`SELECT count(*) AS total FROM ${table} WHERE ${column} = 'F-0002'`)
            .get()?.total,
        ),
      );
      expect(leftOnMerged).toEqual([0, 0, 0, 0, 0]);
    });

    it("keeps the survivor hold when both hold the same environment", () => {
      create();
      create();
      setFeatureHold(store.database, "F-0001", "uat", "mine", created);
      setFeatureHold(store.database, "F-0002", "uat", "theirs", created);

      expect(mergeFeatures(store.database, "F-0001", "F-0002", later).holds).toEqual([
        { environment: "uat", note: "mine", createdAt: created.toISOString() },
      ]);
    });

    it("keeps a dismissal when both features had the same suggestion", () => {
      track("feature/other");
      create();
      create();
      const input = {
        repositoryId: seed.repositoryId,
        branchName: "feature/other",
        role: "main" as const,
        kind: "same-pr-title" as const,
        confidence: "medium" as const,
        detail: "same title",
      };
      openSuggestion(
        store.database,
        { ...input, target: { type: "feature", featureId: "F-0001" } },
        created,
      );
      const dismissed = suggestionOf(
        openSuggestion(
          store.database,
          { ...input, target: { type: "feature", featureId: "F-0002" } },
          created,
        ),
      );
      store.database
        .prepare(`UPDATE grouping_suggestions SET state = 'dismissed', decided_at = ? WHERE id = ?`)
        .run(created.toISOString(), dismissed.id);

      mergeFeatures(store.database, "F-0001", "F-0002", later);

      expect(
        listSuggestions(store.database, { branchName: "feature/other" }).map(({ state }) => state),
      ).toEqual(["dismissed"]);
    });

    it("drops open suggestions the merge has fulfilled, keeping dismissed ones", () => {
      track("feature/login");
      create();
      create();
      setAutomaticMember(
        store.database,
        {
          repositoryId: seed.repositoryId,
          branchName: "feature/login",
          featureId: "F-0002",
          role: "main",
        },
        created,
      );
      openSuggestion(
        store.database,
        {
          repositoryId: seed.repositoryId,
          branchName: "feature/login",
          target: { type: "feature", featureId: "F-0001" },
          role: "main",
          kind: "same-pr-title",
          confidence: "medium",
          detail: "same title",
        },
        created,
      );

      mergeFeatures(store.database, "F-0001", "F-0002", later);

      expect(listSuggestions(store.database, { state: "open" })).toEqual([]);
    });

    describe("unlinks survive the merge", () => {
      const branch = { repositoryId: "", branchName: "feature/login" };

      beforeEach(() => {
        branch.repositoryId = seed.repositoryId;
        track("feature/login");
        create();
        create();
      });

      const evidence = {
        source: "auto",
        kind: "pr-base",
        confidence: "strong",
        detail: "evidence",
      } as const;

      it("leaves the merged feature's automatic member unassigned when the survivor unlinked it", () => {
        setAutomaticMember(
          store.database,
          { ...branch, featureId: "F-0001", role: "main" },
          created,
        );
        unlinkManually(store.database, branch, "F-0001", created);
        setAutomaticMember(
          store.database,
          { ...branch, featureId: "F-0002", role: "main" },
          created,
          evidence,
        );

        mergeFeatures(store.database, "F-0001", "F-0002", later);

        expect(getMember(store.database, seed.repositoryId, "feature/login")).toBeUndefined();
        expect(listEvidence(store.database, "F-0001")).toEqual([]);
        expect(isManuallyUnlinked(store.database, branch, "F-0001")).toBe(true);
      });

      it("moves the merged feature's manual member and forgets the survivor's unlink", () => {
        unlinkManually(store.database, branch, "F-0001", created);
        setManualMember(store.database, { ...branch, featureId: "F-0002", role: "main" }, created);

        mergeFeatures(store.database, "F-0001", "F-0002", later);

        expect(getMember(store.database, seed.repositoryId, "feature/login")).toMatchObject({
          featureId: "F-0001",
          source: "manual",
        });
        expect(isManuallyUnlinked(store.database, branch, "F-0001")).toBe(false);
      });

      it("keeps the merged feature's unlink and removes the survivor's automatic member", () => {
        setAutomaticMember(
          store.database,
          { ...branch, featureId: "F-0001", role: "main" },
          created,
          evidence,
        );
        unlinkManually(store.database, branch, "F-0002", created);

        mergeFeatures(store.database, "F-0001", "F-0002", later);

        expect(listMembers(store.database, "F-0001")).toEqual([]);
        expect(listEvidence(store.database, "F-0001")).toEqual([]);
        expect(isManuallyUnlinked(store.database, branch, "F-0001")).toBe(true);
      });

      // Suggestion to F-0002 first, then the unlinks, then an automatic member, if any.
      it.each([
        { unlinks: ["F-0001"], member: undefined },
        { unlinks: ["F-0002"], member: undefined },
        { unlinks: ["F-0001", "F-0002"], member: undefined },
        { unlinks: ["F-0002"], member: "F-0001" },
        { unlinks: ["F-0001"], member: "F-0002" },
      ])(
        "leaves no open suggestion to a feature the branch is unlinked from (unlinks $unlinks, member $member)",
        ({ unlinks, member }) => {
          openSuggestion(
            store.database,
            {
              ...branch,
              target: { type: "feature", featureId: "F-0002" },
              role: "main",
              kind: "pr-mention",
              confidence: "medium",
              detail: "mentioned",
            },
            created,
          );
          for (const featureId of unlinks) {
            unlinkManually(store.database, branch, featureId, created);
          }
          if (member !== undefined) {
            setAutomaticMember(
              store.database,
              { ...branch, featureId: member, role: "main" },
              created,
              evidence,
            );
          }

          mergeFeatures(store.database, "F-0001", "F-0002", later);

          expect(isManuallyUnlinked(store.database, branch, "F-0001")).toBe(true);
          expect(listSuggestions(store.database, { state: "open" })).toEqual([]);
        },
      );

      it("drops the merged feature's unlink when the survivor's member is manual", () => {
        setManualMember(store.database, { ...branch, featureId: "F-0001", role: "main" }, created);
        unlinkManually(store.database, branch, "F-0002", created);

        mergeFeatures(store.database, "F-0001", "F-0002", later);

        expect(getMember(store.database, seed.repositoryId, "feature/login")).toMatchObject({
          featureId: "F-0001",
          source: "manual",
        });
        expect(isManuallyUnlinked(store.database, branch, "F-0001")).toBe(false);
      });
    });

    it("keeps the survivor's title and kind when both are manual", () => {
      create();
      create();
      applyManualFeatureUpdate(
        store.database,
        "F-0001",
        { title: "Mine", kind: "hotfix" },
        created,
      );
      applyManualFeatureUpdate(store.database, "F-0002", { title: "Theirs", kind: "bug" }, created);

      expect(mergeFeatures(store.database, "F-0001", "F-0002", later)).toMatchObject({
        title: "Mine",
        titleManual: true,
        kind: "hotfix",
        kindManual: true,
      });
    });

    it.each<[string, string[]]>([
      ["some environments", ["dev"]],
      ["no environment", []],
    ])("keeps the survivor's restriction to %s over the merged feature's", (_label, mine) => {
      create();
      create();
      applyManualFeatureUpdate(store.database, "F-0001", { targetEnvironments: mine }, created);
      applyManualFeatureUpdate(store.database, "F-0002", { targetEnvironments: ["uat"] }, created);

      expect(mergeFeatures(store.database, "F-0001", "F-0002", later).targetEnvironments).toEqual(
        mine,
      );
    });

    it("keeps every environment when neither side is restricted", () => {
      create();
      create();

      expect(mergeFeatures(store.database, "F-0001", "F-0002", later).targetEnvironments).toBe(
        "all",
      );
    });

    it.each<[string, "active" | "done" | "archived", "active" | "done" | "archived", string]>([
      ["an archived survivor stays archived", "archived", "active", "archived"],
      ["a done survivor becomes active with an active merged one", "done", "active", "active"],
      ["an active survivor stays active", "active", "archived", "active"],
      ["a done survivor stays done", "done", "archived", "done"],
    ])("%s", (_label, survivorState, mergedState, expected) => {
      create();
      create();
      store.database
        .prepare("UPDATE features SET state = ? WHERE id = 'F-0001'")
        .run(survivorState);
      store.database.prepare("UPDATE features SET state = ? WHERE id = 'F-0002'").run(mergedState);

      expect(mergeFeatures(store.database, "F-0001", "F-0002", later).state).toBe(expected);
    });

    it("takes manual fields from the merged feature only where the survivor has none", () => {
      create();
      create();
      applyManualFeatureUpdate(
        store.database,
        "F-0002",
        { title: "Theirs", kind: "bug", notes: "their note", targetEnvironments: ["dev"] },
        created,
      );
      applyManualFeatureUpdate(store.database, "F-0001", { notes: "my note" }, created);
      applyManualFeatureUpdate(
        store.database,
        "F-0002",
        { extraRepositoryIds: [seed.otherRepositoryId] },
        created,
      );

      const survivor = mergeFeatures(store.database, "F-0001", "F-0002", later);

      expect(survivor).toMatchObject({
        title: "Theirs",
        titleManual: true,
        kind: "bug",
        kindManual: true,
        notes: "my note\n\ntheir note",
        targetEnvironments: ["dev"],
        extraRepositoryIds: [seed.otherRepositoryId],
        updatedAt: later.toISOString(),
      });
    });

    it("flattens a chain, so a twice-merged id resolves in one step", () => {
      create();
      create();
      create();
      mergeFeatures(store.database, "F-0002", "F-0003", later);
      mergeFeatures(store.database, "F-0001", "F-0002", latest);

      expect(
        store.database.prepare("SELECT merged_into FROM features WHERE id = 'F-0003'").get(),
      ).toEqual({ merged_into: "F-0001" });
      expect(resolveFeatureId(store.database, "F-0003")).toBe("F-0001");
    });

    it("merges into the survivor when given an already merged id", () => {
      create();
      create();
      create();
      mergeFeatures(store.database, "F-0001", "F-0002", later);

      expect(mergeFeatures(store.database, "F-0002", "F-0003", latest).id).toBe("F-0001");
      expect(resolveFeatureId(store.database, "F-0003")).toBe("F-0001");
    });

    it("refuses to merge a feature into itself or an unknown one, changing nothing", () => {
      create();
      create();
      mergeFeatures(store.database, "F-0001", "F-0002", later);

      expect(() => mergeFeatures(store.database, "F-0001", "F-0002", latest)).toThrow(/Refusing/u);
      expect(() => mergeFeatures(store.database, "F-0001", "F-0042", latest)).toThrow(/Refusing/u);
      expect(getFeature(store.database, "F-0001")?.updatedAt).toBe(later.toISOString());
    });

    it("writes to the survivor when an update names a merged id", () => {
      create();
      create();
      mergeFeatures(store.database, "F-0001", "F-0002", later);

      applyManualFeatureUpdate(store.database, "F-0002", { title: "Renamed" }, latest);

      expect(getFeature(store.database, "F-0001")?.title).toBe("Renamed");
    });
  });
});
