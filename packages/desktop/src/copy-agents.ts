// The Claude account a project runs as, carried to the phone by name only. The
// phone makes its own agent of that id with its own config folder, so the user
// signs in once per account there and accounts never share a folder.
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type AgentConfig, AgentRegistry, type RegistryConfig } from "@jarvis/core";
import type { CopyAgent, CopyAgentKind, CopyPhoneAgent } from "@jarvis/wire";
import { isClaudeAgent } from "./core/collab-work-transcript.js";

export const PLAIN_AGENT = "claude";

/** Safe as a folder name, a file name and a shell word. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const isSafeAgentId = (id: string) => SAFE_ID.test(id);

function kindOf(agent: AgentConfig): CopyAgentKind {
  if (isClaudeAgent(agent)) return "claude";
  if (agent.vendor === "github") return "copilot";
  return agent.vendor === "openai" ? "codex" : "other";
}

/** The agent a new session of `project` gets here. Nothing of how it is run. */
export function projectAgent(registry: RegistryConfig, project: string): CopyAgent | null {
  try {
    const agent = new AgentRegistry(registry).resolve({ project });
    return { id: agent.id, name: agent.id, kind: kindOf(agent) };
  } catch {
    return null;
  }
}

/** Written as a wrapper because an agent's config has no environment of its own,
 *  and resume types only the command into a shell. The name starts with
 *  "claude", which is how Jarvis tells a Claude agent by its command. */
export async function createPhoneAgent(
  id: string,
  home: string,
): Promise<{ command: string; configDir: string; vendor: "anthropic" }> {
  const configDir = join(home, ".config/claude-accounts", id);
  const command = join(home, ".local/bin", `claude-account-${id}`);
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await mkdir(dirname(command), { recursive: true });
  const quoted = `'${configDir.replaceAll("'", `'\\''`)}'`;
  await writeFile(command, `#!/bin/sh\nCLAUDE_CONFIG_DIR=${quoted} exec claude "$@"\n`);
  await chmod(command, 0o755);
  return { command, configDir, vendor: "anthropic" };
}

/** Signed in as far as can be told without reading a credential: the file is there. */
export function phoneAgents(registry: RegistryConfig, home: string): CopyPhoneAgent[] {
  return new AgentRegistry(registry)
    .list()
    .filter(isClaudeAgent)
    .map((agent) => ({
      id: agent.id,
      name: agent.id,
      command: agent.command,
      signedIn: existsSync(join(agent.configDir ?? join(home, ".claude"), ".credentials.json")),
    }));
}
