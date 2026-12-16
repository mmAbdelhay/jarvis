// PT lib/feature/member-link.ts. The words moved to MESSAGES (trackerFeatureUi): ROLE_LABELS →
// roleLabel; `roleOptions` and `validateLink` take the language.
import type {
  FeatureDetailMember,
  MemberLinkOptions,
  MemberRole,
  TrackedBranch,
  TrackerError,
  UnassignedBranch,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

/** The link form: a branch, its role and the role's fields; empty strings mean "not picked". */
export interface LinkChoice {
  role: MemberRole;
  parent: string;
  forEnvironment: string;
  source: string;
}

export type LinkField = "branch" | "role" | "parent" | "forEnvironment" | "source";

export type LinkErrors = Partial<Record<LinkField, string>>;

export const LINK_ROLES: readonly MemberRole[] = ["main", "env-copy", "stack"];

export const roleLabel = (role: MemberRole, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).linkRole(role);

export interface RoleOption {
  role: MemberRole;
  /** Null when the role can be chosen; otherwise why not. */
  unavailable: string | null;
}

/**
 * Branches of this feature in the same repo that a new member can copy or build on. Deleted ones
 * are left out: nothing new should build on a branch that's gone.
 */
export const sameRepositoryBranches = (
  members: readonly FeatureDetailMember[],
  branch: Pick<TrackedBranch, "repositoryId" | "name">,
): string[] =>
  members
    .filter(
      (member) =>
        member.repositoryId === branch.repositoryId &&
        member.branchName !== branch.name &&
        member.deletedAt === null,
    )
    .map((member) => member.branchName);

/**
 * Main and env copy (both its fields optional, docs/03) once a branch is picked; stack only with a
 * live branch of this feature in the same repo to build on, since core requires a parent.
 */
export const roleOptions = (
  members: readonly FeatureDetailMember[],
  branch: Pick<TrackedBranch, "repositoryId" | "name"> | null,
  language: Language,
): RoleOption[] => {
  const T = MESSAGES.trackerFeatureUi(language);
  if (branch === null) {
    return [
      { role: "main", unavailable: null },
      { role: "env-copy", unavailable: T.pickBranchFirst },
      { role: "stack", unavailable: T.pickBranchFirst },
    ];
  }
  const others = sameRepositoryBranches(members, branch);
  return [
    { role: "main", unavailable: null },
    { role: "env-copy", unavailable: null },
    { role: "stack", unavailable: others.length === 0 ? T.noOtherLiveBranch : null },
  ];
};

/** What the form asks for before calling core, so a missing field is named next to it. */
export const validateLink = (
  branch: TrackedBranch | null,
  choice: LinkChoice,
  language: Language,
): LinkErrors => {
  const T = MESSAGES.trackerFeatureUi(language);
  const errors: LinkErrors = {};
  if (branch === null) {
    errors.branch = T.pickBranch;
  }
  if (choice.role === "stack" && choice.parent === "") {
    errors.parent = T.pickParent;
  }
  return errors;
};

/** Only the fields of the chosen role, and an env copy's only when picked: core refuses the rest. */
export const linkOptions = (choice: LinkChoice): MemberLinkOptions => {
  switch (choice.role) {
    case "main":
      return {};
    case "stack":
      return { parent: choice.parent };
    case "env-copy":
      return {
        ...(choice.forEnvironment === "" ? {} : { forEnvironment: choice.forEnvironment }),
        ...(choice.source === "" ? {} : { source: choice.source }),
      };
  }
};

// Link form fields in the order they show, for focusing the first one in error.
const LINK_FIELD_ORDER: readonly LinkField[] = [
  "branch",
  "role",
  "parent",
  "forEnvironment",
  "source",
];

/** The first field in error, in the order the form shows them; null when none. */
export const firstLinkError = (errors: LinkErrors): LinkField | null =>
  LINK_FIELD_ORDER.find((field) => errors[field] !== undefined) ?? null;

// Core's field names, as `link` reports them, to the form's.
const LINK_FIELDS: Readonly<Record<string, LinkField>> = {
  member: "branch",
  role: "role",
  parent: "parent",
  forEnvironment: "forEnvironment",
  source: "source",
};

/** The form field a failed `link` names; null when it names none. */
export const linkFieldOf = (error: TrackerError, choice: LinkChoice): LinkField | null => {
  if (error.kind === "validation") {
    return error.field === undefined ? null : (LINK_FIELDS[error.field] ?? null);
  }
  if (error.kind === "not-found") {
    if (error.entity === "environment") {
      return "forEnvironment";
    }
    if (error.entity === "tracked branch") {
      if (choice.role === "stack" && error.id === choice.parent) {
        return "parent";
      }
      if (choice.role === "env-copy" && error.id === choice.source) {
        return "source";
      }
      return "branch";
    }
  }
  return null;
};

/** Branches whose name or repo label contains the search, ignoring case. */
export const searchBranches = (
  branches: readonly UnassignedBranch[],
  search: string,
  repositoryLabel: (id: string) => string,
): UnassignedBranch[] => {
  const needle = search.trim().toLowerCase();
  if (needle === "") {
    return [...branches];
  }
  return branches.filter(
    ({ branch }) =>
      branch.name.toLowerCase().includes(needle) ||
      repositoryLabel(branch.repositoryId).toLowerCase().includes(needle),
  );
};
