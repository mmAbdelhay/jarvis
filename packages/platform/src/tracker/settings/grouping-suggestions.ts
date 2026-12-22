import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type {
  EvidenceConfidence,
  FeatureMember,
  GroupingSuggestion,
  SuggestionKind,
  SuggestionState,
  SuggestionTarget,
} from "@jarvis/core/tracker";

import {
  assertPlacement,
  getMember,
  isManuallyUnlinked,
  type MemberBranch,
  type MemberPlacement,
  memberRoleSchema,
  setManualMember,
} from "./feature-members.js";
import { refuseInvalid, requireFeatureId, resolveFeatureId } from "./features.js";
import { evidenceConfidenceSchema, suggestionKindSchema } from "./link-evidence.js";
import { optionalField } from "./mirrors.js";
import { inTransaction } from "./transaction.js";

/** What a rule found, for the user to accept or dismiss. */
export interface SuggestionInput extends MemberBranch, MemberPlacement {
  target: SuggestionTarget;
  kind: SuggestionKind;
  confidence: EvidenceConfidence;
  detail: string;
}

/**
 * `raised` is false when it was already there: refreshed if open, left alone if decided. Skipped
 * when the branch is already in the target's feature, or the user unlinked it from that feature.
 */
export type OpenSuggestionResult =
  | { outcome: "opened"; suggestion: GroupingSuggestion; raised: boolean }
  | { outcome: "skipped"; reason: "already-member" | "manually-unlinked" };

export type AcceptSuggestionResult =
  | { outcome: "accepted"; suggestion: GroupingSuggestion; member: FeatureMember }
  | {
      outcome: "not-open" | "target-unplaced" | "manually-unlinked";
      suggestion: GroupingSuggestion;
    }
  | { outcome: "not-found" };

export type DismissSuggestionResult =
  | { outcome: "dismissed" | "not-open"; suggestion: GroupingSuggestion }
  | { outcome: "not-found" };

export interface SuggestionFilter {
  state?: SuggestionState;
  repositoryId?: string;
  branchName?: string;
  /** Through a merged id too. */
  targetFeatureId?: string;
}

const timestampSchema = z.iso.datetime();
const nameSchema = z.string().min(1);
const stateSchema = z.enum(["open", "accepted", "dismissed"]);

const inputSchema = z.object({
  target: z.discriminatedUnion("type", [
    z.object({ type: z.literal("feature"), featureId: nameSchema }),
    z.object({ type: z.literal("branch"), repositoryId: nameSchema, branchName: nameSchema }),
  ]),
  kind: suggestionKindSchema,
  confidence: evidenceConfidenceSchema,
  detail: z.string(),
});

const rowSchema = z.object({
  id: z.number().int(),
  repository_id: nameSchema,
  branch_name: nameSchema,
  role: memberRoleSchema,
  kind: suggestionKindSchema,
  confidence: evidenceConfidenceSchema,
  detail: z.string(),
  state: stateSchema,
  created_at: timestampSchema,
});

const selectColumns = `id, repository_id, branch_name, target_feature_id, target_repository_id,
  target_branch_name, role, for_environment, source_branch, parent_branch, kind, confidence, detail,
  state, created_at, decided_at`;

const toTarget = (row: Record<string, unknown>): SuggestionTarget | undefined => {
  const featureId = optionalField(nameSchema, row.target_feature_id);
  const repositoryId = optionalField(nameSchema, row.target_repository_id);
  const branchName = optionalField(nameSchema, row.target_branch_name);
  if (featureId !== undefined) {
    return { type: "feature", featureId };
  }
  return repositoryId === undefined || branchName === undefined
    ? undefined
    : { type: "branch", repositoryId, branchName };
};

// A suggestion is a question for the user, so one that can't be read whole is hidden.
const toSuggestion = (row: Record<string, unknown>): GroupingSuggestion | undefined => {
  const required = optionalField(rowSchema, row);
  const target = toTarget(row);
  const decidedAt = optionalField(timestampSchema, row.decided_at) ?? null;
  const parentBranch = optionalField(nameSchema, row.parent_branch) ?? null;
  if (
    required === undefined ||
    target === undefined ||
    (required.state === "open") !== (decidedAt === null) ||
    (required.role === "stack") !== (parentBranch !== null)
  ) {
    return undefined;
  }
  const copy = required.role === "env-copy";
  return {
    id: required.id,
    repositoryId: required.repository_id,
    branchName: required.branch_name,
    target,
    role: required.role,
    forEnvironment: copy ? (optionalField(nameSchema, row.for_environment) ?? null) : null,
    sourceBranch: copy ? (optionalField(nameSchema, row.source_branch) ?? null) : null,
    parentBranch,
    kind: required.kind,
    confidence: required.confidence,
    detail: required.detail,
    state: required.state,
    createdAt: required.created_at,
    decidedAt,
  };
};

