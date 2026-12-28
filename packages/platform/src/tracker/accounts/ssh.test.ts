import { describe, expect, it } from "vitest";

import { CommandError } from "../process/run-command.js";
import type { CommandResult, CommandRunner, RunCommandOptions } from "../process/run-command.js";

import { probeSshLogin, type SshProbeFailureReason } from "./ssh.js";

interface RecordedCall {
  command: string;
  args: readonly string[];
  options?: RunCommandOptions | undefined;
}

// Fake runner: no test may call the real ssh.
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

// What GitHub prints on stderr after a successful key login; ssh then exits 1.
const SUCCESS_BANNER =
  "Hi jane-work! You've successfully authenticated, but GitHub does not provide shell access.\n";

describe("probeSshLogin", () => {
  it("reads the login from the success banner even though ssh exits 1", async () => {
    const { runner, calls } = fakeRunner({ stderr: SUCCESS_BANNER, exitCode: 1 });
    const base = { PATH: "/usr/bin", SSH_AUTH_SOCK: "/tmp/agent.sock" };

    const result = await probeSshLogin("github-work", {
      runner,
      baseEnvironment: base,
      timeoutMilliseconds: 5000,
    });

    expect(result).toEqual({ ok: true, login: "jane-work" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("ssh");
    expect(calls[0]?.args).toEqual([
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      "--",
      "git@github-work",
    ]);
    expect(calls[0]?.args.join(" ")).not.toMatch(/StrictHostKeyChecking/u);
    expect(calls[0]?.options?.environment).toEqual(base);
    expect(calls[0]?.options?.timeoutMilliseconds).toBe(5000);
  });

  it.each([
    [{ port: 443 }, ["-p", "443", "--", "git@ssh.github.com"]],
    [{ user: "deploy" }, ["--", "deploy@ssh.github.com"]],
    [{ port: 2222, user: "deploy" }, ["-p", "2222", "--", "deploy@ssh.github.com"]],
  ])("passes the port and user %j to ssh", async (target, tail) => {
    const { runner, calls } = fakeRunner({ stderr: SUCCESS_BANNER, exitCode: 1 });

    const result = await probeSshLogin("ssh.github.com", { runner, ...target });

    expect(result).toEqual({ ok: true, login: "jane-work" });
    expect(calls[0]?.args).toEqual([
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=10",
      ...tail,
    ]);
  });

  it("includes the port and user in the host key hint", async () => {
    const { runner } = fakeRunner({ stderr: "Host key verification failed.\n", exitCode: 255 });

    const result = await probeSshLogin("ssh.github.com", { runner, port: 443, user: "deploy" });

    expect(result).toMatchObject({ ok: false, reason: "unknown-host-key" });
    expect(result.ok ? "" : result.message).toContain("`ssh -T -p 443 deploy@ssh.github.com`");
  });

  it.each([0, 65_536, 22.5, -1, Number.NaN])(
    "rejects the port %j without running ssh",
    async (port) => {
      const { runner, calls } = fakeRunner({ stderr: SUCCESS_BANNER, exitCode: 1 });
      expect(await probeSshLogin("github.com", { runner, port })).toMatchObject({
        ok: false,
        reason: "invalid-port",
      });
      expect(calls).toHaveLength(0);
    },
  );

  it.each(["-oProxyCommand=evil", "git hub", "", "git@x", "git\n-x"])(
    "rejects the user %j without running ssh",
    async (user) => {
      const { runner, calls } = fakeRunner({ stderr: SUCCESS_BANNER, exitCode: 1 });
      expect(await probeSshLogin("github.com", { runner, user })).toMatchObject({
        ok: false,
        reason: "invalid-user",
      });
      expect(calls).toHaveLength(0);
    },
  );

  it("also reads the banner from stdout", async () => {
    const { runner } = fakeRunner({ stdout: SUCCESS_BANNER, exitCode: 1 });
    expect(await probeSshLogin("github.com", { runner })).toEqual({ ok: true, login: "jane-work" });
  });

  it("reads a company-managed login", async () => {
    const { runner } = fakeRunner({
      stderr:
        "Hi sam_acme! You've successfully authenticated, but GitHub does not provide shell access.\n",
      exitCode: 1,
    });
    expect(await probeSshLogin("github.com", { runner })).toEqual({ ok: true, login: "sam_acme" });
  });

  it("keeps a deploy key answer whole so it never matches a login", async () => {
    const { runner } = fakeRunner({
      stderr:
        "Hi acme/backend! You've successfully authenticated, but GitHub does not provide shell access.\n",
      exitCode: 1,
    });
    expect(await probeSshLogin("github.com", { runner })).toEqual({
      ok: true,
      login: "acme/backend",
    });
  });

  const failures: Array<[string, string, SshProbeFailureReason, RegExp]> = [
    [
      "unknown host key",
      "No ED25519 host key is known for github.com and you have requested strict checking.\nHost key verification failed.\n",
      "unknown-host-key",
      /ssh -T git@github-work/u,
    ],
    [
      "host key verification only",
      "Host key verification failed.\n",
      "unknown-host-key",
      /ssh -T git@github-work/u,
    ],
    [
      "changed host key",
      "@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.\n",
      "host-key-changed",
      /known_hosts/u,
    ],
    [
      "key refused",
      "git@github.com: Permission denied (publickey).\n",
      "permission-denied",
      /permission denied/u,
    ],
    [
      "unknown host",
      "ssh: Could not resolve hostname github-work: Name or service not known\n",
      "host-not-found",
      /could not resolve github-work/u,
    ],
    [
      "connect timeout",
      "ssh: connect to host github.com port 22: Connection timed out\n",
      "timeout",
      /timed out/u,
    ],
    [
      "connection refused",
      "ssh: connect to host github.com port 22: Connection refused\n",
      "unreachable",
      /could not connect/u,
    ],
    [
      "anything else",
      "kex_exchange_identification: read: Connection reset by peer\n\u001b[31mmore\n",
      "unexpected",
      /kex_exchange_identification: read: Connection reset by peer more/u,
    ],
  ];

  it.each(failures)("reports %s", async (_name, stderr, reason, message) => {
    const { runner } = fakeRunner({ stderr, exitCode: 255 });
    const result = await probeSshLogin("github-work", { runner });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe(reason);
      expect(result.message).toMatch(message);
      expect(result.message).not.toContain("\u001b");
    }
  });

  it("reports a missing ssh", async () => {
    const { runner } = fakeRunner(
      new CommandError("ssh", "not-found", "ssh was not found on PATH."),
    );
    expect(await probeSshLogin("github.com", { runner })).toMatchObject({
      ok: false,
      reason: "ssh-missing",
    });
  });

  it("reports a process timeout", async () => {
    const { runner } = fakeRunner(new CommandError("ssh", "timeout", "ssh did not finish."));
    const result = await probeSshLogin("github.com", { runner, timeoutMilliseconds: 1000 });
    expect(result).toMatchObject({ ok: false, reason: "timeout" });
    expect(result.ok ? "" : result.message).toContain("1000 ms");
  });

  it("shortens long unexpected output", async () => {
    const { runner } = fakeRunner({ stderr: "x".repeat(5000), exitCode: 255 });
    const result = await probeSshLogin("github.com", { runner });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message.length).toBeLessThan(300);
    }
  });

  it.each(["-oProxyCommand=evil", "github work", "user@github.com", "", "host\n-x"])(
    "rejects the SSH host %j without running ssh",
    async (sshHost) => {
      const { runner, calls } = fakeRunner({ stderr: SUCCESS_BANNER, exitCode: 1 });
      expect(await probeSshLogin(sshHost, { runner })).toMatchObject({
        ok: false,
        reason: "invalid-host",
      });
      expect(calls).toHaveLength(0);
    },
  );

  it("hands the host platform to ssh, and leaves it out when none is given", async () => {
    const withPlatform = fakeRunner({ stderr: SUCCESS_BANNER, exitCode: 1 });
    await probeSshLogin("github.com", { runner: withPlatform.runner, platform: "win32" });
    expect(withPlatform.calls[0]?.options?.platform).toBe("win32");

    const without = fakeRunner({ stderr: SUCCESS_BANNER, exitCode: 1 });
    await probeSshLogin("github.com", { runner: without.runner });
    expect(without.calls[0]?.options).not.toHaveProperty("platform");
  });
});
