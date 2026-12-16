import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type { FeatureLinksWiped, FeatureMember, MemberRole } from "@jarvis/core/tracker";
import { ConflictError } from "@jarvis/core/tracker";

import { refuseInvalid, requireFeatureId, resolveFeatureId } from "./features.js";
import {
  deleteBranchEvidence,
  type EvidenceInput,
  evidenceSourceSchema,
  recordEvidence,
} from "./link-evidence.js";
import { optionalField } from "./mirrors.js";
import { inTransaction } from "./transaction.js";
import { featureWorkspaceId, repositoryWorkspaceId } from "./workspaces.js";

/** A branch in a repo, the way members, evidence and suggestions name it. */
export interface MemberBranch {
  repositoryId: string;
  branchName: string;
}

/** Where a member's role puts it; the fields follow `FeatureMember`'s rules. */
export interface MemberPlacement {
  role: MemberRole;
  forEnvironment?: string | null;
  sourceBranch?: string | null;
  parentBranch?: string | null;
}

export interface MemberWrite extends MemberBranch, MemberPlacement {
  featureId: string;
}

/** An automatic write never overrides the user: a manual member or unlink refuses it. */
export type AutomaticMemberOutcome =
  | { outcome: "linked" | "unchanged" }
  | { outcome: "refused"; reason: "manual-member" | "manually-unlinked" | "other-workspace" };

export interface ManualUnlink extends MemberBranch {
  featureId: string;
  createdAt: string;
}

export const memberRoleSchema = z.enum(["main", "env-copy", "stack"]);

const timestampSchema = z.iso.datetime();
const nameSchema = z.string().min(1);

/** The CHECKs on `feature_members` and `grouping_suggestions`, so a refused write names its field. */
export const placementSchema = z
  .object({
    branchName: nameSchema,
    role: memberRoleSchema,
    forEnvironment: nameSchema.nullable().optional(),
    sourceBranch: nameSchema.nullable().optional(),
    parentBranch: nameSchema.nullable().optional(),
  })
  .superRefine((placement, refinement) => {
    const { branchName, role, forEnvironment, sourceBranch, parentBranch } = placement;
    const issue = (field: string): void => {
      refinement.addIssue({ code: "custom", path: [field], message: `Invalid ${field}` });
    };
    if (role !== "env-copy" && forEnvironment != null) {
      issue("forEnvironment");
    }
    if ((role !== "env-copy" && sourceBranch != null) || sourceBranch === branchName) {
      issue("sourceBranch");
    }
    if ((role === "stack") !== (parentBranch != null) || parentBranch === branchName) {
      issue("parentBranch");
    }
  });

const writeSchema = z.object({ repositoryId: nameSchema, featureId: nameSchema });

const rowSchema = z.object({
  feature_id: nameSchema,
  repository_id: nameSchema,
  branch_name: nameSchema,
  role: memberRoleSchema,
  source: evidenceSourceSchema,
  linked_at: timestampSchema,
});

const selectColumns = `feature_id, repository_id, branch_name, role, for_environment, source_branch,
  parent_branch, source, linked_at`;

// Role, source and link time decide what grouping may do, so a damaged one hides the member.
const toMember = (row: Record<string, unknown>): FeatureMember | undefined => {
  const required = optionalField(rowSchema, row);
  if (required === undefined) {
    return undefined;
  }
  const parentBranch = optionalField(nameSchema, row.parent_branch) ?? null;
  if (required.role === "stack" && parentBranch === null) {
    return undefined;
  }
  const copy = required.role === "env-copy";
  return {
    featureId: required.feature_id,
    repositoryId: required.repository_id,
    branchName: required.branch_name,
    role: required.role,
    forEnvironment: copy ? (optionalField(nameSchema, row.for_environment) ?? null) : null,
    sourceBranch: copy ? (optionalField(nameSchema, row.source_branch) ?? null) : null,
    parentBranch: required.role === "stack" ? parentBranch : null,
    source: required.source,
    linkedAt: required.linked_at,
  };
};

/** The member for a branch, deleted branches included. */
export const getMember = (
  database: DatabaseSync,
  repositoryId: string,
  branchName: string,
): FeatureMember | undefined => {
  const row = database
    .prepare(
      `SELECT ${selectColumns} FROM feature_members WHERE repository_id = ? AND branch_name = ?`,
    )
    .get(repositoryId, branchName);
  return row === undefined ? undefined : toMember(row);
};

