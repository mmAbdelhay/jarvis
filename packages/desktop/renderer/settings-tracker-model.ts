// Settings → Tracker: the pure form logic, ported from PT's renderer lib
// (lib/settings/app-settings-form.ts, profile-form.ts, repository-form.ts, environment-edit.ts and
// lib/workspaces/workspace-display.ts). No DOM and no strings a person reads: the view
// (settings-tracker.ts) owns those, so they stay bilingual in MESSAGES. Types only from
// @jarvis/core (no-value-imports.test.ts).
import type * as Tracker from "@jarvis/core/tracker";

export type FeatureKind = Tracker.FeatureKind;
export const KINDS: readonly FeatureKind[] = ["feature", "bug", "hotfix"];

/** One entry in an editable list; `id` keeps a row's input and error together while rows move. */
export interface ListRow {
  id: string;
  value: string;
}

export interface LabelRow {
  id: string;
  label: string;
  kind: FeatureKind;
}

let rowCount = 0;
export const newRowId = (): string => {
  rowCount += 1;
  return `row-${rowCount}`;
};
export const listRow = (value = ""): ListRow => ({ id: newRowId(), value });
export const labelRow = (label = "", kind: FeatureKind = "bug"): LabelRow => ({
  id: newRowId(),
  label,
  kind,
});

// ---------------------------------------------------------------------------------------------
// App settings (PT app-settings-form.ts), the P1 keys and P4's agent approval: theme, start at
// login, tray and MCP are not shown (dropped or P5), and core refuses theme, start at login and MCP.
// ---------------------------------------------------------------------------------------------

export const APP_KEYS = [
  "syncIntervalMinutes",
  "firstSyncWindowDays",
  "staleAfterDays",
  "doneAfterDays",
  "patchIdOverlapThreshold",
  "branchExclusions",
  "copyBranchPattern",
  "kindLabelMap",
  "kindBranchPrefixes",
  "agentWriteApproval",
] as const;
export type AppKey = (typeof APP_KEYS)[number];

export interface AppForm {
  syncIntervalMinutes: string;
  firstSyncWindowDays: string;
  staleAfterDays: string;
  doneAfterDays: string;
  /** A percentage: core stores a share between 0 and 1. */
  patchIdOverlapThreshold: string;
  branchExclusions: ListRow[];
  copyBranchPattern: string;
  kindLabelMap: LabelRow[];
  kindBranchPrefixes: Record<FeatureKind, ListRow[]>;
  agentWriteApproval: Tracker.ApprovalMode;
}

export type AppValues = Pick<Tracker.AppSettings, AppKey>;

/** Messages by control: a setting, a row (`branchExclusions.row-3`) or a kind's list. */
export type FormErrors = Record<string, string>;

/** Client checks the view words (MESSAGES): which one, and what it names. */
export type ClientError = { kind: "number" } | { kind: "labelTwice"; label: string };
export type ClientErrors = Record<string, ClientError>;

/** 0.8 reads as 80; rounded so float noise like 28.999999999999996 doesn't show. */
export const shareToPercent = (share: number): number => Math.round(share * 1_000_000) / 10_000;
/** 80 is sent as 0.8, as core expects. */
export const percentToShare = (percent: number): number => Math.round(percent * 10_000) / 1_000_000;

// Plain decimals only: `Number` alone would also take 0x10, 0b11 and 1e3.
const PLAIN_DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/u;
export const parseNumber = (text: string): number | null => {
  const trimmed = text.trim();
  return PLAIN_DECIMAL.test(trimmed) ? Number(trimmed) : null;
};

const sameNumberText = (left: string, right: string): boolean => {
  const l = parseNumber(left);
  const r = parseNumber(right);
  return l === null || r === null ? left.trim() === right.trim() : l === r;
};

const sameValues = (left: readonly ListRow[], right: readonly ListRow[]): boolean =>
  left.length === right.length && left.every((row, i) => row.value === right[i]?.value);

const sameLabels = (left: readonly LabelRow[], right: readonly LabelRow[]): boolean =>
  left.length === right.length &&
  left.every((row, i) => row.label === right[i]?.label && row.kind === right[i]?.kind);

