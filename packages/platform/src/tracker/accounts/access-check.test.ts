import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFixtureRepo,
  type FakeHttpServer,
  type FixtureRepo,
  startFakeHttpServer,
} from "../__fixtures__/index.js";
import type { AccessCheckParts } from "@jarvis/core/tracker";

import { runGit } from "../git/run.js";
import type { CommandRunner, RunCommandOptions } from "../process/run-command.js";

// Passes every call through to the real runGit; it only records the options for the platform test.
vi.mock("../git/run.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../git/run.js")>();
  return { ...actual, runGit: vi.fn(actual.runGit) };
});

import {
  type AccessCheckInput,
  decideAccess,
  listRemoteHeads,
  type RemoteOutcome,
  repositoryRemoteUrl,
  runAccessCheck,
} from "./access-check.js";

interface RecordedCall {
  command: string;
  args: readonly string[];
  options?: RunCommandOptions | undefined;
}

const passingInput: AccessCheckInput = {
  profileLogin: "jane-work",
  sshHost: "github-work",
  owner: "acme",
  name: "backend",
  user: { ok: true, login: "jane-work", id: 42 },
  repository: { ok: true, fullName: "acme/backend", canPush: true },
  ssh: { ok: true, login: "jane-work" },
  remote: { ok: true },
};

const apiError = (
  kind:
    | "bad-credentials"
    | "not-found"
    | "forbidden"
    | "rate-limited"
    | "network"
    | "server-error"
    | "unexpected-response",
  extra: object = {},
) => ({
  ok: false as const,
  error: { kind, message: `GET /x: ${kind}.`, ...extra },
});