/** By repo and branch name. Resolves a merged id to its survivor. */
export const listMembers = (database: DatabaseSync, featureId: string): FeatureMember[] => {
  const resolved = resolveFeatureId(database, featureId);
  return resolved === undefined
    ? []
    : database
        .prepare(
          `SELECT ${selectColumns} FROM feature_members WHERE feature_id = ?
            ORDER BY repository_id, branch_name`,
        )
        .all(resolved)
        .flatMap((row) => toMember(row) ?? []);
};

/** By branch name. */
export const listRepositoryMembers = (
  database: DatabaseSync,
  repositoryId: string,
): FeatureMember[] =>
  database
    .prepare(
      `SELECT ${selectColumns} FROM feature_members WHERE repository_id = ? ORDER BY branch_name`,
    )
    .all(repositoryId)
    .flatMap((row) => toMember(row) ?? []);

/** Throws naming the invalid fields: shape first, then whether the branch, feature and environment exist. */
export const assertPlacement = (
  database: DatabaseSync,
  what: string,
  branch: MemberBranch,
  placement: MemberPlacement,
): void => {
  const parsed = placementSchema.safeParse({ ...placement, branchName: branch.branchName });
  const repository = nameSchema.safeParse(branch.repositoryId);
  if (!parsed.success || !repository.success) {
    refuseInvalid(
      what,
      new Set([
        ...(parsed.error?.issues ?? []).map(({ path }) => path.join(".")),
        ...(repository.success ? [] : ["repositoryId"]),
      ]),
    );
  }
  // Members outlive their branch row as history, but are only ever made for a tracked branch.
  const tracked = database
    .prepare("SELECT 1 FROM tracked_branches WHERE repository_id = ? AND name = ?")
    .get(branch.repositoryId, branch.branchName);
  if (tracked === undefined) {
    refuseInvalid(what, ["branchName"]);
  }
  const environment = placement.forEnvironment;
  // A copy is made for an environment of its own repo's workspace.
  if (
    environment != null &&
    database
      .prepare(
        `SELECT 1 FROM environments WHERE name = ?
          AND workspace_id = (SELECT workspace_id FROM repositories WHERE id = ?)`,
      )
      .get(environment, branch.repositoryId) === undefined
  ) {
    refuseInvalid(what, ["forEnvironment"]);
  }
};

const samePlacement = (
  member: FeatureMember,
  featureId: string,
  placement: MemberPlacement,
): boolean =>
  member.featureId === featureId &&
  member.role === placement.role &&
  member.forEnvironment === (placement.forEnvironment ?? null) &&
  member.sourceBranch === (placement.sourceBranch ?? null) &&
  member.parentBranch === (placement.parentBranch ?? null);

const isUnlinked = (database: DatabaseSync, branch: MemberBranch, featureId: string): boolean =>
  database
    .prepare(
      "SELECT 1 FROM manual_unlinks WHERE repository_id = ? AND branch_name = ? AND feature_id = ?",
    )
    .get(branch.repositoryId, branch.branchName, featureId) !== undefined;

/**
 * Forgets the branch's unlinks from the feature made before `before`: they were of an earlier
 * branch of that name (grouping's first-seen rule), e.g. a copy the tracker makes again. Through a
 * merged id too. How many it dropped.
 */
export const forgetUnlinksBefore = (
  database: DatabaseSync,
  branch: MemberBranch,
  featureId: string,
  before: Date,
): number => {
  const resolved = resolveFeatureId(database, featureId);
  return resolved === undefined
    ? 0
    : Number(
        database
          .prepare(
            `DELETE FROM manual_unlinks WHERE repository_id = ? AND branch_name = ? AND feature_id = ?
              AND created_at < ?`,
          )
          .run(branch.repositoryId, branch.branchName, resolved, before.toISOString()).changes,
      );
};

const upsertMember = (
  database: DatabaseSync,
  write: MemberWrite,
  featureId: string,
  source: "auto" | "manual",
  linkedAt: string,
): void => {
  database
    .prepare(
      `INSERT INTO feature_members (repository_id, branch_name, feature_id, role, for_environment,
          source_branch, parent_branch, source, linked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (repository_id, branch_name) DO UPDATE SET feature_id = excluded.feature_id,
          role = excluded.role, for_environment = excluded.for_environment,
          source_branch = excluded.source_branch, parent_branch = excluded.parent_branch,
          source = excluded.source, linked_at = excluded.linked_at`,
    )
    .run(
      write.repositoryId,
      write.branchName,
      featureId,
      write.role,
      write.forEnvironment ?? null,
      write.sourceBranch ?? null,
      write.parentBranch ?? null,
      source,
      linkedAt,
    );
};

