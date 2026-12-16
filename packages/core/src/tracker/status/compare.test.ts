import { describe, expect, it } from "vitest";

import type { EnvironmentStatus, FeatureSummary, FeatureStatus } from "../model.js";

import { compareEnvironments } from "./compare.js";

const ENVIRONMENTS = ["dev", "uat", "master"];

const summary = (id: string, changes: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id,
  workspaceId: "workspace-default",
  title: `Feature ${id}`,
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
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
  doneAt: null,
  members: [],
  repositoryIds: ["backend"],
  ...changes,
});

/** Cells in `ENVIRONMENTS` order. */
const status = (featureId: string, cells: readonly EnvironmentStatus[]): FeatureStatus => ({
  featureId,
  repositoryIds: ["backend"],
  environments: cells.map((cell, i) => ({
    environment: ENVIRONMENTS[i] ?? `env-${i}`,
    status: cell,
    flags: [],
    copyDrift: false,
    repositories: [],
  })),
});

type Case = [id: string, cells: EnvironmentStatus[], changes?: Partial<FeatureSummary>];

const compare = (environmentA: string, environmentB: string, cases: readonly Case[]) =>
  compareEnvironments({
    environmentA,
    environmentB,
    features: cases.map(([id, , changes]) => summary(id, changes)),
    statuses: cases.map(([id, cells]) => status(id, cells)),
  });

const ids = (entries: ReadonlyArray<{ feature: { id: string } }>) =>
  entries.map(({ feature }) => feature.id);

describe("compareEnvironments", () => {
  it("lists features in A but not B and the other way, each with both cells", () => {
    const result = compare("uat", "master", [
      ["F-0001", ["in", "in", "missing"]],
      ["F-0002", ["missing", "missing", "in"]],
      ["F-0003", ["in", "in", "in"]],
      ["F-0004", ["missing", "missing", "missing"]],
    ]);

    expect(result.environmentA).toBe("uat");
    expect(result.environmentB).toBe("master");
    expect(ids(result.inANotB)).toEqual(["F-0001"]);
    expect(ids(result.inBNotA)).toEqual(["F-0002"]);
    expect(result.inANotB[0]?.cellA).toMatchObject({ environment: "uat", status: "in" });
    expect(result.inANotB[0]?.cellB).toMatchObject({ environment: "master", status: "missing" });
    expect(result.inANotB[0]?.feature).toMatchObject({ id: "F-0001", title: "Feature F-0001" });
    expect(result.heldOrNotTargeted).toEqual([]);
    expect(result.unknown).toEqual([]);
  });

  it.each<EnvironmentStatus>(["partial", "pr-open", "blocked-by-stack", "missing"])(
    "counts %s as not in",
    (other) => {
      const result = compare("dev", "uat", [["F-0001", ["in", other, "missing"]]]);

      expect(ids(result.inANotB)).toEqual(["F-0001"]);
      expect(result.inBNotA).toEqual([]);
    },
  );

  it("never lists a feature that is in neither or in both", () => {
    const result = compare("dev", "uat", [
      ["F-0001", ["partial", "missing", "missing"]],
      ["F-0002", ["in", "in", "missing"]],
    ]);

    expect(result).toMatchObject({ inANotB: [], inBNotA: [], heldOrNotTargeted: [], unknown: [] });
  });

  it("sets held and not-targeted features aside with the side they are on, not as gaps", () => {
    const result = compare("uat", "master", [
      ["F-0001", ["in", "in", "held"]],
      ["F-0002", ["in", "not-targeted", "in"]],
      ["F-0003", ["in", "held", "not-targeted"]],
    ]);

    expect(result.inANotB).toEqual([]);
    expect(result.inBNotA).toEqual([]);
    // F-0003 is in neither, so it could never be a gap.
    expect(result.heldOrNotTargeted.map(({ feature, side }) => [feature.id, side])).toEqual([
      ["F-0001", "b"],
      ["F-0002", "a"],
    ]);
    expect(result.heldOrNotTargeted[0]?.cellB.status).toBe("held");
    expect(result.unknown).toEqual([]);
  });

  it("drops a feature in neither side with no unknown, held or not-targeted alike", () => {
    const result = compare("uat", "master", [
      ["F-0001", ["in", "missing", "not-targeted"]],
      ["F-0002", ["missing", "missing", "held"]],
      ["F-0003", ["in", "not-targeted", "not-targeted"]],
    ]);

    expect(result).toMatchObject({ inANotB: [], inBNotA: [], heldOrNotTargeted: [], unknown: [] });
  });

  it("drops a feature in neither side when one is unknown but the other is not targeted", () => {
    const result = compare("dev", "master", [["F-0001", ["unknown", "missing", "not-targeted"]]]);

    expect(result).toMatchObject({ inANotB: [], inBNotA: [], heldOrNotTargeted: [], unknown: [] });
  });

  it("lists a feature in neither side as unknown when one side is unknown and the other missing", () => {
    const result = compare("dev", "uat", [["F-0001", ["missing", "unknown", "missing"]]]);

    expect(result.unknown.map(({ feature, side }) => [feature.id, side])).toEqual([
      ["F-0001", "b"],
    ]);
    expect(result).toMatchObject({ inANotB: [], inBNotA: [], heldOrNotTargeted: [] });
  });

  it("lists unknown features on their own, never as a gap, even when the other side is held", () => {
    const result = compare("dev", "master", [
      ["F-0001", ["in", "missing", "unknown"]],
      ["F-0002", ["unknown", "missing", "in"]],
      ["F-0003", ["unknown", "missing", "unknown"]],
      ["F-0004", ["unknown", "missing", "held"]],
    ]);

    expect(result.inANotB).toEqual([]);
    expect(result.inBNotA).toEqual([]);
    expect(result.heldOrNotTargeted).toEqual([]);
    expect(result.unknown.map(({ feature, side }) => [feature.id, side])).toEqual([
      ["F-0001", "b"],
      ["F-0002", "a"],
      ["F-0003", "both"],
      ["F-0004", "a"],
    ]);
  });

  it("leaves archived features out", () => {
    const result = compare("dev", "uat", [
      ["F-0001", ["in", "missing", "missing"], { state: "archived" }],
      ["F-0002", ["in", "missing", "missing"], { state: "done" }],
    ]);

    expect(ids(result.inANotB)).toEqual(["F-0002"]);
  });

  it("leaves out a feature with no status, as status leaves archived ones", () => {
    const result = compareEnvironments({
      environmentA: "dev",
      environmentB: "uat",
      features: [summary("F-0001"), summary("F-0002")],
      statuses: [status("F-0002", ["missing", "in", "missing"])],
    });

    expect(ids(result.inBNotA)).toEqual(["F-0002"]);
  });

  it("keeps the order the features came in", () => {
    const result = compare("dev", "uat", [
      ["F-0003", ["in", "missing", "missing"]],
      ["F-0001", ["in", "missing", "missing"]],
    ]);

    expect(ids(result.inANotB)).toEqual(["F-0003", "F-0001"]);
  });
});
