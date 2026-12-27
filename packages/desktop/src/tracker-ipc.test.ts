// The tracker:* invoke channels: argument parsing with the PT zod schemas, PT's error mapping to
// plain TrackerResult data, and the refresh answer. Ported from PT
// apps/desktop/src/main/ipc/handlers.test.ts and contract.test.ts (P1 and P2 methods; the action,
// MCP, theme and desktop-integration cases come with their phases or were dropped with demo mode,
// D11). Cases run through the real dispatch table over a fake handle, so
// the dispatch entries' argument forwarding is covered too.
import {
  ChangeSetUnavailableError,
  ConflictError,
  ProjectTrackerExistsError,
  RepositoryTrackedError,
  EnvironmentBranchUnreadableError,
  NotFoundError,
  type RepositoryAccessCheck,
  type RepositorySyncRun,
  ServiceClosedError,
  SettingsValidationError,
  StoreNotFoundError,
  type SyncCycle,
  type TrackerError,
  type TrackerFailure,
  type TrackerResult,
} from "@jarvis/core/tracker";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TrackerService, testNoopExecutor, trackerDataDirectory } from "@jarvis/platform/tracker";
import type { AiFillDraftResult, TrackerAiFill } from "./tracker-ai-fill.js";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";
import { INVOKE_CHANNELS } from "./channels.js";
import { createDispatchTable, DESKTOP_ORIGIN, type DispatchDeps } from "./dispatch.js";
import { fakeDeps } from "./dispatch.test.js";
import type { RendererApi } from "./ipc.js";
import { CHANNEL_POLICY } from "./remote-policy.js";
import {
  createTrackerHandlers,
  TRACKER_IPC_METHODS,
  type TrackerHandlers,
  toTrackerError,
} from "./tracker-ipc.js";
import {
  createUnavailableTracker,
  openTrackerService,
  type TrackerCycle,
  type TrackerHandle,
} from "./tracker-service.js";

type TrackerDeps = DispatchDeps["tracker"];

interface FakeService {
  service: TrackerDeps["service"];
  /** Every method read off the service, in order. */
  touched: string[];
  /** Arguments of each call, by method. */
  calls: Map<string, unknown[][]>;
}

/** Answers each method with a fresh object, so a test can tell the handler passed that very value on. */
const createFakeService = (failure?: Error): FakeService => {
  const touched: string[] = [];
  const calls = new Map<string, unknown[][]>();
  const service = new Proxy({} as TrackerDeps["service"], {
    get: (_target, property) => {
      const method = String(property);
      touched.push(method);
      return (...args: unknown[]) => {
        calls.set(method, [...(calls.get(method) ?? []), args]);
        return failure === undefined
          ? Promise.resolve({ answeredBy: method })
          : Promise.reject(failure);
      };
    },
  });
  return { service, touched, calls };
};

// Not service methods: the AI fill flow's and the handle's own gh check.
const AI_FILL_METHODS = [
  "aiFillProjects",
  "aiFillDraft",
  "aiFillRevise",
  "aiFillCancel",
  "ghStatus",
];

const NOT_RUNNING: SyncCycle = { outcome: "not-running", results: [] };

const trackerFor = (fake: FakeService, cycle: TrackerCycle = NOT_RUNNING): TrackerDeps => ({
  service: fake.service,
  refresh: () => Promise.resolve(cycle),
  ghStatus: () => Promise.resolve({ installed: false }),
});

const handlersFor = (fake: FakeService, cycle?: TrackerCycle): TrackerHandlers =>
  createTrackerHandlers(trackerFor(fake, cycle));

/** Calls `tracker:<method>` through the real dispatch table, as main and the CoreClient do. */
const dispatch = (tracker: TrackerDeps, method: string, args: unknown[]): Promise<unknown> => {
  const table = createDispatchTable(fakeDeps({ tracker })) as unknown as Record<
    string,
    (args: readonly unknown[], origin: typeof DESKTOP_ORIGIN) => Promise<unknown>
  >;
  const handler = table[`tracker:${method}`];
  if (handler === undefined) throw new Error(`no dispatch entry for tracker:${method}`);
  return handler(args, DESKTOP_ORIGIN);
};

type ServiceMethod = (typeof TRACKER_IPC_METHODS)[number];

// PT exposed only refresh: every sync goes through the scheduler (tracker:refresh).
const DIRECT_SYNC_METHODS = [
  "syncRepositoryMirror",
  "syncAllMirrors",
  "syncRepository",
  "syncAllRepositories",
] as const;

const PASTED_TOKEN = "ghp_pastedSettingsToken1122334455";

const PROFILE_INPUT = {
  label: "work",
  githubLogin: "jane-work",
  tokenSource: "keychain",
  sshHost: "github.com",
  commitName: "Jane Doe",
  commitEmail: "jane@example.com",
};

// Valid input per method, and what the service should receive for it.
const READ_CASES: Array<[ServiceMethod, unknown[], unknown[]]> = [
  ["getSettings", [], []],
  ["listEnvironments", [], [undefined]],
  ["listEnvironments", ["ws-mobile"], ["ws-mobile"]],
  // Over the jarvisd socket JSON turns a left-out slot into null: still "not given".
  ["listEnvironments", [null], [undefined]],
  ["listRepositories", [], []],
  ["findAccountProfile", [" work "], ["work"]],
  ["findRepository", [" acme/backend "], ["acme/backend"]],
  ["getMirrorStatus", ["repo-backend"], ["repo-backend"]],
  ["listRepositoryBranches", ["repo-backend"], ["repo-backend"]],
  [
    "inspectGitHubRepository",
    [{ owner: " acme ", name: "backend" }],
    [{ owner: "acme", name: "backend" }],
  ],
  ["getSyncStatus", ["repo-backend"], ["repo-backend"]],
  ["getAllSyncStatus", [], []],
  ["listPullRequests", ["repo-backend"], ["repo-backend", undefined]],
  ["listPullRequests", ["repo-backend", { state: "open" }], ["repo-backend", { state: "open" }]],
  ["listPullRequests", ["repo-backend", null], ["repo-backend", undefined]],
  ["getDefaultWorkspaceId", [], []],
  ["resolveWorkspace", [], [undefined]],
  ["resolveWorkspace", [null], [undefined]],
  [
    "resolveWorkspace",
    [{ workspace: " Mobile ", repo: " backend " }],
    [{ workspace: "Mobile", repo: "backend" }],
  ],
  // P2 (PT's 009 reads behind the dashboard screens).
  ["getMatrix", [], [undefined]],
  ["getMatrix", [null], [undefined]],
  ["getMatrix", [{ kind: "bug", status: "partial" }], [{ kind: "bug", status: "partial" }]],
  ["getMatrixSnapshot", [], [undefined]],
  ["getMatrixSnapshot", [null], [undefined]],
  ["getMatrixSnapshot", [{ state: "active" }], [{ state: "active" }]],
  ["getFeature", ["F-0001"], ["F-0001"]],
  ["getFeature", ["  F-0002  "], ["F-0002"]],
  ["getFeatureStatus", ["backend:feature/wallet"], ["backend:feature/wallet"]],
  ["listNeedsAttention", [], [undefined]],
  ["listNeedsAttention", [null], [undefined]],
  ["listNeedsAttention", [{ workspace: " ws-mobile " }], [{ workspace: "ws-mobile" }]],
  ["countNeedsAttention", [], []],
  ["listUnassigned", [], [undefined]],
  ["listUnassigned", [null], [undefined]],
  ["listUnassigned", [{ workspace: "Mobile" }], [{ workspace: "Mobile" }]],
  ["listSuggestions", [], [undefined]],
  ["listSuggestions", [null], [undefined]],
  ["listSuggestions", [{ repo: "backend" }], [{ repo: "backend" }]],
  ["listCleanup", [], [undefined]],
  ["listCleanup", [null], [undefined]],
  [
    "listCleanup",
    [{ repo: " acme/backend ", workspace: "ws-1" }],
    [{ repo: "acme/backend", workspace: "ws-1" }],
  ],
  ["compareEnvironments", ["uat", "master"], ["uat", "master", undefined]],
  ["compareEnvironments", ["uat", "master", null], ["uat", "master", undefined]],
  [
    "compareEnvironments",
    ["dev", "master", { kind: "hotfix" }],
    ["dev", "master", { kind: "hotfix" }],
  ],
  // P2 reads PT's window didn't call (its CLI and MCP did), with the service's own schemas.
  ["listFeatures", [], [undefined]],
  ["listFeatures", [null], [undefined]],
  ["listFeatures", [{ state: "active", text: " wallet " }], [{ state: "active", text: "wallet" }]],
  ["findFeature", [" F-0001 "], ["F-0001", undefined]],
  ["findFeature", ["wallet", null], ["wallet", undefined]],
  ["findFeature", ["wallet", { workspace: " Mobile " }], ["wallet", { workspace: "Mobile" }]],
  ["getFeatureWorkspace", [" F-0001 "], ["F-0001"]],
  ["listTrackedBranches", ["repo-backend"], ["repo-backend", undefined]],
  ["listTrackedBranches", ["repo-backend", null], ["repo-backend", undefined]],
  [
    "listTrackedBranches",
    ["repo-backend", { includeDeleted: true }],
    ["repo-backend", { includeDeleted: true }],
  ],
  ["getChangeSet", ["repo-backend", "feature/wallet"], ["repo-backend", "feature/wallet"]],
  [
    "getBranchPresence",
    ["repo-backend", "feature/wallet", "uat"],
    ["repo-backend", "feature/wallet", "uat"],
  ],
  [
    "getChangeSetWithPresence",
    ["repo-backend", "feature/wallet", "uat"],
    ["repo-backend", "feature/wallet", "uat"],
  ],
];

