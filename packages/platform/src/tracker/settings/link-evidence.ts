import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type {
  EvidenceConfidence,
  EvidenceKind,
  EvidenceSource,
  LinkEvidence,
} from "@jarvis/core/tracker";

import type { MemberBranch } from "./feature-members.js";
import { refuseInvalid, requireFeatureId, resolveFeatureId } from "./features.js";
import { optionalField } from "./mirrors.js";
import { inTransaction } from "./transaction.js";

/** What a rule (or the user) found, before it's tied to a member. */
export interface EvidenceInput {
  source: EvidenceSource;
  kind: EvidenceKind;
  confidence: EvidenceConfidence;
  detail: string;
}

export const suggestionKindSchema = z.enum([
  "cherry-pick-trailer",
  "tracker-copy",
  "pr-base",
  "patch-id-overlap",
  "env-suffix-name",
  "same-pr-title",
  "pr-mention",
  "forked-from-feature-branch",
  "same-author-files",
  "cross-repo-pr-link",
  "cross-repo-branch-name",
  "cross-repo-pr-title",
  "cross-repo-author-time",
]);
export const evidenceKindSchema = z.enum([...suggestionKindSchema.options, "manual"]);
export const evidenceSourceSchema = z.enum(["auto", "manual"]);
export const evidenceConfidenceSchema = z.enum(["strong", "medium", "weak"]);

const timestampSchema = z.iso.datetime();

export const evidenceInputSchema = z
  .object({
    source: evidenceSourceSchema,
    kind: evidenceKindSchema,
    confidence: evidenceConfidenceSchema,
    detail: z.string(),
  })
  // Only the user writes `manual`; an accepted suggestion is manual evidence of its rule's kind.
  .refine((input) => input.kind !== "manual" || input.source === "manual", { path: ["kind"] });

const rowSchema = z.object({
  id: z.number().int(),
  feature_id: z.string().min(1),
  repository_id: z.string().min(1),
  branch_name: z.string().min(1),
  source: evidenceSourceSchema,
  kind: evidenceKindSchema,
  confidence: evidenceConfidenceSchema,
  detail: z.string(),
  created_at: timestampSchema,
});

const selectColumns =
  "id, feature_id, repository_id, branch_name, source, kind, confidence, detail, created_at";

// Every field is needed to explain a link, so a damaged row is hidden rather than half shown.
const toEvidence = (row: Record<string, unknown>): LinkEvidence | undefined => {
  const parsed = optionalField(rowSchema, row);
  return parsed === undefined
    ? undefined
    : {
        id: parsed.id,
        featureId: parsed.feature_id,
        repositoryId: parsed.repository_id,
        branchName: parsed.branch_name,
        source: parsed.source,
        kind: parsed.kind,
        confidence: parsed.confidence,
        detail: parsed.detail,
        createdAt: parsed.created_at,
      };
};

/** Oldest first. Resolves a merged id to its survivor. */
export const listEvidence = (database: DatabaseSync, featureId: string): LinkEvidence[] => {
  const resolved = resolveFeatureId(database, featureId);
  return resolved === undefined
    ? []
    : database
        .prepare(`SELECT ${selectColumns} FROM link_evidence WHERE feature_id = ? ORDER BY id`)
        .all(resolved)
        .flatMap((row) => toEvidence(row) ?? []);
};

/** Oldest first. */
export const listBranchEvidence = (database: DatabaseSync, branch: MemberBranch): LinkEvidence[] =>
  database
    .prepare(
      `SELECT ${selectColumns} FROM link_evidence WHERE repository_id = ? AND branch_name = ?
        ORDER BY id`,
    )
    .all(branch.repositoryId, branch.branchName)
    .flatMap((row) => toEvidence(row) ?? []);

/**
 * Records why a member is in its feature. The same finding again returns the stored row, so a sync
 * doesn't pile up copies. Refused unless the branch is a member of that feature (or its survivor).
 */
export const recordEvidence = (
  database: DatabaseSync,
  branch: MemberBranch,
  featureId: string,
  input: EvidenceInput,
  at: Date,
): LinkEvidence => {
  const parsed = evidenceInputSchema.safeParse(input);
  if (!parsed.success) {
    refuseInvalid("link evidence", new Set(parsed.error.issues.map(({ path }) => path.join("."))));
  }
  return inTransaction(database, () => {
    const resolved = requireFeatureId(database, featureId, "link evidence");
    const member = database
      .prepare(
        "SELECT 1 FROM feature_members WHERE repository_id = ? AND branch_name = ? AND feature_id = ?",
      )
      .get(branch.repositoryId, branch.branchName, resolved);
    if (member === undefined) {
      refuseInvalid("link evidence", ["branch"]);
    }
    const values = {
      feature_id: resolved,
      repository_id: branch.repositoryId,
      branch_name: branch.branchName,
      source: input.source,
      kind: input.kind,
      confidence: input.confidence,
      detail: input.detail,
    };
    const existing = database
      .prepare(
        `SELECT ${selectColumns} FROM link_evidence WHERE feature_id = :feature_id
          AND repository_id = :repository_id AND branch_name = :branch_name AND source = :source
          AND kind = :kind AND confidence = :confidence AND detail = :detail`,
      )
      .get(values);
    const row =
      existing ??
      database
        .prepare(
          `INSERT INTO link_evidence (feature_id, repository_id, branch_name, source, kind, confidence,
              detail, created_at)
            VALUES (:feature_id, :repository_id, :branch_name, :source, :kind, :confidence, :detail,
              :created_at)
            RETURNING ${selectColumns}`,
        )
        .get({ ...values, created_at: at.toISOString() });
    return (
      (row === undefined ? undefined : toEvidence(row)) ?? refuseInvalid("link evidence", ["id"])
    );
  });
};

/** Drops what explained a branch's place in a feature, once it's no longer there. */
export const deleteBranchEvidence = (
  database: DatabaseSync,
  branch: MemberBranch,
  featureId: string,
): void => {
  database
    .prepare(
      "DELETE FROM link_evidence WHERE repository_id = ? AND branch_name = ? AND feature_id = ?",
    )
    .run(branch.repositoryId, branch.branchName, featureId);
};