const NUMBER_KEYS = new Set<AppKey>([
  "syncIntervalMinutes",
  "firstSyncWindowDays",
  "staleAfterDays",
  "doneAfterDays",
]);

export function formFromSettings(values: AppValues): AppForm {
  return {
    syncIntervalMinutes: String(values.syncIntervalMinutes),
    firstSyncWindowDays: String(values.firstSyncWindowDays),
    staleAfterDays: String(values.staleAfterDays),
    doneAfterDays: String(values.doneAfterDays),
    patchIdOverlapThreshold: String(shareToPercent(values.patchIdOverlapThreshold)),
    branchExclusions: values.branchExclusions.map((value) => listRow(value)),
    copyBranchPattern: values.copyBranchPattern,
    kindLabelMap: Object.entries(values.kindLabelMap).map(([label, kind]) => labelRow(label, kind)),
    kindBranchPrefixes: {
      feature: values.kindBranchPrefixes.feature.map((v) => listRow(v)),
      bug: values.kindBranchPrefixes.bug.map((v) => listRow(v)),
      hotfix: values.kindBranchPrefixes.hotfix.map((v) => listRow(v)),
    },
    agentWriteApproval: values.agentWriteApproval,
  };
}

/** A copy that later reloads can't change; JSON keeps a "__proto__" label as an own key. */
export function snapshotSettings(settings: Tracker.AppSettings): AppValues {
  const picked = Object.fromEntries(APP_KEYS.map((key) => [key, settings[key]]));
  return JSON.parse(JSON.stringify(picked)) as AppValues;
}

/** Whether one field of the form differs from the value it would show for `value`. */
export function isFieldChanged(key: AppKey, opened: AppValues, form: AppForm): boolean {
  const fresh = formFromSettings(opened);
  switch (key) {
    case "branchExclusions":
      return !sameValues(form.branchExclusions, fresh.branchExclusions);
    case "kindLabelMap":
      return !sameLabels(form.kindLabelMap, fresh.kindLabelMap);
    case "kindBranchPrefixes":
      return !KINDS.every((kind) =>
        sameValues(form.kindBranchPrefixes[kind], fresh.kindBranchPrefixes[kind]),
      );
    case "copyBranchPattern":
      return form.copyBranchPattern !== fresh.copyBranchPattern;
    case "agentWriteApproval":
      return form.agentWriteApproval !== fresh.agentWriteApproval;
    default:
      return !sameNumberText(form[key], fresh[key]);
  }
}

/** Whether two stored values of one setting read the same in the form. */
export function sameSetting(key: AppKey, left: AppValues, right: AppValues): boolean {
  return !isFieldChanged(key, left, formFromSettings(right));
}

export interface SettingsDiff {
  edit: Partial<Tracker.AppSettings>;
  changedKeys: AppKey[];
  errors: ClientErrors;
}

