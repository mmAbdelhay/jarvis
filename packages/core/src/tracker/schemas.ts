import { z } from "zod";

import { MAX_DELETE_BRANCHES } from "./branch-cleanup.js";
import type { ActionKind, FeatureKind } from "./model.js";

import { parseSshRemote } from "./remote-url.js";

// Input schemas for every settings change. The service parses with these; MCP tools reuse them (M4).

type ExactPartialShape<Shape extends z.ZodRawShape> = {
  [Key in keyof Shape]: z.ZodExactOptional<Shape[Key]>;
};

/** Like `.partial()`, but a key that is present must not be `undefined` (matches exactOptionalPropertyTypes). */
const exactPartial = <Shape extends z.ZodRawShape>(shape: Shape): ExactPartialShape<Shape> =>
  Object.fromEntries(
    Object.entries(shape).map(([key, schema]) => [key, z.exactOptional(schema)]),
  ) as ExactPartialShape<Shape>;

export const SYNC_INTERVAL_MINUTES = { min: 1, max: 1440 } as const;
export const FIRST_SYNC_WINDOW_DAYS = { min: 1, max: 3650 } as const;
// Below 1024 needs root on Linux and macOS.
export const MCP_PORT = { min: 1024, max: 65_535 } as const;
export const LABEL_MAX_LENGTH = 50;

/** User and organisation names; looser than GitHub's sign-up rule so EMU (`_`) and legacy logins pass. */
export const githubOwnerSchema = z
  .string()
  .min(1, { error: "Enter a GitHub name" })
  .max(39, { error: "GitHub names are at most 39 characters" })
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_-]*$/u, {
    error: 'Use letters, digits, "-" and "_", not starting with "-" (GitHub name rules)',
  });

export const githubRepositoryNameSchema = z
  .string()
  .max(100, { error: "Repository names are at most 100 characters" })
  .regex(/^[A-Za-z0-9._-]+$/u, { error: 'Use letters, digits, "-", "_" and "."' })
  .refine((name) => name !== "." && name !== "..", {
    error: 'A repository can\'t be named "." or ".."',
  });

export const labelSchema = z
  .string()
  .trim()
  .min(1, { error: "Enter a label" })
  .max(LABEL_MAX_LENGTH, { error: `Labels are at most ${LABEL_MAX_LENGTH} characters` });

