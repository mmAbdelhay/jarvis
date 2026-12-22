// Push requests for fix-room sessions. The agent's own push NEVER runs: the guard denies every
// push, and this service turns the first one into a request the PR's author approves in Jarvis.
// On approval Jarvis itself pushes, from a temp bare repo it fetched the approved commit into,
// to the URL and ref of OUR gh snapshot of the PR (never anything the agent wrote), with the
// user's normal credentials, no system config, no hooks, no force.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { formatRoomMarker, normalizeLogin, type RoomMarker } from "@jarvis/core";
import type { CollabStore, FixRoomRow } from "@jarvis/platform";
import type { GateDecision, PushCall } from "./fix-guard.js";
import type { FixRoomAlert, FixRoomsService } from "./fix-rooms.js";
import type { RoomsApi } from "./rooms-api.js";

/** What the phone and the room view see: no command, path, URL, token or secret. */
export type PushRequest = {
  id: string;
  team: string;
  sessionId: string;
  agent: string;
  branch: string;
  head: string;
  commits: number;
  tasks: number[];
  at: number;
  text: string;
};

export type PushError = "unknown" | "expired" | "moved" | "rejected" | "failed" | "closed";
export type PushDecision = { ok: true } | { error: PushError; reason?: string };

export type FixPush = {
  /** Requests waiting for the author (fixroom:pending). */
  pending(): PushRequest[];
  decide(input: { id: string; push: boolean }): Promise<PushDecision>;
  /** The fix guard's push policy: never allows. */
  policy(call: PushCall): Promise<GateDecision>;
  /** PostToolUse of a push: agent pushes are always denied, so this is an anomaly (logged). */
  onResult(r: { sessionId: string; ok: boolean; cwd: string }): Promise<void>;
  /** The pending list changed (a request arrived, was decided, or expired). */
  onChange(listener: () => void): () => void;
  /** Shutdown: drops the expiry timers and every listener. Pending requests are forgotten. */
  close(): void;
};

export type GitResult = { code: number; stdout: string; stderr: string };
export type GitRunner = (
  args: string[],
  opts: { cwd?: string; env: NodeJS.ProcessEnv; timeoutMs: number },
) => Promise<GitResult>;

export type FixPushDeps = {
  store: Pick<CollabStore, "fixSessions" | "fixRoom" | "prThread">;
  sessions: {
    worktreeOf(sessionId: string): string | undefined;
    sendWhenReady(sessionId: string, text: string): void;
  };
  rooms: Pick<FixRoomsService, "fixEndpoint">;
  api: Pick<RoomsApi, "post" | "tasks">;
  /** Posts a signed thread reply (the chat service). */
  send(input: { conv: string; text: string; thread: string }): Promise<unknown>;
  /** The local alert for the author (compose raises `fix-room`); phone push goes with it. */
  notify?(alert: FixRoomAlert): void;
  /** Our own login. */
  self(): string | undefined;
  now(): number;
  lang?(): "en" | "ar";
  log?(line: string): void;
  /** Tests inject these. */
  run?: GitRunner;
  /** Test-only seam: the push URL. Production builds it from the gh snapshot. */
  resolveUrl?(owner: string, repo: string): string;
  /** Jarvis-owned parent of the temp repos (default ~/.config/jarvis/fix-push), made 0700. */
  dir?: string;
};

const REQUEST_TTL_MS = 10 * 60_000;
const BUILD_TIMEOUT_MS = 5000;
const READ_TIMEOUT_MS = 10_000;
const FETCH_TIMEOUT_MS = 120_000;
const PUSH_TIMEOUT_MS = 180_000;
const SHA = /^[0-9a-f]{40}$/;
const BRANCH =
  /^(?!-)(?!\/)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)(?!.*\.lock$)(?!.*@\{)[A-Za-z0-9._/-]{1,200}$/;
const REPO_PART = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const GIT_VARS_DROPPED = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_NAMESPACE",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
];

/** Jarvis's own git environment: the user's normal one (credential helper, system and global
 *  config: root-owned, not agent-writable), never prompting, and without variables that would aim git elsewhere. */
export function jarvisGitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const k of GIT_VARS_DROPPED) delete env[k];
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

export const defaultGitRunner: GitRunner = (args, opts) =>
  new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
        env: opts.env,
        timeout: opts.timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const code = err === null ? 0 : typeof err.code === "number" ? err.code : 1;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });

type Head = { branch: string; sha: string; owner: string; repo: string };

type Entry = {
  req: PushRequest;
  expiresAt: number;
  room: Pick<FixRoomRow, "conv" | "root">;
};

