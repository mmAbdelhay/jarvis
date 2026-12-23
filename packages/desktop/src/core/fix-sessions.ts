// Per-session fix-room access. Only the session the user chose gets the fix room: its own
// `mcp.json` (one server, `fixroom-<team>`), its own guard settings and its own token, in
// `<baseDir>/<sessionId>/`. Connecting an existing session means quit, then resume the same id
// with those args (so its context carries over); disconnecting or the session ending takes the
// token away again. Nothing here outlives Jarvis: `sweep` deletes every row and dir at startup.
// No Electron imports.
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { type AgentConfig, normalizeLogin, type Session, sessionLabel } from "@jarvis/core";
import type { CollabStore, FixRoomRow } from "@jarvis/platform";
import { FIX_BRIEFS } from "../messages.js";
import { constantTimeEqual, titleOf } from "./fix-rooms.js";
import type { FixGuard } from "./fix-guard.js";
import type { RoomsHost } from "./rooms-host.js";
import type { RoomsMember } from "./rooms-member.js";

export type ConnectTarget =
  | { kind: "existing"; sessionId: string }
  | { kind: "new"; agentId: string; worktree: string; brief: string };

export type ConnectError =
  | "unknown-transcript"
  | "not-claude"
  | "session-live"
  | "rooms-off"
  | "no-checkout"
  | "start-failed"
  | "kill-timeout"
  | "cancelled"
  // The PR head could not be checked out as it is on GitHub.
  | "fork-pr"
  | "pr-head-unknown"
  | "pr-head-mismatch"
  | "branch-diverged"
  | "worktree-dirty"
  | "fetch-failed"
  | "invalid-branch";

const CHECKOUT_ERRORS: readonly ConnectError[] = [
  "pr-head-mismatch",
  "branch-diverged",
  "worktree-dirty",
  "fetch-failed",
  "invalid-branch",
];

export type ConnectResult =
  | { sessionId: string; phase: "started" | "waiting-idle" | "waiting-exit" }
  | { error: ConnectError };

export type FixSessions = {
  options(team: string): Promise<{
    sessions: {
      id: string;
      label: string;
      owner: "jarvis" | "terminal";
      state: string;
      agoMs: number;
      branch?: string;
    }[];
    accounts: { agentId: string; label: string; isDefault: boolean }[];
    defaultWorktree: string;
    brief: string;
  }>;
  connect(team: string, target: ConnectTarget): Promise<ConnectResult>;
  /** Takes the room away from one session (its process keeps running, without room tools). */
  disconnect(sessionId: string): Promise<void>;
  disconnectAll(team: string): Promise<void>;
  /** Sync, for the spawner: `[]` unless a pending-guard / active row of exactly this id exists. */
  argsFor(sessionId: string | undefined): string[];
  /** Sync, for the spawner: the push-less git/gh environment of a fix-room session, else `{}`. */
  envFor(sessionId: string | undefined): Record<string, string | undefined>;
  /** rooms-member's `sessionBearer` for this side's per-session bearers. */
  sessionBearer(
    hostLogin: string,
    bearer: string | undefined,
  ): { token: string } | { refuse: true } | undefined;
  /** The worktree a live fix session was started in (registered by Jarvis, never from a hook). */
  worktreeOf(sessionId: string): string | undefined;
  /** The fix guard's secret → session id lookup (rows that are not revoked). */
  lookupSecret(secret: string): string | undefined;
  /** Startup, before the rooms host warms: every row and every session dir is deleted. */
  sweep(): Promise<void>;
  /** Asynchronous outcomes of a `waiting-*` connect: the restart happened, or why it did not. */
  onResult(listener: (r: { team: string; sessionId: string; error?: string }) => void): () => void;
  close(): void;
};