// The essentials of `git check-ref-format --branch`, checked in this order so the first message is the most useful.
const branchNameRules: ReadonlyArray<[test: (name: string) => boolean, message: string]> = [
  [
    // Char codes up to 32 (controls and space) and 127 (DEL); a regex here trips no-control-regex.
    (name) =>
      [...name].every(
        (character) => character.charCodeAt(0) > 32 && character.charCodeAt(0) !== 127,
      ),
    "Branch names can't contain spaces or control characters",
  ],
  [(name) => !/[~^:?*[\\]/u.test(name), "Branch names can't contain ~ ^ : ? * [ or \\"],
  [(name) => !name.includes(".."), 'Branch names can\'t contain ".."'],
  [(name) => !name.includes("@{"), 'Branch names can\'t contain "@{"'],
  [(name) => !name.includes("//"), 'Branch names can\'t contain "//"'],
  [(name) => !name.startsWith("-"), 'Branch names can\'t start with "-"'],
  [
    (name) => !name.startsWith("/") && !name.endsWith("/"),
    'Branch names can\'t start or end with "/"',
  ],
  [(name) => !name.endsWith("."), 'Branch names can\'t end with "."'],
  [(name) => !/\.lock(?:\/|$)/u.test(name), 'No part of a branch name can end with ".lock"'],
  [(name) => !/(?:^|\/)\./u.test(name), 'No part of a branch name can start with "."'],
  [(name) => name !== "@", 'A branch can\'t be named "@"'],
];

export const branchNameSchema = z
  .string()
  .min(1, { error: "Enter a branch name" })
  .superRefine((name, refinement) => {
    const broken = branchNameRules.find(([test]) => !test(name));
    if (broken !== undefined) {
      refinement.addIssue({ code: "custom", message: broken[1] });
    }
  });

export const environmentNameSchema = z
  .string()
  .min(1, { error: "Enter an environment name" })
  .max(LABEL_MAX_LENGTH, {
    error: `Environment names are at most ${LABEL_MAX_LENGTH} characters`,
  })
  .regex(/^[A-Za-z0-9_-]+$/u, { error: 'Use letters, digits, "-" and "_"' })
  // A leading "-" would turn `{env}/{branch}` copy names into invalid refs or git options.
  .refine((name) => !name.startsWith("-"), { error: 'Environment names can\'t start with "-"' });

/**
 * `order` and `workspaceId` are accepted because they're part of `Environment`, but the list
 * position and the workspace saved to are what count.
 */
export const environmentSchema = z.strictObject({
  workspaceId: z.string().exactOptional(),
  name: environmentNameSchema,
  order: z.number().exactOptional(),
  color: z.string().trim().min(1).max(50).exactOptional(),
});

export const environmentListSchema = z
  .array(environmentSchema)
  .min(1, { error: "Keep at least one environment" })
  .superRefine((environments, refinement) => {
    const seen = new Set<string>();
    environments.forEach((environment, i) => {
      // Case-insensitive so "dev" and "Dev" can't both appear as columns.
      const key = environment.name.toLowerCase();
      if (seen.has(key)) {
        refinement.addIssue({
          code: "custom",
          path: [i, "name"],
          message: `Environment "${environment.name}" is listed more than once`,
        });
      }
      seen.add(key);
    });
  });

export const repositoryEnvironmentSchema = z.strictObject({
  environment: environmentNameSchema,
  branch: branchNameSchema,
});

export const repositoryEnvironmentListSchema = z
  .array(repositoryEnvironmentSchema)
  .superRefine((mapping, refinement) => {
    const seen = new Set<string>();
    mapping.forEach((entry, i) => {
      if (seen.has(entry.environment)) {
        refinement.addIssue({
          code: "custom",
          path: [i, "environment"],
          message: `Environment "${entry.environment}" is mapped more than once`,
        });
      }
      seen.add(entry.environment);
    });
  });

const sshHostSchema = z
  .string()
  .min(1, { error: "Enter an SSH host" })
  .max(253)
  .regex(/^\S+$/u, { error: "SSH hosts can't contain spaces" });

const remoteUrlSchema = z
  .string()
  .min(1, { error: "Enter a remote URL or leave it out" })
  .max(2000)
  .regex(/^\S+$/u, { error: "Remote URLs can't contain spaces" })
  // The account check can only prove which key an SSH remote uses (docs/05 "Account check").
  .refine((url) => parseSshRemote(url) !== undefined, {
    error:
      "Only SSH remotes are supported, e.g. git@github-work:owner/name.git or ssh://git@host/owner/name.git",
  });

export const entityIdSchema = z.string().min(1, { error: "Missing id" });

/** A name looked up among the tracked branches as git listed it, so no branch-name rules apply. */
export const trackedBranchNameSchema = z.string().min(1, { error: "Enter a branch name" });

export const trackedBranchListOptionsSchema = z.strictObject({
  includeDeleted: z.boolean().optional(),
});

export const gitHubRepositoryInspectSchema = z.strictObject({
  owner: z.string().trim().min(1, { error: "Enter the repository owner" }),
  name: z.string().trim().min(1, { error: "Enter the repository name" }),
  profileIds: z.array(entityIdSchema).optional(),
});

/** A full object name as git prints it: SHA-1 or SHA-256, so a shortened or mixed-case one never gets stored. */
export const objectIdSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u);

/** A repo's label or `owner/name`, as MCP tools and the CLI take it (docs/06). */
export const repositoryReferenceSchema = z
  .string()
  .trim()
  .min(1, { error: "Enter a repository label or owner/name" });

