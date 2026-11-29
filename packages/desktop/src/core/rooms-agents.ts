// Agent wiring for rooms: which agents may carry the guard (R-A1-2), the guard install plus MCP
// config for them, and the approval watcher that turns the guard's log into notifications.
// No Electron imports; the platform arrives as a parameter.
import { type FSWatcher, watch } from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import {
  type InstallGuardOptions,
  installGuard as platformInstallGuard,
  writePrivateFileAtomic,
} from "@jarvis/platform";

export const MCP_CONFIG_FILE = "jarvis-rooms.mcp.json";

export type Eligibility =
  | { eligible: true; configDir: string }
  | { eligible: false; reason: "default-config-dir" };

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
  notify(body: string): void;
  /** Defaults to ~/.claude. */
  defaultConfigDir?: string;
  /** Defaults to process.execPath. */
  execPath?: string;
  /** Defaults to process.versions.electron !== undefined. */
  electron?: boolean;
  installGuard?(opts: InstallGuardOptions): Promise<{ changed: boolean }>;
  log?(message: string): void;
};

export type RoomsAgents = {
  eligibility(agent: AgentConfig): Eligibility;
  prepareAgent(agentId: string, projectPath: string): Promise<Prepared>;
  /** Extension point for rooms hosted elsewhere: added to every config written afterwards. */
  addServer(name: string, url: string, token: string): void;
  removeServer(name: string): void;
  /** The args prepared for this agent and project (sync, for the spawner); empty if none. */
  cachedArgs(agent: AgentConfig, projectPath: string): string[];
  /** Starts tailing a configDir's guard log. Idempotent. */
  watchApprovals(agentId: string, configDir: string): ApprovalWatcher;
  close(): void;
};

export type ApprovalWatcher = {
  /** Reads what was appended since the last scan; the fs watcher calls this. */
  scan(): Promise<void>;
  close(): void;
};

const expandHome = (dir: string): string =>
  dir === "~" || dir.startsWith("~/") ? join(homedir(), dir.slice(1)) : dir;

export function createRoomsAgents(deps: RoomsAgentsDeps): RoomsAgents {
  const defaultDir = resolve(deps.defaultConfigDir ?? join(homedir(), ".claude"));
  const extra = new Map<string, { url: string; token: string }>();
  const cache = new Map<string, string[]>();
  const watchers = new Map<string, ApprovalWatcher>();
  const install = deps.installGuard ?? platformInstallGuard;
  const electron = deps.electron ?? process.versions.electron !== undefined;
  const execPath = deps.execPath ?? process.execPath;

  const eligibility = (agent: AgentConfig): Eligibility => {
    if (agent.configDir === undefined) return { eligible: false, reason: "default-config-dir" };
    const configDir = resolve(expandHome(agent.configDir));
    if (configDir === defaultDir && !deps.allowDefaultDir()) {
      return { eligible: false, reason: "default-config-dir" };
    }
    return { eligible: true, configDir };
  };

  const cacheKey = (agentId: string, projectPath: string): string => `${agentId}\0${projectPath}`;

  async function prepareAgent(agentId: string, projectPath: string): Promise<Prepared> {
    const agent = deps.agent(agentId);
    if (agent === undefined) return { args: [], reason: "unknown-agent" };
    const verdict = eligibility(agent);
    if (!verdict.eligible) return { args: [], reason: verdict.reason };
    const key = await deps.projectKey(projectPath);
    if (key === undefined) return { args: [], reason: "no-project-key" };
    const { configDir } = verdict;

    const team = await deps.rooms.ensureTeam(key);
    const token = await deps.rooms.localMember(key, agentId);
    const port = deps.rooms.port();
    if (port === undefined) return { args: [], reason: "rooms-off" };

    await mkdir(configDir, { recursive: true });
    await install({
      configDir,
      guardSourceDir: deps.guardSourceDir(),
      nodeCommand: electron ? ["ELECTRON_RUN_AS_NODE=1", execPath] : [execPath],
      platform: deps.platform,
    });

    const mcpServers: Record<string, unknown> = {
      [`rooms-${team}`]: {
        type: "http",
        url: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
      },
    };
    for (const [name, s] of extra) {
      mcpServers[name] = {
        type: "http",
        url: s.url,
        headers: { Authorization: `Bearer ${s.token}` },
      };
    }
    const file = join(configDir, MCP_CONFIG_FILE);
    await writePrivateFileAtomic(file, `${JSON.stringify({ mcpServers }, null, 2)}\n`);

    watchApprovals(agentId, configDir);
    const args = ["--mcp-config", file];
    cache.set(cacheKey(agentId, projectPath), args);
    return { args };
  }

  function watchApprovals(agentId: string, configDir: string): ApprovalWatcher {
    const existing = watchers.get(configDir);
    if (existing) return existing;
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
    addServer: (name, url, token) => void extra.set(name, { url, token }),
    removeServer: (name) => void extra.delete(name),
    cachedArgs: (agent, projectPath) => cache.get(cacheKey(agent.id, projectPath)) ?? [],
    watchApprovals,
    close() {
      for (const w of watchers.values()) w.close();
      watchers.clear();
    },
  };
}

const SEEN_LIMIT = 2000;

/**
 * Tails a guard log. Starts at the current end, so history is never replayed. A shorter file than
 * the last offset means truncation or rotation: reading restarts at 0. A trailing partial line
 * waits for its newline.
 */
export function createApprovalWatcher(opts: {
  agentId: string;
  logPath: string;
  notify(body: string): void;
  log?: ((message: string) => void) | undefined;
}): ApprovalWatcher {
  let offset: number | undefined;
  let pending = "";
  let closed = false;
  let running: Promise<void> = Promise.resolve();
  const seen = new Set<string>();
  let fsWatcher: FSWatcher | undefined;
  let timer: NodeJS.Timeout | undefined;

  const handle = (line: string): void => {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof entry !== "object" || entry === null) return;
    const e = entry as Record<string, unknown>;
    if (e["event"] !== "weighed" || e["weight"] !== "approve") return;
    const action = typeof e["action"] === "string" ? e["action"] : "an action";
    const session = typeof e["session"] === "string" ? e["session"] : "";
    const key = `${session}\0${action}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > SEEN_LIMIT) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    opts.notify(`Agent ${opts.agentId} needs your approval: ${action}`);
  };

  async function once(): Promise<void> {
    if (closed) return;
    let size: number;
    try {
      size = (await stat(opts.logPath)).size;
    } catch {
      return;
    }
    if (offset === undefined) {
      offset = size;
      return;
    }
    if (size < offset) {
      offset = 0;
      pending = "";
    }
    if (size === offset) return;
    const handleFile = await open(opts.logPath, "r");
    try {
      const buf = Buffer.alloc(size - offset);
      const { bytesRead } = await handleFile.read(buf, 0, buf.length, offset);
      offset += bytesRead;
      const text = pending + buf.subarray(0, bytesRead).toString("utf8");
      const lines = text.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim() !== "") handle(line);
    } finally {
      await handleFile.close();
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