// The 025 channels: workspaces, user only.
const WORKSPACE_CASES: Array<[ServiceMethod, unknown[], unknown[]]> = [
  ["listWorkspaces", [], []],
  ["createWorkspace", ["  Mobile "], ["Mobile"]],
  ["renameWorkspace", ["ws-mobile", " Phones "], ["ws-mobile", "Phones"]],
  ["getWorkspaceContents", ["ws-mobile"], ["ws-mobile"]],
  ["deleteWorkspace", ["ws-mobile"], ["ws-mobile"]],
  [
    "linkWorkspaceProject",
    ["ws-mobile", " github.com/acme/api "],
    ["ws-mobile", "github.com/acme/api"],
  ],
  ["linkWorkspaceProject", ["ws-mobile", null], ["ws-mobile", null]], // null survives: unlink
  [
    "setUpProjectTracker",
    [{ projectKey: "github.com/acme/api", projectName: " api " }],
    [{ projectKey: "github.com/acme/api", projectName: "api" }],
  ],
  [
    "applyTrackerDrafts",
    [
      [
        {
          workspaceId: null,
          name: " Payments ",
          linkProjectKey: null,
          environments: ["dev", "prod"],
          repos: [
            {
              owner: "acme",
              name: "api",
              label: "api",
              profileId: "profile-work",
              existing: false,
              mapping: [{ environment: "dev", branch: "develop" }],
              overrides: [{ environment: "prod", branch: "main" }],
              profileOverride: true,
            },
          ],
          renames: [{ from: "master", to: "prod" }],
        },
      ],
    ],
    [
      [
        {
          workspaceId: null,
          name: "Payments",
          linkProjectKey: null,
          environments: ["dev", "prod"],
          repos: [
            {
              owner: "acme",
              name: "api",
              label: "api",
              profileId: "profile-work",
              existing: false,
              mapping: [{ environment: "dev", branch: "develop" }],
              overrides: [{ environment: "prod", branch: "main" }],
              profileOverride: true,
            },
          ],
          renames: [{ from: "master", to: "prod" }],
        },
      ],
    ],
  ],
];

// The 010 channels behind the settings screen.
const SETTINGS_CASES: Array<[ServiceMethod, unknown[], unknown[]]> = [
  ["updateSettings", [{ syncIntervalMinutes: 5 }], [{ syncIntervalMinutes: 5 }]],
  ["updateSettings", [{ openWorkspaceId: "ws-mobile" }], [{ openWorkspaceId: "ws-mobile" }]],
  ["listAccountProfiles", [], []],
  ["addAccountProfile", [PROFILE_INPUT], [{ ...PROFILE_INPUT, myIdentities: [] }]],
  [
    "updateAccountProfile",
    ["profile-work", { label: "personal" }],
    ["profile-work", { label: "personal" }],
  ],
  ["removeAccountProfile", ["profile-work"], ["profile-work"]],
  ["listGhAccounts", [], []],
  ["setProfileToken", ["profile-work", `  ${PASTED_TOKEN}\n`], ["profile-work", PASTED_TOKEN]],
  ["clearProfileToken", ["profile-work"], ["profile-work"]],
  ["hasProfileToken", ["profile-work"], ["profile-work"]],
  [
    "addRepository",
    [{ owner: "acme", name: "backend", label: " backend ", accountProfileId: "profile-work" }],
    [{ owner: "acme", name: "backend", label: "backend", accountProfileId: "profile-work" }],
  ],
  [
    "updateRepository",
    ["repo-backend", { remoteUrl: null, order: 2 }],
    ["repo-backend", { remoteUrl: null, order: 2 }],
  ],
  ["removeRepository", ["repo-backend"], ["repo-backend"]],
  [
    "setRepositoryEnvironments",
    ["repo-backend", [{ environment: "dev", branch: "develop" }]],
    ["repo-backend", [{ environment: "dev", branch: "develop" }]],
  ],
  ["checkRepositoryAccess", ["repo-backend"], ["repo-backend"]],
  ["getRepositoryAccessCheck", ["repo-backend"], ["repo-backend"]],
  ["failingChecks", ["repo-backend", 12], ["repo-backend", 12]],
  ["rerunFailedChecks", ["repo-backend", 12], ["repo-backend", 12]],
  ["disableRepository", ["repo-backend"], ["repo-backend"]],
  [
    "updateEnvironments",
    [[{ name: "dev" }, { name: "uat", color: "amber" }]],
    [[{ name: "dev" }, { name: "uat", color: "amber" }], undefined],
  ],
  ["updateEnvironments", [[{ name: "dev" }], "ws-mobile"], [[{ name: "dev" }], "ws-mobile"]],
  ["updateEnvironments", [[{ name: "dev" }], null], [[{ name: "dev" }], undefined]],
  ["renameEnvironment", ["uat", "staging"], ["uat", "staging", undefined]],
  ["renameEnvironment", ["uat", "staging", null], ["uat", "staging", undefined]],
  ["renameEnvironment", ["uat", "staging", "ws-mobile"], ["uat", "staging", "ws-mobile"]],
];

// The P2 organise writes (PT's 009 local corrections).
const ORGANISE_CASES: Array<[ServiceMethod, unknown[], unknown[]]> = [
  [
    "createFeature",
    [{ title: "  Wallet  ", kind: "feature", members: [{ member: "backend:feature/wallet" }] }],
    [{ title: "Wallet", kind: "feature", members: [{ member: "backend:feature/wallet" }] }],
  ],
  ["updateFeature", ["F-0001", { title: "Wallet" }], ["F-0001", { title: "Wallet" }]],
  [
    "updateFeature",
    [" F-0001 ", { targetEnvironments: ["dev", "uat"], notes: "" }],
    ["F-0001", { targetEnvironments: ["dev", "uat"], notes: "" }],
  ],
  [
    "link",
    ["backend:feature/wallet", "F-0001", "main"],
    ["backend:feature/wallet", "F-0001", "main", undefined],
  ],
  [
    "link",
    ["backend:feature/wallet", "F-0001", "main", null],
    ["backend:feature/wallet", "F-0001", "main", undefined],
  ],
  [
    "link",
    ["backend:feature/wallet-dev", "F-0001", "env-copy", { forEnvironment: "dev" }],
    ["backend:feature/wallet-dev", "F-0001", "env-copy", { forEnvironment: "dev" }],
  ],
  ["unlink", ["backend:feature/wallet", "F-0001"], ["backend:feature/wallet", "F-0001"]],
  ["acceptSuggestion", [3], [3]],
  ["dismissSuggestion", [4], [4]],
  ["archiveFeature", ["F-0001"], ["F-0001"]],
  ["setHold", ["F-0001", "uat", "after QA"], ["F-0001", "uat", "after QA"]],
  ["setHold", ["F-0001", "uat"], ["F-0001", "uat", undefined]],
  ["setHold", ["F-0001", "uat", null], ["F-0001", "uat", undefined]],
  ["releaseHold", ["F-0001", "uat"], ["F-0001", "uat"]],
];

