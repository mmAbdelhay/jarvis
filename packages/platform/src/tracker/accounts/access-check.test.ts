import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createFixtureRepo, type FixtureRepo } from "../__fixtures__/index.js";
import type { AccessCheckParts } from "@jarvis/core/tracker";

import { runGit } from "../git/run.js";

// Passes every call through to the real runGit; it only records the options for the platform test.
vi.mock("../git/run.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../git/run.js")>();
  return { ...actual, runGit: vi.fn(actual.runGit) };
});

import {
  type AccessCheckInput,
  decideAccess,
  listRemoteHeads,
  repositoryRemoteUrl,
} from "./access-check.js";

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
    await source.dispose();
    await rm(bareRoot, { recursive: true, force: true });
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