/** Only the settings the user changed among `keys`; what the form can refuse before core. */
export function settingsDiff(
  opened: AppValues,
  form: AppForm,
  keys: readonly AppKey[],
): SettingsDiff {
  const edit: Partial<Tracker.AppSettings> = {};
  const changedKeys: AppKey[] = [];
  const errors: ClientErrors = {};
  for (const key of keys) {
    if (!isFieldChanged(key, opened, form)) continue;
    changedKeys.push(key);
    if (NUMBER_KEYS.has(key) || key === "patchIdOverlapThreshold") {
      const value = parseNumber(form[key as "syncIntervalMinutes"]);
      if (value === null) errors[key] = { kind: "number" };
      else if (key === "patchIdOverlapThreshold")
        edit.patchIdOverlapThreshold = percentToShare(value);
      else Object.assign(edit, { [key]: value });
    } else if (key === "branchExclusions") {
      edit.branchExclusions = form.branchExclusions.map((row) => row.value);
    } else if (key === "copyBranchPattern") {
      edit.copyBranchPattern = form.copyBranchPattern;
    } else if (key === "agentWriteApproval") {
      edit.agentWriteApproval = form.agentWriteApproval;
    } else if (key === "kindBranchPrefixes") {
      edit.kindBranchPrefixes = {
        feature: form.kindBranchPrefixes.feature.map((r) => r.value),
        bug: form.kindBranchPrefixes.bug.map((r) => r.value),
        hotfix: form.kindBranchPrefixes.hotfix.map((r) => r.value),
      };
    } else {
      // As core matches labels (trimmed, any case). Checked here too because two rows with the
      // very same label collapse into one key before core could see the conflict.
      const kinds = new Map<string, FeatureKind>();
      let refused = false;
      for (const row of form.kindLabelMap) {
        const label = row.label.trim();
        if (label === "") continue;
        const earlier = kinds.get(label.toLowerCase());
        if (earlier === undefined) kinds.set(label.toLowerCase(), row.kind);
        else if (earlier !== row.kind) {
          errors[`kindLabelMap.${row.id}`] = { kind: "labelTwice", label };
          refused = true;
        }
      }
      // fromEntries defines own properties, so a "__proto__" label stays a label.
      if (!refused) {
        edit.kindLabelMap = Object.fromEntries(form.kindLabelMap.map((r) => [r.label, r.kind]));
      }
    }
  }
  return { edit, changedKeys, errors };
}

/**
 * Follows a reload into the fields the user left alone; changed fields keep their opening value,
 * so "changed since you opened this" can still tell.
 */
export function rebaseForm(
  opened: AppValues,
  form: AppForm,
  live: Tracker.AppSettings,
): { opened: AppValues; form: AppForm } {
  const fresh = snapshotSettings(live);
  const freshForm = formFromSettings(fresh);
  const nextOpened = { ...opened } as Record<AppKey, unknown>;
  const nextForm = { ...form } as Record<AppKey, unknown>;
  for (const key of APP_KEYS) {
    if (!isFieldChanged(key, opened, form) && !sameSetting(key, opened, fresh)) {
      nextOpened[key] = fresh[key];
      nextForm[key] = freshForm[key];
    }
  }
  return { opened: nextOpened as AppValues, form: nextForm as unknown as AppForm };
}

/** The keys a save would send that a reload also changed since the card opened. */
export function changedSinceOpened(
  opened: AppValues,
  live: Tracker.AppSettings,
  changedKeys: readonly AppKey[],
): AppKey[] {
  const fresh = snapshotSettings(live);
  return changedKeys.filter((key) => !sameSetting(key, opened, fresh));
}

const rowAt = (rows: ReadonlyArray<{ id: string }>, index: string | undefined): string | null =>
  index === undefined || !/^\d+$/u.test(index) ? null : (rows[Number(index)]?.id ?? null);

/**
 * The control a core validation error names, as the form sent it: `branchExclusions.2`,
 * `kindLabelMap.<label>`, `kindBranchPrefixes.bug.0` or a plain setting; null otherwise.
 */
export function controlKeyOf(error: Tracker.TrackerError, form: AppForm): string | null {
  if (error.kind !== "validation" || error.field === undefined) return null;
  const [head = "", ...rest] = error.field.split(".");
  if (!(APP_KEYS as readonly string[]).includes(head)) return null;
  switch (head) {
    case "branchExclusions": {
      const id = rowAt(form.branchExclusions, rest[0]);
      return id === null ? head : `${head}.${id}`;
    }
    case "kindLabelMap": {
      // Labels can hold dots, so the whole rest is the label.
      const label = rest.join(".");
      const row = form.kindLabelMap.find((each) => each.label === label);
      return row === undefined ? head : `${head}.${row.id}`;
    }
    case "kindBranchPrefixes": {
      const kind = rest[0];
      if (kind === undefined || !(KINDS as readonly string[]).includes(kind)) return head;
      const id = rowAt(form.kindBranchPrefixes[kind as FeatureKind], rest[1]);
      return id === null ? `${head}.${kind}` : `${head}.${kind}.${id}`;
    }
    default:
      return head;
  }
}

