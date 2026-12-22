import { describe, expect, it } from "vitest";

import { GhError } from "@jarvis/core/tracker";
import { CommandError } from "../process/run-command.js";
import type { CommandResult, CommandRunner, RunCommandOptions } from "../process/run-command.js";

import { ghEnvironment, ghToken, listGhAccounts } from "./gh.js";

interface RecordedCall {
  command: string;
  args: readonly string[];
  options?: RunCommandOptions | undefined;
}

// Fake runner: no test may call the real gh.
const fakeRunner = (result: Partial<CommandResult> | Error) => {
  const calls: RecordedCall[] = [];
  const runner: CommandRunner = (command, args, options) => {
    calls.push({ command, args, options });
    if (result instanceof Error) {
      return Promise.reject(result);
    }
    return Promise.resolve({ stdout: "", stderr: "", exitCode: 0, ...result });
  };
  return { runner, calls };
};

// Shape recorded from gh 2.96.0 `gh auth status --json hosts`.
const recordedStatus = JSON.stringify({
  hosts: {
    "github.com": [
      {
        state: "success",
        active: true,
        host: "github.com",
        login: "work-account",
        tokenSource: "keyring",
        scopes: "admin:public_key, gist, read:org, repo",
        gitProtocol: "ssh",
      },
      {
        state: "success",
        active: false,
        host: "github.com",
        login: "personal-account",
        tokenSource: "keyring",
        scopes: "gist, read:org, repo",
        gitProtocol: "ssh",
      },
    ],
  },
});

const leakyBase = {
  PATH: "/usr/bin",
  GH_TOKEN: "ghp_environment",
  GITHUB_TOKEN: "ghp_environment",
  GH_ENTERPRISE_TOKEN: "ghp_environment",
  GITHUB_ENTERPRISE_TOKEN: "ghp_environment",
  GH_HOST: "example.com",
  GH_DEBUG: "api",
  DEBUG: "1",
};

const REMOVED_VARIABLES = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GH_HOST",
  "GH_DEBUG",
  "DEBUG",
];

const expectCleanEnvironment = (environment: NodeJS.ProcessEnv = {}) => {
  for (const name of REMOVED_VARIABLES) {
    expect(environment, name).not.toHaveProperty(name);
  }
  expect(environment.GH_PROMPT_DISABLED).toBe("1");
  expect(environment.PATH).toBe("/usr/bin");
};

const UNKNOWN_FLAG_STDERR = "unknown flag: --json\n\nUsage:  gh auth status [flags]\n";

const FAKE_TOKEN = "gho_fakeTokenValue1234567890";

describe("ghEnvironment", () => {
  it("drops token, host and debug overrides and disables prompts", () => {
    const environment = ghEnvironment(leakyBase);
    expect(environment).toEqual({
      PATH: "/usr/bin",
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      NO_COLOR: "1",
    });
  });
});

