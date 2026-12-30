import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { AgentConfig, GitProvider, GitWorktrees, Session, SessionManager } from "@jarvis/core";
import type { JarvisConfig } from "./config.js";
import type { GitViewResult, TerminalHandlers } from "./ipc.js";
import { contextList, projectRepositories, type Repository } from "./project-context.js";

export type RepositoryRequest = {
  project: string;
  sessionId?: string;
} & (
  | { kind: "inspect" }
  | { kind: "agent"; agent: string; ids: string[]; isolated: boolean }
  | { kind: "changes" | "terminal"; id: string }
);
export type RepositoryResult = GitViewResult<
  | {
      kind: "inspect";
      repositories: (Repository & { branch?: string })[];
      agents: { id: string; subset: boolean }[];
      isolate: boolean;
    }
  | { kind: "agent"; session: Session }
  | { kind: "changes" | "terminal"; id: string }
>;
type Deps = {
  config: Pick<JarvisConfig, "contexts" | "projects" | "sessions">;
  agents: () => AgentConfig[];
  sessions: Pick<SessionManager, "get" | "list" | "start">;
  history: () => Session[];
  git: Pick<GitProvider, "changes">;
  worktrees: Pick<GitWorktrees, "create" | "remove">;
  terminal: Pick<TerminalHandlers, "open">;
  language: "ar" | "en";
};

export function configuredRepositories(
  config: Pick<JarvisConfig, "projects" | "contexts">,
  key: string,
) {
  const folder = Object.hasOwn(config.projects, key) && config.projects[key];
  if (!folder || !config.contexts) return [];
  const project = contextList(config.contexts).find((c) => c.environment.key === key)?.project;
  return project?.additionalRepositories?.length ? projectRepositories(folder, project) : [];
}

export function checkoutPath(path: string) {
  try {
    const dir = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
    if (!isAbsolute(dir)) return;
    const real = realpathSync(dir);
    if (existsSync(join(real, ".git"))) return real;
  } catch {
    /* Missing or inaccessible folder. */
  }
  return;
}

// Only CLIs with known directory flags. A configured profile, subcommand or
// override could replace the cwd or add write roots behind the chooser.
function provider(agent: AgentConfig) {
  const command = basename(agent.command).replace(/\.(cmd|exe)$/i, "");
  if (agent.args?.length) return;
  if (command === "codex" && (!agent.vendor || agent.vendor === "openai")) return "openai";
  if (command === "claude" && (!agent.vendor || agent.vendor === "anthropic")) return "anthropic";
  return;
}

