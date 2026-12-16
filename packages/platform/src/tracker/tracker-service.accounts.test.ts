import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type FakeHttpServer,
  type FakeResponse,
  startFakeHttpServer,
} from "./__fixtures__/index.js";
import type { AccountProfileInput, Repository } from "@jarvis/core/tracker";

import { workProfile } from "./__fixtures__/test-database.js";

import type { RemoteOutcome } from "./accounts/access-check.js";
import { createMemorySecretStore, profileTokenKey } from "./accounts/secret-store.js";
import type { SecretStore } from "./accounts/secret-store.js";
import {
  ConflictError,
  NotFoundError,
  ServiceClosedError,
  SettingsValidationError,
  TokenUnavailableError,
} from "@jarvis/core/tracker";
import { CommandError } from "./process/run-command.js";
import type { CommandRunner } from "./process/run-command.js";
import { TrackerService } from "./tracker-service.js";

const WORK_TOKEN = "gho_workTokenFromGh1234567890";
const PERSONAL_TOKEN = "gho_personalTokenFromGh0987654321";
const PASTED_TOKEN = "ghp_pastedKeychainToken1122334455";
const ALL_TOKENS = [WORK_TOKEN, PERSONAL_TOKEN, PASTED_TOKEN];
const NOREPLY = "42+jane-work@users.noreply.github.com";

const keychainProfile: AccountProfileInput = {
  ...workProfile,
  label: "work-pasted",
  tokenSource: "keychain",
};

const banner = (login: string) =>
  `Hi ${login}! You've successfully authenticated, but GitHub does not provide shell access.\n`;

const repositoryBody = (push = true, fullName = "acme/backend"): FakeResponse => ({
  body: {
    full_name: fullName,
    private: true,
    default_branch: "master",
    permissions: { admin: false, push, pull: true },
  },
});

const rejectionOf = async (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error("Expected the call to reject");
    },
    (error: unknown) => error,
  );

/** Fails the test if any token shows up in `value` (an error, a stored result, a list). */
const expectNoToken = (value: unknown) => {
  const text =
    value instanceof Error ? `${value.message} ${value.stack ?? ""}` : JSON.stringify(value);
  for (const token of ALL_TOKENS) {
    expect(text).not.toContain(token);
  }
};

interface FakeCommands {
  runner: CommandRunner;
  calls: string[];
  /** gh tokens by login; a login without one answers "not logged in". */
  tokens: Record<string, string>;
  ssh: { stderr: string; exitCode: number };
  /** Makes `gh` look uninstalled. */
  ghMissing: boolean;
}

const fakeCommands = (): FakeCommands => {
  const fake: FakeCommands = {
    calls: [],
    tokens: { "jane-work": WORK_TOKEN, "jane-personal": PERSONAL_TOKEN },
    ssh: { stderr: banner("jane-work"), exitCode: 1 },
    ghMissing: false,
    runner: (command, args) => {
      fake.calls.push([command, ...args].join(" "));
      if (command === "gh") {
        if (fake.ghMissing) {
          return Promise.reject(new CommandError("gh", "not-found", "gh: command not found"));
        }
        if (args.join(" ") === "auth status --json hosts") {
          const hosts = {
            "github.com": [
              {
                login: "jane-personal",
                host: "github.com",
                active: true,
                scopes: "repo, read:org",
                state: "success",
              },
              {
                login: "jane-work",
                host: "github.com",
                active: false,
                scopes: "repo",
                state: "success",
              },
            ],
          };
          return Promise.resolve({ stdout: JSON.stringify({ hosts }), stderr: "", exitCode: 0 });
        }
        const [auth, verb, userFlag, login, hostFlag, host] = args;
        if (
          auth === "auth" &&
          verb === "token" &&
          userFlag === "--user" &&
          hostFlag === "--hostname" &&
          host === "github.com" &&
          login !== undefined
        ) {
          const token = fake.tokens[login];
          return Promise.resolve(
            token === undefined
              ? {
                  stdout: "",
                  stderr: `no oauth token found for github.com account ${login}\n`,
                  exitCode: 1,
                }
              : { stdout: `${token}\n`, stderr: "", exitCode: 0 },
          );
        }
      }
      if (command === "ssh") {
        return Promise.resolve({ stdout: "", ...fake.ssh });
      }
      return Promise.reject(new Error(`Unexpected command: ${command} ${args.join(" ")}`));
    },
  };
  return fake;
};

