// What a paired phone may do with the Tracker beyond the channel policy, and the
// one-way copy of workspace definitions from the laptop to the phone's own core.
//
// The policy (remote-policy.ts) says which channels a phone reaches; the rules
// here narrow three of them: a phone plans and confirms only a send to an
// environment (every other kind keeps its own dialog on the laptop, such as a
// delete's typed count), and a profile it adds takes its token from `gh`, so no
// token ever travels.
import { projectKeyFromRemote } from "@jarvis/core";
import type { TrackerResult } from "@jarvis/core/tracker";
import { mayKeepCopy } from "@jarvis/wire";
import type { JarvisConfig } from "./config.js";
import { projectAccess } from "./project-access.js";
import type { TrackerHandlers } from "./tracker-ipc.js";
import type { TrackerApi } from "./tracker-service.js";

export const REMOTE_ACTION_KIND = "send-to-environment";

const refused = <T>(message: string): Promise<TrackerResult<T>> =>
  Promise.resolve({ ok: false, error: { kind: "other", message } });

export const REFUSAL_PLAN = "A phone can only plan a send to an environment.";
export const REFUSAL_CONFIRM = "This plan is confirmed on the laptop.";
export const REFUSAL_TOKEN = "A phone adds only profiles that sign in with gh.";

export type RemoteTrackerCalls = Pick<
  TrackerHandlers,
  "planAction" | "confirmPlan" | "addAccountProfile"
>;

/** The three narrowed calls, for a phone's origin only; the window keeps the originals. */
export function remoteTrackerCalls(tracker: TrackerHandlers): RemoteTrackerCalls {
  return {
    planAction: (kind, target) =>
      kind === REMOTE_ACTION_KIND ? tracker.planAction(kind, target) : refused(REFUSAL_PLAN),
    // No typed count is ever passed on: only a delete takes one, and it isn't a phone's.
    confirmPlan: async (planId) => {
      const plan = await tracker.getPlan(planId);
      if (!plan.ok) return plan;
      return plan.value.kind === REMOTE_ACTION_KIND
        ? tracker.confirmPlan(planId)
        : refused(REFUSAL_CONFIRM);
    },
    addAccountProfile: (input) =>
      (input as { tokenSource?: unknown } | null | undefined)?.tokenSource === "gh"
        ? tracker.addAccountProfile(input)
        : refused(REFUSAL_TOKEN),
  };
}

export type TrackerDefinitions = {
  version: 1;
  profiles: {
    label: string;
    githubLogin: string;
    commitName: string;
    commitEmail: string;
    myIdentities: string[];
  }[];
  workspaces: {
    name: string;
    projectKey?: string;
    environments: { name: string; order?: number; color?: string }[];
    repositories: {
      owner: string;
      name: string;
      label: string;
      order?: number;
      profile: string;
      environments: { environment: string; branch: string }[];
    }[];
  }[];
  /** Repositories left on the laptop: their project is Live only, or isn't one of Jarvis's. */
  keptBack: number;
};

export type DefinitionDeps = {
  service: TrackerApi;
  config: () => Pick<JarvisConfig, "projects" | "access">;
  originOf: (path: string) => Promise<string | undefined>;
};

/** `owner/name` of every project whose level lets a phone keep a copy of it. */
async function copyableRepositories(deps: DefinitionDeps): Promise<Set<string>> {
  const config = deps.config();
  const allowed = new Set<string>();
  for (const [project, path] of Object.entries(config.projects)) {
    if (!mayKeepCopy(projectAccess(config, project).phone)) continue;
    const origin = await deps.originOf(path).catch(() => undefined);
    const key = origin === undefined ? undefined : projectKeyFromRemote(origin);
    if (key !== undefined) allowed.add(key.split("/").slice(-2).join("/").toLowerCase());
  }
  return allowed;
}

/** The laptop's workspaces as a phone may take them: names and mappings, never a token. */
export async function exportDefinitions(deps: DefinitionDeps): Promise<TrackerDefinitions> {
  const { service } = deps;
  const allowed = await copyableRepositories(deps);
  const [workspaces, repositories, profiles] = await Promise.all([
    service.listWorkspaces(),
    service.listRepositories(),
    service.listAccountProfiles(),
  ]);
  const out: TrackerDefinitions = { version: 1, profiles: [], workspaces: [], keptBack: 0 };
  const used = new Set<string>();
  for (const workspace of workspaces) {
    const own = repositories.filter((repository) => repository.workspaceId === workspace.id);
    const shared = own.flatMap((repository) => {
      const profile = profiles.find((one) => one.id === repository.accountProfileId);
      const key = `${repository.owner}/${repository.name}`.toLowerCase();
      if (profile === undefined || !allowed.has(key)) return [];
      used.add(profile.id);
      return [
        {
          owner: repository.owner,
          name: repository.name,
          label: repository.label,
          ...(repository.order === undefined ? {} : { order: repository.order }),
          profile: profile.label,
          environments: repository.environments.map(({ environment, branch }) => ({
            environment,
            branch,
          })),
        },
      ];
    });
    out.keptBack += own.length - shared.length;
    if (shared.length === 0) continue;
    const environments = await service.listEnvironments(workspace.id);
    out.workspaces.push({
      name: workspace.name,
      ...(workspace.projectKey === undefined ? {} : { projectKey: workspace.projectKey }),
      environments: environments.map(({ name, order, color }) => ({
        name,
        ...(order === undefined ? {} : { order }),
        ...(color === undefined ? {} : { color }),
      })),
      repositories: shared,
    });
  }
  out.profiles = profiles
    .filter((profile) => used.has(profile.id))
    .map(({ label, githubLogin, commitName, commitEmail, myIdentities }) => ({
      label,
      githubLogin,
      commitName,
      commitEmail,
      myIdentities: [...myIdentities],
    }));
  return out;
}

