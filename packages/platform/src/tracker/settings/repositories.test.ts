import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PullRequest, RepositoryInput, RepositoryUpdate } from "@jarvis/core/tracker";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import { getHttpCacheEntry, setHttpCacheEntry } from "./http-cache.js";
import { getPullRequest, upsertPullRequest } from "./pull-requests.js";
import {
  deleteRepository,
  getRepository,
  insertRepository,
  listRepositories,
  replaceRepositoryEnvironments,
  setRepositoryEnabled,
  updateRepository,
} from "./repositories.js";
import {
  getRepositorySyncStatus,
  recordSyncFailure,
  recordSyncSuccess,
} from "./repository-sync.js";
import { defaultWorkspaceId, insertWorkspace } from "./workspaces.js";

describe("repositories store", () => {
  let store: TestDatabase;
  let backend: RepositoryInput;

  beforeEach(async () => {
    store = await createTestDatabase();
    const profile = insertAccountProfile(store.database, workProfile);
    backend = { owner: "acme", name: "backend", label: "backend", accountProfileId: profile.id };
  });

  afterEach(async () => {
    await store.close();
  });

  const mappingRowCount = (repositoryId: string): number =>
    Number(
      store.database
        .prepare("SELECT count(*) AS total FROM repository_environments WHERE repository_id = ?")
        .get(repositoryId)?.total,
    );

  it("stores a new repo disabled with the default mapping", () => {
    const inserted = insertRepository(store.database, backend);

    expect(inserted).toEqual({
      id: inserted.id,
      workspaceId: defaultWorkspaceId(store.database),
      ...backend,
      enabled: false,
      environments: [
        { environment: "dev", branch: "dev" },
        { environment: "uat", branch: "uat" },
        { environment: "master", branch: "master" },
      ],
    });
    expect(getRepository(store.database, inserted.id)).toEqual(inserted);
    expect(listRepositories(store.database)).toEqual([inserted]);
  });

  it("stores a custom mapping, remote URL and order", () => {
    const inserted = insertRepository(store.database, {
      ...backend,
      remoteUrl: "git@github-work:acme/backend.git",
      order: 1,
      environments: [
        { environment: "master", branch: "main" },
        { environment: "dev", branch: "develop" },
      ],
    });

    expect(inserted.remoteUrl).toBe("git@github-work:acme/backend.git");
    expect(inserted.order).toBe(1);
    expect(inserted.environments).toEqual([
      { environment: "dev", branch: "develop" },
      { environment: "master", branch: "main" },
    ]);
  });

  it("rejects a duplicate owner/name and stores nothing for it", () => {
    insertRepository(store.database, backend);

    expect(() => insertRepository(store.database, { ...backend, label: "backend-2" })).toThrow(
      /UNIQUE constraint failed: repositories.owner, repositories.name/u,
    );
    expect(listRepositories(store.database)).toHaveLength(1);
  });

  it("rejects an owner/name that differs only in case", () => {
    insertRepository(store.database, { ...backend, owner: "Acme", name: "Backend" });

    expect(() => insertRepository(store.database, { ...backend, label: "backend-2" })).toThrow(
      /UNIQUE constraint failed: repositories.owner, repositories.name/u,
    );
    expect(listRepositories(store.database)).toHaveLength(1);
  });

  it("rejects a label that differs only in case", () => {
    insertRepository(store.database, backend);

    expect(() =>
      insertRepository(store.database, { ...backend, name: "portal", label: "Backend" }),
    ).toThrow(/UNIQUE constraint failed: repositories.label/u);
  });

  it("disables a repo when its account, owner or name changes", () => {
    const other = insertAccountProfile(store.database, { ...workProfile, label: "personal" });
    const inserted = insertRepository(store.database, backend);
    const changes = [{ accountProfileId: other.id }, { owner: "acme-labs" }, { name: "api" }];

    for (const change of changes) {
      setRepositoryEnabled(store.database, inserted.id, true);
      expect(updateRepository(store.database, inserted.id, change)?.repository.enabled).toBe(false);
      expect(getRepository(store.database, inserted.id)?.enabled).toBe(false);
    }
  });

  it("keeps a repo enabled when other fields or only the case of owner/name change", () => {
    const inserted = insertRepository(store.database, backend);
    setRepositoryEnabled(store.database, inserted.id, true);

    const updated = updateRepository(store.database, inserted.id, {
      label: "api",
      remoteUrl: "git@github-work:acme/backend.git",
      order: 1,
      owner: "Acme",
      name: "Backend",
      accountProfileId: backend.accountProfileId,
    });

    expect(updated?.repository.enabled).toBe(true);
    expect(getRepository(store.database, inserted.id)?.enabled).toBe(true);
  });

  describe("synced PR data on update", () => {
    const watermark = "2026-10-28T09:00:00Z";
    const failure = {
      at: new Date("2026-10-28T11:00:00.000Z"),
      kind: "account-problem",
      message: "denied",
    };

    const insertSynced = (input: RepositoryInput = backend): string => {
      const { id } = insertRepository(store.database, input);
      const pullRequest: PullRequest = {
        repositoryId: id,
        number: 1,
        title: "Add login",
        body: null,
        authorLogin: null,
        headRef: "feature/login",
        headSha: "abc123",
        headRepositoryFullName: null,
        baseRef: "dev",
        state: "open",
        draft: false,
        mergeableState: "unknown",
        checksState: "none",
        reviewState: "pending",
        mergeCommitSha: null,
        mergeMethodGuess: null,
        url: "https://github.com/acme/backend/pull/1",
        labels: [],
        links: [],
        createdAt: "2026-10-28T08:00:00Z",
        updatedAt: watermark,
        mergedAt: null,
        closedAt: null,
      };
      const at = new Date("2026-10-28T10:00:00.000Z");
      upsertPullRequest(store.database, pullRequest);
      setHttpCacheEntry(store.database, {
        repositoryId: id,
        resource: "pulls:all",
        etag: '"x"',
        at,
      });
      recordSyncSuccess(store.database, id, { at, watermark });
      return id;
    };

    const expectKept = (id: string): void => {
      expect(getPullRequest(store.database, id, 1)).toBeDefined();
      expect(getHttpCacheEntry(store.database, id, "pulls:all")).toBeDefined();
      expect(getRepositorySyncStatus(store.database, id)?.updatedAtWatermark).toBe(watermark);
    };

    it.each<[string, RepositoryUpdate]>([
      ["owner", { owner: "acme-labs" }],
      ["name", { name: "api" }],
      ["owner and name", { owner: "acme-labs", name: "api" }],
    ])("clears PRs, cache entries and the watermark when the %s changes", (_label, update) => {
      const id = insertSynced();

      updateRepository(store.database, id, update);

      expect(getPullRequest(store.database, id, 1)).toBeUndefined();
      expect(getHttpCacheEntry(store.database, id, "pulls:all")).toBeUndefined();
      expect(getRepositorySyncStatus(store.database, id)).not.toHaveProperty("updatedAtWatermark");
    });

    it("leaves other repos alone on a rename", () => {
      const id = insertSynced();
      const otherId = insertSynced({ ...backend, name: "portal", label: "portal" });

      updateRepository(store.database, id, { name: "api" });

      expectKept(otherId);
    });

    it.each<[string, RepositoryUpdate]>([
      ["the case of the owner and name", { owner: "ACME", name: "Backend" }],
      ["the label", { label: "api" }],
      ["the same owner and name", { owner: "acme", name: "backend" }],
    ])("keeps them when only %s is given", (_label, update) => {
      const id = insertSynced();

      updateRepository(store.database, id, update);

      expectKept(id);
    });

    it("keeps them when only the profile changes", () => {
      const other = insertAccountProfile(store.database, { ...workProfile, label: "personal" });
      const id = insertSynced();

      expect(
        updateRepository(store.database, id, { accountProfileId: other.id })?.repository.enabled,
      ).toBe(false);

      expectKept(id);
    });

    it("rolls the wipe and the error clear back when the update fails", () => {
      const id = insertSynced();
      recordSyncFailure(store.database, id, failure);
      insertRepository(store.database, { ...backend, name: "portal", label: "portal" });

      expect(() => updateRepository(store.database, id, { name: "portal" })).toThrow(
        /UNIQUE constraint failed/u,
      );

      expect(getRepository(store.database, id)?.name).toBe("backend");
      expectKept(id);
      expect(getRepositorySyncStatus(store.database, id)?.lastError?.message).toBe("denied");
    });

    it("clears the stored error on a rename, and only then", () => {
      const id = insertSynced();
      recordSyncFailure(store.database, id, failure);

      updateRepository(store.database, id, { owner: "ACME", name: "Backend", label: "api" });
      expect(getRepositorySyncStatus(store.database, id)?.lastError?.message).toBe("denied");

      updateRepository(store.database, id, { name: "api" });
      expect(getRepositorySyncStatus(store.database, id)).not.toHaveProperty("lastError");
    });
  });

  it("rejects an unknown account profile", () => {
    expect(() =>
      insertRepository(store.database, { ...backend, accountProfileId: "missing" }),
    ).toThrow(/FOREIGN KEY constraint failed/u);
    expect(listRepositories(store.database)).toEqual([]);
  });

  it("rejects a mapping to an unknown environment and rolls the insert back", () => {
    expect(() =>
      insertRepository(store.database, {
        ...backend,
        environments: [{ environment: "qa", branch: "qa" }],
      }),
    ).toThrow(/FOREIGN KEY constraint failed/u);
    expect(listRepositories(store.database)).toEqual([]);
  });

  it("stores a repo in a given workspace, mapping only that workspace's environments", () => {
    const mobile = insertWorkspace(store.database, "Mobile");
    store.database
      .prepare("INSERT INTO environments (workspace_id, name, position) VALUES (?, 'beta', 4)")
      .run(mobile.id);

    const inserted = insertRepository(store.database, { ...backend, workspaceId: mobile.id });

    expect(inserted.workspaceId).toBe(mobile.id);
    expect(inserted.environments.map(({ environment }) => environment)).toEqual([
      "dev",
      "uat",
      "master",
      "beta",
    ]);
    // beta exists only in Mobile, so the default workspace's repo can't map it.
    const other = insertRepository(store.database, {
      ...backend,
      name: "portal",
      label: "portal",
    });
    expect(() =>
      replaceRepositoryEnvironments(store.database, other.id, [
        { environment: "beta", branch: "beta" },
      ]),
    ).toThrow(/FOREIGN KEY constraint failed/u);
    expect(getRepository(store.database, other.id)?.environments).toEqual(other.environments);
  });

  it("replaces the mapping, including dropping uat", () => {
    const inserted = insertRepository(store.database, backend);

    const mapping = replaceRepositoryEnvironments(store.database, inserted.id, [
      { environment: "dev", branch: "develop" },
      { environment: "master", branch: "master" },
    ]);

    const expected = [
      { environment: "dev", branch: "develop" },
      { environment: "master", branch: "master" },
    ];
    expect(mapping).toEqual(expected);
    expect(getRepository(store.database, inserted.id)?.environments).toEqual(expected);
  });

  it("rejects an empty branch and keeps the old mapping", () => {
    const inserted = insertRepository(store.database, backend);

    expect(() =>
      replaceRepositoryEnvironments(store.database, inserted.id, [
        { environment: "dev", branch: "" },
      ]),
    ).toThrow(/CHECK constraint failed/u);
    expect(getRepository(store.database, inserted.id)?.environments).toEqual(inserted.environments);
  });

  it("returns undefined when replacing the mapping of an unknown repo", () => {
    expect(replaceRepositoryEnvironments(store.database, "missing", [])).toBeUndefined();
  });

  it("updates given fields and clears optional ones with null", () => {
    const inserted = insertRepository(store.database, {
      ...backend,
      remoteUrl: "git@github.com:acme/backend.git",
      order: 2,
    });

    const relabelled = updateRepository(store.database, inserted.id, { label: "api" });
    expect(relabelled).toEqual({ repository: { ...inserted, label: "api" } });

    const cleared = updateRepository(store.database, inserted.id, { remoteUrl: null, order: null });
    expect(cleared).toEqual({
      repository: {
        id: inserted.id,
        workspaceId: inserted.workspaceId,
        ...backend,
        label: "api",
        enabled: false,
        environments: inserted.environments,
      },
    });
    expect(updateRepository(store.database, "missing", { label: "x" })).toBeUndefined();
  });

  it("enables and disables a repo", () => {
    const inserted = insertRepository(store.database, backend);

    expect(setRepositoryEnabled(store.database, inserted.id, true)).toBe(true);
    expect(getRepository(store.database, inserted.id)?.enabled).toBe(true);
    expect(setRepositoryEnabled(store.database, inserted.id, false)).toBe(true);
    expect(getRepository(store.database, inserted.id)?.enabled).toBe(false);
    expect(setRepositoryEnabled(store.database, "missing", true)).toBe(false);
  });

  it("lists ordered repos first, then the rest by label", () => {
    const portal = insertRepository(store.database, {
      ...backend,
      name: "portal",
      label: "portal",
      order: 2,
    });
    const mobile = insertRepository(store.database, {
      ...backend,
      name: "mobile",
      label: "mobile",
    });
    const api = insertRepository(store.database, { ...backend, order: 1 });
    const admin = insertRepository(store.database, { ...backend, name: "admin", label: "admin" });

    expect(listRepositories(store.database).map((repository) => repository.id)).toEqual([
      api.id,
      portal.id,
      admin.id,
      mobile.id,
    ]);
  });

  it("deletes a repo along with its mapping rows", () => {
    const inserted = insertRepository(store.database, backend);
    expect(mappingRowCount(inserted.id)).toBe(3);

    expect(deleteRepository(store.database, inserted.id)).toBe(true);
    expect(getRepository(store.database, inserted.id)).toBeUndefined();
    expect(mappingRowCount(inserted.id)).toBe(0);
    expect(deleteRepository(store.database, inserted.id)).toBe(false);
  });
});
