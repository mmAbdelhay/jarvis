// copy:* — moving a project between the laptop's core and the phone's, through
// the phone app, as git bundles. One service in both cores. What arrives goes
// to refs/jarvis/<other device>/<branch>: a checked-out branch, the working
// tree and the index are changed only by copy:take, on the user's own call.
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { parseUnifiedDiff, type GitFileDiff } from "@jarvis/core";
import {
  arrivedRefs,
  createBundle,
  currentBranch,
  githubAccounts,
  hasObject,
  headSha,
  ignoredSettingsFiles,
  initRepo,
  isAncestor,
  isComplete,
  isRefName,
  isSha,
  isWithin,
  localBranches,
  localTags,
  mergeConflicts,
  openSafeGit,
  originUrl,
  phoneOrigin,
  repoGithubUser,
  SAFE_DIFF,
  type SafeGit,
  setRepoGithubUser,
  usedGithubUser,
  shareableOrigin,
  unbundle,
  workingChanges,
  worktrees,
} from "@jarvis/platform";
import {
  COPY_CHUNK_BYTES,
  MAX_BUNDLE_BYTES,
  MAX_COPY_BRANCHES,
  MAX_COPY_HAVES,
  MAX_COPY_TAGS,
  type CopyArrived,
  type CopyAgent,
  type CopyArrivedBranch,
  type CopyBranchResult,
  type CopyChunk,
  type CopyFile,
  type CopyAccounts,
  type CopyIdentity,
  type CopyInfo,
  type CopyOffer,
  type CopyPhoneAgent,
  type CopyReceived,
  type CopyReceiveStart,
  type CopyRef,
  type CopyResult,
  type CopyState,
  type CopyTaken,
  type CopyWork,
} from "@jarvis/wire";
import type { JarvisConfig } from "./config.js";
import {
  answer,
  byteCount,
  checkAccess,
  chunk,
  type CopyContext,
  createExclusive,
  type Exclusive,
  isSha256,
  ownerOf,
  projectName,
  projectPath,
  record,
  refuse,
  text,
} from "./copy-common.js";
import {
  createPhoneAgent,
  isSafeAgentId,
  phoneAgents,
  PLAIN_AGENT,
  projectAgent,
} from "./copy-agents.js";
import type { Transfers } from "./copy-transfers.js";
import type { Origin } from "./dispatch.js";
import { MESSAGES } from "./messages.js";

export const PHONE_PROJECTS_ROOT = "/root/projects";
const MAX_DIFF_BYTES = 2_000_000;
const MAX_LISTED_COMMITS = 50;
const MAX_LISTED_FILES = 500;

export type ProjectCopyDeps = CopyContext & {
  transfers: Transfers;
  /** The login shell's PATH, read per call. */
  env(): NodeJS.ProcessEnv;
  writeConfig(
    update: (current: JarvisConfig) => JarvisConfig,
  ): Promise<{ ok: true } | { ok: false; detail: string }>;
  projectsRoot?: string;
  /** Shared with work-move.ts, which changes the same projects. */
  exclusive?: Exclusive;
  /** Where the phone's per-account folders and wrappers go. */
  home: string;
};

/** In a folder set aside beside the projects: which project it is for. */
const NOTE = "jarvis.json";
/** In a first copy until the config lists it: the same, so that what a kill
 *  left there can be told from a folder of the user's. */
const COPYING = ".git/jarvis-copying";

/** Saved copies of unfinished changes (work-move.ts): out/<id>, in/<from>/<id>, saved/<id> and
 *  moved/<id>. No branch, and not work a branch has. */
export const WORK_REFS = "refs/jarvis-work/";
export const isWorkId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{16}$/.test(value);

type Incoming = {
  project: string;
  from: string;
  branches: CopyRef[];
  tags: CopyRef[];
  currentBranch: string | null;
  origin: string | null;
  identity: CopyIdentity;
  agent: CopyAgent | null;
  githubUser: string | null;
  work: CopyWork | null;
};

function workArg(value: unknown): CopyWork | null {
  if (value === undefined || value === null) return null;
  const { id, sha } = record(value);
  if (!isWorkId(id) || !isSha(sha)) refuse("invalid");
  return { id, sha };
}

export type ProjectCopy = ReturnType<typeof createProjectCopy>;

/** A folder or ref segment from a name someone else chose. */
function safeName(name: string, fallback: string): string {
  const safe = name
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+/, "")
    .slice(0, 64)
    .replace(/[-.]+$/, "")
    .replace(/\.lock$/i, "");
  return safe === "" ? fallback : safe;
}

function refList(value: unknown, max: number): CopyRef[] {
  if (!Array.isArray(value)) refuse("invalid");
  if (value.length > max) refuse("too-large");
  return value.map((entry) => {
    const { name, sha } = record(entry);
    if (!isSha(sha)) refuse("invalid");
    return { name: text(name, 200), sha };
  });
}

function fromName(value: unknown): string {
  const from = text(value, 80);
  if (from !== safeName(from, "")) refuse("invalid");
  return from;
}

/** A value git can commit as, or null. */
function identityValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ||
    trimmed.length > 200 ||
    trimmed.startsWith("-") ||
    /\p{Cc}/u.test(trimmed)
    ? null
    : trimmed;
}

/** What git would commit as in this repository, includeIf and all. */
async function identityOf(git: SafeGit): Promise<CopyIdentity> {
  const get = async (key: string) => {
    const found = await git.run(["config", "--get", key]);
    return found.code === 0 ? identityValue(found.stdout) : null;
  };
  return { name: await get("user.name"), email: await get("user.email") };
}