// P4: PT's 017–021 channels (plans, approvals, conflicts, the activity log, the overrides and the
// cleanup reads), always as the user; listActionConflicts is Jarvis-only (PT's window read only
// the details).
const ACTION_CASES: Array<[ServiceMethod, unknown[], unknown[]]> = [
  ["listActions", [], [undefined]],
  ["listActions", [null], [undefined]],
  ["listActions", ["awaiting-approval"], ["awaiting-approval"]],
  ["getAction", [" action-1 "], ["action-1"]],
  ["getPlan", ["plan-1"], ["plan-1"]],
  ["planAction", ["test-noop"], ["test-noop", undefined, { type: "user" }]],
  ["planAction", ["test-noop", null], ["test-noop", undefined, { type: "user" }]],
  [
    "planAction",
    [" test-noop ", { repository: "backend", branch: "feature/wallet" }],
    ["test-noop", { repository: "backend", branch: "feature/wallet" }, { type: "user" }],
  ],
  [
    "planAction",
    ["send-to-environment", { feature: "F-0001", environment: "dev", repositories: ["backend"] }],
    [
      "send-to-environment",
      { feature: "F-0001", environment: "dev", repositories: ["backend"] },
      { type: "user" },
    ],
  ],
  [
    "planAction",
    ["merge-stack-next", { feature: "F-0001", repositories: ["repo-backend"] }],
    ["merge-stack-next", { feature: "F-0001", repositories: ["repo-backend"] }, { type: "user" }],
  ],
  [
    "planAction",
    ["rebase-stack-child", { feature: "F-0001", repository: "repo-backend", branch: "feat-b" }],
    [
      "rebase-stack-child",
      { feature: "F-0001", repository: "repo-backend", branch: "feat-b" },
      { type: "user" },
    ],
  ],
  [
    "planAction",
    ["delete-branches", { repository: "backend", branches: ["feature/old", "bug/older"] }],
    [
      "delete-branches",
      { repository: "backend", branches: ["feature/old", "bug/older"] },
      { type: "user" },
    ],
  ],
  [
    "planAction",
    ["restore-branch", { repository: "backend", branch: "feature/old", sha: "a".repeat(40) }],
    [
      "restore-branch",
      { repository: "backend", branch: "feature/old", sha: "a".repeat(40) },
      { type: "user" },
    ],
  ],
  ["confirmPlan", ["plan-1"], ["plan-1", { by: "user" }]],
  ["confirmPlan", ["plan-1", null], ["plan-1", { by: "user" }]],
  ["confirmPlan", ["plan-1", 3], ["plan-1", { by: "user", count: 3 }]],
  ["approveAction", ["action-1"], ["action-1"]],
  ["overrideGuard", ["action-1"], ["action-1"]],
  ["rejectAction", ["action-1"], ["action-1"]],
  ["listActionConflicts", [], [undefined]],
  ["listActionConflicts", [null], [undefined]],
  ["listActionConflicts", [" action-1 "], ["action-1"]],
  ["listConflictDetails", [], [undefined]],
  ["listConflictDetails", [null], [undefined]],
  ["listConflictDetails", [" action-1 "], ["action-1"]],
  ["abortConflict", ["action-1"], ["action-1", undefined, { type: "user" }]],
  ["abortConflict", ["action-1", null], ["action-1", undefined, { type: "user" }]],
  ["abortConflict", ["action-1", "repo-backend"], ["action-1", "repo-backend", { type: "user" }]],
  ["listActivity", [], [undefined]],
  ["listActivity", [null], [undefined]],
  ["listActivity", ["2026-11-10T11:00:00+02:00"], ["2026-11-10T09:00:00.000Z"]],
  ["getApprovalOverrides", [], []],
  [
    "updateApprovalOverrides",
    [{ byRepository: { "repo-backend": "self" }, byKind: { "test-noop": null } }],
    [{ byRepository: { "repo-backend": "self" }, byKind: { "test-noop": null } }],
  ],
  // Spec 021: the user's own reads behind Cleanup's delete and restore.
  ["checkBranchDeletions", [" backend "], ["backend"]],
  ["listDeletedBranches", [], [undefined]],
  ["listDeletedBranches", [null], [undefined]],
  ["listDeletedBranches", ["acme/backend"], ["acme/backend"]],
];

const CASES = [
  ...READ_CASES,
  ...WORKSPACE_CASES,
  ...SETTINGS_CASES,
  ...ORGANISE_CASES,
  ...ACTION_CASES,
];

const FAILURE_CASES = [...ORGANISE_CASES, ...WORKSPACE_CASES, ...SETTINGS_CASES, ...ACTION_CASES];

const WRITE_METHODS = [...new Set(FAILURE_CASES.map(([method]) => method))];

const capitalized = (method: string): string => method.charAt(0).toUpperCase() + method.slice(1);

describe("tracker IPC contract", () => {
  it("has a handler for every service method but the direct syncs, plus refresh", () => {
    const handlers = handlersFor(createFakeService());

    expect(Object.keys(handlers).sort()).toEqual(
      [...TRACKER_IPC_METHODS, "refresh", ...AI_FILL_METHODS].sort(),
    );
  });

  it("covers every service method with a channel in the cases", () => {
    expect(new Set(CASES.map(([method]) => method))).toEqual(new Set(TRACKER_IPC_METHODS));
  });

  it("exposes no direct sync call: syncs go through the scheduler's refresh, as in PT", () => {
    const handlers = handlersFor(createFakeService()) as unknown as Record<string, unknown>;
    const table = createDispatchTable(fakeDeps()) as Record<string, unknown>;
    const channels = Object.values(INVOKE_CHANNELS) as string[];

    for (const method of DIRECT_SYNC_METHODS) {
      expect(TRACKER_IPC_METHODS).not.toContain(method);
      expect(Object.hasOwn(handlers, method)).toBe(false);
      expect(channels).not.toContain(`tracker:${method}`);
      expect(Object.hasOwn(CHANNEL_POLICY, `tracker:${method}`)).toBe(false);
      expect(Object.hasOwn(table, `tracker:${method}`)).toBe(false);
    }
  });

  it("names each channel tracker:<method> and each RendererApi method tracker<Method>", () => {
    const channels = INVOKE_CHANNELS as Record<string, string>;
    // takeOpenApproval answers from main's own state (a clicked notification), never the core's.
    // The definition copy is dispatch's own (tracker-remote.ts).
    const methods = [
      ...TRACKER_IPC_METHODS,
      "refresh",
      "takeOpenApproval",
      "exportDefinitions",
      "importDefinitions",
      ...AI_FILL_METHODS,
    ];

    for (const method of methods) {
      expect(channels[`tracker${capitalized(method)}`]).toBe(`tracker:${method}`);
    }
    const trackerChannels = Object.values(channels).filter((channel) =>
      channel.startsWith("tracker:"),
    );
    expect(trackerChannels.sort()).toEqual(methods.map((method) => `tracker:${method}`).sort());
  });
});