// ---------------------------------------------------------------------------------------------
// Approval overrides (PT lib/settings/approval-overrides-form.ts, P4)
// ---------------------------------------------------------------------------------------------

/** `inherit` follows the next level up: the repo the global mode, the kind the repo. */
export type OverrideChoice = Tracker.ApprovalMode | "inherit";

export interface ApprovalOverridesForm {
  byRepository: Record<string, OverrideChoice>;
  byKind: Record<string, OverrideChoice>;
}

/** Always the user's own click (spec 021): no agent plans them, so no override applies. */
export const USER_ONLY_ACTION_KINDS: readonly Tracker.UserOnlyActionKind[] = [
  "delete-branches",
  "restore-branch",
];

/** Kinds a user can set an approval override for; `test-noop` never runs outside tests. */
export const OVERRIDABLE_ACTION_KINDS: readonly Tracker.ActionKind[] = [
  "send-to-environment",
  "continue-conflict",
  "sync-copy",
  "merge-stack-next",
  "rebase-stack-child",
];

const choicesFor = (
  ids: readonly string[],
  modes: Readonly<Record<string, Tracker.ApprovalMode | undefined>>,
): Record<string, OverrideChoice> =>
  Object.fromEntries(
    ids.map((id) => [id, Object.hasOwn(modes, id) ? (modes[id] ?? "inherit") : "inherit"]),
  );

export const formFromOverrides = (
  overrides: Tracker.ApprovalOverrides,
  repositoryIds: readonly string[],
  kinds: readonly string[],
): ApprovalOverridesForm => ({
  byRepository: choicesFor(repositoryIds, overrides.byRepository),
  byKind: choicesFor(kinds, overrides.byKind),
});

/** The kinds a user can set: the known ones and any already set, each once, never a user-only one. */
export const overrideKinds = (
  overridable: readonly Tracker.ActionKind[],
  overrides: Tracker.ApprovalOverrides,
  userOnly: readonly Tracker.ActionKind[] = [],
): Tracker.ActionKind[] =>
  [...new Set([...overridable, ...(Object.keys(overrides.byKind) as Tracker.ActionKind[])])].filter(
    (kind) => !userOnly.includes(kind),
  );

const changedChoices = (
  opened: Readonly<Record<string, Tracker.ApprovalMode | undefined>>,
  form: Readonly<Record<string, OverrideChoice>>,
): Record<string, Tracker.ApprovalMode | null> => {
  const changes: Record<string, Tracker.ApprovalMode | null> = {};
  for (const [id, choice] of Object.entries(form)) {
    const before = (Object.hasOwn(opened, id) ? opened[id] : undefined) ?? "inherit";
    if (choice !== before) changes[id] = choice === "inherit" ? null : choice;
  }
  return changes;
};

/** Only what changed since the card opened, `null` clearing; null when nothing did. */
export const overridesUpdate = (
  opened: Tracker.ApprovalOverrides,
  form: ApprovalOverridesForm,
): Tracker.ApprovalOverridesUpdate | null => {
  const byRepository = changedChoices(opened.byRepository, form.byRepository);
  const byKind = changedChoices(opened.byKind, form.byKind);
  const update: Tracker.ApprovalOverridesUpdate = {};
  if (Object.keys(byRepository).length > 0) update.byRepository = byRepository;
  if (Object.keys(byKind).length > 0) {
    update.byKind = byKind as Tracker.ApprovalOverridesUpdate["byKind"];
  }
  return Object.keys(update).length === 0 ? null : update;
};

// ---------------------------------------------------------------------------------------------
// Profiles (PT profile-form.ts)
// ---------------------------------------------------------------------------------------------

export interface ProfileForm {
  label: string;
  githubLogin: string;
  tokenSource: Tracker.AccountProfile["tokenSource"];
  sshHost: string;
  commitName: string;
  commitEmail: string;
  myIdentities: ListRow[];
}

const PROFILE_TEXT_KEYS = [
  "label",
  "githubLogin",
  "tokenSource",
  "sshHost",
  "commitName",
  "commitEmail",
] as const;