export type FixSessionsDeps = {
  store: Pick<
    CollabStore,
    | "fixRoom"
    | "fixRooms"
    | "fixRoomJoin"
    | "fixSessions"
    | "putFixSession"
    | "deleteFixSession"
    | "prThread"
  >;
  rooms: Pick<RoomsHost, "fixSessionMember" | "activateFixSession" | "dropFixSession" | "port">;
  member: Pick<RoomsMember, "ensureProxy" | "dropBearer">;
  guard: Pick<FixGuard, "prepare" | "onCheckIn" | "retire">;
  manager: {
    start(input: {
      project: string;
      projectPath: string;
      agent: AgentConfig;
      session?: { id: string; resume: boolean };
    }): Session;
    kill(id: string): void;
    exited(id: string): Promise<void>;
    sendWhenReady(id: string, text: string): void;
    get(id: string): Session | undefined;
    onChange(listener: (sessions: Session[]) => void): () => void;
  };
  /** Every session row Jarvis knows: its own and the process scan's external ones. */
  rows(): Session[];
  agents(): AgentConfig[];
  /** The local project for a project key (name + path), or undefined: no checkout here. */
  project(projectKey: string): Promise<{ name: string; path: string } | undefined>;
  /** Our own login. */
  self(): string | undefined;
  /** A worktree of the project on the PR's head branch at exactly the PR's head commit (Jarvis's own git, with the user's normal
   *  credentials — the fix session itself gets none). */
  checkout(
    projectPath: string,
    branch: string,
    sha: string,
  ): Promise<{ path: string } | { error: string }>;
  /** `~/.config/jarvis/fix-rooms`. */
  dir: string;
  platform: "darwin" | "linux" | "win32";
  now(): number;
  lang?(): "en" | "ar";
  log?(line: string): void;
  /** Tests inject these. */
  isAlive?(pid: number): boolean;
  newId?(): string;
  /** The user's global git config as `git config --global --list -z` prints it (read at connect). */
  gitGlobalConfig?(): Promise<string>;
  /** How long a restart waits for the old process to exit (default 5 s). */
  exitWaitMs?: number;
};

const EXTERNAL_POLL_MS = 2000;
const EXTERNAL_GIVE_UP_MS = 15 * 60_000;
const EXIT_WAIT_MS = 5000;
const SESSIONS_MAX = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const STILL_RUNNING = "still running, quit it and try again";

const isClaude = (a: AgentConfig | undefined): a is AgentConfig =>
  a !== undefined && (a.vendor === undefined || a.vendor === "anthropic");

/**
 * The git/gh environment of a fix-room session: nothing in it can authenticate a push, so an
 * obfuscated agent push fails at the credential step whatever its text looks like. Jarvis itself
 * performs approved pushes with normal credentials.
 */
export function pushlessEnv(
  ghConfigDir: string,
  gitConfigFile: string,
): Record<string, string | undefined> {
  return {
    GIT_ASKPASS: "false",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_GLOBAL: gitConfigFile,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "http.extraHeader",
    GIT_CONFIG_VALUE_1: "",
    SSH_AUTH_SOCK: undefined,
    GIT_SSH_COMMAND:
      "ssh -F /dev/null -o IdentityAgent=none -o IdentitiesOnly=yes -o IdentityFile=/dev/null -o BatchMode=yes",
    GH_TOKEN: undefined,
    GITHUB_TOKEN: undefined,
    GH_ENTERPRISE_TOKEN: undefined,
    GITHUB_ENTERPRISE_TOKEN: undefined,
    GH_CONFIG_DIR: ghConfigDir,
  };
}

const SAFE_KEY =
  /^(user\.|core\.(?!sshcommand$|askpass$|hookspath$)|filter\.lfs\.|init\.|alias\.|color\.|diff\.|merge\.|pull\.|rebase\.|push\.default$|fetch\.prune$)/i;