/** Only where the copy has none of its own. */
async function setIdentity(git: SafeGit, identity: CopyIdentity): Promise<void> {
  for (const [key, value] of [
    ["user.name", identity.name],
    ["user.email", identity.email],
  ] as const) {
    if (value === null) continue;
    if ((await git.run(["config", "--local", "--get", key])).code === 0) continue;
    await git.out(["config", "--local", key, value]);
  }
}

/** Set once somebody chose the account on the phone, "no account" included. */
const ACCOUNT_CHOSEN = "jarvis.githubUserChosen";

/** The laptop's account for this project, unless the copy has one or its owner chose. Recorded
 *  even while it is not signed in here: a push then fails and names it, instead of going out as
 *  another account. */
async function setAccountOnce(
  git: SafeGit,
  login: string | null,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (login === null || (await repoGithubUser(git.root, env)) !== null) return;
  if ((await git.run(["config", "--local", "--get", ACCOUNT_CHOSEN])).code === 0) return;
  await setRepoGithubUser(git.root, login, env);
}

/** Only id, name and kind are read, whatever else was sent. */
function agentArg(value: unknown): CopyAgent | null {
  if (value === undefined || value === null) return null;
  const { id, name, kind } = record(value);
  if (kind !== "claude" && kind !== "copilot" && kind !== "codex" && kind !== "other") {
    refuse("invalid");
  }
  return { id: text(id, 128), name: text(name, 128), kind };
}

async function branchName(git: SafeGit, value: unknown): Promise<string> {
  if (!(await isRefName(git, value))) refuse("invalid");
  return value as string;
}

async function setRef(git: SafeGit, ref: string, sha: string): Promise<void> {
  await git.out(["update-ref", ref, sha]);
}

/** Whether two ref names cannot both exist: one is a folder of the other, or
 *  they are one file on a disk that ignores case. */
function clashes(a: string, b: string): boolean {
  const [one, two] = [a, b].map((name) => name.normalize("NFC").toLowerCase()) as [string, string];
  return one === two || one.startsWith(`${two}/`) || two.startsWith(`${one}/`);
}

/** Gives arrived work that loses its name another one, unless a local branch
 *  has it. The new name has no "/", and part of the commit's own name. */
async function keepArrived(git: SafeGit, from: string, name: string, sha: string) {
  const holding = await git.out(["for-each-ref", `--contains=${sha}`, "refs/heads/"]);
  if (holding.trim() !== "") return;
  // Cut by bytes: it becomes a file name.
  const flat = Buffer.from(name.replaceAll("/", "-")).subarray(0, 150).toString();
  for (const length of [7, 12, sha.length]) {
    const ref = `refs/jarvis/${from}/${flat.replace(/\uFFFD$/, "")}-${sha.slice(0, length)}`;
    if ((await resolveRef(git, ref)) === sha) return;
    // Written only where there is none: "" is the old value.
    if ((await git.run(["update-ref", ref, sha, ""])).code === 0) return;
  }
  refuse("failed", { detail: `could not keep ${name}` });
}

/** Points refs/jarvis/<from>/<name> at `sha`. Nothing that arrived earlier and
 *  was not taken is lost by it. `arrived` is this sender's list, kept up. */
async function setArrived(
  git: SafeGit,
  from: string,
  { name, sha }: CopyRef,
  arrived: Map<string, string>,
): Promise<string> {
  const ref = `refs/jarvis/${from}/${name}`;
  for (const [other, old] of [...arrived]) {
    if (!clashes(other, name)) continue;
    if (old !== sha && !(await isAncestor(git, old, sha))) {
      await keepArrived(git, from, other, old);
    }
    if (other === name) continue;
    await git.out(["update-ref", "-d", `refs/jarvis/${from}/${other}`, old]);
    arrived.delete(other);
  }
  await setRef(git, ref, sha);
  arrived.set(name, sha);
  return ref;
}

async function resolveRef(git: SafeGit, ref: string): Promise<string | undefined> {
  const found = await git.run(["rev-parse", "-q", "--verify", ref]);
  return found.code === 0 ? found.stdout.trim() : undefined;
}

/** Commits that exist nowhere but here: not on origin, not on the laptop. */
async function unsentCount(git: SafeGit): Promise<number> {
  const count = await git.out([
    "rev-list",
    "--count",
    `--exclude=${WORK_REFS}*`,
    "--all",
    "--not",
    "--glob=refs/remotes/origin",
    "--glob=refs/jarvis",
    "--glob=refs/jarvis-sent",
    "--",
  ]);
  return Number(count.trim());
}

/** Records that the laptop has `sha` and everything behind it. */
async function markSent(git: SafeGit, sha: string): Promise<boolean> {
  const commit = await resolveRef(git, `${sha}^{commit}`);
  if (commit === undefined) return false;
  await setRef(git, `refs/jarvis-sent/${commit}`, commit);
  return true;
}

async function changedFiles(git: SafeGit, base: string, sha: string): Promise<CopyFile[]> {
  const statuses = (await git.out([...SAFE_DIFF, "--name-status", "-z", base, sha, "--"])).split(
    "\0",
  );
  const counts = (await git.out([...SAFE_DIFF, "--numstat", "-z", base, sha, "--"])).split("\0");
  const byPath = new Map<string, [number, number]>();
  for (const line of counts) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(line);
    if (match === null) continue;
    byPath.set(match[3] as string, [Number(match[1]) || 0, Number(match[2]) || 0]);
  }
  const files: CopyFile[] = [];
  for (let index = 0; index + 1 < statuses.length; index += 2) {
    const path = statuses[index + 1] as string;
    const [insertions, deletions] = byPath.get(path) ?? [0, 0];
    const status = statuses[index] as CopyFile["status"];
    files.push({ path, status, insertions, deletions });
  }
  return files.slice(0, MAX_LISTED_FILES);
}

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