/** A blank add form; most profiles use plain github.com. */
export const emptyProfileForm = (): ProfileForm => ({
  label: "",
  githubLogin: "",
  tokenSource: "gh",
  sshHost: "github.com",
  commitName: "",
  commitEmail: "",
  myIdentities: [],
});

export const profileFormFrom = (profile: Tracker.AccountProfile): ProfileForm => ({
  label: profile.label,
  githubLogin: profile.githubLogin,
  tokenSource: profile.tokenSource,
  sshHost: profile.sshHost,
  commitName: profile.commitName,
  commitEmail: profile.commitEmail,
  myIdentities: profile.myIdentities.map((identity) => listRow(identity)),
});

// A row added and left blank is dropped rather than sent for core to refuse.
const filledRows = (rows: readonly ListRow[]): ListRow[] =>
  rows.filter((row) => row.value.trim() !== "");

export const profileInputOf = (form: ProfileForm): Tracker.AccountProfileInput => ({
  label: form.label,
  githubLogin: form.githubLogin,
  tokenSource: form.tokenSource,
  sshHost: form.sshHost,
  commitName: form.commitName,
  commitEmail: form.commitEmail,
  myIdentities: filledRows(form.myIdentities).map((row) => row.value),
});

/** Only the fields that differ from the profile the form opened on. */
export function profileChanges(
  opened: Tracker.AccountProfile,
  form: ProfileForm,
): Tracker.AccountProfileUpdate {
  const changes: Tracker.AccountProfileUpdate = {};
  for (const key of PROFILE_TEXT_KEYS) {
    if (form[key] !== opened[key]) Object.assign(changes, { [key]: form[key] });
  }
  const identities = profileInputOf(form).myIdentities;
  const same =
    identities.length === opened.myIdentities.length &&
    identities.every((value, i) => value.trim() === opened.myIdentities[i]);
  if (!same) changes.myIdentities = identities;
  return changes;
}

/** A conflict is about the label (a profile's only unique field); `myIdentities.N` → that row. */
export function profileControlKeyOf(error: Tracker.TrackerError, form: ProfileForm): string | null {
  if (error.kind === "conflict") return "label";
  if (error.kind !== "validation" || error.field === undefined) return null;
  const [head = "", index] = error.field.split(".");
  if (head === "myIdentities") {
    const row =
      index !== undefined && /^\d+$/u.test(index)
        ? filledRows(form.myIdentities)[Number(index)]
        : undefined;
    return row === undefined ? head : `${head}.${row.id}`;
  }
  return (PROFILE_TEXT_KEYS as readonly string[]).includes(head) ? head : null;
}

export const repositoriesUsing = (
  profileId: string,
  repositories: readonly Tracker.Repository[],
): string[] => repositories.filter((r) => r.accountProfileId === profileId).map((r) => r.label);

// ---------------------------------------------------------------------------------------------
// Repositories (PT repository-form.ts)
// ---------------------------------------------------------------------------------------------

/** One environment's branch in a repo; `inRepo` false is "not in this repo". */
export interface BranchRow {
  environment: string;
  inRepo: boolean;
  branch: string;
}

export interface RepositoryForm {
  owner: string;
  name: string;
  label: string;
  accountProfileId: string;
  order: string;
  remoteUrl: string;
  /** The add form only; an edit saves the mapping on its own. */
  branches: BranchRow[];
}

export const branchKey = (environment: string): string => `branch.${environment}`;

/** Every environment to the branch of the same name, as core does by default. */
export const defaultBranchRows = (environments: readonly Tracker.Environment[]): BranchRow[] =>
  environments.map((e) => ({ environment: e.name, inRepo: true, branch: e.name }));

export const branchRowsFrom = (
  repository: Tracker.Repository,
  environments: readonly Tracker.Environment[],
): BranchRow[] =>
  environments.map((environment) => {
    const mapped = repository.environments.find((e) => e.environment === environment.name);
    return mapped === undefined
      ? { environment: environment.name, inRepo: false, branch: "" }
      : { environment: environment.name, inRepo: true, branch: mapped.branch };
  });

