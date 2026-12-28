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
  usedGithubUser,
} from "./github-account.js";

// The `gh` here is a shell script.
const onWindows = process.platform === "win32";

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

describe.skipIf(onWindows)("per-repository GitHub account", () => {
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

describe.skipIf(onWindows)("the account a repository is worked on with", () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: join(dir, "repo"), env });
  /** `push`: the accounts GitHub lets push to initech/app. */
  const gh = (logins: string[], push: string[] = []) => {
    const accounts = logins.map((login, i) => ({ login, active: i === 0 }));
    writeFileSync(
      join(dir, "gh"),
      `#!/bin/sh
case "$*" in
  "auth status --json hosts") echo '${JSON.stringify({ hosts: { "github.com": accounts } })}' ;;
  "auth token --hostname github.com --user "*) echo "of-$6" ;;
  "api --hostname github.com repos/initech/app --jq .permissions.push")
    case " ${push.map((login) => `of-${login}`).join(" ")} " in *" $GH_TOKEN "*) echo true ;; *) echo false ;; esac ;;
  *) exit 1 ;;
esac
`,
    );
  };
  const used = (address: string) => {
    git("config", "remote.origin.url", address);
    return usedGithubUser(join(dir, "repo"), env);
  };
  const APP = "git@github.com-work:initech/app.git";

  it("is the only one, the one the address names, or the owner", async () => {
    gh(["sam"]);
    expect(await used(APP)).toBe("sam");
    gh(["sam", "sam_work"]);
    expect(await used("https://sam_work@github.com/initech/app.git")).toBe("sam_work");
    expect(await used("https://github.com/Sam_Work/app")).toBe("sam_work");
    git("config", "credential.https://github.com.username", "sam_work");
    expect(await used("https://github.com/initech/app")).toBe("sam_work");
  });

  it("is the one that may push, the active one of several, and nobody when unsure", async () => {
    gh(["sam", "sam_work"], ["sam_work"]);
    expect(await used(APP)).toBe("sam_work");
    gh(["sam", "sam_work"], ["sam", "sam_work"]);
    expect(await used(APP)).toBe("sam");
    gh(["sam", "a", "b"], ["a", "b"]);
    expect(await used(APP)).toBeNull();
    gh(["sam", "a"]);
    expect(await used(APP)).toBeNull();
  });

  it("is nobody off github.com, and never a token in the address", async () => {
    gh(["sam"]);
    expect(await used("https://git.example.com/initech/app")).toBeNull();
    gh(["sam", "a"]);
    expect(await used("https://not-an-account:x@github.com/initech/app")).toBeNull();
  });
});
