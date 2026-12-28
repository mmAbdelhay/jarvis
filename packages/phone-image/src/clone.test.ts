import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { githubAccounts, setRepoGithubUser } from "../../platform/src/github-account.js";
import { cloneProject, githubTools, parseRepo } from "./clone.mjs";

type Account = { login: string; active: boolean };

function fake({
  accounts = [{ login: "me", active: true }] as Account[],
  existing = [] as string[],
  fails = "",
} = {}) {
  const log: string[] = [];
  const step = (name: string, detail = "") => {
    log.push(`${name} ${detail}`.trim());
    if (fails === name) throw new Error(`${name} failed`);
  };
  const deps = {
    root: "/root/projects",
    projects: () => ({ taken: "/root/projects/elsewhere" }),
    exists: (p: string) => existing.includes(p),
    accounts: async () => accounts,
    token: async (login: string) => `token-${login}`,
    mkdir: () => {},
    lock: () => () => {},
    rm: (p: string) => step("rm", p),
    rename: (a: string, b: string) => step("rename", `${a} ${b}`),
    clone: async (address: string, path: string, token?: string) =>
      step("clone", `${address} ${path} ${token ?? ""}`),
    record: async (_path: string, login: string) => {
      step("record", login);
      return fails !== "record-refused";
    },
    add: async (name: string, path: string) => {
      step("add", `${name} ${path}`);
      return { through: "daemon" };
    },
    setupGit: async () => step("setup-git"),
  };
  return { log, deps };
}

describe("a repository address", () => {
  it.each(["me/app", "https://github.com/me/app", "https://github.com/me/app.git/"])(
    "accepts %s",
    (text) => expect(parseRepo(text)).toEqual({ owner: "me", repo: "app" }),
  );

  it.each([
    "-x/app",
    "me/-app",
    "me/..",
    "app",
    "--upload-pack=x",
    "git@github.com:me/app",
    "http://github.com/me/app",
    "https://gitlab.com/me/app",
    "https://github.com.evil.test/me/app",
    "https://token@github.com/me/app",
    "me/app/extra",
    "me/app x",
  ])("refuses %s", (text) => expect(() => parseRepo(text)).toThrow(/owner\/repo/));
});

it("takes a company-managed owner", () => {
  expect(() => parseRepo("sam_acme/app")).not.toThrow();
});

describe("cloning a project", () => {
  it("clones under a temporary name, then adds it", async () => {
    const { log, deps } = fake();
    expect(await cloneProject({ repo: "me/app" }, deps)).toEqual({
      name: "app",
      path: "/root/projects/app",
      through: "daemon",
      account: "me",
    });
    expect(log).toEqual([
      "rm /root/projects/.app.cloning",
      "clone https://github.com/me/app.git /root/projects/.app.cloning token-me",
      "record me",
      "rename /root/projects/.app.cloning /root/projects/app",
      "add app /root/projects/app",
      "setup-git",
    ]);
  });

  const two = [
    { login: "Work", active: false },
    { login: "me", active: true },
  ];

  it.each([
    ["work", "Work"],
    [undefined, "me"],
  ])("with two accounts, --account %s records %s", async (account, login) => {
    const { log, deps } = fake({ accounts: two });
    expect(await cloneProject({ repo: "me/app", account }, deps)).toMatchObject({
      account: login,
    });
    expect(log[1]).toContain(`token-${login}`);
    expect(log[2]).toBe(`record ${login}`);
  });

  it.each([
    [{ repo: "me/app", name: "-x" }, {}, "invalid-name"],
    [{ repo: "me/app", name: "../x" }, {}, "invalid-name"],
    [{ repo: "me/app", name: "__personal__" }, {}, "invalid-name"],
    [{ repo: "me/.github" }, {}, "invalid-name"],
    [{ repo: "me/app" }, { existing: ["/root/projects/app"] }, "exists"],
    [{ repo: "me/app", name: "taken" }, {}, "exists"],
    [{ repo: "me/app" }, { accounts: [] }, "not-signed-in"],
    [{ repo: "me/app", account: "-x" }, {}, "invalid-account"],
    [{ repo: "me/app", account: "a;rm" }, {}, "invalid-account"],
    [{ repo: "me/app", account: "nobody" }, {}, "unknown-account"],
  ])("refuses %o before touching anything", async (args, options, code) => {
    const { log, deps } = fake(options);
    await expect(cloneProject(args, deps)).rejects.toMatchObject({ code });
    expect(log).toEqual([]);
  });

  it.each(["clone", "record", "record-refused"])(
    "removes the folder when %s fails",
    async (fails) => {
      const { log, deps } = fake({ fails });
      await expect(cloneProject({ repo: "me/app", account: "me" }, deps)).rejects.toMatchObject({
        code: "clone-failed",
      });
      expect(log.at(-1)).toBe("rm /root/projects/.app.cloning");
    },
  );

  it("removes the folder when the config refuses it", async () => {
    const { log, deps } = fake({ fails: "add" });
    await expect(cloneProject({ repo: "me/app" }, deps)).rejects.toThrow("add failed");
    expect(log.at(-1)).toBe("rm /root/projects/app");
  });
});