// Each test opens a real store (an fsync per commit) and some run real git: 5 s is too tight under load.
describe("TrackerService accounts and the account check", { timeout: 30_000 }, () => {
  let dataDirectory: string;
  let server: FakeHttpServer;
  let commands: FakeCommands;
  let secretStore: SecretStore;
  let remoteUrls: string[];
  let remoteOutcome: RemoteOutcome;
  /** Runs inside the fake ls-remote, i.e. while a check is in flight. */
  let duringCheck: (() => Promise<void>) | undefined;
  let service: TrackerService;

  // Jarvis: no CLI, so no store-less open (PT's `null`); the service always has a secret store.
  // The platform is the entry point's; one test passes another to see it reach every command.
  const open = (store: SecretStore = secretStore, platform: NodeJS.Platform = process.platform) =>
    TrackerService.open({
      platform,
      dataDirectory,
      secretStore: store,
      commandRunner: commands.runner,
      githubBaseUrl: server.url,
      baseEnvironment: { PATH: process.env.PATH ?? "" },
      testing: {
        listRemote: async (url) => {
          remoteUrls.push(url);
          await duringCheck?.();
          return remoteOutcome;
        },
      },
    });

  const addRepository = async (profile: AccountProfileInput = workProfile) => {
    const { id } = await service.addAccountProfile(profile);
    return service.addRepository({
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: id,
    });
  };

  const enabled = async (repository: Repository) =>
    (await service.listRepositories()).find(({ id }) => id === repository.id)?.enabled;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "tracker-accounts-"));
    server = await startFakeHttpServer();
    server.respond("GET", "/user", { body: { id: 42, login: "jane-work" } });
    server.respond("GET", "/repos/acme/backend", repositoryBody());
    commands = fakeCommands();
    secretStore = createMemorySecretStore();
    remoteUrls = [];
    remoteOutcome = { ok: true };
    duringCheck = undefined;
    service = await open();
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      service?.close();
      await server?.close();
    } finally {
      await rm(dataDirectory, { recursive: true, force: true });
    }
  });

  describe("listGhAccounts", () => {
    it("lists gh's github.com accounts without asking for a token", async () => {
      const accounts = await service.listGhAccounts();
      expect(accounts).toEqual([
        {
          login: "jane-personal",
          host: "github.com",
          active: true,
          scopes: ["repo", "read:org"],
          state: "success",
        },
        {
          login: "jane-work",
          host: "github.com",
          active: false,
          scopes: ["repo"],
          state: "success",
        },
      ]);
      expect(commands.calls).toEqual(["gh auth status --json hosts"]);
      expectNoToken(accounts);
    });

    it("rejects once the service is closed", async () => {
      service.close();
      expect(await rejectionOf(service.listGhAccounts())).toBeInstanceOf(ServiceClosedError);
      expect(commands.calls).toEqual([]);
    });
  });

  // Jarvis: the platform comes from the entry point, so every command the service runs gets it.
  it("passes its platform to every gh and ssh command it runs", async () => {
    const platforms: Array<[string, NodeJS.Platform | undefined]> = [];
    const { runner } = commands;
    commands.runner = (command, args, options) => {
      platforms.push([command, options?.platform]);
      return runner(command, args, options);
    };
    service.close();
    service = await open(secretStore, "win32");
    const repository = await addRepository();

    await service.listGhAccounts();
    expect((await service.checkRepositoryAccess(repository.id)).passed).toBe(true);

    expect(platforms.map(([command]) => command)).toEqual(["gh", "gh", "ssh"]);
    expect(platforms.every(([, platform]) => platform === "win32")).toBe(true);
  });

  describe("checkRepositoryAccess", () => {
    it("uses gh's token for the profile's login, never the active account, and never switches", async () => {
      const repository = await addRepository();

      const check = await service.checkRepositoryAccess(repository.id);

      expect(check.passed).toBe(true);
      expect(commands.calls).toContain("gh auth token --user jane-work --hostname github.com");
      expect(commands.calls.some((call) => call.includes("switch"))).toBe(false);
      expect(server.requests.length).toBeGreaterThan(0);
      for (const request of server.requests) {
        expect(request.headers.authorization).toBe(`Bearer ${WORK_TOKEN}`);
      }
    });

    it("passes, enables the repo, stores the result and adds the noreply identity once", async () => {
      const repository = await addRepository();
      expect(repository.enabled).toBe(false);
      expect(await service.getRepositoryAccessCheck(repository.id)).toBeUndefined();

      const check = await service.checkRepositoryAccess(repository.id);

      expect(check).toMatchObject({
        repositoryId: repository.id,
        passed: true,
        apiLogin: "jane-work",
        sshLogin: "jane-work",
        canPush: true,
        message: "API as jane-work ✓, SSH as jane-work ✓, push ✓",
      });
      expect(check).not.toHaveProperty("userId");
      expect(await enabled(repository)).toBe(true);
      expect(await service.getRepositoryAccessCheck(repository.id)).toEqual(check);
      expect(remoteUrls).toEqual(["git@github-work:acme/backend.git"]);
      expect(commands.calls.filter((call) => call.startsWith("ssh"))).toHaveLength(1);

      const [profile] = await service.listAccountProfiles();
      expect(profile?.myIdentities).toEqual(["jane-work", "jane@company.example", NOREPLY]);

      await service.checkRepositoryAccess(repository.id);
      const [again] = await service.listAccountProfiles();
      expect(again?.myIdentities).toEqual(["jane-work", "jane@company.example", NOREPLY]);
      expectNoToken(await service.getRepositoryAccessCheck(repository.id));
    });

    it("doesn't add the noreply identity again in another case", async () => {
      const repository = await addRepository({
        ...workProfile,
        myIdentities: [NOREPLY.toUpperCase()],
      });
      await service.checkRepositoryAccess(repository.id);
      const [profile] = await service.listAccountProfiles();
      expect(profile?.myIdentities).toEqual([NOREPLY.toUpperCase()]);
    });

    const failures: Array<[string, () => void, "api" | "ssh" | "remote", string]> = [
      [
        "the token is rejected (401)",
        () => {
          server.respond("GET", "/user", { status: 401, body: { message: "Bad credentials" } });
          server.respond("GET", "/repos/acme/backend", {
            status: 401,
            body: { message: "Bad credentials" },
          });
        },
        "api",
        "bad-credentials",
      ],
      [
        "the repo is invisible (404)",
        () => {
          server.respond("GET", "/repos/acme/backend", {
            status: 404,
            body: { message: "Not Found" },
          });
        },
        "api",
        "not-found",
      ],
      [
        "the token belongs to another login",
        () => {
          server.respond("GET", "/user", { body: { id: 7, login: "jane-personal" } });
        },
        "api",
        "login-mismatch",
      ],
      [
        "SSH answers as another login",
        () => {
          commands.ssh = { stderr: banner("jane-personal"), exitCode: 1 };
        },
        "ssh",
        "login-mismatch",
      ],
      [
        "the login has no push access",
        () => {
          server.respond("GET", "/repos/acme/backend", repositoryBody(false));
        },
        "api",
        "no-push",
      ],
      [
        "the SSH host key is unknown",
        () => {
          commands.ssh = { stderr: "Host key verification failed.\n", exitCode: 255 };
        },
        "ssh",
        "unknown-host-key",
      ],
      [
        "ls-remote fails",
        () => {
          remoteOutcome = { ok: false, message: "git ls-remote failed: denied" };
        },
        "remote",
        "ls-remote-failed",
      ],
      [
        "gh has no token for the login",
        () => {
          delete commands.tokens["jane-work"];
        },
        "api",
        "gh-not-logged-in",
      ],
      [
        "gh is not installed",
        () => {
          commands.ghMissing = true;
        },
        "api",
        "gh-not-installed",
      ],
    ];

    it.each(failures)(
      "fails and disables the repo when %s",
      async (_name, breakIt, part, reason) => {
        const repository = await addRepository();
        await service.checkRepositoryAccess(repository.id);
        expect(await enabled(repository)).toBe(true);
        breakIt();

        const check = await service.checkRepositoryAccess(repository.id);

        expect(check.passed).toBe(false);
        expect(check.parts[part]).toMatchObject({ passed: false, reason });
        expect(check.message).toContain(check.parts[part].message);
        expect(await enabled(repository)).toBe(false);
        expect(await service.getRepositoryAccessCheck(repository.id)).toEqual(check);
        expectNoToken(check);
      },
    );

    it("doesn't run SSH or ls-remote when there is no token", async () => {
      delete commands.tokens["jane-work"];
      const repository = await addRepository();

      const check = await service.checkRepositoryAccess(repository.id);

      expect(check.parts.ssh).toMatchObject({ passed: false, reason: "not-run" });
      expect(check.parts.remote).toMatchObject({ passed: false, reason: "not-run" });
      expect(check.message).toMatch(/^API: gh has no token for "jane-work"/u);
      expect(commands.calls.some((call) => call.startsWith("ssh"))).toBe(false);
      expect(remoteUrls).toEqual([]);
      expect(server.requests).toHaveLength(0);
    });

    it("re-enables the repo when a check passes after its profile changed", async () => {
      const repository = await addRepository();
      await service.checkRepositoryAccess(repository.id);
      const other = await service.addAccountProfile({
        ...workProfile,
        label: "work-2",
        sshHost: "github-work-2",
      });
      const moved = await service.updateRepository(repository.id, { accountProfileId: other.id });
      expect(moved.repository.enabled).toBe(false);

      const check = await service.checkRepositoryAccess(repository.id);

      expect(check.passed).toBe(true);
      expect(await enabled(repository)).toBe(true);
      expect(remoteUrls.at(-1)).toBe("git@github-work-2:acme/backend.git");
    });

    it("rejects unknown and empty repository ids", async () => {
      const notFound = await rejectionOf(service.checkRepositoryAccess("missing"));
      expect(notFound).toBeInstanceOf(NotFoundError);
      expect(notFound).toMatchObject({ entity: "repository", id: "missing" });
      const invalid = await rejectionOf(service.checkRepositoryAccess(""));
      expect(invalid).toBeInstanceOf(SettingsValidationError);
      expect(
        (await rejectionOf(service.getRepositoryAccessCheck("missing"))) as Error,
      ).toBeInstanceOf(NotFoundError);
    });

    describe("when something changes during the check", () => {
      const changes: Array<[string, (repository: Repository) => Promise<unknown>]> = [
        [
          "the repo owner",
          (repository) => service.updateRepository(repository.id, { owner: "other" }),
        ],
        [
          "the repo name",
          (repository) => service.updateRepository(repository.id, { name: "other" }),
        ],
        [
          "the repo remote URL",
          (repository) =>
            service.updateRepository(repository.id, {
              remoteUrl: "git@github.com:acme/backend.git",
            }),
        ],
        [
          "the repo's profile",
          async (repository) => {
            const other = await service.addAccountProfile({ ...workProfile, label: "other" });
            return service.updateRepository(repository.id, { accountProfileId: other.id });
          },
        ],
        [
          "the profile login",
          (repository) =>
            service.updateAccountProfile(repository.accountProfileId, {
              githubLogin: "jane-personal",
            }),
        ],
        [
          "the profile SSH host",
          (repository) =>
            service.updateAccountProfile(repository.accountProfileId, { sshHost: "github.com" }),
        ],
        [
          "the profile token source",
          (repository) =>
            service.updateAccountProfile(repository.accountProfileId, {
              tokenSource: "keychain",
            }),
        ],
        ["the repo is removed", (repository) => service.removeRepository(repository.id)],
      ];

      it.each(changes)(
        "records nothing and rejects with ConflictError: %s",
        async (_name, change) => {
          const repository = await addRepository();
          duringCheck = async () => {
            duringCheck = undefined;
            await change(repository);
          };

          const error = await rejectionOf(service.checkRepositoryAccess(repository.id));

          expect(error).toBeInstanceOf(ConflictError);
          expect((error as Error).message).toContain("changed during the check; run it again");
          if ((await service.listRepositories()).length > 0) {
            expect(await service.getRepositoryAccessCheck(repository.id)).toBeUndefined();
            expect(await enabled(repository)).toBe(false);
          }
          const profile = (await service.listAccountProfiles()).find(
            ({ id }) => id === repository.accountProfileId,
          );
          expect(profile?.myIdentities).not.toContain(NOREPLY);
        },
      );

      it("keeps the previous result when a later check goes stale", async () => {
        const repository = await addRepository();
        const first = await service.checkRepositoryAccess(repository.id);
        duringCheck = async () => {
          duringCheck = undefined;
          await service.updateAccountProfile(repository.accountProfileId, {
            sshHost: "github.com",
          });
        };

        expect(await rejectionOf(service.checkRepositoryAccess(repository.id))).toBeInstanceOf(
          ConflictError,
        );
        expect(await service.getRepositoryAccessCheck(repository.id)).toEqual(first);
      });

      it("rejects when the pasted token changes meanwhile", async () => {
        const repository = await addRepository(keychainProfile);
        await service.setProfileToken(repository.accountProfileId, PASTED_TOKEN);
        duringCheck = async () => {
          duringCheck = undefined;
          await service.setProfileToken(repository.accountProfileId, "ghp_anotherPastedToken99");
        };

        expect(await rejectionOf(service.checkRepositoryAccess(repository.id))).toBeInstanceOf(
          ConflictError,
        );
        expect(await service.getRepositoryAccessCheck(repository.id)).toBeUndefined();
      });

      it("still records when only the label changes", async () => {
        const repository = await addRepository();
        duringCheck = async () => {
          duringCheck = undefined;
          await service.updateRepository(repository.id, { label: "renamed" });
        };

        const check = await service.checkRepositoryAccess(repository.id);

        expect(check.passed).toBe(true);
        expect(await enabled(repository)).toBe(true);
      });

      it("rejects with ServiceClosedError when the service closes meanwhile", async () => {
        const repository = await addRepository();
        duringCheck = () => {
          service.close();
          return Promise.resolve();
        };

        expect(await rejectionOf(service.checkRepositoryAccess(repository.id))).toBeInstanceOf(
          ServiceClosedError,
        );
        const reopened = await open();
        try {
          expect(await reopened.getRepositoryAccessCheck(repository.id)).toBeUndefined();
        } finally {
          reopened.close();
        }
      });
    });
  });

  describe("disableRepository", () => {
    it("switches a checked repo off, keeps its stored check, and a passing check switches it on", async () => {
      const repository = await addRepository();
      const good = await service.checkRepositoryAccess(repository.id);
      expect(await enabled(repository)).toBe(true);

      const disabled = await service.disableRepository(repository.id);

      expect(disabled).toEqual({ ...repository, enabled: false });
      expect(await enabled(repository)).toBe(false);
      expect(await service.getRepositoryAccessCheck(repository.id)).toEqual(good);

      await service.checkRepositoryAccess(repository.id);
      expect(await enabled(repository)).toBe(true);
    });

    it("wins over a check in flight: the check rejects and records nothing", async () => {
      const repository = await addRepository();
      const good = await service.checkRepositoryAccess(repository.id);
      duringCheck = async () => {
        duringCheck = undefined;
        await service.disableRepository(repository.id);
      };

      const error = await rejectionOf(service.checkRepositoryAccess(repository.id));

      expect(error).toBeInstanceOf(ConflictError);
      expect((error as Error).message).toBe(
        "The repository was switched off while it was being checked; nothing was recorded.",
      );
      expect(await enabled(repository)).toBe(false);
      expect(await service.getRepositoryAccessCheck(repository.id)).toEqual(good);
    });

    it("doesn't spoil a check in flight when the repo was already off", async () => {
      const repository = await addRepository();
      duringCheck = async () => {
        duringCheck = undefined;
        await service.disableRepository(repository.id);
      };

      const check = await service.checkRepositoryAccess(repository.id);

      expect(check.passed).toBe(true);
      expect(await enabled(repository)).toBe(true);
    });

    it("returns an already disabled repo unchanged", async () => {
      const repository = await addRepository();
      expect(repository.enabled).toBe(false);

      expect(await service.disableRepository(repository.id)).toEqual(repository);
      expect(await service.disableRepository(repository.id)).toEqual(repository);
    });

    it("rejects unknown and empty repository ids", async () => {
      const notFound = await rejectionOf(service.disableRepository("missing"));
      expect(notFound).toBeInstanceOf(NotFoundError);
      expect(notFound).toMatchObject({ entity: "repository", id: "missing" });
      expect(await rejectionOf(service.disableRepository(""))).toMatchObject({ field: "id" });
    });

    it("rejects once the service is closed", async () => {
      const repository = await addRepository();
      service.close();

      expect(await rejectionOf(service.disableRepository(repository.id))).toBeInstanceOf(
        ServiceClosedError,
      );
    });
  });

  describe("pasted tokens", () => {
    it("stores, uses and clears a keychain token", async () => {
      const repository = await addRepository(keychainProfile);
      const profileId = repository.accountProfileId;

      await service.setProfileToken(profileId, `  ${PASTED_TOKEN}\n`);
      expect(await secretStore.get(profileTokenKey(profileId))).toBe(PASTED_TOKEN);

      const check = await service.checkRepositoryAccess(repository.id);
      expect(check.passed).toBe(true);
      for (const request of server.requests) {
        expect(request.headers.authorization).toBe(`Bearer ${PASTED_TOKEN}`);
      }
      expect(commands.calls.some((call) => call.startsWith("gh"))).toBe(false);

      await service.clearProfileToken(profileId);
      expect(await secretStore.get(profileTokenKey(profileId))).toBeUndefined();

      const after = await service.checkRepositoryAccess(repository.id);
      expect(after.parts.api).toMatchObject({ passed: false, reason: "token-unavailable" });
      expect(await enabled(repository)).toBe(false);
    });

    it("rejects a token for a gh profile", async () => {
      const { id } = await service.addAccountProfile(workProfile);
      const error = await rejectionOf(service.setProfileToken(id, PASTED_TOKEN));
      expect(error).toBeInstanceOf(SettingsValidationError);
      expect(error).toMatchObject({ field: "tokenSource" });
      expect((error as Error).message).toContain("gets its token from gh");
      expectNoToken(error);
      expect(await secretStore.get(profileTokenKey(id))).toBeUndefined();
    });

    it.each([
      ["empty", ""],
      ["blank", "   "],
      ["inner space", `${PASTED_TOKEN} ${PASTED_TOKEN}`],
      ["control character", `${PASTED_TOKEN}\u0007`],
      ["too long", PASTED_TOKEN.repeat(40)],
    ])("rejects an invalid token (%s) without echoing it", async (_kind, token) => {
      const { id } = await service.addAccountProfile(keychainProfile);
      const error = await rejectionOf(service.setProfileToken(id, token));
      expect(error).toBeInstanceOf(SettingsValidationError);
      expect(error).toMatchObject({ field: "token" });
      expectNoToken(error);
      expect(await secretStore.get(profileTokenKey(id))).toBeUndefined();
    });

    it("rejects a non-string token", async () => {
      const { id } = await service.addAccountProfile(keychainProfile);
      const error = await rejectionOf(service.setProfileToken(id, 42 as unknown as string));
      expect(error).toMatchObject({ field: "token" });
    });

    it("rejects unknown profiles", async () => {
      const errors = await Promise.all([
        rejectionOf(service.setProfileToken("missing", PASTED_TOKEN)),
        rejectionOf(service.clearProfileToken("missing")),
      ]);
      for (const error of errors) {
        expect(error).toBeInstanceOf(NotFoundError);
        expectNoToken(error);
      }
    });

    it("records a failed check, without the store error, when the secret store cannot be read", async () => {
      const repository = await addRepository(keychainProfile);
      await service.setProfileToken(repository.accountProfileId, PASTED_TOKEN);
      await service.checkRepositoryAccess(repository.id);
      expect(await enabled(repository)).toBe(true);
      secretStore.get = () => Promise.reject(new Error(`cannot decrypt ${PASTED_TOKEN}`));

      const check = await service.checkRepositoryAccess(repository.id);

      expect(check.passed).toBe(false);
      expect(check.parts.api).toMatchObject({ passed: false, reason: "token-unavailable" });
      expect(check.parts.api.message).toContain("couldn't be read");
      expect(await enabled(repository)).toBe(false);
      expect(await service.getRepositoryAccessCheck(repository.id)).toEqual(check);
      expectNoToken(check);
    });

    it("hasProfileToken answers whether a token is stored, never the token", async () => {
      const { id } = await service.addAccountProfile(keychainProfile);

      expect(await service.hasProfileToken(id)).toBe(false);
      await service.setProfileToken(id, PASTED_TOKEN);
      const stored = await service.hasProfileToken(id);
      expect(stored).toBe(true);
      expectNoToken(stored);
      await service.clearProfileToken(id);
      expect(await service.hasProfileToken(id)).toBe(false);
    });

    it("hasProfileToken sees a leftover token on a gh profile, so it can be cleared", async () => {
      const { id } = await service.addAccountProfile(workProfile);
      await secretStore.set(profileTokenKey(id), PASTED_TOKEN);

      expect(await service.hasProfileToken(id)).toBe(true);
    });

    it("hasProfileToken rejects unknown and empty profile ids", async () => {
      expect(await rejectionOf(service.hasProfileToken("missing"))).toBeInstanceOf(NotFoundError);
      expect(await rejectionOf(service.hasProfileToken(""))).toMatchObject({ field: "id" });
    });

    it("hasProfileToken drops an unreadable store error, which could quote the token", async () => {
      const { id } = await service.addAccountProfile(keychainProfile);
      secretStore.get = () => Promise.reject(new Error(`cannot decrypt ${PASTED_TOKEN}`));

      const error = await rejectionOf(service.hasProfileToken(id));

      expect(error).toBeInstanceOf(TokenUnavailableError);
      expect(error).toMatchObject({ reason: "unreadable", profileId: id });
      expectNoToken(error);
    });
  });

  describe("profile changes and enabled repos", () => {
    /** Two checked, enabled repos on two profiles; only the first one's profile is changed. */
    const twoEnabledRepositories = async (profile: AccountProfileInput = workProfile) => {
      const repository = await addRepository(profile);
      if (profile.tokenSource === "keychain") {
        await service.setProfileToken(repository.accountProfileId, PASTED_TOKEN);
      }
      server.respond("GET", "/repos/acme/frontend", repositoryBody(true, "acme/frontend"));
      const otherProfile = await service.addAccountProfile({
        ...workProfile,
        label: "work-2",
        sshHost: "github-work-2",
      });
      const other = await service.addRepository({
        owner: "acme",
        name: "frontend",
        label: "frontend",
        accountProfileId: otherProfile.id,
      });
      expect((await service.checkRepositoryAccess(repository.id)).passed).toBe(true);
      expect((await service.checkRepositoryAccess(other.id)).passed).toBe(true);
      expect(await enabled(repository)).toBe(true);
      expect(await enabled(other)).toBe(true);
      return { repository, other };
    };

    it.each([
      ["login", { githubLogin: "jane-personal" }],
      ["SSH host", { sshHost: "github.com" }],
      ["token source", { tokenSource: "keychain" as const }],
    ])("disables only its own repos when the %s changes", async (_field, changes) => {
      const { repository, other } = await twoEnabledRepositories();

      await service.updateAccountProfile(repository.accountProfileId, changes);

      expect(await enabled(repository)).toBe(false);
      expect(await enabled(other)).toBe(true);
    });

    it("keeps repos enabled for case-only login or host edits and for other fields", async () => {
      const { repository } = await twoEnabledRepositories();

      await service.updateAccountProfile(repository.accountProfileId, {
        githubLogin: "Jane-Work",
        sshHost: "GitHub-Work",
        label: "work-renamed",
        commitName: "Jane D.",
        commitEmail: "jane.d@company.example",
        myIdentities: ["jane-work"],
        tokenSource: "gh",
      });

      expect(await enabled(repository)).toBe(true);
    });

    it.each([
      ["set", (profileId: string) => service.setProfileToken(profileId, "ghp_anotherToken99")],
      ["cleared", (profileId: string) => service.clearProfileToken(profileId)],
    ])("disables a keychain profile's repos when its token is %s", async (_verb, change) => {
      const { repository, other } = await twoEnabledRepositories(keychainProfile);

      await change(repository.accountProfileId);

      expect(await enabled(repository)).toBe(false);
      expect(await enabled(other)).toBe(true);
    });

    it("keeps a gh profile's repos enabled when a leftover pasted token is cleared", async () => {
      const { repository } = await twoEnabledRepositories();

      await service.clearProfileToken(repository.accountProfileId);

      expect(await enabled(repository)).toBe(true);
    });

    it("deletes the pasted token when a profile switches from keychain to gh", async () => {
      const { id } = await service.addAccountProfile(keychainProfile);
      await service.setProfileToken(id, PASTED_TOKEN);

      const updated = await service.updateAccountProfile(id, { tokenSource: "gh" });

      expect(updated.tokenSource).toBe("gh");
      expect(await secretStore.get(profileTokenKey(id))).toBeUndefined();
    });

    it("still switches to gh when deleting the pasted token fails", async () => {
      const failing: SecretStore = {
        ...createMemorySecretStore(),
        delete: () => Promise.reject(new Error("keychain locked")),
      };
      service.close();
      service = await open(failing);
      const { id } = await service.addAccountProfile(keychainProfile);

      const updated = await service.updateAccountProfile(id, { tokenSource: "gh" });

      expect(updated.tokenSource).toBe("gh");
    });
  });

  describe("removeAccountProfile", () => {
    it("deletes the profile's stored token", async () => {
      const { id } = await service.addAccountProfile(keychainProfile);
      await service.setProfileToken(id, PASTED_TOKEN);

      await service.removeAccountProfile(id);

      expect(await secretStore.get(profileTokenKey(id))).toBeUndefined();
      expect(await service.listAccountProfiles()).toEqual([]);
    });

    it("removes the profile even when the secret store fails", async () => {
      const failing: SecretStore = {
        ...createMemorySecretStore(),
        delete: () => Promise.reject(new Error("keychain locked")),
      };
      service.close();
      service = await open(failing);
      const { id } = await service.addAccountProfile(workProfile);

      await service.removeAccountProfile(id);

      expect(await service.listAccountProfiles()).toEqual([]);
    });
  });
});