const accountProfileShape = {
  label: labelSchema,
  githubLogin: githubOwnerSchema,
  tokenSource: z.enum(["gh", "keychain"]),
  sshHost: sshHostSchema,
  commitName: z.string().trim().min(1, { error: "Enter a commit name" }).max(200),
  commitEmail: z.email({ error: "Enter a valid email address" }),
  myIdentities: z.array(z.string().trim().min(1).max(254)),
};

export const accountProfileInputSchema = z.strictObject({
  ...accountProfileShape,
  myIdentities: accountProfileShape.myIdentities.default([]),
});

export const accountProfileUpdateSchema = z.strictObject(exactPartial(accountProfileShape));

export const PROFILE_TOKEN_MAX_LENGTH = 1000;

// Code points of C0/C1 controls and DEL; a regex here trips no-control-regex.
const isControlCharacter = (character: string): boolean => {
  const code = character.codePointAt(0) ?? 0;
  return code < 32 || (code >= 127 && code <= 159);
};

/** A pasted GitHub token. Messages never echo the value; surrounding whitespace from a paste is trimmed. */
export const profileTokenSchema = z
  .string({ error: "Enter a token" })
  .trim()
  .min(1, { error: "Enter a token" })
  .max(PROFILE_TOKEN_MAX_LENGTH, {
    error: `Tokens are at most ${PROFILE_TOKEN_MAX_LENGTH} characters`,
  })
  .refine((token) => !/\s/u.test(token) && ![...token].some(isControlCharacter), {
    error: "Tokens can't contain spaces or control characters",
  });

export const pullRequestFilterSchema = z.strictObject({
  state: z.enum(["open", "closed", "merged"]).exactOptional(),
});

export const repositoryInputSchema = z.strictObject({
  owner: githubOwnerSchema,
  name: githubRepositoryNameSchema,
  label: labelSchema,
  accountProfileId: entityIdSchema,
  remoteUrl: remoteUrlSchema.exactOptional(),
  order: z.number().int().exactOptional(),
  environments: repositoryEnvironmentListSchema.exactOptional(),
  workspaceId: entityIdSchema.exactOptional(),
});

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(1, { error: "Enter a workspace name" })
  .max(LABEL_MAX_LENGTH, { error: `Workspace names are at most ${LABEL_MAX_LENGTH} characters` });

export const repositoryUpdateSchema = z.strictObject({
  owner: githubOwnerSchema.exactOptional(),
  name: githubRepositoryNameSchema.exactOptional(),
  label: labelSchema.exactOptional(),
  accountProfileId: entityIdSchema.exactOptional(),
  remoteUrl: remoteUrlSchema.nullable().exactOptional(),
  order: z.number().int().nullable().exactOptional(),
});

export const featureKindSchema = z.enum(["feature", "bug", "hotfix"]);

// Code points up to 32 (controls and space) and DEL; a regex here trips no-control-regex.
const hasNoSpaceOrControl = (text: string): boolean =>
  [...text].every((character) => character.charCodeAt(0) > 32 && character.charCodeAt(0) !== 127);

