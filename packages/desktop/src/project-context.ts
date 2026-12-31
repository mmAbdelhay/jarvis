import type { DbGateConnection, DatabasesConfig } from "@jarvis/platform";
import type { JarvisConfig } from "./config.js";
import { PERSONAL_PROJECT } from "./personal.js";

// Workspace, browser partitions, bookmarks, tool processes and sessions already
// have a common durable key. Keep it for the imported environment. New siblings
// get their own key and share only the checkout path.
export type DatabaseLink = { source: string; id: string; names: string[] };
export type Environment = {
  key: string;
  name: string;
  production: boolean;
  sharedConnections?: string[];
  databaseLinks?: DatabaseLink[];
};
export type Repository = { id: string; name: string; path: string };
export type ContextProject = {
  name: string;
  environments: Environment[];
  additionalRepositories?: Repository[];
};

export function projectRepositories(folder: string, project: ContextProject): Repository[] {
  const name = folder.split(/[\\/]/).filter(Boolean).at(-1) ?? project.name;
  return [{ id: "primary", name, path: folder }, ...(project.additionalRepositories ?? [])];
}

export function validRepositoryPath(folder: string) {
  return /^(?:~?\/|[a-z]:[\\/]|\\\\)/i.test(folder) && !/[\0\r\n]/.test(folder);
}

export function repositoryPathKey(folder: string) {
  return folder.replaceAll("\\", "/").replace(/\/+$/, "");
}
export type Organization = { id: string; name: string; projects: ContextProject[] };
export type ProjectContexts = { version: 1; organizations: Organization[] };
export type Context = {
  organization: Organization;
  project: ContextProject;
  environment: Environment;
};
type Config = Pick<JarvisConfig, "projects" | "contexts">;

export function contextList(tree: ProjectContexts): Context[] {
  return tree.organizations.flatMap((organization) =>
    organization.projects.flatMap((project) =>
      project.environments.map((environment) => ({ organization, project, environment })),
    ),
  );
}

export function contextPath({ organization, project, environment }: Context): string {
  return [organization.name, project.name, environment.name].join(" / ");
}