type Note = { project: string; path: string };

async function readNote(file: string): Promise<Note | undefined> {
  try {
    const { project, path } = JSON.parse(await readFile(file, "utf8")) as Partial<Note>;
    return typeof project === "string" && typeof path === "string" ? { project, path } : undefined;
  } catch {
    return undefined;
  }
}

/** Deletes a folder that was set aside, its note last: it says it is ours. */
async function clearAside(dir: string): Promise<void> {
  await rm(join(dir, "project"), { recursive: true, force: true });
  await rm(dir, { recursive: true, force: true });
}

async function describeArrived(
  git: SafeGit,
  name: string,
  sha: string,
  head: string,
): Promise<CopyArrivedBranch> {
  const slash = name.indexOf("/");
  const containing = await git.out(["for-each-ref", `--contains=${sha}`, "refs/heads/"]);
  const ahead = Number((await git.out(["rev-list", "--count", `${head}..${sha}`, "--"])).trim());
  const item: CopyArrivedBranch = {
    from: name.slice(0, slash),
    branch: name.slice(slash + 1),
    sha,
    ref: `refs/jarvis/${name}`,
    merged: containing.trim() !== "",
    ahead,
    commits: [],
    files: [],
    conflicts: false,
    conflictFiles: [],
  };
  if (ahead === 0) return item;
  const log = await git.out([
    "log",
    "-n",
    String(MAX_LISTED_COMMITS),
    "--format=%H%x00%an%x00%ct%x00%s",
    "-z",
    `${head}..${sha}`,
    "--",
  ]);
  const fields = log.split("\0");
  for (let index = 0; index + 3 < fields.length; index += 4) {
    item.commits.push({
      sha: fields[index] as string,
      author: fields[index + 1] as string,
      at: Number(fields[index + 2]) * 1000,
      subject: (fields[index + 3] as string).slice(0, 200),
    });
  }
  const base = await git.run(["merge-base", head, sha]);
  item.files = await changedFiles(git, base.code === 0 ? base.stdout.trim() : head, sha);
  const conflicts = await mergeConflicts(git, head, sha);
  item.conflicts = conflicts !== null;
  item.conflictFiles = (conflicts ?? []).slice(0, MAX_LISTED_FILES);
  return item;
}

