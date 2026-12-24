// "Fill with AI" for Settings → Tracker, main-process side: reads the picked projects' repos,
// drafts trackers with the heuristic, asks one brain per flow to refine once, and hands the drafts
// back for review. It writes nothing; Apply is applyTrackerDrafts. Untrusted text (branch names,
// origins, the user's note and request) reaches the brain only through buildRefinePrompt's fence,
// and no draft leaves here without checkDraft having run over it with its own group's facts.
import {
  TRACKER_FILL_SYSTEM_PROMPT,
  buildRefinePrompt,
  checkDraft,
  draftHeuristic,
  groupProjects,
  parseRefineReply,
  reviseDraft,
  realBranches,
  repoKey,
  type ExistingTracker,
  type Grouping,
  type ProjectGroup,
  type RepoFacts,
  type TrackerDraft,
} from "@jarvis/core/tracker";
import { projectKeyFromRemote, type Brain } from "@jarvis/core";
import type { TrackerApi } from "./tracker-service.js";

export interface AiFillProject {
  name: string;
  key: string | null;
  owner: string | null;
  repo: string | null;
  inTracker: { workspaceId: string; name: string } | null;
}

/**
 * One log line of the Reading step; `icon` is one of "info" | "repo" | "warn" | "ai". `text` is
 * the English line; `code` + `params` let the window write it in the user's language.
 * Codes: reading {count}, repo-read {project,key,count,more,login}, repo-no-access
 * {project,key,count,more}, repo-unreadable {project,key}, same-repo {project,first}, asking,
 * no-ai, asking-revise, revise-failed. `more` is "+" when the branch list was cut.
 */
export type AiFillEvent = {
  flowId: string;
  icon: string;
  text: string;
  code?: string;
  params?: Record<string, string | number>;
};

/**
 * What a refused request throws, so the window can say it in the user's language:
 * `fill:<code>` or `fill:<code>:<project>` (unknown-project, no-origin, no-projects, busy, expired).
 */
export const fillError = (code: string, project?: string): Error =>
  new Error(project === undefined ? `fill:${code}` : `fill:${code}:${project}`);

/** The branches the draft was made from, for the cell menus; `truncated` = the list was cut at 500. */
export interface AiFillRepoBranches {
  branches: string[];
  truncated: boolean;
}

export interface AiFillDraftResult {
  flowId: string;
  drafts: TrackerDraft[];
  drafted: "ai" | "heuristic";
  /** Keyed by lowercase `owner/name` (core's `repoKey`); only repos this flow could read. */
  facts: Record<string, AiFillRepoBranches>;
}

export interface TrackerAiFill {
  listProjects(): Promise<AiFillProject[]>;
  draft(input: {
    /** Chosen by the caller so it can cancel before the first event; one live flow per id. */
    flowId: string;
    projects: string[];
    grouping: Grouping;
    note: string;
  }): Promise<AiFillDraftResult>;
  revise(input: {
    flowId: string;
    drafts: TrackerDraft[];
    request: string;
  }): Promise<AiFillDraftResult>;
  cancel(flowId: string): void;
  onEvent(listener: (e: AiFillEvent) => void): () => void;
}

export interface TrackerAiFillDeps {
  projects: () => Record<string, string>;
  originOf: (path: string) => Promise<string | undefined>;
  tracker: Pick<
    TrackerApi,
    | "listWorkspaces"
    | "listEnvironments"
    | "listRepositories"
    | "inspectGitHubRepository"
    | "listAccountProfiles"
  >;
  brainFactory: (systemPrompt: string) => Brain;
  /** Default 30_000. */
  timeoutMs?: number;
  now?: () => number;
}

const IDLE_MS = 60 * 60 * 1000;
const EMPTY_CONTEXT = { projects: [], sessions: [], changes: [] };

interface GroupState {
  group: ProjectGroup;
  facts: RepoFacts[];
  existing: ExistingTracker | undefined;
}

interface Flow {
  id: string;
  brain: Brain | undefined;
  note: string;
  /** The account profiles that existed when the flow read the repos. */
  profileIds: Set<string>;
  groups: Map<string, GroupState>;
  lastUsed: number;
  /** How the drafts last returned were made; a failed revise keeps it. */
  drafted: "ai" | "heuristic";
  cancelled: boolean;
  abort: (error: Error) => void;
  aborted: Promise<never>;
}

interface Resolved {
  name: string;
  key: string | null;
  owner: string | null;
  repo: string | null;
}

