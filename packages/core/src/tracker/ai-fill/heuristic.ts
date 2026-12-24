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

export function draftName(projects: string[]): string {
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
}

function pickFrom(list: string[], branches: string[]): string | null {
  for (const candidate of list) {
    const hit = branches.find((b) => b.toLowerCase() === candidate);
    if (hit !== undefined) return hit;
  }
  return null;
}

export function heuristicCell(env: string, facts: RepoFacts): DraftCell {
  const envLower = env.toLowerCase();
  const label = env.toUpperCase();
  const none: DraftCell = {
    branch: null,
    confidence: "none",
    reason: `No ${label}-like branch found`,
  };
  const branches = realBranches(facts);
  let branch: string | null = null;
  let isDefault = false;
  if (envLower === "dev") branch = pickFrom(DEV, branches);
  else if (envLower === "uat") branch = pickFrom(UAT, branches);
  else if (envLower === "prod") {
    if (facts.defaultBranch !== null) {
      branch = facts.defaultBranch;
      isDefault = true;
    } else branch = pickFrom(PROD, branches);
  } else {
    branch = branches.find((b) => b.toLowerCase() === envLower) ?? null;
  }
  if (branch === null) return none;
  const lower = branch.toLowerCase();
  if (lower === envLower) return { branch, confidence: "sure", reason: `Branch named ${branch}` };
  if (isDefault) return { branch, confidence: "sure", reason: "Default branch on GitHub" };
  if (envLower === "dev" && lower === "develop") {
    return { branch, confidence: "sure", reason: `${branch} is a usual ${label} branch` };
  }
  return { branch, confidence: "guess", reason: `${branch} is a usual ${label} branch` };
}

export function draftHeuristic(
  group: ProjectGroup,
  facts: RepoFacts[],
  existing: ExistingTracker | undefined,
): TrackerDraft {
  const existingEnvironments = existing ? [...existing.environments] : [];
  const environments = [...existingEnvironments];
  for (const env of STANDARD_ENVS) {
    if (!environments.some((e) => e.toLowerCase() === env)) environments.push(env);
  }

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
            accepted: false,
          });
        }
      } else if (f.profileId === null) {
        cells[env] = { branch: null, confidence: "none", reason: "No access to this repo" };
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