const quoteValue = (v: string): string =>
  `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

/** A global gitconfig holding only the safe keys of the user's own (`git config --list -z`
 *  output): identity, LFS filters and plain preferences, never urls, http, credentials, includes,
 *  gpg or program overrides. The empty credential.helper is kept. */
export function sanitizedGitConfig(listZ: string): string {
  const out = ['[credential]\n\thelper = ""\n'];
  for (const entry of listZ.split("\0")) {
    const nl = entry.indexOf("\n");
    const key = nl < 0 ? entry : entry.slice(0, nl);
    if (key === "" || !SAFE_KEY.test(key)) continue;
    const value = nl < 0 ? "" : entry.slice(nl + 1);
    const first = key.indexOf(".");
    const last = key.lastIndexOf(".");
    const section = key.slice(0, first);
    const sub = first === last ? undefined : key.slice(first + 1, last);
    const name = key.slice(last + 1);
    const head = sub === undefined ? `[${section}]` : `[${section} ${quoteValue(sub)}]`;
    out.push(`${head}\n\t${name} = ${quoteValue(value)}\n`);
  }
  return out.join("");
}

const readGitGlobal = (): Promise<string> =>
  new Promise((resolve) => {
    execFile(
      "git",
      ["config", "--global", "--list", "-z"],
      { timeout: 5000, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } },
      (err, stdout) => resolve(err === null ? stdout : ""),
    );
  });

/** The first message a fix-room session gets: the author side fixes and asks for pushes, the
 *  reviewer side files findings and re-checks. */
export function fixBrief(side: "author" | "reviewer", title: string, lang: "en" | "ar"): string {
  return FIX_BRIEFS[lang][side](title);
}

function defaultBrief(room: FixRoomRow, author: boolean, lang: "en" | "ar"): string {
  return fixBrief(author ? "author" : "reviewer", titleOf(room), lang);
}

function noticeOf(room: FixRoomRow, brief: string, lang: "en" | "ar"): string {
  const t = titleOf(room);
  return lang === "ar"
    ? `تم ربطك الآن بغرفة الإصلاح "${t}". ${brief}`
    : `You are now connected to fix room "${t}". ${brief}`;
}

const DISCONNECTED = { en: "Disconnected from the fix room.", ar: "تم فصلك عن غرفة الإصلاح." };

export function createFixSessions(deps: FixSessionsDeps): FixSessions {
  const { store, rooms, manager } = deps;
  const log = (line: string): void => deps.log?.(`fix sessions: ${line}`);
  const lang = (): "en" | "ar" => deps.lang?.() ?? "en";
  const isAlive =
    deps.isAlive ??
    ((pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "EPERM";
      }
    });
  const newId = deps.newId ?? randomUUID;
  const listeners = new Set<(r: { team: string; sessionId: string; error?: string }) => void>();
  /** Ids a restart is killing and restarting: their exit is not "the session ended". */
  const restarting = new Set<string>();
  /** Waits for a busy session to go idle, or for an external one to quit. */
  const waits = new Map<
    string,
    { team: string; phase: "waiting-idle" | "waiting-exit"; cancel(): void }
  >();
  /** Disconnected sessions whose dir (settings, secret) stays until they exit or sweep runs. */
  const lingering = new Map<string, string>();
  /** Per-session bearers of member-side sessions that were revoked this run. */
  const revokedBearers: string[] = [];
  /** Restarts in flight: a disconnect during the exit wait marks them cancelled. */
  const restartCtx = new Map<string, { team: string; cancelled: boolean }>();
  const chains = new Map<string, Promise<unknown>>();
  /** Session id → the worktree it was started in (the push request's source). */
  const worktrees = new Map<string, string>();

  const emit = (r: { team: string; sessionId: string; error?: string }): void => {
    for (const l of listeners) {
      try {
        l(r);
      } catch (e) {
        log(`listener failed: ${(e as Error).message}`);
      }
    }
  };

  /** Runs `fn` after everything queued before it for the same session. */
  function lock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const run = (chains.get(id) ?? Promise.resolve()).then(fn, fn);
    const tail = run.catch(() => undefined);
    chains.set(id, tail);
    tail.then(() => {
      if (chains.get(id) === tail) chains.delete(id);
    });
    return run;
  }

  const rowOf = (id: string) => store.fixSessions().find((r) => r.sessionId === id);
  const live = (id: string) => {
    const r = rowOf(id);
    return r !== undefined && r.state !== "revoked" ? r : undefined;
  };

  async function removeDir(dir: string): Promise<void> {
    await rm(dir, { recursive: true, force: true }).catch((e: unknown) => {
      log(`could not delete a session dir: ${e instanceof Error ? e.message : "error"}`);
    });
  }

  /** Takes a session's access away. `ended`: the process is gone (whole dir goes, no notice);
   *  `disconnect`: it keeps running, so only mcp.json goes and settings.json + secret stay (the
   *  retired guard answers pass) until it exits or sweep runs. */
  async function revokeNow(id: string, why: "disconnect" | "ended"): Promise<void> {
    const row = rowOf(id);
    if (row === undefined) {
      const dir = lingering.get(id);
      if (why === "ended" && dir !== undefined) {
        lingering.delete(id);
        await removeDir(dir);
      }
      return;
    }
    const firstTime = row.state !== "revoked";
    // Fail closed first: everything in memory refuses this session before anything can throw.
    deps.guard.retire(id);
    worktrees.delete(id);
    store.putFixSession({ ...row, state: "revoked" });
    if (row.side === "member") {
      revokedBearers.push(row.bearer);
      deps.member.dropBearer(row.bearer);
    }
    if (row.side === "host") {
      try {
        await rooms.dropFixSession(row.team, id);
      } catch (e) {
        // The row stays `revoked` (refused everywhere) and sweep / the next revoke retries.
        log(`could not drop the room member: ${e instanceof Error ? e.message : "error"}`);
        await rm(join(row.dir, "mcp.json"), { force: true }).catch(() => undefined);
        return;
      }
    }
    store.deleteFixSession(id);
    if (why === "ended") {
      lingering.delete(id);
      await removeDir(row.dir);
    } else {
      await rm(join(row.dir, "mcp.json"), { force: true }).catch(() => undefined);
      lingering.set(id, row.dir);
      if (firstTime) manager.sendWhenReady(id, DISCONNECTED[lang()]);
    }
  }
  const revoke = (id: string, why: "disconnect" | "ended"): Promise<void> =>
    lock(id, () => revokeNow(id, why));

  /** A fix session whose process ended: revoked at once (unless a restart is doing it). */
  const offEnd = manager.onChange((all) => {
    for (const s of all) {
      if (s.state !== "done" && s.state !== "dead") continue;
      if (restarting.has(s.id)) continue;
      if (rowOf(s.id) !== undefined || lingering.has(s.id)) {
        void revoke(s.id, "ended").catch((e: unknown) => {
          log(`revoke on exit: ${e instanceof Error ? e.message : "error"}`);
        });
      }
    }
  });

  /** The guard checked in: the token is live from here. */
  const offCheckIn = deps.guard.onCheckIn((id) => {
    void lock(id, async () => {
      const row = rowOf(id);
      if (row === undefined || row.state !== "pending-guard") return;
      if (row.side === "host") {
        try {
          await rooms.activateFixSession(row.team, id);
        } catch (e) {
          log(`activate: ${e instanceof Error ? e.message : "error"}`);
          await revokeNow(id, "disconnect");
          return;
        }
      }
      const now = rowOf(id);
      if (now === undefined || now.state !== "pending-guard") return;
      store.putFixSession({ ...now, state: "active" });
    }).catch((e: unknown) => log(`check-in: ${e instanceof Error ? e.message : "error"}`));
  });

  type Access = { room: FixRoomRow; side: "host" | "member"; url: string; token: string };

  /** Where a session of this room connects: the host's partyline, or the host's proxy. Checked
   *  before anything is killed or written. */
  async function access(team: string): Promise<Access | ConnectError> {
    const room = store.fixRoom(team);
    if (room === undefined) return "rooms-off";
    if (room.hosted) {
      const port = rooms.port();
      if (port === undefined || room.state !== "open") return "rooms-off";
      return { room, side: "host", url: `http://127.0.0.1:${port}/mcp`, token: "" };
    }
    if (room.state !== "joined" || store.fixRoomJoin(team) === undefined) return "rooms-off";
    if (room.projectKey === "") return "no-checkout";
    try {
      const proxy = await deps.member.ensureProxy(room.hostLogin);
      return { room, side: "member", url: proxy.url, token: "" };
    } catch (e) {
      log(`proxy: ${e instanceof Error ? e.message : "error"}`);
      return "rooms-off";
    }
  }

  /** Mints the session's token, writes its row (pending-guard) and its dir, returns nothing: the
   *  spawner then asks `argsFor`. A failure takes everything it made back. */
  async function install(
    a: Access,
    id: string,
    cancelled: () => boolean = () => false,
  ): Promise<void> {
    const { room } = a;
    const dir = join(deps.dir, id);
    lingering.delete(id);
    const secret = randomBytes(32).toString("hex");
    const hash = createHash("sha256").update(id).digest("hex").slice(0, 8);
    let name: string;
    let bearer: string;
    if (a.side === "host") {
      const m = await rooms.fixSessionMember(room.team, id);
      name = m.name;
      bearer = m.token;
    } else {
      name = `fx-${hash}`;
      bearer = randomBytes(32).toString("hex");
    }
    if (cancelled()) {
      // A disconnect landed while we waited: nothing is written, nothing is resumed.
      if (a.side === "host") await rooms.dropFixSession(room.team, id).catch(() => undefined);
      throw new Error("cancelled");
    }
    // Before any server start or reconcile (a row-less member would be swept as stale).
    store.putFixSession({
      sessionId: id,
      team: room.team,
      side: a.side,
      memberName: name,
      bearer,
      guardSecret: secret,
      dir,
      state: "pending-guard",
      createdAt: deps.now(),
    });
    try {
      await mkdir(deps.dir, { recursive: true, mode: 0o700 });
      await chmod(deps.dir, 0o700).catch(() => undefined);
      await mkdir(join(dir, "gh"), { recursive: true, mode: 0o700 });
      await deps.guard.prepare({ sessionId: id, dir, secret, platform: deps.platform });
      const gitFile = join(dir, "gitconfig");
      const listed = await (deps.gitGlobalConfig ?? readGitGlobal)().catch(() => "");
      await writeFile(gitFile, sanitizedGitConfig(listed), { mode: 0o600 });
      await chmod(gitFile, 0o600);
      const file = join(dir, "mcp.json");
      const server = {
        type: "http",
        url: a.url,
        headers: { Authorization: `Bearer ${bearer}` },
      };
      await writeFile(
        file,
        `${JSON.stringify({ mcpServers: { [`fixroom-${room.team}`]: server } }, null, 2)}\n`,
        { mode: 0o600 },
      );
      await chmod(file, 0o600);
    } catch (e) {
      await revoke(id, "ended").catch(() => undefined);
      throw e;
    }
  }

  const startFailure = (e: unknown): ConnectError => {
    const msg = e instanceof Error ? e.message : "";
    if (msg === "session-live") return "session-live";
    if (msg === "resume-unsupported") return "not-claude";
    log(`start: ${msg || "error"}`);
    return "start-failed";
  };

  /** Starts the session with its room args; on failure the access is taken back. */
  async function startInto(
    a: Access,
    id: string,
    input: {
      project: string;
      projectPath: string;
      agent: AgentConfig;
      resume: boolean;
      text: string;
    },
  ): Promise<ConnectError | undefined> {
    try {
      await install(a, id, () => restartCtx.get(id)?.cancelled === true);
    } catch (e) {
      if (e instanceof Error && e.message === "cancelled") return "cancelled";
      log(`install: ${e instanceof Error ? e.message : "error"}`);
      return "start-failed";
    }
    try {
      manager.start({
        project: input.project,
        projectPath: input.projectPath,
        agent: input.agent,
        session: { id, resume: input.resume },
      });
    } catch (e) {
      await revoke(id, "ended").catch(() => undefined);
      return startFailure(e);
    }
    worktrees.set(id, input.projectPath);
    manager.sendWhenReady(id, input.text);
    return undefined;
  }

  const exitedWithin = async (id: string): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), deps.exitWaitMs ?? EXIT_WAIT_MS);
    });
    try {
      return await Promise.race([manager.exited(id).then(() => true as const), timeout]);
    } finally {
      clearTimeout(timer);
    }
  };

  /** Quit (when still alive), then resume the same id with the room's args. The new row is
   *  written only after the old process has really exited, so its exit cannot revoke it. */
  async function restartInto(
    a: Access,
    id: string,
    project: { name: string; path: string },
    agent: AgentConfig,
    killFirst: boolean,
  ): Promise<ConnectError | undefined> {
    restarting.add(id);
    restartCtx.set(id, { team: a.room.team, cancelled: false });
    try {
      if (killFirst) {
        try {
          manager.kill(id);
        } catch {
          // already gone
        }
        if (!(await exitedWithin(id))) return "kill-timeout";
      }
      if (restartCtx.get(id)?.cancelled === true) return "cancelled";
      const brief = defaultBrief(a.room, isAuthor(a.room), lang());
      return await startInto(a, id, {
        project: project.name,
        projectPath: project.path,
        agent,
        resume: true,
        text: noticeOf(a.room, brief, lang()),
      });
    } finally {
      restarting.delete(id);
      restartCtx.delete(id);
    }
  }

  /** The PR's head from the stored `gh pr view` snapshot ("" when not known). */
  const headOf = (room: FixRoomRow): { branch: string; sha: string; fork: boolean } => {
    const none = { branch: "", sha: "", fork: false };
    const json = store.prThread(room.conv, room.root)?.gh ?? "";
    if (json === "") return none;
    try {
      const v = JSON.parse(json) as {
        headRefName?: unknown;
        headRefOid?: unknown;
        isCrossRepository?: unknown;
      };
      return {
        branch: typeof v.headRefName === "string" ? v.headRefName : "",
        sha: typeof v.headRefOid === "string" ? v.headRefOid : "",
        fork: v.isCrossRepository === true,
      };
    } catch {
      return none;
    }
  };

  /** A branch-ish name to prefill when the PR's head is not known yet: `fix-<repo>-<n>`. */
  const fallbackWorktree = (room: FixRoomRow): string => {
    const name = (room.repo.split("/").pop() ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "");
    return `fix-${name === "" ? "pr" : name}-${room.number}`;
  };

  const isAuthor = (room: FixRoomRow): boolean => {
    const me = deps.self();
    return me !== undefined && normalizeLogin(me) === normalizeLogin(room.author);
  };

  function setWait(
    team: string,
    id: string,
    phase: "waiting-idle" | "waiting-exit",
    cancel: () => void,
  ): void {
    waits.set(id, {
      team,
      phase,
      cancel: () => {
        cancel();
        waits.delete(id);
      },
    });
  }

  /** Reports a finished asynchronous connect. */
  const finish = (team: string, id: string, error: string | undefined): void => {
    waits.delete(id);
    if (error !== undefined) log(`${id}: ${error}`);
    emit({ team, sessionId: id, ...(error === undefined ? {} : { error }) });
  };

  function watchIdle(a: Access, s: Session, agent: AgentConfig): void {
    const id = s.id;
    const off = manager.onChange((all) => {
      const now = all.find((x) => x.id === id);
      if (now === undefined || now.state === "done" || now.state === "dead") {
        off();
        return finish(a.room.team, id, "the session ended before it went idle");
      }
      if (now.state !== "waiting") return;
      off();
      waits.delete(id);
      void (async () => {
        const again = await access(a.room.team);
        if (typeof again === "string") return finish(a.room.team, id, again);
        const err = await restartInto(
          again,
          id,
          { name: now.project ?? "", path: now.projectPath },
          agent,
          true,
        );
        finish(a.room.team, id, err);
      })().catch((e: unknown) => finish(a.room.team, id, e instanceof Error ? e.message : "error"));
    });
    setWait(a.room.team, id, "waiting-idle", off);
  }

  function watchExit(
    a: Access,
    s: Session,
    resumeId: string,
    pid: number,
    agent: AgentConfig,
  ): void {
    let ticks = 0;
    const limit = EXTERNAL_GIVE_UP_MS / EXTERNAL_POLL_MS;
    const timer = setInterval(() => {
      ticks += 1;
      if (isAlive(pid)) {
        if (ticks >= limit) {
          clearInterval(timer);
          finish(a.room.team, resumeId, STILL_RUNNING);
        }
        return;
      }
      clearInterval(timer);
      waits.delete(resumeId);
      void (async () => {
        const again = await access(a.room.team);
        if (typeof again === "string") return finish(a.room.team, resumeId, again);
        const err = await restartInto(
          again,
          resumeId,
          { name: s.project ?? "", path: s.projectPath },
          agent,
          false,
        );
        finish(a.room.team, resumeId, err);
      })().catch((e: unknown) =>
        finish(a.room.team, resumeId, e instanceof Error ? e.message : "error"),
      );
    }, EXTERNAL_POLL_MS);
    timer.unref?.();
    setWait(a.room.team, resumeId, "waiting-exit", () => clearInterval(timer));
  }

  async function connectExisting(a: Access, sessionId: string): Promise<ConnectResult> {
    if (live(sessionId) !== undefined) return { error: "session-live" };
    const own = manager.get(sessionId);
    const pending = waits.get(sessionId);
    if (pending !== undefined) return { sessionId, phase: pending.phase };
    if (own !== undefined) {
      const agent = deps.agents().find((x) => x.id === own.agentId);
      if (!isClaude(agent)) return { error: "not-claude" };
      if (own.state === "waiting" || own.state === "done" || own.state === "dead") {
        const err = await restartInto(
          a,
          sessionId,
          { name: own.project ?? "", path: own.projectPath },
          agent,
          own.state === "waiting",
        );
        return err === undefined ? { sessionId, phase: "started" } : { error: err };
      }
      watchIdle(a, own, agent);
      return { sessionId, phase: "waiting-idle" };
    }
    const ext = deps.rows().find((r) => r.id === sessionId && r.origin === "external");
    const resumeId =
      ext?.transcriptPath === undefined ? "" : basename(ext.transcriptPath).replace(/\.jsonl$/, "");
    if (
      ext === undefined ||
      ext.transcriptBy !== "pid" ||
      !UUID.test(resumeId) ||
      ext.agentId === "" ||
      ext.projectPath === "" ||
      ext.pid === undefined
    ) {
      return { error: "unknown-transcript" };
    }
    const agent = deps.agents().find((x) => x.id === ext.agentId);
    if (!isClaude(agent)) return { error: "not-claude" };
    if (live(resumeId) !== undefined || manager.get(resumeId) !== undefined) {
      return { error: "session-live" };
    }
    watchExit(a, ext, resumeId, ext.pid, agent);
    return { sessionId: resumeId, phase: "waiting-exit" };
  }

  async function connectNew(
    a: Access,
    t: Extract<ConnectTarget, { kind: "new" }>,
  ): Promise<ConnectResult> {
    const agent = deps.agents().find((x) => x.id === t.agentId);
    if (!isClaude(agent)) return { error: "not-claude" };
    const project = await deps.project(a.room.projectKey);
    if (project === undefined) return { error: "no-checkout" };
    // The PR's head branch at its head commit, in a worktree of its own. A fork's branch name is
    // not origin's, and a branch other than the head is not the PR.
    const head = headOf(a.room);
    if (head.fork) return { error: "fork-pr" };
    if (head.branch === "" || head.sha === "") return { error: "pr-head-unknown" };
    const wanted = t.worktree.trim();
    if (wanted !== "" && wanted !== head.branch) return { error: "pr-head-mismatch" };
    const tree = await deps.checkout(project.path, head.branch, head.sha);
    if ("error" in tree) {
      log(`checkout: ${tree.error}`);
      const code = CHECKOUT_ERRORS.find((c) => c === tree.error);
      return { error: code ?? "start-failed" };
    }
    const id = newId();
    const err = await startInto(a, id, {
      project: project.name,
      projectPath: tree.path,
      agent,
      resume: false,
      text: t.brief,
    });
    return err === undefined ? { sessionId: id, phase: "started" } : { error: err };
  }

  async function disconnectAll(team: string): Promise<void> {
    // A pending connect to this room must not fire once the room's access is gone.
    for (const w of [...waits.values()]) if (w.team === team) w.cancel();
    for (const c of restartCtx.values()) if (c.team === team) c.cancelled = true;
    for (const r of store.fixSessions(team)) await revoke(r.sessionId, "disconnect");
  }

  return {
    async options(team) {
      const room = store.fixRoom(team);
      const claude = deps.agents().filter(isClaude);
      const accounts = claude.map((a) => ({
        agentId: a.id,
        label: a.id,
        isDefault: a.default === true,
      }));
      const project = room === undefined ? undefined : await deps.project(room.projectKey);
      const rows = project === undefined ? [] : deps.rows();
      const sessions = rows
        .filter(
          (s) =>
            resolve(s.projectPath) === resolve(project?.path ?? "") &&
            isClaude(deps.agents().find((a) => a.id === s.agentId)),
        )
        .sort((x, y) => y.lastActivityAt - x.lastActivityAt)
        .slice(0, SESSIONS_MAX)
        .map((s) => ({
          id: s.id,
          label: sessionLabel(s),
          owner: manager.get(s.id) !== undefined ? ("jarvis" as const) : ("terminal" as const),
          state: s.state,
          agoMs: Math.max(0, deps.now() - s.lastActivityAt),
          ...(s.branch === undefined ? {} : { branch: s.branch }),
        }));
      return {
        sessions,
        accounts,
        defaultWorktree: room === undefined ? "" : headOf(room).branch || fallbackWorktree(room),
        brief: room === undefined ? "" : defaultBrief(room, isAuthor(room), lang()),
      };
    },

    async connect(team, target) {
      const a = await access(team);
      if (typeof a === "string") return { error: a };
      try {
        return target.kind === "existing"
          ? await connectExisting(a, target.sessionId)
          : await connectNew(a, target);
      } catch (e) {
        return { error: startFailure(e) };
      }
    },

    disconnect(sessionId) {
      waits.get(sessionId)?.cancel();
      const ctx = restartCtx.get(sessionId);
      if (ctx !== undefined) ctx.cancelled = true;
      return revoke(sessionId, "disconnect");
    },

    disconnectAll,

    argsFor(sessionId) {
      if (sessionId === undefined) return [];
      const r = live(sessionId);
      if (r === undefined) return [];
      return ["--settings", join(r.dir, "settings.json"), "--mcp-config", join(r.dir, "mcp.json")];
    },

    envFor(sessionId) {
      if (sessionId === undefined) return {};
      const r = live(sessionId);
      return r === undefined ? {} : pushlessEnv(join(r.dir, "gh"), join(r.dir, "gitconfig"));
    },

    sessionBearer(hostLogin, bearer) {
      if (bearer === undefined) return undefined;
      if (revokedBearers.some((b) => constantTimeEqual(b, bearer))) return { refuse: true };
      // A real fix token sent straight to the proxy is never accepted: only the swap reaches it.
      for (const r of store.fixRooms()) {
        if (r.hosted) continue;
        const j = store.fixRoomJoin(r.team);
        if (
          j !== undefined &&
          (constantTimeEqual(j.agentToken, bearer) || constantTimeEqual(j.userToken, bearer))
        ) {
          return { refuse: true };
        }
      }
      const row = store
        .fixSessions()
        .find((r) => r.side === "member" && constantTimeEqual(r.bearer, bearer));
      if (row === undefined) return undefined;
      const room = store.fixRoom(row.team);
      const join = store.fixRoomJoin(row.team);
      if (
        row.state !== "active" ||
        room === undefined ||
        room.hosted ||
        room.state !== "joined" ||
        join === undefined ||
        join.agentToken === "" ||
        normalizeLogin(room.hostLogin) !== normalizeLogin(hostLogin)
      ) {
        return { refuse: true };
      }
      return { token: join.agentToken };
    },

    worktreeOf(sessionId) {
      return live(sessionId) === undefined ? undefined : worktrees.get(sessionId);
    },

    lookupSecret(secret) {
      return store
        .fixSessions()
        .find((r) => r.state !== "revoked" && constantTimeEqual(r.guardSecret, secret))?.sessionId;
    },

    async sweep() {
      for (const w of [...waits.values()]) w.cancel();
      // Synchronously, before any await: every row refuses (argsFor, envFor, lookupSecret,
      // sessionBearer) at once; only then the slow drops.
      const rows = store.fixSessions();
      for (const r of rows) {
        deps.guard.retire(r.sessionId);
        worktrees.delete(r.sessionId);
        store.putFixSession({ ...r, state: "revoked" });
        if (r.side === "member") revokedBearers.push(r.bearer);
      }
      for (const r of rows) {
        if (r.side === "host") {
          await rooms.dropFixSession(r.team, r.sessionId).catch((e: unknown) => {
            log(`sweep: ${e instanceof Error ? e.message : "error"}`);
          });
        }
        store.deleteFixSession(r.sessionId);
        await removeDir(r.dir);
      }
      for (const dir of lingering.values()) await removeDir(dir);
      lingering.clear();
      const names = await readdir(deps.dir).catch(() => [] as string[]);
      for (const n of names) if (UUID.test(n)) await removeDir(join(deps.dir, n));
    },

    onResult(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    close() {
      offEnd();
      offCheckIn();
      for (const w of [...waits.values()]) w.cancel();
    },
  };
}
