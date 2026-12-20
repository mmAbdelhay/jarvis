// Per-project trackers: names trackers by their Jarvis project and decides each project's Tracker
// button. Pure (no DOM, no strings). Types only from @jarvis/core (no-value-imports.test.ts).
import type * as Tracker from "@jarvis/core/tracker";

export type ProjectRef = { name: string; key?: string };

export interface TrackerOption {
  workspaceId: string;
  label: string;
  group: "projects" | "other";
  projectKey?: string;
  projectRemoved: boolean;
}

/** `projects` undefined = not loaded: linked trackers then show their stored name, never "removed". */
export function trackerOptions(
  workspaces: readonly Tracker.Workspace[],
  projects: readonly ProjectRef[] | undefined,
): TrackerOption[] {
  const found: Array<{ order: number; option: TrackerOption }> = [];
  const removed: TrackerOption[] = [];
  const other: TrackerOption[] = [];
  for (const w of workspaces) {
    if (w.projectKey === undefined) {
      other.push({ workspaceId: w.id, label: w.name, group: "other", projectRemoved: false });
      continue;
    }
    const order = projects?.findIndex((p) => p.key === w.projectKey) ?? -1;
    const project = order >= 0 ? projects?.[order] : undefined;
    if (project !== undefined) {
      found.push({
        order,
        option: {
          workspaceId: w.id,
          label: project.name,
          group: "projects",
          projectKey: w.projectKey,
          projectRemoved: false,
        },
      });
    } else {
      removed.push({
        workspaceId: w.id,
        label: w.name,
        group: "projects",
        projectKey: w.projectKey,
        projectRemoved: projects !== undefined,
      });
    }
  }
  found.sort((a, b) => a.order - b.order);
  return [...found.map((f) => f.option), ...removed, ...other];
}

export type ProfileChoice =
  | { kind: "none" }
  | { kind: "one"; profileId: string }
  | { kind: "choose"; preselect?: string };

export type ProjectTrackerState =
  | { kind: "tracker"; workspaceId: string }
  | { kind: "in-other"; workspaceId: string; holder: string }
  | { kind: "make-this"; workspaceId: string; workspaceName: string; projectKey: string }
  | { kind: "set-up"; projectKey: string; profile: ProfileChoice }
  | { kind: "no-origin"; reason: "none" }
  | { kind: "no-origin"; reason: "not-github"; host: string }
  | { kind: "unsaved" };

export interface TrackerContext {
  projects: readonly ProjectRef[];
  workspaces: readonly Tracker.Workspace[];
  repositories: readonly Tracker.Repository[];
  profiles: readonly Tracker.AccountProfile[];
}

export function projectTrackerState(
  row: { name: string; saved: boolean },
  context: TrackerContext,
): ProjectTrackerState {
  if (!row.saved) return { kind: "unsaved" };
  const project = context.projects.find((p) => p.name === row.name);
  if (project === undefined) return { kind: "unsaved" };
  if (project.key === undefined) return { kind: "no-origin", reason: "none" };
  const linked = context.workspaces.find((w) => w.projectKey === project.key);
  if (linked !== undefined) return { kind: "tracker", workspaceId: linked.id };
  const [host = "", owner = "", name = "", ...rest] = project.key.split("/");
  const alias =
    host === "github.com"
      ? undefined
      : context.profiles.find((p) => p.sshHost.toLowerCase() === host);
  if (
    rest.length > 0 ||
    host === "" ||
    owner === "" ||
    name === "" ||
    (host !== "github.com" && alias === undefined)
  ) {
    return { kind: "no-origin", reason: "not-github", host };
  }
  const holder = context.repositories.find(
    (r) => r.owner.toLowerCase() === owner && r.name.toLowerCase() === name,
  );
  const holding = holder && context.workspaces.find((w) => w.id === holder.workspaceId);
  if (holding?.projectKey !== undefined) {
    const label =
      trackerOptions(context.workspaces, context.projects).find((o) => o.workspaceId === holding.id)
        ?.label ?? holding.name;
    return { kind: "in-other", workspaceId: holding.id, holder: label };
  }
  if (holding !== undefined) {
    return {
      kind: "make-this",
      workspaceId: holding.id,
      workspaceName: holding.name,
      projectKey: project.key,
    };
  }
  const profiles = context.profiles;
  let profile: ProfileChoice;
  if (alias !== undefined) profile = { kind: "one", profileId: alias.id };
  else if (profiles.length === 0) profile = { kind: "none" };
  else if (profiles.length === 1 && profiles[0] !== undefined)
    profile = { kind: "one", profileId: profiles[0].id };
  else {
    const gh = profiles.find((p) => p.sshHost.toLowerCase() === "github.com");
    profile = gh !== undefined ? { kind: "choose", preselect: gh.id } : { kind: "choose" };
  }
  return { kind: "set-up", projectKey: project.key, profile };
}

/** Keyed projects with no tracker linked, the first per key (jarvis.yaml order). */
export function linkableProjects(
  projects: readonly ProjectRef[],
  workspaces: readonly Tracker.Workspace[],
): Array<{ name: string; key: string }> {
  const linked = new Set(workspaces.map((w) => w.projectKey).filter((k) => k !== undefined));
  const seen = new Set<string>();
  const out: Array<{ name: string; key: string }> = [];
  for (const p of projects) {
    if (p.key === undefined || linked.has(p.key) || seen.has(p.key)) continue;
    seen.add(p.key);
    out.push({ name: p.name, key: p.key });
  }
  return out;
}

export interface BranchTable {
  environments: string[];
  rows: Array<{ repositoryId: string; label: string; branches: Array<string | null> }>;
}

export function branchTable(
  repositories: readonly Tracker.Repository[],
  environments: readonly Tracker.Environment[],
  workspaceId: string,
): BranchTable {
  return {
    environments: environments.map((e) => e.name),
    rows: repositories
      .filter((r) => r.workspaceId === workspaceId)
      .map((r) => ({
        repositoryId: r.id,
        label: r.label,
        branches: environments.map(
          (e) => r.environments.find((m) => m.environment === e.name)?.branch ?? null,
        ),
      })),
  };
}
