import {
  ENV_NAME_PATTERN,
  realBranches,
  repoKey,
  type DraftCell,
  type DraftRepo,
  type DraftSuggestion,
  type ExistingTracker,
  type RepoFacts,
  type TrackerDraft,
} from "./draft.js";

/** What one Apply or revise request may carry (input-schemas.ts); model output is held to it. */
const MAX_ENVIRONMENTS = 50;
const MAX_SUGGESTIONS = 500;
const MAX_TEXT = 500;

/** `locked` is the checker's alone: whatever the brain sent for it is dropped. */
const unlocked = (cell: DraftCell): DraftCell => {
  const { locked: _ignored, ...rest } = cell;
  return rest;
};

const NOT_FOUND: DraftCell = {
  branch: null,
  confidence: "none",
  reason: "Not found in the repo",
  reasonCode: { code: "not-found" },
};
const NOT_SET: DraftCell = {
  branch: null,
  confidence: "none",
  reason: "Not set",
  reasonCode: { code: "not-set" },
};

/** Removes everything in a draft that is not backed by real repository facts. */
export function checkDraft(
  draft: TrackerDraft,
  facts: RepoFacts[],
  existing: ExistingTracker | undefined,
  /** The account profiles that exist; a profile suggestion naming another is dropped. Unset = not checked. */
  knownProfileIds?: ReadonlySet<string>,
): TrackerDraft {
  const factsByKey = new Map(facts.map((f) => [repoKey(f.owner, f.name), f]));

  const environments: string[] = [];
  const addEnv = (env: string, trusted: boolean): void => {
    if (!trusted && !ENV_NAME_PATTERN.test(env)) return;
    if (environments.length >= MAX_ENVIRONMENTS) return;
    if (environments.some((e) => e.toLowerCase() === env.toLowerCase())) return;
    environments.push(env);
  };
  for (const env of existing?.environments ?? []) addEnv(env, true);
  for (const env of draft.environments) addEnv(env, false);
  const extraSuggestions: DraftSuggestion[] = [];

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
      const mapped = current?.mapping[env];
      const real =
        fact !== undefined && cell?.branch != null && realBranches(fact).includes(cell.branch);
      if (mapped !== undefined) {
        cells[env] = { branch: mapped, confidence: "sure", reason: "Already set", locked: true };
        if (fact && cell?.branch != null && cell.branch !== mapped && real) {
          extraSuggestions.push({
            kind: "branch",
            target: `${repo.owner}/${repo.name}:${env}`,
            from: mapped,
            to: cell.branch,
            reason: cell.reason.slice(0, MAX_TEXT),
            ...(cell.reasonCode === undefined ? {} : { reasonCode: cell.reasonCode }),
            accepted: false,
          });
        }
      } else if (!cell) {
        cells[env] = { ...NOT_SET };
      } else if (cell.branch === null) {
        // Not mapped is not a finding: whatever confidence the model claimed, there is none.
        cells[env] = { ...unlocked(cell), confidence: "none" };
      } else if (real) {
        cells[env] = unlocked(cell);
      } else {
        cells[env] = { ...NOT_FOUND };
      }
      const made = cells[env];
      if (made !== undefined && made.reason.length > MAX_TEXT) {
        cells[env] = { ...made, reason: made.reason.slice(0, MAX_TEXT) };
      }
    }
    repos.push({
      ...repo,
      // The fact says whether the repo could be read; an existing repo keeps its stored account.
      profileId: current
        ? fact && fact.profileId === null
          ? null
          : current.profileId
        : fact
          ? fact.profileId
          : null,
      existing: current !== undefined,
      cells,
      truncated: fact ? fact.truncated : repo.truncated,
    });
  };
  draft.repos.forEach(addRepo);
  for (const current of existing?.repos ?? []) {
    if (seen.has(repoKey(current.owner, current.name))) continue;
    const cells: Record<string, DraftCell> = {};
    for (const env of environments) {
      const branch = current.mapping[env];
      cells[env] =
        branch === undefined
          ? { ...NOT_SET }
          : { branch, confidence: "sure", reason: "Already set", locked: true };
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

  // One case rule for a suggestion's target: the casing of the repo and environment as drafted,
  // so what Apply looks up is exactly what the checker kept.
  const repoName = new Map(repos.map((r) => [repoKey(r.owner, r.name), `${r.owner}/${r.name}`]));
  const canonicalRepo = (target: string): string | undefined => {
    const key = target.toLowerCase();
    const fact = factsByKey.get(key);
    if (!fact) return undefined;
    return repoName.get(key) ?? `${fact.owner}/${fact.name}`;
  };
  const suggestions: DraftSuggestion[] = [];
  for (const s of draft.suggestions) {
    if (s.from.length > MAX_TEXT || s.to.length > MAX_TEXT || s.target.length > MAX_TEXT) continue;
    const kept: DraftSuggestion = { ...s, reason: s.reason.slice(0, MAX_TEXT), accepted: false };
    if (s.kind === "environment-name") {
      // Only an environment the tracker already has can be renamed; a new one is just named.
      const has = existing?.environments.includes(s.from) === true;
      if (!has || !ENV_NAME_PATTERN.test(s.to)) continue;
      suggestions.push(kept);
      continue;
    }
    if (s.kind === "branch") {
      const at = s.target.lastIndexOf(":");
      const repoTarget = canonicalRepo(s.target.slice(0, Math.max(at, 0)));
      const env = environments.find(
        (e) => e.toLowerCase() === s.target.slice(at + 1).toLowerCase(),
      );
      const fact = factsByKey.get(s.target.slice(0, Math.max(at, 0)).toLowerCase());
      if (at < 0 || repoTarget === undefined || env === undefined || fact === undefined) continue;
      if (!realBranches(fact).includes(s.to)) continue;
      suggestions.push({ ...kept, target: `${repoTarget}:${env}` });
      continue;
    }
    const accountTarget = canonicalRepo(s.target);
    if (accountTarget === undefined) continue;
    if (knownProfileIds !== undefined && !knownProfileIds.has(s.to)) continue;
    suggestions.push({ ...kept, target: accountTarget });
  }

  const all = [
    ...suggestions,
    ...extraSuggestions.filter(
      (e) =>
        !suggestions.some((x) => x.kind === "branch" && x.target === e.target && x.to === e.to),
    ),
  ];
  const sameSuggestion = (a: DraftSuggestion, b: DraftSuggestion): boolean =>
    a.kind === b.kind && a.target === b.target && a.to === b.to;
  const unique = all.filter((s, i) => all.findIndex((x) => sameSuggestion(x, s)) === i);

  return {
    ...draft,
    environments,
    existingEnvironments: existing ? [...existing.environments] : draft.existingEnvironments,
    repos,
    suggestions: unique.slice(0, MAX_SUGGESTIONS),
  };
}

/**
 * The checked answer to an Ask. The user's ticked suggestions and per-repo accounts in `window`
 * survive the model's rewrite: a tick stays when the model echoed that suggestion or left it out,
 * and a suggestion that is new from the model starts unticked. Pass the window as `answer` when
 * the Ask failed, so nothing changes.
 */
export function reviseDraft(
  window: TrackerDraft,
  answer: TrackerDraft,
  facts: RepoFacts[],
  existing: ExistingTracker | undefined,
  knownProfileIds: ReadonlySet<string>,
): TrackerDraft {
  const ticked = window.suggestions.filter((s) => s.accepted);
  const same = (a: DraftSuggestion, b: DraftSuggestion): boolean =>
    a.kind === b.kind && a.target.toLowerCase() === b.target.toLowerCase() && a.to === b.to;
  const merged: TrackerDraft = {
    ...answer,
    suggestions: [
      ...answer.suggestions,
      ...ticked.filter((t) => !answer.suggestions.some((s) => same(s, t))),
    ],
  };
  const checked = checkDraft(merged, facts, existing, knownProfileIds);
  const picked = new Map(
    window.repos
      .filter((r) => !r.existing && r.profileId !== null)
      .map((r) => [repoKey(r.owner, r.name), r.profileId]),
  );
  return {
    ...checked,
    suggestions: checked.suggestions.map((s) =>
      ticked.some((t) => same(s, t)) ? { ...s, accepted: true } : s,
    ),
    repos: checked.repos.map((r) => {
      const choice = picked.get(repoKey(r.owner, r.name));
      return !r.existing && r.profileId !== null && choice != null && knownProfileIds.has(choice)
        ? { ...r, profileId: choice }
        : r;
    }),
  };
}
