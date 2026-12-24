import {
  realBranches,
  repoKey,
  type DraftCell,
  type DraftRepo,
  type DraftSuggestion,
  type ExistingTracker,
  type RepoFacts,
  type TrackerDraft,
} from "./draft.js";
import type { ProjectGroup } from "./grouping.js";

const STANDARD_ENVS = ["dev", "uat", "prod"];
const DEV = ["develop", "development", "dev"];
const UAT = ["uat", "staging", "stage", "qa", "test"];
const PROD = ["main", "master", "production", "prod"];

/** Workspace names and repository labels are at most this long (LABEL_MAX_LENGTH). */
const NAME_MAX = 50;

export function draftName(projects: string[]): string {
  const raw = (() => {
    if (projects.length <= 1) return projects[0] ?? "";
    const parts = projects.map((p) => p.split(/[-_]/));
    const first = parts[0] ?? [];
    const common: string[] = [];
    for (let i = 0; i < first.length; i++) {
      const original = first[i] ?? "";
      const token = original.toLowerCase();
      if (token && parts.every((p) => (p[i] ?? "").toLowerCase() === token)) common.push(original);
      else break;
    }
    return common.length > 0 ? common.join("-") : (projects[0] ?? "");
  })();
  return raw.slice(0, NAME_MAX).trim();
}

function pickFrom(list: string[], branches: string[]): string | null {
  for (const candidate of list) {
    const hit = branches.find((b) => b.toLowerCase() === candidate);
    if (hit !== undefined) return hit;
  }
  return null;
}

/** Environment names that mean "production": a tracker made by hand starts with `master`. */
const PROD_NAMES = ["prod", "production", "master", "main"];

export function heuristicCell(env: string, facts: RepoFacts): DraftCell {
  const envLower = env.toLowerCase();
  const label = env.toUpperCase();
  const none: DraftCell = {
    branch: null,
    confidence: "none",
    reason: `No ${label}-like branch found`,
    reasonCode: { code: "no-like-branch", params: { env: label } },
  };
  const branches = realBranches(facts);
  const named = branches.find((b) => b.toLowerCase() === envLower) ?? null;
  const defaultLower = facts.defaultBranch?.toLowerCase() ?? null;
  // Gitflow: the default branch is the dev or the uat line, so it is not production.
  const defaultIsPreProd =
    defaultLower !== null && (DEV.includes(defaultLower) || UAT.includes(defaultLower));
  let branch: string | null = null;
  let isDefault = false;
  if (envLower === "dev") branch = pickFrom(DEV, branches);
  else if (envLower === "uat") branch = pickFrom(UAT, branches);
  else if (PROD_NAMES.includes(envLower)) {
    if (envLower !== "prod" && named !== null) branch = named;
    else if (facts.defaultBranch !== null && !defaultIsPreProd) {
      branch = facts.defaultBranch;
      isDefault = true;
    } else branch = pickFrom(PROD, branches);
  } else {
    branch = named;
  }
  if (branch === null) return none;
  const lower = branch.toLowerCase();
  if (lower === envLower) {
    return {
      branch,
      confidence: "sure",
      reason: `Branch named ${branch}`,
      reasonCode: { code: "branch-named", params: { branch } },
    };
  }
  if (isDefault) {
    return {
      branch,
      confidence: "sure",
      reason: "Default branch on GitHub",
      reasonCode: { code: "default-branch" },
    };
  }
  return {
    branch,
    // `develop` is only a usual name for dev; `dev` and `development` are what the team called it.
    confidence:
      envLower === "dev" && (lower === "dev" || lower === "development") ? "sure" : "guess",
    reason: `${branch} is a usual ${label} branch`,
    reasonCode: { code: "usual-branch", params: { branch, env: label } },
  };
}

export function draftHeuristic(
  group: ProjectGroup,
  facts: RepoFacts[],
  existing: ExistingTracker | undefined,
): TrackerDraft {
  const existingEnvironments = existing ? [...existing.environments] : [];
  const environments = [...existingEnvironments];
  // A tracker that exists keeps its own environments; the user can add any other.
  if (!existing) environments.push(...STANDARD_ENVS);

  const repos: DraftRepo[] = [];
  const suggestions: DraftSuggestion[] = [];
  const seen = new Set<string>();
  for (const f of facts) {
    const key = repoKey(f.owner, f.name);
    if (seen.has(key)) continue;
    seen.add(key);
    const current = existing?.repos.find((r) => repoKey(r.owner, r.name) === key);
    const cells: Record<string, DraftCell> = {};
    for (const env of environments) {
      const mapped = current?.mapping[env];
      if (mapped !== undefined) {
        cells[env] = { branch: mapped, confidence: "sure", reason: "Already set" };
        const guessed = f.profileId === null ? undefined : heuristicCell(env, f);
        if (guessed && guessed.branch !== null && guessed.branch !== mapped) {
          suggestions.push({
            kind: "branch",
            target: `${f.owner}/${f.name}:${env}`,
            from: mapped,
            to: guessed.branch,
            reason: guessed.reason,
            ...(guessed.reasonCode === undefined ? {} : { reasonCode: guessed.reasonCode }),
            accepted: false,
          });
        }
      } else if (f.profileId === null) {
        cells[env] = {
          branch: null,
          confidence: "none",
          reason: "No access to this repo",
          reasonCode: { code: "no-access" },
        };
      } else {
        cells[env] = heuristicCell(env, f);
      }
    }
    repos.push({
      projectName: f.projectName,
      owner: f.owner,
      name: f.name,
      profileId: f.profileId,
      existing: current !== undefined,
      cells,
      truncated: f.truncated,
    });
  }

  return {
    group: group.group,
    name: existing ? existing.name : draftName(group.projects),
    linkProject: group.projects[0] ?? "",
    workspaceId: group.workspaceId,
    environments,
    existingEnvironments,
    repos,
    suggestions,
    drafted: "heuristic",
  };
}
