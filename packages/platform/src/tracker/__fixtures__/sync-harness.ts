import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { Repository, RepositorySyncStatus } from "@jarvis/core/tracker";

import { createGitHubClient, type GitHubClient } from "../github/client.js";
import {
  syncRepositoryPullRequests,
  type RepositorySyncResult,
  type SyncRepositoryPullRequestsOptions,
} from "../github/sync.js";
import { createMirror, mirrorPath as buildMirrorPath } from "../mirror/mirror-git.js";
import { insertAccountProfile } from "../settings/account-profiles.js";
import { getHttpCacheEntry } from "../settings/http-cache.js";
import { getRepository, insertRepository, setRepositoryEnabled } from "../settings/repositories.js";
import { getRepositorySyncStatus } from "../settings/repository-sync.js";

import { createFakeGitHubRepository, type FakeGitHubRepository } from "./fake-github-repository.js";
import { createTestDatabase, type TestDatabase, workProfile } from "./test-database.js";

export const SYNC_TOKEN = "ghp_secretTokenValue1234567890";

/** Inside a 90-day window, it starts at 2026-04-01T12:00:00Z. */
export const SYNC_NOW = new Date("2026-06-30T12:00:00.000Z");

export interface SyncHarness {
  readonly database: DatabaseSync;
  readonly github: FakeGitHubRepository;
  readonly client: GitHubClient;
  readonly repositoryId: string;
  readonly mirrorPath: string;
  readonly workspace: string;
  /** Numbers passed to the fake head fetch, in order. */
  readonly fetchedHeads: number[];
  clock: Date;
  /** The repo as stored now. */
  repository(): Repository;
  status(): RepositorySyncStatus | undefined;
  etag(resource: string): string | undefined;
  sync(options?: Partial<SyncRepositoryPullRequestsOptions>): Promise<RepositorySyncResult>;
  close(): Promise<void>;
}

/** A migrated database, one enabled repo, a fake GitHub, an empty real mirror and a fake head fetch. */
export const createSyncHarness = async (): Promise<SyncHarness> => {
  const store: TestDatabase = await createTestDatabase();
  const github = await createFakeGitHubRepository();
  const workspace = await mkdtemp(join(tmpdir(), "tracker-sync-test-"));
  const profile = insertAccountProfile(store.database, workProfile);
  const { id: repositoryId } = insertRepository(store.database, {
    owner: "acme",
    name: "backend",
    label: "backend",
    accountProfileId: profile.id,
  });
  setRepositoryEnabled(store.database, repositoryId, true);
  const mirrorPath = buildMirrorPath(join(workspace, "mirrors"), repositoryId);
  await createMirror({
    path: mirrorPath,
    remoteUrl: join(workspace, "no-such-remote.git"),
    refFormat: "files",
    committerName: "Tracker Bot",
    committerEmail: "bot@tracker.test",
  });
  const client = createGitHubClient({ token: SYNC_TOKEN, baseUrl: github.server.url });
  const fetchedHeads: number[] = [];

  const harness: SyncHarness = {
    database: store.database,
    github,
    client,
    repositoryId,
    mirrorPath,
    workspace,
    fetchedHeads,
    clock: SYNC_NOW,
    repository: () => getRepository(store.database, repositoryId) as Repository,
    status: () => getRepositorySyncStatus(store.database, repositoryId),
    etag: (resource) => getHttpCacheEntry(store.database, repositoryId, resource)?.etag,
    sync: (options = {}) =>
      syncRepositoryPullRequests({
        database: store.database,
        repository: harness.repository(),
        getClient: () => client,
        mirrorPath,
        firstSyncWindowDays: 90,
        now: () => harness.clock,
        fetchPullRequestHead: (number) => {
          fetchedHeads.push(number);
          return Promise.resolve();
        },
        ...options,
      }),
    close: async () => {
      await github.close();
      await store.close();
      await rm(workspace, { recursive: true, force: true });
    },
  };
  return harness;
};
