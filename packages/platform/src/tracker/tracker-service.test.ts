import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountProfileInput, AppSettings, RepositoryInput } from "@jarvis/core/tracker";

import { workProfile } from "./__fixtures__/test-database.js";

import {
  ConflictError,
  NotFoundError,
  ServiceClosedError,
  SettingsValidationError,
  StoreNotFoundError,
} from "@jarvis/core/tracker";
import { setManualMember } from "./settings/feature-members.js";
import { createFeature } from "./settings/features.js";
import { getRepository, setRepositoryEnabled } from "./settings/repositories.js";
import { upsertTrackedBranches } from "./settings/tracked-branches.js";
import { openDatabase, TRACKER_DATABASE_FILE } from "./store/database.js";
import { DatabaseTooNewError, MigrationHistoryError } from "./store/migration-runner.js";
import { TrackerService } from "./tracker-service.js";

// Passes through to the real homedir; one test makes it throw to check open() rejects instead.
const { homedir } = vi.hoisted(() => ({ homedir: vi.fn<() => string>() }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  homedir.mockImplementation(actual.homedir);
  return { ...actual, homedir };
});

const personalProfile: AccountProfileInput = {
  label: "personal",
  githubLogin: "jane",
  tokenSource: "keychain",
  sshHost: "github.com",
  commitName: "Jane Doe",
  commitEmail: "jane@home.example",
  myIdentities: ["jane"],
};

const defaultSettings: AppSettings = {
  syncIntervalMinutes: 3,
  branchExclusions: [],
  staleAfterDays: 30,
  doneAfterDays: 14,
  copyBranchPattern: "{branch}--{env}",
  firstSyncWindowDays: 90,
  agentWriteApproval: "user",
  kindLabelMap: { bug: "bug", hotfix: "hotfix" },
  kindBranchPrefixes: {
    feature: ["feature/", "feat/"],
    bug: ["fix/", "bug/", "bugfix/"],
    hotfix: ["hotfix/"],
  },
  patchIdOverlapThreshold: 0.8,
  mcpEnabled: false,
  mcpPort: 47_831,
  mcpOrganise: false,
  startAtLogin: false,
  keepRunningInTray: true,
  firstRunDone: false,
  theme: "system",
  openWorkspaceId: null,
};

const rejectionOf = async (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error("Expected the call to reject");
    },
    (error: unknown) => error,
  );

const expectValidationError = async (promise: Promise<unknown>, field: string): Promise<void> => {
  const error = await rejectionOf(promise);
  expect(error).toBeInstanceOf(SettingsValidationError);
  expect((error as SettingsValidationError).field).toBe(field);
};

const expectNotFound = async (
  promise: Promise<unknown>,
  entity: NotFoundError["entity"],
  id: string,
): Promise<void> => {
  const error = await rejectionOf(promise);
  expect(error).toBeInstanceOf(NotFoundError);
  expect(error).toMatchObject({ entity, id });
};