const taskList = (tasks: readonly number[]): string => tasks.map((n) => `#${n}`).join(", ");

/** git's own short reason, made safe to show: the `(reason)` of a porcelain `[rejected]` line,
 *  else a fixed word for the common failures. Never raw stderr (it can carry URLs and paths). */
function shortReason(r: GitResult): { rejected: boolean; reason: string } {
  const rej = /\[rejected\]\s*\(([^)\n]{1,60})\)/.exec(r.stdout);
  if (rej !== null) return { rejected: true, reason: (rej[1] as string).replace(/[^\w .,-]/g, "") };
  if (/\[rejected\]|! \[remote rejected\]|non-fast-forward/i.test(r.stdout + r.stderr)) {
    return { rejected: true, reason: "rejected" };
  }
  const e = r.stderr;
  if (/authentication|could not read (username|password)|permission denied|403|401/i.test(e)) {
    return { rejected: false, reason: "authentication failed" };
  }
  if (/protected branch|GH006|GH013/i.test(e)) {
    return { rejected: false, reason: "protected branch" };
  }
  if (/could not resolve host|unable to access|timed out|network/i.test(e)) {
    return { rejected: false, reason: "could not reach GitHub" };
  }
  return { rejected: false, reason: "git push failed" };
}

export function createFixPush(deps: FixPushDeps): FixPush {
  const { store, sessions } = deps;
  const run = deps.run ?? defaultGitRunner;
  const lang = (): "en" | "ar" => deps.lang?.() ?? "en";
  const log = (line: string): void => deps.log?.(`fix push: ${line}`);
  const entries = new Map<string, Entry>();
  /** Sessions whose request is being built (a second push meanwhile waits like a pending one). */
  const building = new Set<string>();
  /** Sessions with a Jarvis push running: a new request waits like a pending one. */
  const pushing = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const changeListeners = new Set<() => void>();
  const changed = (): void => {
    for (const l of changeListeners) {
      try {
        l();
      } catch (e) {
        log(`change listener: ${e instanceof Error ? e.message : "error"}`);
      }
    }
  };
  /** Per team: tasks already named by a pushed marker (in memory; a restart forgets them). */
  const pushedTasks = new Map<string, Set<number>>();

  const env = jarvisGitEnv;
  /** A read in the agent-writable worktree: nothing in its config may run a program. */
  const read = (cwd: string, args: string[]): Promise<GitResult> =>
    run(["-c", "core.fsmonitor=false", "-c", "protocol.allow=never", "-C", cwd, ...args], {
      env: { ...env(), GIT_NO_LAZY_FETCH: "1" },
      timeoutMs: READ_TIMEOUT_MS,
    });

  const deny = (reason: string): GateDecision => ({ allow: false, reason });

  const authorOf = (room: FixRoomRow): string => normalizeLogin(room.author);

  function headOf(room: FixRoomRow): Head | undefined {
    const json = store.prThread(room.conv, room.root)?.gh ?? "";
    if (json === "") return undefined;
    try {
      const v = JSON.parse(json) as Record<string, unknown>;
      const branch = v.headRefName;
      const sha = v.headRefOid;
      const owner = v.headRepoOwner;
      const repo = v.headRepoName;
      if (v.isCrossRepository === true) return undefined;
      if (typeof branch !== "string" || !BRANCH.test(branch)) return undefined;
      if (typeof sha !== "string" || !SHA.test(sha)) return undefined;
      if (typeof owner !== "string" || !REPO_PART.test(owner)) return undefined;
      if (typeof repo !== "string" || !REPO_PART.test(repo)) return undefined;
      // The snapshot's head repository must be the repository the room is about.
      if (`${owner}/${repo}`.toLowerCase() !== room.repo.toLowerCase()) return undefined;
      return { branch, sha, owner, repo };
    } catch {
      return undefined;
    }
  }

  const sessionRow = (sessionId: string) =>
    store.fixSessions().find((r) => r.sessionId === sessionId && r.state !== "revoked");

  function reviewersOf(room: FixRoomRow): string[] {
    let members: string[] = [];
    try {
      const v: unknown = JSON.parse(room.members);
      if (Array.isArray(v)) members = v.filter((x): x is string => typeof x === "string");
    } catch {
      // no members known
    }
    const author = authorOf(room);
    return [...new Set([room.hostLogin, ...members].map((l) => normalizeLogin(l)))].filter(
      (l) => l !== author && l !== "",
    );
  }

  async function postThread(room: Pick<FixRoomRow, "conv" | "root">, m: RoomMarker): Promise<void> {
    try {
      await deps.send({ conv: room.conv, text: formatRoomMarker(m, lang()), thread: room.root });
    } catch (e) {
      log(`marker ${m.kind}: ${e instanceof Error ? e.message : "error"}`);
    }
  }

  async function doneTasks(room: FixRoomRow): Promise<number[]> {
    const ep = await deps.rooms.fixEndpoint(room.team, "view");
    if (ep === undefined) return [];
    const r = await deps.api.tasks(ep.url, ep.bearer, room.roomId);
    if (r.kind !== "ok") return [];
    const seen = pushedTasks.get(room.team);
    return r.value
      .filter((t) => t.status === "done" && seen?.has(t.number) !== true)
      .map((t) => t.number)
      .sort((a, b) => a - b);
  }

  /** Removes a request and says so to its session, once (the entry is the only trigger). */
  function expire(id: string): void {
    const e = entries.get(id);
    if (e === undefined) return;
    entries.delete(id);
    clearTimeout(timers.get(id));
    timers.delete(id);
    sessions.sendWhenReady(e.req.sessionId, "The push request expired; ask again when ready.");
    changed();
  }

  function dropExpired(): void {
    const now = deps.now();
    for (const [id, e] of entries) if (e.expiresAt <= now) expire(id);
  }

  async function build(call: PushCall, ctx: { cancelled: boolean }): Promise<GateDecision> {
    const row = sessionRow(call.sessionId);
    const path = sessions.worktreeOf(call.sessionId);
    const room = row === undefined ? undefined : store.fixRoom(row.team);
    if (row === undefined || path === undefined || !isAbsolute(path) || room === undefined) {
      return deny("Jarvis cannot push for this session.");
    }
    if (room.state !== "open" && room.state !== "joined") {
      return deny("This fix room is closed, so Jarvis will not push.");
    }
    const me = deps.self();
    if (me === undefined || normalizeLogin(me) !== authorOf(room)) {
      return deny("Only the PR author's agent asks to push.");
    }
    const head = headOf(room);
    if (head === undefined) {
      return deny("Jarvis does not know this PR's branch yet. Don't push; try again in a minute.");
    }
    const cur = await read(path, ["symbolic-ref", "--short", "-q", "HEAD"]);
    const current = cur.code === 0 ? cur.stdout.trim() : "";
    const wanted = call.plain === undefined ? current : call.plain.branch || current;
    if (wanted !== head.branch) {
      return deny(`Jarvis only pushes this PR's branch (${head.branch}). Don't push another one.`);
    }
    const sha = await read(path, ["rev-parse", "HEAD"]);
    const headSha = sha.stdout.trim();
    if (sha.code !== 0 || !SHA.test(headSha)) return deny("Jarvis could not read your commit.");
    const base = (await read(path, ["cat-file", "-e", `${head.sha}^{commit}`])).code === 0;
    const counted = await read(path, [
      "rev-list",
      "--count",
      `${base ? head.sha : `origin/${head.branch}`}..HEAD`,
    ]);
    const commits = Number.parseInt(counted.stdout.trim(), 10);
    if (counted.code !== 0 || !Number.isInteger(commits)) {
      return deny("Jarvis could not count the commits to push.");
    }
    if (commits === 0) return deny("There is nothing new to push.");
    const tasks = await doneTasks(room);
    if (ctx.cancelled) return deny("Jarvis could not prepare the push in time.");

    const author = authorOf(room);
    const agent = `${author}-agent`;
    const id = randomBytes(16).toString("base64url");
    const marker: RoomMarker = {
      kind: "push",
      team: room.team,
      id,
      agent,
      branch: head.branch,
      commits,
      tasks,
    };
    let text: string;
    try {
      text = formatRoomMarker(marker, lang()).split("\n")[0] as string;
    } catch (e) {
      log(`marker: ${e instanceof Error ? e.message : "error"}`);
      return deny("Jarvis could not prepare the push request.");
    }
    const at = deps.now();
    entries.set(id, {
      req: {
        id,
        team: room.team,
        sessionId: call.sessionId,
        agent,
        branch: head.branch,
        head: headSha,
        commits,
        tasks,
        at,
        text,
      },
      expiresAt: at + REQUEST_TTL_MS,
      room: { conv: room.conv, root: room.root },
    });
    const timer = setTimeout(() => expire(id), REQUEST_TTL_MS);
    timer.unref?.();
    timers.set(id, timer);
    changed();
    await postThread(room, marker);
    try {
      deps.notify?.({ event: "push", conv: room.conv, thread: room.root, team: room.team, text });
    } catch (e) {
      log(`notify: ${e instanceof Error ? e.message : "error"}`);
    }
    return deny(`Jarvis will push this after @${author} approves. Don't push yourself.`);
  }

  async function policy(call: PushCall): Promise<GateDecision> {
    dropExpired();
    const author = ((): string => {
      const row = sessionRow(call.sessionId);
      const room = row === undefined ? undefined : store.fixRoom(row.team);
      return room === undefined ? "the author" : authorOf(room);
    })();
    const waiting = deny(
      `Waiting for @${author}'s OK in Jarvis. Don't retry; Jarvis will push and tell you.`,
    );
    for (const e of entries.values()) if (e.req.sessionId === call.sessionId) return waiting;
    if (building.has(call.sessionId) || pushing.has(call.sessionId)) return waiting;
    building.add(call.sessionId);
    const ctx = { cancelled: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<GateDecision>((resolve) => {
        timer = setTimeout(() => {
          ctx.cancelled = true;
          resolve(deny("Jarvis could not prepare the push in time. Don't push; try again."));
        }, BUILD_TIMEOUT_MS);
      });
      return await Promise.race([build(call, ctx), timeout]);
    } catch (e) {
      log(`policy: ${e instanceof Error ? e.message : "error"}`);
      return deny("Jarvis could not prepare the push request.");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      building.delete(call.sessionId);
    }
  }

  /** fetch the approved commit into a Jarvis-owned bare repo and push it from there. */
  /** The config `git init --bare` writes; anything else in the temp repo is refused. */
  const INIT_KEYS = new Set([
    "core.repositoryformatversion",
    "core.filemode",
    "core.bare",
    "core.logallrefupdates",
    "core.ignorecase",
    "core.precomposeunicode",
    "core.symlinks",
  ]);

  async function performPush(path: string, head: Head, sha: string): Promise<PushDecision> {
    const url =
      deps.resolveUrl?.(head.owner, head.repo) ??
      `https://github.com/${head.owner}/${head.repo}.git`;
    const fail = (reason: string): PushDecision => ({ error: "failed", reason });
    const top = await read(path, ["rev-parse", "--show-toplevel"]);
    const source = top.stdout.trim();
    if (top.code !== 0 || !isAbsolute(source)) return fail("could not find the repository");
    let base: string;
    try {
      const parent = deps.dir ?? join(homedir(), ".config", "jarvis", "fix-push");
      await mkdir(parent, { recursive: true, mode: 0o700 });
      await chmod(parent, 0o700);
      base = await mkdtemp(join(parent, "push-"));
      await chmod(base, 0o700);
    } catch (e) {
      log(`temp dir: ${e instanceof Error ? e.message : "error"}`);
      return fail("could not create a temp dir");
    }
    try {
      const bare = join(base, "repo.git");
      const noHooks = join(base, "no-hooks");
      await mkdir(noHooks);
      const hooks = `core.hooksPath=${noHooks}`;
      const e: NodeJS.ProcessEnv = { ...env(), GIT_NO_LAZY_FETCH: "1" };
      const template = join(base, "no-template");
      await mkdir(template);
      const init = await run(
        ["-c", hooks, "init", "--bare", "--quiet", `--template=${template}`, bare],
        {
          env: e,
          timeoutMs: READ_TIMEOUT_MS,
        },
      );
      if (init.code !== 0) return fail("git init failed");
      const fetched = await run(
        [
          "-C",
          bare,
          "-c",
          hooks,
          "-c",
          "protocol.allow=never",
          "-c",
          "protocol.file.allow=always",
          "fetch",
          "--no-tags",
          "--no-write-fetch-head",
          source,
          sha,
        ],
        { env: e, timeoutMs: FETCH_TIMEOUT_MS },
      );
      const has = await run(["-C", bare, "cat-file", "-e", `${sha}^{commit}`], {
        env: e,
        timeoutMs: READ_TIMEOUT_MS,
      });
      if (fetched.code !== 0 || has.code !== 0) return fail("could not read the commit");
      // Nothing may have added credentials, URLs, includes or hooks to the temp repo's config.
      const cfg = await run(["-C", bare, "config", "--local", "--list", "-z"], {
        env: e,
        timeoutMs: READ_TIMEOUT_MS,
      });
      const keys = cfg.stdout
        .split("\0")
        .filter((x) => x !== "")
        .map((x) => x.split("\n")[0]?.toLowerCase() ?? "");
      if (cfg.code !== 0 || keys.some((k) => !INIT_KEYS.has(k))) {
        log("temp repo config was not the init default");
        return fail("the temp repository was altered");
      }
      // No force: a non-fast-forward is a rejection and is never retried.
      const pushed = await run(
        [
          "-C",
          bare,
          "-c",
          hooks,
          "push",
          "--no-verify",
          "--porcelain",
          url,
          `${sha}:refs/heads/${head.branch}`,
        ],
        { env: e, timeoutMs: PUSH_TIMEOUT_MS },
      );
      if (pushed.code === 0) return { ok: true };
      const s = shortReason(pushed);
      log(`push failed: ${s.reason}`);
      return { error: s.rejected ? "rejected" : "failed", reason: s.reason };
    } catch (e) {
      log(`push: ${e instanceof Error ? e.message : "error"}`);
      return fail("git push failed");
    } finally {
      await rm(base, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function announce(room: FixRoomRow, req: PushRequest): Promise<void> {
    const sha7 = req.head.slice(0, 7);
    const mentions = reviewersOf(room).map((l) => `@${l}-agent`);
    const recheck = req.tasks.length > 0 ? `, re-check ${taskList(req.tasks)}` : "";
    const text = `pushed ${sha7}${recheck}${mentions.length > 0 ? ` ${mentions.join(" ")}` : ""}`;
    try {
      const ep = await deps.rooms.fixEndpoint(room.team, "user");
      if (ep === undefined) throw new Error("no room endpoint");
      const r = await deps.api.post(ep.url, ep.bearer, room.roomId, text);
      if (r.kind !== "ok") throw new Error("the room refused the post");
    } catch (e) {
      log(`room post: ${e instanceof Error ? e.message : "error"}`);
    }
    const seen = pushedTasks.get(room.team) ?? new Set<number>();
    for (const n of req.tasks) seen.add(n);
    pushedTasks.set(room.team, seen);
    await postThread(room, {
      kind: "pushed",
      team: room.team,
      id: req.id,
      sha: req.head,
      tasks: req.tasks,
    });
  }

  async function decide(input: { id: string; push: boolean }): Promise<PushDecision> {
    const e = entries.get(input.id);
    if (e === undefined) return { error: "unknown" };
    // Single flight: a double tap finds nothing.
    entries.delete(input.id);
    clearTimeout(timers.get(input.id));
    timers.delete(input.id);
    changed();
    const { req } = e;
    const tell = (text: string): void => sessions.sendWhenReady(req.sessionId, text);
    if (e.expiresAt <= deps.now()) {
      tell("The push request expired; ask again when ready.");
      return { error: "expired" };
    }
    if (!input.push) {
      await postThread(e.room, { kind: "push-held", team: req.team, id: req.id });
      tell("Not yet — keep working, don't push.");
      return { ok: true };
    }
    const row = sessionRow(req.sessionId);
    const room = row === undefined ? undefined : store.fixRoom(row.team);
    const path = sessions.worktreeOf(req.sessionId);
    if (
      room === undefined ||
      path === undefined ||
      (room.state !== "open" && room.state !== "joined")
    ) {
      return { error: "closed", reason: "the room or the session is gone" };
    }
    const head = headOf(room);
    if (head === undefined) return { error: "moved", reason: "the PR changed" };
    pushing.add(req.sessionId);
    try {
      const cur = await read(path, ["rev-parse", "HEAD"]);
      const branch = await read(path, ["symbolic-ref", "--short", "-q", "HEAD"]);
      if (
        cur.stdout.trim() !== req.head ||
        branch.stdout.trim() !== req.branch ||
        head.branch !== req.branch
      ) {
        tell("Your branch moved after you asked — ask to push again.");
        return { error: "moved" };
      }
      const result = await performPush(path, head, req.head);
      if ("ok" in result) {
        await announce(room, req);
        tell(`Jarvis pushed ${req.head.slice(0, 7)}. Wait for the reviewer's re-check.`);
        return result;
      }
      tell(`The push failed: ${result.reason ?? "unknown"}. Fix it or ask again.`);
      return result;
    } finally {
      pushing.delete(req.sessionId);
    }
  }

  return {
    pending() {
      const now = deps.now();
      return [...entries.values()]
        .filter((e) => e.expiresAt > now)
        .map((e) => ({ ...e.req, tasks: [...e.req.tasks] }));
    },
    decide,
    policy,
    onChange(listener) {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    close() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      entries.clear();
      changeListeners.clear();
    },
    async onResult(r) {
      // Every agent push is denied by policy, so a finished one means the guard was bypassed.
      log(`guard anomaly: a push by session ${r.sessionId} finished ${r.ok ? "ok" : "failed"}`);
    },
  };
}
