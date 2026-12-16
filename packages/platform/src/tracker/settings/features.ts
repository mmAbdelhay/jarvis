import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type {
  EvidenceSource,
  Feature,
  FeatureHold,
  FeatureKind,
  FeatureState,
  TargetEnvironments,
} from "@jarvis/core/tracker";
import { ConflictError, featureKindSchema } from "@jarvis/core/tracker";

import { optionalField } from "./mirrors.js";
import { inTransaction } from "./transaction.js";
import { defaultWorkspaceId, featureWorkspaceId, featureWorkspaceSql } from "./workspaces.js";

/** A new feature. A manual one (the user made it) has a manual title and kind. */
export interface FeatureCreation {
  source: EvidenceSource;
  title: string;
  kind: FeatureKind;
  /** Automatic only: the kind came from the base heuristic. */
  kindGuessed?: boolean;
  originBase?: string | null;
  /** Set once; members from another workspace are refused. Defaults to the default workspace. */
  workspaceId?: string;
}

/** What grouping may change. A manual title or kind is left as it is. */
export interface AutomaticFeatureUpdate {
  title?: string;
  kind?: FeatureKind;
  /** Given with a kind, or alone to change only the flag; a new kind without it isn't a guess. */
  kindGuessed?: boolean;
  /** Null clears it. */
  originBase?: string | null;
}

/** What the user may change. A title or kind written here is manual from then on. */
export interface ManualFeatureUpdate {
  title?: string;
  kind?: FeatureKind;
  notes?: string;
  /** Replaces the set: `'all'`, or only these (none when empty). */
  targetEnvironments?: TargetEnvironments;
  /** Replaces the set. */
  extraRepositoryIds?: string[];
}

export interface FeatureListOptions {
  includeArchived?: boolean;
}

// Hops followed when resolving a merged id; merges flatten chains, so more means a damaged store.
const MAX_MERGE_HOPS = 20;

const featureIdPattern = /^F-\d{4,}$/u;
const timestampSchema = z.iso.datetime();
const titleSchema = z.string().refine((title) => title.trim() !== "");
const originBaseSchema = z.string().min(1).nullable();

const requiredFieldsSchema = z.object({
  id: z.string().regex(featureIdPattern),
  workspace_id: z.string().min(1),
  title: titleSchema,
  kind: featureKindSchema,
  state: z.enum(["active", "done", "archived"]),
  created_at: timestampSchema,
});

const creationSchema = z
  .object({
    source: z.enum(["auto", "manual"]),
    title: titleSchema,
    kind: featureKindSchema,
    kindGuessed: z.boolean().optional(),
    originBase: originBaseSchema.optional(),
    workspaceId: z.string().min(1).optional(),
  })
  .refine((creation) => creation.source === "auto" || creation.kindGuessed !== true, {
    path: ["kindGuessed"],
  });

const automaticUpdateSchema = z.object({
  title: titleSchema.optional(),
  kind: featureKindSchema.optional(),
  kindGuessed: z.boolean().optional(),
  originBase: originBaseSchema.optional(),
});

const uniqueList = z
  .array(z.string().min(1))
  .refine((values) => new Set(values).size === values.length);

const manualUpdateSchema = z.object({
  title: titleSchema.optional(),
  kind: featureKindSchema.optional(),
  notes: z.string().optional(),
  targetEnvironments: z.union([z.literal("all"), uniqueList]).optional(),
  extraRepositoryIds: uniqueList.optional(),
});

const selectColumns = `id, workspace_id, title, title_manual, kind, kind_manual, kind_guessed, origin_base, notes,
  state, targets_all_environments, created_at, updated_at, done_at`;

/** The store refused a write whose fields don't fit what it holds now. */
export class StoreRefusalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreRefusalError";
  }
}

/** Throws naming the fields that failed, never their values. */
export const refuseInvalid = (what: string, fields: Iterable<string>): never => {
  throw new StoreRefusalError(
    `Refusing to store ${what} with invalid fields: ${[...fields].join(", ")}`,
  );
};

const assertValid = (what: string, schema: z.ZodType, value: unknown): void => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    refuseInvalid(what, new Set(parsed.error.issues.map((issue) => issue.path.join("."))));
  }
};

export const formatFeatureId = (counter: number): string => `F-${String(counter).padStart(4, "0")}`;

