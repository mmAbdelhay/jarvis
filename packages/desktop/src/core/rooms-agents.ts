// Agent wiring for rooms: which agents may carry the guard (R-A1-2), the guard install plus MCP
// config for them, and the approval watcher that turns the guard's log into notifications.
// No Electron imports; the platform arrives as a parameter.
import { existsSync, type FSWatcher, mkdirSync, statSync, watch, writeFileSync } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import {
  type InstallGuardOptions,
  guardInstalled as platformGuardInstalled,
  installGuard as platformInstallGuard,
  writePrivateFileAtomic,
} from "@jarvis/platform";

export type Eligibility =
  | { eligible: true; configDir: string }
  | { eligible: false; reason: "default-config-dir" | "not-claude" };

export type Prepared = { args: string[]; reason?: string };

type RoomsLike = {
  ensureTeam(projectKey: string): Promise<string>;
  localMember(projectKey: string, agentId: string): Promise<string>;
  port(): number | undefined;
};

export type RoomsAgentsDeps = {
  rooms: RoomsLike;
  agent(agentId: string): AgentConfig | undefined;
  /** The project's collab key, or undefined when it has no git remote. */
  projectKey(projectPath: string): Promise<string | undefined>;
  /** Partyline's hooks/ directory: room-guard.mjs and weights.json. */
  guardSourceDir(): string;
  platform: "darwin" | "linux" | "win32";
  /** collab.allowGuardInDefaultClaudeDir. */
  allowDefaultDir(): boolean;
  /** `desktop` carries the (sanitized) action; `push` never does. */
  notify(desktop: string, push: string): void;
  /** True while a Jarvis session runs with this (resolved, absolute) config dir, whichever agent
   *  it belongs to: two agents may share one dir; the dir is then left alone. */
  isLive?(configDir: string): boolean;
  /** Defaults to os.homedir; the default config dir is `<home>/.claude`. */
  homedir?(): string;
  /** Defaults to process.execPath. */
  execPath?: string;
  /** Defaults to process.versions.electron !== undefined. */
  electron?: boolean;
  installGuard?(opts: InstallGuardOptions): Promise<{ changed: boolean }>;
  guardInstalled?(configDir: string): Promise<boolean>;
  log?(message: string): void;
};

export type RoomsAgents = {
  eligibility(agent: AgentConfig): Eligibility;
  /** `ifChanged` returns the cached args untouched when this agent and project are already prepared. */
  prepareAgent(
    agentId: string,
    projectPath: string,
    options?: { ifChanged?: boolean },
  ): Promise<Prepared>;
  /**
   * Extension point for rooms hosted elsewhere: added to the config of that project's team only,
   * from the next prepare on.
   */
  addServer(projectKey: string, name: string, url: string, token: string): void;
  removeServer(projectKey: string, name: string): void;
  /** The args prepared for this agent and project (sync, for the spawner); empty if none. A
   *  cached entry whose guard has since gone is dropped (checked in the background, at most every
   *  5 s) and prepared again. */
  cachedArgs(agent: AgentConfig, projectPath: string): string[];
  /** Prepares again every (agent, project) that was deferred because its agent was live and has no
   *  live session now. Call when a session ends. */
  retryDeferred(): Promise<void>;
  /** Drops cached args whose guard is no longer installed, and prepares those again. */
  revalidate(): Promise<void>;
  /** Starts tailing a configDir's guard log. Idempotent. */
  watchApprovals(agentId: string, configDir: string): ApprovalWatcher;
  /** I4: after a config change, deletes the room MCP config of every (agent, project) whose
   *  project or agent is gone, or whose agent no longer carries the guard in that dir. */
  retain(projectPaths: readonly string[]): Promise<void>;
  /**
   * I4 after a restart: the room MCP configs an earlier run left in the config dirs of these
   * agents. A file of a team that is not served (`teams`: team → project key) goes, as does every
   * file in a dir no agent may carry the guard in; a served team's file loses the servers that are
   * neither its own nor a contact's room added for that project. Files this run wrote are left.
   */
  sweep(agents: readonly AgentConfig[], teams: ReadonlyMap<string, string>): Promise<void>;
  close(): void;
};

export type ApprovalWatcher = {
  /** Reads what was appended since the last scan; the fs watcher calls this. */
  scan(): Promise<void>;
  close(): void;
};

