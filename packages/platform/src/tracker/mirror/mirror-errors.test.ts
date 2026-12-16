import { describe, expect, it } from "vitest";

import { GitError } from "../git/run.js";

import { classifyFetchError, findCaseCollisions, MirrorError } from "./mirror-errors.js";

const fetchArgs = ["--git-dir=/data/mirrors/repo-1.git", "fetch", "--prune", "origin"];

const failure = (stderr: string) => new GitError(fetchArgs, 1, stderr);

// Shapes git prints on a case-insensitive filesystem with the files ref backend.
const LOCK_FILE_EXISTS = [
  "From github.com:acme/backend",
  " * [new branch]      Hotfix/a   -> Hotfix/a",
  "error: cannot lock ref 'refs/heads/hotfix/a': Unable to create '/Users/me/Library/Application Support/pr-tracker/mirrors/repo-1.git/refs/heads/hotfix/a.lock': File exists.",
  "",
  "Another git process seems to be running in this repository, e.g.",
  " ! [new branch]      hotfix/a   -> hotfix/a  (unable to update local ref)",
  "error: some local refs could not be updated; try running\n 'git remote prune origin' to remove any old, conflicting branches",
].join("\n");

const REF_EXISTS = [
  "error: cannot lock ref 'refs/heads/Release/1.2': 'refs/heads/release/1.2' exists; cannot create 'refs/heads/Release/1.2'",
  " ! [new branch]      Release/1.2 -> Release/1.2  (unable to update local ref)",
].join("\n");

// A real directory/file conflict on any filesystem: names differ by more than case.
const DIRECTORY_CONFLICT = [
  "error: cannot lock ref 'refs/heads/feature/a': 'refs/heads/feature' exists; cannot create 'refs/heads/feature/a'",
  " ! [new branch]      feature/a  -> feature/a  (unable to update local ref)",
].join("\n");

// git 2.39-2.44 opening a mirror that git 2.45+ created with reftable.
const UNKNOWN_EXTENSION = "fatal: unknown repository extension found:\n\trefstorage\n";
const UNKNOWN_EXTENSIONS =
  "fatal: unknown repository extensions found:\n\trefstorage\n\tobjectformat\n";

const SSH_DENIED =
  "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n";

const REPOSITORY_NOT_FOUND =
  "ERROR: Repository not found.\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n";

describe("findCaseCollisions", () => {
  it("pairs a ref that failed to lock with its other-case twin from the summary", () => {
    expect(findCaseCollisions(LOCK_FILE_EXISTS)).toEqual([
      "refs/heads/Hotfix/a",
      "refs/heads/hotfix/a",
    ]);
  });

  it('reads both names from an "exists; cannot create" line', () => {
    expect(findCaseCollisions(REF_EXISTS)).toEqual([
      "refs/heads/Release/1.2",
      "refs/heads/release/1.2",
    ]);
  });

  it("finds nothing for a directory/file conflict", () => {
    expect(findCaseCollisions(DIRECTORY_CONFLICT)).toEqual([]);
  });

  it("finds nothing when the twin did not fail to lock", () => {
    const summaryOnly = [
      " * [new branch]      Hotfix/a   -> Hotfix/a",
      " * [new branch]      hotfix/a   -> hotfix/a",
    ].join("\n");
    expect(findCaseCollisions(summaryOnly)).toEqual([]);
  });
});