function contains(parent: string, child: string) {
  const rel = relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function createRepositoryTools(deps: Deps) {
  const { config, sessions, language } = deps;
  const fail = (en: string, ar: string): RepositoryResult => ({
    ok: false,
    text: language === "ar" ? ar : en,
    language,
  });
  const invalid = () =>
    fail("Check the repository selection and try again.", "تحقق من اختيار المستودعات وحاول مجدداً.");
  const missing = (repo: Repository) =>
    fail(
      `Cannot open Git repository “${repo.name}”. Check its folder.`,
      `تعذر فتح مستودع Git «${repo.name}». تحقق من المجلد.`,
    );
  const targets = new Map<string, { session: Session; repository: Repository; source?: string }>();
  function lookup(project: string, sessionId?: string) {
    if (!Object.hasOwn(config.projects, project)) return [];
    if (sessionId === undefined) return configuredRepositories(config, project);
    const session = sessions.get(sessionId) ?? deps.history().find((s) => s.id === sessionId);
    return session?.project === project ? (session.repositories ?? []) : [];
  }
  function gitTarget(id: string) {
    const target = targets.get(id);
    if (!target) return;
    const { session, repository, source } = target;
    const current = lookup(session.project ?? "", source).find((r) => r.id === repository.id);
    if (
      current &&
      current.path === repository.path &&
      checkoutPath(current.path) === session.projectPath
    )
      return { ...session, repository: { name: repository.name, ...(source ? { source } : {}) } };
    targets.delete(id);
    return;
  }
  function isolate(repos: Repository[]) {
    if (config.sessions.worktrees === "always") return true;
    if (config.sessions.worktrees !== "parallel") return false;
    return sessions
      .list()
      .some(
        (s) =>
          s.state !== "dead" &&
          s.state !== "done" &&
          repos.some((r) =>
            (s.repositories ?? [{ path: s.projectPath }]).some((active) => active.path === r.path),
          ),
      );
  }
  async function execute(input: RepositoryRequest): Promise<RepositoryResult> {
    const { project, sessionId, kind } = input;
    if (
      typeof project !== "string" ||
      (sessionId !== undefined &&
        (typeof sessionId !== "string" || (kind !== "inspect" && kind !== "changes")))
    )
      return invalid();
    const repos = lookup(project, sessionId);
    if (!repos.length) return invalid();
    const snapshot = JSON.stringify(repos);
    const current = () => snapshot === JSON.stringify(lookup(project, sessionId));
    const paths = repos.map((r) => checkoutPath(r.path));
    if (kind === "inspect") {
      const repositories = await Promise.all(
        repos.map(async (r, i) => {
          const path = paths[i];
          if (!path) return r;
          const git = await deps.git.changes(path);
          return git.ok ? { ...r, path, branch: git.value.branch } : r;
        }),
      );
      const agents = deps
        .agents()
        .filter(provider)
        .map((a) => ({ id: a.id, subset: provider(a) === "openai" }));
      return {
        ok: true,
        value: {
          kind,
          repositories: repositories.map((r) => ({
            ...r,
            path: r.path.startsWith(`${homedir()}${sep}`)
              ? `~${r.path.slice(homedir().length)}`
              : r.path,
          })),
          agents,
          isolate: isolate(repositories),
        },
      };
    }
    if (kind === "changes" || kind === "terminal") {
      const index = repos.findIndex((r) => r.id === input.id);
      const repository = repos[index];
      if (!repository) return invalid();
      const path = paths[index];
      if (!path || !(await deps.git.changes(path)).ok) return missing(repository);
      if (!current()) return invalid();
      if (kind === "terminal") {
        const tab = deps.terminal.open(project, path);
        return tab.ok ? { ok: true, value: { kind, id: tab.value } } : tab;
      }
      // Keep draft/refresh identity stable and revoke tokens on unlink.
      for (const [id, t] of targets) {
        if (
          t.source === sessionId &&
          t.session.project === project &&
          t.repository.id === input.id &&
          gitTarget(id)
        )
          return { ok: true, value: { kind, id } };
      }
      const id = `repository:${randomUUID()}`;
      const session: Session = {
        id,
        project,
        projectPath: path,
        agentId: "git",
        state: "done",
        summary: repository.name,
        startedAt: 0,
        lastActivityAt: 0,
      };
      targets.set(id, { session, repository, source: sessionId });
      return { ok: true, value: { kind, id } };
    }
    if (
      kind !== "agent" ||
      !Array.isArray(input.ids) ||
      !input.ids.length ||
      typeof input.isolated !== "boolean"
    )
      return invalid();
    const agent = deps.agents().find((a) => a.id === input.agent);
    const vendor = agent && provider(agent);
    if (!agent || !vendor) return invalid();
    const selected = repos.filter((r) => input.ids.includes(r.id));
    if (
      selected.length !== input.ids.length ||
      (vendor !== "openai" && selected.length !== repos.length)
    )
      return invalid();
    const checkouts: Repository[] = [];
    for (const r of selected) {
      const path = paths[repos.indexOf(r)];
      if (!path || !(await deps.git.changes(path)).ok) return missing(r);
      if (paths.some((other, i) => other && repos[i] !== r && contains(path, other)))
        return fail(
          "Choose separate folders. One checkout contains another repository.",
          "اختر مجلدات منفصلة. يحتوي أحد المجلدات على مستودع آخر.",
        );
      checkouts.push({ ...r, path });
    }
    const prepared: { path: string; branch: string }[] = [];
    try {
      if (!current()) return invalid();
      if (input.isolated || isolate(checkouts)) {
        for (const repo of checkouts) {
          const result = await deps.worktrees.create(repo.path, repo.name);
          if (!result.ok) throw new Error();
          prepared.push(result.value);
          repo.path = result.value.path;
        }
      }
      const first = checkouts[0];
      if (
        !first ||
        !current() ||
        !deps
          .agents()
          .some((a) => a.id === agent.id && a.command === agent.command && provider(a) === vendor)
      )
        throw new Error();
      const args = vendor === "openai" ? ["--sandbox", "workspace-write"] : [];
      for (const repo of checkouts.slice(1)) args.push("--add-dir", repo.path);
      const session = sessions.start({
        project,
        projectPath: first.path,
        agent: { ...agent, vendor, args },
        repositories: checkouts,
      });
      return { ok: true, value: { kind, session } };
    } catch {
      const left: string[] = [];
      for (const item of prepared) {
        const result = await deps.worktrees.remove(item.path);
        left.push(result.ok ? item.branch : item.path);
      }
      return fail(
        "Could not start the session. Check the agent and Git checkouts." +
          (left.length ? ` Retained branches or folders — ${left.join(", ")}` : ""),
        "تعذر بدء الجلسة. تحقق من الوكيل ومستودعات Git." +
          (left.length ? ` الفروع أو المجلدات المتبقية — ${left.join(", ")}` : ""),
      );
    }
  }
  return {
    gitTarget,
    async run(input: unknown): Promise<RepositoryResult> {
      if (!input || typeof input !== "object") return invalid();
      try {
        return await execute(input as RepositoryRequest);
      } catch {
        return invalid();
      }
    },
  };
}
