import { describe, expect, it } from "vitest";

import type { FeatureStatus, RepositoryEnvironmentStatus } from "../model.js";

import { fitSnapshotStatus } from "./snapshot-status.js";

const part = (
  repositoryId: string,
  environment: string,
  status: RepositoryEnvironmentStatus["status"],
): RepositoryEnvironmentStatus => ({
  repositoryId,
  environment,
  environmentBranch: environment,
  status,
  flags: [],
  pullRequests: [],
  members: [],
  presentCommits: [],
  missingCommits: [],
  unknownCommits: [],
  copyDrift: [],
});

const stored: FeatureStatus = {
  featureId: "F-0001",
  repositoryIds: ["backend", "portal"],
  environments: ["dev", "uat", "master"].map((environment) => ({
    environment,
    status: environment === "dev" ? "partial" : "missing",
    flags: [],
    copyDrift: false,
    repositories: [
      part("backend", environment, environment === "dev" ? "partial" : "missing"),
      part("portal", environment, environment === "dev" ? "in" : "missing"),
    ],
  })),
};

const feature = { targetEnvironments: "all" as const, holds: [] };
const both = new Set(["backend", "portal"]);
const cells = (status: FeatureStatus) =>
  Object.fromEntries(status.environments.map((cell) => [cell.environment, cell.status]));

describe("fitting a stored status to today", () => {
  it("keeps it as stored when nothing changed", () => {
    expect(fitSnapshotStatus(stored, feature, ["dev", "uat", "master"], both)).toEqual(stored);
  });

  it("drops cells of removed environments and follows today’s order and spelling", () => {
    const fitted = fitSnapshotStatus(stored, feature, ["Master", "dev", "qa"], both);

    expect(fitted.environments.map(({ environment }) => environment)).toEqual(["Master", "dev"]);
  });

  it("drops parts of disabled repos and rolls the cell up from the rest", () => {
    const fitted = fitSnapshotStatus(
      stored,
      feature,
      ["dev", "uat", "master"],
      new Set(["portal"]),
    );

    expect(fitted.repositoryIds).toEqual(["portal"]);
    expect(cells(fitted)).toEqual({ dev: "in", uat: "missing", master: "missing" });
    expect(fitted.environments[0]?.repositories.map(({ repositoryId }) => repositoryId)).toEqual([
      "portal",
    ]);
  });

  it("reads a cell with no repo left as featureStatus would: held, not targeted or missing", () => {
    const fitted = fitSnapshotStatus(
      stored,
      {
        targetEnvironments: ["dev", "uat"],
        holds: [{ environment: "uat", note: "later", at: "2026-11-01T00:00:00.000Z" }],
      } as never,
      ["dev", "uat", "master"],
      new Set(),
    );

    expect(fitted.repositoryIds).toEqual([]);
    expect(cells(fitted)).toEqual({ dev: "missing", uat: "held", master: "not-targeted" });
  });
});
