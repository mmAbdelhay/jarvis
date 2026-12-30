import type { AgentConfig } from "@jarvis/core";
import { isClaudeAgent } from "./core/collab-work-transcript.js";
import { type GitViewResult, shellCall, type TerminalShell } from "./ipc.js";
import { MESSAGES } from "./messages.js";

// The project tree's "Claude session": a Terminal tab with Claude already
// started in it. The agent runs as a process of that shell, as if typed there
// by hand, and Jarvis does not own it (createResumeInTerminalHandler's trade).

export type ClaudeTerminalDeps = {
  /** The shell the Terminal tab will type the command into. */
  shell: TerminalShell;
  /** Read on every call: Settings can change the agents at any time. */
  agents(): readonly AgentConfig[];
  openTerminal(project: string): GitViewResult<string>;
  sendInput(tabId: string, data: string): void;
  language: "ar" | "en";
};

export type ClaudeTerminal = {
  /** The ids of the agents that run Claude, the default one first. */
  names(): string[];
  /** Opens the tab and starts the agent called `name` in it; the tab's id. */
  open(project: unknown, name: unknown): GitViewResult<string>;
};

export function createClaudeTerminal(deps: ClaudeTerminalDeps): ClaudeTerminal {
  const claudeAgents = (): AgentConfig[] => deps.agents().filter((agent) => isClaudeAgent(agent));

  return {
    names() {
      const agents = claudeAgents();
      const isDefault = (agent: AgentConfig): boolean => agent.default === true;
      return [...agents.filter(isDefault), ...agents.filter((agent) => !isDefault(agent))].map(
        (agent) => agent.id,
      );
    },

    open(project, name) {
      const agent = claudeAgents().find((candidate) => candidate.id === name);
      if (agent === undefined) {
        return { ok: false, text: MESSAGES.unknownAgent(deps.language), language: deps.language };
      }
      const opened = deps.openTerminal(typeof project === "string" ? project : "");
      if (opened.ok) deps.sendInput(opened.value, `${shellCall(agent.command, deps.shell)}\r`);
      return opened;
    },
  };
}
