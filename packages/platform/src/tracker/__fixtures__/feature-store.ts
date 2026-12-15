import type { DatabaseSync } from "node:sqlite";

import { insertAccountProfile } from "../settings/account-profiles.js";
import { insertRepository } from "../settings/repositories.js";
import { upsertTrackedBranches } from "../settings/tracked-branches.js";

import { workProfile } from "./test-database.js";

export interface FeatureStoreSeed {
  repositoryId: string;
  otherRepositoryId: string;
  /** Records the branches as tracked in the repo, as a sync would. */
  track: (repositoryId: string, ...names: string[]) => void;
}

/** Test-only: a profile, two repos (`backend`, `portal`) and a way to track branches in them. */
export const seedFeatureStore = (database: DatabaseSync): FeatureStoreSeed => {
  const profile = insertAccountProfile(database, workProfile);
  const addRepository = (name: string): string =>
    insertRepository(database, {
      owner: "acme",
      name,
      label: name,
      accountProfileId: profile.id,
    }).id;
  return {
    repositoryId: addRepository("backend"),
    otherRepositoryId: addRepository("portal"),
    track: (repositoryId, ...names) => {
      upsertTrackedBranches(
        database,
        repositoryId,
        names.map((name) => ({ name, headSha: "a".repeat(40), forkPoint: { action: "keep" } })),
        new Date("2026-11-01T10:00:00.000Z"),
      );
    },
  };
};