/** Control and bidi characters never reach a notification; whitespace collapses; capped. */
export function safeActionText(raw: string, max = 120): string {
  const clean = raw
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const expandHome = (dir: string): string =>
  dir === "~" || dir.startsWith("~/") ? join(homedir(), dir.slice(1)) : dir;

/** A Claude Code agent's resolved config dir: its configDir, or `<home>/.claude`. */
export function agentConfigDir(agent: Pick<AgentConfig, "configDir">, home = homedir()): string {
  return agent.configDir === undefined
    ? resolve(home, ".claude")
    : resolve(expandHome(agent.configDir));
}

/** Whether the partyline guard is installed in this config dir (its script is there). */
export function guardPresent(configDir: string): boolean {
  return existsSync(join(configDir, "partyline", "room-guard.mjs"));
}

/**
 * The guard's per-session "instructed by a room" mark: the same path room-guard.mjs's
 * markFile() uses (`<config>/partyline/instructed/<session id, [^A-Za-z0-9_-] → _>`).
 */
export function guardMarkFile(configDir: string, sessionId: string): string {
  return join(configDir, "partyline", "instructed", sessionId.replace(/[^A-Za-z0-9_-]/g, "_"));
}

/** C1: the session's mark is set. Throws on anything but a missing mark (callers fail closed). */
export function guardMarked(configDir: string, sessionId: string): boolean {
  try {
    statSync(guardMarkFile(configDir, sessionId));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * C1: sets the mark the way the guard does (`{room, at}`), so the session is weighed as
 * instructed by someone other than its operator until the operator speaks.
 */
export function markGuardSession(configDir: string, sessionId: string, at = new Date()): void {
  const file = guardMarkFile(configDir, sessionId);
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ room: "jarvis-contact", at: at.toISOString() }));
}

/**
 * Any tool call to a contact's room server (rooms-<team>-<login>): marks the guard of every live
 * session that has that server, i.e. runs in a project joined to that host (the member token
 * names the project; an unknown token falls back to all of the host's projects). The request
 * does not say which session sent it, so more are marked rather than fewer. Returns the marked
 * session ids; a mark that cannot be written throws (the call is then refused).
 */
export async function markRoomCallers(opts: {
  hostLogin: string;
  token: string | undefined;
  rooms: readonly { hostLogin: string; projectKey: string; token: string; role?: string }[];
  sessions: readonly { id: string; projectPath: string; state: string }[];
  /** The session's guarded config dir, or undefined when it has no guard. */
  guardDir(sessionId: string): string | undefined;
  projectKey(projectPath: string): Promise<string | undefined>;
  mark?(configDir: string, sessionId: string): void;
}): Promise<string[]> {
  const host = opts.hostLogin.toLowerCase();
  const rows = opts.rooms.filter((r) => r.hostLogin.toLowerCase() === host && r.role !== "user");
  const named = rows.filter((r) => opts.token !== undefined && r.token === opts.token);
  const keys = new Set((named.length > 0 ? named : rows).map((r) => r.projectKey));
  const mark = opts.mark ?? markGuardSession;
  const marked: string[] = [];
  for (const s of opts.sessions) {
    if (s.state === "done" || s.state === "dead") continue;
    const dir = opts.guardDir(s.id);
    if (dir === undefined) continue;
    const key = await opts.projectKey(s.projectPath);
    if (key === undefined || !keys.has(key)) continue;
    mark(dir, s.id);
    marked.push(s.id);
  }
  return marked;
}

const ROOM_FILE = /^jarvis-rooms\.(.+)\.mcp\.json$/;

/**
 * I4: the room MCP configs (`jarvis-rooms.<team>.mcp.json`) in these config dirs. `allowed` names
 * the servers a team's file may keep, or is undefined when the team is not served: the file is
 * then deleted (as is one that does not parse, or keeps no server). Returns the files touched.
 */