// Each test opens a real store (an fsync per commit) and many run real git: 5 s is too tight under load.
describe("TrackerService", { timeout: 30_000 }, () => {
  let dataDirectory: string;
  let service: TrackerService;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "tracker-service-"));
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
    });
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      service?.close();
    } finally {
      await rm(dataDirectory, { recursive: true, force: true });
    }
  });

  const addBackend = async (overrides: Partial<RepositoryInput> = {}) => {
    const profile = await service.addAccountProfile(workProfile);
    const repository = await service.addRepository({
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profile.id,
      ...overrides,
    });
    return { profile, repository };
  };

  describe("scenario 1: first run", () => {
    it("creates the store with dev, uat, master in promotion order", async () => {
      expect(existsSync(join(dataDirectory, TRACKER_DATABASE_FILE))).toBe(true);
      const workspaceId = await service.getDefaultWorkspaceId();
      expect(await service.listEnvironments()).toEqual([
        { workspaceId, name: "dev", order: 1 },
        { workspaceId, name: "uat", order: 2 },
        { workspaceId, name: "master", order: 3 },
      ]);
    });

    it("starts with default settings, no profiles and no repositories", async () => {
      expect(await service.getSettings()).toEqual(defaultSettings);
      expect(await service.listAccountProfiles()).toEqual([]);
      expect(await service.listRepositories()).toEqual([]);
    });
  });

  describe("scenario 2: add a repo", () => {
    it("stores the repo disabled with the default mapping", async () => {
      const { profile, repository } = await addBackend();
      expect(repository).toMatchObject({
        owner: "acme",
        name: "backend",
        label: "backend",
        accountProfileId: profile.id,
        enabled: false,
        environments: [
          { environment: "dev", branch: "dev" },
          { environment: "uat", branch: "uat" },
          { environment: "master", branch: "master" },
        ],
      });
      expect(await service.listRepositories()).toEqual([repository]);
    });

    it("accepts an explicit mapping", async () => {
      const { repository } = await addBackend({
        environments: [{ environment: "master", branch: "main" }],
      });
      expect(repository.environments).toEqual([{ environment: "master", branch: "main" }]);
    });

    it("keeps a new profile and returns it from the list", async () => {
      const profile = await service.addAccountProfile(workProfile);
      expect(profile).toMatchObject(workProfile);
      expect(profile.id).not.toBe("");
      expect(await service.listAccountProfiles()).toEqual([profile]);
    });

    it('defaults "me" identities to the login and commit email', async () => {
      const { myIdentities: _omitted, ...withoutIdentities } = personalProfile;
      const profile = await service.addAccountProfile(withoutIdentities as AccountProfileInput);
      expect(profile.myIdentities).toEqual(["jane", "jane@home.example"]);
      expect(await service.listAccountProfiles()).toEqual([profile]);
    });

    it('fills an empty "me" list the same way', async () => {
      const profile = await service.addAccountProfile({ ...personalProfile, myIdentities: [] });
      expect(profile.myIdentities).toEqual(["jane", "jane@home.example"]);
    });

    it('keeps an explicit "me" list as given', async () => {
      const profile = await service.addAccountProfile({ ...personalProfile, myIdentities: ["me"] });
      expect(profile.myIdentities).toEqual(["me"]);
    });
  });

  describe("scenario 3: edit mapping", () => {
    it("maps uat to a different branch", async () => {
      const { repository } = await addBackend();
      const updated = await service.setRepositoryEnvironments(repository.id, [
        { environment: "dev", branch: "develop" },
        { environment: "uat", branch: "release/uat" },
        { environment: "master", branch: "main" },
      ]);
      expect(updated.environments).toEqual([
        { environment: "dev", branch: "develop" },
        { environment: "uat", branch: "release/uat" },
        { environment: "master", branch: "main" },
      ]);
    });

    it("drops uat from one repo", async () => {
      const { repository } = await addBackend();
      const updated = await service.setRepositoryEnvironments(repository.id, [
        { environment: "dev", branch: "dev" },
        { environment: "master", branch: "master" },
      ]);
      expect(updated.environments.map((entry) => entry.environment)).toEqual(["dev", "master"]);
    });

    it("rejects an environment that does not exist", async () => {
      const { repository } = await addBackend();
      await expectValidationError(
        service.setRepositoryEnvironments(repository.id, [
          { environment: "dev", branch: "dev" },
          { environment: "staging", branch: "staging" },
        ]),
        "environments.1.environment",
      );
      await expectValidationError(
        service.addRepository({
          owner: "acme",
          name: "portal",
          label: "portal",
          accountProfileId: repository.accountProfileId,
          environments: [{ environment: "qa", branch: "qa" }],
        }),
        "environments.0.environment",
      );
    });

    it("rejects an environment mapped twice", async () => {
      const { repository } = await addBackend();
      await expectValidationError(
        service.setRepositoryEnvironments(repository.id, [
          { environment: "dev", branch: "dev" },
          { environment: "dev", branch: "develop" },
        ]),
        "environments.1.environment",
      );
    });

    it("removes a dropped global environment from every repo mapping", async () => {
      const { repository } = await addBackend();
      await service.updateEnvironments([{ name: "dev" }, { name: "master", color: "red" }]);
      const workspaceId = await service.getDefaultWorkspaceId();
      expect(await service.listEnvironments()).toEqual([
        { workspaceId, name: "dev", order: 1 },
        { workspaceId, name: "master", order: 2, color: "red" },
      ]);
      const [stored] = await service.listRepositories();
      expect(stored?.id).toBe(repository.id);
      expect(stored?.environments.map((entry) => entry.environment)).toEqual(["dev", "master"]);
    });
  });

  describe("scenario 4: two profiles", () => {
    it("lets each repo point at one profile and refuses to remove a profile in use", async () => {
      const { profile: work, repository } = await addBackend();
      const personal = await service.addAccountProfile(personalProfile);
      await service.addRepository({
        owner: "jane",
        name: "dotfiles",
        label: "dotfiles",
        accountProfileId: personal.id,
      });

      const error = await rejectionOf(service.removeAccountProfile(work.id));
      expect(error).toBeInstanceOf(ConflictError);
      expect((error as Error).message).toContain("backend");
      expect(await service.listAccountProfiles()).toHaveLength(2);

      await service.updateRepository(repository.id, { accountProfileId: personal.id });
      await service.removeAccountProfile(work.id);
      expect((await service.listAccountProfiles()).map((profile) => profile.label)).toEqual([
        "personal",
      ]);
    });

    it("updates a profile and keeps the fields it was not given", async () => {
      const work = await service.addAccountProfile(workProfile);
      const updated = await service.updateAccountProfile(work.id, { sshHost: "github.com" });
      expect(updated).toEqual({ ...work, sshHost: "github.com" });
      expect(await service.listAccountProfiles()).toEqual([updated]);
    });

    it("rejects a second profile with the same label in another case", async () => {
      const work = await service.addAccountProfile(workProfile);
      await expect(
        service.addAccountProfile({ ...personalProfile, label: "WORK" }),
      ).rejects.toThrow(ConflictError);
      const personal = await service.addAccountProfile(personalProfile);
      await expect(service.updateAccountProfile(personal.id, { label: "Work" })).rejects.toThrow(
        ConflictError,
      );
      // Re-casing a profile's own label is not a clash.
      expect((await service.updateAccountProfile(work.id, { label: "Work" })).label).toBe("Work");
    });
  });

  describe("repositories", () => {
    it("updates fields, clears optional ones with null, and removes a repo", async () => {
      const { repository } = await addBackend({ remoteUrl: "git@github-work:acme/backend.git" });
      expect(repository.remoteUrl).toBe("git@github-work:acme/backend.git");
      const { repository: updated } = await service.updateRepository(repository.id, {
        label: "api",
        order: 1,
        remoteUrl: null,
      });
      expect(updated).toMatchObject({ label: "api", order: 1 });
      expect(updated.remoteUrl).toBeUndefined();
      await expectValidationError(
        service.updateRepository(repository.id, { remoteUrl: "https://github.com/acme/backend" }),
        "remoteUrl",
      );
      await service.removeRepository(repository.id);
      expect(await service.listRepositories()).toEqual([]);
    });

    it("rejects a duplicate repo, also when only the case differs", async () => {
      const { profile } = await addBackend();
      const duplicate = {
        owner: "acme",
        name: "backend",
        label: "other",
        accountProfileId: profile.id,
      };
      await expect(service.addRepository(duplicate)).rejects.toThrow(ConflictError);
      await expect(
        service.addRepository({ ...duplicate, owner: "ACME", name: "Backend" }),
      ).rejects.toThrow(ConflictError);
      await expect(
        service.addRepository({ ...duplicate, name: "portal", label: "BACKEND" }),
      ).rejects.toThrow(ConflictError);
      expect(await service.listRepositories()).toHaveLength(1);
    });

    it("rejects an update that collides with another repo", async () => {
      const { profile, repository } = await addBackend();
      await service.addRepository({
        owner: "acme",
        name: "portal",
        label: "portal",
        accountProfileId: profile.id,
      });
      await expect(service.updateRepository(repository.id, { name: "Portal" })).rejects.toThrow(
        ConflictError,
      );
      await expect(service.updateRepository(repository.id, { label: "portal" })).rejects.toThrow(
        ConflictError,
      );
      // Re-casing its own identity is not a clash.
      expect(
        (await service.updateRepository(repository.id, { owner: "Acme" })).repository.owner,
      ).toBe("Acme");
    });
  });

  describe("find by label or owner/name", () => {
    it("finds a profile by label in any ASCII case, trimmed", async () => {
      const profile = await service.addAccountProfile(workProfile);
      expect(await service.findAccountProfile("work")).toEqual(profile);
      expect(await service.findAccountProfile(" WoRk ")).toEqual(profile);
      await expectNotFound(service.findAccountProfile("play"), "account profile", "play");
      expect(await rejectionOf(service.findAccountProfile("play"))).toMatchObject({
        message: 'No account profile labelled "play".',
      });
      await expectValidationError(service.findAccountProfile("  "), "label");
    });

    it("folds only ASCII letters, as NOCASE does, so non-ASCII labels match exactly", async () => {
      const upper = await service.addAccountProfile({ ...workProfile, label: "Über" });
      expect(await service.findAccountProfile("Über")).toEqual(upper);
      expect((await service.findAccountProfile("ÜBER")).id).toBe(upper.id);
      await expectNotFound(service.findAccountProfile("über"), "account profile", "über");

      // NOCASE treats "Über" and "über" as different labels, so the service lets both be added.
      const lower = await service.addAccountProfile({ ...personalProfile, label: "über" });
      expect(await service.findAccountProfile("über")).toEqual(lower);
      expect(await service.findAccountProfile("Über")).toEqual(upper);
      expect((await service.findAccountProfile("üBER")).id).toBe(lower.id);
      expect((await service.findAccountProfile("ÜBER")).id).toBe(upper.id);
      // Renaming onto the other spelling's exact label still clashes.
      await expect(service.updateAccountProfile(lower.id, { label: "ÜBER" })).rejects.toThrow(
        ConflictError,
      );
    });

    it("finds a repo by label or owner/name in any ASCII case", async () => {
      const { repository } = await addBackend({ label: "API" });
      expect(await service.findRepository("api")).toEqual(repository);
      expect(await service.findRepository("ACME/Backend")).toEqual(repository);
      expect(await service.findRepository(" acme/backend ")).toEqual(repository);
      await expectNotFound(service.findRepository("acme/portal"), "repository", "acme/portal");
      expect(await rejectionOf(service.findRepository("acme/portal"))).toMatchObject({
        message: 'No repository labelled or named "acme/portal".',
      });
      await expectValidationError(service.findRepository(""), "reference");
    });

    it("prefers an exact owner/name match over a label containing a slash", async () => {
      const { profile, repository: backend } = await addBackend();
      const labelled = await service.addRepository({
        owner: "acme",
        name: "portal",
        label: "ACME/backend",
        accountProfileId: profile.id,
      });
      const teamLabel = await service.addRepository({
        owner: "acme",
        name: "docs",
        label: "team/docs",
        accountProfileId: profile.id,
      });
      expect((await service.findRepository("acme/backend")).id).toBe(backend.id);
      expect((await service.findRepository("acme/portal")).id).toBe(labelled.id);
      // No repo is named team/docs, so the label matches.
      expect((await service.findRepository("Team/Docs")).id).toBe(teamLabel.id);
    });

    it("matches non-ASCII repo labels exactly", async () => {
      const { profile, repository } = await addBackend({ label: "Über" });
      expect((await service.findRepository("Über")).id).toBe(repository.id);
      await expectNotFound(service.findRepository("über"), "repository", "über");

      // NOCASE treats "Über" and "über" as different labels, so the service lets both be added.
      const lower = await service.addRepository({
        owner: "acme",
        name: "portal",
        label: "über",
        accountProfileId: profile.id,
      });
      expect((await service.findRepository("über")).id).toBe(lower.id);
      expect((await service.findRepository("Über")).id).toBe(repository.id);
      await expect(service.updateRepository(lower.id, { label: "ÜBER" })).rejects.toThrow(
        ConflictError,
      );
    });
  });

  describe("repository enabled state", () => {
    // Enabling isn't public yet, so the test flips it through a second connection.
    const enable = (id: string): void => {
      const database = openDatabase(dataDirectory);
      try {
        setRepositoryEnabled(database, id, true);
      } finally {
        database.close();
      }
    };

    const storedEnabled = (id: string): boolean | undefined => {
      const database = openDatabase(dataDirectory);
      try {
        return getRepository(database, id)?.enabled;
      } finally {
        database.close();
      }
    };

    it.each([
      ["owner", () => ({ owner: "globex" })],
      ["name", () => ({ name: "portal" })],
    ])("disables a repo whose %s changes", async (_field, changes) => {
      const { repository } = await addBackend();
      enable(repository.id);
      expect(storedEnabled(repository.id)).toBe(true);
      expect((await service.updateRepository(repository.id, changes())).repository.enabled).toBe(
        false,
      );
      expect(storedEnabled(repository.id)).toBe(false);
    });

    it("reports the feature links a rename wiped, and none for other edits", async () => {
      const { repository } = await addBackend();
      const database = openDatabase(dataDirectory);
      try {
        const at = new Date("2026-11-01T10:00:00.000Z");
        upsertTrackedBranches(
          database,
          repository.id,
          [{ name: "feature/login", headSha: "a".repeat(40), forkPoint: { action: "keep" } }],
          at,
        );
        const feature = createFeature(
          database,
          { source: "manual", title: "Login", kind: "feature" },
          at,
        );
        setManualMember(
          database,
          {
            repositoryId: repository.id,
            branchName: "feature/login",
            featureId: feature.id,
            role: "main",
          },
          at,
        );
      } finally {
        database.close();
      }

      const relabelled = await service.updateRepository(repository.id, { label: "api" });
      const renamed = await service.updateRepository(repository.id, { name: "backend-v2" });

      expect(relabelled).not.toHaveProperty("wipedFeatureLinks");
      expect(renamed).toMatchObject({
        repository: { name: "backend-v2" },
        wipedFeatureLinks: { members: 1, manualMembers: 1, unlinks: 0, dismissedSuggestions: 0 },
      });
      expect(renamed.repository).not.toHaveProperty("wipedFeatureLinks");
    });

    it("disables a repo whose account profile changes", async () => {
      const { repository } = await addBackend();
      const personal = await service.addAccountProfile(personalProfile);
      enable(repository.id);
      const { repository: updated } = await service.updateRepository(repository.id, {
        accountProfileId: personal.id,
      });
      expect(updated.enabled).toBe(false);
    });

    it("keeps a repo enabled when only label, remote URL or order change", async () => {
      const { repository } = await addBackend();
      enable(repository.id);
      const { repository: updated } = await service.updateRepository(repository.id, {
        label: "api",
        remoteUrl: "git@github-work:acme/backend.git",
        order: 2,
      });
      expect(updated).toMatchObject({ label: "api", order: 2, enabled: true });
    });
  });

  describe("environment names", () => {
    it("rejects a case-only rename through updateEnvironments and keeps the data", async () => {
      const { repository } = await addBackend();
      const error = await rejectionOf(
        service.updateEnvironments([{ name: "Dev" }, { name: "uat" }, { name: "master" }]),
      );
      expect(error).toBeInstanceOf(SettingsValidationError);
      expect((error as SettingsValidationError).field).toBe("environments.0.name");
      expect((error as Error).message).toContain("renameEnvironment");
      expect((await service.listEnvironments()).map(({ name }) => name)).toEqual([
        "dev",
        "uat",
        "master",
      ]);
      const [stored] = await service.listRepositories();
      expect(stored?.id).toBe(repository.id);
      expect(stored?.environments.map((entry) => entry.environment)).toEqual([
        "dev",
        "uat",
        "master",
      ]);
    });

    it("renames an environment and the repo mapping follows", async () => {
      const { repository } = await addBackend();
      await service.setRepositoryEnvironments(repository.id, [
        { environment: "uat", branch: "release/uat" },
        { environment: "master", branch: "main" },
      ]);
      const renamed = await service.renameEnvironment("uat", "staging");
      expect(renamed.map(({ name }) => name)).toEqual(["dev", "staging", "master"]);
      const [stored] = await service.listRepositories();
      expect(stored?.environments).toEqual([
        { environment: "staging", branch: "release/uat" },
        { environment: "master", branch: "main" },
      ]);
    });

    it("allows a case-only rename of the same environment", async () => {
      const { repository } = await addBackend();
      const renamed = await service.renameEnvironment("dev", "Dev");
      expect(renamed.map(({ name }) => name)).toEqual(["Dev", "uat", "master"]);
      const stored = (await service.listRepositories()).find(({ id }) => id === repository.id);
      expect(stored?.environments[0]).toEqual({ environment: "Dev", branch: "dev" });
    });

    it("rejects renaming an unknown environment", async () => {
      await expectNotFound(service.renameEnvironment("staging", "qa"), "environment", "staging");
      // Exact match only: "DEV" is not the stored "dev".
      await expectNotFound(service.renameEnvironment("DEV", "qa"), "environment", "DEV");
    });

    it("rejects a name another environment already uses, in any case", async () => {
      await expect(service.renameEnvironment("dev", "uat")).rejects.toThrow(ConflictError);
      await expect(service.renameEnvironment("dev", "UAT")).rejects.toThrow(ConflictError);
      expect((await service.listEnvironments()).map(({ name }) => name)).toEqual([
        "dev",
        "uat",
        "master",
      ]);
    });

    it("rejects an invalid new name", async () => {
      await expectValidationError(service.renameEnvironment("dev", "qa env"), "to");
      await expectValidationError(service.renameEnvironment("dev", ""), "to");
      await expectValidationError(service.renameEnvironment("dev", "-qa"), "to");
    });
  });

  describe("after close", () => {
    it("rejects every call with ServiceClosedError, and close() can run twice", async () => {
      service.close();
      service.close();
      const calls: Array<() => Promise<unknown>> = [
        () => service.getSettings(),
        () => service.updateSettings({ staleAfterDays: 5 }),
        () => service.listAccountProfiles(),
        () => service.addAccountProfile(workProfile),
        () => service.updateAccountProfile("id", { label: "x" }),
        () => service.removeAccountProfile("id"),
        () => service.listRepositories(),
        () =>
          service.addRepository({
            owner: "acme",
            name: "backend",
            label: "backend",
            accountProfileId: "id",
          }),
        () => service.updateRepository("id", { label: "x" }),
        () => service.setRepositoryEnvironments("id", []),
        () => service.removeRepository("id"),
        () => service.listEnvironments(),
        () => service.updateEnvironments([{ name: "dev" }]),
        () => service.renameEnvironment("dev", "qa"),
      ];
      await Promise.all(calls.map((call) => expect(call()).rejects.toThrow(ServiceClosedError)));
    });
  });

  describe("scenario 6: upgrade and reopen", () => {
    it("keeps the data when the store is closed and opened again", async () => {
      const { profile, repository } = await addBackend();
      await service.updateSettings({ syncIntervalMinutes: 10 });
      service.close();

      service = await TrackerService.open({
        platform: process.platform,
        dataDirectory,
      });
      expect(await service.listAccountProfiles()).toEqual([profile]);
      expect(await service.listRepositories()).toEqual([repository]);
      expect((await service.getSettings()).syncIntervalMinutes).toBe(10);
    });

    const recordMigration = (version: number, name: string): void => {
      const database = openDatabase(dataDirectory);
      database
        .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
        .run(version, name, new Date().toISOString());
      database.close();
    };

    it("refuses a store written by a newer version", async () => {
      service.close();
      recordMigration(99, "from-the-future");

      await expect(
        TrackerService.open({
          platform: process.platform,
          dataDirectory,
        }),
      ).rejects.toThrow(DatabaseTooNewError);
    });

    it("closes the database when migrating fails", async () => {
      service.close();
      // Version 0 is no migration this code knows, so runMigrations refuses the history.
      recordMigration(0, "foreign");
      const close = vi.spyOn(DatabaseSync.prototype, "close");
      try {
        await expect(
          TrackerService.open({
            platform: process.platform,
            dataDirectory,
          }),
        ).rejects.toThrow(MigrationHistoryError);
        expect(close).toHaveBeenCalledTimes(1);
        const [closed] = close.mock.contexts as DatabaseSync[];
        expect(closed?.isOpen).toBe(false);
      } finally {
        close.mockRestore();
      }
      // The file is still usable: no connection or transaction was left behind.
      const database = openDatabase(dataDirectory);
      database.exec("BEGIN EXCLUSIVE");
      database.exec("ROLLBACK");
      database.close();
    });
  });

  it("rejects, not throws, when the default data directory cannot be resolved", async () => {
    homedir.mockImplementationOnce(() => {
      throw new Error("no home directory");
    });

    let opening: Promise<TrackerService> | undefined;
    expect(() => {
      opening = TrackerService.open({ platform: process.platform });
    }).not.toThrow();
    await expect(opening).rejects.toThrow("no home directory");
  });

  describe("open without creating", () => {
    it("rejects with StoreNotFoundError and creates nothing when the store is missing", async () => {
      const missing = join(dataDirectory, "absent", "pr-tracker");

      const opening = TrackerService.open({
        platform: process.platform,
        dataDirectory: missing,
        createIfMissing: false,
      });

      await expect(opening).rejects.toThrow(StoreNotFoundError);
      await expect(opening).rejects.toMatchObject({
        path: join(missing, TRACKER_DATABASE_FILE),
      });
      expect(existsSync(join(dataDirectory, "absent"))).toBe(false);
    });

    it("rejects when the directory exists but tracker.db does not, and leaves it empty", async () => {
      const empty = await mkdtemp(join(dataDirectory, "empty-"));

      await expect(
        TrackerService.open({
          platform: process.platform,
          dataDirectory: empty,
          createIfMissing: false,
        }),
      ).rejects.toThrow(StoreNotFoundError);
      expect(readdirSync(empty)).toEqual([]);
    });

    it("opens an existing store with its data", async () => {
      const { profile } = await addBackend();
      service.close();

      service = await TrackerService.open({
        platform: process.platform,
        dataDirectory,
        createIfMissing: false,
      });
      expect(await service.listAccountProfiles()).toEqual([profile]);
    });

    it("still runs migrations on an existing, unmigrated store", async () => {
      const bare = await mkdtemp(join(dataDirectory, "bare-"));
      writeFileSync(join(bare, TRACKER_DATABASE_FILE), "");

      const opened = await TrackerService.open({
        platform: process.platform,
        dataDirectory: bare,
        createIfMissing: false,
      });
      try {
        expect((await opened.listEnvironments()).map(({ name }) => name)).toEqual([
          "dev",
          "uat",
          "master",
        ]);
      } finally {
        opened.close();
      }
    });
  });

  describe("settings", () => {
    it("updates only the given keys", async () => {
      const updated = await service.updateSettings({
        branchExclusions: ["dependabot/*"],
        agentWriteApproval: "self",
      });
      expect(updated).toEqual({
        ...defaultSettings,
        branchExclusions: ["dependabot/*"],
        agentWriteApproval: "self",
      });
      expect(await service.getSettings()).toEqual(updated);
    });

    it("falls back to the default for a stored value that is no longer valid", async () => {
      await service.updateSettings({ staleAfterDays: 14 });
      service.close();
      const database = openDatabase(dataDirectory);
      const upsert = database.prepare(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      );
      upsert.run("syncIntervalMinutes", "0");
      upsert.run("agentWriteApproval", '"maybe"');
      upsert.run("branchExclusions", '"not-a-list"');
      upsert.run("patchIdOverlapThreshold", '"80%"');
      upsert.run("kindBranchPrefixes", '{"feature":["x/"],"bug":["x/"],"hotfix":[]}');
      database.close();

      service = await TrackerService.open({
        platform: process.platform,
        dataDirectory,
      });
      expect(await service.getSettings()).toEqual({ ...defaultSettings, staleAfterDays: 14 });
    });
  });

  describe("scenario 7: bad input", () => {
    const repositoryWith = async (overrides: Record<string, unknown>) => {
      const profile = await service.addAccountProfile(workProfile);
      return service.addRepository({
        owner: "acme",
        name: "backend",
        label: "backend",
        accountProfileId: profile.id,
        ...overrides,
      });
    };

    it.each([
      ["a leading hyphen", "owner", "-acme"],
      ["a space", "owner", "ac me"],
      ["a dot", "owner", "ac.me"],
      ["a slash", "owner", "ac/me"],
      ["40 characters", "owner", "a".repeat(40)],
      ["an empty value", "owner", ""],
      ["a space", "name", "my repo"],
      ["a slash", "name", "a/b"],
      ['"."', "name", "."],
      ['".."', "name", ".."],
      ["101 characters", "name", "a".repeat(101)],
      ["an empty label", "label", ""],
      ["a blank label", "label", "   "],
      ["a 51-character label", "label", "x".repeat(51)],
      ["a remote URL with a space", "remoteUrl", "git@host: acme/backend"],
      ["an https remote URL", "remoteUrl", "https://github.com/acme/backend.git"],
      ["a file:// remote URL", "remoteUrl", "file:///srv/git/backend.git"],
      ["a local path remote URL", "remoteUrl", "/srv/git/backend.git"],
      ["a fractional order", "order", 1.5],
    ])("rejects a repo with %s in %s", async (_case, field, value) => {
      await expectValidationError(repositoryWith({ [field]: value }), field);
      expect(await service.listRepositories()).toEqual([]);
    });

    it.each([
      ["acme", "backend"],
      ["a-c-m-e", "back.end_v2"],
      ["a".repeat(39), "b".repeat(100)],
      ["A1", ".github"],
      ["jdoe_acme", "backend"],
      ["ab--cd", "backend"],
      ["trailing-", "backend"],
    ])("accepts owner %s and name %s", async (owner, name) => {
      expect((await repositoryWith({ owner, name })).name).toBe(name);
    });

    it("accepts a 50-character label", async () => {
      expect((await repositoryWith({ label: "x".repeat(50) })).label).toBe("x".repeat(50));
    });

    it.each([
      "",
      "feature branch",
      "tab\tname",
      "a..b",
      "a~b",
      "a^b",
      "a:b",
      "a?b",
      "a*b",
      "a[b",
      "a\\b",
      "-feature",
      "/feature",
      "feature/",
      "feature.lock",
      "feature.lock/x",
      "feature.",
      "a@{b",
      "a//b",
      ".hidden",
      "a/.hidden",
      "@",
    ])("rejects branch name %j", async (branch) => {
      await expectValidationError(
        repositoryWith({ environments: [{ environment: "dev", branch }] }),
        "environments.0.branch",
      );
    });

    it.each(["main", "feature/x-1", "release/2.0", "v1.2.3", "user@host", "ABC_def", "a.b/c-d"])(
      "accepts branch name %j",
      async (branch) => {
        const repository = await repositoryWith({ environments: [{ environment: "dev", branch }] });
        expect(repository.environments).toEqual([{ environment: "dev", branch }]);
      },
    );

    it.each([
      ["githubLogin", "-jane"],
      ["githubLogin", "jane doe"],
      ["githubLogin", "jane.doe"],
      ["githubLogin", "jane/doe"],
      ["githubLogin", "j".repeat(40)],
      ["githubLogin", ""],
      ["label", ""],
      ["label", "x".repeat(51)],
      ["commitEmail", "not-an-email"],
      ["commitEmail", "jane@"],
      ["commitName", ""],
      ["sshHost", "github work"],
      ["sshHost", ""],
      ["tokenSource", "password"],
    ])("rejects a profile with %s = %j", async (field, value) => {
      await expectValidationError(
        service.addAccountProfile({ ...workProfile, [field]: value }),
        field,
      );
    });

    it.each(["jdoe_acme", "ab--cd", "trailing-", "j".repeat(39)])(
      "accepts GitHub login %j",
      async (githubLogin) => {
        expect((await service.addAccountProfile({ ...workProfile, githubLogin })).githubLogin).toBe(
          githubLogin,
        );
      },
    );

    it("rejects an unknown key and names it", async () => {
      await expectValidationError(
        service.addAccountProfile({ ...workProfile, token: "secret" } as AccountProfileInput),
        "token",
      );
      await expectValidationError(
        service.updateSettings({ syncInterval: 5 } as Partial<AppSettings>),
        "syncInterval",
      );
    });

    it("rejects an invalid field in a profile update", async () => {
      const work = await service.addAccountProfile(workProfile);
      await expectValidationError(
        service.updateAccountProfile(work.id, { commitEmail: "nope" }),
        "commitEmail",
      );
    });

    it.each([
      ["syncIntervalMinutes", 0],
      ["syncIntervalMinutes", 1441],
      ["syncIntervalMinutes", 2.5],
      ["staleAfterDays", 0],
      ["doneAfterDays", 0],
      ["doneAfterDays", 1.5],
      ["firstSyncWindowDays", 0],
      ["firstSyncWindowDays", 3651],
      ["copyBranchPattern", "{branch}-copy"],
      ["copyBranchPattern", "{env}"],
      ["copyBranchPattern", "{branch} {env}"],
      ["copyBranchPattern", "{branch}..{env}"],
      ["copyBranchPattern", "{branch}--{env}.lock"],
      ["agentWriteApproval", "maybe"],
      ["branchExclusions", [""]],
      ["mcpEnabled", "yes"],
      ["mcpEnabled", 1],
      ["mcpOrganise", "yes"],
      ["mcpOrganise", null],
      ["startAtLogin", "yes"],
      ["keepRunningInTray", 0],
      ["firstRunDone", "no"],
      ["theme", "blue"],
      ["theme", null],
      ["mcpPort", 1023],
      ["mcpPort", 65_536],
      ["mcpPort", 4782.5],
      ["mcpPort", "47831"],
    ])("rejects setting %s = %j", async (field, value) => {
      const error = await rejectionOf(service.updateSettings({ [field]: value }));
      expect(error).toBeInstanceOf(SettingsValidationError);
      expect((error as SettingsValidationError).field).toMatch(new RegExp(`^${field}`, "u"));
      expect(await service.getSettings()).toEqual(defaultSettings);
    });

    it.each(["{branch}--{env}", "{env}/{branch}"])(
      "accepts copy-branch pattern %j",
      async (copyBranchPattern) => {
        expect((await service.updateSettings({ copyBranchPattern })).copyBranchPattern).toBe(
          copyBranchPattern,
        );
      },
    );

    it("accepts settings at the bounds", async () => {
      const settings = await service.updateSettings({
        syncIntervalMinutes: 1,
        staleAfterDays: 1,
        firstSyncWindowDays: 3650,
        copyBranchPattern: "{env}/{branch}",
      });
      expect(settings).toMatchObject({
        syncIntervalMinutes: 1,
        staleAfterDays: 1,
        firstSyncWindowDays: 3650,
      });
      expect(
        (await service.updateSettings({ syncIntervalMinutes: 1440 })).syncIntervalMinutes,
      ).toBe(1440);
    });

    it("turns MCP on and moves its port, within the port bounds", async () => {
      expect(await service.updateSettings({ mcpEnabled: true, mcpPort: 1024 })).toMatchObject({
        mcpEnabled: true,
        mcpPort: 1024,
      });
      expect((await service.updateSettings({ mcpPort: 65_535 })).mcpPort).toBe(65_535);
      expect(await service.getSettings()).toMatchObject({ mcpEnabled: true, mcpPort: 65_535 });
    });

    it("keeps organising over MCP off until it is turned on", async () => {
      expect((await service.getSettings()).mcpOrganise).toBe(false);
      expect((await service.updateSettings({ mcpOrganise: true })).mcpOrganise).toBe(true);
      expect((await service.getSettings()).mcpOrganise).toBe(true);
    });

    it.each([
      ["an empty list", [], "environments"],
      ["a space in a name", [{ name: "dev" }, { name: "qa env" }], "environments.1.name"],
      ["an empty name", [{ name: "" }], "environments.0.name"],
      ["a dot in a name", [{ name: "v1.0" }], "environments.0.name"],
      ["a leading hyphen", [{ name: "dev" }, { name: "-qa" }], "environments.1.name"],
      ["a duplicate name", [{ name: "dev" }, { name: "dev" }], "environments.1.name"],
      ["a case-variant duplicate", [{ name: "dev" }, { name: "Dev" }], "environments.1.name"],
    ])("rejects environments with %s", async (_case, list, field) => {
      await expectValidationError(service.updateEnvironments(list), field);
      expect(await service.listEnvironments()).toHaveLength(3);
    });

    it('accepts environment names with letters, digits, "-" and "_"', async () => {
      const list = [{ name: "dev" }, { name: "staging_2" }, { name: "prod-EU" }];
      expect(
        (await service.updateEnvironments(list)).map((environment) => environment.name),
      ).toEqual(["dev", "staging_2", "prod-EU"]);
    });

    it("rejects unknown ids with NotFoundError", async () => {
      const { repository } = await addBackend();
      await expectNotFound(
        service.updateAccountProfile("missing", { label: "x" }),
        "account profile",
        "missing",
      );
      await expectNotFound(service.removeAccountProfile("missing"), "account profile", "missing");
      await expectNotFound(
        service.updateRepository("missing", { label: "x" }),
        "repository",
        "missing",
      );
      await expectNotFound(
        service.setRepositoryEnvironments("missing", []),
        "repository",
        "missing",
      );
      await expectNotFound(service.removeRepository("missing"), "repository", "missing");
      await expectNotFound(
        service.addRepository({
          owner: "acme",
          name: "portal",
          label: "portal",
          accountProfileId: "no-such-profile",
        }),
        "account profile",
        "no-such-profile",
      );
      await expectNotFound(
        service.updateRepository(repository.id, { accountProfileId: "no-such-profile" }),
        "account profile",
        "no-such-profile",
      );
    });

    it("rejects an empty id as a validation error", async () => {
      await expectValidationError(service.removeRepository(""), "id");
    });
  });
});