/** Rows marked "not in this repo" are left out, which is how core reads them. */
export const mappingOf = (rows: readonly BranchRow[]): Tracker.RepoEnvironmentBranch[] =>
  rows
    .filter((row) => row.inRepo)
    .map((row) => ({ environment: row.environment, branch: row.branch.trim() }));

const branchIn = (
  mapping: readonly Tracker.RepoEnvironmentBranch[],
  environment: string,
): string | null => mapping.find((e) => e.environment === environment)?.branch ?? null;

/**
 * A three-way merge over a freshly read repo, in the fresh environment order: a row the user
 * changed since the form opened wins; every other environment keeps its fresh branch.
 */
export function mergedMapping(
  rows: readonly BranchRow[],
  opened: readonly Tracker.RepoEnvironmentBranch[],
  fresh: Tracker.Repository,
  freshEnvironments: readonly Tracker.Environment[],
): Tracker.RepoEnvironmentBranch[] {
  const shown = new Map(rows.map((row) => [row.environment, row]));
  return freshEnvironments.flatMap((environment): Tracker.RepoEnvironmentBranch[] => {
    const { name } = environment;
    const row = shown.get(name);
    const typed = row === undefined ? undefined : row.inRepo ? row.branch.trim() : null;
    const branch =
      typed !== undefined && typed !== branchIn(opened, name)
        ? typed
        : branchIn(fresh.environments, name);
    return branch === null ? [] : [{ environment: name, branch }];
  });
}

export const sameMapping = (
  left: readonly Tracker.RepoEnvironmentBranch[],
  right: readonly Tracker.RepoEnvironmentBranch[],
): boolean =>
  left.length === right.length &&
  left.every((e, i) => e.environment === right[i]?.environment && e.branch === right[i]?.branch);

export const emptyRepositoryForm = (
  profiles: readonly Tracker.AccountProfile[],
  environments: readonly Tracker.Environment[],
): RepositoryForm => ({
  owner: "",
  name: "",
  label: "",
  accountProfileId: profiles[0]?.id ?? "",
  order: "",
  remoteUrl: "",
  branches: defaultBranchRows(environments),
});

export const repositoryFormFrom = (repository: Tracker.Repository): RepositoryForm => ({
  owner: repository.owner,
  name: repository.name,
  label: repository.label,
  accountProfileId: repository.accountProfileId,
  order: repository.order === undefined ? "" : String(repository.order),
  remoteUrl: repository.remoteUrl ?? "",
  branches: [],
});

type OrderRead = { value: number | undefined } | { orderError: true };
const readOrder = (text: string): OrderRead => {
  if (text.trim() === "") return { value: undefined };
  const value = parseNumber(text);
  return value !== null && Number.isInteger(value) ? { value } : { orderError: true };
};

export type FormRead<Value> = { value: Value } | { orderError: true };

export function repositoryInputOf(form: RepositoryForm): FormRead<Tracker.RepositoryInput> {
  const order = readOrder(form.order);
  if ("orderError" in order) return order;
  const remoteUrl = form.remoteUrl.trim();
  return {
    value: {
      owner: form.owner.trim(),
      name: form.name.trim(),
      label: form.label,
      accountProfileId: form.accountProfileId,
      ...(remoteUrl === "" ? {} : { remoteUrl }),
      ...(order.value === undefined ? {} : { order: order.value }),
      environments: mappingOf(form.branches),
    },
  };
}

/** Only what differs from the repo the form opened on; an emptied remote URL or order clears it. */
export function repositoryChanges(
  opened: Tracker.Repository,
  form: RepositoryForm,
): FormRead<Tracker.RepositoryUpdate> {
  const order = readOrder(form.order);
  if ("orderError" in order) return order;
  const changes: Tracker.RepositoryUpdate = {};
  const owner = form.owner.trim();
  const name = form.name.trim();
  const label = form.label.trim();
  const remoteUrl = form.remoteUrl.trim();
  if (owner !== opened.owner) changes.owner = owner;
  if (name !== opened.name) changes.name = name;
  if (label !== opened.label) changes.label = label;
  if (form.accountProfileId !== opened.accountProfileId) {
    changes.accountProfileId = form.accountProfileId;
  }
  if (remoteUrl !== (opened.remoteUrl ?? ""))
    changes.remoteUrl = remoteUrl === "" ? null : remoteUrl;
  if (order.value !== opened.order) changes.order = order.value ?? null;
  return { value: changes };
}