/** GitHub caps label names at 50 characters. */
const kindLabelSchema = z
  .string()
  .trim()
  .min(1, { error: "Enter a label" })
  .max(50, { error: "Labels are at most 50 characters" })
  .refine(
    (label) =>
      [...label].every(
        (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
      ),
    {
      error: "Labels can't contain control characters",
    },
  );

const kindPrefixSchema = z
  .string()
  .min(1, { error: "Enter a prefix" })
  .max(100, { error: "Prefixes are at most 100 characters" })
  .refine(hasNoSpaceOrControl, { error: "Prefixes can't contain spaces or control characters" });

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Label to kind. Labels match trimmed and case-insensitively: "Bug" and " bug" naming one kind
 * collapse to the first, naming two kinds is invalid. Not `z.record`, which drops a `__proto__` key.
 */
export const kindLabelMapSchema = z
  .custom<Record<string, unknown>>(isPlainRecord, { error: "Map each label to a kind" })
  .transform((raw, context): Record<string, FeatureKind> => {
    const labelMap: Record<string, FeatureKind> = {};
    const kinds = new Map<string, FeatureKind>();
    for (const [rawLabel, rawKind] of Object.entries(raw)) {
      const label = kindLabelSchema.safeParse(rawLabel);
      const kind = featureKindSchema.safeParse(rawKind);
      if (!label.success || !kind.success) {
        for (const issue of [...(label.error?.issues ?? []), ...(kind.error?.issues ?? [])]) {
          context.addIssue({ code: "custom", path: [rawLabel], message: issue.message });
        }
        continue;
      }
      const key = label.data.toLowerCase();
      const earlier = kinds.get(key);
      if (earlier === undefined) {
        kinds.set(key, kind.data);
        // Defined, not assigned, so a "__proto__" label stays a label.
        Object.defineProperty(labelMap, label.data, {
          value: kind.data,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else if (earlier !== kind.data) {
        context.addIssue({
          code: "custom",
          path: [rawLabel],
          message: `Label "${label.data}" is listed for two kinds`,
        });
      }
    }
    return labelMap;
  });

export const kindBranchPrefixesSchema = z
  .strictObject({
    feature: z.array(kindPrefixSchema),
    bug: z.array(kindPrefixSchema),
    hotfix: z.array(kindPrefixSchema),
  })
  .superRefine((prefixes, refinement) => {
    const owners = new Map<string, string>();
    for (const [kind, list] of Object.entries(prefixes)) {
      for (const prefix of list) {
        const key = prefix.toLowerCase();
        const owner = owners.get(key);
        if (owner !== undefined) {
          refinement.addIssue({
            code: "custom",
            path: [kind],
            message: `Prefix "${prefix}" is listed more than once (${owner} and ${kind})`,
          });
        }
        owners.set(key, kind);
      }
    }
  });

/** A share of commits, not a percentage: 0.8 is 80%. */
export const patchIdOverlapThresholdSchema = z
  .number({ error: "Use a share between 0 and 1, e.g. 0.8 for 80%" })
  .gt(0, { error: "The overlap threshold is above 0" })
  .max(1, { error: "The overlap threshold is at most 1 (100%)" });

export const appSettingsSchema = z.strictObject({
  syncIntervalMinutes: z
    .number()
    .int({ error: "Use whole minutes" })
    .min(SYNC_INTERVAL_MINUTES.min, {
      error: `The sync interval is at least ${SYNC_INTERVAL_MINUTES.min} minute`,
    })
    .max(SYNC_INTERVAL_MINUTES.max, {
      error: `The sync interval is at most ${SYNC_INTERVAL_MINUTES.max} minutes (a day)`,
    }),
  branchExclusions: z.array(z.string().trim().min(1, { error: "Enter a pattern" }).max(200)),
  staleAfterDays: z
    .number()
    .int({ error: "Use whole days" })
    .min(1, { error: "The stale threshold is at least 1 day" }),
  doneAfterDays: z
    .number()
    .int({ error: "Use whole days" })
    .min(1, { error: "The auto-done threshold is at least 1 day" }),
  copyBranchPattern: z
    .string()
    .max(200)
    .superRefine((pattern, refinement) => {
      if (!pattern.includes("{branch}") || !pattern.includes("{env}")) {
        refinement.addIssue({
          code: "custom",
          message: "The pattern must contain both {branch} and {env}",
        });
        return;
      }
      // Tried with sample values so a pattern that can never yield a valid branch is caught now, not at copy time.
      const sample = pattern.replaceAll("{branch}", "feature/sample").replaceAll("{env}", "dev");
      const result = branchNameSchema.safeParse(sample);
      if (!result.success) {
        refinement.addIssue({
          code: "custom",
          message: `The pattern gives an invalid branch name ("${sample}"): ${result.error.issues[0]?.message ?? "invalid"}`,
        });
      }
    }),
  firstSyncWindowDays: z
    .number()
    .int({ error: "Use whole days" })
    .min(FIRST_SYNC_WINDOW_DAYS.min, {
      error: `The first-sync window is at least ${FIRST_SYNC_WINDOW_DAYS.min} day`,
    })
    .max(FIRST_SYNC_WINDOW_DAYS.max, {
      error: `The first-sync window is at most ${FIRST_SYNC_WINDOW_DAYS.max} days`,
    }),
  agentWriteApproval: z.enum(["user", "self"]),
  kindLabelMap: kindLabelMapSchema,
  kindBranchPrefixes: kindBranchPrefixesSchema,
  patchIdOverlapThreshold: patchIdOverlapThresholdSchema,
  mcpEnabled: z.boolean({ error: "Use true or false" }),
  mcpPort: z
    .number()
    .int({ error: "Use a whole port number" })
    .min(MCP_PORT.min, { error: `The MCP port is at least ${MCP_PORT.min}` })
    .max(MCP_PORT.max, { error: `The MCP port is at most ${MCP_PORT.max}` }),
  mcpOrganise: z.boolean({ error: "Use true or false" }),
  startAtLogin: z.boolean({ error: "Use true or false" }),
  keepRunningInTray: z.boolean({ error: "Use true or false" }),
  firstRunDone: z.boolean({ error: "Use true or false" }),
  theme: z.enum(["light", "dark", "system"], { error: "Use light, dark or system" }),
  // Not checked against the store: a workspace deleted later reads as the default anyway.
  openWorkspaceId: z
    .string()
    .min(1, { error: "Use a workspace id, or null for the default" })
    .nullable(),
});

export const appSettingsUpdateSchema = z.strictObject(exactPartial(appSettingsSchema.shape));

export const featureStateSchema = z.enum(["active", "done", "archived"], {
  error: "Use active, done or archived",
});

export const memberRoleInputSchema = z.enum(["main", "env-copy", "stack"], {
  error: "Use main, env-copy or stack",
});

/** A feature id, `repo:branch`, a PR URL, `owner/repo#number` or a bare branch name (docs/06). */
export const featureReferenceSchema = z
  .string()
  .trim()
  .min(1, { error: "Enter a feature id, repo:branch, a PR or a branch name" });

/** `repo:branch`, the repo by label or `owner/name`; git branch names can't contain ":". */
export const memberReferenceSchema = z
  .string()
  .trim()
  .refine(
    (reference) => {
      const colon = reference.lastIndexOf(":");
      return colon > 0 && colon < reference.length - 1;
    },
    { error: "Use repo:branch, e.g. backend:feature/login" },
  );

const featureTitleSchema = z
  .string()
  .trim()
  .min(1, { error: "Enter a title" })
  .max(300, { error: "Titles are at most 300 characters" });

/** A workspace id or name; the service resolves it against the store. */
export const workspaceReferenceSchema = z.string().trim().min(1, { error: "Enter a workspace" });

export const workspaceScopeSchema = z.strictObject({
  workspace: workspaceReferenceSchema.exactOptional(),
});

export const workspaceReadScopeSchema = z.strictObject({
  ...workspaceScopeSchema.shape,
  repo: repositoryReferenceSchema.exactOptional(),
});

export const featureFilterSchema = z.strictObject({
  ...workspaceScopeSchema.shape,
  kind: featureKindSchema.exactOptional(),
  state: featureStateSchema.exactOptional(),
  text: z.string().trim().min(1, { error: "Enter some text" }).exactOptional(),
  repo: repositoryReferenceSchema.exactOptional(),
});

export const environmentStatusSchema = z.enum(
  ["in", "partial", "pr-open", "blocked-by-stack", "missing", "held", "not-targeted", "unknown"],
  {
    error: "Use in, partial, pr-open, blocked-by-stack, missing, held, not-targeted or unknown",
  },
);

export const matrixFilterSchema = z.strictObject({
  ...featureFilterSchema.shape,
  status: environmentStatusSchema.exactOptional(),
});

export const holdNoteSchema = z.string().max(2000, { error: "Notes are at most 2000 characters" });

export const memberLinkOptionsSchema = z.strictObject({
  parent: trackedBranchNameSchema.exactOptional(),
  forEnvironment: entityIdSchema.exactOptional(),
  source: trackedBranchNameSchema.exactOptional(),
});

export const featureMemberInputSchema = z.strictObject({
  ...memberLinkOptionsSchema.shape,
  member: memberReferenceSchema,
  role: memberRoleInputSchema.exactOptional(),
});

export const featureInputSchema = z.strictObject({
  title: featureTitleSchema,
  kind: featureKindSchema,
  members: z.array(featureMemberInputSchema).exactOptional(),
  workspaceId: entityIdSchema.exactOptional(),
});

export const featureEditSchema = z.strictObject({
  title: featureTitleSchema.exactOptional(),
  kind: featureKindSchema.exactOptional(),
  targetEnvironments: z
    .union([
      z.literal("all"),
      z.array(entityIdSchema).refine((names) => new Set(names).size === names.length, {
        error: "An environment is listed more than once",
      }),
    ])
    .exactOptional(),
  notes: z.string().max(10_000, { error: "Notes are at most 10000 characters" }).exactOptional(),
});

/** Suggestion ids are SQLite row ids. */
export const suggestionIdSchema = z
  .number({ error: "Use a suggestion id, a whole number" })
  .int({ error: "Use a suggestion id, a whole number" })
  .positive({ error: "Use a suggestion id, a whole number" });

export const suggestionListFilterSchema = z.strictObject({
  ...workspaceScopeSchema.shape,
  repo: repositoryReferenceSchema.exactOptional(),
});

export const cleanupFilterSchema = z.strictObject({
  ...workspaceScopeSchema.shape,
  repo: repositoryReferenceSchema.exactOptional(),
});

/** Two environment names to compare; whether they exist is the store's to say. */
export const environmentPairSchema = z
  .strictObject({
    environmentA: entityIdSchema,
    environmentB: entityIdSchema,
  })
  .refine(({ environmentA, environmentB }) => environmentA !== environmentB, {
    path: ["environmentB"],
    error: "Pick two different environments",
  });

export const environmentComparisonFilterSchema = featureFilterSchema.omit({ state: true });

/**
 * The action kinds an approval override may name; a kind joins here when its executor is
 * registered. The user-only kinds (`delete-branches`, `restore-branch`) never do: no agent path.
 */
export const ACTION_KINDS = [
  "test-noop",
  "send-to-environment",
  "continue-conflict",
  "sync-copy",
  "merge-stack-next",
  "rebase-stack-child",
] as const satisfies readonly ActionKind[];

export const actionKindSchema = z.string().trim().min(1, { error: "Enter an action kind" });

export const approvalModeSchema = z.enum(["self", "user"], { error: "Use self or user" });

export const actionStateSchema = z.enum(
  [
    "awaiting-approval",
    "approved",
    "running",
    "conflict",
    "succeeded",
    "failed",
    "aborted",
    "continued",
    "rejected",
    "expired",
  ],
  { error: "Use a known action state" },
);

/** Plan and action ids are opaque; an unknown one is a NotFoundError. */
export const actionIdSchema = z.string().trim().min(1, { error: "Missing id" });

export const actionTargetSchema = z.strictObject({
  feature: z.exactOptional(featureReferenceSchema),
  repository: z.exactOptional(repositoryReferenceSchema),
  repositories: z.exactOptional(z.array(repositoryReferenceSchema).min(1).max(50)),
  environment: z.exactOptional(environmentNameSchema),
  branch: z.exactOptional(branchNameSchema),
  branches: z.exactOptional(
    z
      .array(branchNameSchema)
      .min(1, { error: "Pick at least one branch" })
      .max(MAX_DELETE_BRANCHES, {
        error: `At most ${MAX_DELETE_BRANCHES} branches in one plan; delete the rest in another`,
      }),
  ),
  sha: z.exactOptional(objectIdSchema),
  action: z.exactOptional(actionIdSchema),
});

export const actionRequesterSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("user") }),
  z.strictObject({
    type: z.literal("agent"),
    name: z.exactOptional(z.string().trim().min(1).max(LABEL_MAX_LENGTH)),
  }),
]);