export function createProjectCopy(deps: ProjectCopyDeps) {
  const root = deps.projectsRoot ?? PHONE_PROJECTS_ROOT;
  const exclusive = deps.exclusive ?? createExclusive();
  const offering = new Map<string, Promise<CopyOffer>>();

  /** A folder beside the projects, on their disk, whose "project" is renamed
   *  into place or was renamed out of it. */
  async function setAside(kind: "incoming" | "removing", note: Note) {
    const dir = await mkdtemp(join(root, `.${kind}-`));
    await writeFile(join(dir, NOTE), JSON.stringify(note));
    return { dir, folder: join(dir, "project") };
  }

  /** What a killed core left. Only folders with our note are touched. */
  async function recover(): Promise<void> {
    for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      const kind = /^\.(incoming|removing)-[A-Za-z0-9]{6}$/.exec(entry.name)?.[1];
      if (kind === undefined || !entry.isDirectory()) continue;
      const dir = join(root, entry.name);
      const note = await readNote(join(dir, NOTE));
      if (note === undefined) {
        // Killed before the note was written; refused when anything is in it.
        await rmdir(dir).catch(() => undefined);
        continue;
      }
      // Still listed: the removal was never saved, so the project goes back.
      if (kind === "removing" && projectPath(deps, note.project) === note.path) {
        const folder = join(dir, "project");
        if ((await exists(folder)) && !(await exists(note.path))) {
          const back = await rename(folder, note.path).then(
            () => true,
            () => false,
          );
          if (!back) continue;
        }
      }
      // Not waited for: deleting a large project takes long on a phone.
      void clearAside(dir).catch(() => undefined);
    }
    for (const path of Object.values(deps.config().projects)) {
      if (isWithin(path, root)) await rm(join(path, COPYING), { force: true }).catch(() => {});
    }
  }
  const recovered = deps.isPhone ? recover().catch(() => undefined) : Promise.resolve();

  /** Whether `path` is a first copy the config never got, as it was made. */
  async function isLeftover(project: string, path: string): Promise<boolean> {
    if (!(await lstat(path)).isDirectory()) return false;
    const note = await readNote(join(path, COPYING));
    if (note?.project !== project || note.path !== path) return false;
    if (Object.values(deps.config().projects).some((other) => isWithin(other, path))) return false;
    const git = await openSafeGit(path, deps.env());
    if (git === undefined || (await exists(join(path, ".git", "modules")))) return false;
    // Ignored files count too: a fresh copy has none.
    const status = await git.out(["status", "--porcelain", "--ignored", "--untracked-files=all"]);
    return status === "" && (await worktrees(git)).length === 1 && (await unsentCount(git)) === 0;
  }

  const isFree = async (project: string, path: string) =>
    !(await exists(path)) || (await isLeftover(project, path));

  const save = (update: (config: JarvisConfig) => JarvisConfig) =>
    deps
      .writeConfig(update)
      .catch((error: unknown) => ({ ok: false as const, detail: String(error) }));

  async function openProject(project: string): Promise<SafeGit> {
    await recovered;
    const path = projectPath(deps, project);
    if (path === undefined) refuse("no-project");
    const git = await openSafeGit(path, deps.env());
    if (git === undefined) refuse("not-a-repo");
    return git;
  }

  function phoneOnly(origin: Origin): void {
    if (!deps.isPhone || origin.kind !== "remote") refuse("not-allowed");
  }

  /** On the laptop, taking and discarding are done at the laptop. */
  function ownerOnly(origin: Origin): void {
    if (!deps.isPhone && origin.kind === "remote") refuse("not-allowed");
  }

  async function state(git: SafeGit): Promise<CopyState> {
    return {
      currentBranch: await currentBranch(git),
      branches: await localBranches(git),
      tags: (await localTags(git)).slice(0, MAX_COPY_TAGS),
      origin: await originUrl(git),
      ...(await workingChanges(git)),
      ignoredFiles: await ignoredSettingsFiles(git),
    };
  }

  /** Writes the refs of a received copy. Everything is checked before the first
   *  ref is written, so a bad list leaves the repository as it was. */
  async function apply(
    git: SafeGit,
    meta: Incoming,
    bundle: string | undefined,
  ): Promise<CopyReceived["branches"]> {
    if (bundle !== undefined && !(await unbundle(git, bundle))) refuse("bad-bundle");
    for (const branch of meta.branches) {
      await branchName(git, branch.name);
      if (!(await isComplete(git, branch.sha))) refuse("bad-bundle");
    }
    for (const tag of meta.tags) await branchName(git, tag.name);
    if (meta.work !== null) {
      if (!(await isComplete(git, meta.work.sha))) refuse("bad-bundle");
      await setRef(git, `${WORK_REFS}in/${meta.from}/${meta.work.id}`, meta.work.sha);
    }

    const local = new Map((await localBranches(git)).map((ref) => [ref.name, ref.sha]));
    const inUse = new Set((await worktrees(git)).map((tree) => tree.branch));
    const sent = `${meta.from}/`;
    const arrived = new Map(
      (await arrivedRefs(git))
        .filter((ref) => ref.name.startsWith(sent))
        .map((ref) => [ref.name.slice(sent.length), ref.sha]),
    );
    const results: CopyReceived["branches"] = [];
    for (const { name, sha } of meta.branches) {
      const ref = await setArrived(git, meta.from, { name, sha }, arrived);
      let result: CopyBranchResult = "fetched";
      if (deps.isPhone) {
        const at = local.get(name);
        if (at === sha) {
          result = "same";
        } else if (at === undefined) {
          // Refused when another branch's name is in the way (`fix`, `fix/one`):
          // the commits are in refs/jarvis all the same.
          const made = await git.run(["branch", "--no-track", "--", name, sha]);
          result = made.code === 0 ? "created" : "kept";
        } else {
          result = "kept";
          // `branch -f` refuses a branch in use by itself, a rebase included.
          if (!inUse.has(name) && (await isAncestor(git, at, sha))) {
            const moved = await git.run(["branch", "-f", "--no-track", "--", name, sha]);
            if (moved.code === 0) result = "moved";
          }
        }
        await markSent(git, sha);
      }
      results.push({ name, sha, ref, result });
    }
    if (deps.isPhone) {
      const tags = new Set((await localTags(git)).map((tag) => tag.name));
      for (const tag of meta.tags) {
        if (!(await hasObject(git, tag.sha))) continue;
        // One whose name another tag stands in the way of is left out.
        if (!tags.has(tag.name)) await git.run(["update-ref", `refs/tags/${tag.name}`, tag.sha]);
        await markSent(git, tag.sha);
      }
    }
    return results;
  }

  /** The agent the new project runs as on the phone, made when it is missing.
   *  An agent already there is left as it is. */
  async function phoneAgent(wanted: CopyAgent | null) {
    if (wanted === null) return undefined;
    const agents = deps.config().registry.agents;
    if (wanted.kind === "claude" && isSafeAgentId(wanted.id)) {
      if (Object.hasOwn(agents, wanted.id)) {
        return { id: wanted.id, outcome: "existing" as const };
      }
      const made = await createPhoneAgent(wanted.id, deps.home);
      return { id: wanted.id, outcome: "created" as const, made };
    }
    return {
      id: PLAIN_AGENT,
      outcome: "plain" as const,
      text: MESSAGES.copyPlainClaude(deps.language),
    };
  }

  /** Built beside its final place and renamed there, so a failure leaves no
   *  half project. */
  async function firstCopy(meta: Incoming, bundle: string, target: string): Promise<CopyReceived> {
    await mkdir(root, { recursive: true });
    const note = { project: meta.project, path: target };
    const { dir, folder: staging } = await setAside("incoming", note);
    try {
      await mkdir(staging, { mode: 0o755 });
      if (!(await initRepo(staging, deps.env()))) refuse("failed");
      const git = await openSafeGit(staging, deps.env());
      if (git === undefined) refuse("failed");
      const current =
        meta.branches.find((branch) => branch.name === meta.currentBranch) ?? meta.branches[0];
      if (current === undefined) refuse("nothing");
      await branchName(git, current.name);
      await git.out(["symbolic-ref", "HEAD", `refs/heads/${current.name}`]);
      const branches = await apply(git, meta, bundle);
      await git.out(["reset", "--quiet", "--hard"]);
      await setIdentity(git, meta.identity);
      await setAccountOnce(git, meta.githubUser, deps.env());
      if (meta.origin !== null) {
        await git.out(["remote", "add", "origin", phoneOrigin(meta.origin)]);
        await git.out(["config", "--local", "jarvis.originalOrigin", meta.origin]);
      }
      const agent = await phoneAgent(meta.agent);
      await writeFile(join(staging, COPYING), JSON.stringify(note));
      if (await exists(target)) {
        if (!(await isLeftover(meta.project, target))) refuse("exists");
        const old = await setAside("removing", note);
        await rename(target, old.folder);
        void clearAside(old.dir).catch(() => undefined);
      }
      await rename(staging, target);
      const saved = await save((config) => withProject(config, meta.project, target, agent));
      if (!saved.ok) {
        await rename(target, staging);
        refuse("failed", { detail: saved.detail });
      }
      await rm(join(target, COPYING), { force: true }).catch(() => undefined);
      return {
        project: meta.project,
        path: target,
        from: meta.from,
        firstCopy: true,
        currentBranch: current.name,
        branches,
        ...(agent === undefined
          ? {}
          : {
              agent: {
                id: agent.id,
                outcome: agent.outcome,
                ...(agent.text === undefined ? {} : { text: agent.text }),
              },
            }),
      };
    } finally {
      await clearAside(dir);
    }
  }

  const target = (project: string) => join(root, safeName(project, "project"));

  const ACCOUNT_MS = 10 * 60_000;
  const accountsFound = new Map<string, { login: string; at: number }>();
  /** Finding it can ask GitHub, and one move makes several offers. */
  async function accountFor(path: string): Promise<string | null> {
    const held = accountsFound.get(path);
    if (held !== undefined && Date.now() - held.at < ACCOUNT_MS) return held.login;
    const login = await usedGithubUser(path, deps.env());
    if (login !== null) accountsFound.set(path, { login, at: Date.now() });
    return login;
  }

  async function makeOffer(
    origin: Origin,
    project: string,
    chosen: unknown,
    have: string[],
    workId: string | undefined,
  ): Promise<CopyOffer> {
    const git = await openProject(project);
    const current = await state(git);
    let branches = current.branches;
    if (chosen !== undefined) {
      if (!Array.isArray(chosen) || chosen.length > MAX_COPY_BRANCHES) refuse("invalid");
      const wanted = new Set(chosen);
      branches = branches.filter((branch) => wanted.has(branch.name));
      if (branches.length !== wanted.size) refuse("invalid");
    }
    if (branches.length === 0) refuse("nothing");
    if (branches.length > MAX_COPY_BRANCHES) refuse("too-large");
    const workRef = `${WORK_REFS}out/${workId}`;
    const work =
      workId === undefined
        ? undefined
        : { id: workId, sha: (await resolveRef(git, workRef)) ?? refuse("not-found") };
    const file = deps.transfers.newPath();
    const offered = {
      ...current,
      branches,
      chunkSize: COPY_CHUNK_BYTES,
      identity: await identityOf(git),
      agent: projectAgent(deps.config().registry, project),
      githubUser: deps.isPhone ? null : await accountFor(git.root),
      ...(work === undefined ? {} : { work }),
    };
    try {
      if (
        !(await createBundle(
          git,
          file,
          branches,
          current.tags,
          have,
          work === undefined ? [] : [workRef],
        ))
      ) {
        return { ...offered, offerId: null, size: 0, sha256: "" };
      }
      const published = await deps.transfers.publish(
        ownerOf(origin),
        "project",
        file,
        MAX_BUNDLE_BYTES,
      );
      if (published === undefined) refuse("too-large");
      return { ...offered, ...published };
    } catch (error) {
      await rm(file, { force: true });
      throw error;
    }
  }

  return {
    info: (origin: Origin, projectArg: unknown): Promise<CopyResult<CopyInfo>> =>
      answer(deps.language, async () => {
        const project = projectName(projectArg);
        checkAccess(deps, origin, project, "read");
        if (projectPath(deps, project) === undefined && deps.isPhone) {
          return {
            project,
            exists: false,
            phone: true,
            currentBranch: null,
            branches: [],
            tags: [],
            origin: null,
            uncommitted: 0,
            untracked: 0,
            ignoredFiles: [],
            have: [],
            githubUser: null,
            unsent: 0,
          };
        }
        const git = await openProject(project);
        const current = await state(git);
        const tips = [...current.branches, ...current.tags, ...(await arrivedRefs(git))];
        return {
          project,
          exists: true,
          phone: deps.isPhone,
          ...current,
          have: [...new Set(tips.map((ref) => ref.sha))].slice(0, MAX_COPY_HAVES),
          githubUser: deps.isPhone ? await repoGithubUser(git.root, deps.env()) : null,
          unsent: deps.isPhone ? await unsentCount(git) : 0,
        };
      }),

    offer: (
      origin: Origin,
      projectArg: unknown,
      optionsArg?: unknown,
    ): Promise<CopyResult<CopyOffer>> =>
      answer(deps.language, async () => {
        const project = projectName(projectArg);
        checkAccess(deps, origin, project, "read");
        const options = optionsArg === undefined ? {} : record(optionsArg);
        const have = options["have"] ?? [];
        if (!Array.isArray(have) || have.length > MAX_COPY_HAVES || !have.every(isSha)) {
          refuse("invalid");
        }
        const chosen = options["branches"];
        const work = options["work"];
        if (work !== undefined && !isWorkId(work)) refuse("invalid");
        // Asked again while the first is still being made: the same one.
        const key = JSON.stringify([ownerOf(origin), project, chosen, have, work]);
        const making =
          offering.get(key) ?? makeOffer(origin, project, chosen, have as string[], work);
        offering.set(key, making);
        try {
          return await making;
        } finally {
          if (offering.get(key) === making) offering.delete(key);
        }
      }),

    read: (origin: Origin, offerId: unknown, offset: unknown): Promise<CopyResult<CopyChunk>> =>
      answer(deps.language, async () => {
        const at = byteCount(offset, MAX_BUNDLE_BYTES);
        const part = await deps.transfers.read(ownerOf(origin), "project", offerId, at);
        return part ?? refuse("not-found");
      }),

    close: (origin: Origin, offerId: unknown): Promise<CopyResult<object>> =>
      answer(deps.language, async () => {
        deps.transfers.close(ownerOf(origin), "project", offerId);
        return {};
      }),

    receiveBegin: (origin: Origin, inputArg: unknown): Promise<CopyResult<CopyReceiveStart>> =>
      answer(deps.language, async () => {
        const input = record(inputArg);
        const project = projectName(input["project"]);
        checkAccess(deps, origin, project, "edit");
        const size = byteCount(input["size"], MAX_BUNDLE_BYTES);
        const sha256 = input["sha256"];
        if (size === 0 ? sha256 !== "" : !isSha256(sha256)) refuse("invalid");
        const branches = refList(input["branches"], MAX_COPY_BRANCHES);
        if (branches.length === 0) refuse("nothing");
        const current = input["currentBranch"];
        const address = input["origin"];
        // The laptop names the sender itself: a phone cannot write under another's name.
        const from =
          !deps.isPhone && origin.kind === "remote"
            ? `${safeName(origin.deviceName, "phone")}-${safeName(origin.deviceId.slice(0, 4), "0")}`
            : safeName(input["from"] === undefined ? "laptop" : text(input["from"], 80), "laptop");
        const meta: Incoming = {
          project,
          from,
          branches,
          tags: refList(input["tags"], MAX_COPY_TAGS),
          currentBranch: current === null ? null : text(current, 200),
          origin: address === null ? null : shareableOrigin(text(address, 2_000)),
          identity: (() => {
            const sent = input["identity"] === undefined ? {} : record(input["identity"]);
            return { name: identityValue(sent["name"]), email: identityValue(sent["email"]) };
          })(),
          agent: agentArg(input["agent"]),
          githubUser:
            typeof input["githubUser"] === "string" ? text(input["githubUser"], 39) : null,
          work: workArg(input["work"]),
        };
        const first = projectPath(deps, project) === undefined;
        if (first) {
          // A laptop never gets a new project from a remote call.
          if (!deps.isPhone) refuse("no-project");
          if (size === 0) refuse("nothing");
          await recovered;
          if (!(await isFree(project, target(project)))) refuse("exists");
        } else {
          await openProject(project);
        }
        const started = await deps.transfers.begin(
          ownerOf(origin),
          "project",
          { size, sha256: sha256 as string },
          meta,
          (other) => other.project === project && other.from === from,
        );
        return { ...started, chunkSize: COPY_CHUNK_BYTES, firstCopy: first };
      }),

    receiveAppend: (
      origin: Origin,
      receiveId: unknown,
      offset: unknown,
      data: unknown,
    ): Promise<CopyResult<{ received: number }>> =>
      answer(deps.language, async () => {
        const result = await deps.transfers.append(
          ownerOf(origin),
          "project",
          receiveId,
          byteCount(offset, MAX_BUNDLE_BYTES),
          chunk(data),
        );
        if (result === "too-large") refuse("too-large");
        return result ?? refuse("not-found");
      }),

    receiveFinish: (origin: Origin, receiveId: unknown): Promise<CopyResult<CopyReceived>> =>
      answer(deps.language, async () => {
        const owner = ownerOf(origin);
        const done = await deps.transfers.finish<Incoming, CopyReceived>(
          owner,
          "project",
          receiveId,
          // The level may have changed since the transfer began.
          (meta) => checkAccess(deps, origin, meta.project, "edit"),
          ({ meta, path: file, size }) =>
            exclusive(meta.project, async () => {
              await recovered;
              if (projectPath(deps, meta.project) === undefined) {
                if (!deps.isPhone || size === 0) refuse("no-project");
                const path = target(meta.project);
                if (!(await isFree(meta.project, path))) refuse("exists");
                return firstCopy(meta, file, path);
              }
              const git = await openProject(meta.project);
              const branches = await apply(git, meta, size === 0 ? undefined : file);
              // The laptop's own identity is never written by a phone.
              if (deps.isPhone) {
                await setIdentity(git, meta.identity);
                await setAccountOnce(git, meta.githubUser, deps.env());
              }
              return {
                project: meta.project,
                path: git.root,
                from: meta.from,
                firstCopy: false,
                currentBranch: await currentBranch(git),
                branches,
              };
            }),
        );
        if (done === undefined) refuse("not-found");
        if (done === "incomplete") refuse("invalid", { detail: "incomplete" });
        if (done === "bad-hash") refuse("bad-hash");
        return done;
      }),

    receiveCancel: (origin: Origin, receiveId: unknown): Promise<CopyResult<object>> =>
      answer(deps.language, async () => {
        deps.transfers.cancel(ownerOf(origin), "project", receiveId);
        return {};
      }),

    arrived: (origin: Origin, projectArg: unknown): Promise<CopyResult<CopyArrived>> =>
      answer(deps.language, async () => {
        const project = projectName(projectArg);
        checkAccess(deps, origin, project, "read");
        const git = await openProject(project);
        const head = await headSha(git);
        const changes = await workingChanges(git);
        const items: CopyArrivedBranch[] = [];
        if (head !== undefined) {
          for (const ref of (await arrivedRefs(git)).slice(0, MAX_COPY_BRANCHES)) {
            items.push(await describeArrived(git, ref.name, ref.sha, head));
          }
        }
        return {
          project,
          currentBranch: await currentBranch(git),
          clean: changes.uncommitted + changes.untracked === 0,
          items,
        };
      }),

    fileDiff: (
      origin: Origin,
      projectArg: unknown,
      from: unknown,
      branch: unknown,
      path: unknown,
    ): Promise<CopyResult<{ diff: GitFileDiff }>> =>
      answer(deps.language, async () => {
        const project = projectName(projectArg);
        checkAccess(deps, origin, project, "read");
        const file = text(path, 4_096);
        const git = await openProject(project);
        const ref = `refs/jarvis/${fromName(from)}/${await branchName(git, branch)}`;
        const sha = (await resolveRef(git, ref)) ?? refuse("not-found");
        const head = (await headSha(git)) ?? refuse("not-found");
        const base = await git.run(["merge-base", head, sha]);
        const raw = await git.out([
          "--literal-pathspecs",
          ...SAFE_DIFF,
          base.code === 0 ? base.stdout.trim() : head,
          sha,
          "--",
          file,
        ]);
        return {
          diff:
            raw.length > MAX_DIFF_BYTES
              ? { path: file, binary: false, tooLarge: true, hunks: [] }
              : parseUnifiedDiff(file, raw),
        };
      }),

    take: (
      origin: Origin,
      projectArg: unknown,
      inputArg: unknown,
    ): Promise<CopyResult<CopyTaken>> =>
      answer(deps.language, async () => {
        ownerOnly(origin);
        const project = projectName(projectArg);
        const input = record(inputArg);
        const mode = input["mode"];
        const sha = input["sha"];
        if ((mode !== "merge" && mode !== "branch") || !isSha(sha)) refuse("invalid");
        return exclusive(project, async (): Promise<CopyTaken> => {
          const git = await openProject(project);
          const branch = await branchName(git, input["branch"]);
          const at = await resolveRef(git, `refs/jarvis/${fromName(input["from"])}/${branch}`);
          if (at === undefined) refuse("not-found");
          if (at !== sha) refuse("moved");
          if (mode === "branch") {
            const name = await branchName(git, input["name"]);
            if ((await localBranches(git)).some((ref) => ref.name === name)) {
              refuse("branch-exists");
            }
            await git.out(["branch", "--no-track", "--", name, sha]);
            return { branch: name, sha, result: "created" };
          }
          const current = (await currentBranch(git)) ?? refuse("detached");
          const head = (await headSha(git)) ?? refuse("detached");
          if (await isAncestor(git, sha, head)) {
            return { branch: current, sha: head, result: "already" };
          }
          const changes = await workingChanges(git);
          if (changes.uncommitted + changes.untracked > 0) refuse("dirty", { ...changes });
          const conflicts = await mergeConflicts(git, head, sha);
          if (conflicts !== null) refuse("conflicts", { detail: conflicts.join("\n") });
          const forward = await isAncestor(git, head, sha);
          const merged = await git.run([
            "merge",
            "--ff",
            "--no-edit",
            "--no-verify",
            "--no-verify-signatures",
            "--no-overwrite-ignore",
            "-m",
            `Merge ${branch} from ${input["from"] as string}`,
            sha,
          ]);
          if (merged.code !== 0) {
            await git.run(["merge", "--abort"]);
            refuse("failed", { detail: merged.stderr.trim() });
          }
          return {
            branch: current,
            sha: (await headSha(git)) as string,
            result: forward ? "fast-forward" : "merged",
          };
        });
      }),

    discard: (
      origin: Origin,
      projectArg: unknown,
      from: unknown,
      branch?: unknown,
    ): Promise<CopyResult<{ removed: number }>> =>
      answer(deps.language, async () => {
        ownerOnly(origin);
        const project = projectName(projectArg);
        const device = fromName(from);
        return exclusive(project, async () => {
          const git = await openProject(project);
          const only = branch === undefined ? undefined : await branchName(git, branch);
          const refs = (await arrivedRefs(git)).filter((ref) =>
            only === undefined
              ? ref.name.startsWith(`${device}/`)
              : ref.name === `${device}/${only}`,
          );
          for (const ref of refs) await git.out(["update-ref", "-d", `refs/jarvis/${ref.name}`]);
          return { removed: refs.length };
        });
      }),

    /** The phone app says which commits the laptop has now received. */
    confirm: (
      origin: Origin,
      projectArg: unknown,
      shas: unknown,
    ): Promise<CopyResult<{ confirmed: number; unsent: number }>> =>
      answer(deps.language, async () => {
        phoneOnly(origin);
        const project = projectName(projectArg);
        if (!Array.isArray(shas) || shas.length > MAX_COPY_HAVES || !shas.every(isSha)) {
          refuse("invalid");
        }
        return exclusive(project, async () => {
          const git = await openProject(project);
          let confirmed = 0;
          for (const sha of shas as string[]) if (await markSent(git, sha)) confirmed += 1;
          return { confirmed, unsent: await unsentCount(git) };
        });
      }),

    remove: (
      origin: Origin,
      projectArg: unknown,
      confirm?: unknown,
    ): Promise<CopyResult<{ removed: true }>> =>
      answer(deps.language, async () => {
        phoneOnly(origin);
        const project = projectName(projectArg);
        if (confirm !== undefined && confirm !== project) refuse("invalid");
        return exclusive(project, async () => {
          await recovered;
          const path = projectPath(deps, project) ?? refuse("no-project");
          const present = await exists(path);
          if (present) {
            // Only a real folder inside the projects root: a link could lead anywhere.
            if ((await lstat(path)).isSymbolicLink()) refuse("not-allowed");
            const real = await realpath(path);
            const inside = await realpath(root).catch(() => refuse("not-allowed"));
            if (real === inside || !isWithin(real, inside)) refuse("not-allowed");
          }
          if (present && confirm !== project) {
            const git = await openProject(project);
            let uncommitted = 0;
            for (const tree of await worktrees(git)) {
              if (!(await exists(tree.path))) continue;
              const at = await openSafeGit(tree.path, deps.env());
              if (at === undefined) refuse("not-a-repo");
              const changes = await workingChanges(at);
              uncommitted += changes.uncommitted + changes.untracked;
            }
            // This phone's own changes, set aside when the laptop's came.
            uncommitted += (await git.out(["for-each-ref", `${WORK_REFS}saved/`]))
              .split("\n")
              .filter((line) => line !== "").length;
            // A checked-out submodule's own work is not seen by the counts above.
            if (await exists(join(git.root, ".git", "modules"))) uncommitted += 1;
            const unsent = await unsentCount(git);
            if (unsent > 0) refuse("unsent", { unsent, uncommitted });
            if (uncommitted > 0) refuse("uncommitted", { unsent, uncommitted });
          }
          // Out of the way first: a kill then leaves no unlisted folder where
          // the next copy goes, and recover() finishes or undoes it.
          const old = present ? await setAside("removing", { project, path }) : undefined;
          if (old !== undefined) await rename(path, old.folder);
          const saved = await save((config) => withoutProject(config, project));
          if (!saved.ok) {
            if (old !== undefined) {
              await rename(old.folder, path);
              await clearAside(old.dir);
            }
            refuse("failed", { detail: saved.detail });
          }
          if (old !== undefined) await clearAside(old.dir).catch(() => undefined);
          return { removed: true as const };
        });
      }),

    agents: (origin: Origin): Promise<CopyResult<{ agents: CopyPhoneAgent[] }>> =>
      answer(deps.language, async () => {
        phoneOnly(origin);
        return { agents: phoneAgents(deps.config().registry, deps.home) };
      }),

    accounts: (origin: Origin): Promise<CopyResult<CopyAccounts>> =>
      answer(deps.language, async () => {
        phoneOnly(origin);
        const home = await stat(root).then(
          () => root,
          () => process.cwd(),
        );
        const accounts = (await githubAccounts(deps.env(), home)) ?? refuse("no-gh");
        const used = await Promise.all(
          Object.keys(deps.config().projects).map(async (project) => {
            const path = projectPath(deps, project);
            return path === undefined || !(await exists(path))
              ? null
              : repoGithubUser(path, deps.env());
          }),
        );
        const needed = [...new Set(used)].filter(
          (login) => login !== null && !accounts.some((account) => account.login === login),
        ) as string[];
        return { accounts, needed: needed.sort() };
      }),

    setAccount: (
      origin: Origin,
      projectArg: unknown,
      login: unknown,
    ): Promise<CopyResult<{ githubUser: string | null }>> =>
      answer(deps.language, async () => {
        phoneOnly(origin);
        const project = projectName(projectArg);
        const user = login === null ? null : text(login, 39);
        const git = await openProject(project);
        if (user !== null) {
          const accounts = await githubAccounts(deps.env(), git.root);
          if (!accounts?.some((account) => account.login === user)) refuse("no-gh");
        }
        if (!(await setRepoGithubUser(git.root, user, deps.env()))) refuse("failed");
        await git.out(["config", "--local", ACCOUNT_CHOSEN, "true"]);
        return { githubUser: user };
      }),
  };
}

