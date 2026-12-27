// Two GitHub accounts: real git, and a `gh` that is a script.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  githubAccounts,
  githubTokenEnv,
  repoGithubUser,
  setRepoGithubUser,
} from "./github-account.js";

let dir: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "jarvis-gh-test-"));
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh
case "$*" in
  "auth status --json hosts") echo '{"hosts":{"github.com":[{"login":"work-me","active":true},{"login":"me","active":false}]}}' ;;
  "auth token --hostname github.com --user me") echo token-of-me ;;
  *) exit 1 ;;
esac
`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  // As `gh auth setup-git` writes it: answers with the active account.
  writeFileSync(
    join(dir, "gitconfig"),
    '[credential "https://github.com"]\n\thelper = "!f() { echo username=active; echo password=wrong; }; f"\n',
  );
  env = {
    ...process.env,
    PATH: `${dir}${delimiter}${process.env["PATH"]}`,
    GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
  execFileSync("git", ["init", "-q", "repo"], { cwd: dir, env });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const fill = () =>
  execFileSync("git", ["credential", "fill"], {
    cwd: join(dir, "repo"),
    env,
    input: "protocol=https\nhost=github.com\n\n",
    encoding: "utf8",
  });

describe("per-repository GitHub account", () => {
  it("answers git and gh with the chosen account, writing no token", async () => {
    const repo = join(dir, "repo");
    expect((await githubAccounts(env, repo))?.map((a) => a.login)).toEqual(["work-me", "me"]);
    expect(await setRepoGithubUser(repo, "me", env)).toBe(true);
    expect(await repoGithubUser(repo, env)).toBe("me");
    expect(fill()).toContain("username=me\npassword=token-of-me\n");
    expect(await githubTokenEnv(repo, env)).toEqual({ GH_TOKEN: "token-of-me" });
    expect(readFileSync(join(repo, ".git/config"), "utf8")).not.toContain("token-of-me");

    expect(await setRepoGithubUser(repo, null, env)).toBe(true);
    expect(await githubTokenEnv(repo, env)).toEqual({});
    expect(fill()).toContain("username=active");
  });

  it("fails rather than use the active account, and refuses a login that is not one", async () => {
    const repo = join(dir, "repo");
    expect(await setRepoGithubUser(repo, "gone", env)).toBe(true);
    await expect(githubTokenEnv(repo, env)).rejects.toThrow("not logged in to github.com as gone");
    expect(await setRepoGithubUser(repo, "me; rm -rf /", env)).toBe(false);
  });
});
