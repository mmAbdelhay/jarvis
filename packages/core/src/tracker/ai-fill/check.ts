import {
  ENV_NAME_PATTERN,
  realBranches,
  repoKey,
  type DraftCell,
  type DraftRepo,
  type ExistingTracker,
  type RepoFacts,
  type TrackerDraft,
} from "./draft.js";

const NOT_FOUND: DraftCell = { branch: null, confidence: "none", reason: "Not found in the repo" };

/** Removes everything in a draft that is not backed by real repository facts. */
export function checkDraft(
  draft: TrackerDraft,
  facts: RepoFacts[],
  existing: ExistingTracker | undefined,
): TrackerDraft {
  const factsByKey = new Map(facts.map((f) => [repoKey(f.owner, f.name), f]));

  const environments: string[] = [];
  const addEnv = (env: string): void => {
    if (!ENV_NAME_PATTERN.test(env)) return;
    if (environments.some((e) => e.toLowerCase() === env.toLowerCase())) return;
    environments.push(env);
  };
  if (existing) existing.environments.forEach(addEnv);
  draft.environments.forEach(addEnv);

  const repos: DraftRepo[] = [];
  const seen = new Set<string>();
  const addRepo = (repo: DraftRepo): void => {
    const key = repoKey(repo.owner, repo.name);
    if (seen.has(key)) return;
    const fact = factsByKey.get(key);
    const current = existing?.repos.find((r) => repoKey(r.owner, r.name) === key);
    if (!fact && !current) return;
    seen.add(key);
    const cells: Record<string, DraftCell> = {};
    for (const env of environments) {
      const cell = repo.cells[env];
      if (!cell || cell.branch === null) {
        cells[env] = cell ?? { branch: null, confidence: "none", reason: "Not set" };
      } else if (fact && realBranches(fact).includes(cell.branch)) {
        cells[env] = cell;
      } else if (!fact && current?.mapping[env] === cell.branch) {
        cells[env] = cell;
      } else {
        cells[env] = { ...NOT_FOUND };
      }
    }
    repos.push({ ...repo, cells, truncated: fact ? fact.truncated : repo.truncated });
  };
  draft.repos.forEach(addRepo);
  for (const current of existing?.repos ?? []) {
    if (seen.has(repoKey(current.owner, current.name))) continue;
    const cells: Record<string, DraftCell> = {};
    for (const env of environments) {
      const branch = current.mapping[env];
      cells[env] =
        branch === undefined
          ? { branch: null, confidence: "none", reason: "Not set" }
          : { branch, confidence: "sure", reason: "Already set" };
    }
    addRepo({
      projectName: draft.linkProject,
      owner: current.owner,
      name: current.name,
      profileId: current.profileId,
      existing: true,
      cells,
      truncated: false,
    });
  }

  const suggestions = draft.suggestions.filter((s) => {
    if (s.kind === "environment-name") return ENV_NAME_PATTERN.test(s.to);
    const target = s.kind === "branch" ? s.target.slice(0, s.target.lastIndexOf(":")) : s.target;
    const fact = factsByKey.get(target.toLowerCase());
    if (!fact) return false;
    return s.kind === "branch" ? realBranches(fact).includes(s.to) : true;
  });

  return {
    ...draft,
    environments,
    existingEnvironments: existing ? [...existing.environments] : draft.existingEnvironments,
    repos,
    suggestions,
  };
}