describe("tracker handlers", () => {
  it.each(CASES)(
    "%s passes its validated input through to the one service method and returns its answer",
    async (method, input, expected) => {
      const fake = createFakeService();

      const result = await dispatch(trackerFor(fake), method, input);

      expect(result).toEqual({ ok: true, value: { answeredBy: method } });
      expect(fake.touched).toEqual([method]);
      expect(fake.calls.get(method)).toEqual([expected]);
    },
  );

  // Only the cases that give every argument: an extra one would otherwise fill an optional slot.
  it.each(CASES.filter(([, input, expected]) => input.length === expected.length))(
    "%s drops arguments past its own",
    async (method, input, expected) => {
      const fake = createFakeService();

      await dispatch(trackerFor(fake), method, [...input, "extra", "more"]);

      // An entry passing everything on (`(...args) => …`) would hand the service the extras.
      expect(fake.calls.get(method)?.[0]?.length).toBe(expected.length);
    },
  );

  it.each([
    ["getMirrorStatus", [""], "id"],
    ["listRepositoryBranches", [42], "id"],
    ["getSyncStatus", [undefined], "id"],
    ["getSyncStatus", [{ workspace: "Mobile" }], "id"],
    ["listPullRequests", ["repo-backend", { state: "draft" }], "filter.state"],
    ["listPullRequests", ["repo-backend", { colour: "red" }], "filter.colour"],
    ["findAccountProfile", ["  "], "label"],
    ["findRepository", [7], "reference"],
    ["resolveWorkspace", [{ repo: " " }], "scope.repo"],
    ["resolveWorkspace", ["Mobile"], "scope"],
    ["listEnvironments", [""], "workspaceId"],
    ["createWorkspace", ["   "], "name"],
    ["renameWorkspace", ["", "Phones"], "id"],
    ["deleteWorkspace", [7], "id"],
    ["linkWorkspaceProject", ["ws-mobile", "GitHub.com/a/b"], "projectKey"],
    ["linkWorkspaceProject", ["ws-mobile", undefined], "projectKey"],
    [
      "setUpProjectTracker",
      [{ projectKey: "github.com/a/b", projectName: "x", extra: 1 }],
      "extra",
    ],
    [
      "applyTrackerDrafts",
      [
        [
          {
            workspaceId: null,
            name: "x",
            linkProjectKey: null,
            environments: [],
            repos: [],
            renames: [],
            extra: 1,
          },
        ],
      ],
      "drafts.0.extra",
    ],
    [
      "applyTrackerDrafts",
      [
        Array.from({ length: 51 }, () => ({
          workspaceId: null,
          name: "x",
          linkProjectKey: null,
          environments: [],
          repos: [],
          renames: [],
        })),
      ],
      "drafts",
    ],
    ["updateSettings", [{ syncIntervalMinutes: 0 }], "syncIntervalMinutes"],
    ["updateSettings", [{ colour: "red" }], "colour"],
    ["addAccountProfile", [{ ...PROFILE_INPUT, tokenSource: "vault" }], "tokenSource"],
    ["updateAccountProfile", ["", { label: "personal" }], "id"],
    ["updateAccountProfile", ["profile-work", { commitEmail: "nope" }], "commitEmail"],
    ["removeAccountProfile", [7], "id"],
    ["setProfileToken", ["", PASTED_TOKEN], "id"],
    ["setProfileToken", ["profile-work", "   "], "token"],
    ["clearProfileToken", [""], "id"],
    ["hasProfileToken", [null], "id"],
    [
      "addRepository",
      [{ owner: "acme", label: "backend", accountProfileId: "profile-work" }],
      "name",
    ],
    ["updateRepository", ["repo-backend", { order: 1.5 }], "order"],
    ["removeRepository", [""], "id"],
    [
      "setRepositoryEnvironments",
      ["repo-backend", [{ environment: "dev" }]],
      "environments.0.branch",
    ],
    ["checkRepositoryAccess", [undefined], "id"],
    ["getRepositoryAccessCheck", [""], "id"],
    ["disableRepository", [""], "id"],
    ["disableRepository", [42], "id"],
    ["updateEnvironments", [[]], "environments"],
    ["updateEnvironments", [[{ name: "dev" }, { name: "Dev" }]], "environments.1.name"],
    ["renameEnvironment", ["", "staging"], "from"],
    ["renameEnvironment", ["uat", "bad name"], "to"],
    // P2 (PT's cases).
    ["getMatrix", [{ colour: "red" }], "filter.colour"],
    ["getMatrix", [{ status: "shipped" }], "filter.status"],
    ["getMatrix", ["everything"], "filter"],
    ["getMatrixSnapshot", [{ colour: "red" }], "filter.colour"],
    ["getFeature", [42], "feature"],
    ["getFeature", ["   "], "feature"],
    ["getFeatureStatus", [undefined], "feature"],
    ["createFeature", [{ title: " ", kind: "feature" }], "title"],
    ["createFeature", [{ title: "Wallet", kind: "epic" }], "kind"],
    [
      "createFeature",
      [{ title: "Wallet", kind: "bug", members: [{ member: "x" }] }],
      "members.0.member",
    ],
    ["updateFeature", ["  ", { title: "Wallet" }], "feature"],
    ["updateFeature", ["F-0001", { colour: "red" }], "colour"],
    ["updateFeature", ["F-0001", { targetEnvironments: ["dev", "dev"] }], "targetEnvironments"],
    ["link", ["wallet", "F-0001", "main"], "member"],
    ["link", ["backend:feature/wallet", "F-0001", "owner"], "role"],
    ["link", ["backend:feature/wallet", "F-0001", "stack", { parent: 3 }], "parent"],
    ["unlink", ["backend:feature/wallet", ""], "feature"],
    ["acceptSuggestion", ["3"], "id"],
    ["acceptSuggestion", [0], "id"],
    ["dismissSuggestion", [1.5], "id"],
    ["archiveFeature", [null], "feature"],
    ["setHold", ["F-0001", "", ""], "environment"],
    ["setHold", ["F-0001", "uat", "x".repeat(2001)], "note"],
    ["releaseHold", ["F-0001", 7], "environment"],
    ["listSuggestions", [{ repo: " " }], "filter.repo"],
    ["listSuggestions", [{ colour: "red" }], "filter.colour"],
    ["listCleanup", [{ repo: "  " }], "filter.repo"],
    ["listCleanup", ["backend"], "filter"],
    ["listUnassigned", [{ workspace: " " }], "scope.workspace"],
    ["listNeedsAttention", [{ colour: "red" }], "scope.colour"],
    ["compareEnvironments", ["uat", "uat"], "environmentB"],
    ["compareEnvironments", ["", "master"], "environmentA"],
    ["compareEnvironments", ["uat", "master", { state: "archived" }], "filter.state"],
    // P2, Jarvis-only channels: the service's own field names.
    ["listFeatures", [{ state: "gone" }], "filter.state"],
    ["listFeatures", ["wallet"], "filter"],
    ["findFeature", [" "], "reference"],
    ["findFeature", ["wallet", { repo: "backend" }], "scope.repo"],
    ["getFeatureWorkspace", [7], "feature"],
    ["listTrackedBranches", ["", undefined], "id"],
    ["listTrackedBranches", ["repo-backend", { includeDeleted: "yes" }], "options.includeDeleted"],
    ["getChangeSet", ["repo-backend", ""], "branch"],
    ["getChangeSet", [undefined, "feature/wallet"], "id"],
    ["getBranchPresence", ["repo-backend", "feature/wallet", ""], "environment"],
    ["getChangeSetWithPresence", ["repo-backend", 3, "uat"], "branch"],
    // P4 (PT's cases).
    ["listActions", ["pending"], "state"],
    ["getAction", ["  "], "actionId"],
    ["getPlan", [42], "planId"],
    ["planAction", ["", {}], "kind"],
    ["planAction", ["test-noop", { repository: "backend", force: true }], "target.force"],
    ["confirmPlan", [undefined], "planId"],
    ["confirmPlan", ["plan-1", "three"], "count"],
    ["confirmPlan", ["plan-1", 2.5], "count"],
    ["approveAction", [""], "actionId"],
    ["overrideGuard", [null], "actionId"],
    ["rejectAction", [7], "actionId"],
    ["listActionConflicts", [""], "actionId"],
    ["listConflictDetails", [""], "actionId"],
    ["abortConflict", [""], "actionId"],
    ["abortConflict", ["action-1", 42], "repositoryId"],
    ["listActivity", ["yesterday"], "since"],
    ["checkBranchDeletions", [undefined], "repository"],
    ["checkBranchDeletions", ["  "], "repository"],
    ["listDeletedBranches", [42], "repository"],
    ["updateApprovalOverrides", [{ byKind: { "test-noop": "always" } }], "byKind.test-noop"],
    ["updateApprovalOverrides", [{ global: "self" }], "global"],
  ] as Array<[ServiceMethod, unknown[], string]>)(
    "%s rejects bad input %j as a validation error without calling the service",
    async (method, input, field) => {
      const fake = createFakeService();

      const result = await dispatch(trackerFor(fake), method, input);

      expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
      expect((result as TrackerFailure).error.message).toMatch(new RegExp(`^${field}: `, "u"));
      expect(fake.calls.size).toBe(0);
    },
  );

  // The renderer's settings form maps these exact paths back to its rows (`controlKeyOf`).
  it.each([
    [{ kindLabelMap: { Defect: "bug", defect: "hotfix" } }, "kindLabelMap.defect"],
    [
      { kindBranchPrefixes: { feature: ["x/"], bug: ["x/"], hotfix: [] } },
      "kindBranchPrefixes.bug",
    ],
    [
      { kindBranchPrefixes: { feature: ["has space/"], bug: [], hotfix: [] } },
      "kindBranchPrefixes.feature.0",
    ],
    [{ branchExclusions: ["dependabot/*", "  "] }, "branchExclusions.1"],
    // Nothing in Jarvis acts on these in P1: theme and start-at-login were dropped, and
    // P5: MCP arrives with mcpEnabled and mcpPort (lift those two then).
    [{ theme: "dark" }, "theme"],
    [{ startAtLogin: true }, "startAtLogin"],
    [{ mcpEnabled: true }, "mcpEnabled"],
    [{ mcpPort: 4000 }, "mcpPort"],
    [{ syncIntervalMinutes: 5, mcpEnabled: false }, "mcpEnabled"],
  ])("updateSettings names the field of %j as %s", async (partial, field) => {
    const fake = createFakeService();

    const result = await handlersFor(fake).updateSettings(partial);

    expect(result).toMatchObject({ ok: false, error: { kind: "validation", field } });
    expect(fake.calls.size).toBe(0);
  });

  it.each([
    [
      new NotFoundError("repository", "repo-9999"),
      { kind: "not-found", entity: "repository", id: "repo-9999" },
    ],
    [new StoreNotFoundError("/nowhere/tracker.db"), { kind: "not-found" }],
    [new ConflictError("A repository labelled backend already exists."), { kind: "conflict" }],
    [
      new RepositoryTrackedError("acme", "api", "ws-2", "Shop"),
      { kind: "conflict", entity: "workspace", id: "ws-2" },
    ],
    [
      new ProjectTrackerExistsError("github.com/acme/api", "ws-3", "api"),
      { kind: "conflict", entity: "workspace", id: "ws-3" },
    ],
    [
      new SettingsValidationError("filter.state", "Pick a state"),
      { kind: "validation", field: "filter.state" },
    ],
    [new ServiceClosedError(), { kind: "service-closed" }],
    [new Error("disk on fire"), { kind: "other" }],
  ] as Array<[Error, Omit<TrackerError, "message">]>)(
    "maps a rejected %s to plain data: kind, message and what it names",
    async (failure, expected) => {
      const fake = createFakeService(failure);

      const result = await dispatch(trackerFor(fake), "getSyncStatus", ["repo-backend"]);

      expect(result).toEqual({ ok: false, error: { ...expected, message: failure.message } });
      // Plain data: survives structured clone and JSON with nothing lost.
      expect(structuredClone(result)).toEqual(result);
      expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    },
  );

  it.each([
    [
      new NotFoundError("feature", "F-9999"),
      { kind: "not-found", entity: "feature", id: "F-9999" },
    ],
    [
      new ConflictError("F-0001 is archived; archived features have no status."),
      { kind: "conflict" },
    ],
    [
      new SettingsValidationError("filter.kind", "Pick a kind"),
      { kind: "validation", field: "filter.kind" },
    ],
    [new ServiceClosedError(), { kind: "service-closed" }],
    [new Error("disk on fire"), { kind: "other" }],
  ] as Array<[Error, Omit<TrackerError, "message">]>)(
    "getFeatureStatus maps a rejected %s to plain data: kind, message and what it names",
    async (failure, expected) => {
      const fake = createFakeService(failure);

      const result = await dispatch(trackerFor(fake), "getFeatureStatus", ["F-0001"]);

      expect(result).toEqual({ ok: false, error: { ...expected, message: failure.message } });
      expect(structuredClone(result)).toEqual(result);
      expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    },
  );

  it("rejects a feature input that is no object without calling the service", async () => {
    const fake = createFakeService();

    const result = await handlersFor(fake).createFeature("Wallet");

    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(fake.calls.size).toBe(0);
  });

  const serviceFailures: Array<[Error, Omit<TrackerError, "message">]> = [
    [
      new NotFoundError("repository", "repo-0009"),
      { kind: "not-found", entity: "repository", id: "repo-0009" },
    ],
    [new ConflictError("A workspace named Mobile already exists."), { kind: "conflict" }],
    [
      new SettingsValidationError("environments.0", "No such environment"),
      { kind: "validation", field: "environments.0" },
    ],
    [
      new NotFoundError("feature", "F-0009"),
      { kind: "not-found", entity: "feature", id: "F-0009" },
    ],
    [
      new ConflictError("backend:feature/wallet was manually unlinked from F-0001."),
      { kind: "conflict" },
    ],
  ];

  it.each(
    WRITE_METHODS.flatMap((method) =>
      serviceFailures.map(([failure, expected]) => [method, failure, expected] as const),
    ),
  )(
    "%s maps a rejected %s to plain data with its kind and what it names",
    async (method, failure, expected) => {
      const fake = createFakeService(failure);
      const [, input] = FAILURE_CASES.find(([each]) => each === method) ?? [method, []];

      const result = await dispatch(trackerFor(fake), method, input);

      expect(result).toEqual({ ok: false, error: { ...expected, message: failure.message } });
      expect(structuredClone(result)).toEqual(result);
    },
  );

  it.each([
    ["a store error quoting it", new Error(`cannot write ${PASTED_TOKEN}`)],
    ["a store error quoting it as pasted", new Error(`cannot write   ${PASTED_TOKEN}\n`)],
  ])("setProfileToken keeps the token out of %s", async (_kind, failure) => {
    const result = await handlersFor(createFakeService(failure)).setProfileToken(
      "profile-work",
      `  ${PASTED_TOKEN}\n`,
    );

    expect(result).toEqual({
      ok: false,
      error: { kind: "other", message: expect.stringContaining("[token]") as unknown },
    });
    expect(JSON.stringify(result)).not.toContain(PASTED_TOKEN);
  });

  it("setProfileToken redacts only the message, keeping what the error names", async () => {
    const failure = new NotFoundError(
      "account profile",
      "profile-work",
      `No account profile for ${PASTED_TOKEN}.`,
    );

    const result = await handlersFor(createFakeService(failure)).setProfileToken(
      "profile-work",
      PASTED_TOKEN,
    );

    expect(result).toEqual({
      ok: false,
      error: {
        kind: "not-found",
        entity: "account profile",
        id: "profile-work",
        message: "No account profile for [token].",
      },
    });
  });

  it.each([
    [
      "a not-found",
      new NotFoundError("account profile", "profile-work"),
      { kind: "not-found", entity: "account profile", id: "profile-work" },
    ],
    [
      "a validation error",
      new SettingsValidationError("token", "Bad token"),
      { kind: "validation", field: "token" },
    ],
  ])(
    "setProfileToken with a 1-character token keeps %s whole and drops its message",
    async (_kind, failure, subject) => {
      const result = await handlersFor(createFakeService(failure)).setProfileToken(
        "profile-work",
        "o",
      );

      // Both messages contain an "o"; replacing it would garble them, so the whole message goes.
      expect(result).toEqual({
        ok: false,
        error: { ...subject, message: "The token couldn't be saved." },
      });
    },
  );

  it("setProfileToken leaves a message without the short token as it is", async () => {
    const failure = new SettingsValidationError("token", "Bad");

    const result = await handlersFor(createFakeService(failure)).setProfileToken(
      "profile-work",
      "z",
    );

    expect(result).toEqual({
      ok: false,
      error: { kind: "validation", field: "token", message: "token: Bad" },
    });
  });

  it("setProfileToken redacts a token quoted JSON-escaped", async () => {
    const token = 'ghp_quote"and\\backslash1122';
    const failure = new Error(`cannot write ${JSON.stringify({ secret: token })}`);

    const result = await handlersFor(createFakeService(failure)).setProfileToken(
      "profile-work",
      token,
    );

    expect(result).toEqual({
      ok: false,
      error: { kind: "other", message: 'cannot write {"secret":"[token]"}' },
    });
  });

  it.each([
    ["inner space", `${PASTED_TOKEN} ${PASTED_TOKEN}`],
    ["control character", `${PASTED_TOKEN}\u0007`],
    ["too long", PASTED_TOKEN.repeat(40)],
  ])("setProfileToken rejects a bad token (%s) without echoing it", async (_kind, token) => {
    const fake = createFakeService();

    const result = await handlersFor(fake).setProfileToken("profile-work", token);

    expect(result).toMatchObject({ ok: false, error: { kind: "validation", field: "token" } });
    expect(JSON.stringify(result)).not.toContain(PASTED_TOKEN);
    expect(fake.calls.size).toBe(0);
  });

  it("setProfileToken answers nothing back on success", async () => {
    const service = {
      setProfileToken: () => Promise.resolve(),
    } as unknown as TrackerDeps["service"];
    const handlers = createTrackerHandlers({
      service,
      refresh: () => Promise.resolve(NOT_RUNNING),
      ghStatus: () => Promise.resolve({ installed: false }),
    });

    expect(await handlers.setProfileToken("profile-work", PASTED_TOKEN)).toEqual({
      ok: true,
      value: undefined,
    });
  });

  it("names the field of a bad input it rejected itself", async () => {
    const result = await handlersFor(createFakeService()).listPullRequests("repo-backend", {
      state: "draft",
    });

    expect((result as TrackerFailure).error.field).toBe("filter.state");
    const matrix = await handlersFor(createFakeService()).getMatrix({ status: "shipped" });
    expect((matrix as TrackerFailure).error.field).toBe("filter.status");
  });

  // Review Focus 4: no gh / gh logged out / no SSH key is a failed check, never a throw to the UI.
  it("checkRepositoryAccess answers a failed account check as a value, fix hint and all", async () => {
    const check: RepositoryAccessCheck = {
      repositoryId: "repo-backend",
      checkedAt: "2026-12-15T09:00:00.000Z",
      passed: false,
      parts: {
        api: { passed: false, message: "gh isn't installed. Install it.", reason: "not-installed" },
        ssh: { passed: true, message: "SSH as jane-work" },
        remote: { passed: true, message: "git ls-remote answered" },
      },
      message: "API ✗, SSH as jane-work ✓",
    };
    const service = {
      checkRepositoryAccess: () => Promise.resolve(check),
    } as unknown as TrackerDeps["service"];

    const result = await dispatch(
      {
        service,
        refresh: () => Promise.resolve(NOT_RUNNING),
        ghStatus: () => Promise.resolve({ installed: false }),
      },
      "checkRepositoryAccess",
      ["repo-backend"],
    );

    expect(result).toEqual({ ok: true, value: check });
  });

  describe("actions", () => {
    it("confirms as the user whatever else the renderer sends, so a window can't pose as an agent", async () => {
      const fake = createFakeService();
      const confirm = handlersFor(fake).confirmPlan;

      await confirm("plan-1", 2);
      // Anything but a count is refused, never passed on as who confirms.
      const posing = await confirm("plan-1", { by: "agent", agentName: "claude" });

      expect(posing).toMatchObject({ ok: false });
      expect(fake.calls.get("confirmPlan")).toEqual([["plan-1", { by: "user", count: 2 }]]);
    });

    it("plans as the user whatever else the renderer sends", async () => {
      const fake = createFakeService();

      await dispatch(trackerFor(fake), "planAction", [
        "test-noop",
        {},
        { type: "agent", name: "claude" },
      ]);

      expect(fake.calls.get("planAction")).toEqual([["test-noop", {}, { type: "user" }]]);
    });

    it("plans a delete and a restore as the user, never as the agent a renderer claims to be", async () => {
      const fake = createFakeService();
      const agent = { type: "agent", name: "claude" };

      await dispatch(trackerFor(fake), "planAction", [
        "delete-branches",
        { repository: "backend", branches: ["feature/old"] },
        agent,
      ]);
      await dispatch(trackerFor(fake), "planAction", [
        "restore-branch",
        { repository: "backend", branch: "feature/old" },
        agent,
      ]);

      expect(fake.calls.get("planAction")).toEqual([
        ["delete-branches", { repository: "backend", branches: ["feature/old"] }, { type: "user" }],
        ["restore-branch", { repository: "backend", branch: "feature/old" }, { type: "user" }],
      ]);
    });

    it("passes nothing but the repo on to the deletion reads, whatever else the renderer sends", async () => {
      const fake = createFakeService();
      const agent = { type: "agent", name: "claude" };

      await dispatch(trackerFor(fake), "checkBranchDeletions", ["backend", agent]);
      await dispatch(trackerFor(fake), "listDeletedBranches", ["backend", agent]);

      expect(fake.calls.get("checkBranchDeletions")).toEqual([["backend"]]);
      expect(fake.calls.get("listDeletedBranches")).toEqual([["backend"]]);
    });

    it("aborts a conflict as the user whatever else the renderer sends", async () => {
      const fake = createFakeService();

      await dispatch(trackerFor(fake), "abortConflict", [
        "action-1",
        "repo-backend",
        { type: "agent", name: "claude" },
      ]);

      expect(fake.calls.get("abortConflict")).toEqual([
        ["action-1", "repo-backend", { type: "user" }],
      ]);
    });

    it("maps a refused approval to a conflict with its message", async () => {
      const failure = new ConflictError(
        "This action rewrites a teammate branch: override the guard.",
      );

      const result = await dispatch(trackerFor(createFakeService(failure)), "approveAction", [
        "action-1",
      ]);

      expect(result).toEqual({ ok: false, error: { kind: "conflict", message: failure.message } });
    });
  });

  it("answers an unavailable Tracker (store won't open) as other, with the store's reason", async () => {
    const tracker = createUnavailableTracker("database disk image is malformed", "en");

    const result = await dispatch(tracker, "listRepositories", []);

    // `other`, not `service-closed`: PT's renderer swaps a service-closed message for "the tracker
    // is closed", and here the reason is what the owner needs to see.
    expect(result).toEqual({
      ok: false,
      error: {
        kind: "other",
        message: expect.stringContaining("database disk image is malformed"),
      },
    });
  });
});

