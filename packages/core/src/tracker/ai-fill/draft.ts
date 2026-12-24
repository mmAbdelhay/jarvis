export type Confidence = "sure" | "guess" | "none";

export interface RepoFacts {
  projectName: string;
  owner: string;
  name: string;
  defaultBranch: string | null;
  branches: string[];
  truncated: boolean;
  /** null = no access to this repo */
  profileId: string | null;
}

/**
 * A reason the code wrote (not the model): the window shows it from its own strings, in the
 * user's language. `reason` stays the English text for anything that doesn't know the code.
 */
export interface ReasonCode {
  code: string;
  params?: Record<string, string>;
}

export interface DraftCell {
  branch: string | null;
  confidence: Confidence;
  reason: string;
  reasonCode?: ReasonCode;
  /** Set by checkDraft only: the tracker already maps this cell, so only a suggestion changes it. */
  locked?: boolean;
}

/**
 * target: `"<owner>/<name>:<env>"` for kind "branch", `"<owner>/<name>"` for
 * kind "profile", the environment name for kind "environment-name".
 */
export interface DraftSuggestion {
  kind: "branch" | "environment-name" | "profile";
  target: string;
  from: string;
  to: string;
  reason: string;
  reasonCode?: ReasonCode;
  accepted: boolean;
}

export interface DraftRepo {
  projectName: string;
  owner: string;
  name: string;
  profileId: string | null;
  existing: boolean;
  cells: Record<string, DraftCell>;
  truncated: boolean;
}

export interface TrackerDraft {
  group: string;
  name: string;
  linkProject: string;
  /** set = existing tracker */
  workspaceId: string | null;
  environments: string[];
  existingEnvironments: string[];
  repos: DraftRepo[];
  suggestions: DraftSuggestion[];
  drafted: "ai" | "heuristic";
}

export type Grouping =
  | { mode: "together" | "each" }
  | { mode: "mix"; groups: Record<string, "A" | "B" | "C"> };

export interface ExistingTracker {
  workspaceId: string;
  name: string;
  projectKey: string | null;
  environments: string[];
  repos: {
    owner: string;
    name: string;
    label: string;
    profileId: string;
    /** env → branch */
    mapping: Record<string, string>;
  }[];
}

export const ENV_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;

export function repoKey(owner: string, name: string): string {
  return `${owner}/${name}`.toLowerCase();
}

/** The branch list is capped, so the default branch always counts as real. */
export function realBranches(facts: RepoFacts): string[] {
  return facts.defaultBranch !== null && !facts.branches.includes(facts.defaultBranch)
    ? [...facts.branches, facts.defaultBranch]
    : facts.branches;
}
