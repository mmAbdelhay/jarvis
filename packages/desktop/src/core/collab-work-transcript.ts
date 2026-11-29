// B3 fix round (I4, I5): which agents may receive a contact's message, and the
// transcript turns a reply is built from — the same JSONL `session:transcript`
// parses, written by Claude Code under the id Jarvis launched it with
// (`--session-id`, pty.ts).
import { open, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import { parseTranscript } from "@jarvis/platform";
import type { WorkTurn } from "./collab-work.js";

/** How much of a transcript's end is read: the injected turn and its reply are recent. */
export const TRANSCRIPT_TAIL_BYTES = 2 * 1024 * 1024;
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** I4: a Claude Code agent — vendor anthropic, or a command whose basename starts with "claude". */
export function isClaudeAgent(agent: Pick<AgentConfig, "command" | "vendor"> | undefined): boolean {
  if (agent === undefined) return false;
  if (agent.vendor === "anthropic") return true;
  return basename(agent.command.replaceAll("\\", "/")).toLowerCase().startsWith("claude");
}

/** Where an agent's Claude Code transcripts live: `<configDir or ~/.claude>/projects`. */
export function claudeProjectsDir(agent: Pick<AgentConfig, "configDir">, home: string): string {
  return join(agent.configDir ?? join(home, ".claude"), "projects");
}

async function readTail(path: string, maxBytes: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.toString("utf8");
    // A cut first line is not a record; parseTranscript would skip it anyway.
    return start === 0 ? text : text.slice(text.indexOf("\n") + 1);
  } finally {
    await handle.close();
  }
}

/**
 * The turns of session `sessionId`'s transcript, found one level under
 * `projectsDir` (`<escaped-cwd>/<id>.jsonl`). Empty when there is none yet.
 */
export async function readSessionTurns(
  projectsDir: string,
  sessionId: string,
): Promise<WorkTurn[]> {
  if (!SESSION_ID.test(sessionId)) return [];
  let dirs: string[];
  try {
    dirs = (await readdir(projectsDir, { withFileTypes: true }))
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
  for (const dir of dirs) {
    try {
      const text = await readTail(
        join(projectsDir, dir, `${sessionId}.jsonl`),
        TRANSCRIPT_TAIL_BYTES,
      );
      return parseTranscript(text).map((t) => ({ role: t.role, text: t.text }));
    } catch {}
  }
  return [];
}