describe("tracker:refresh", () => {
  const RUN = { repositoryId: "repo-backend", outcome: "synced" } as unknown as RepositorySyncRun;

  it("runs the scheduler's refresh and wraps a completed cycle's runs, never touching the service", async () => {
    const fake = createFakeService();

    const result = await dispatch(
      trackerFor(fake, { outcome: "completed", results: [RUN] }),
      "refresh",
      [],
    );

    expect(result).toEqual({ ok: true, value: { outcome: "synced", runs: [RUN] } });
    expect(fake.touched).toEqual([]);
  });

  it("answers a scheduler that isn't running (no repos yet) as a sync of nothing", async () => {
    const result = await handlersFor(createFakeService(), NOT_RUNNING).refresh();

    expect(result).toEqual({ ok: true, value: { outcome: "synced", runs: [] } });
  });

  // PT's refresh called the closed service, which threw ServiceClosedError.
  it("answers a scheduler stopped for good (store closed, or dispose begun) as service-closed", async () => {
    const result = await handlersFor(createFakeService(), {
      outcome: "stopped",
      results: [],
    }).refresh();

    expect(result).toEqual({
      ok: false,
      error: { kind: "service-closed", message: new ServiceClosedError().message },
    });
  });

  it("answers a refresh that rejects anyway as plain data, never a rejection", async () => {
    const handlers = createTrackerHandlers({
      service: createFakeService().service,
      refresh: () => Promise.reject(new Error("scheduler broke")),
      ghStatus: () => Promise.resolve({ installed: false }),
    });

    await expect(handlers.refresh()).resolves.toEqual({
      ok: false,
      error: { kind: "other", message: "scheduler broke" },
    });
  });

  it("answers a failed cycle as other, with its message", async () => {
    const result = await handlersFor(createFakeService(), {
      outcome: "failed",
      results: [],
      message: "database is locked",
    }).refresh();

    expect(result).toEqual({ ok: false, error: { kind: "other", message: "database is locked" } });
  });

  it("answers an unavailable Tracker's refresh as other, with its message", async () => {
    const tracker = createUnavailableTracker("database disk image is malformed", "en");

    const result = await dispatch(tracker, "refresh", []);

    expect(result).toEqual({
      ok: false,
      error: {
        kind: "other",
        message: expect.stringContaining("database disk image is malformed"),
      },
    });
  });
});

