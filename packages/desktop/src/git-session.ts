import type { Session } from "@jarvis/core";

/** Names a configured project's own directory to the git channels, no session needed. */
export const PROJECT_GIT_PREFIX = "project:";

/**
 * The session a git action names: Jarvis's own, or an agent the process scan
 * found in a terminal. A scanned process can be anywhere on the machine, so it
 * counts only inside a configured project.
 *
 * `projects` lets `project:<name>` name a configured project's directory: work
 * done in a terminal must be reviewable after its agent has gone. It widens
 * nothing, since a paired phone already opens a shell in any configured project;
 * only the configured name is accepted, never a path.
 */
export function gitSession(
  id: string,
  own: (id: string) => Session | undefined,
  scanned: ReadonlyMap<string, Session>,
  projects?: Readonly<Record<string, string>>,
): Session | undefined {
  if (projects !== undefined && id.startsWith(PROJECT_GIT_PREFIX)) {
    return projectSession(id, projects);
  }
  const mine = own(id);
  if (mine !== undefined) return mine;
  const found = scanned.get(id);
  return found?.project ? found : undefined;
}

function projectSession(
  id: string,
  projects: Readonly<Record<string, string>>,
): Session | undefined {
  const name = id.slice(PROJECT_GIT_PREFIX.length);
  // Own keys only: "constructor" is not a project.
  const path = Object.hasOwn(projects, name) ? projects[name] : undefined;
  if (path === undefined) return undefined;
  return {
    id,
    project: name,
    projectPath: path,
    agentId: "git",
    state: "done",
    summary: name,
    startedAt: 0,
    lastActivityAt: 0,
  };
}