/** `owner`/`repo` as written in the origin (the key is lowercase), GitHub origins only. */
function ownerRepoOf(origin: string, key: string): { owner: string; repo: string } | null {
  if (!key.startsWith("github.com/")) return null;
  const segments = origin
    .replace(/\.git\/*$/i, "")
    .split(/[/:]/)
    .filter((s) => s !== "");
  const repo = segments[segments.length - 1];
  const owner = segments[segments.length - 2];
  if (!owner || !repo) return null;
  const [, keyOwner, keyRepo] = key.split("/");
  if (owner.toLowerCase() !== keyOwner || repo.toLowerCase() !== keyRepo) return null;
  return { owner, repo };
}

export function createTrackerAiFill(deps: TrackerAiFillDeps): TrackerAiFill {
  const timeoutMs = deps.timeoutMs ?? 30_000;
  const now = deps.now ?? Date.now;
  const flows = new Map<string, Flow>();
  const listeners = new Set<(e: AiFillEvent) => void>();

  const emit = (
    flow: Flow,
    icon: string,
    text: string,
    code: string,
    params?: Record<string, string | number>,
  ): void => {
    for (const listener of listeners) {
      try {
        listener({
          flowId: flow.id,
          icon,
          text,
          code,
          ...(params === undefined ? {} : { params }),
        });
      } catch {
        // A broken listener must not break the flow.
      }
    }
  };

  /** Ids cancelled before their draft started: that draft then rejects "cancelled" at once. */
  const cancelledEarly = new Map<string, number>();
  const MAX_CANCELLED_EARLY = 200;

  const sweep = (): void => {
    for (const [id, flow] of flows) if (now() - flow.lastUsed > IDLE_MS) flows.delete(id);
    for (const [id, at] of cancelledEarly) if (now() - at > IDLE_MS) cancelledEarly.delete(id);
  };

  const resolveProjects = async (): Promise<Resolved[]> => {
    const entries = Object.entries(deps.projects());
    return Promise.all(
      entries.map(async ([name, path]) => {
        let origin: string | undefined;
        try {
          origin = await deps.originOf(path);
        } catch {
          origin = undefined;
        }
        const key = origin === undefined ? undefined : projectKeyFromRemote(origin);
        if (origin === undefined || key === undefined) {
          return { name, key: null, owner: null, repo: null };
        }
        const parts = ownerRepoOf(origin, key);
        return { name, key, owner: parts?.owner ?? null, repo: parts?.repo ?? null };
      }),
    );
  };

  const existingTrackers = async (): Promise<ExistingTracker[]> => {
    const [workspaces, repositories] = await Promise.all([
      deps.tracker.listWorkspaces(),
      deps.tracker.listRepositories(),
    ]);
    return Promise.all(
      workspaces.map(async (w) => {
        const environments = (await deps.tracker.listEnvironments(w.id))
          .slice()
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          .map((e) => e.name);
        return {
          workspaceId: w.id,
          name: w.name,
          projectKey: w.projectKey ?? null,
          environments,
          repos: repositories
            .filter((r) => r.workspaceId === w.id)
            .map((r) => ({
              owner: r.owner,
              name: r.name,
              label: r.label,
              profileId: r.accountProfileId,
              mapping: Object.fromEntries(r.environments.map((e) => [e.environment, e.branch])),
            })),
        };
      }),
    );
  };

  const trackerOf = (key: string, existing: ExistingTracker[]): ExistingTracker | undefined => {
    const [, owner, name] = key.split("/");
    return (
      existing.find((t) => t.projectKey !== null && t.projectKey.toLowerCase() === key) ??
      existing.find((t) =>
        t.repos.some((r) => r.owner.toLowerCase() === owner && r.name.toLowerCase() === name),
      )
    );
  };

  const newFlow = (id: string): Flow => {
    let abort: (error: Error) => void = () => undefined;
    const aborted = new Promise<never>((_, reject) => {
      abort = reject;
    });
    aborted.catch(() => undefined);
    const flow: Flow = {
      id,
      brain: undefined,
      note: "",
      profileIds: new Set(),
      groups: new Map(),
      lastUsed: now(),
      drafted: "heuristic",
      cancelled: false,
      abort,
      aborted,
    };
    flows.set(flow.id, flow);
    return flow;
  };

  /** Resolves with the work, or rejects "cancelled" the moment the flow is cancelled. */
  const step = <T>(flow: Flow, work: Promise<T>): Promise<T> => {
    flow.lastUsed = now();
    return Promise.race([work, flow.aborted]);
  };

  const withTimeout = async <T>(work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };

  const readFacts = async (
    flow: Flow,
    project: string,
    owner: string,
    name: string,
    key: string,
    loginOf: (profileId: string) => string,
  ): Promise<RepoFacts> => {
    try {
      const facts = await step(flow, deps.tracker.inspectGitHubRepository({ owner, name }));
      const profile =
        facts.profileId === null ? "No access" : `profile ${loginOf(facts.profileId)}`;
      const more = facts.truncated ? "+" : "";
      emit(
        flow,
        facts.profileId === null ? "warn" : "repo",
        `${project}: ${key} · ${facts.branches.length}${more} branches · ${profile}`,
        facts.profileId === null ? "repo-no-access" : "repo-read",
        {
          project,
          key,
          count: facts.branches.length,
          more,
          ...(facts.profileId === null ? {} : { login: loginOf(facts.profileId) }),
        },
      );
      return {
        projectName: project,
        owner,
        name,
        defaultBranch: facts.defaultBranch,
        branches: facts.branches,
        truncated: facts.truncated,
        profileId: facts.profileId,
      };
    } catch (error) {
      if (flow.cancelled) throw error;
      // The error text is left out: it can carry request details.
      emit(
        flow,
        "warn",
        `${project}: ${key} · No access (could not read the repository)`,
        "repo-unreadable",
        { project, key },
      );
      return {
        projectName: project,
        owner,
        name,
        defaultBranch: null,
        branches: [],
        truncated: false,
        profileId: null,
      };
    }
  };

  /** What the cell menus list: the real branches of every repo the flow read. */
  const factsOf = (flow: Flow): Record<string, AiFillRepoBranches> =>
    Object.fromEntries(
      [...flow.groups.values()]
        .flatMap((g) => g.facts)
        .filter((f) => f.profileId !== null)
        .map((f) => [
          repoKey(f.owner, f.name),
          { branches: realBranches(f), truncated: f.truncated },
        ]),
    );

  /** Every draft that leaves goes through here: its own group's facts only. */
  const checked = (flow: Flow, drafts: TrackerDraft[]): TrackerDraft[] =>
    drafts.flatMap((draft) => {
      const state = flow.groups.get(draft.group);
      return state ? [checkDraft(draft, state.facts, state.existing, flow.profileIds)] : [];
    });

  const askBrain = async (
    flow: Flow,
    drafts: TrackerDraft[],
    fallback: TrackerDraft[],
    request: string | undefined,
  ): Promise<{ drafts: TrackerDraft[]; used: "ai" | "heuristic" }> => {
    const brain = flow.brain;
    if (!brain) return { drafts: fallback, used: "heuristic" };
    const facts = [...flow.groups.values()].flatMap((g) => g.facts);
    try {
      const text = buildRefinePrompt({
        drafts,
        facts,
        note: flow.note,
        ...(request === undefined ? {} : { request }),
      });
      const answer = await step(
        flow,
        withTimeout(brain.ask({ text, tools: [], context: EMPTY_CONTEXT })),
      );
      return parseRefineReply(answer.text, fallback);
    } catch (error) {
      if (flow.cancelled) throw error;
      // The timed-out query may still be streaming into that session: never reuse it.
      flow.brain = deps.brainFactory(TRACKER_FILL_SYSTEM_PROMPT);
      return { drafts: fallback, used: "heuristic" };
    }
  };

  return {
    async listProjects() {
      const [resolved, existing] = await Promise.all([resolveProjects(), existingTrackers()]);
      return resolved.map((p) => {
        const tracker = p.key === null ? undefined : trackerOf(p.key, existing);
        return {
          ...p,
          inTracker: tracker ? { workspaceId: tracker.workspaceId, name: tracker.name } : null,
        };
      });
    },

    async draft(input) {
      sweep();
      if (cancelledEarly.delete(input.flowId)) throw new Error("cancelled");
      if (flows.has(input.flowId)) throw fillError("busy");
      // Registered before the first await, so a cancel from now on finds it.
      const flow = newFlow(input.flowId);
      try {
        const resolved = await step(flow, resolveProjects());
        const picked: (Resolved & { key: string; owner: string; repo: string })[] = [];
        for (const name of input.projects) {
          const project = resolved.find((p) => p.name === name);
          if (!project) throw fillError("unknown-project", name);
          if (project.key === null || project.owner === null || project.repo === null) {
            throw fillError("no-origin", name);
          }
          picked.push({ ...project, key: project.key, owner: project.owner, repo: project.repo });
        }
        if (picked.length === 0) throw fillError("no-projects");

        emit(
          flow,
          "info",
          `Reading ${picked.length} project${picked.length === 1 ? "" : "s"}`,
          "reading",
          { count: picked.length },
        );
        flow.note = input.note;
        const existing = await step(flow, existingTrackers());
        const profiles = await step(
          flow,
          deps.tracker.listAccountProfiles().catch(() => []),
        );
        flow.profileIds = new Set(profiles.map((x) => x.id));
        const loginOf = (id: string): string => {
          const profile = profiles.find((x) => x.id === id);
          return profile?.githubLogin || profile?.label || id;
        };
        const groups = groupProjects(
          picked.map((p) => ({ projectName: p.name, key: p.key })),
          input.grouping,
          existing,
        );
        for (const group of groups) {
          const facts: RepoFacts[] = [];
          const seen = new Map<string, string>();
          const members = group.projects.flatMap((n) => picked.filter((p) => p.name === n));
          const read = await Promise.all(
            members
              .filter((p) => {
                const k = repoKey(p.owner, p.repo);
                const first = seen.get(k);
                if (first !== undefined) {
                  emit(flow, "repo", `${p.name}: same repo as ${first}`, "same-repo", {
                    project: p.name,
                    first,
                  });
                  return false;
                }
                seen.set(k, p.name);
                return true;
              })
              .map((p) => readFacts(flow, p.name, p.owner, p.repo, p.key, loginOf)),
          );
          facts.push(...read);
          const tracker = group.workspaceId
            ? existing.find((t) => t.workspaceId === group.workspaceId)
            : undefined;
          flow.groups.set(group.group, { group, facts, existing: tracker });
        }

        const heuristic = checked(
          flow,
          [...flow.groups.values()].map((g) => draftHeuristic(g.group, g.facts, g.existing)),
        );
        flow.brain = deps.brainFactory(TRACKER_FILL_SYSTEM_PROMPT);
        emit(flow, "ai", "Asking the AI to refine the drafts", "asking");
        const outcome = await askBrain(flow, heuristic, heuristic, undefined);
        if (outcome.used === "heuristic") emit(flow, "warn", "Drafted without AI", "no-ai");
        flow.drafted = outcome.used;
        return {
          flowId: flow.id,
          drafts: checked(flow, outcome.drafts),
          drafted: outcome.used,
          facts: factsOf(flow),
        };
      } catch (error) {
        flows.delete(flow.id);
        throw error;
      }
    },

    async revise(input) {
      sweep();
      const flow = flows.get(input.flowId);
      if (!flow) throw fillError("expired");
      // The window's own choices (ticked suggestions, chosen accounts) outlive the Ask, whether
      // or not the model answers: a failed Ask returns the window's drafts as they were.
      const kept = (drafts: TrackerDraft[]): TrackerDraft[] =>
        drafts.flatMap((draft) => {
          const state = flow.groups.get(draft.group);
          const window = input.drafts.find((d) => d.group === draft.group);
          return state && window
            ? [reviseDraft(window, draft, state.facts, state.existing, flow.profileIds)]
            : [];
        });
      const start = kept(input.drafts);
      emit(flow, "ai", "Asking the AI to revise the drafts", "asking-revise");
      const outcome = await askBrain(flow, start, start, input.request);
      if (outcome.used === "heuristic") {
        emit(flow, "warn", "Could not revise with AI; drafts unchanged", "revise-failed");
        return { flowId: flow.id, drafts: start, drafted: flow.drafted, facts: factsOf(flow) };
      }
      flow.drafted = "ai";
      return {
        flowId: flow.id,
        drafts: kept(outcome.drafts),
        drafted: "ai",
        facts: factsOf(flow),
      };
    },

    cancel(flowId) {
      const flow = flows.get(flowId);
      if (!flow) {
        // Not started yet (or already over): remember it, bounded, for a draft that follows.
        if (cancelledEarly.size >= MAX_CANCELLED_EARLY) {
          const oldest = cancelledEarly.keys().next().value;
          if (oldest !== undefined) cancelledEarly.delete(oldest);
        }
        cancelledEarly.set(flowId, now());
        return;
      }
      flow.cancelled = true;
      flows.delete(flowId);
      flow.abort(new Error("cancelled"));
    },

    onEvent(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