describe("toTrackerError", () => {
  it("reads anything thrown, not only Errors", () => {
    expect(toTrackerError("plain text")).toEqual({ kind: "other", message: "plain text" });
  });

  // P3 follow-up (notes.md): the feature screens tell "no change set yet" and an unreadable
  // environment branch apart from other failures by the reason, not by parsing the message.
  it("carries the reason of a missing change set or an unreadable environment branch", () => {
    const noChangeSet = new ChangeSetUnavailableError("no-boundary", "repo-backend", "feature/x");
    expect(toTrackerError(noChangeSet)).toEqual({
      kind: "other",
      message: noChangeSet.message,
      reason: "no-boundary",
    });
    const unreadable = new EnvironmentBranchUnreadableError("repo-backend", "uat", {
      reason: "not-in-mirror",
    });
    expect(toTrackerError(unreadable)).toEqual({
      kind: "other",
      message: unreadable.message,
      reason: "not-in-mirror",
    });
    expect(toTrackerError(new EnvironmentBranchUnreadableError("repo-backend", "dev"))).toEqual(
      expect.objectContaining({ reason: "not-a-commit" }),
    );
    expect(toTrackerError(new Error("boom"))).not.toHaveProperty("reason");
  });
});

// Review Focus 3: the token never leaves the main side. Checked on the types the renderer gets.
// Keys spelled out, not an index signature's `string` (AppSettings' kindLabelMap is a Record).
type KnownKeys<T> = keyof {
  [Key in keyof T as string extends Key ? never : number extends Key ? never : Key]: T[Key];
};

type ContainsToken<T> = T extends readonly (infer Item)[]
  ? ContainsToken<Item>
  : T extends object
    ? "token" extends KnownKeys<T>
      ? true
      : { [Key in keyof T]-?: ContainsToken<T[Key]> }[keyof T] extends false
        ? false
        : true
    : false;

type TrackerApiKey = Extract<keyof RendererApi, `tracker${string}`>;

type TrackerResultOf<Key extends TrackerApiKey> = RendererApi[Key] extends (
  ...args: never[]
) => Promise<infer Result>
  ? Result
  : never;

type TrackerKeysAnsweringAToken = {
  [Key in TrackerApiKey]: ContainsToken<TrackerResultOf<Key>> extends false ? never : Key;
}[TrackerApiKey];

describe("no tracker result carries a token", () => {
  it("finds a token field when there is one (the check itself works)", () => {
    expectTypeOf<ContainsToken<{ a: [{ b: { token: string } }] }>>().toEqualTypeOf<true>();
    expectTypeOf<ContainsToken<{ tokenSource: "gh" }>>().toEqualTypeOf<false>();
    expectTypeOf<ContainsToken<Record<string, string>>>().toEqualTypeOf<false>();
    expectTypeOf<ContainsToken<{ map: Record<string, { token: string }> }>>().toEqualTypeOf<true>();
  });

  it("no RendererApi tracker method answers a type with a `token` field", () => {
    expectTypeOf<TrackerKeysAnsweringAToken>().toEqualTypeOf<never>();
    // setProfileToken takes the token and answers nothing.
    expectTypeOf<TrackerResultOf<"trackerSetProfileToken">>().toEqualTypeOf<TrackerResult<void>>();
  });

  it("no handler answer carries a token at run time either", async () => {
    const fake = createFakeService();
    const handlers = handlersFor(fake);
    const walk = (value: unknown): string[] =>
      value === null || typeof value !== "object"
        ? []
        : Object.entries(value).flatMap(([key, item]) => [
            ...(key === "token" ? [key] : []),
            ...walk(item),
          ]);

    for (const [method, input] of CASES) {
      const call = handlers[method] as (...args: unknown[]) => Promise<unknown>;
      expect(walk(await call(...input))).toEqual([]);
    }
    expect(walk(await handlers.setProfileToken("profile-work", PASTED_TOKEN))).toEqual([]);
  });
});