describe("decideAccess", () => {
  it("passes when every part agrees with the profile", () => {
    expect(decideAccess(passingInput)).toEqual({
      passed: true,
      parts: {
        api: { passed: true, message: "API as jane-work ✓, push ✓" },
        ssh: { passed: true, message: "SSH as jane-work ✓" },
        remote: { passed: true, message: "git ls-remote ✓" },
      },
      apiLogin: "jane-work",
      sshLogin: "jane-work",
      userId: 42,
      canPush: true,
      message: "API as jane-work ✓, SSH as jane-work ✓, push ✓",
    });
  });

  it("treats logins and repo names that differ only in case as equal", () => {
    const result = decideAccess({
      ...passingInput,
      user: { ok: true, login: "Jane-Work", id: 42 },
      repository: { ok: true, fullName: "Acme/Backend", canPush: true },
      ssh: { ok: true, login: "JANE-WORK" },
    });
    expect(result.passed).toBe(true);
  });

  const failures: Array<
    [string, Partial<AccessCheckInput>, keyof AccessCheckParts, string, RegExp]
  > = [
    [
      "API login is another account",
      { user: { ok: true, login: "jane-personal", id: 7 } },
      "api",
      "login-mismatch",
      /belongs to jane-personal, not jane-work/u,
    ],
    [
      "SSH login is another account",
      { ssh: { ok: true, login: "jane-personal" } },
      "ssh",
      "login-mismatch",
      /the SSH host alias uses another account's key/u,
    ],
    [
      "no push access",
      { repository: { ok: true, fullName: "acme/backend", canPush: false } },
      "api",
      "no-push",
      /no push access/u,
    ],
    [
      "repo was renamed",
      { repository: { ok: true, fullName: "acme/backend-api", canPush: true } },
      "api",
      "renamed",
      /renamed to acme\/backend-api — update the repo's owner\/name/u,
    ],
    [
      "bad token",
      { user: apiError("bad-credentials"), repository: apiError("bad-credentials") },
      "api",
      "bad-credentials",
      /401/u,
    ],
    [
      "repo invisible",
      { repository: apiError("not-found") },
      "api",
      "not-found",
      /acme\/backend for jane-work \(404\)/u,
    ],
    [
      "SSO not authorized",
      { repository: apiError("forbidden", { ssoRequired: true }) },
      "api",
      "sso-required",
      /single sign-on/u,
    ],
    ["plain 403", { repository: apiError("forbidden") }, "api", "forbidden", /403/u],
    ["rate limited", { user: apiError("rate-limited") }, "api", "rate-limited", /rate limit/u],
    ["network down", { user: apiError("network") }, "api", "network", /Could not reach GitHub/u],
    [
      "network timeout",
      { user: apiError("network", { timedOut: true }) },
      "api",
      "network",
      /did not answer in time/u,
    ],
    [
      "server error",
      { repository: apiError("server-error") },
      "api",
      "server-error",
      /server error/u,
    ],
    [
      "odd response",
      { user: apiError("unexpected-response") },
      "api",
      "unexpected-response",
      /unexpectedly/u,
    ],
    [
      "unknown host key",
      {
        ssh: {
          ok: false,
          reason: "unknown-host-key",
          message: "Connect once with `ssh -T git@github-work`.",
        },
      },
      "ssh",
      "unknown-host-key",
      /ssh -T git@github-work/u,
    ],
    [
      "SSH unreachable",
      { ssh: { ok: false, reason: "unreachable", message: "SSH could not connect." } },
      "ssh",
      "unreachable",
      /could not connect/u,
    ],
    [
      "ls-remote fails",
      { remote: { ok: false, message: "git ls-remote x failed: denied" } },
      "remote",
      "ls-remote-failed",
      /denied/u,
    ],
  ];

  it.each(failures)("fails when %s", (_name, change, part, reason, message) => {
    const result = decideAccess({ ...passingInput, ...change });
    expect(result.passed).toBe(false);
    expect(result.parts[part]).toMatchObject({ passed: false, reason });
    expect(result.parts[part].message).toMatch(message);
    expect(result.message).toMatch(message);
    for (const other of (["api", "ssh", "remote"] as const).filter((name) => name !== part)) {
      expect(result.parts[other].passed).toBe(true);
    }
  });

  it("reports the logins it saw even when the check fails", () => {
    const result = decideAccess({
      ...passingInput,
      user: { ok: true, login: "jane-personal", id: 7 },
      ssh: { ok: true, login: "jane-personal" },
      repository: apiError("not-found"),
    });
    expect(result).toMatchObject({
      passed: false,
      apiLogin: "jane-personal",
      sshLogin: "jane-personal",
      userId: 7,
    });
    expect(result).not.toHaveProperty("canPush");
    expect(result.message).toMatch(/^API: .* SSH: /u);
  });

  it("leaves out push access seen through another account", () => {
    const result = decideAccess({
      ...passingInput,
      user: { ok: true, login: "jane-personal", id: 7 },
      repository: { ok: true, fullName: "acme/backend", canPush: true },
    });
    expect(result.passed).toBe(false);
    expect(result).not.toHaveProperty("canPush");
  });

  it("fails the remote part with its own reason for an unsupported remote", () => {
    const result = decideAccess({
      ...passingInput,
      remote: { ok: false, reason: "unsupported-remote", message: "only SSH remotes" },
    });
    expect(result.parts.remote).toMatchObject({ passed: false, reason: "unsupported-remote" });
  });

  it("leaves out what it could not see", () => {
    const result = decideAccess({
      ...passingInput,
      user: apiError("network"),
      repository: apiError("network"),
      ssh: { ok: false, reason: "timeout", message: "SSH timed out." },
      remote: { ok: false, message: "ls-remote timed out." },
    });
    expect(result.passed).toBe(false);
    expect(result).not.toHaveProperty("apiLogin");
    expect(result).not.toHaveProperty("sshLogin");
    expect(result).not.toHaveProperty("userId");
    expect(result).not.toHaveProperty("canPush");
  });
});

describe("repositoryRemoteUrl", () => {
  it("uses the profile SSH host unless the repo overrides the URL", () => {
    expect(
      repositoryRemoteUrl({ sshHost: "github-work" }, { owner: "acme", name: "backend" }),
    ).toBe("git@github-work:acme/backend.git");
    expect(
      repositoryRemoteUrl(
        { sshHost: "github-work" },
        { owner: "acme", name: "backend", remoteUrl: "git@other:acme/backend.git" },
      ),
    ).toBe("git@other:acme/backend.git");
  });
});

