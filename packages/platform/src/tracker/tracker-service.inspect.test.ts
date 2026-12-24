import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AccountProfileInput } from "@jarvis/core/tracker";

import { type FakeHttpServer, startFakeHttpServer } from "./__fixtures__/index.js";
import { workProfile } from "./__fixtures__/test-database.js";
import { createMemorySecretStore } from "./accounts/secret-store.js";
import { CommandError } from "./process/run-command.js";
import type { CommandRunner } from "./process/run-command.js";
import { TrackerService } from "./tracker-service.js";

const WORK_TOKEN = "gho_workTokenFromGh1234567890";
const PERSONAL_TOKEN = "gho_personalTokenFromGh0987654321";
const PASTED_TOKEN = "ghp_pastedKeychainToken1122334455";

const personalProfile: AccountProfileInput = {
  ...workProfile,
  label: "personal",
  githubLogin: "jane-personal",
  myIdentities: ["jane-personal"],
};
const keychainProfile: AccountProfileInput = {
  ...workProfile,
  label: "pasted",
  githubLogin: "jane-pasted",
  tokenSource: "keychain",
  myIdentities: ["jane-pasted"],
};

const tokens: Record<string, string> = {
  "jane-work": WORK_TOKEN,
  "jane-personal": PERSONAL_TOKEN,
};

const runner: CommandRunner = (command, args) => {
  const [auth, verb, , login] = args;
  if (command === "gh" && auth === "auth" && verb === "token" && login !== undefined) {
    const token = tokens[login];
    return Promise.resolve(
      token === undefined
        ? { stdout: "", stderr: "no token\n", exitCode: 1 }
        : { stdout: `${token}\n`, stderr: "", exitCode: 0 },
    );
  }
  return Promise.reject(new CommandError(command, "not-found", `${command}: not found`));
};

const names = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => ({ name: `branch-${String(from + index)}` }));

