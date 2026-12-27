// Two accounts on github.com, chosen per repository. `gh` has one "active"
// account for the whole machine, so switching it would change what another
// project pushes as. The repository records a login; git asks a helper for that
// account's token when it needs one, and Jarvis's own `gh` calls get GH_TOKEN.
// No token is ever written to a file.
import { spawn } from "node:child_process";

export const GITHUB_ACCOUNT_KEY = "jarvis.githubUser";
const HELPER_KEY = "credential.https://github.com.helper";
/** GitHub's own rule, and what makes the helper's shell text safe. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

type Run = { code: number; stdout: string };

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((done, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    const timer = setTimeout(() => child.kill(), 30_000);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, stdout });
    });
  });
}

/** The accounts `gh` is signed in to on github.com. Undefined without `gh`. */
export async function githubAccounts(
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<{ login: string; active: boolean }[] | undefined> {
  try {
    const status = await run("gh", ["auth", "status", "--json", "hosts"], cwd, env);
    const parsed = JSON.parse(status.stdout) as {
      hosts?: Record<string, { login?: unknown; active?: unknown }[]>;
    };
    return (parsed.hosts?.["github.com"] ?? []).flatMap((entry) =>
      typeof entry.login === "string" && LOGIN.test(entry.login)
        ? [{ login: entry.login, active: entry.active === true }]
        : [],
    );
  } catch {
    return undefined;
  }
}

export async function repoGithubUser(cwd: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  try {
    const result = await run("git", ["config", "--local", "--get", GITHUB_ACCOUNT_KEY], cwd, env);
    const login = result.stdout.trim();
    return result.code === 0 && LOGIN.test(login) ? login : null;
  } catch {
    return null;
  }
}

/** Records the account in the repository, or with null forgets it. */
export async function setRepoGithubUser(
  cwd: string,
  login: string | null,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  if (login !== null && !LOGIN.test(login)) return false;
  const config = (...args: string[]) => run("git", ["config", "--local", ...args], cwd, env);
  // Exit 5 is "no such key", which is what unsetting an absent one says.
  await config("--unset-all", GITHUB_ACCOUNT_KEY);
  await config("--unset-all", HELPER_KEY);
  if (login === null) return true;
  const helper = `!f() { test "$1" = get || return 0; echo username=${login}; echo "password=$(gh auth token --hostname github.com --user ${login})"; }; f`;
  // The empty entry drops helpers from the global config, such as gh's own,
  // which would answer with the active account.
  for (const args of [
    [GITHUB_ACCOUNT_KEY, login],
    ["--add", HELPER_KEY, ""],
    ["--add", HELPER_KEY, helper],
  ]) {
    if ((await config(...args)).code !== 0) return false;
  }
  return true;
}

/** What Jarvis's own `gh` runs with in `cwd`. Rejects rather than falling back
 *  to the active account when the chosen one has no token. */
export async function githubTokenEnv(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ GH_TOKEN?: string }> {
  const login = await repoGithubUser(cwd, env);
  if (login === null) return {};
  const result = await run(
    "gh",
    ["auth", "token", "--hostname", "github.com", "--user", login],
    cwd,
    env,
  );
  const token = result.stdout.trim();
  if (result.code !== 0 || token === "") {
    throw new Error(`gh: not logged in to github.com as ${login} (run gh auth login)`);
  }
  return { GH_TOKEN: token };
}