describe("listRemoteHeads", () => {
  let source: FixtureRepo;
  let bareRoot: string;
  let bareRepository: string;

  beforeAll(async () => {
    source = await createFixtureRepo();
    await source.commit("initial", { "README.md": "hello\n" });
    bareRoot = await mkdtemp(join(tmpdir(), "tracker-bare-"));
    bareRepository = join(bareRoot, "backend.git");
    await runGit(["clone", "--quiet", "--bare", "--", source.dir, bareRepository]);
  });

  afterAll(async () => {
    try {
      await source?.dispose();
    } finally {
      await rm(bareRoot, { recursive: true, force: true });
    }
  });

  it("lists the heads of a real repo with the default ls-remote", async () => {
    expect(await listRemoteHeads(bareRepository, { timeoutMilliseconds: 10_000 })).toEqual({
      ok: true,
    });
  });

  it("reports a missing repo from the default ls-remote", async () => {
    const outcome = await listRemoteHeads(join(bareRoot, "missing.git"), {
      timeoutMilliseconds: 10_000,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? "" : outcome.message).toContain("missing.git");
  });

  it("hands the host platform to git, and leaves it out when none is given", async () => {
    const spy = vi.mocked(runGit);
    spy.mockClear();
    await listRemoteHeads(bareRepository, { timeoutMilliseconds: 10_000, platform: "linux" });
    expect(spy.mock.calls[0]?.[1]?.platform).toBe("linux");

    spy.mockClear();
    await listRemoteHeads(bareRepository, { timeoutMilliseconds: 10_000 });
    expect(spy.mock.calls[0]?.[1]).not.toHaveProperty("platform");
  });
});

describe("runAccessCheck", () => {
  const TOKEN = "ghp_accessCheckToken1234567890";
  let source: FixtureRepo;
  let bareRoot: string;
  let bareRepository: string;
  let server: FakeHttpServer;

  beforeAll(async () => {
    source = await createFixtureRepo();
    await source.commit("initial", { "README.md": "hello\n" });
    bareRoot = await mkdtemp(join(tmpdir(), "tracker-bare-"));
    bareRepository = join(bareRoot, "backend.git");
    await runGit(["clone", "--quiet", "--bare", "--", source.dir, bareRepository]);
  });

  afterAll(async () => {
    try {
      await source?.dispose();
    } finally {
      await rm(bareRoot, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    server = await startFakeHttpServer();
    server.respond("GET", "/user", { body: { id: 42, login: "jane-work" } });
    server.respond("GET", "/repos/acme/backend", {
      body: {
        full_name: "acme/backend",
        private: true,
        default_branch: "master",
        permissions: { admin: false, push: true, pull: true },
      },
    });
  });

  afterEach(async () => {
    await server.close();
  });

  const sshRunner = (stderr: string, exitCode = 1) => {
    const calls: RecordedCall[] = [];
    const runner: CommandRunner = (command, args, options) => {
      calls.push({ command, args, options });
      return Promise.resolve({ stdout: "", stderr, exitCode });
    };
    return { runner, calls };
  };

  const banner = (login: string) =>
    `Hi ${login}! You've successfully authenticated, but GitHub does not provide shell access.\n`;

  const fakeListRemote = (outcome: RemoteOutcome = { ok: true }) => {
    const urls: string[] = [];
    const listRemote = (url: string) => {
      urls.push(url);
      return Promise.resolve(outcome);
    };
    return { listRemote, urls };
  };

  const check = (
    remoteUrl: string | undefined,
    runner: CommandRunner,
    listRemote: (url: string) => Promise<RemoteOutcome> = fakeListRemote().listRemote,
  ) =>
    runAccessCheck({
      profile: { githubLogin: "jane-work", sshHost: "github-work" },
      repository: {
        owner: "acme",
        name: "backend",
        ...(remoteUrl === undefined ? {} : { remoteUrl }),
      },
      token: TOKEN,
      runner,
      githubBaseUrl: server.url,
      listRemote,
    });

  it("passes against the fake API, a fake ssh and a fake ls-remote", async () => {
    const { runner, calls } = sshRunner(banner("jane-work"));
    const remote = fakeListRemote();

    const result = await check(undefined, runner, remote.listRemote);

    expect(result).toMatchObject({
      passed: true,
      apiLogin: "jane-work",
      sshLogin: "jane-work",
      userId: 42,
      canPush: true,
      message: "API as jane-work ✓, SSH as jane-work ✓, push ✓",
    });
    expect(server.requests.map((request) => request.path).sort()).toEqual([
      "/repos/acme/backend",
      "/user",
    ]);
    for (const request of server.requests) {
      expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.at(-1)).toBe("git@github-work");
    expect(remote.urls).toEqual(["git@github-work:acme/backend.git"]);
  });

  it("probes the override's host, so another account's key fails the check", async () => {
    // github.com resolves to the personal key, though the profile's alias holds the work key.
    const { runner, calls } = sshRunner(banner("jane-personal"));
    const remote = fakeListRemote();

    const result = await check("git@github.com:acme/backend.git", runner, remote.listRemote);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.at(-1)).toBe("git@github.com");
    expect(remote.urls).toEqual(["git@github.com:acme/backend.git"]);
    expect(result.passed).toBe(false);
    expect(result.parts.ssh).toMatchObject({ passed: false, reason: "login-mismatch" });
    expect(result.parts.ssh.message).toContain("SSH to github.com answers as jane-personal");
  });

  it("probes the host of an ssh:// override", async () => {
    const { runner, calls } = sshRunner(banner("jane-work"));

    const result = await check("ssh://git@github-work:22/acme/backend.git", runner);

    expect(result.passed).toBe(true);
    expect(calls[0]?.args.at(-1)).toBe("git@github-work");
  });

  it("probes the port and user of an ssh:// override, as fetch and push will", async () => {
    const { runner, calls } = sshRunner(banner("jane-work"));
    const remote = fakeListRemote();
    const url = "ssh://git@ssh.github.com:443/acme/backend.git";

    const result = await check(url, runner, remote.listRemote);

    expect(result.passed).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.slice(-4)).toEqual(["-p", "443", "--", "git@ssh.github.com"]);
    expect(remote.urls).toEqual([url]);
  });

  it("probes with the remote user and keeps git@ for an scp-like remote without one", async () => {
    const withUser = sshRunner(banner("jane-work"));
    await check("ssh://deploy@github-work/acme/backend.git", withUser.runner);
    expect(withUser.calls[0]?.args.slice(-2)).toEqual(["--", "deploy@github-work"]);

    const withoutUser = sshRunner(banner("jane-work"));
    await check("github-work:acme/backend.git", withoutUser.runner);
    expect(withoutUser.calls[0]?.args.slice(-3)).toEqual([
      "ConnectTimeout=10",
      "--",
      "git@github-work",
    ]);
  });

  it("hints at the same port when the host key of an ssh:// override is unknown", async () => {
    const { runner } = sshRunner("Host key verification failed.\n", 255);

    const result = await check("ssh://git@ssh.github.com:443/acme/backend.git", runner);

    expect(result.parts.ssh).toMatchObject({ passed: false, reason: "unknown-host-key" });
    expect(result.parts.ssh.message).toContain("`ssh -T -p 443 git@ssh.github.com`");
  });

  it.each([
    ["https", "https://x-token:secret@github.com/acme/backend.git"],
    ["file://", "file:///srv/git/backend.git"],
    ["local path", "/srv/git/backend.git"],
  ])(
    "fails as unsupported-remote for a %s override without running ssh or git",
    async (_kind, url) => {
      const { runner, calls } = sshRunner(banner("jane-work"));
      const remote = fakeListRemote();

      const result = await check(url, runner, remote.listRemote);

      expect(result.passed).toBe(false);
      expect(result.parts.api.passed).toBe(true);
      expect(result.parts.remote).toMatchObject({ passed: false, reason: "unsupported-remote" });
      expect(result.parts.remote.message).toContain("only SSH remotes are supported");
      expect(result.parts.ssh).toMatchObject({ passed: false, reason: "unsupported-remote" });
      expect(result.message).not.toContain("secret");
      expect(calls).toHaveLength(0);
      expect(remote.urls).toHaveLength(0);
    },
  );

  it("reports a failing ls-remote in the remote part", async () => {
    const { runner } = sshRunner(banner("jane-work"));
    const { listRemote } = fakeListRemote({ ok: false, message: "git ls-remote x failed: denied" });

    const result = await check(undefined, runner, listRemote);

    expect(result.passed).toBe(false);
    expect(result.parts.api.passed).toBe(true);
    expect(result.parts.ssh.passed).toBe(true);
    expect(result.parts.remote).toMatchObject({ passed: false, reason: "ls-remote-failed" });
  });

  it("captures every failing part instead of throwing", async () => {
    server.respond("GET", "/user", { status: 401, body: { message: "Bad credentials" } });
    server.respond("GET", "/repos/acme/backend", {
      status: 401,
      body: { message: "Bad credentials" },
    });
    const { runner } = sshRunner("git@github.com: Permission denied (publickey).\n", 255);

    const { listRemote } = fakeListRemote({ ok: false, message: "git ls-remote x failed." });

    const result = await check(undefined, runner, listRemote);

    expect(result.passed).toBe(false);
    expect(result.parts.api).toMatchObject({ passed: false, reason: "bad-credentials" });
    expect(result.parts.ssh).toMatchObject({ passed: false, reason: "permission-denied" });
    expect(result.parts.remote.passed).toBe(false);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  // A #!/bin/sh fake ssh on a ":"-joined PATH; Windows runs neither.
  it.skipIf(process.platform === "win32")(
    "runs ls-remote through the profile host with an ssh that cannot prompt",
    async () => {
      // A fake `ssh` first on PATH records its arguments; the real one is never run.
      const fakeBin = join(bareRoot, "bin");
      await mkdir(fakeBin, { recursive: true });
      const fakeSsh = join(fakeBin, "ssh");
      await writeFile(
        fakeSsh,
        '#!/bin/sh\necho "$@" >> "$0.log"\necho "fake ssh refused" >&2\nexit 255\n',
      );
      await chmod(fakeSsh, 0o755);
      const { runner } = sshRunner(banner("jane-work"));

      const result = await runAccessCheck({
        profile: { githubLogin: "jane-work", sshHost: "github-work" },
        repository: { owner: "acme", name: "backend" },
        token: TOKEN,
        runner,
        githubBaseUrl: server.url,
        // A user's own GIT_SSH_COMMAND must not replace the tracker's.
        baseEnvironment: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
          GIT_SSH_COMMAND: "ssh -o BatchMode=no",
        },
        lsRemoteTimeoutMilliseconds: 10_000,
      });

      const recorded = await readFile(`${fakeSsh}.log`, "utf8");
      expect(recorded).toContain("-o BatchMode=yes -o ConnectTimeout=10");
      expect(recorded).not.toContain("BatchMode=no");
      expect(recorded).toContain("git@github-work");
      expect(recorded).toContain("acme/backend.git");
      expect(result.parts.remote).toMatchObject({ passed: false, reason: "ls-remote-failed" });
      expect(result.parts.remote.message).toContain("fake ssh refused");
    },
  );

  // Jarvis: the entry point's platform reaches the ssh probe and the default ls-remote.
  it("hands the host platform to the ssh probe and the default ls-remote", async () => {
    const { runner, calls } = sshRunner(banner("jane-work"));
    const spy = vi.mocked(runGit);
    spy.mockClear();
    // Stands in for the real ls-remote, which would dial the profile host.
    spy.mockImplementationOnce(() => Promise.reject(new Error("not run")));

    await runAccessCheck({
      profile: { githubLogin: "jane-work", sshHost: "github-work" },
      repository: { owner: "acme", name: "backend" },
      token: TOKEN,
      runner,
      githubBaseUrl: server.url,
      platform: "linux",
    });

    expect(calls[0]?.options?.platform).toBe("linux");
    expect(spy.mock.calls[0]?.[1]?.platform).toBe("linux");
  });
});