/** The number of branches the user typed to confirm a delete (spec 021, decision 5). */
export const typedCountSchema = z
  .number({ error: "Type the number of branches" })
  .int({ error: "Type the number of branches" })
  .min(0, { error: "Type the number of branches" });

export const planConfirmationSchema = z.discriminatedUnion("by", [
  z.strictObject({ by: z.literal("user"), count: z.exactOptional(typedCountSchema) }),
  z.strictObject({
    by: z.literal("agent"),
    agentName: z.exactOptional(z.string().trim().min(1).max(LABEL_MAX_LENGTH)),
  }),
]);

export const approvalOverridesUpdateSchema = z.strictObject({
  byRepository: z.exactOptional(z.record(entityIdSchema, approvalModeSchema.nullable())),
  byKind: z.exactOptional(z.partialRecord(z.enum(ACTION_KINDS), approvalModeSchema.nullable())),
});

/** ISO 8601 with an offset; the log compares it as UTC. */
export const activitySinceSchema = z.iso
  .datetime({ offset: true, error: "Use an ISO 8601 time, e.g. 2026-11-10T09:00:00Z" })
  .transform((value) => new Date(value).toISOString());

/** What an executor must return; anything else, e.g. a BigInt the store can't write, fails the action. */
export const actionOutcomeSchema = z.strictObject({
  summary: z.string(),
  details: z.array(z.string()),
  branches: z.exactOptional(
    z.array(
      z.strictObject({
        repositoryId: z.string(),
        branch: z.string(),
        sha: z.string(),
        result: z.enum(["deleted", "skipped", "already-gone", "failed", "unknown"]),
        reason: z.string().nullable(),
      }),
    ),
  ),
});

