import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type FeatureStoreSeed, seedFeatureStore } from "../__fixtures__/feature-store.js";
import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";

import { type MemberBranch, setAutomaticMember } from "./feature-members.js";
import { createFeature, mergeFeatures } from "./features.js";
import {
  type EvidenceInput,
  listBranchEvidence,
  listEvidence,
  recordEvidence,
} from "./link-evidence.js";

const first = new Date("2026-11-01T10:00:00.000Z");
const second = new Date("2026-11-02T10:00:00.000Z");

const trailer: EvidenceInput = {
  source: "auto",
  kind: "cherry-pick-trailer",
  confidence: "strong",
  detail: "commit abc123 is cherry-pick -x of def456",
};

describe("link evidence store", () => {
  let store: TestDatabase;
  let seed: FeatureStoreSeed;
  let branch: MemberBranch;

  beforeEach(async () => {
    store = await createTestDatabase();
    seed = seedFeatureStore(store.database);
    seed.track(seed.repositoryId, "feature/login-dev", "feature/other");
    createFeature(store.database, { source: "auto", title: "Login", kind: "feature" }, first);
    createFeature(store.database, { source: "auto", title: "Other", kind: "feature" }, first);
    branch = { repositoryId: seed.repositoryId, branchName: "feature/login-dev" };
    setAutomaticMember(
      store.database,
      { ...branch, featureId: "F-0001", role: "env-copy", forEnvironment: "dev" },
      first,
    );
  });

  afterEach(async () => {
    await store.close();
  });

  it("records evidence for a member and reads it back", () => {
    const evidence = recordEvidence(store.database, branch, "F-0001", trailer, first);

    expect(evidence).toEqual({
      id: expect.any(Number) as number,
      featureId: "F-0001",
      repositoryId: seed.repositoryId,
      branchName: "feature/login-dev",
      ...trailer,
      createdAt: first.toISOString(),
    });
    expect(listEvidence(store.database, "F-0001")).toEqual([evidence]);
    expect(listBranchEvidence(store.database, branch)).toEqual([evidence]);
  });

  it("keeps one row for the same finding recorded on every sync", () => {
    const recorded = recordEvidence(store.database, branch, "F-0001", trailer, first);

    expect(recordEvidence(store.database, branch, "F-0001", trailer, second)).toEqual(recorded);
    recordEvidence(
      store.database,
      branch,
      "F-0001",
      { ...trailer, detail: "another commit" },
      second,
    );
    expect(listEvidence(store.database, "F-0001")).toHaveLength(2);
  });

  it("reads a merged feature evidence through the survivor", () => {
    recordEvidence(store.database, branch, "F-0001", trailer, first);
    mergeFeatures(store.database, "F-0001", "F-0002", second);

    expect(listEvidence(store.database, "F-0002")).toHaveLength(1);
  });

  it.each<[string, Partial<EvidenceInput>]>([
    ["a manual kind from automatic grouping", { kind: "manual" }],
    ["an unknown kind", { kind: "same-ticket" as never }],
    ["an unknown confidence", { confidence: "high" as never }],
    ["an unknown source", { source: "agent" as never }],
  ])("refuses %s", (_label, changes) => {
    expect(() =>
      recordEvidence(store.database, branch, "F-0001", { ...trailer, ...changes }, first),
    ).toThrow(/Refusing/u);
  });

  it("refuses evidence for a branch that is not a member of the feature", () => {
    expect(() => recordEvidence(store.database, branch, "F-0002", trailer, first)).toThrow(
      /Refusing/u,
    );
    expect(() =>
      recordEvidence(
        store.database,
        { repositoryId: seed.repositoryId, branchName: "feature/other" },
        "F-0001",
        trailer,
        first,
      ),
    ).toThrow(/Refusing/u);
    expect(listEvidence(store.database, "F-0001")).toEqual([]);
  });

  it("hides a row whose required fields are damaged", () => {
    recordEvidence(store.database, branch, "F-0001", trailer, first);
    store.database.exec("PRAGMA ignore_check_constraints = ON");
    store.database.exec(`UPDATE link_evidence SET confidence = 'high'`);
    store.database.exec("PRAGMA ignore_check_constraints = OFF");

    expect(listEvidence(store.database, "F-0001")).toEqual([]);
  });
});
