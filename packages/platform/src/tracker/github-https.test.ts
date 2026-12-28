import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decideAccess, repositoryRemoteUrl } from "./accounts/access-check.js";
import { githubHelperVariables } from "./git/run.js";

const profile = { sshHost: "github.com", githubLogin: "work-user" };
const repository = { owner: "acme", name: "shop", remoteUrl: undefined };

describe("GitHub over HTTPS on This phone", () => {
  it("names the account in the URL, and leaves other hosts and laptops on SSH", () => {
    expect(repositoryRemoteUrl(profile, repository, true)).toBe(
      "https://work-user@github.com/acme/shop.git",
    );
    expect(repositoryRemoteUrl(profile, repository)).toBe("git@github.com:acme/shop.git");
    expect(repositoryRemoteUrl({ ...profile, sshHost: "git.example" }, repository, true)).toBe(
      "git@git.example:acme/shop.git",
    );
  });

  it("passes the check without an SSH key and says HTTPS", () => {
    const result = decideAccess({
      https: true,
      profileLogin: "work-user",
      sshHost: "github.com",
      owner: "acme",
      name: "shop",
      user: { ok: true, login: "work-user", id: 1 },
      repository: { ok: true, fullName: "acme/shop", canPush: true },
      ssh: { ok: true, login: "work-user" },
      remote: { ok: true },
    });
    expect(result.passed).toBe(true);
    expect(result.message).toContain("HTTPS as work-user");
  });

  describe("the sign-in git asks for", () => {
    let dir: string;
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "gh-helper-"));
      // A stand-in gh: the "token" says which account was asked for.
      await writeFile(join(dir, "gh"), '#!/bin/sh\necho "token-of-$6"\n');
      await chmod(join(dir, "gh"), 0o755);
    });
    afterAll(() => rm(dir, { recursive: true, force: true }));

    it.each(["work-user", "home-user"])("is %s's own", async (login) => {
      const environment = { ...process.env, PATH: `${dir}${delimiter}${process.env["PATH"]}` };
      // The helper git is given for a network command, asked the way git asks it.
      expect(githubHelperVariables(["config", "--get", "x"])).toEqual({});
      const value = githubHelperVariables(["ls-remote"])["GIT_CONFIG_VALUE_1"] ?? "";
      const run = promisify(execFile)("sh", ["-c", `${value.slice(1)} get`], { env: environment });
      run.child.stdin?.end(`protocol=https\nhost=github.com\nusername=${login}\n\n`);
      expect((await run).stdout).toBe(`password=token-of-${login}\n`);
    });
  });
});
