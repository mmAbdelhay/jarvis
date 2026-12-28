import { describe, expect, it, vi } from "vitest";
import { redactCredentials } from "./checks-redact.js";
import { failingChecks, rerunFailedChecks } from "./checks.js";

// Invented, and built in two pieces so no scanner takes it for a real one.
const TOKEN = ["gho", "SAMPLEsampleSAMPLEsample123456"].join("_");
const link = (run: number, job: number) =>
  `https://github.com/acme/shop/actions/runs/${run}/job/${job}`;
const runner = vi.fn(async (_command: string, args: readonly string[]) => {
  if (args[1] === "checks") {
    return {
      exitCode: 1,
      stderr: "",
      stdout: JSON.stringify([
        { name: "unit", bucket: "fail", link: link(5, 7) },
        { name: "lint", bucket: "pass", link: link(5, 8) },
        { name: "external", bucket: "fail", link: "https://ci.example/1" },
      ]),
    };
  }
  if (args[1] === "view") {
    return { exitCode: 0, stderr: "", stdout: `\u001b[31mexpected 2 got 3\n${TOKEN}\n` };
  }
  return { exitCode: 0, stderr: "", stdout: "" };
});
const target = {
  repository: "acme/shop",
  number: 12,
  token: TOKEN,
  runner,
  baseEnvironment: { GH_TOKEN: "other" },
};

describe("failing checks", () => {
  it("names each failure with its page and the end of its log, the token removed", async () => {
    const checks = await failingChecks(target);
    expect(checks).toEqual([
      { name: "unit", link: link(5, 7), log: "expected 2 got 3\n[redacted]", rerunnable: true },
      { name: "external", link: "https://ci.example/1", log: "", rerunnable: false },
    ]);
  });

  it("starts the failed run again as that account, the token never an argument", async () => {
    runner.mockClear();
    expect(await rerunFailedChecks(target)).toBe(1);
    expect(runner.mock.calls.at(-1)?.[1]).toEqual([
      "run",
      "rerun",
      "5",
      "--failed",
      "--repo",
      "acme/shop",
    ]);
    for (const call of runner.mock.calls) {
      expect(JSON.stringify(call[1])).not.toContain(TOKEN);
      const options = (call as unknown[])[2] as { environment: NodeJS.ProcessEnv };
      expect(options.environment["GH_TOKEN"]).toBe(TOKEN);
    }
  });

  it("removes what looks like a credential", () => {
    const text = `Authorization: Bearer abcdefgh12345\nhttps://me:pw123@host/x\nghp_${"a".repeat(30)}`;
    const clean = redactCredentials(text);
    for (const secret of ["abcdefgh12345", "pw123", "ghp_aaaa"])
      expect(clean).not.toContain(secret);
  });
});