// The raw feature column, so a member `getMember` can't read still loses its old evidence on a move.
const storedFeatureId = (database: DatabaseSync, branch: MemberBranch): string | undefined => {
  const row = database
    .prepare("SELECT feature_id FROM feature_members WHERE repository_id = ? AND branch_name = ?")
    .get(branch.repositoryId, branch.branchName);
  return typeof row?.feature_id === "string" ? row.feature_id : undefined;
};

const placeMember = (
  database: DatabaseSync,
  write: MemberWrite,
  featureId: string,
  source: "auto" | "manual",
  at: Date,
): void => {
  const previousFeatureId = storedFeatureId(database, write);
  const current = getMember(database, write.repositoryId, write.branchName);
  const linkedAt = current?.featureId === featureId ? current.linkedAt : at.toISOString();
  upsertMember(database, write, featureId, source, linkedAt);
  if (previousFeatureId !== undefined && previousFeatureId !== featureId) {
    deleteBranchEvidence(database, write, previousFeatureId);
  }
};

/** Both the repo and the (surviving) feature exist and sit in different workspaces. */
const inOtherWorkspace = (database: DatabaseSync, write: MemberWrite): boolean => {
  const featureId = resolveFeatureId(database, write.featureId);
  const repositoryWorkspace = repositoryWorkspaceId(database, write.repositoryId);
  const featureWorkspace =
    featureId === undefined ? undefined : featureWorkspaceId(database, featureId);
  return (
    repositoryWorkspace !== undefined &&
    featureWorkspace !== undefined &&
    repositoryWorkspace !== featureWorkspace
  );
};

const assertWrite = (database: DatabaseSync, write: MemberWrite): string => {
  if (!writeSchema.safeParse(write).success) {
    refuseInvalid("a feature member", ["featureId"]);
  }
  assertPlacement(database, "a feature member", write, write);
  const featureId = requireFeatureId(database, write.featureId, "a feature member");
  // A feature keeps to its workspace, so its holds, targets and status never mix two.
  if (inOtherWorkspace(database, { ...write, featureId })) {
    throw new ConflictError(
      `${write.branchName} is in a repository of another workspace than ${featureId}; a feature keeps to one workspace.`,
    );
  }
  return featureId;
};

/**
 * Grouping's write path. Puts the branch in the feature (or the survivor of a merged id), moving it
 * from any other and dropping the evidence that placed it there. Refused, not thrown, when the user
 * placed the branch or unlinked it from that feature, or when its repo is in another workspace.
 * Evidence, if given, must be automatic. Throws on invalid fields, an untracked branch or an
 * unknown feature.
 */
export const setAutomaticMember = (
  database: DatabaseSync,
  write: MemberWrite,
  at: Date,
  evidence?: EvidenceInput,
): AutomaticMemberOutcome => {
  if (evidence !== undefined && evidence.source !== "auto") {
    refuseInvalid("a feature member", ["evidence.source"]);
  }
  return inTransaction(database, () => {
    // Before assertWrite, which throws on it: a refused link must not roll a grouping run back.
    if (writeSchema.safeParse(write).success && inOtherWorkspace(database, write)) {
      return { outcome: "refused", reason: "other-workspace" };
    }
    const featureId = assertWrite(database, write);
    const current = getMember(database, write.repositoryId, write.branchName);
    const unchanged = current !== undefined && samePlacement(current, featureId, write);
    if (current?.source === "manual" && !unchanged) {
      return { outcome: "refused", reason: "manual-member" };
    }
    if (isUnlinked(database, write, featureId)) {
      return { outcome: "refused", reason: "manually-unlinked" };
    }
    if (!unchanged) {
      placeMember(database, write, featureId, "auto", at);
    }
    if (evidence !== undefined && current?.source !== "manual") {
      recordEvidence(database, write, featureId, evidence, at);
    }
    return { outcome: unchanged ? "unchanged" : "linked" };
  });
};

const plainManualEvidence: EvidenceInput = {
  source: "manual",
  kind: "manual",
  confidence: "strong",
  detail: "Linked by hand",
};