// Real git and the real record, against a gh with no network.
describe.skipIf(process.platform === "win32")("accounts, as git sees them", () => {
  const homes: string[] = [];
  afterAll(() => {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  });

  function machine() {
    const home = mkdtempSync(join(tmpdir(), "phone-clone-"));
    homes.push(home);
    mkdirSync(join(home, "bin"));
    copyFileSync(
      fileURLToPath(new URL("../test/fake-gh.mjs", import.meta.url)),
      join(home, "bin/gh"),
    );
    chmodSync(join(home, "bin/gh"), 0o755);
    const state = join(home, "gh.json");
    const signedIn = (logins: string[], active: string) =>
      writeFileSync(
        state,
        JSON.stringify({ accounts: logins.map((login) => ({ login, active: login === active })) }),
      );
    const env = {
      PATH: `${join(home, "bin")}:${process.env["PATH"]}`,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      GIT_CONFIG_NOSYSTEM: "1",
      FAKE_GH_STATE: state,
    };
    const root = join(home, "projects");
    const deps = {
      ...githubTools({ env, cwd: home, githubAccounts, setRepoGithubUser }),
      root,
      projects: () => ({}),
      exists: existsSync,
      mkdir: (p: string) => mkdirSync(p, { recursive: true }),
      rm: (p: string) => rmSync(p, { recursive: true, force: true }),
      rename: renameSync,
      add: async () => ({ through: "file" }),
    };
    const password = (folder: string) => {
      const answer = execFileSync("git", ["-C", join(root, folder), "credential", "fill"], {
        env,
        input: "protocol=https\nhost=github.com\n\n",
        encoding: "utf8",
      });
      return /^password=(.*)$/m.exec(answer)?.[1];
    };
    return { home, state, env, root, deps, signedIn, password };
  }

  it("keeps the only account after a second one signs in and becomes active", async () => {
    const { deps, signedIn, password } = machine();
    signedIn(["alice"], "alice");
    await cloneProject({ repo: "o/one" }, deps);
    signedIn(["alice", "bob"], "bob");
    expect(password("one")).toBe("token-alice");
  });

  it("refuses a second clone of the same name while the first one runs", async () => {
    const { root, deps, signedIn } = machine();
    signedIn(["alice"], "alice");
    const both = await Promise.allSettled([
      cloneProject({ repo: "o/one" }, deps),
      cloneProject({ repo: "o/one" }, deps),
    ]);
    // Each asks GitHub before it takes the lock, so either may be the one that gets it.
    expect(both.filter((entry) => entry.status === "fulfilled")).toHaveLength(1);
    expect(both.find((entry) => entry.status === "rejected")).toMatchObject({
      reason: { code: "busy" },
    });
    expect(readdirSync(root)).toEqual(["one"]);
  });

  it("takes over the lock of a clone that died", async () => {
    const { root, deps, signedIn } = machine();
    signedIn(["alice"], "alice");
    mkdirSync(root);
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(join(root, ".one.cloning.lock"), String(dead));
    await cloneProject({ repo: "o/one" }, deps);
    expect(readdirSync(root)).toEqual(["one"]);
  });

  it("asks for each repository's own token, whatever gh's active account is", async () => {
    const { home, state, root, deps, signedIn, password } = machine();
    const accounts = (active: string) => signedIn(["alice", "bob"], active);
    accounts("alice");
    // bob is not active; the second clone names nobody and so takes alice.
    await cloneProject({ repo: "o/one", account: "bob" }, deps);
    await cloneProject({ repo: "o/two" }, deps);

    for (const active of ["alice", "bob"]) {
      accounts(active);
      expect([password("one"), password("two")]).toEqual(["token-bob", "token-alice"]);
    }
    expect(readFileSync(`${state}.log`, "utf8")).toBe("token-bob\ntoken-alice\n");
    // The global helper gh sets up is there, and does not win.
    expect(readFileSync(join(home, ".gitconfig"), "utf8")).toContain("git-credential");
    for (const file of ["one/.git/config", "two/.git/config"]) {
      expect(readFileSync(join(root, file), "utf8")).not.toContain("token-");
    }
  });
});