/** The id a feature now goes by: itself, or the survivor it was merged into. Undefined if unknown. */
export const resolveFeatureId = (database: DatabaseSync, id: string): string | undefined => {
  const statement = database.prepare("SELECT merged_into FROM features WHERE id = ?");
  let current = id;
  for (let hop = 0; hop <= MAX_MERGE_HOPS; hop += 1) {
    const row = statement.get(current);
    if (row === undefined) {
      return undefined;
    }
    if (typeof row.merged_into !== "string") {
      return current;
    }
    current = row.merged_into;
  }
  return undefined;
};

/** `resolveFeatureId`, throwing for an unknown feature. */
export const requireFeatureId = (database: DatabaseSync, id: string, what: string): string =>
  resolveFeatureId(database, id) ?? refuseInvalid(what, ["featureId"]);

interface FeatureDetails {
  targets: Map<string, string[]>;
  holds: Map<string, FeatureHold[]>;
  extras: Map<string, string[]>;
}

const groupBy = <Item>(
  rows: Array<Record<string, unknown>>,
  toItem: (row: Record<string, unknown>) => Item | undefined,
): Map<string, Item[]> => {
  const grouped = new Map<string, Item[]>();
  for (const row of rows) {
    const item = toItem(row);
    if (typeof row.feature_id === "string" && item !== undefined) {
      grouped.set(row.feature_id, [...(grouped.get(row.feature_id) ?? []), item]);
    }
  }
  return grouped;
};

const loadDetails = (database: DatabaseSync, ids: readonly string[]): FeatureDetails => {
  const scope = "WHERE feature_id IN (SELECT value FROM json_each(?))";
  const idList = JSON.stringify(ids);
  const text = (value: unknown): string | undefined =>
    typeof value === "string" && value !== "" ? value : undefined;
  // The position in the feature's own workspace; qualified, as environments has a name column too.
  const inPromotionOrder = (table: string): string =>
    `ORDER BY (SELECT position FROM environments
        WHERE name = ${table}.environment
          AND workspace_id = ${featureWorkspaceSql(`${table}.feature_id`)}),
      environment`;
  return {
    targets: groupBy(
      database
        .prepare(
          `SELECT feature_id, environment FROM feature_target_environments ${scope}
            ${inPromotionOrder("feature_target_environments")}`,
        )
        .all(idList),
      (row) => text(row.environment),
    ),
    holds: groupBy(
      database
        .prepare(
          `SELECT feature_id, environment, note, created_at FROM feature_holds ${scope}
            ${inPromotionOrder("feature_holds")}`,
        )
        .all(idList),
      (row) => {
        const environment = text(row.environment);
        const createdAt = optionalField(timestampSchema, row.created_at);
        return environment === undefined || createdAt === undefined
          ? undefined
          : { environment, note: optionalField(z.string(), row.note) ?? "", createdAt };
      },
    ),
    extras: groupBy(
      database
        .prepare(
          `SELECT feature_id, repository_id FROM feature_extra_repositories ${scope}
            ORDER BY repository_id`,
        )
        .all(idList),
      (row) => text(row.repository_id),
    ),
  };
};

// A hand-edited or older database must not crash every read: a bad optional field reads as absent.
const toFeature = (row: Record<string, unknown>, details: FeatureDetails): Feature | undefined => {
  const required = requiredFieldsSchema.safeParse(row);
  if (!required.success) {
    return undefined;
  }
  const {
    id,
    workspace_id: workspaceId,
    title,
    kind,
    state,
    created_at: createdAt,
  } = required.data;
  const kindManual = row.kind_manual === 1;
  return {
    id,
    workspaceId,
    title,
    titleManual: row.title_manual === 1,
    kind,
    kindManual,
    kindGuessed: !kindManual && row.kind_guessed === 1,
    originBase: optionalField(originBaseSchema, row.origin_base) ?? null,
    extraRepositoryIds: details.extras.get(id) ?? [],
    // Only an explicit 0 restricts, so a damaged flag can't hide the feature from every environment.
    targetEnvironments:
      row.targets_all_environments === 0 ? (details.targets.get(id) ?? []) : "all",
    holds: details.holds.get(id) ?? [],
    state: state satisfies FeatureState,
    notes: optionalField(z.string(), row.notes) ?? "",
    createdAt,
    updatedAt: optionalField(timestampSchema, row.updated_at) ?? createdAt,
    doneAt: state === "done" ? (optionalField(timestampSchema, row.done_at) ?? null) : null,
  };
};

