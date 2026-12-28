// A Claude session for a repository's project, on the project's own account:
// the pane that already shows Claude is reused, else a new terminal starts the
// project's routed agent. Nothing is typed into the conversation: the phone
// puts its message in the compose box for the user to send.
import { projectKeyFromRemote } from "@jarvis/core";

export interface ClaudeSessionDeps {
  projects: () => Record<string, string>;
  originOf: (path: string) => Promise<string | undefined>;
  /** The project's routed agent. */
  agentFor: (project: string) => { command: string; args?: string[]; configDir?: string };
  isClaude: (project: string) => boolean;
  /** Terminal tabs of a project, newest last. */
  tabs: (project: string) => string[];
  showsClaude: (paneKey: string) => Promise<boolean>;
  open: (project: string) => Promise<string>;
  write: (paneKey: string, data: string) => void;
}

export type ClaudeSessionAnswer =
  | { ok: true; value: { tabId: string; paneKey: string; project: string; started: boolean } }
  | { ok: false; reason: "no-project" | "not-claude" | "failed" };

const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export function claudeCommand(agent: {
  command: string;
  args?: string[];
  configDir?: string;
}): string {
  const dir = agent.configDir;
  // `~` stays outside the quotes so the shell still expands it.
  const home =
    dir === undefined
      ? undefined
      : dir.startsWith("~/")
        ? `~/${quoted(dir.slice(2))}`
        : quoted(dir);
  return [
    ...(home === undefined ? [] : [`CLAUDE_CONFIG_DIR=${home}`]),
    agent.command,
    ...(agent.args ?? []).map(quoted),
  ].join(" ");
}

export function createClaudeSession(deps: ClaudeSessionDeps) {
  return async (repository: unknown): Promise<ClaudeSessionAnswer> => {
    const wanted = typeof repository === "string" ? repository.toLowerCase() : "";
    if (!/^[^/]+\/[^/]+$/.test(wanted)) return { ok: false, reason: "no-project" };
    let project: string | undefined;
    for (const [name, path] of Object.entries(deps.projects())) {
      const origin = await deps.originOf(path);
      const key = origin === undefined ? undefined : projectKeyFromRemote(origin);
      if (key?.toLowerCase().endsWith(`/${wanted}`)) {
        project = name;
        break;
      }
    }
    if (project === undefined) return { ok: false, reason: "no-project" };
    if (!deps.isClaude(project)) return { ok: false, reason: "not-claude" };
    for (const tabId of [...deps.tabs(project)].reverse()) {
      if (await deps.showsClaude(tabId)) {
        return { ok: true, value: { tabId, paneKey: tabId, project, started: false } };
      }
    }
    try {
      const tabId = await deps.open(project);
      deps.write(tabId, `${claudeCommand(deps.agentFor(project))}\r`);
      return { ok: true, value: { tabId, paneKey: tabId, project, started: true } };
    } catch {
      return { ok: false, reason: "failed" };
    }
  };
}