export async function sweepRoomConfigs(opts: {
  configDirs: readonly string[];
  allowed(team: string): ReadonlySet<string> | undefined;
  skip?(file: string): boolean;
  log?: ((message: string) => void) | undefined;
}): Promise<string[]> {
  const touched: string[] = [];
  for (const dir of new Set(opts.configDirs.map((d) => resolve(d)))) {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const team = ROOM_FILE.exec(name)?.[1];
      if (team === undefined) continue;
      const file = join(dir, name);
      if (opts.skip?.(file) === true) continue;
      try {
        const keep = opts.allowed(team);
        let parsed: { mcpServers?: Record<string, unknown> } | undefined;
        if (keep !== undefined) {
          try {
            parsed = JSON.parse(await readFile(file, "utf8")) as typeof parsed;
          } catch {
            parsed = undefined;
          }
        }
        const servers = parsed?.mcpServers;
        if (keep === undefined || parsed === undefined || servers === undefined) {
          await rm(file, { force: true });
          touched.push(file);
          continue;
        }
        const gone = Object.keys(servers).filter((k) => !keep.has(k));
        if (gone.length === 0) continue;
        for (const k of gone) delete servers[k];
        if (Object.keys(servers).length === 0) await rm(file, { force: true });
        else await writePrivateFileAtomic(file, `${JSON.stringify(parsed, null, 2)}\n`);
        touched.push(file);
      } catch (error) {
        opts.log?.(`[rooms] could not sweep ${name}: ${(error as Error).message}`);
      }
    }
  }
  return touched;
}

