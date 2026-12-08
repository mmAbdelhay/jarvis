import { join } from "node:path";
import type { WorkspaceFs } from "./workspace-persist.js";

/**
 * Who owns the saved workspace. One core at a time restores from it and
 * writes to it; two would resume the same Claude sessions and overwrite
 * each other's file. The owner is recorded as `<pid> <start time>`, and a
 * holder only counts as alive when the process at that pid is the same one:
 * after a crash or reboot the pid is often reused, and a lock judged by pid
 * alone would block the next launch for its whole life.
 */

export const WORKSPACE_LOCK_FILE = "workspace.lock";

export type Liveness = "dead" | "alive";

export type WorkspaceLockDeps = {
  fs: Pick<WorkspaceFs, "readFile" | "createExclusive" | "rm">;
  dir: string;
  pid: number;
  /** Whether a process exists at the pid. A process that exists but is not
   *  ours to signal (EPERM) is "alive". */
  probe(pid: number): Liveness;
  /** An opaque value that differs between two processes that held the same
   *  pid at different times; undefined when it cannot be read. */
  startTimeOf(pid: number): string | undefined;
};

type Owner = { pid: number; startTime: string | undefined };

function parseOwner(text: string | undefined): Owner | undefined {
  if (text === undefined) return undefined;
  const match = /^\s*(\d+)(?: (.*))?$/m.exec(text);
  if (match === null) return undefined;
  const pid = Number.parseInt(match[1] ?? "", 10);
  const startTime = (match[2] ?? "").trim();
  return { pid, startTime: startTime === "" ? undefined : startTime };
}

/** Whether the process that wrote the lock still exists. A recorded start
 *  time that no longer matches means the pid was reused. When either start
 *  time cannot be read, only the pid can be judged. */
export function holderIsAlive(
  owner: Owner,
  deps: Pick<WorkspaceLockDeps, "probe" | "startTimeOf">,
): boolean {
  if (deps.probe(owner.pid) === "dead") return false;
  if (owner.startTime === undefined) return true;
  const current = deps.startTimeOf(owner.pid);
  return current === undefined || current === owner.startTime;
}

export function createWorkspaceLock(deps: WorkspaceLockDeps) {
  const path = join(deps.dir, WORKSPACE_LOCK_FILE);
  let held = false;
  const record = (): string => {
    const start = deps.startTimeOf(deps.pid);
    return `${deps.pid}${start === undefined ? "" : ` ${start}`}\n`;
  };
  const mine = (): boolean => {
    const owner = parseOwner(deps.fs.readFile(path));
    return owner?.pid === deps.pid && owner.startTime === parseOwner(record())?.startTime;
  };
  return {
    tryAcquire(): boolean {
      if (held) return true;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (deps.fs.createExclusive(path, record())) {
          // Another core may have cleared the same stale lock a moment ago.
          held = mine();
          if (held) return true;
          continue;
        }
        const owner = parseOwner(deps.fs.readFile(path));
        if (owner !== undefined && holderIsAlive(owner, deps)) {
          // Alive: another core's, unless this very process already took it.
          held = mine();
          return held;
        }
        deps.fs.rm(path);
      }
      return false;
    },
    /** Synchronous, and only if the lock is still ours. */
    release(): void {
      if (!held) return;
      held = false;
      if (mine()) deps.fs.rm(path);
    },
    get held(): boolean {
      return held;
    },
  };
}

export type WorkspaceLock = ReturnType<typeof createWorkspaceLock>;

/**
 * Lets go of the lock at the end of a core's shutdown. When the process is
 * going away (a quit, a signal, the daemon stopping) the release is
 * synchronous and happens now: nothing after it can be relied on to run.
 * When the process stays (the app handing its tabs to the daemon), the next
 * core must not restore while this one's Claude sessions are still alive,
 * so the release waits for the shells to exit, bounded.
 */
export function releaseWorkspaceLock(options: {
  lock: Pick<WorkspaceLock, "release">;
  processExiting: boolean;
  shellsGone: Promise<unknown>;
  bound: Promise<unknown>;
}): Promise<void> {
  if (options.processExiting) {
    options.lock.release();
    return Promise.resolve();
  }
  return Promise.race([options.shellsGone, options.bound]).then(() => options.lock.release());
}

/**
 * The start time of a process, as an opaque string, for the lock. macOS
 * and other BSDs ask `ps`; Linux reads /proc (the process's start tick plus
 * the boot time, so a tick count reused after a reboot does not match).
 * Elsewhere (Windows) it is unknown and the lock judges by pid alone.
 */
export function createStartTimeReader(deps: {
  platform: NodeJS.Platform;
  ps(pid: number): string | undefined;
  readFile(path: string): string | undefined;
}): (pid: number) => string | undefined {
  return (pid) => {
    try {
      if (deps.platform === "linux") return linuxStartTime(deps.readFile, pid);
      if (deps.platform === "win32") return undefined;
      const out = deps.ps(pid)?.trim();
      return out === undefined || out === "" ? undefined : out;
    } catch {
      return undefined;
    }
  };
}

/** `/proc/<pid>/stat` field 22 (start time in ticks since boot) with btime
 *  from /proc/stat. The command name, field 2, may hold spaces and
 *  parentheses, so fields are counted from the last ")". */
export function linuxStartTime(
  readFile: (path: string) => string | undefined,
  pid: number,
): string | undefined {
  const stat = readFile(`/proc/${pid}/stat`);
  if (stat === undefined) return undefined;
  const rest = stat
    .slice(stat.lastIndexOf(")") + 1)
    .trim()
    .split(/\s+/);
  const ticks = rest[19]; // field 22; `rest` starts at field 3
  if (ticks === undefined || !/^\d+$/.test(ticks)) return undefined;
  const boot = /^btime\s+(\d+)/m.exec(readFile("/proc/stat") ?? "")?.[1];
  return boot === undefined ? undefined : `${boot}:${ticks}`;
}

/**
 * Runs `activate` once the lock is ours: at once when it is free, otherwise
 * as soon as its owner lets go (or dies: a stale lock is taken over). Polled
 * every `intervalMs`; after `slowAfterMs` it keeps going, every
 * `slowIntervalMs`, and never gives up — `onSlow` fires once at that point.
 * This is what carries the tabs from the app's own core to the daemon (and
 * back): the leaving core flushes and releases, the arriving one restores.
 * Returns a cancel.
 */
export function activateWhenLocked(options: {
  lock: Pick<WorkspaceLock, "tryAcquire">;
  clock: {
    now(): number;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  intervalMs: number;
  slowAfterMs: number;
  slowIntervalMs: number;
  activate(): void;
  onSlow(): void;
}): () => void {
  const started = options.clock.now();
  let timer: unknown;
  let cancelled = false;
  let slow = false;
  const attempt = (): void => {
    timer = undefined;
    if (cancelled) return;
    if (options.lock.tryAcquire()) {
      options.activate();
      return;
    }
    if (!slow && options.clock.now() - started >= options.slowAfterMs) {
      slow = true;
      options.onSlow();
    }
    timer = options.clock.setTimeout(attempt, slow ? options.slowIntervalMs : options.intervalMs);
  };
  attempt();
  return () => {
    cancelled = true;
    if (timer !== undefined) options.clock.clearTimeout(timer);
  };
}
