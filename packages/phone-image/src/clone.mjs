// `project clone`: a GitHub repository into /root/projects, signed in as gh is, and into the
// config. GitHub only, and by address only: nothing given here may reach git or gh as an option.
// The repository records which account cloned it, even when it is the only one: a second sign-in
// becomes gh's active account, and this project must not start pushing as that one.
import { execFile } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const REPO =
  /^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9_-]{0,38})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** The rule of platform's github-account.ts, which does not export it. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/;

const failure = (code, message) => Object.assign(new Error(message), { code });

export function parseRepo(text) {
  const [, owner, repo] = REPO.exec(text) ?? [];
  if (!repo || repo.startsWith("-") || repo === "." || repo === "..") {
    throw failure("invalid-repo", "Give owner/repo or an https://github.com/owner/repo address");
  }
  return { owner, repo };
}

/** Whether the clone that wrote this lock still runs; its number may be another program's by now. */
function running(lock) {
  let pid;
  try {
    pid = Number(readFileSync(lock, "utf8"));
    if (!(pid > 0)) return false;
    if (pid === process.pid) return true;
    process.kill(pid, 0);
  } catch (error) {
    return error.code === "EPERM";
  }
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("clone");
  } catch {
    return true;
  }
}

/** Held until the returned function is called; undefined while another clone holds it. */
function takeLock(path) {
  if (running(path)) return undefined;
  rmSync(path, { force: true });
  try {
    writeFileSync(path, String(process.pid), { flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST") return undefined;
    throw error;
  }
  return () => rmSync(path, { force: true });
}

/**
 * gh and git, never waiting for an answer: nobody can type one into a one-shot command.
 * githubAccounts and setRepoGithubUser are @jarvis/platform's, so the record is the one Jarvis
 * itself writes. A token is only ever handed to a child in GH_TOKEN, and never `gh auth switch`.
 */
export function githubTools({ env, cwd, githubAccounts, setRepoGithubUser }) {
  const quiet = { ...env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" };
  const gh = (args, token) =>
    new Promise((resolve, reject) => {
      const options = {
        env: token === undefined ? quiet : { ...quiet, GH_TOKEN: token },
        maxBuffer: 16 * 1024 * 1024,
      };
      execFile("gh", args, options, (error, out, errors) => {
        if (!error) return resolve(out);
        const said = String(errors).trim().split("\n").slice(-3).join(" ") || "gh failed";
        reject(new Error(token ? said.replaceAll(token, "***") : said));
      });
    });
  return {
    lock: takeLock,
    accounts: () => githubAccounts(quiet, cwd),
    token: async (login) =>
      (await gh(["auth", "token", "--hostname", "github.com", "--user", login])).trim(),
    clone: (address, folder, token) => gh(["repo", "clone", address, folder], token),
    record: (folder, login) => setRepoGithubUser(folder, login, quiet),
    // So that a later push or pull asks gh. A recorded repository's own helper comes first.
    setupGit: () => gh(["auth", "setup-git", "--hostname", "github.com"]),
  };
}

/** The account to clone as and record. */
async function chooseAccount(wanted, deps) {
  if (wanted !== undefined && !LOGIN.test(wanted)) {
    throw failure("invalid-account", "Not a GitHub login");
  }
  const accounts = await deps.accounts();
  if (!accounts?.length) {
    throw failure("not-signed-in", "Sign in first: run `gh auth login` in a terminal");
  }
  if (wanted !== undefined) {
    const found = accounts.find((a) => a.login.toLowerCase() === wanted.toLowerCase());
    if (!found) throw failure("unknown-account", `gh is not signed in as ${wanted}`);
    return found.login;
  }
  if (accounts.length === 1) return accounts[0].login;
  const active = accounts.find((a) => a.active);
  if (!active) throw failure("unknown-account", "Say which account with --account <login>");
  return active.login;
}

/** deps: githubTools() and root, projects() → the config's map, exists, mkdir, rm, rename, add. */
export async function cloneProject({ repo: spec, name, account }, deps) {
  const { owner, repo } = parseRepo(spec);
  const project = name ?? repo;
  if (!NAME.test(project)) {
    throw failure("invalid-name", "A name starts with a letter or digit, then . _ - are allowed");
  }
  const path = join(deps.root, project);
  if (deps.exists(path)) throw failure("exists", `${path} already exists`);
  if (Object.hasOwn(deps.projects(), project)) {
    throw failure("exists", `A project called ${project} already exists`);
  }
  const login = await chooseAccount(account, deps);
  const token = await deps.token(login);
  // Under another name until whole, so a clone cut short does not block the next try.
  const partial = join(deps.root, `.${project}.cloning`);
  deps.mkdir(deps.root);
  // Two at once would delete each other's folder.
  const unlock = deps.lock(`${partial}.lock`);
  if (!unlock) throw failure("busy", `${project} is already being cloned`);
  try {
    deps.rm(partial);
    await deps.clone(`https://github.com/${owner}/${repo}.git`, partial, token);
    if (!(await deps.record(partial, login))) {
      throw new Error("The account could not be recorded in the repository");
    }
    deps.rename(partial, path);
  } catch (error) {
    deps.rm(partial);
    throw failure("clone-failed", error.message);
  } finally {
    unlock();
  }
  let added;
  try {
    added = await deps.add(project, path);
  } catch (error) {
    deps.rm(path);
    throw error;
  }
  await deps.setupGit();
  return { name: project, path, through: added.through, account: login };
}