export function createRoomsAgents(deps: RoomsAgentsDeps): RoomsAgents {
  const home = deps.homedir ?? homedir;
  const defaultDir = resolve(home(), ".claude");
  const extra = new Map<string, Map<string, { url: string; token: string }>>();
  const cache = new Map<string, string[]>();
  const cacheDirs = new Map<string, string>();
  /** What the guard looked like when the args were prepared: cachedArgs compares it, synchronously. */
  const fingerprints = new Map<string, { files: string[]; settingsMtime: number | undefined }>();
  const mtimeOf = (file: string): number | undefined => {
    try {
      return statSync(file).mtimeMs;
    } catch {
      return undefined;
    }
  };
  /** I4: the room MCP config written for each (agent, project), so it can be deleted again. */
  const files = new Map<string, { configDir: string; file: string; key: string }>();
  /** Prepares that returned `agent-live`: run again once no session holds the config dir. */
  const deferred = new Map<string, { agentId: string; projectPath: string; configDir: string }>();
  let lastRevalidate = 0;
  const watchers = new Map<string, ApprovalWatcher>();
  const chains = new Map<string, Promise<unknown>>();
  const install = deps.installGuard ?? platformInstallGuard;
  const guardIsInstalled = deps.guardInstalled ?? platformGuardInstalled;
  const electron = deps.electron ?? process.versions.electron !== undefined;
  const execPath = deps.execPath ?? process.execPath;
  let closed = false;

  const isClaude = (agent: AgentConfig): boolean =>
    agent.vendor === "anthropic" || basename(agent.command).toLowerCase().startsWith("claude");

  const eligibility = (agent: AgentConfig): Eligibility => {
    if (!isClaude(agent)) return { eligible: false, reason: "not-claude" };
    const configDir =
      agent.configDir === undefined ? defaultDir : resolve(expandHome(agent.configDir));
    if (configDir === defaultDir && !deps.allowDefaultDir()) {
      return { eligible: false, reason: "default-config-dir" };
    }
    return { eligible: true, configDir };
  };

  const cacheKey = (agentId: string, projectPath: string): string => `${agentId}\0${projectPath}`;

  /** One prepare at a time per configDir: they read and rewrite the same settings.json. */
  function serialized<T>(configDir: string, work: () => Promise<T>): Promise<T> {
    const run = (chains.get(configDir) ?? Promise.resolve()).catch(() => undefined).then(work);
    chains.set(configDir, run);
    run
      .catch(() => undefined)
      .then(() => {
        if (chains.get(configDir) === run) chains.delete(configDir);
      });
    return run;
  }

  /**
   * I4: an (agent, project) that may not have room servers any more: its cached args go and its
   * MCP config file is deleted (unless another prepared agent still uses that same file). `also`
   * is a file to delete even when this run never wrote it (one left by an earlier run).
   */
  async function dropFile(ck: string, also?: string): Promise<void> {
    cache.delete(ck);
    cacheDirs.delete(ck);
    fingerprints.delete(ck);
    const known = files.get(ck);
    files.delete(ck);
    for (const file of new Set([known?.file, also])) {
      if (file === undefined) continue;
      if ([...files.values()].some((f) => f.file === file)) continue;
      await rm(file, { force: true }).catch((error: unknown) => {
        deps.log?.(`[rooms] could not delete ${basename(file)}: ${(error as Error).message}`);
      });
    }
  }

  /** The early exits of a prepare (I4): no room servers, so no MCP config left behind. */
  async function refuse(ck: string, reason: string, also?: string): Promise<Prepared> {
    await dropFile(ck, also);
    return { args: [], reason };
  }

  async function prepareAgent(
    agentId: string,
    projectPath: string,
    options: { ifChanged?: boolean } = {},
  ): Promise<Prepared> {
    if (closed) return { args: [], reason: "closed" };
    const ck = cacheKey(agentId, projectPath);
    const agent = deps.agent(agentId);
    if (agent === undefined) return refuse(ck, "unknown-agent");
    const verdict = eligibility(agent);
    if (!verdict.eligible) return refuse(ck, verdict.reason);
    const cached = cache.get(ck);
    if (options.ifChanged && cached) return { args: cached };
    const key = await deps.projectKey(projectPath);
    if (key === undefined) return refuse(ck, "no-project-key");
    const { configDir } = verdict;
    const known = files.get(ck);
    if (known !== undefined && (known.configDir !== configDir || known.key !== key)) {
      await dropFile(ck);
    }
    return serialized(configDir, () => prepareLocked(agentId, projectPath, key, configDir));
  }

  async function prepareLocked(
    agentId: string,
    projectPath: string,
    key: string,
    configDir: string,
  ): Promise<Prepared> {
    if (closed) return { args: [], reason: "closed" };
    const team = await deps.rooms.ensureTeam(key);
    const token = await deps.rooms.localMember(key, agentId);
    // One file per team: an agent in another project never sees this project's token.
    const file = join(configDir, `jarvis-rooms.${team}.mcp.json`);
    const ck = cacheKey(agentId, projectPath);
    const port = deps.rooms.port();
    if (port === undefined) return refuse(ck, "rooms-off", file);
    if (closed) return { args: [], reason: "closed" };

    await mkdir(configDir, { recursive: true, mode: 0o700 });
    if (deps.isLive?.(configDir) === true) {
      // Hooks are read at start-up: rewriting them under a running agent is unsafe. Without the
      // guard already in place the agent must not get room servers; it is prepared again when its
      // session ends (retryDeferred).
      if (!(await guardIsInstalled(configDir))) {
        deferred.set(ck, { agentId, projectPath, configDir });
        return refuse(ck, "agent-live", file);
      }
    } else {
      await install({
        configDir,
        guardSourceDir: deps.guardSourceDir(),
        nodeCommand: electron ? ["ELECTRON_RUN_AS_NODE=1", execPath] : [execPath],
        platform: deps.platform,
      });
    }

    const mcpServers: Record<string, unknown> = {
      [`rooms-${team}`]: {
        type: "http",
        url: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
      },
    };
    for (const [name, s] of extra.get(key) ?? []) {
      mcpServers[name] = {
        type: "http",
        url: s.url,
        headers: { Authorization: `Bearer ${s.token}` },
      };
    }
    await writePrivateFileAtomic(file, `${JSON.stringify({ mcpServers }, null, 2)}\n`);
    files.set(ck, { configDir, file, key });
    if (closed) return { args: [], reason: "closed" };

    watchApprovals(agentId, configDir);
    const args = ["--mcp-config", file];
    cache.set(ck, args);
    cacheDirs.set(ck, configDir);
    // The guard files present now (the guard and, on Windows, its wrapper) must stay present.
    const guardFiles = ["room-guard.mjs", "run-guard.cmd"]
      .map((f) => join(configDir, "partyline", f))
      .filter((f) => existsSync(f));
    // The MCP config too: deleted (I4), the cached args point at nothing.
    guardFiles.push(file);
    fingerprints.set(ck, {
      files: guardFiles,
      settingsMtime: mtimeOf(join(configDir, "settings.json")),
    });
    deferred.delete(ck);
    return { args };
  }

  async function retryDeferred(): Promise<void> {
    for (const [ck, d] of [...deferred]) {
      if (closed) return;
      if (deps.isLive?.(d.configDir) === true) continue;
      deferred.delete(ck);
      await prepareAgent(d.agentId, d.projectPath).catch((error: unknown) => {
        deps.log?.(`[rooms] deferred prepare ${d.agentId} failed: ${(error as Error).message}`);
      });
    }
  }

  async function revalidate(): Promise<void> {
    for (const [ck, configDir] of [...cacheDirs]) {
      if (closed) return;
      if (!cache.has(ck) || (await guardIsInstalled(configDir))) continue;
      cache.delete(ck);
      cacheDirs.delete(ck);
      const [agentId, projectPath] = ck.split("\0");
      if (agentId === undefined || projectPath === undefined) continue;
      await prepareAgent(agentId, projectPath).catch((error: unknown) => {
        deps.log?.(`[rooms] re-prepare ${agentId} failed: ${(error as Error).message}`);
      });
    }
  }

  function watchApprovals(agentId: string, configDir: string): ApprovalWatcher {
    const existing = watchers.get(configDir);
    if (existing) return existing;
    if (closed) return { scan: async () => undefined, close: () => undefined };
    const watcher = createApprovalWatcher({
      agentId,
      logPath: join(configDir, "partyline", "log.jsonl"),
      notify: deps.notify,
      log: deps.log,
    });
    watchers.set(configDir, watcher);
    return watcher;
  }

  return {
    eligibility,
    prepareAgent,
    addServer(projectKey, name, url, token) {
      const servers = extra.get(projectKey) ?? new Map();
      servers.set(name, { url, token });
      extra.set(projectKey, servers);
    },
    removeServer(projectKey, name) {
      extra.get(projectKey)?.delete(name);
      // I4: the written configs lose the server now, whether or not a prepare follows (it may
      // exit early, and then nothing would rewrite them).
      const done = new Set<string>();
      for (const f of files.values()) {
        if (f.key !== projectKey || done.has(f.file)) continue;
        done.add(f.file);
        void serialized(f.configDir, () => withoutServer(f.file, name)).catch((error: unknown) =>
          deps.log?.(`[rooms] could not rewrite ${basename(f.file)}: ${(error as Error).message}`),
        );
      }
    },
    cachedArgs(agent, projectPath) {
      const ck = cacheKey(agent.id, projectPath);
      const hit = cache.get(ck);
      if (hit === undefined) return [];
      // Cheap and synchronous: a guard file gone, or settings.json touched since the prepare
      // (the hooks may have been edited out), means the cached args can no longer be trusted.
      const fp = fingerprints.get(ck);
      const dir = cacheDirs.get(ck);
      if (
        fp !== undefined &&
        dir !== undefined &&
        (fp.files.some((f) => !existsSync(f)) ||
          mtimeOf(join(dir, "settings.json")) !== fp.settingsMtime)
      ) {
        cache.delete(ck);
        cacheDirs.delete(ck);
        fingerprints.delete(ck);
        if (!closed) {
          void prepareAgent(agent.id, projectPath).catch(() => undefined);
        }
        return [];
      }
      if (!closed && Date.now() - lastRevalidate > 5000) {
        lastRevalidate = Date.now();
        void revalidate().catch(() => undefined);
      }
      return hit;
    },
    retryDeferred,
    revalidate,
    watchApprovals,
    async retain(projectPaths) {
      const keep = new Set(projectPaths.map((p) => resolve(p)));
      for (const [ck, f] of [...files]) {
        const [agentId = "", projectPath = ""] = ck.split("\0");
        const agent = deps.agent(agentId);
        const verdict = agent === undefined ? undefined : eligibility(agent);
        const still =
          keep.has(resolve(projectPath)) &&
          verdict?.eligible === true &&
          verdict.configDir === f.configDir;
        if (!still) await dropFile(ck);
      }
    },
    async sweep(agents, teams) {
      // Each Claude dir: does any agent there carry the guard (so may have room servers)?
      const dirs = new Map<string, boolean>();
      for (const agent of agents) {
        if (!isClaude(agent)) continue;
        const verdict = eligibility(agent);
        const dir = verdict.eligible ? verdict.configDir : defaultDir;
        dirs.set(dir, dirs.get(dir) === true || verdict.eligible);
      }
      for (const [dir, served] of dirs) {
        if (closed) return;
        await serialized(dir, () =>
          sweepRoomConfigs({
            configDirs: [dir],
            allowed: (team) => {
              const key = served ? teams.get(team) : undefined;
              if (key === undefined) return undefined;
              return new Set([`rooms-${team}`, ...(extra.get(key)?.keys() ?? [])]);
            },
            skip: (file) => [...files.values()].some((f) => f.file === file),
            log: deps.log,
          }),
        );
      }
    },
    close() {
      closed = true;
      for (const w of watchers.values()) w.close();
      watchers.clear();
    },
  };
}