export const getSuggestion = (
  database: DatabaseSync,
  id: number,
): GroupingSuggestion | undefined => {
  const row = database
    .prepare(`SELECT ${selectColumns} FROM grouping_suggestions WHERE id = ?`)
    .get(id);
  return row === undefined ? undefined : toSuggestion(row);
};

/** Oldest first. */
export const listSuggestions = (
  database: DatabaseSync,
  filter: SuggestionFilter = {},
): GroupingSuggestion[] => {
  const conditions: string[] = [];
  const values: Record<string, string> = {};
  const add = (column: string, value: string | undefined): void => {
    if (value !== undefined) {
      conditions.push(`${column} = :${column}`);
      values[column] = value;
    }
  };
  add("state", filter.state);
  add("repository_id", filter.repositoryId);
  add("branch_name", filter.branchName);
  if (filter.targetFeatureId !== undefined) {
    const resolved = resolveFeatureId(database, filter.targetFeatureId);
    if (resolved === undefined) {
      return [];
    }
    add("target_feature_id", resolved);
  }
  const where = conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
  return database
    .prepare(`SELECT ${selectColumns} FROM grouping_suggestions ${where} ORDER BY id`)
    .all(values)
    .flatMap((row) => toSuggestion(row) ?? []);
};

interface TargetColumns {
  target_feature_id: string | null;
  target_repository_id: string | null;
  target_branch_name: string | null;
}

const toTargetColumns = (database: DatabaseSync, input: SuggestionInput): TargetColumns => {
  const { target } = input;
  if (target.type === "feature") {
    return {
      target_feature_id: requireFeatureId(database, target.featureId, "a suggestion"),
      target_repository_id: null,
      target_branch_name: null,
    };
  }
  const tracked = database
    .prepare("SELECT 1 FROM tracked_branches WHERE repository_id = ? AND name = ?")
    .get(target.repositoryId, target.branchName);
  const itself =
    target.repositoryId === input.repositoryId && target.branchName === input.branchName;
  if (itself || tracked === undefined) {
    refuseInvalid("a suggestion", ["target"]);
  }
  return {
    target_feature_id: null,
    target_repository_id: target.repositoryId,
    target_branch_name: target.branchName,
  };
};

/** The feature a suggestion's target would link into right now. */
export const targetFeatureId = (
  database: DatabaseSync,
  target: SuggestionTarget,
): string | undefined => {
  if (target.type === "feature") {
    return resolveFeatureId(database, target.featureId);
  }
  const row = database
    .prepare("SELECT feature_id FROM feature_members WHERE repository_id = ? AND branch_name = ?")
    .get(target.repositoryId, target.branchName);
  return typeof row?.feature_id === "string" ? row.feature_id : undefined;
};

// Accepting would change nothing, or would undo the user's unlink.
const pointlessReason = (
  database: DatabaseSync,
  branch: MemberBranch,
  featureId: string | undefined,
): "already-member" | "manually-unlinked" | undefined => {
  if (featureId === undefined) {
    return undefined;
  }
  if (getMember(database, branch.repositoryId, branch.branchName)?.featureId === featureId) {
    return "already-member";
  }
  return isManuallyUnlinked(database, branch, featureId) ? "manually-unlinked" : undefined;
};

/**
 * Raises a suggestion once per branch, target and kind. Raised again while open, it takes the new
 * detail, confidence and role; once dismissed or accepted it stays as decided, so a dismissal is
 * remembered. A merged target feature is replaced by its survivor. Skipped, writing nothing, when
 * accepting it would change nothing or undo an unlink. Throws on invalid fields, an
 * untracked branch or target branch, or an unknown feature.
 */