describe("listGhAccounts", () => {
  it("parses the accounts gh reports", async () => {
    const { runner, calls } = fakeRunner({ stdout: recordedStatus });
    const accounts = await listGhAccounts(runner);
    expect(accounts).toEqual([
      {
        login: "work-account",
        host: "github.com",
        active: true,
        scopes: ["admin:public_key", "gist", "read:org", "repo"],
        state: "success",
      },
      {
        login: "personal-account",
        host: "github.com",
        active: false,
        scopes: ["gist", "read:org", "repo"],
        state: "success",
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("gh");
    expect(calls[0]?.args).toEqual(["auth", "status", "--json", "hosts"]);
  });

  it("never passes token, host or debug variables to gh", async () => {
    const { runner, calls } = fakeRunner({ stdout: recordedStatus });
    await listGhAccounts(runner, { baseEnvironment: leakyBase });
    expectCleanEnvironment(calls[0]?.options?.environment);
  });

  it("returns only github.com accounts", async () => {
    const stdout = JSON.stringify({
      hosts: {
        "github.com": [{ login: "public", host: "github.com" }],
        "ghe.example.com": [{ login: "enterprise", host: "ghe.example.com" }, { login: "keyed" }],
      },
    });
    const accounts = await listGhAccounts(fakeRunner({ stdout }).runner);
    expect(accounts.map((account) => account.login)).toEqual(["public"]);
  });

  it("maps an unknown flag to too-old", async () => {
    const { runner } = fakeRunner({ exitCode: 1, stderr: UNKNOWN_FLAG_STDERR });
    await expect(listGhAccounts(runner)).rejects.toMatchObject({
      name: "GhError",
      kind: "too-old",
      message: expect.stringContaining("2.40") as unknown,
    });
  });

  it("skips unreadable entries and fills missing fields", async () => {
    const stdout = JSON.stringify({
      hosts: { "github.com": [{ login: "bare" }, { state: "error" }, "junk"] },
    });
    const { runner } = fakeRunner({ stdout });
    expect(await listGhAccounts(runner)).toEqual([
      { login: "bare", host: "github.com", active: false, scopes: [], state: "unknown" },
    ]);
  });

  it("returns no accounts when nobody is logged in", async () => {
    expect(await listGhAccounts(fakeRunner({ stdout: '{"hosts":{}}' }).runner)).toEqual([]);
    const loggedOut = fakeRunner({
      exitCode: 1,
      stderr: "You are not logged into any GitHub hosts. To log in, run: gh auth login\n",
    });
    expect(await listGhAccounts(loggedOut.runner)).toEqual([]);
  });

  it("rejects output that is not the expected JSON", async () => {
    await expect(listGhAccounts(fakeRunner({ stdout: "oops" }).runner)).rejects.toMatchObject({
      name: "GhError",
      kind: "unexpected-output",
    });
    await expect(
      listGhAccounts(fakeRunner({ stdout: '{"hosts":[]}' }).runner),
    ).rejects.toMatchObject({ kind: "unexpected-output" });
  });

  it("reports other failures", async () => {
    const { runner } = fakeRunner({ exitCode: 2, stderr: "could not read the gh config" });
    await expect(listGhAccounts(runner)).rejects.toMatchObject({ kind: "failed" });
  });

  it("maps a missing gh to not-installed", async () => {
    const { runner } = fakeRunner(new CommandError("gh", "not-found", "gh was not found on PATH."));
    await expect(listGhAccounts(runner)).rejects.toMatchObject({
      name: "GhError",
      kind: "not-installed",
    });
  });
});

describe("ghToken", () => {
  it("asks gh for exactly that login on github.com", async () => {
    const { runner, calls } = fakeRunner({ stdout: `${FAKE_TOKEN}\n` });
    expect(await ghToken("personal-account", runner, { baseEnvironment: leakyBase })).toBe(
      FAKE_TOKEN,
    );
    expect(calls[0]?.command).toBe("gh");
    expect(calls[0]?.args).toEqual([
      "auth",
      "token",
      "--user",
      "personal-account",
      "--hostname",
      "github.com",
    ]);
    expectCleanEnvironment(calls[0]?.options?.environment);
  });

  it("maps an unknown flag to too-old", async () => {
    const { runner } = fakeRunner({
      exitCode: 1,
      stderr: "unknown flag: --user\n\nUsage:  gh auth token [flags]\n",
    });
    await expect(ghToken("someone", runner)).rejects.toMatchObject({
      name: "GhError",
      kind: "too-old",
    });
  });

  it("maps an account gh does not know to not-logged-in", async () => {
    const { runner } = fakeRunner({
      exitCode: 1,
      stderr: "no oauth token found for github.com account stranger\n",
    });
    const error = await ghToken("stranger", runner).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GhError);
    expect(error).toMatchObject({ kind: "not-logged-in" });
    expect((error as GhError).message).toContain("stranger");
  });

  it("maps a missing gh to not-installed", async () => {
    const { runner } = fakeRunner(new CommandError("gh", "not-found", "gh was not found on PATH."));
    await expect(ghToken("someone", runner)).rejects.toMatchObject({ kind: "not-installed" });
  });

  it("rejects empty output", async () => {
    const { runner } = fakeRunner({ stdout: "\n" });
    await expect(ghToken("someone", runner)).rejects.toMatchObject({ kind: "unexpected-output" });
  });

  it("never puts the token in an error message", async () => {
    const malformed = fakeRunner({ stdout: `${FAKE_TOKEN} extra words` });
    const malformedError = await ghToken("someone", malformed.runner).catch(
      (caught: unknown) => caught,
    );
    expect(malformedError).toMatchObject({ kind: "unexpected-output" });
    expect(String((malformedError as Error).message)).not.toContain(FAKE_TOKEN);

    const failed = fakeRunner({
      exitCode: 4,
      stdout: FAKE_TOKEN,
      stderr: `something odd happened with ${FAKE_TOKEN}`,
    });
    const failedError = await ghToken("someone", failed.runner).catch((caught: unknown) => caught);
    expect(failedError).toMatchObject({ kind: "failed" });
    expect(String((failedError as Error).message)).not.toContain(FAKE_TOKEN);
  });
});

describe("platform pass-through", () => {
  it("hands the host platform to every gh run", async () => {
    const status = fakeRunner({ stdout: recordedStatus });
    await listGhAccounts(status.runner, { platform: "win32" });
    expect(status.calls[0]?.options?.platform).toBe("win32");

    const token = fakeRunner({ stdout: "gho_platformToken\n" });
    await ghToken("someone", token.runner, { platform: "win32" });
    expect(token.calls[0]?.options?.platform).toBe("win32");
  });

  it("leaves the platform out when none is given", async () => {
    const { runner, calls } = fakeRunner({ stdout: recordedStatus });
    await listGhAccounts(runner);
    expect(calls[0]?.options).not.toHaveProperty("platform");
  });
});