// The real store under a scratch home, through the real dispatch table: a stored token appears in
// no answer. The scheduler is a stand-in, so adding the repo syncs nothing (no gh, git or network).
describe("no tracker answer carries a stored token (real store)", () => {
  const STORED_TOKEN = "ghp_storedTokenMustNeverLeave9f8e7d6c5b4a";
  let home: string;
  let handle: TrackerHandle;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "tracker-ipc-token-"));
    handle = await openTrackerService({
      platform: process.platform,
      home,
      // The real open, with PT's test kind (the index's one executor, which writes nothing): it
      // plans and runs with no repo, git or network.
      open: (options) =>
        TrackerService.open({
          ...options,
          testing: { actionExecutors: new Map([["test-noop", testNoopExecutor]]) },
        }),
      createScheduler: () => ({
        start: () => undefined,
        requestRefresh: () => Promise.resolve({ outcome: "not-running", results: [] }),
        lastCycle: () => undefined,
        stop: () => Promise.resolve(),
      }),
      log: () => undefined,
    });
  });

  afterAll(async () => {
    await handle?.dispose();
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /** Waits for the action's run to end; the test kind's run is a resolved promise. */
  const finished = async (actionId: string): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const result = (await dispatch(handle, "getAction", [actionId])) as TrackerResult<{
        state: string;
      }>;
      if (result.ok && result.value.state !== "running") return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`action ${actionId} is still running`);
  };

  // What jarvisd's socket carries is JSON: a plan, an action and the activity log must survive it
  // unchanged (no undefined field, no Date, no Map).
  it("answers a plan, its action and the activity log as JSON values", async () => {
    const plan = (await dispatch(handle, "planAction", ["test-noop"])) as TrackerResult<{
      planId: string;
    }>;
    if (!plan.ok) throw new Error(JSON.stringify(plan.error));
    const confirmed = (await dispatch(handle, "confirmPlan", [
      plan.value.planId,
    ])) as TrackerResult<{
      actionId: string;
    }>;
    if (!confirmed.ok) throw new Error(JSON.stringify(confirmed.error));
    const { actionId } = confirmed.value;
    await finished(actionId);

    const answers = [
      plan,
      confirmed,
      await dispatch(handle, "getPlan", [plan.value.planId]),
      await dispatch(handle, "getAction", [actionId]),
      await dispatch(handle, "listActions", []),
      await dispatch(handle, "listActivity", []),
      await dispatch(handle, "getApprovalOverrides", []),
      await dispatch(handle, "listConflictDetails", [actionId]),
    ];
    for (const answer of answers) {
      expect(answer).toMatchObject({ ok: true });
      expect(JSON.parse(JSON.stringify(answer))).toStrictEqual(answer);
    }
    expect(await dispatch(handle, "getAction", [actionId])).toMatchObject({
      ok: true,
      value: { actionId, state: "succeeded", confirmedBy: { type: "user" } },
    });
    const activity = (await dispatch(handle, "listActivity", [])) as TrackerResult<
      Array<{ actionId: string; toState: string }>
    >;
    if (!activity.ok) throw new Error(JSON.stringify(activity.error));
    expect(
      activity.value.filter((entry) => entry.actionId === actionId).map(({ toState }) => toState),
    ).toEqual(["approved", "running", "succeeded"]);
  });

  it("is in none of the read answers about profiles, repos, settings, features and status", async () => {
    expect(handle.available).toBe(true);
    const call = async (method: string, args: unknown[]) => {
      const result = await dispatch(handle, method, args);
      // What jarvisd's socket would carry.
      return JSON.parse(JSON.stringify(result)) as TrackerResult<unknown>;
    };
    const value = <T>(result: TrackerResult<unknown>): T => {
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      return result.value as T;
    };

    const profile = value<{ id: string }>(await call("addAccountProfile", [PROFILE_INPUT]));
    // JSON drops the undefined value.
    expect(await call("setProfileToken", [profile.id, STORED_TOKEN])).toEqual({ ok: true });
    const repo = value<{ id: string }>(
      await call("addRepository", [
        { owner: "acme", name: "backend", label: "backend", accountProfileId: profile.id },
      ]),
    );
    const workspaceId = value<string>(await call("getDefaultWorkspaceId", []));
    // The token really is stored, so its absence below means something.
    expect(await call("hasProfileToken", [profile.id])).toEqual({ ok: true, value: true });
    const secrets = await readFile(join(trackerDataDirectory(home), "secrets.json"), "utf8");
    expect(secrets).toContain(STORED_TOKEN);
    // A feature for the feature and status reads to find; the repo has no mirror and no branches.
    const feature = value<{ id: string }>(
      await call("createFeature", [{ title: "Wallet", kind: "feature" }]),
    );
    const [first, second] = value<Array<{ name: string }>>(await call("listEnvironments", []));
    if (first === undefined || second === undefined) throw new Error("expected two environments");
    // P4: a plan the user confirms, which runs at once (PT's test kind changes nothing).
    const plan = value<{ planId: string }>(await call("planAction", ["test-noop"]));
    const action = value<{ actionId: string }>(await call("confirmPlan", [plan.planId]));
    await finished(action.actionId);

    const reads: Array<[string, unknown[]]> = [
      ["getSettings", []],
      ["listAccountProfiles", []],
      ["findAccountProfile", [PROFILE_INPUT.label]],
      ["hasProfileToken", [profile.id]],
      ["getRepositoryAccessCheck", [repo.id]],
      ["listRepositories", []],
      ["findRepository", ["acme/backend"]],
      ["getMirrorStatus", [repo.id]],
      ["listRepositoryBranches", [repo.id]],
      ["getSyncStatus", [repo.id]],
      ["getAllSyncStatus", []],
      ["listPullRequests", [repo.id]],
      ["listWorkspaces", []],
      ["getDefaultWorkspaceId", []],
      ["getWorkspaceContents", [workspaceId]],
      ["resolveWorkspace", [{ repo: "backend" }]],
      ["listEnvironments", []],
      // P2: features, matrix, attention, cleanup, compare, suggestions and change identity.
      ["listFeatures", []],
      ["getFeature", [feature.id]],
      ["findFeature", [feature.id]],
      ["getFeatureWorkspace", [feature.id]],
      ["listUnassigned", []],
      ["listSuggestions", []],
      ["getMatrix", []],
      ["getMatrixSnapshot", []],
      ["getFeatureStatus", [feature.id]],
      ["listNeedsAttention", []],
      ["countNeedsAttention", []],
      ["listCleanup", []],
      ["compareEnvironments", [first.name, second.name]],
      ["listTrackedBranches", [repo.id]],
      // No tracked branch yet: not-found answers, checked all the same.
      ["getChangeSet", [repo.id, "feature/wallet"]],
      ["getBranchPresence", [repo.id, "feature/wallet", first.name]],
      ["getChangeSetWithPresence", [repo.id, "feature/wallet", first.name]],
      // The writes that answer a profile, repo or feature, too.
      ["updateAccountProfile", [profile.id, { commitName: "Jane D." }]],
      ["updateRepository", [repo.id, { order: 1 }]],
      ["updateSettings", [{ syncIntervalMinutes: 5 }]],
      ["updateFeature", [feature.id, { notes: "after QA" }]],
      ["setHold", [feature.id, first.name, "after QA"]],
      ["releaseHold", [feature.id, first.name]],
      ["createFeature", [{ title: "Payments", kind: "feature" }]],
      // No tracked branch and no suggestion yet: not-found answers, checked all the same.
      ["link", ["backend:feature/wallet", feature.id, "main"]],
      ["unlink", ["backend:feature/wallet", feature.id]],
      ["acceptSuggestion", [1]],
      ["dismissSuggestion", [1]],
      ["archiveFeature", [feature.id]],
      // P4: plans, actions, conflicts, the activity log, the overrides and the cleanup reads.
      ["listActions", []],
      ["getAction", [action.actionId]],
      ["getPlan", [plan.planId]],
      ["planAction", ["test-noop"]],
      ["listActionConflicts", []],
      ["listConflictDetails", [action.actionId]],
      ["listActivity", []],
      ["getApprovalOverrides", []],
      ["updateApprovalOverrides", [{ byRepository: { [repo.id]: "self" } }]],
      ["checkBranchDeletions", [repo.id]],
      ["listDeletedBranches", []],
      // The action already ran: nothing waits for a decision, and it kept no conflict.
      ["confirmPlan", [plan.planId]],
      ["approveAction", [action.actionId]],
      ["overrideGuard", [action.actionId]],
      ["rejectAction", [action.actionId]],
      ["abortConflict", [action.actionId]],
    ];
    // These read the real store and status run, so each must succeed, not only stay token-free.
    const mustSucceed = new Set([
      "listFeatures",
      "getFeature",
      "findFeature",
      "getFeatureWorkspace",
      "listUnassigned",
      "listSuggestions",
      "getMatrix",
      "getMatrixSnapshot",
      "getFeatureStatus",
      "listNeedsAttention",
      "countNeedsAttention",
      "listCleanup",
      "compareEnvironments",
      "listTrackedBranches",
      "updateFeature",
      "setHold",
      "releaseHold",
      "createFeature",
      "archiveFeature",
      "listActions",
      "getAction",
      "getPlan",
      "planAction",
      "listActionConflicts",
      "listConflictDetails",
      "listActivity",
      "getApprovalOverrides",
      "updateApprovalOverrides",
    ]);
    // No branch to link and no suggestion to decide, so these answer not-found.
    const notFound = new Set(["link", "unlink", "acceptSuggestion", "dismissSuggestion"]);
    const conflicts = new Set([
      "confirmPlan",
      "approveAction",
      "overrideGuard",
      "rejectAction",
      "abortConflict",
    ]);
    // Every read but listGhAccounts, which runs the real `gh` (and never reads a token).
    expect(new Set(reads.map(([method]) => method))).toEqual(
      new Set([
        // inspectGitHubRepository reads from GitHub, so only the mock-service cases above run it.
        ...READ_CASES.map(([method]) => method).filter(
          (method) => method !== "inspectGitHubRepository",
        ),
        "listAccountProfiles",
        "hasProfileToken",
        "getRepositoryAccessCheck",
        "listWorkspaces",
        "getWorkspaceContents",
        "updateAccountProfile",
        "updateRepository",
        "updateSettings",
        "updateFeature",
        "setHold",
        "releaseHold",
        "createFeature",
        "link",
        "unlink",
        "acceptSuggestion",
        "dismissSuggestion",
        "archiveFeature",
        ...ACTION_CASES.map(([method]) => method),
      ]),
    );
    for (const [method, args] of reads) {
      const result = await call(method, args);
      if (mustSucceed.has(method)) expect(result, method).toMatchObject({ ok: true });
      if (notFound.has(method)) {
        expect(result, method).toMatchObject({ ok: false, error: { kind: "not-found" } });
      }
      if (conflicts.has(method)) {
        expect(result, method).toMatchObject({ ok: false, error: { kind: "conflict" } });
      }
      const answer = JSON.stringify(result);
      expect(answer, method).not.toContain(STORED_TOKEN);
      expect(answer, method).not.toContain(STORED_TOKEN.slice(4));
    }
  });
});