/** Rewrites a room MCP config without one server (I4); a file already gone stays gone. */
async function withoutServer(file: string, name: string): Promise<void> {
  let parsed: { mcpServers?: Record<string, unknown> };
  try {
    parsed = JSON.parse(await readFile(file, "utf8")) as typeof parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (parsed.mcpServers === undefined || !Object.hasOwn(parsed.mcpServers, name)) return;
  delete parsed.mcpServers[name];
  await writePrivateFileAtomic(file, `${JSON.stringify(parsed, null, 2)}\n`);
}

const SEEN_LIMIT = 2000;

const CHUNK = 64 * 1024;

/**
 * Tails a guard log. Starts at the current end, so history is never replayed; a log that did not
 * exist yet is read from its start. A shorter file than the last offset means truncation or
 * rotation: reading restarts at 0. A trailing partial line waits for its newline.
 */
export function createApprovalWatcher(opts: {
  agentId: string;
  logPath: string;
  /** `desktop` carries the action; `push` leaves the machine and never does. */
  notify(desktop: string, push: string): void;
  log?: ((message: string) => void) | undefined;
}): ApprovalWatcher {
  let offset: number | undefined;
  let pending: Buffer = Buffer.alloc(0);
  let closed = false;
  let running: Promise<void> = Promise.resolve();
  const seen = new Set<string>();
  let fsWatcher: FSWatcher | undefined;
  let timer: NodeJS.Timeout | undefined;

  const forget = (session: string): void => {
    for (const key of seen) if (key.startsWith(`${session}\0`)) seen.delete(key);
  };

  const handle = (line: string): void => {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof entry !== "object" || entry === null) return;
    const e = entry as Record<string, unknown>;
    const session = typeof e["session"] === "string" ? e["session"] : "";
    // The operator spoke: the same action may need approval again afterwards.
    if (e["event"] === "operator-spoke") {
      forget(session);
      return;
    }
    if (e["event"] !== "weighed" || e["weight"] !== "approve") return;
    const action = safeActionText(typeof e["action"] === "string" ? e["action"] : "an action");
    const key = `${session}\0${action}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > SEEN_LIMIT) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    opts.notify(
      `Agent ${opts.agentId} needs your approval: ${action}`,
      `Agent ${opts.agentId} needs your approval`,
    );
  };

  async function once(): Promise<void> {
    if (closed) return;
    let size: number;
    try {
      size = (await stat(opts.logPath)).size;
    } catch {
      offset ??= 0;
      return;
    }
    if (offset === undefined) {
      offset = size;
      return;
    }
    if (size < offset) {
      offset = 0;
      pending = Buffer.alloc(0);
    }
    if (size === offset) return;
    const file = await open(opts.logPath, "r");
    try {
      while (offset < size && !closed) {
        const buf = Buffer.alloc(Math.min(CHUNK, size - offset));
        const { bytesRead } = await file.read(buf, 0, buf.length, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
        let data = Buffer.concat([pending, buf.subarray(0, bytesRead)]);
        for (let nl = data.indexOf(0x0a); nl !== -1; nl = data.indexOf(0x0a)) {
          const line = data.subarray(0, nl).toString("utf8");
          data = data.subarray(nl + 1);
          if (line.trim() !== "") handle(line);
        }
        pending = data;
      }
    } finally {
      await file.close();
    }
  }

  const scan = (): Promise<void> => {
    running = running.then(once).catch((error: unknown) => {
      opts.log?.(`[rooms] approval watch failed: ${(error as Error).message}`);
    });
    return running;
  };

  // Records the starting offset, then watches the directory (the log may not exist yet).
  const dir = join(opts.logPath, "..");
  void scan().then(() => {
    if (closed) return;
    try {
      fsWatcher = watch(dir, () => void scan());
      fsWatcher.on("error", () => undefined);
    } catch {
      // The directory is missing: the interval below still catches the log once it exists.
    }
  });
  timer = setInterval(() => void scan(), 5000);
  timer.unref();

  return {
    scan,
    close() {
      closed = true;
      fsWatcher?.close();
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