/** The config with the new project and, routed to it, the agent it runs as. */
function withProject(
  config: JarvisConfig,
  project: string,
  path: string,
  agent: { id: string; made?: JarvisConfig["registry"]["agents"][string] } | undefined,
): JarvisConfig {
  const next = { ...config, projects: { ...config.projects, [project]: path } };
  if (agent === undefined) return next;
  const agents =
    agent.made === undefined
      ? config.registry.agents
      : { ...config.registry.agents, [agent.id]: agent.made };
  // A phone whose plain agent was removed keeps its own default.
  if (!Object.hasOwn(agents, agent.id)) return next;
  // First, since the first matching rule wins.
  const routing = [{ match: { project }, agent: agent.id }, ...otherRules(config, project)];
  return { ...next, registry: { ...config.registry, agents, routing } };
}

const otherRules = (config: JarvisConfig, project: string) =>
  (config.registry.routing ?? []).filter((rule) => rule.match.project !== project);

/** The config without a project, its entries in every per-project section
 *  included: one left behind would make the file fail to load. */
function withoutProject(config: JarvisConfig, project: string): JarvisConfig {
  const next: Record<string, unknown> = { ...config };
  for (const key of [
    "projects",
    "access",
    "databases",
    "editors",
    "clusters",
    "docker",
    "chat",
    "workflows",
  ]) {
    const section = next[key];
    if (typeof section !== "object" || section === null) continue;
    next[key] = Object.fromEntries(Object.entries(section).filter(([name]) => name !== project));
  }
  const kept = next as unknown as JarvisConfig;
  return {
    ...kept,
    registry: { ...config.registry, routing: otherRules(config, project) },
  };
}
