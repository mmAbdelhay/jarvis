// Jarvis: the service's `platform` reaches every request it builds for tracking, change identity,
// grouping and status, and through them every timed git run (process groups are POSIX only, so a
// timeout must stop a run the way the host OS allows). No PT counterpart.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Repository } from "@jarvis/core/tracker";

import { createFixtureRepo, startFakeHttpServer } from "./__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "./__fixtures__/index.js";
import { createFakeGitHubRepository } from "./__fixtures__/fake-github-repository.js";
import { workProfile } from "./__fixtures__/test-database.js";
import { createMemorySecretStore } from "./accounts/secret-store.js";
import { runGit } from "./git/run.js";
import { setRepositoryEnabled } from "./settings/repositories.js";
import { openDatabase } from "./store/database.js";
import { TrackerService } from "./tracker-service.js";

// The platform of each timed git run, and of each request the service builds, by the callee.
const seen = vi.hoisted(() => ({
  timedGit: [] as Array<NodeJS.Platform | undefined>,
  requests: new Map<string, Array<NodeJS.Platform | undefined>>(),
}));

const recordRequest = (callee: string, platform: NodeJS.Platform | undefined) => {
  seen.requests.set(callee, [...(seen.requests.get(callee) ?? []), platform]);
};

// Records the platform of each timed run; the real git still runs.
vi.mock("./git/run.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./git/run.js")>();
  const record = (options: { timeoutMilliseconds?: number; platform?: NodeJS.Platform } = {}) => {
    if (options.timeoutMilliseconds !== undefined) {
      seen.timedGit.push(options.platform);
    }
  };
  return {
    ...actual,
    runGit: (...args: Parameters<typeof actual.runGit>) => {
      record(args[1]);
      return actual.runGit(...args);
    },
    runGitPipeline: (...args: Parameters<typeof actual.runGitPipeline>) => {
      record(args[2]);
      return actual.runGitPipeline(...args);
    },
  };
});

vi.mock("./identity/branch-tracking.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./identity/branch-tracking.js")>();
  return {
    ...actual,
    trackRepositoryBranches: (request: Parameters<typeof actual.trackRepositoryBranches>[0]) => {
      recordRequest("trackRepositoryBranches", request.platform);
      return actual.trackRepositoryBranches(request);
    },
  };
});

vi.mock("./identity/change-set.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./identity/change-set.js")>();
  return {
    ...actual,
    computeChangeSet: (request: Parameters<typeof actual.computeChangeSet>[0]) => {
      recordRequest("computeChangeSet", request.platform);
      return actual.computeChangeSet(request);
    },
  };
});

vi.mock("./identity/presence.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./identity/presence.js")>();
  return {
    ...actual,
    findBranchPresence: (...args: Parameters<typeof actual.findBranchPresence>) => {
      recordRequest("findBranchPresence", args[0].platform);
      return actual.findBranchPresence(...args);
    },
  };
});

vi.mock("./grouping/run-grouping.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./grouping/run-grouping.js")>();
  return {
    ...actual,
    runGrouping: (request: Parameters<typeof actual.runGrouping>[0]) => {
      recordRequest("runGrouping", request.platform);
      return actual.runGrouping(request);
    },
  };
});

vi.mock("./status/run-status.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./status/run-status.js")>();
  return {
    ...actual,
    runStatus: (request: Parameters<typeof actual.runStatus>[0]) => {
      recordRequest("runStatus", request.platform);
      return actual.runStatus(request);
    },
  };
});

const TOKEN = "ghp_platformServiceToken1234567890";

describe("TrackerService platform", { timeout: 60_000 }, () => {
  let fixture: FixtureRepo;
  let workspace: string;
  let dataDirectory: string;
  let server: FakeHttpServer;
  let service: TrackerService;

  const remoteFor = ({ owner, name }: Pick<Repository, "owner" | "name">) =>
    join(workspace, "remotes", `${owner}-${name}.git`);

  beforeAll(async () => {
    fixture = await createFixtureRepo({ initialBranch: "dev" });
    await fixture.commit("R", { "R.txt": "R\n" });
    await fixture.git(["branch", "uat"]);
    await fixture.git(["branch", "master"]);
    await fixture.branch("feature/login");
    await fixture.commit("L1", { "L1.txt": "L1\n" });
    await fixture.checkout("dev");
    await fixture.merge("feature/login", "Merge feature/login");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-service-platform-"));
    dataDirectory = join(workspace, "data");
    await mkdir(join(workspace, "remotes"));
    server = await startFakeHttpServer();
    await createFakeGitHubRepository("acme", "backend", server);
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore: createMemorySecretStore(),
      githubBaseUrl: server.url,
      testing: { mirrorRemoteUrl: remoteFor },
    });
    seen.timedGit.length = 0;
    seen.requests.clear();
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      service?.close();
      await server?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("passes its platform to tracking, change sets, presence, grouping and status, and to every timed git run", async () => {
    const profileId = (await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" }))
      .id;
    await service.setProfileToken(profileId, TOKEN);
    const repository = await service.addRepository({
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profileId,
    });
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remoteFor(repository)]);
    const database = openDatabase(dataDirectory);
    try {
      setRepositoryEnabled(database, repository.id, true);
    } finally {
      database.close();
    }

    const run = await service.syncRepository(repository.id);
    expect(run.tracking.outcome).toBe("tracked");
    expect(run.grouping?.outcome).toBe("grouped");
    expect(run.status?.outcome).toBe("computed");
    const { presence } = await service.getChangeSetWithPresence(
      repository.id,
      "feature/login",
      "dev",
    );
    expect(presence.overall).toBe("all");

    // Status reads change sets and presence too, so each callee may run more than once.
    const platformsOf = (callee: string) => new Set(seen.requests.get(callee));
    for (const callee of [
      "trackRepositoryBranches",
      "runGrouping",
      "runStatus",
      "computeChangeSet",
      "findBranchPresence",
    ]) {
      expect(platformsOf(callee), callee).toEqual(new Set([process.platform]));
    }
    expect(seen.timedGit.length).toBeGreaterThan(0);
    expect(new Set(seen.timedGit)).toEqual(new Set([process.platform]));
  });
});