/** Core's rule: a new owner or name, ignoring case, is a different repo. */
export const renamesRepository = (
  opened: Tracker.Repository,
  changes: Tracker.RepositoryUpdate,
): boolean =>
  (changes.owner ?? opened.owner).toLowerCase() !== opened.owner.toLowerCase() ||
  (changes.name ?? opened.name).toLowerCase() !== opened.name.toLowerCase();

const sameText = (left: string, right: string): boolean =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

/** Which control a clash is about, found in the loaded repos: owner/name first, then label. */
export function conflictControlKey(
  sent: Pick<RepositoryForm, "owner" | "name" | "label">,
  repositories: readonly Tracker.Repository[],
  exceptId: string | null,
): string | null {
  const others = repositories.filter(({ id }) => id !== exceptId);
  if (others.some((o) => sameText(o.owner, sent.owner) && sameText(o.name, sent.name))) {
    return "owner";
  }
  return others.some((o) => sameText(o.label, sent.label)) ? "label" : null;
}

const REPOSITORY_FIELD_KEYS = ["owner", "name", "label", "accountProfileId", "remoteUrl", "order"];

/** The control a core error belongs to; `environments.N…` is the Nth entry of the sent mapping. */
export function repositoryControlKeyOf(
  error: Tracker.TrackerError,
  sentMapping: readonly Tracker.RepoEnvironmentBranch[],
  conflictKey: string | null = null,
): string | null {
  if (error.kind === "conflict") return conflictKey;
  if (error.kind === "not-found" && error.entity === "account profile") return "accountProfileId";
  if (error.kind !== "validation" || error.field === undefined) return null;
  const [head = "", index] = error.field.split(".");
  if (head === "environments") {
    const entry =
      index !== undefined && /^\d+$/u.test(index) ? sentMapping[Number(index)] : undefined;
    return entry === undefined ? null : branchKey(entry.environment);
  }
  return REPOSITORY_FIELD_KEYS.includes(head) ? head : null;
}

export const CHECK_PARTS: ReadonlyArray<keyof Tracker.AccessCheckParts> = ["api", "ssh", "remote"];

/** The URL core fetches from: the repo's own remote, else the one built from its profile. */
export const effectiveRemoteUrl = (
  repository: Pick<Tracker.Repository, "owner" | "name" | "remoteUrl">,
  profile: Tracker.AccountProfile | undefined,
): string | null =>
  repository.remoteUrl ?? defaultRemoteUrl(profile, repository.owner, repository.name);

export const defaultRemoteUrl = (
  profile: Tracker.AccountProfile | undefined,
  owner: string,
  name: string,
): string | null =>
  profile === undefined || owner.trim() === "" || name.trim() === ""
    ? null
    : `git@${profile.sshHost}:${owner.trim()}/${name.trim()}.git`;

/** A Jarvis project's origin as an add suggestion; collab:projects gives `host/owner/name`. */
export interface ProjectSuggestion {
  project: string;
  owner: string;
  name: string;
  /** Set when the origin's host is a profile's SSH alias (`git@github-work:…`): that profile. */
  profileId?: string;
}

/**
 * github.com origins, and origins whose host is a profile's SSH alias (the tracker follows
 * GitHub; an alias stands for github.com in ~/.ssh/config), minus repos already tracked (any
 * case). The key is lowercase (project-key.ts), so owner and name come back lowercase; GitHub and
 * core both read them case-insensitively.
 */
