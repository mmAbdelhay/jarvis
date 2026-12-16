import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runFixtureGit } from "./git.js";

export interface FixtureRepo {
  readonly dir: string;
  git(args: readonly string[]): Promise<string>;
  /** Writes the files and commits them. Returns the new commit SHA. */
  commit(message: string, files: Record<string, string>, author?: FixtureAuthor): Promise<string>;
  /** Creates a branch at HEAD and checks it out. */
  branch(name: string): Promise<void>;
  checkout(ref: string): Promise<void>;
  /** Always a merge commit, the method the tracked repos use. */
  merge(ref: string, message?: string): Promise<string>;
  /** `cherry-pick -x`, like the tracker's copy route. Returns the new commit SHA. */
  cherryPick(sha: string): Promise<string>;
  branches(): Promise<string[]>;
  dispose(): Promise<void>;
}

export interface FixtureAuthor {
  name: string;
  email: string;
}

const DEFAULT_AUTHOR: FixtureAuthor = { name: "Fixture Dev", email: "dev@fixture.test" };
const EPOCH = Date.parse("2026-01-01T09:00:00Z") / 1000;

export interface FixtureRepoOptions {
  initialBranch?: string;
  /** Author and committer date of each git call. Without it, fixed dates from 2026-01-01. */
  clock?: () => Date;
  /** Where the repo's own temp directory goes. Defaults to the system temp directory. */
  parentDirectory?: string;
}

/** Throwaway git repo for scenario tests. Fixed, advancing commit dates keep SHAs reproducible. */
export const createFixtureRepo = async (options: FixtureRepoOptions = {}): Promise<FixtureRepo> => {
  const dir = await mkdtemp(join(options.parentDirectory ?? tmpdir(), "tracker-fixture-"));
  const globalConfig = join(dir, ".fixture-gitconfig");
  const workTree = join(dir, "repo");
  await mkdir(workTree);
  await writeFile(
    globalConfig,
    `[user]\n\tname = ${DEFAULT_AUTHOR.name}\n\temail = ${DEFAULT_AUTHOR.email}\n[commit]\n\tgpgsign = false\n`,
  );

  let tick = 0;
  const { clock } = options;
  const nextDate = () =>
    clock === undefined
      ? `@${EPOCH + 60 * tick++} +0000`
      : `@${Math.floor(clock().getTime() / 1000)} +0000`;

  const git = (args: readonly string[], author: FixtureAuthor = DEFAULT_AUTHOR) => {
    const date = nextDate();
    return runFixtureGit(args, {
      cwd: workTree,
      globalConfig,
      baseEnvironment: {
        ...process.env,
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: author.name,
        GIT_COMMITTER_EMAIL: author.email,
        GIT_COMMITTER_DATE: date,
      },
    });
  };
  const head = () => git(["rev-parse", "HEAD"]);

  await git(["init", "--quiet", `--initial-branch=${options.initialBranch ?? "master"}`]);

  return {
    dir: workTree,
    git: (args) => git(args),
    async commit(message, files, author) {
      await Promise.all(
        Object.entries(files).map(async ([path, content]) => {
          const file = join(workTree, path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, content);
        }),
      );
      await git(["add", "--all"]);
      await git(["commit", "--quiet", "--allow-empty", "-m", message], author);
      return head();
    },
    async branch(name) {
      await git(["switch", "--quiet", "-c", name]);
    },
    async checkout(ref) {
      await git(["switch", "--quiet", ref]);
    },
    async merge(ref, message) {
      await git(["merge", "--quiet", "--no-ff", "-m", message ?? `Merge ${ref}`, ref]);
      return head();
    },
    async cherryPick(sha) {
      await git(["cherry-pick", "-x", sha]);
      return head();
    },
    async branches() {
      const output = await git(["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
      return output.split("\n").filter(Boolean).sort();
    },
    async dispose() {
      await rm(dir, { recursive: true, force: true });
    },
  };
};
