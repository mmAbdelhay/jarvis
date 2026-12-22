// What a fix-room session adds to its spawn: its own guard settings and room MCP config, and an
// environment without push credentials. Only a session that is connected to a fix room gets
// either; every other session spawns exactly as before. No Electron imports.
import type { AgentConfig } from "@jarvis/core";
import { mergeMcpArgs } from "@jarvis/platform";
import type { FixSessions } from "./fix-sessions.js";

/** The room's own args first, the fix room's merged into the one `--mcp-config` the CLI keeps. */
export function spawnArgs(
  roomsArgs: string[],
  fix: Pick<FixSessions, "argsFor"> | undefined,
  sessionId: string | undefined,
): string[] {
  const fixArgs = fix?.argsFor(sessionId) ?? [];
  return fixArgs.length === 0 ? roomsArgs : mergeMcpArgs(roomsArgs, fixArgs);
}

export function spawnEnv(
  fix: Pick<FixSessions, "envFor"> | undefined,
  sessionId: string | undefined,
): Record<string, string | undefined> {
  return fix?.envFor(sessionId) ?? {};
}

/**
 * The `extraArgs` / `extraEnv` options compose hands to the pty spawner, over late-bound
 * services (they exist after the spawner does): the rooms args as before, plus a connected fix
 * session's own. Unbound, or a session with no live fix row, adds nothing.
 */
export function spawnOptions(
  rooms: () => { cachedArgs(agent: AgentConfig, projectPath: string): string[] } | undefined,
  fix: () => Pick<FixSessions, "argsFor" | "envFor"> | undefined,
): {
  extraArgs(agent: AgentConfig, projectPath: string, sessionId: string | undefined): string[];
  extraEnv(
    agent: AgentConfig,
    projectPath: string,
    sessionId: string | undefined,
  ): Record<string, string | undefined>;
} {
  return {
    extraArgs: (agent, projectPath, sessionId) =>
      spawnArgs(rooms()?.cachedArgs(agent, projectPath) ?? [], fix(), sessionId),
    extraEnv: (_agent, _projectPath, sessionId) => spawnEnv(fix(), sessionId),
  };
}