describe("classifyFetchError", () => {
  it.each([LOCK_FILE_EXISTS, REF_EXISTS])("classifies a case collision", (stderr) => {
    const error = classifyFetchError(failure(stderr));
    expect(error).toBeInstanceOf(MirrorError);
    expect(error.kind).toBe("case-collision");
    expect(error.collidingRefs).toHaveLength(2);
    expect(error.message).toContain("differ only in case");
    expect(error.message).toContain("2.45");
    expect(error.message).toContain("rebuild the mirror");
  });

  it.each([UNKNOWN_EXTENSION, UNKNOWN_EXTENSIONS])(
    "classifies a mirror made by a newer git",
    (stderr) => {
      const error = classifyFetchError(failure(stderr));
      expect(error.kind).toBe("unsupported-format");
      expect(error.message).toMatch(/newer git.*Rebuild the mirror or update git/u);
    },
  );

  it("classifies a timeout", () => {
    const gitError = new GitError(fetchArgs, null, "early output", { timeoutMilliseconds: 500 });
    const error = classifyFetchError(gitError);
    expect(error.kind).toBe("timeout");
    expect(error.message).toContain("timed out");
  });

  it.each([
    SSH_DENIED,
    "Permission denied (publickey).\r\nfatal: Could not read from remote repository.\n",
    "git@github-work: Permission denied (publickey,password).\nfatal: Could not read from remote repository.\n",
    "git@host: Permission denied (keyboard-interactive,publickey).\n",
    "Warning: Permanently added 'github.com' (ED25519) to the list of known hosts.\r\ngit@github.com: Permission denied (publickey).\r\nfatal: Could not read from remote repository.\n",
    // GitHub's answer to a key on the wrong account for a private repo.
    REPOSITORY_NOT_FOUND,
    "ERROR: Repository not found.\r\nfatal: Could not read from remote repository.\r\n",
    "Warning: Permanently added 'github.com' (ED25519) to the list of known hosts.\r\nERROR: Repository not found.\r\nfatal: Could not read from remote repository.\n",
  ])("classifies a key that cannot reach the repo", (stderr) => {
    const gitError = failure(stderr);
    const error = classifyFetchError(gitError);
    expect(error.kind).toBe("ssh-denied");
    expect(error.message).toContain("can't reach");
    expect(error.message).toContain("run the repo check again in Settings → Tracker");
    expect(error.gitError).toBe(gitError);
  });

  it("a timeout stays a timeout whatever came before it", () => {
    const gitError = new GitError(fetchArgs, null, SSH_DENIED, { timeoutMilliseconds: 500 });
    expect(classifyFetchError(gitError).kind).toBe("timeout");
  });

  it.each([
    // A local file problem, a host that takes no keys, and text that only mentions the words.
    "error: cannot open '.git/FETCH_HEAD': Permission denied\n",
    'Load key "/home/jane/.ssh/id_ed25519": Permission denied\ngit@github.com: Connection closed\n',
    "git@host: Permission denied (password).\nfatal: Could not read from remote repository.\n",
    "remote: Permission to acme/backend.git denied to jane-work.\nfatal: unable to access the remote: The requested URL returned error: 403\n",
    "remote: Permission denied (publickey).\nfatal: Could not read from remote repository.\n",
    "fatal: '/srv/Permission denied (publickey).git' does not appear to be a git repository\n",
    // A server hook, HTTPS's own wording, a path, and the words inside a longer line.
    "remote: ERROR: Repository not found.\nfatal: Could not read from remote repository.\n",
    "remote: Repository not found.\nfatal: repository 'https://github.com/acme/backend.git/' not found\n",
    "fatal: '/srv/ERROR: Repository not found..git' does not appear to be a git repository\n",
    "hook said ERROR: Repository not found.\n",
    "ERROR: Repository not found. Ask an admin.\n",
    "error: repository not found.\n",
  ])("does not read other text as a key that cannot reach the repo", (stderr) => {
    expect(classifyFetchError(failure(stderr)).kind).toBe("failed");
  });

  it.each([
    DIRECTORY_CONFLICT,
    // Another extension is not about the ref format.
    "fatal: unknown repository extension found:\n\tworktreeconfig2\n",
  ])("classifies anything else as failed and keeps the git error", (stderr) => {
    const gitError = failure(stderr);
    const error = classifyFetchError(gitError);
    expect(error.kind).toBe("failed");
    expect(error.message).toBe(gitError.message);
    expect(error.gitError).toBe(gitError);
    expect(error.gitError.stderr).toBe(stderr);
    expect(error.cause).toBe(gitError);
  });
});
