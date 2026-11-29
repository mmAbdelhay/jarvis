// Agent wiring for rooms: which agents may carry the guard (R-A1-2), the guard install plus MCP
// config for them, and the approval watcher that turns the guard's log into notifications.
// No Electron imports; the platform arrives as a parameter.
import { existsSync, type FSWatcher, mkdirSync, statSync, watch, writeFileSync } from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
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

  async function prepareAgent(
    agentId: string,
    projectPath: string,
    options: { ifChanged?: boolean } = {},
  ): Promise<Prepared> {
    if (closed) return { args: [], reason: "closed" };
    const agent = deps.agent(agentId);
    if (agent === undefined) return { args: [], reason: "unknown-agent" };
    const verdict = eligibility(agent);
    if (!verdict.eligible) return { args: [], reason: verdict.reason };
    const cached = cache.get(cacheKey(agentId, projectPath));
    if (options.ifChanged && cached) return { args: cached };
    const key = await deps.projectKey(projectPath);
    if (key === undefined) return { args: [], reason: "no-project-key" };
    const { configDir } = verdict;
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
    const port = deps.rooms.port();
    if (port === undefined) return { args: [], reason: "rooms-off" };
    if (closed) return { args: [], reason: "closed" };

    await mkdir(configDir, { recursive: true, mode: 0o700 });
    const ck = cacheKey(agentId, projectPath);
    if (deps.isLive?.(configDir) === true) {
      // Hooks are read at start-up: rewriting them under a running agent is unsafe. Without the
      // guard already in place the agent must not get room servers; it is prepared again when its
      // session ends (retryDeferred).
      if (!(await guardIsInstalled(configDir))) {
        cache.delete(ck);
        deferred.set(ck, { agentId, projectPath, configDir });
        return { args: [], reason: "agent-live" };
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
    // One file per team: an agent in another project never sees this project's token.
    const file = join(configDir, `jarvis-rooms.${team}.mcp.json`);
    await writePrivateFileAtomic(file, `${JSON.stringify({ mcpServers }, null, 2)}\n`);
    if (closed) return { args: [], reason: "closed" };

    watchApprovals(agentId, configDir);
    const args = ["--mcp-config", file];
    cache.set(ck, args);
    cacheDirs.set(ck, configDir);
    // The guard files present now (the guard and, on Windows, its wrapper) must stay present.
    const guardFiles = ["room-guard.mjs", "run-guard.cmd"]
      .map((f) => join(configDir, "partyline", f))
      .filter((f) => existsSync(f));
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
    removeServer: (projectKey, name) => void extra.get(projectKey)?.delete(name),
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
    close() {
      closed = true;
      for (const w of watchers.values()) w.close();
      watchers.clear();
    },
  };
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
