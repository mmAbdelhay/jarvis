import { parseClaudePidRecord, type ExternalAgentProcess } from "@jarvis/platform";
import type { PersistedSession } from "@jarvis/core";

/**
 * What the saver knows about each terminal tab beyond tab state: the
 * shell's directory and the Claude Code session running in it. Learned by
 * background scans, but never trusted blindly at write time: a session is
 * only reported while its process is alive and its pid file still names it,
 * checked synchronously, because the shutdown flush cannot wait for a scan.
 */

type Fact = {
  cwd?: string;
  session?: PersistedSession;
  /** The Claude process the session was read from. Absent for a session
   *  seeded from the restored file, whose new process is not scanned yet. */
  pid?: number;
  configDir?: string;
  seededAt?: number;
};

export type TerminalFactsDeps = {
  now(): number;
  isAlive(pid: number): boolean;
  /** `<configDir>/sessions/<pid>.json`, read synchronously. */
  readPidFile(configDir: string, pid: number): string | undefined;
  shellPids(): ReadonlyMap<number, string>;
  /** pid → cwd for these shells (lsof); may be empty. */
  shellCwds(pids: number[]): Promise<Map<number, string>>;
  scanAgents(): Promise<readonly ExternalAgentProcess[]>;
  lookup(process: ExternalAgentProcess): Promise<
    | {
        sessionId: string;
        transcriptPath?: string;
        cwd: string | null;
        configDir: string;
      }
    | undefined
  >;
  /** The process's own directory without lsof (/proc on Linux). */
  processCwd(pid: number): string | undefined;
  terminalIds(): string[];
  startDir(tabId: string): string | undefined;
  /** Drops cached transcript paths of sessions no longer wanted. */
  retainSessions?(ids: ReadonlySet<string>): void;
  throttleMs?: number;
  /** How long a seeded session is kept without a scan having seen it. */
  seedGraceMs?: number;
};

export function createTerminalFacts(deps: TerminalFactsDeps) {
  const facts = new Map<string, Fact>();
  const throttleMs = deps.throttleMs ?? 10_000;
  const seedGraceMs = deps.seedGraceMs ?? 60_000;
  let lastScan = Number.NEGATIVE_INFINITY;

  /** A session whose process is gone, or whose pid file now names another
   *  session, is not reported. */
  function verified(fact: Fact): PersistedSession | undefined {
    const session = fact.session;
    if (session === undefined) return undefined;
    if (fact.pid === undefined) return session; // seeded; see refresh()
    if (!deps.isAlive(fact.pid) || fact.configDir === undefined) return undefined;
    const text = deps.readPidFile(fact.configDir, fact.pid);
    if (text === undefined) return undefined;
    return parseClaudePidRecord(text, fact.pid)?.sessionId === session.sessionId
      ? session
      : undefined;
  }

  return {
    /** The restore typed a resume into this tab. */
    seed(tabId: string, session: PersistedSession): void {
      facts.set(tabId, { ...facts.get(tabId), session, seededAt: deps.now() });
    },

    info(tabId: string): { cwd?: string | undefined; session?: PersistedSession | undefined } {
      const fact = facts.get(tabId);
      return {
        // Where the shell is, else where it started.
        cwd: fact?.cwd ?? deps.startDir(tabId),
        session: fact === undefined ? undefined : verified(fact),
      };
    },

    async refresh(): Promise<void> {
      const ids = deps.terminalIds();
      for (const key of [...facts.keys()]) if (!ids.includes(key)) facts.delete(key);
      if (ids.length === 0 || deps.now() - lastScan < throttleMs) return;
      lastScan = deps.now();

      const pids = deps.shellPids();
      if (pids.size > 0) {
        try {
          const cwds = await deps.shellCwds([...pids.keys()]);
          for (const [pid, paneKey] of pids) {
            const cwd = cwds.get(pid);
            if (cwd !== undefined) facts.set(paneKey, { ...facts.get(paneKey), cwd });
          }
        } catch {
          // Keeps the directories already known.
        }
      }

      let processes: readonly ExternalAgentProcess[];
      try {
        processes = await deps.scanAgents();
      } catch {
        return; // A failed scan says nothing: sessions stay as they were.
      }
      for (const tabId of ids) {
        const fact = facts.get(tabId) ?? {};
        const here = processes.filter(
          (found) => found.terminalPaneKey === tabId && found.foreground !== false,
        );
        const only = here.length === 1 ? here[0] : undefined;
        const found =
          only === undefined ? undefined : await deps.lookup(only).catch(() => undefined);
        if (only !== undefined && found !== undefined && found.transcriptPath !== undefined) {
          const cwd = found.cwd ?? deps.processCwd(only.pid) ?? undefined;
          const { seededAt: _seeded, ...rest } = fact;
          facts.set(tabId, {
            ...rest,
            pid: only.pid,
            configDir: found.configDir,
            session: {
              sessionId: found.sessionId,
              agentId: only.agentId,
              transcriptPath: found.transcriptPath,
              ...(cwd === undefined ? {} : { cwd }),
            },
          });
          continue;
        }
        // The same Claude process is still there, only this lookup failed.
        if (only !== undefined && fact.pid === only.pid && verified(fact) !== undefined) continue;
        // Nothing (or nothing certain) found. A seeded session whose new
        // process has not shown up yet is given time; anything else goes.
        const seededAt = fact.seededAt;
        if (seededAt !== undefined && deps.now() - seededAt < seedGraceMs) continue;
        if (fact.session !== undefined) {
          const { session: _s, pid: _p, configDir: _c, seededAt: _a, ...rest } = fact;
          facts.set(tabId, rest);
        }
      }
      const wanted = new Set<string>();
      for (const fact of facts.values()) if (fact.session) wanted.add(fact.session.sessionId);
      deps.retainSessions?.(wanted);
    },
  };
}

export type TerminalFacts = ReturnType<typeof createTerminalFacts>;