export const openSuggestion = (
  database: DatabaseSync,
  input: SuggestionInput,
  at: Date,
): OpenSuggestionResult => {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    refuseInvalid("a suggestion", new Set(parsed.error.issues.map(({ path }) => path.join("."))));
  }
  return inTransaction(database, (): OpenSuggestionResult => {
    assertPlacement(database, "a suggestion", input, input);
    const target = toTargetColumns(database, input);
    const reason = pointlessReason(database, input, targetFeatureId(database, input.target));
    if (reason !== undefined) {
      return { outcome: "skipped", reason };
    }
    const key = {
      repository_id: input.repositoryId,
      branch_name: input.branchName,
      ...target,
      kind: input.kind,
    };
    const fields = {
      role: input.role,
      for_environment: input.forEnvironment ?? null,
      source_branch: input.sourceBranch ?? null,
      parent_branch: input.parentBranch ?? null,
      confidence: input.confidence,
      detail: input.detail,
    };
    const existing = database
      .prepare(
        `SELECT id, state FROM grouping_suggestions WHERE repository_id = :repository_id
          AND branch_name = :branch_name AND target_feature_id IS :target_feature_id
          AND target_repository_id IS :target_repository_id
          AND target_branch_name IS :target_branch_name AND kind = :kind`,
      )
      .get(key);
    let id: number;
    if (existing === undefined) {
      const row = database
        .prepare(
          `INSERT INTO grouping_suggestions (repository_id, branch_name, target_feature_id,
              target_repository_id, target_branch_name, kind, role, for_environment, source_branch,
              parent_branch, confidence, detail, state, created_at)
            VALUES (:repository_id, :branch_name, :target_feature_id, :target_repository_id,
              :target_branch_name, :kind, :role, :for_environment, :source_branch, :parent_branch,
              :confidence, :detail, 'open', :created_at)
            RETURNING id`,
        )
        .get({ ...key, ...fields, created_at: at.toISOString() });
      id = Number(row?.id);
    } else {
      id = Number(existing.id);
      if (existing.state === "open") {
        database
          .prepare(
            `UPDATE grouping_suggestions SET role = :role, for_environment = :for_environment,
                source_branch = :source_branch, parent_branch = :parent_branch,
                confidence = :confidence, detail = :detail
              WHERE id = :id`,
          )
          .run({ ...fields, id });
      }
    }
    const suggestion = getSuggestion(database, id) ?? refuseInvalid("a suggestion", ["id"]);
    return { outcome: "opened", suggestion, raised: existing === undefined };
  });
};

const decide = (database: DatabaseSync, id: number, state: SuggestionState, at: Date): void => {
  database
    .prepare("UPDATE grouping_suggestions SET state = ?, decided_at = ? WHERE id = ?")
    .run(state, at.toISOString(), id);
};

/**
 * Links the branch by hand, as the user chose it, with the suggestion as manual evidence of its
 * kind. A branch target links into the feature that branch is in; none is reported, not guessed.
 * Refused, changing nothing, when the user unlinked the branch from that feature.
 */
export const acceptSuggestion = (
  database: DatabaseSync,
  id: number,
  at: Date,
): AcceptSuggestionResult =>
  inTransaction(database, () => {
    const suggestion = getSuggestion(database, id);
    if (suggestion === undefined) {
      return { outcome: "not-found" };
    }
    if (suggestion.state !== "open") {
      return { outcome: "not-open", suggestion };
    }
    const featureId = targetFeatureId(database, suggestion.target);
    if (featureId === undefined) {
      return { outcome: "target-unplaced", suggestion };
    }
    // A target branch may have moved into a feature the user unlinked this branch from.
    if (isManuallyUnlinked(database, suggestion, featureId)) {
      return { outcome: "manually-unlinked", suggestion };
    }
    const member = setManualMember(
      database,
      {
        repositoryId: suggestion.repositoryId,
        branchName: suggestion.branchName,
        featureId,
        role: suggestion.role,
        forEnvironment: suggestion.forEnvironment,
        sourceBranch: suggestion.sourceBranch,
        parentBranch: suggestion.parentBranch,
      },
      at,
      {
        source: "manual",
        kind: suggestion.kind,
        confidence: suggestion.confidence,
        detail: suggestion.detail,
      },
    );
    decide(database, id, "accepted", at);
    return {
      outcome: "accepted",
      suggestion: getSuggestion(database, id) ?? suggestion,
      member,
    };
  });

/** Remembered: the same branch, target and kind is never raised again. */
export const dismissSuggestion = (
  database: DatabaseSync,
  id: number,
  at: Date,
): DismissSuggestionResult =>
  inTransaction(database, () => {
    const suggestion = getSuggestion(database, id);
    if (suggestion === undefined) {
      return { outcome: "not-found" };
    }
    if (suggestion.state !== "open") {
      return { outcome: "not-open", suggestion };
    }
    decide(database, id, "dismissed", at);
    return { outcome: "dismissed", suggestion: getSuggestion(database, id) ?? suggestion };
  });

/** Drops an open suggestion whose evidence is gone. A decided one is kept as memory: false. */
export const withdrawSuggestion = (database: DatabaseSync, id: number): boolean =>
  Number(
    database.prepare("DELETE FROM grouping_suggestions WHERE id = ? AND state = 'open'").run(id)
      .changes,
  ) > 0;