describe("TrackerService.inspectGitHubRepository", { timeout: 30_000 }, () => {
  let dataDirectory: string;
  let server: FakeHttpServer;
  let service: TrackerService;
  let ids: { work: string; personal: string; keychain: string };

  const tokenOf = (index: number) => server.requests[index]?.headers.authorization;
  const repoBody = { full_name: "acme/backend", private: true, default_branch: "main" };

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "tracker-inspect-"));
    server = await startFakeHttpServer();
    const secretStore = createMemorySecretStore();
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore,
      commandRunner: runner,
      githubBaseUrl: server.url,
      baseEnvironment: { PATH: process.env.PATH ?? "" },
    });
    ids = {
      work: (await service.addAccountProfile(workProfile)).id,
      personal: (await service.addAccountProfile(personalProfile)).id,
      keychain: (await service.addAccountProfile(keychainProfile)).id,
    };
    await service.setProfileToken(ids.keychain, PASTED_TOKEN);
  });

  afterEach(async () => {
    try {
      await service.close();
      await server.close();
    } finally {
      await rm(dataDirectory, { recursive: true, force: true });
    }
  });

  it("tries the owner-matching profile first", async () => {
    server.respond("GET", "/repos/Jane-Personal/tool", { body: repoBody });
    server.respond("GET", "/repos/Jane-Personal/tool/branches?per_page=100&page=1", {
      body: [{ name: "main" }, { name: "dev" }],
    });
    const facts = await service.inspectGitHubRepository({ owner: "Jane-Personal", name: "tool" });
    expect(facts).toEqual({
      profileId: ids.personal,
      defaultBranch: "main",
      branches: ["main", "dev"],
      truncated: false,
    });
    expect(tokenOf(0)).toBe(`Bearer ${PERSONAL_TOKEN}`);
  });

  it("falls back to the next profile on 404, gh profiles before keychain", async () => {
    let calls = 0;
    server.respond("GET", "/repos/acme/backend", () => {
      calls += 1;
      return calls < 3 ? { status: 404, body: { message: "Not Found" } } : { body: repoBody };
    });
    server.respond("GET", "/repos/acme/backend/branches?per_page=100&page=1", {
      body: [{ name: "main" }],
    });
    const facts = await service.inspectGitHubRepository({ owner: "acme", name: "backend" });
    expect(facts.profileId).toBe(ids.keychain);
    expect([tokenOf(0), tokenOf(1), tokenOf(2)]).toEqual([
      `Bearer ${PERSONAL_TOKEN}`,
      `Bearer ${WORK_TOKEN}`,
      `Bearer ${PASTED_TOKEN}`,
    ]);
  });

  it("returns an empty answer when no profile can read the repo", async () => {
    server.respond("GET", "/repos/acme/backend", { status: 403, body: { message: "no" } });
    expect(await service.inspectGitHubRepository({ owner: "acme", name: "backend" })).toEqual({
      profileId: null,
      defaultBranch: null,
      branches: [],
      truncated: false,
    });
  });

  it("tries only the given profiles, in that order", async () => {
    server.respond("GET", "/repos/acme/backend", { body: repoBody });
    server.respond("GET", "/repos/acme/backend/branches?per_page=100&page=1", { body: [] });
    const facts = await service.inspectGitHubRepository({
      owner: "acme",
      name: "backend",
      profileIds: [ids.personal, ids.work],
    });
    expect(facts.profileId).toBe(ids.personal);
    expect(tokenOf(0)).toBe(`Bearer ${PERSONAL_TOKEN}`);
  });

  it("caps 530 branches at 500 and says so", async () => {
    server.respond("GET", "/repos/acme/backend", { body: repoBody });
    for (let page = 1; page <= 6; page += 1) {
      server.respond("GET", `/repos/acme/backend/branches?per_page=100&page=${String(page)}`, {
        body: names(page === 6 ? 30 : 100, (page - 1) * 100),
      });
    }
    const facts = await service.inspectGitHubRepository({ owner: "acme", name: "backend" });
    expect(facts.branches).toHaveLength(500);
    expect(facts.truncated).toBe(true);
    expect(server.requests.some((request) => request.path.endsWith("page=6"))).toBe(false);
  });

  it("is not truncated when the last page is short", async () => {
    server.respond("GET", "/repos/acme/backend", { body: repoBody });
    server.respond("GET", "/repos/acme/backend/branches?per_page=100&page=1", { body: names(100) });
    server.respond("GET", "/repos/acme/backend/branches?per_page=100&page=2", {
      body: names(5, 100),
    });
    const facts = await service.inspectGitHubRepository({ owner: "acme", name: "backend" });
    expect(facts.branches).toHaveLength(105);
    expect(facts.truncated).toBe(false);
  });

  it("never puts a token in the result", async () => {
    server.respond("GET", "/repos/acme/backend", { body: repoBody });
    server.respond("GET", "/repos/acme/backend/branches?per_page=100&page=1", {
      body: [{ name: "main" }],
    });
    const text = JSON.stringify(
      await service.inspectGitHubRepository({ owner: "acme", name: "backend" }),
    );
    for (const token of [WORK_TOKEN, PERSONAL_TOKEN, PASTED_TOKEN]) {
      expect(text).not.toContain(token);
    }
  });

  it("moves to the next profile when the network fails", async () => {
    service.close();
    let calls = 0;
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore: createMemorySecretStore(),
      commandRunner: runner,
      githubBaseUrl: server.url,
      baseEnvironment: { PATH: process.env.PATH ?? "" },
      fetch: (input, init) => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new TypeError("fetch failed"))
          : globalThis.fetch(input, init);
      },
    });
    server.respond("GET", "/repos/acme/backend", { body: repoBody });
    server.respond("GET", "/repos/acme/backend/branches?per_page=100&page=1", {
      body: [{ name: "main" }],
    });
    const facts = await service.inspectGitHubRepository({ owner: "acme", name: "backend" });
    expect(facts.profileId).not.toBeNull();
    expect(calls).toBeGreaterThan(1);
  });

  it("keeps the profile and marks truncated when a later branch page fails", async () => {
    server.respond("GET", "/repos/acme/backend", { body: repoBody });
    server.respond("GET", "/repos/acme/backend/branches?per_page=100&page=1", { body: names(100) });
    server.respond("GET", "/repos/acme/backend/branches?per_page=100&page=2", {
      body: names(100, 100),
    });
    server.respond("GET", "/repos/acme/backend/branches?per_page=100&page=3", {
      status: 500,
      body: { message: "boom" },
    });
    const facts = await service.inspectGitHubRepository({ owner: "acme", name: "backend" });
    expect(facts.profileId).not.toBeNull();
    expect(facts.branches).toHaveLength(200);
    expect(facts.truncated).toBe(true);
  });

  it("surfaces a 500 on the repo instead of trying the next profile", async () => {
    server.respond("GET", "/repos/acme/backend", { status: 500, body: { message: "boom" } });
    await expect(
      service.inspectGitHubRepository({ owner: "acme", name: "backend" }),
    ).rejects.toThrow();
    expect(
      server.requests.filter((request) => request.path === "/repos/acme/backend"),
    ).toHaveLength(1);
  });

  it("encodes the owner and name so they can't reach another endpoint", async () => {
    await service.inspectGitHubRepository({ owner: "acme", name: "x/../user?y=1" });
    expect(server.requests.length).toBeGreaterThan(0);
    for (const request of server.requests) {
      expect(request.path).toContain("/repos/acme/x%2F..%2Fuser%3Fy%3D1");
    }
  });
});