/**
 * The user's write path: always applies, makes the member manual, forgets an unlink from that
 * feature and records manual evidence (a plain manual link unless given). Throws on invalid fields,
 * automatic evidence, an untracked branch or an unknown feature.
 */
export const setManualMember = (
  database: DatabaseSync,
  write: MemberWrite,
  at: Date,
  evidence: EvidenceInput = plainManualEvidence,
): FeatureMember => {
  if (evidence.source !== "manual") {
    refuseInvalid("a feature member", ["evidence.source"]);
  }
  return inTransaction(database, () => {
    const featureId = assertWrite(database, write);
    placeMember(database, write, featureId, "manual", at);
    database
      .prepare(
        "DELETE FROM manual_unlinks WHERE repository_id = ? AND branch_name = ? AND feature_id = ?",
      )
      .run(write.repositoryId, write.branchName, featureId);
    recordEvidence(database, write, featureId, evidence, at);
    return (
      getMember(database, write.repositoryId, write.branchName) ??
      refuseInvalid("a feature member", ["branchName"])
    );
  });
};

const deleteMember = (database: DatabaseSync, branch: MemberBranch, featureId: string): void => {
  database
    .prepare("DELETE FROM feature_members WHERE repository_id = ? AND branch_name = ?")
    .run(branch.repositoryId, branch.branchName);
  deleteBranchEvidence(database, branch, featureId);
};

/** Grouping taking a branch back out, e.g. a reused name. Never a manual member: false then. */
export const removeAutomaticMember = (database: DatabaseSync, branch: MemberBranch): boolean =>
  inTransaction(database, () => {
    const current = getMember(database, branch.repositoryId, branch.branchName);
    if (current?.source !== "auto") {
      return false;
    }
    deleteMember(database, branch, current.featureId);
    return true;
  });

/**
 * The user's unlink: remembered per branch and feature so grouping never re-links them, and the
 * member removed if it's in that feature, with open suggestions that would link it back. Whether a
 * member was removed. Throws for an unknown feature.
 */
export const unlinkManually = (
  database: DatabaseSync,
  branch: MemberBranch,
  featureId: string,
  at: Date,
): boolean =>
  inTransaction(database, () => {
    const resolved = requireFeatureId(database, featureId, "a manual unlink");
    if (!nameSchema.safeParse(branch.branchName).success) {
      refuseInvalid("a manual unlink", ["branchName"]);
    }
    database
      .prepare(
        `INSERT OR IGNORE INTO manual_unlinks (repository_id, branch_name, feature_id, created_at)
          VALUES (?, ?, ?, ?)`,
      )
      .run(branch.repositoryId, branch.branchName, resolved, at.toISOString());
    // Accepting one would undo the unlink just made.
    database
      .prepare(
        `DELETE FROM grouping_suggestions AS suggestion
          WHERE state = 'open' AND repository_id = :repositoryId AND branch_name = :branchName
            AND (target_feature_id = :featureId OR EXISTS (
              SELECT 1 FROM feature_members AS target
                WHERE target.repository_id = suggestion.target_repository_id
                  AND target.branch_name = suggestion.target_branch_name
                  AND target.feature_id = :featureId))`,
      )
      .run({
        repositoryId: branch.repositoryId,
        branchName: branch.branchName,
        featureId: resolved,
      });
    if (storedFeatureId(database, branch) !== resolved) {
      return false;
    }
    deleteMember(database, branch, resolved);
    return true;
  });

/** Through a merged id too; false for an unknown feature. */
export const isManuallyUnlinked = (
  database: DatabaseSync,
  branch: MemberBranch,
  featureId: string,
): boolean => {
  const resolved = resolveFeatureId(database, featureId);
  return resolved !== undefined && isUnlinked(database, branch, resolved);
};

/** By branch name, for grouping to load once per sync. */
export const listManualUnlinks = (database: DatabaseSync, repositoryId: string): ManualUnlink[] =>
  database
    .prepare(
      `SELECT repository_id, branch_name, feature_id, created_at FROM manual_unlinks
        WHERE repository_id = ? ORDER BY branch_name, feature_id`,
    )
    .all(repositoryId)
    .flatMap((row) =>
      typeof row.branch_name === "string" && typeof row.feature_id === "string"
        ? [
            {
              repositoryId,
              branchName: row.branch_name,
              featureId: row.feature_id,
              createdAt: String(row.created_at),
            },
          ]
        : [],
    );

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