/** A Jarvis project's origin key: `host/owner/name`, lowercase. */
export const projectKeySchema = z
  .string()
  .trim()
  .min(1, { error: "Use a project key: host/owner/name, lowercase" })
  .max(300, { error: "Use a project key: host/owner/name, lowercase" })
  .regex(/^[a-z0-9._-]+(?:\/[a-z0-9._-]+){2,}$/u, {
    error: "Use a project key: host/owner/name, lowercase",
  });

const draftEnvironmentNameSchema = z.string().trim().min(1).max(LABEL_MAX_LENGTH);

/** Bounds on what one Apply may carry; the store's own rules are checked again per draft. */
export const applyDraftsSchema = z
  .array(
    z.strictObject({
      workspaceId: entityIdSchema.nullable(),
      name: z
        .string()
        .trim()
        .min(1, { error: "Enter a workspace name" })
        .max(LABEL_MAX_LENGTH, {
          error: `Workspace names are at most ${LABEL_MAX_LENGTH} characters`,
        }),
      linkProjectKey: projectKeySchema.nullable(),
      environments: z.array(draftEnvironmentNameSchema).max(100),
      repos: z
        .array(
          z.strictObject({
            owner: z.string().trim().min(1).max(39),
            name: z.string().trim().min(1).max(100),
            label: z.string().trim().min(1).max(LABEL_MAX_LENGTH),
            profileId: entityIdSchema,
            existing: z.boolean(),
            mapping: z
              .array(
                z.strictObject({
                  environment: draftEnvironmentNameSchema,
                  branch: z.string().trim().min(1).max(255),
                }),
              )
              .max(500),
            overrides: z
              .array(
                z.strictObject({
                  environment: draftEnvironmentNameSchema,
                  branch: z.string().trim().min(1).max(255),
                }),
              )
              .max(500),
            profileOverride: z.boolean(),
          }),
        )
        .max(500),
      renames: z
        .array(z.strictObject({ from: draftEnvironmentNameSchema, to: draftEnvironmentNameSchema }))
        .max(100),
    }),
  )
  .max(50);

export const projectTrackerSetUpSchema = z.strictObject({
  projectKey: projectKeySchema,
  projectName: z.string().trim().min(1, { error: "Enter a project name" }).max(200),
  profileId: entityIdSchema.exactOptional(),
});
