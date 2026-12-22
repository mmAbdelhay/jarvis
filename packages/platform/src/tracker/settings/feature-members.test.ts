import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SuggestionKind, SuggestionTarget } from "@jarvis/core/tracker";

import { type FeatureStoreSeed, seedFeatureStore } from "../__fixtures__/feature-store.js";
import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";

import {
  getMember,
  isManuallyUnlinked,
  listManualUnlinks,
  listMembers,
  listRepositoryMembers,
  type MemberBranch,
  type MemberWrite,
  removeAutomaticMember,
  setAutomaticMember,
  setManualMember,
  unlinkManually,
  wipeRepositoryFeatureLinks,
} from "./feature-members.js";
import { createFeature, mergeFeatures } from "./features.js";
import { dismissSuggestion, listSuggestions, openSuggestion } from "./grouping-suggestions.js";
import { listEvidence } from "./link-evidence.js";
import { deleteRepository, updateRepository } from "./repositories.js";

const first = new Date("2026-11-01T10:00:00.000Z");
const second = new Date("2026-11-02T10:00:00.000Z");

describe("feature members store", () => {
  let store: TestDatabase;
  let seed: FeatureStoreSeed;
  let login: MemberBranch;

  beforeEach(async () => {
    store = await createTestDatabase();
    seed = seedFeatureStore(store.database);
    seed.track(seed.repositoryId, "feature/login", "feature/login-dev", "feature/base");
    seed.track(seed.otherRepositoryId, "feature/login");
    for (const title of ["Login", "Other"]) {
      createFeature(store.database, { source: "auto", title, kind: "feature" }, first);
    }
    login = { repositoryId: seed.repositoryId, branchName: "feature/login" };
  });

  afterEach(async () => {
    await store.close();
  });

  const write = (changes: Partial<MemberWrite> = {}): MemberWrite => ({
    ...login,
    featureId: "F-0001",
    role: "main",
    ...changes,
  });

  describe("round trips", () => {
    it("stores an automatic main member with its role fields empty", () => {
      expect(setAutomaticMember(store.database, write(), first)).toEqual({ outcome: "linked" });
      expect(getMember(store.database, seed.repositoryId, "feature/login")).toEqual({
        featureId: "F-0001",
        repositoryId: seed.repositoryId,
        branchName: "feature/login",
        role: "main",
        forEnvironment: null,
        sourceBranch: null,
        parentBranch: null,
        source: "auto",
        linkedAt: first.toISOString(),
      });
    });

    it("stores an env copy and a stack member with their fields", () => {
      setAutomaticMember(
        store.database,
        write({
          branchName: "feature/login-dev",
          role: "env-copy",
          forEnvironment: "dev",
          sourceBranch: "feature/login",
        }),
        first,
      );
      setAutomaticMember(
        store.database,
        write({ role: "stack", parentBranch: "feature/base" }),
        first,
      );

      expect(listMembers(store.database, "F-0001")).toMatchObject([
        { branchName: "feature/login", role: "stack", parentBranch: "feature/base" },
        {
          branchName: "feature/login-dev",
          role: "env-copy",
          forEnvironment: "dev",
          sourceBranch: "feature/login",
        },
      ]);
    });

    it("lists members across repos for a feature and per repo", () => {
      setAutomaticMember(store.database, write(), first);
      setAutomaticMember(
        store.database,
        write({ repositoryId: seed.otherRepositoryId, featureId: "F-0002" }),
        first,
      );

      expect(listMembers(store.database, "F-0001").map(({ repositoryId }) => repositoryId)).toEqual(
        [seed.repositoryId],
      );
      expect(listRepositoryMembers(store.database, seed.otherRepositoryId)).toHaveLength(1);
    });

    it("keeps the link time when the same placement is written again", () => {
      setAutomaticMember(store.database, write(), first);

      expect(setAutomaticMember(store.database, write(), second)).toEqual({ outcome: "unchanged" });
      expect(getMember(store.database, seed.repositoryId, "feature/login")?.linkedAt).toBe(
        first.toISOString(),
      );
    });

    it("links to the survivor when given a merged id", () => {
      mergeFeatures(store.database, "F-0001", "F-0002", first);
      setAutomaticMember(store.database, write({ featureId: "F-0002" }), second);

      expect(getMember(store.database, seed.repositoryId, "feature/login")?.featureId).toBe(
        "F-0001",
      );
    });
  });

  describe("one feature per branch", () => {
    it("moves a branch to its new feature and drops the old feature evidence", () => {
      setAutomaticMember(store.database, write(), first, {
        source: "auto",
        kind: "pr-base",
        confidence: "strong",
        detail: "old",
      });

      expect(setAutomaticMember(store.database, write({ featureId: "F-0002" }), second)).toEqual({
        outcome: "linked",
      });

      expect(listMembers(store.database, "F-0001")).toEqual([]);
      expect(getMember(store.database, seed.repositoryId, "feature/login")).toMatchObject({
        featureId: "F-0002",
        linkedAt: second.toISOString(),
      });
      expect(listEvidence(store.database, "F-0001")).toEqual([]);
    });
  });

  describe("manual decisions win", () => {
    it("never lets an automatic write move or change a manual member", () => {
      setManualMember(store.database, write(), first);

      expect(setAutomaticMember(store.database, write({ featureId: "F-0002" }), second)).toEqual({
        outcome: "refused",
        reason: "manual-member",
      });
      expect(
        setAutomaticMember(
          store.database,
          write({ role: "stack", parentBranch: "feature/base" }),
          second,
        ),
      ).toEqual({ outcome: "refused", reason: "manual-member" });
      expect(getMember(store.database, seed.repositoryId, "feature/login")).toMatchObject({
        featureId: "F-0001",
        role: "main",
        source: "manual",
      });
    });

    it("never lets an automatic removal drop a manual member", () => {
      setManualMember(store.database, write(), first);

      expect(removeAutomaticMember(store.database, login)).toBe(false);
      expect(getMember(store.database, seed.repositoryId, "feature/login")).toBeDefined();
    });

    it("removes an automatic member and its evidence", () => {
      setAutomaticMember(store.database, write(), first, {
        source: "auto",
        kind: "pr-base",
        confidence: "strong",
        detail: "x",
      });

      expect(removeAutomaticMember(store.database, login)).toBe(true);
      expect(getMember(store.database, seed.repositoryId, "feature/login")).toBeUndefined();
      expect(listEvidence(store.database, "F-0001")).toEqual([]);
    });

    it("records manual evidence for a manual link, by default as a plain manual one", () => {
      setManualMember(store.database, write(), first);

      expect(listEvidence(store.database, "F-0001")).toMatchObject([
        { source: "manual", kind: "manual", confidence: "strong" },
      ]);
    });

    it("records no automatic evidence on a manual member, even when grouping agrees with it", () => {
      setManualMember(store.database, write(), first);

      expect(
        setAutomaticMember(store.database, write(), second, {
          source: "auto",
          kind: "pr-base",
          confidence: "strong",
          detail: "grouping agrees",
        }),
      ).toEqual({ outcome: "unchanged" });
      expect(listEvidence(store.database, "F-0001")).toMatchObject([
        { source: "manual", kind: "manual" },
      ]);
      expect(listEvidence(store.database, "F-0001")).toHaveLength(1);
    });

    it("refuses automatic evidence on a manual link", () => {
      expect(() =>
        setManualMember(store.database, write(), first, {
          source: "auto",
          kind: "pr-base",
          confidence: "strong",
          detail: "",
        }),
      ).toThrow(/Refusing/u);
      expect(getMember(store.database, seed.repositoryId, "feature/login")).toBeUndefined();
    });
  });

  describe("manual unlinks", () => {
    it("removes the member, remembers the unlink and refuses an automatic re-link", () => {
      setAutomaticMember(store.database, write(), first);

      expect(unlinkManually(store.database, login, "F-0001", second)).toBe(true);

      expect(getMember(store.database, seed.repositoryId, "feature/login")).toBeUndefined();
      expect(isManuallyUnlinked(store.database, login, "F-0001")).toBe(true);
      expect(setAutomaticMember(store.database, write(), second)).toEqual({
        outcome: "refused",
        reason: "manually-unlinked",
      });
      // Another feature is still allowed.
      expect(setAutomaticMember(store.database, write({ featureId: "F-0002" }), second)).toEqual({
        outcome: "linked",
      });
    });

    it("remembers an unlink for a branch that is not in the feature, leaving its member alone", () => {
      setAutomaticMember(store.database, write({ featureId: "F-0002" }), first);

      expect(unlinkManually(store.database, login, "F-0001", second)).toBe(false);

      expect(getMember(store.database, seed.repositoryId, "feature/login")?.featureId).toBe(
        "F-0002",
      );
      expect(listManualUnlinks(store.database, seed.repositoryId)).toEqual([
        { ...login, featureId: "F-0001", createdAt: second.toISOString() },
      ]);
    });

    it("drops open suggestions to the unlinked feature, directly or through a target branch", () => {
      setAutomaticMember(
        store.database,
        write({ branchName: "feature/base", featureId: "F-0001" }),
        first,
      );
      const suggest = (target: SuggestionTarget, kind: SuggestionKind) =>
        openSuggestion(
          store.database,
          { ...login, target, role: "main", kind, confidence: "medium", detail: "d" },
          first,
        );
      suggest({ type: "feature", featureId: "F-0001" }, "pr-mention");
      suggest(
        { type: "branch", repositoryId: seed.repositoryId, branchName: "feature/base" },
        "pr-base",
      );
      suggest({ type: "feature", featureId: "F-0002" }, "pr-mention");

      unlinkManually(store.database, login, "F-0001", second);

      expect(listSuggestions(store.database).map(({ target }) => target)).toEqual([
        { type: "feature", featureId: "F-0002" },
      ]);
    });

    it("forgets the unlink when the user links the branch again", () => {
      unlinkManually(store.database, login, "F-0001", first);

      setManualMember(store.database, write(), second);

      expect(isManuallyUnlinked(store.database, login, "F-0001")).toBe(false);
    });

    it("stores an unlink given a merged id under the survivor", () => {
      mergeFeatures(store.database, "F-0001", "F-0002", first);

      unlinkManually(store.database, login, "F-0002", second);

      expect(listManualUnlinks(store.database, seed.repositoryId)).toEqual([
        { ...login, featureId: "F-0001", createdAt: second.toISOString() },
      ]);
    });

    it("checks an unlink through a merged id", () => {
      unlinkManually(store.database, login, "F-0002", first);
      mergeFeatures(store.database, "F-0001", "F-0002", second);

      expect(isManuallyUnlinked(store.database, login, "F-0002")).toBe(true);
    });

    it("refuses an unlink from an unknown feature", () => {
      expect(() => unlinkManually(store.database, login, "F-0042", first)).toThrow(/Refusing/u);
    });
  });

  describe("invalid writes", () => {
    it.each<[string, Partial<MemberWrite>]>([
      ["an untracked branch", { branchName: "feature/unknown" }],
      ["an unknown feature", { featureId: "F-0042" }],
      ["an unknown repo", { repositoryId: "no-such-repo" }],
      ["an unknown role", { role: "copy" as never }],
      ["a stack member without a parent", { role: "stack" }],
      ["a main member with a parent", { parentBranch: "feature/base" }],
      ["a main member with an environment", { forEnvironment: "dev" }],
      ["a copy for an unknown environment", { role: "env-copy", forEnvironment: "qa" }],
      ["a member that is its own parent", { role: "stack", parentBranch: "feature/login" }],
      ["an empty source branch", { role: "env-copy", sourceBranch: "" }],
    ])("refuses %s", (_label, changes) => {
      expect(() => setAutomaticMember(store.database, write(changes), first)).toThrow(/Refusing/u);
      expect(() => setManualMember(store.database, write(changes), first)).toThrow(/Refusing/u);
      expect(listRepositoryMembers(store.database, seed.repositoryId)).toEqual([]);
    });

    it("accepts a deleted branch, which stays tracked as history", () => {
      store.database.exec(`UPDATE tracked_branches SET deleted_at = '2026-11-02T00:00:00.000Z'`);
      expect(setAutomaticMember(store.database, write(), first).outcome).toBe("linked");
    });
  });

  describe("defensive reads", () => {
    it("hides a member whose required fields are damaged", () => {
      setAutomaticMember(store.database, write(), first);
      store.database.exec("PRAGMA ignore_check_constraints = ON");
      store.database.exec(`UPDATE feature_members SET role = 'copy'`);
      store.database.exec("PRAGMA ignore_check_constraints = OFF");

      expect(getMember(store.database, seed.repositoryId, "feature/login")).toBeUndefined();
      expect(listMembers(store.database, "F-0001")).toEqual([]);
    });
  });

  describe("repo rename and removal", () => {
    const fill = (): void => {
      setAutomaticMember(store.database, write(), first, {
        source: "auto",
        kind: "pr-base",
        confidence: "strong",
        detail: "x",
      });
      unlinkManually(
        store.database,
        { repositoryId: seed.repositoryId, branchName: "feature/base" },
        "F-0001",
        first,
      );
      openSuggestion(
        store.database,
        {
          repositoryId: seed.otherRepositoryId,
          branchName: "feature/login",
          target: { type: "branch", ...login },
          role: "main",
          kind: "cross-repo-branch-name",
          confidence: "medium",
          detail: "same name",
        },
        first,
      );
      setAutomaticMember(
        store.database,
        write({ repositoryId: seed.otherRepositoryId, featureId: "F-0002" }),
        first,
      );
    };

    const counts = () =>
      ["feature_members", "link_evidence", "manual_unlinks", "grouping_suggestions"].map((table) =>
        Number(store.database.prepare(`SELECT count(*) AS total FROM ${table}`).get()?.total),
      );

    it("wipes the repo links, evidence, unlinks and suggestions on a rename, keeping features and other repos", () => {
      fill();

      updateRepository(store.database, seed.repositoryId, { name: "backend-v2" });

      expect(counts()).toEqual([1, 0, 0, 0]);
      expect(listRepositoryMembers(store.database, seed.otherRepositoryId)).toHaveLength(1);
      expect(listSuggestions(store.database)).toEqual([]);
    });

    it("keeps everything on a case-only rename and reports nothing wiped", () => {
      fill();

      const updated = updateRepository(store.database, seed.repositoryId, { name: "Backend" });

      expect(counts()).toEqual([2, 1, 1, 1]);
      expect(updated).not.toHaveProperty("wipedFeatureLinks");
      expect(updated?.repository.name).toBe("Backend");
    });

    it("reports what a rename wiped: members, manual ones, unlinks and dismissals", () => {
      fill();
      setManualMember(
        store.database,
        write({ branchName: "feature/login-dev", featureId: "F-0002" }),
        first,
      );
      dismissSuggestion(store.database, listSuggestions(store.database)[0]?.id ?? 0, second);

      const updated = updateRepository(store.database, seed.repositoryId, { name: "backend-v2" });

      expect(updated?.wipedFeatureLinks).toEqual({
        members: 2,
        manualMembers: 1,
        unlinks: 1,
        dismissedSuggestions: 1,
      });
      // The counts sit beside the repo, never on it.
      expect(updated?.repository.name).toBe("backend-v2");
      expect(updated?.repository).not.toHaveProperty("wipedFeatureLinks");
    });

    it("wipes a repo directly, all or nothing, and counts what it wiped", () => {
      fill();
      expect(wipeRepositoryFeatureLinks(store.database, seed.repositoryId)).toEqual({
        members: 1,
        manualMembers: 0,
        unlinks: 1,
        dismissedSuggestions: 0,
      });
      expect(counts()).toEqual([1, 0, 0, 0]);
    });

    it("deletes them with the repo", () => {
      fill();

      deleteRepository(store.database, seed.repositoryId);

      expect(counts()).toEqual([1, 0, 0, 0]);
    });
  });
});
