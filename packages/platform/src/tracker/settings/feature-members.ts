import type { DatabaseSync } from "node:sqlite";

import type { FeatureLinksWiped } from "@jarvis/core/tracker";

import { inTransaction } from "./transaction.js";

// P1 holds only the wipe that updateRepository runs when a repo has become another one. The rest
// of PR Tracker's settings/feature-members.ts arrives with features (P2).

/**
 * Forgets a repo's members, evidence, unlinks and suggestions (either side) when it has become a
 * different repo: its branch names now name other work. Features, and extra repos, stay. Returns
 * what was lost, so the user can be told.
 */
export const wipeRepositoryFeatureLinks = (
  database: DatabaseSync,
  repositoryId: string,
): FeatureLinksWiped =>
  inTransaction(database, () => {
    const id = { id: repositoryId };
    const count = (sql: string): number => Number(database.prepare(sql).get(id)?.total ?? 0);
    const wiped: FeatureLinksWiped = {
      members: count("SELECT count(*) AS total FROM feature_members WHERE repository_id = :id"),
      manualMembers: count(
        "SELECT count(*) AS total FROM feature_members WHERE repository_id = :id AND source = 'manual'",
      ),
      unlinks: count("SELECT count(*) AS total FROM manual_unlinks WHERE repository_id = :id"),
      dismissedSuggestions: count(
        `SELECT count(*) AS total FROM grouping_suggestions WHERE state = 'dismissed'
          AND (repository_id = :id OR target_repository_id = :id)`,
      ),
    };
    for (const table of ["feature_members", "link_evidence", "manual_unlinks"]) {
      database.prepare(`DELETE FROM ${table} WHERE repository_id = :id`).run(id);
    }
    database
      .prepare(
        "DELETE FROM grouping_suggestions WHERE repository_id = :id OR target_repository_id = :id",
      )
      .run(id);
    return wiped;
  });