/** Resolves a merged id to its survivor. */
export const getFeature = (database: DatabaseSync, id: string): Feature | undefined => {
  const resolved = resolveFeatureId(database, id);
  if (resolved === undefined) {
    return undefined;
  }
  const row = database.prepare(`SELECT ${selectColumns} FROM features WHERE id = ?`).get(resolved);
  return row === undefined ? undefined : toFeature(row, loadDetails(database, [resolved]));
};

/** By number, merged-away features never; archived ones only when asked. */
export const listFeatures = (
  database: DatabaseSync,
  options: FeatureListOptions = {},
): Feature[] => {
  const archived = options.includeArchived === true ? "" : "AND state <> 'archived'";
  const rows = database
    .prepare(
      `SELECT ${selectColumns} FROM features WHERE merged_into IS NULL ${archived}
        ORDER BY CAST(substr(id, 3) AS INTEGER)`,
    )
    .all();
  const details = loadDetails(
    database,
    rows.flatMap((row) => (typeof row.id === "string" ? [row.id] : [])),
  );
  return rows.flatMap((row) => toFeature(row, details) ?? []);
};

// Never behind an existing id, so a hand-edited counter can't hand out a taken one.
const nextFeatureId = (database: DatabaseSync): string => {
  const row = database
    .prepare(
      `UPDATE feature_id_counter SET last_number = max(last_number,
          (SELECT ifnull(max(CAST(substr(id, 3) AS INTEGER)), 0) FROM features)) + 1
        WHERE id = 1 RETURNING last_number`,
    )
    .get();
  return formatFeatureId(Number(row?.last_number));
};