export function projectSuggestions(
  projects: ReadonlyArray<{ name: string; key?: string }>,
  repositories: readonly Tracker.Repository[],
  profiles: readonly Tracker.AccountProfile[] = [],
): ProjectSuggestion[] {
  return projects.flatMap((project): ProjectSuggestion[] => {
    const parts = project.key?.split("/") ?? [];
    if (parts.length !== 3) return [];
    const [host = "", owner = "", name = ""] = parts;
    const alias =
      host === "github.com" ? undefined : profiles.find((p) => sameText(p.sshHost, host));
    if (host !== "github.com" && alias === undefined) return [];
    const tracked = repositories.some((r) => sameText(r.owner, owner) && sameText(r.name, name));
    if (tracked) return [];
    return [
      alias === undefined
        ? { project: project.name, owner, name }
        : { project: project.name, owner, name, profileId: alias.id },
    ];
  });
}

// ---------------------------------------------------------------------------------------------
// Environments (PT environment-edit.ts)
// ---------------------------------------------------------------------------------------------

export const namesOf = (list: readonly Tracker.Environment[]): string[] =>
  list.map(({ name }) => name);

export const sameOrder = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((name, i) => name === right[i]);

export const sameMembers = (left: readonly string[], right: readonly string[]): boolean =>
  sameOrder([...left].sort(), [...right].sort());

/** `names` with the one at `index` swapped with its neighbour `step` away; unchanged at an end. */
export function moveName(names: readonly string[], index: number, step: -1 | 1): string[] {
  const moved = names[index];
  const neighbour = names[index + step];
  if (moved === undefined || neighbour === undefined) return [...names];
  const next = [...names];
  next[index] = neighbour;
  next[index + step] = moved;
  return next;
}

// The list position is the promotion order, so `order` is left for core to number.
const forWrite = ({ name, color }: Tracker.Environment): Tracker.Environment =>
  color === undefined ? { name } : { name, color };

export const listInOrder = (
  current: readonly Tracker.Environment[],
  names: readonly string[],
): Tracker.Environment[] =>
  names.flatMap((name) => {
    const found = current.find((e) => e.name === name);
    return found === undefined ? [] : [forWrite(found)];
  });

export const listWithAdded = (
  current: readonly Tracker.Environment[],
  name: string,
): Tracker.Environment[] => [...current.map(forWrite), { name }];

export const listWithout = (
  current: readonly Tracker.Environment[],
  name: string,
): Tracker.Environment[] => current.filter((e) => e.name !== name).map(forWrite);

export const addNameErrorOf = (error: Tracker.TrackerError, index: number): string | null =>
  error.kind === "validation" && error.field === `environments.${index}.name`
    ? error.message
    : null;

export const renameNameErrorOf = (error: Tracker.TrackerError): string | null =>
  error.kind === "conflict" || (error.kind === "validation" && error.field === "to")
    ? error.message
    : null;

export const mappingsTo = (
  name: string,
  repositories: readonly Tracker.Repository[],
): Array<{ repository: string; branch: string }> =>
  repositories.flatMap((repository) =>
    repository.environments
      .filter(({ environment }) => environment === name)
      .map(({ branch }) => ({ repository: repository.label, branch })),
  );

// ---------------------------------------------------------------------------------------------
// Workspaces (PT workspace-display.ts)
// ---------------------------------------------------------------------------------------------

/** The saved open workspace, else the default (the first); undefined before the list loads. */
export const resolveOpenWorkspace = (
  savedId: string | null | undefined,
  workspaces: readonly Tracker.Workspace[],
): Tracker.Workspace | undefined => workspaces.find(({ id }) => id === savedId) ?? workspaces[0];

export const isDefaultWorkspace = (id: string, workspaces: readonly Tracker.Workspace[]): boolean =>
  workspaces[0]?.id === id;

/** Why a workspace can't be deleted now, or null when it can. */
export function workspaceDeleteBlock(
  id: string,
  workspaces: readonly Tracker.Workspace[],
  contents: Tracker.WorkspaceContents | null,
): { kind: "default" } | { kind: "repositories"; count: number } | null {
  if (isDefaultWorkspace(id, workspaces)) return { kind: "default" };
  if (contents !== null && contents.repositories > 0) {
    return { kind: "repositories", count: contents.repositories };
  }
  return null;
}