export type ImportSummary = {
  workspaces: number;
  repositories: number;
  /** One line per thing that could not be added; the rest is kept. */
  problems: string[];
};

const otherAccount = (label: string, here: string, laptop: string) => ({
  en: `${label}: this phone uses ${here} and the laptop ${laptop}. Its repositories were not added.`,
  ar: `${label}: هذا الهاتف يستخدم ${here} واللابتوب يستخدم ${laptop}. لم تُضف مستودعاته.`,
});

/**
 * Adds what this core does not have yet and changes nothing it has. Every value
 * goes through the service's own checks. A profile signs in with this phone's
 * `gh` and reaches GitHub over SSH with this phone's key, whatever alias the
 * laptop uses.
 */
export async function importDefinitions(
  service: TrackerApi,
  input: unknown,
  language: "ar" | "en" = "en",
): Promise<ImportSummary> {
  const definitions = input as Partial<TrackerDefinitions> | null | undefined;
  if (
    definitions?.version !== 1 ||
    !Array.isArray(definitions.profiles) ||
    !Array.isArray(definitions.workspaces)
  ) {
    throw new Error("These workspace definitions can't be read.");
  }
  const summary: ImportSummary = { workspaces: 0, repositories: 0, problems: [] };
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const attempt = async (what: string, work: () => Promise<unknown>): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (error) {
      summary.problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };
  // The same label for another login here: its repositories would act as the wrong account.
  const clashing = new Set<string>();
  for (const profile of definitions.profiles) {
    const known = await service.listAccountProfiles();
    const label = String(profile?.label);
    const mine = known.find((one) => same(one.label, label));
    if (mine !== undefined) {
      const login = String(profile?.githubLogin);
      if (!same(mine.githubLogin, login)) {
        clashing.add(label.toLowerCase());
        summary.problems.push(otherAccount(label, mine.githubLogin, login)[language]);
      }
      continue;
    }
    await attempt(String(profile?.label), () =>
      service.addAccountProfile({
        label: profile.label,
        githubLogin: profile.githubLogin,
        tokenSource: "gh",
        sshHost: "github.com",
        commitName: profile.commitName,
        commitEmail: profile.commitEmail,
        myIdentities: profile.myIdentities,
      }),
    );
  }
  for (const incoming of definitions.workspaces) {
    let workspace = (await service.listWorkspaces()).find((one) =>
      same(one.name, String(incoming?.name)),
    );
    if (workspace === undefined) {
      const added = await attempt(String(incoming?.name), async () => {
        workspace = await service.createWorkspace(incoming.name);
      });
      if (!added || workspace === undefined) continue;
      summary.workspaces += 1;
    }
    const { id } = workspace;
    const existing = await service.listRepositories();
    // Environments are replaced only while nothing maps onto them.
    if (!existing.some((repository) => repository.workspaceId === id)) {
      await attempt(incoming.name, () => service.updateEnvironments(incoming.environments, id));
    }
    if (incoming.projectKey !== undefined && workspace.projectKey === undefined) {
      const key = incoming.projectKey;
      await attempt(incoming.name, () => service.linkWorkspaceProject(id, key));
    }
    for (const repository of incoming.repositories ?? []) {
      const what = `${repository?.owner}/${repository?.name}`;
      if (existing.some((one) => same(`${one.owner}/${one.name}`, what))) continue;
      if (clashing.has(String(repository?.profile).toLowerCase())) continue;
      const profile = (await service.listAccountProfiles()).find((one) =>
        same(one.label, String(repository.profile)),
      );
      if (profile === undefined) {
        summary.problems.push(`${what}: no profile ${String(repository.profile)}`);
        continue;
      }
      const added = await attempt(what, () =>
        service.addRepository({
          owner: repository.owner,
          name: repository.name,
          label: repository.label,
          accountProfileId: profile.id,
          workspaceId: id,
          environments: repository.environments,
          ...(repository.order === undefined ? {} : { order: repository.order }),
        }),
      );
      if (added) summary.repositories += 1;
    }
  }
  return summary;
}