export function sameName(list: readonly { name: string }[], name: string): boolean {
  return list.some((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
}

function legacyProject(key: string): ContextProject {
  return { name: key, environments: [{ key, name: "Default", production: false }] };
}

/** A read-only projection until the first hierarchy edit. A legacy project
 * added through onboarding or a hand-edited file must remain reachable too. */
export function projectContexts({ projects, contexts }: Config): ProjectContexts {
  const result: ProjectContexts = contexts
    ? structuredClone(contexts)
    : { version: 1, organizations: [] };
  const keys = new Set(contextList(result).map((c) => c.environment.key));
  const missing = Object.keys(projects).filter((key) => !keys.has(key));
  if (!missing.length) return result;
  let org = result.organizations.find((o) => o.id === "default");
  if (!org) {
    let name = "Default";
    for (let n = 2; sameName(result.organizations, name); n++) name = `Default ${n}`;
    org = { id: "default", name, projects: [] };
    result.organizations.unshift(org);
  }
  for (const key of missing) {
    const p = legacyProject(key);
    for (let n = 2; sameName(org.projects, p.name); n++) p.name = `${key} (${n})`;
    org.projects.push(p);
  }
  return result;
}

export function safeEnvironment(project: ContextProject, last?: string): Environment | undefined {
  return (
    project.environments.find((e) => e.key === last && !e.production) ??
    project.environments.find((e) => !e.production)
  );
}

export function newContextKey(projects: Config["projects"], name: string): string {
  // An imported key or the personal partition must never be shadowed.
  if (
    name.length <= 180 &&
    name !== PERSONAL_PROJECT &&
    !Object.hasOwn(projects, name) &&
    !Object.hasOwn(Object.prototype, name)
  )
    return name;
  return `${name.slice(0, 150)}-${crypto.randomUUID()}`;
}

function strings(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error("Expected a list of database names or connection IDs");
  const values = raw.map(text);
  if (new Set(values).size !== values.length)
    throw new Error("Duplicate database name or connection ID");
  return values;
}
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected an object in contexts");
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error("Missing name or key in contexts");
  return value;
}
function named<T extends { name: string }>(
  raw: unknown,
  read: (item: Record<string, unknown>) => T,
): T[] {
  if (!Array.isArray(raw)) throw new Error("Expected a list in contexts");
  const items: T[] = [];
  for (const value of raw) {
    const item = read(record(value));
    if (sameName(items, item.name)) throw new Error(`Duplicate name in contexts: ${item.name}`);
    items.push(item);
  }
  return items;
}

/** Refuse unknown versions, dangling references and two owners for one
 * runtime key before a settings write reaches the filesystem. */
export function parseProjectContexts(
  raw: unknown,
  projects: Config["projects"],
  databases: DatabasesConfig = {},
): ProjectContexts {
  const data = record(raw);
  if (data["version"] !== 1) throw new Error("Unsupported contexts version");
  const keys = new Set<string>();
  const ids = new Set<string>();
  const organizations = named(data["organizations"], (o) => {
    const id = text(o["id"]);
    if (ids.has(id)) throw new Error(`Duplicate organization id: ${id}`);
    ids.add(id);
    return {
      id,
      name: text(o["name"]),
      projects: named(o["projects"], (p) => {
        let path: string | undefined;
        const environments = named(p["environments"], (e) => {
          const key = text(e["key"]);
          if (!Object.hasOwn(projects, key) || key === PERSONAL_PROJECT)
            throw new Error(`Unknown environment key: ${key}`);
          if (keys.has(key)) throw new Error(`Duplicate environment key: ${key}`);
          keys.add(key);
          if (path !== undefined && projects[key] !== path)
            throw new Error(`Environments must share the same checkout: ${key}`);
          path = projects[key];
          const production = e["production"];
          if (typeof production !== "boolean") throw new Error(`Missing production flag: ${key}`);
          const env: Environment = { key, name: text(e["name"]), production };
          if (e["sharedConnections"] !== undefined)
            env.sharedConnections = strings(e["sharedConnections"]);
          const links = e["databaseLinks"];
          if (links !== undefined) {
            if (!Array.isArray(links)) throw new Error("Expected a list of database links");
            env.databaseLinks = links.map((value) => {
              const link = record(value);
              return {
                source: text(link["source"]),
                id: text(link["id"]),
                names: strings(link["names"]),
              };
            });
          }
          return env;
        });
        if (!environments.length) throw new Error("A project must have an environment");
        const project: ContextProject = { name: text(p["name"]), environments };
        if (p["additionalRepositories"] !== undefined) {
          const [primary] = projectRepositories(path ?? "", project);
          const ids = new Set(["primary"]);
          const folders = new Set([repositoryPathKey(path ?? "")]);
          project.additionalRepositories = named(p["additionalRepositories"], (r) => {
            const id = text(r["id"]);
            const name = text(r["name"]).trim();
            const folder = text(r["path"]).trim();
            if (
              !/^[a-zA-Z0-9_-]{1,80}$/.test(id) ||
              ids.has(id) ||
              (primary && sameName([primary], name))
            )
              throw new Error("Duplicate or invalid repository name or ID");
            if (!validRepositoryPath(folder) || folders.has(repositoryPathKey(folder)))
              throw new Error("Duplicate or invalid repository folder");
            ids.add(id);
            folders.add(repositoryPathKey(folder));
            return { id, name, path: folder };
          });
        }
        return project;
      }),
    };
  });
  const contexts: ProjectContexts = { version: 1, organizations };
  for (const { environment } of contextList(contexts)) {
    if (environment.sharedConnections || environment.databaseLinks) {
      connectionsForEnvironment({ contexts, databases }, environment.key);
    }
  }
  return contexts;
}

export function canLink(target: Context, owner: Context, id: string): boolean {
  return (
    target.organization.id === owner.organization.id &&
    target.environment.production === owner.environment.production &&
    (target.project === owner.project || !!owner.environment.sharedConnections?.includes(id))
  );
}

export function localConnections(databases: DatabasesConfig, key: string) {
  return Object.hasOwn(databases, key) ? databases[key] : undefined;
}

// IDs must be stable, unambiguous and suitable for DbGate's environment variables.
function bindingId(source: string, id: string, name: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([source, id, name]));
  return `db_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Existing rows (including their IDs) stay intact. A linked server contributes
 * only the names chosen here. A local link adds names to the original row.
 * Absent config means DbGate continues to manage its own connections. */
export function connectionsForEnvironment(
  { contexts, databases }: Pick<JarvisConfig, "contexts" | "databases">,
  key: string,
): DbGateConnection[] | undefined {
  const local = localConnections(databases, key);
  if (!contexts) return local;
  const all = contextList(contexts);
  const target = all.find((c) => c.environment.key === key);
  if (!target) return local;
  const { sharedConnections, databaseLinks } = target.environment;
  for (const id of sharedConnections ?? []) {
    if (!local?.some((c) => c.id === id)) throw new Error(`Missing shared connection: ${id}`);
  }
  if (!databaseLinks?.length) return local;
  const result = [...(local ?? [])];
  const seen = new Set<string>();
  for (const { source, id, names } of databaseLinks) {
    const owner = all.find((c) => c.environment.key === source);
    const connection = localConnections(databases, source)?.find((c) => c.id === id);
    if (!connection || !owner || !canLink(target, owner, id)) {
      throw new Error(
        `Connection ${id} is unavailable for ${contextPath(target)}. Unlink it before changing the source.`,
      );
    }
    const server = JSON.stringify([source, id]);
    if (seen.has(server)) throw new Error(`Duplicate connection assignment: ${id}`);
    seen.add(server);
    const sqlite = connection.engine === "sqlite";
    if (sqlite ? names.length || source === key : !names.length)
      throw new Error(`Invalid database selection for ${id}`);
    for (const name of sqlite ? [""] : names) {
      const assigned = bindingId(source, id, name);
      if ((source === key && connection.database === name) || result.some((c) => c.id === assigned))
        throw new Error(`Duplicate database assignment for ${id}`);
      result.push({
        ...connection,
        id: assigned,
        label: [connection.label || id, name].filter(Boolean).join(" · "),
        ...(sqlite ? {} : { database: name }),
      });
    }
  }
  return result;
}