// Each RendererApi tracker method answers what its handler answers, so the hand-written
// RendererApi entries can't drift from tracker-ipc.ts.
type HandlerAnswers = {
  [Method in keyof TrackerHandlers]: Awaited<ReturnType<TrackerHandlers[Method]>>;
};
type RendererAnswers = {
  [Method in keyof TrackerHandlers]: TrackerResultOf<
    Extract<`tracker${Capitalize<Method>}`, TrackerApiKey>
  >;
};

describe("RendererApi tracker methods", () => {
  it("answer exactly what their handlers answer", () => {
    expectTypeOf<RendererAnswers>().toEqualTypeOf<HandlerAnswers>();
  });
});

// Fill with AI: the draft, revise, cancel, projects and gh-status channels. The flow itself is
// tracker-ai-fill.ts's; these handlers only validate what the renderer sends and answer a result.
describe("AI fill channels", () => {
  const RESULT: AiFillDraftResult = {
    flowId: "f1",
    drafts: [],
    drafted: "heuristic",
    facts: {},
  };
  const calls: Record<string, unknown[]> = {};
  const aiFill: TrackerAiFill = {
    listProjects: async () => [],
    draft: async (input) => {
      calls.draft = [input];
      return RESULT;
    },
    revise: async (input) => {
      calls.revise = [input];
      return RESULT;
    },
    cancel: (flowId) => {
      calls.cancel = [flowId];
    },
    onEvent: () => () => {},
  };
  const handlers = (fill: TrackerAiFill | null = aiFill) =>
    createTrackerHandlers(trackerFor(createFakeService()), fill ?? undefined);

  const validDraft = (environments: string[] = ["dev", "prod"]) => ({
    group: "A",
    name: "Shop",
    linkProject: "shop",
    workspaceId: null,
    environments,
    existingEnvironments: [],
    repos: [
      {
        projectName: "shop",
        owner: "acme",
        name: "shop",
        profileId: null,
        existing: false,
        cells: { dev: { branch: "develop", confidence: "sure", reason: "named dev" } },
        truncated: false,
      },
    ],
    suggestions: [],
    drafted: "ai",
  });

  it("a refused request's fill:<code> message reaches the window verbatim", async () => {
    const failing: TrackerAiFill = {
      ...aiFill,
      revise: async () => {
        throw new Error("fill:expired");
      },
      draft: async () => {
        throw new Error("fill:no-origin:notes");
      },
    };
    const input = { flowId: "f1", projects: ["shop"], grouping: { mode: "together" }, note: "" };
    await expect(handlers(failing).aiFillDraft(input)).resolves.toMatchObject({
      ok: false,
      error: { message: "fill:no-origin:notes" },
    });
    await expect(
      handlers(failing).aiFillRevise({ flowId: "f1", drafts: [validDraft()], request: "x" }),
    ).resolves.toMatchObject({ ok: false, error: { message: "fill:expired" } });
  });

  it("a revise request may carry reason codes, but only well-formed ones", async () => {
    const coded = validDraft();
    coded.repos[0]!.cells.dev = {
      ...coded.repos[0]!.cells.dev,
      reasonCode: { code: "usual-branch", params: { branch: "develop", env: "DEV" } },
    } as never;
    await expect(
      handlers().aiFillRevise({ flowId: "f1", drafts: [coded], request: "x" }),
    ).resolves.toMatchObject({ ok: true });
    coded.repos[0]!.cells.dev = {
      ...coded.repos[0]!.cells.dev,
      reasonCode: { code: "x", extra: 1 },
    } as never;
    await expect(
      handlers().aiFillRevise({ flowId: "f1", drafts: [coded], request: "x" }),
    ).resolves.toMatchObject({ ok: false });
  });

  it("lists the projects", async () => {
    await expect(handlers().aiFillProjects()).resolves.toEqual({ ok: true, value: [] });
  });

  it("passes a valid draft request through", async () => {
    const input = { flowId: "f1", projects: ["shop"], grouping: { mode: "together" }, note: "" };
    await expect(handlers().aiFillDraft(input)).resolves.toEqual({ ok: true, value: RESULT });
    expect(calls.draft).toEqual([input]);
    const mix = {
      flowId: "f2",
      projects: ["shop"],
      grouping: { mode: "mix", groups: { shop: "B" } },
      note: "x",
    };
    await expect(handlers().aiFillDraft(mix)).resolves.toMatchObject({ ok: true });
  });

  it.each([
    ["an unknown grouping mode", { projects: ["a"], grouping: { mode: "weird" }, note: "" }],
    ["no projects given", { grouping: { mode: "each" }, note: "" }],
    ["an empty project name", { projects: [""], grouping: { mode: "each" }, note: "" }],
    [
      "more than 50 projects",
      {
        projects: Array.from({ length: 51 }, (_, i) => `p${i}`),
        grouping: { mode: "each" },
        note: "",
      },
    ],
    [
      "a note over 2000 characters",
      { projects: ["a"], grouping: { mode: "each" }, note: "x".repeat(2001) },
    ],
    ["an unknown key", { projects: ["a"], grouping: { mode: "each" }, note: "", extra: 1 }],
    [
      "a group letter that doesn't exist",
      { projects: ["a"], grouping: { mode: "mix", groups: { a: "Z" } }, note: "" },
    ],
    ["mix without groups", { projects: ["a"], grouping: { mode: "mix" }, note: "" }],
    [
      "together with groups",
      { projects: ["a"], grouping: { mode: "together", groups: {} }, note: "" },
    ],
    ["not an object", "shop"],
    ["an empty flow id", { flowId: "", projects: ["a"], grouping: { mode: "each" }, note: "" }],
    [
      "a flow id over 100 characters",
      { flowId: "x".repeat(101), projects: ["a"], grouping: { mode: "each" }, note: "" },
    ],
  ])("refuses a draft request with %s", async (_label, raw) => {
    delete calls.draft;
    const input =
      typeof raw === "object" && raw !== null && !("flowId" in raw) ? { flowId: "f", ...raw } : raw;
    await expect(handlers().aiFillDraft(input)).resolves.toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
    expect(calls.draft).toBeUndefined();
  });

  it("passes a valid revise through", async () => {
    const input = { flowId: "f1", drafts: [validDraft()], request: "rename prod" };
    await expect(handlers().aiFillRevise(input)).resolves.toEqual({ ok: true, value: RESULT });
    expect(calls.revise).toHaveLength(1);
  });

  it.each([
    ["a 51-character environment name", { drafts: [validDraft(["a".repeat(51)])] }],
    ["an environment name starting with a dash", { drafts: [validDraft(["-dev"])] }],
    ["more than 50 drafts", { drafts: Array.from({ length: 51 }, () => validDraft()) }],
    ["a request over 2000 characters", { request: "x".repeat(2001) }],
    ["no flow id", { flowId: undefined }],
    ["an unknown key on a draft", { drafts: [{ ...validDraft(), extra: 1 }] }],
    [
      "a bad confidence",
      {
        drafts: [
          {
            ...validDraft(),
            repos: [
              {
                ...validDraft().repos[0],
                cells: { dev: { branch: null, confidence: "maybe", reason: "" } },
              },
            ],
          },
        ],
      },
    ],
  ])("refuses a revise with %s", async (_label, change) => {
    delete calls.revise;
    const input = { flowId: "f1", drafts: [validDraft()], request: "r", ...change };
    await expect(handlers().aiFillRevise(input)).resolves.toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
    expect(calls.revise).toBeUndefined();
  });

  it("cancels by flow id and refuses a bad one", async () => {
    await expect(handlers().aiFillCancel("f1")).resolves.toEqual({ ok: true, value: undefined });
    expect(calls.cancel).toEqual(["f1"]);
    for (const bad of ["", "x".repeat(101), 5, null]) {
      await expect(handlers().aiFillCancel(bad)).resolves.toMatchObject({ ok: false });
    }
  });

  it("answers a short refusal when fill with AI isn't there", async () => {
    const none = handlers(null);
    await expect(none.aiFillProjects()).resolves.toMatchObject({ ok: false });
    await expect(
      none.aiFillDraft({ flowId: "f", projects: ["a"], grouping: { mode: "each" }, note: "" }),
    ).resolves.toMatchObject({ ok: false });
    await expect(none.aiFillCancel("f1")).resolves.toMatchObject({ ok: false });
  });

  it("turns a failing flow into a failed result", async () => {
    const failing = handlers({
      ...aiFill,
      draft: async () => {
        throw new Error("brain down");
      },
    });
    await expect(
      failing.aiFillDraft({ flowId: "f", projects: ["a"], grouping: { mode: "each" }, note: "" }),
    ).resolves.toMatchObject({ ok: false, error: { message: "brain down" } });
  });

  it("answers the gh status from the handle", async () => {
    await expect(handlers().ghStatus()).resolves.toEqual({ ok: true, value: { installed: false } });
  });

  it("reaches the handlers through the dispatch table; fill with AI stays on the laptop", async () => {
    const result = await dispatch(trackerFor(createFakeService()), "ghStatus", []);
    expect(result).toEqual({ ok: true, value: { installed: false } });
    for (const channel of [
      "tracker:aiFillProjects",
      "tracker:aiFillDraft",
      "tracker:aiFillRevise",
      "tracker:aiFillCancel",
    ] as const) {
      expect(CHANNEL_POLICY[channel]).toBe("desktop-only");
    }
  });
});