/** Takes the next id from the counter. Throws on invalid fields, without using up an id. */
export const createFeature = (
  database: DatabaseSync,
  creation: FeatureCreation,
  at: Date,
): Feature => {
  assertValid("a feature", creationSchema, creation);
  return inTransaction(database, () => {
    const id = nextFeatureId(database);
    const manual = creation.source === "manual" ? 1 : 0;
    const time = at.toISOString();
    database
      .prepare(
        `INSERT INTO features (id, workspace_id, title, title_manual, kind, kind_manual,
            kind_guessed, origin_base, state, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(
        id,
        creation.workspaceId ?? defaultWorkspaceId(database),
        creation.title,
        manual,
        creation.kind,
        manual,
        creation.kindGuessed === true ? 1 : 0,
        creation.originBase ?? null,
        time,
        time,
      );
    return getFeature(database, id) ?? refuseInvalid("a feature", ["id"]);
  });
};

/**
 * Grouping's write path: a manual title or kind is kept, whatever the update says. The update time
 * moves only when something changed, so a sync doesn't touch every feature. Writes to the survivor
 * of a merged id. Undefined for an unknown feature.
 */
export const applyAutomaticFeatureUpdate = (
  database: DatabaseSync,
  id: string,
  update: AutomaticFeatureUpdate,
  at: Date,
): Feature | undefined => {
  assertValid("a feature", automaticUpdateSchema, update);
  return inTransaction(database, () => {
    const current = getFeature(database, id);
    if (current === undefined) {
      return undefined;
    }
    const title = current.titleManual ? current.title : (update.title ?? current.title);
    let { kind, kindGuessed } = current;
    if (!current.kindManual && update.kind !== undefined) {
      kind = update.kind;
      kindGuessed = update.kindGuessed ?? false;
    } else if (!current.kindManual && update.kindGuessed !== undefined) {
      kindGuessed = update.kindGuessed;
    }
    const originBase = update.originBase === undefined ? current.originBase : update.originBase;
    if (
      title === current.title &&
      kind === current.kind &&
      kindGuessed === current.kindGuessed &&
      originBase === current.originBase
    ) {
      return current;
    }
    database
      .prepare(
        `UPDATE features SET title = ?, kind = ?, kind_guessed = ?, origin_base = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(title, kind, kindGuessed ? 1 : 0, originBase, at.toISOString(), current.id);
    return getFeature(database, current.id);
  });
};

const assertKnown = (
  database: DatabaseSync,
  what: string,
  field: string,
  query: string,
  values: readonly string[],
  ...scope: string[]
): void => {
  const known = new Set(
    database
      .prepare(query)
      .all(JSON.stringify(values), ...scope)
      .map((row) => String(row.name)),
  );
  if (values.some((value) => !known.has(value))) {
    refuseInvalid(what, [field]);
  }
};

// Scoped by the feature id, the second parameter: a feature uses its workspace's environments.
const knownEnvironments = `SELECT name FROM environments
  WHERE name IN (SELECT value FROM json_each(?)) AND workspace_id = ${featureWorkspaceSql("?")}`;
// The same: a feature's extra repos are its workspace's, so another workspace's reads as unknown.
const knownRepositories = `SELECT id AS name FROM repositories
  WHERE id IN (SELECT value FROM json_each(?)) AND workspace_id = ${featureWorkspaceSql("?")}`;

const replaceTargets = (database: DatabaseSync, id: string, targets: TargetEnvironments): void => {
  database
    .prepare("UPDATE features SET targets_all_environments = ? WHERE id = ?")
    .run(targets === "all" ? 1 : 0, id);
  database.prepare("DELETE FROM feature_target_environments WHERE feature_id = ?").run(id);
  const insert = database.prepare(
    "INSERT INTO feature_target_environments (feature_id, environment) VALUES (?, ?)",
  );
  for (const environment of targets === "all" ? [] : targets) {
    insert.run(id, environment);
  }
};

/** The user's write path: a title or kind given here becomes manual. Undefined for an unknown feature. */
export const applyManualFeatureUpdate = (
  database: DatabaseSync,
  id: string,
  update: ManualFeatureUpdate,
  at: Date,
): Feature | undefined => {
  assertValid("a feature", manualUpdateSchema, update);
  return inTransaction(database, () => {
    const current = getFeature(database, id);
    if (current === undefined) {
      return undefined;
    }
    const { targetEnvironments, extraRepositoryIds } = update;
    if (targetEnvironments !== undefined && targetEnvironments !== "all") {
      assertKnown(
        database,
        "a feature",
        "targetEnvironments",
        knownEnvironments,
        targetEnvironments,
        current.id,
      );
    }
    if (extraRepositoryIds !== undefined) {
      assertKnown(
        database,
        "a feature",
        "extraRepositoryIds",
        knownRepositories,
        extraRepositoryIds,
        current.id,
      );
    }
    const manualTitle = update.title !== undefined;
    const manualKind = update.kind !== undefined;
    database
      .prepare(
        `UPDATE features SET title = ?, title_manual = ?, kind = ?, kind_manual = ?, kind_guessed = ?,
            notes = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        update.title ?? current.title,
        manualTitle || current.titleManual ? 1 : 0,
        update.kind ?? current.kind,
        manualKind || current.kindManual ? 1 : 0,
        !manualKind && current.kindGuessed ? 1 : 0,
        update.notes ?? current.notes,
        at.toISOString(),
        current.id,
      );
    if (targetEnvironments !== undefined) {
      replaceTargets(database, current.id, targetEnvironments);
    }
    if (extraRepositoryIds !== undefined) {
      database
        .prepare("DELETE FROM feature_extra_repositories WHERE feature_id = ?")
        .run(current.id);
      const insert = database.prepare(
        "INSERT INTO feature_extra_repositories (feature_id, repository_id) VALUES (?, ?)",
      );
      for (const repositoryId of extraRepositoryIds) {
        insert.run(current.id, repositoryId);
      }
    }
    return getFeature(database, current.id);
  });
};

const touch = (database: DatabaseSync, id: string, at: Date): void => {
  database.prepare("UPDATE features SET updated_at = ? WHERE id = ?").run(at.toISOString(), id);
};

/** Sets or replaces the hold on one environment. Undefined for an unknown feature. */
export const setFeatureHold = (
  database: DatabaseSync,
  id: string,
  environment: string,
  note: string,
  at: Date,
): Feature | undefined =>
  inTransaction(database, () => {
    const resolved = resolveFeatureId(database, id);
    if (resolved === undefined) {
      return undefined;
    }
    assertKnown(database, "a hold", "environment", knownEnvironments, [environment], resolved);
    database
      .prepare(
        `INSERT INTO feature_holds (feature_id, environment, note, created_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (feature_id, environment) DO UPDATE SET
            note = excluded.note, created_at = excluded.created_at`,
      )
      .run(resolved, environment, note, at.toISOString());
    touch(database, resolved, at);
    return getFeature(database, resolved);
  });

/** Undefined for an unknown feature; releasing a hold that isn't there changes nothing. */
export const releaseFeatureHold = (
  database: DatabaseSync,
  id: string,
  environment: string,
  at: Date,
): Feature | undefined =>
  inTransaction(database, () => {
    const resolved = resolveFeatureId(database, id);
    if (resolved === undefined) {
      return undefined;
    }
    const { changes } = database
      .prepare("DELETE FROM feature_holds WHERE feature_id = ? AND environment = ?")
      .run(resolved, environment);
    if (Number(changes) > 0) {
      touch(database, resolved, at);
    }
    return getFeature(database, resolved);
  });

/** Undefined for an unknown feature. */
export const archiveFeature = (database: DatabaseSync, id: string, at: Date): Feature | undefined =>
  inTransaction(database, () => {
    const resolved = resolveFeatureId(database, id);
    if (resolved === undefined) {
      return undefined;
    }
    database
      .prepare(
        "UPDATE features SET state = 'archived', done_at = NULL, updated_at = ? WHERE id = ?",
      )
      .run(at.toISOString(), resolved);
    return getFeature(database, resolved);
  });

/** A state change auto `done` asks for: only between `active` and `done`, from what its run saw. */
export interface AutomaticStateChange {
  featureId: string;
  from: FeatureState;
  to: FeatureState;
}

export interface AutomaticStateChangesResult<Change extends AutomaticStateChange> {
  applied: Change[];
  /** The feature isn't in the state the run saw any more: changed, archived, merged away or gone. */
  refused: Change[];
}

const automaticStateChangeSchema = z
  .object({
    featureId: z.string().regex(featureIdPattern),
    from: z.enum(["active", "done"]),
    to: z.enum(["active", "done"]),
  })
  .refine((change) => change.from !== change.to, { path: ["to"] });

/**
 * Auto `done`'s write path, all in one transaction. Each change is written only if the feature
 * still has the state its run saw and wasn't merged away, so a manual archive in between always
 * wins; `done_at` is set with `done` and cleared on reopening. `stillCurrent` is asked inside the
 * write: false refuses every change, since members or PRs may have moved since the run. Throws,
 * writing nothing, for a change that isn't between `active` and `done`.
 */
export const applyAutomaticStateChanges = <Change extends AutomaticStateChange>(
  database: DatabaseSync,
  changes: readonly Change[],
  at: Date,
  stillCurrent: () => boolean = () => true,
): AutomaticStateChangesResult<Change> => {
  for (const change of changes) {
    assertValid("a state change", automaticStateChangeSchema, change);
  }
  return inTransaction(database, () => {
    if (!stillCurrent()) {
      return { applied: [], refused: [...changes] };
    }
    const time = at.toISOString();
    const update = database.prepare(
      `UPDATE features SET state = :to, done_at = iif(:to = 'done', :time, NULL), updated_at = :time
        WHERE id = :id AND state = :from AND merged_into IS NULL`,
    );
    const result: AutomaticStateChangesResult<Change> = { applied: [], refused: [] };
    for (const change of changes) {
      const { changes: written } = update.run({
        id: change.featureId,
        from: change.from,
        to: change.to,
        time,
      });
      result[Number(written) > 0 ? "applied" : "refused"].push(change);
    }
    return result;
  });
};

const featureNumber = (id: string): number => Number(id.slice(2));

// Suggestions keyed as the unique index keys them, apart from the target feature.
const sameSuggestion = `other.repository_id = grouping_suggestions.repository_id
  AND other.branch_name = grouping_suggestions.branch_name AND other.kind = grouping_suggestions.kind
  AND other.target_repository_id IS NULL`;

const moveSuggestions = (database: DatabaseSync, survivor: string, merged: string): void => {
  // A dismissal or acceptance on either side outlives the merge.
  database
    .prepare(
      `UPDATE grouping_suggestions SET state = other.state, decided_at = other.decided_at
        FROM grouping_suggestions AS other
        WHERE grouping_suggestions.target_feature_id = :survivor AND grouping_suggestions.state = 'open'
          AND other.target_feature_id = :merged AND other.state <> 'open' AND ${sameSuggestion}`,
    )
    .run({ survivor, merged });
  database
    .prepare(
      `DELETE FROM grouping_suggestions WHERE target_feature_id = :merged AND EXISTS (
          SELECT 1 FROM grouping_suggestions AS other
            WHERE other.target_feature_id = :survivor AND ${sameSuggestion})`,
    )
    .run({ survivor, merged });
  database
    .prepare("UPDATE grouping_suggestions SET target_feature_id = ? WHERE target_feature_id = ?")
    .run(survivor, merged);
  // Open suggestions the merge has fulfilled: the branch is in the feature it was suggested for.
  database
    .prepare(
      `DELETE FROM grouping_suggestions WHERE state = 'open' AND EXISTS (
          SELECT 1 FROM feature_members AS member
            WHERE member.repository_id = grouping_suggestions.repository_id
              AND member.branch_name = grouping_suggestions.branch_name
              AND member.feature_id = :survivor
              AND (grouping_suggestions.target_feature_id = :survivor OR EXISTS (
                SELECT 1 FROM feature_members AS target
                  WHERE target.repository_id = grouping_suggestions.target_repository_id
                    AND target.branch_name = grouping_suggestions.target_branch_name
                    AND target.feature_id = :survivor)))`,
    )
    .run({ survivor });
  // Open suggestions now pointing at a feature the branch is unlinked from, on either side.
  database
    .prepare(
      `DELETE FROM grouping_suggestions WHERE state = 'open' AND EXISTS (
          SELECT 1 FROM manual_unlinks AS unlink
            WHERE unlink.repository_id = grouping_suggestions.repository_id
              AND unlink.branch_name = grouping_suggestions.branch_name
              AND unlink.feature_id IN (:survivor, :merged))
        AND (target_feature_id = :survivor OR EXISTS (
          SELECT 1 FROM feature_members AS target
            WHERE target.repository_id = grouping_suggestions.target_repository_id
              AND target.branch_name = grouping_suggestions.target_branch_name
              AND target.feature_id = :survivor))`,
    )
    .run({ survivor, merged });
};

// Automatic members of `memberFeature` that the user unlinked from `unlinkFeature`, with their evidence.
const dropUnlinkedAutomaticMembers = (
  database: DatabaseSync,
  memberFeature: string,
  unlinkFeature: string,
): void => {
  const unlinked = (table: string) => `EXISTS (SELECT 1 FROM manual_unlinks AS unlink
      WHERE unlink.feature_id = :unlinkFeature AND unlink.repository_id = ${table}.repository_id
        AND unlink.branch_name = ${table}.branch_name)`;
  const ids = { memberFeature, unlinkFeature };
  database
    .prepare(
      `DELETE FROM link_evidence WHERE feature_id = :memberFeature AND EXISTS (
          SELECT 1 FROM feature_members AS member
            WHERE member.feature_id = :memberFeature AND member.source = 'auto'
              AND member.repository_id = link_evidence.repository_id
              AND member.branch_name = link_evidence.branch_name AND ${unlinked("member")})`,
    )
    .run(ids);
  database
    .prepare(
      `DELETE FROM feature_members WHERE feature_id = :memberFeature AND source = 'auto'
        AND ${unlinked("feature_members")}`,
    )
    .run(ids);
};

const mergeFields = (
  database: DatabaseSync,
  survivor: Feature,
  merged: Feature,
  at: Date,
): void => {
  const takeTitle = !survivor.titleManual && merged.titleManual;
  const takeKind = !survivor.kindManual && merged.kindManual;
  const notes = [survivor.notes, merged.notes].filter((note) => note.trim() !== "").join("\n\n");
  // The user archived the survivor; grouping suggests rather than merges into it (decision log).
  const reopen = survivor.state === "done" && merged.state === "active";
  const state = reopen ? "active" : survivor.state;
  database
    .prepare(
      `UPDATE features SET title = ?, title_manual = ?, kind = ?, kind_manual = ?, kind_guessed = ?,
          origin_base = ?, notes = ?, state = ?, done_at = ?, updated_at = ?
        WHERE id = ?`,
    )
    .run(
      takeTitle ? merged.title : survivor.title,
      takeTitle || survivor.titleManual ? 1 : 0,
      takeKind ? merged.kind : survivor.kind,
      takeKind || survivor.kindManual ? 1 : 0,
      takeKind ? 0 : survivor.kindGuessed ? 1 : 0,
      survivor.originBase ?? merged.originBase,
      notes,
      state,
      state === "done" ? survivor.doneAt : null,
      at.toISOString(),
      survivor.id,
    );
};

/**
 * Merges two features into the older one (decision 1), all or nothing: members, evidence,
 * suggestions, holds, unlinks and extra repos move; a manual title or kind, notes, a target
 * restriction and origin base fill in where the survivor has none. An unlink on either side removes
 * an automatic member from the other, and a manual member clears it. An archived survivor stays
 * archived. The newer keeps its row
 * pointing at the survivor, so its id still resolves. Either id may be a merged one. Throws for an
 * unknown feature or two ids that are already one.
 */
export const mergeFeatures = (
  database: DatabaseSync,
  firstId: string,
  secondId: string,
  at: Date,
): Feature =>
  inTransaction(database, () => {
    const first = getFeature(database, firstId);
    const second = getFeature(database, secondId);
    if (first === undefined || second === undefined || first.id === second.id) {
      return refuseInvalid("a feature merge", ["featureId"]);
    }
    // A merge moves every member: across workspaces it would mix them (docs/03 "Workspace").
    if (featureWorkspaceId(database, first.id) !== featureWorkspaceId(database, second.id)) {
      throw new ConflictError(
        `${first.id} and ${second.id} are in different workspaces and can't be merged.`,
      );
    }
    const [survivor, merged] =
      featureNumber(first.id) < featureNumber(second.id) ? [first, second] : [second, first];
    const ids = { survivor: survivor.id, merged: merged.id };
    mergeFields(database, survivor, merged, at);
    // Unlinks outrank automatic members on both sides; a manual member outranks an unlink.
    dropUnlinkedAutomaticMembers(database, merged.id, survivor.id);
    database
      .prepare(
        `DELETE FROM manual_unlinks WHERE feature_id = :survivor AND EXISTS (
            SELECT 1 FROM feature_members AS member
              WHERE member.feature_id = :merged AND member.source = 'manual'
                AND member.repository_id = manual_unlinks.repository_id
                AND member.branch_name = manual_unlinks.branch_name)`,
      )
      .run(ids);
    database
      .prepare("UPDATE feature_members SET feature_id = :survivor WHERE feature_id = :merged")
      .run(ids);
    database
      .prepare("UPDATE link_evidence SET feature_id = :survivor WHERE feature_id = :merged")
      .run(ids);
    dropUnlinkedAutomaticMembers(database, survivor.id, merged.id);
    moveSuggestions(database, survivor.id, merged.id);
    // Only a manual member is left in the survivor to stand against a merged-side unlink.
    database
      .prepare(
        `INSERT OR IGNORE INTO manual_unlinks (repository_id, branch_name, feature_id, created_at)
          SELECT repository_id, branch_name, :survivor, created_at FROM manual_unlinks AS unlink
            WHERE feature_id = :merged AND NOT EXISTS (SELECT 1 FROM feature_members AS member
              WHERE member.repository_id = unlink.repository_id
                AND member.branch_name = unlink.branch_name AND member.feature_id = :survivor)`,
      )
      .run(ids);
    database.prepare("DELETE FROM manual_unlinks WHERE feature_id = ?").run(merged.id);
    database
      .prepare(
        `INSERT OR IGNORE INTO feature_holds (feature_id, environment, note, created_at)
          SELECT :survivor, environment, note, created_at FROM feature_holds WHERE feature_id = :merged`,
      )
      .run(ids);
    database
      .prepare(
        `INSERT OR IGNORE INTO feature_extra_repositories (feature_id, repository_id)
          SELECT :survivor, repository_id FROM feature_extra_repositories WHERE feature_id = :merged`,
      )
      .run(ids);
    // A restriction on either side is a choice the user made; the survivor's wins.
    if (survivor.targetEnvironments === "all" && merged.targetEnvironments !== "all") {
      replaceTargets(database, survivor.id, merged.targetEnvironments);
    }
    for (const table of [
      "feature_holds",
      "feature_extra_repositories",
      "feature_target_environments",
    ]) {
      database.prepare(`DELETE FROM ${table} WHERE feature_id = ?`).run(merged.id);
    }
    database
      .prepare("UPDATE features SET merged_into = :survivor WHERE merged_into = :merged")
      .run(ids);
    database
      .prepare("UPDATE features SET merged_into = :survivor, updated_at = :at WHERE id = :merged")
      .run({ ...ids, at: at.toISOString() });
    return getFeature(database, survivor.id) ?? refuseInvalid("a feature merge", ["featureId"]);
  });
