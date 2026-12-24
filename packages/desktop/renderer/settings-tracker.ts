// Settings → Tracker (PR Tracker port, Task 10; PT catalog §4.11-4.15): App settings, Profiles,
// Repositories, Environments and Workspaces as one Settings section with sub-headings. P4 adds the
// Agents card (agentWriteApproval) and the approval overrides card to App settings.
//
// Unlike the rest of Settings this never touches the jarvis.yaml draft: everything lives in the
// tracker's own store, and each card, form or button writes through its `tracker*` channel at
// once (design D7), the way PR Tracker's own Settings did. A failed write is data
// (TrackerResult), shown next to the control it names, or next to the button when it names none.
//
// Built once and kept: a part redraws only its own subtree, and every form keeps what was typed
// in its own state, so a reload pushed by a sync cycle (onTrackerChanged) never wipes a
// half-filled form. Text boxes update that state on "input" without redrawing; only discrete
// controls (select, checkbox, radio) and buttons redraw. A pushed reload redraws only the parts
// whose data changed, and holds back the part that has focus while a form there is open, until
// focus leaves it. Reopening Settings starts every form afresh (PT remounts each screen). No
// innerHTML: profile labels, repo names and core's messages are all text.
//
// Focus asked for after a slow call lands only if focus is nowhere or still where the action
// started (PT focusIfStillThere). Each part has one persistent live region; it is set when
// something is announced and is never rebuilt, so a redraw never repeats an announcement.
//
// The pasted token lives only in its password box, a node kept across redraws (never copied into
// a string) until Save token is pressed; the box is emptied before the call goes out, and a
// refusal quoting it is replaced (PT use-profile-token).
import type * as Tracker from "@jarvis/core/tracker";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { createModal } from "./collab-modal.js";
import {
  branchTable,
  linkableProjects,
  type ProjectRef,
  trackerOptions,
} from "./project-trackers.js";
import { renderTrackerOverview } from "./settings-tracker-overview.js";
import { renderBranchTable, renderTrackerPicker } from "./settings-tracker-picker.js";
import { openTrackerAiFill, type TrackerAiFillApi } from "./tracker-ai-fill.js";
import { onViewChange } from "./views.js";
import {
  type ApprovalOverridesForm,
  type AppForm,
  type AppKey,
  type AppValues,
  type BranchRow,
  CHECK_PARTS,
  type ClientErrors,
  type FeatureKind,
  type FormErrors,
  KINDS,
  type ListRow,
  type ProfileForm,
  type ProjectSuggestion,
  type RepositoryForm,
  addNameErrorOf,
  branchKey,
  branchRowsFrom,
  changedSinceOpened,
  conflictControlKey,
  controlKeyOf,
  defaultRemoteUrl,
  effectiveRemoteUrl,
  emptyProfileForm,
  emptyRepositoryForm,
  formFromOverrides,
  formFromSettings,
  isFieldChanged,
  labelRow,
  listInOrder,
  listRow,
  listWithAdded,
  listWithout,
  mappingsTo,
  mergedMapping,
  moveName,
  namesOf,
  OVERRIDABLE_ACTION_KINDS,
  overrideKinds,
  overridesUpdate,
  profileChanges,
  profileControlKeyOf,
  profileFormFrom,
  profileInputOf,
  projectSuggestions,
  rebaseForm,
  renameNameErrorOf,
  renamesRepository,
  repositoriesUsing,
  repositoryChanges,
  repositoryControlKeyOf,
  repositoryFormFrom,
  repositoryInputOf,
  resolveOpenWorkspace,
  sameMapping,
  sameMembers,
  sameOrder,
  settingsDiff,
  snapshotSettings,
  USER_ONLY_ACTION_KINDS,
  workspaceDeleteBlock,
} from "./settings-tracker-model.js";

export type TrackerSettingsApi = Pick<
  RendererApi,
  | "trackerGetSettings"
  | "trackerUpdateSettings"
  | "trackerGetApprovalOverrides"
  | "trackerUpdateApprovalOverrides"
  | "trackerListAccountProfiles"
  | "trackerAddAccountProfile"
  | "trackerUpdateAccountProfile"
  | "trackerRemoveAccountProfile"
  | "trackerListGhAccounts"
  | "trackerSetProfileToken"
  | "trackerClearProfileToken"
  | "trackerHasProfileToken"
  | "trackerCheckRepositoryAccess"
  | "trackerGetRepositoryAccessCheck"
  | "trackerDisableRepository"
  | "trackerListRepositories"
  | "trackerAddRepository"
  | "trackerUpdateRepository"
  | "trackerSetRepositoryEnvironments"
  | "trackerRemoveRepository"
  | "trackerGetAllSyncStatus"
  | "trackerListWorkspaces"
  | "trackerCreateWorkspace"
  | "trackerRenameWorkspace"
  | "trackerLinkWorkspaceProject"
  | "trackerGetWorkspaceContents"
  | "trackerDeleteWorkspace"
  | "trackerListEnvironments"
  | "trackerUpdateEnvironments"
  | "trackerRenameEnvironment"
  | "trackerGhStatus"
  | "onTrackerChanged"
> &
  // "Fill with AI" and "Re-check with AI" open the dialog on this same object.
  TrackerAiFillApi &
  // The add form's suggestions: Jarvis projects with their origin as `host/owner/name`. The
  // channel answers whether or not collaboration is on (compose.ts reads config.projects).
  Partial<Pick<RendererApi, "collabProjects">>;

/** What the Projects screen asks of this one: show a workspace, or start adding a profile. */
export type TrackerSettingsOpen =
  | { workspaceId: string }
  | { addProfileFor: string /* project name */ };

export type TrackerSettingsView = {
  /** Settings reopened: every form starts afresh (PT remount), then everything is re-read. */
  reload(): Promise<void>;
  /** Opens a workspace (re-read first), or the add-profile form with a note for the project. */
  open(request: TrackerSettingsOpen): Promise<void>;
};

type Language = "ar" | "en";
type Result<T> = Tracker.TrackerResult<T>;
type Part = "app" | "profiles" | "repositories" | "environments" | "workspaces";
type Loaded<T> = { value?: T; error?: string };
type Status = { text: string; error: boolean } | undefined;

const PARTS: readonly Part[] = ["workspaces", "environments", "repositories", "profiles", "app"];

// ----------------------------------------------------------------------------------------------
// DOM helpers
// ----------------------------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Logins, repo names, URLs and branch names read left to right inside an Arabic page. */
function ltr<T extends HTMLElement>(node: T): T {
  node.dir = "ltr";
  return node;
}

let uidCount = 0;
const uid = (prefix: string): string => {
  uidCount += 1;
  return `settings-tracker-${prefix}-${uidCount}`;
};

function makeButton(
  label: string,
  onClick: () => void,
  opts: { kind?: "primary" | "danger"; aria?: string; k?: string; submit?: boolean } = {},
): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = opts.submit === true ? "submit" : "button";
  b.className =
    opts.kind === undefined ? "settings-add" : `settings-add settings-add--${opts.kind}`;
  b.textContent = label;
  if (opts.aria !== undefined) b.setAttribute("aria-label", opts.aria);
  if (opts.k !== undefined) b.dataset["k"] = opts.k;
  if (opts.submit !== true) b.addEventListener("click", onClick);
  return b;
}

function statusLine(status: Status): HTMLElement {
  const line = el("p", "settings-tracker-status");
  line.setAttribute("role", "status");
  line.dataset["role"] = "status";
  if (status !== undefined) {
    line.textContent = status.text;
    if (status.error) line.classList.add("settings-tracker-status--error");
  }
  return line;
}

/** A definition list; a space between items so the text reads as words, not "Profilework". */
function defList(rows: ReadonlyArray<[string, string | Node, { ltr?: boolean; bad?: boolean }?]>) {
  const dl = el("dl", "settings-tracker-dl");
  for (const [term, value, opts] of rows) {
    const dd = el("dd");
    if (typeof value === "string") dd.textContent = value;
    else dd.append(value);
    if (opts?.ltr === true) ltr(dd);
    if (opts?.bad === true) dd.classList.add("settings-tracker-bad");
    dl.append(el("dt", undefined, term), " ", dd, " ");
  }
  return dl;
}

type FieldOpts = {
  k: string;
  label: string;
  value: string;
  onInput: (value: string) => void;
  hint?: string;
  unit?: string;
  error?: string;
  narrow?: boolean;
  inputMode?: string;
  ltr?: boolean;
  disabled?: boolean;
  placeholder?: string;
};

/** PT settings-field: label, box, unit, hint and error; hint and error via aria-describedby. */
function textField(opts: FieldOpts): HTMLElement {
  const row = el("div", "settings-tracker-field");
  const input = el("input", opts.narrow === true ? "settings-tracker-narrow" : undefined);
  input.type = "text";
  input.id = uid("f");
  input.autocomplete = "off";
  input.spellcheck = false;
  input.value = opts.value;
  input.dataset["k"] = opts.k;
  if (opts.inputMode !== undefined) input.inputMode = opts.inputMode;
  if (opts.placeholder !== undefined) input.placeholder = opts.placeholder;
  if (opts.ltr === true) ltr(input);
  if (opts.disabled === true) input.disabled = true;
  input.addEventListener("input", () => opts.onInput(input.value));
  const label = el("label", "settings-tracker-caption", opts.label);
  label.htmlFor = input.id;
  const box = el("div", "settings-tracker-box");
  box.append(input);
  if (opts.unit !== undefined) box.append(el("span", "settings-tracker-unit", opts.unit));
  row.append(label, box);
  describe(input, row, opts.hint, opts.error);
  return row;
}

function describe(control: HTMLElement, into: HTMLElement, hint?: string, error?: string): void {
  const ids: string[] = [];
  if (hint !== undefined) {
    const p = el("p", "settings-note", hint);
    p.id = uid("hint");
    ids.push(p.id);
    into.append(p);
  }
  if (error !== undefined) {
    const p = el("p", "settings-tracker-error", error);
    p.id = uid("err");
    ids.push(p.id);
    into.append(p);
    control.setAttribute("aria-invalid", "true");
  }
  if (ids.length > 0) control.setAttribute("aria-describedby", ids.join(" "));
}

/** PT settings-list: a fieldset of monospace rows with Remove, and Add <item>. */
function listField(opts: {
  k: string;
  legend: string;
  item: string;
  rows: ListRow[];
  errors: FormErrors;
  errorKey: string;
  hint?: string;
  empty: string;
  placeholder?: string;
  listError?: string;
  disabled: boolean;
  T: TrackerUi;
  onChange: () => void;
  focus: (k: string) => void;
}): HTMLElement {
  const set = el("fieldset", "settings-tracker-list");
  set.append(el("legend", "settings-tracker-legend", opts.legend));
  if (opts.hint !== undefined) set.append(el("p", "settings-note", opts.hint));
  if (opts.rows.length === 0) set.append(el("p", "settings-note", opts.empty));
  const ul = el("ul");
  opts.rows.forEach((row, index) => {
    const li = el("li", "settings-tracker-list-row");
    const input = ltr(el("input", "mono"));
    input.type = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.value = row.value;
    input.disabled = opts.disabled;
    input.dataset["k"] = `${opts.k}.${row.id}`;
    if (opts.placeholder !== undefined) input.placeholder = opts.placeholder;
    input.setAttribute("aria-label", opts.T.listItem(opts.legend, opts.item, index + 1));
    const remove = makeButton(
      "×",
      () => {
        const at = opts.rows.indexOf(row);
        if (at >= 0) opts.rows.splice(at, 1);
        opts.focus(`${opts.k}.add`);
        opts.onChange();
      },
      { aria: opts.T.removeItem(opts.item, row.value || String(index + 1)) },
    );
    remove.disabled = opts.disabled;
    input.addEventListener("input", () => {
      row.value = input.value;
      remove.setAttribute(
        "aria-label",
        opts.T.removeItem(opts.item, row.value || String(index + 1)),
      );
    });
    li.append(input, remove);
    const error = opts.errors[`${opts.errorKey}.${row.id}`] ?? opts.listError;
    describe(input, li, undefined, error);
    ul.append(li);
  });
  set.append(ul);
  const add = makeButton(
    opts.T.addItem(opts.item),
    () => {
      const row = listRow();
      opts.rows.push(row);
      opts.focus(`${opts.k}.${row.id}`);
      opts.onChange();
    },
    { k: `${opts.k}.add` },
  );
  add.disabled = opts.disabled;
  set.append(add);
  return set;
}

/** Whether CSS reads `value` as a colour (false where CSS.supports is missing). */
function isCssColor(value: string): boolean {
  return (
    typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("color", value)
  );
}

/** One place a TrackerResult failure (or a rejected IPC call) becomes text. */
async function call<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await run();
  } catch (error) {
    return {
      ok: false,
      error: { kind: "other", message: error instanceof Error ? error.message : String(error) },
    };
  }
}

type TrackerUi = ReturnType<typeof MESSAGES.trackerSettingsUi>;

// ----------------------------------------------------------------------------------------------
// The section
// ----------------------------------------------------------------------------------------------

type CardId = "sync" | "thresholds" | "branches" | "kinds" | "agents";
const CARDS: ReadonlyArray<{ id: CardId; keys: readonly AppKey[] }> = [
  { id: "sync", keys: ["syncIntervalMinutes", "firstSyncWindowDays"] },
  { id: "thresholds", keys: ["staleAfterDays", "doneAfterDays", "patchIdOverlapThreshold"] },
  { id: "branches", keys: ["branchExclusions", "copyBranchPattern"] },
  { id: "kinds", keys: ["kindLabelMap", "kindBranchPrefixes"] },
  // P4 (PT agents-card.vue): who approves an agent's write.
  { id: "agents", keys: ["agentWriteApproval"] },
];

/** The approval overrides card (PT use-approval-overrides): its own read and save. */
type OverridesCard = {
  opened: Tracker.ApprovalOverrides;
  form: ApprovalOverridesForm;
  status: Status;
  pending: boolean;
};

type CardState = {
  opened: AppValues;
  form: AppForm;
  errors: FormErrors;
  status: Status;
  pending: boolean;
  changedSince: AppKey[];
};

type TokenUi = { pending?: "save" | "clear"; error?: string };
type TokenStatus = { stored: boolean } | { error: string };
type CheckState = Tracker.RepositoryAccessCheck | null | { error: string };

type ProfileFormState = {
  mode: "add" | "edit";
  id?: string;
  opened?: Tracker.AccountProfile;
  form: ProfileForm;
  errors: FormErrors;
  status: Status;
  pending: boolean;
  gh: { asking: boolean; accounts?: Tracker.GhAccount[]; message?: Status };
};

type RepoForm =
  | {
      kind: "add" | "edit";
      id?: string;
      opened?: Tracker.Repository;
      form: RepositoryForm;
      errors: FormErrors;
      status: Status;
      pending: boolean;
    }
  | {
      kind: "envs";
      id: string;
      rows: BranchRow[];
      opened: Tracker.RepoEnvironmentBranch[];
      errors: FormErrors;
      status: Status;
      pending: boolean;
    };

type RepoWrite = {
  kind: "add" | "edit" | "environments" | "check" | "disable" | "remove";
  id?: string;
};

export function renderTrackerSettings(
  host: HTMLElement,
  api: TrackerSettingsApi,
  options: { language?: Language } = {},
): TrackerSettingsView {
  const language = options.language ?? PRIMARY_LANGUAGE;
  const T = MESSAGES.trackerSettingsUi(language);
  const dateTime = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  const formatDateTime = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : dateTime.format(date);
  };

  // --- data -----------------------------------------------------------------------------------
  const data = {
    settings: {} as Loaded<Tracker.AppSettings>,
    overrides: {} as Loaded<Tracker.ApprovalOverrides>,
    workspaces: {} as Loaded<Tracker.Workspace[]>,
    profiles: {} as Loaded<Tracker.AccountProfile[]>,
    repositories: {} as Loaded<Tracker.Repository[]>,
    environments: {} as Loaded<Tracker.Environment[]>,
    sync: [] as Tracker.RepositorySyncOverview[],
    tokens: new Map<string, TokenStatus>(),
    checks: new Map<string, CheckState>(),
    /** undefined = never loaded (or no channel): a linked tracker then keeps its stored name. */
    projects: undefined as ProjectRef[] | undefined,
    /** The GitHub CLI: found (with its path), missing, or the check itself failed. */
    gh: undefined as { installed: boolean; path?: string } | { error: string } | undefined,
  };
  const openWorkspace = (): Tracker.Workspace | undefined =>
    resolveOpenWorkspace(data.settings.value?.openWorkspaceId, data.workspaces.value ?? []);
  const workspaceArg = (): [] | [string] => {
    const id = openWorkspace()?.id;
    return id === undefined ? [] : [id];
  };
  const openRepositories = (): Tracker.Repository[] => {
    const all = data.repositories.value ?? [];
    const open = openWorkspace();
    return open === undefined ? all : all.filter((r) => r.workspaceId === open.id);
  };

  // --- ui state -------------------------------------------------------------------------------
  const cards = new Map<CardId, CardState>();
  let overridesCard: OverridesCard | undefined;
  const profilesUi = {
    form: undefined as ProfileFormState | undefined,
    pendingWrites: 0,
    removing: undefined as string | undefined,
    refusals: new Map<string, string>(),
    tokens: new Map<string, TokenUi>(),
    /** Shown above the add form while it is open (a project that needs a profile first). */
    note: undefined as string | undefined,
  };
  /**
   * Each pasted-token profile's password box, kept across redraws so what is typed stays in the
   * box itself (no string copy). Emptied and dropped on Save, on reopen, when the profile goes or
   * stops using a pasted token.
   */
  const tokenInputs = new Map<string, HTMLInputElement>();
  const dropTokenInput = (id: string): void => {
    const input = tokenInputs.get(id);
    if (input !== undefined) input.value = "";
    tokenInputs.delete(id);
  };
  const repoUi = {
    form: undefined as RepoForm | undefined,
    write: undefined as RepoWrite | undefined,
    notices: new Map<string, { tone: "error" | "info"; text: string }>(),
    outdated: new Set<string>(),
  };
  const envUi = {
    draft: undefined as string[] | undefined,
    add: undefined as
      | { name: string; error?: string; status: Status; pending: boolean }
      | undefined,
    renaming: undefined as
      | { name: string; value: string; error?: string; status: Status; pending: boolean }
      | undefined,
    pending: undefined as "order" | "remove" | undefined,
    removing: undefined as string | undefined,
    rowErrors: new Map<string, string>(),
    message: "",
    orderStatus: undefined as Status,
  };
  const wsUi = {
    renaming: undefined as { id: string; name: string; value: string } | undefined,
    create: "",
    linking: false,
    error: "",
    pending: false,
    /** The ⋯ menu is open. */
    menuOpen: false,
    /** "Set up by hand" opened the create form. */
    creating: false,
    /** "Set up by hand" was pressed on the empty page: show the tabs without any repository. */
    handSetup: false,
  };
  type Tab = "overview" | "environments" | "repositories" | "accounts" | "rules";
  const TABS: ReadonlyArray<{ id: Tab; part: Part | undefined }> = [
    { id: "overview", part: undefined },
    { id: "environments", part: "environments" },
    { id: "repositories", part: "repositories" },
    { id: "accounts", part: "profiles" },
    { id: "rules", part: "app" },
  ];
  let activeTab: Tab = "overview";

  /** Whether a part has a form open (or typing in a box) that a redraw could disturb. */
  function hasOpenForm(name: Part): boolean {
    switch (name) {
      case "app":
        return (
          CARDS.some(({ id, keys }) => {
            const card = cards.get(id);
            return (
              card !== undefined &&
              settingsDiff(card.opened, card.form, keys).changedKeys.length > 0
            );
          }) ||
          (overridesCard !== undefined &&
            overridesUpdate(overridesCard.opened, overridesCard.form) !== null)
        );
      case "profiles":
        return (
          profilesUi.form !== undefined || [...tokenInputs.values()].some((i) => i.value !== "")
        );
      case "repositories":
        return repoUi.form !== undefined;
      case "environments":
        return envUi.add !== undefined || envUi.renaming !== undefined;
      case "workspaces":
        return wsUi.renaming !== undefined || wsUi.create !== "" || wsUi.linking;
    }
  }

  /** PT remount: Settings reopened, so every form, message and typed token starts afresh. */
  function resetUi(): void {
    for (const [id, card] of cards) if (!card.pending) cards.delete(id);
    if (overridesCard?.pending !== true) overridesCard = undefined;
    if (profilesUi.form?.pending !== true) profilesUi.form = undefined;
    profilesUi.refusals.clear();
    profilesUi.note = undefined;
    for (const [id, ui] of profilesUi.tokens)
      if (ui.pending === undefined) profilesUi.tokens.delete(id);
    for (const id of [...tokenInputs.keys()]) dropTokenInput(id);
    if (repoUi.form?.pending !== true) repoUi.form = undefined;
    repoUi.notices.clear();
    envUi.draft = undefined;
    if (envUi.add?.pending !== true) envUi.add = undefined;
    if (envUi.renaming?.pending !== true) envUi.renaming = undefined;
    envUi.rowErrors.clear();
    envUi.message = "";
    envUi.orderStatus = undefined;
    wsUi.renaming = undefined;
    wsUi.create = "";
    wsUi.linking = false;
    wsUi.error = "";
    wsUi.menuOpen = false;
    wsUi.creating = false;
    for (const region of announcers.values()) region.textContent = "";
    focusRequest = undefined;
  }

  /** After a load: a form whose repo, profile, environment or workspace went is dropped. */
  function dropStaleForms(): void {
    const profiles = data.profiles.value;
    if (profiles !== undefined) {
      const form = profilesUi.form;
      if (form?.mode === "edit" && !profiles.some((p) => p.id === form.id)) {
        profilesUi.form = undefined;
        stale.add("profiles");
      }
      for (const id of [...tokenInputs.keys()]) {
        if (!profiles.some((p) => p.id === id && p.tokenSource === "keychain")) {
          dropTokenInput(id);
          stale.add("profiles");
        }
      }
    }
    const repoForm = repoUi.form;
    if (
      data.repositories.value !== undefined &&
      repoForm !== undefined &&
      repoForm.kind !== "add" &&
      !openRepositories().some((r) => r.id === repoForm.id)
    ) {
      repoUi.form = undefined;
      stale.add("repositories");
    }
    const listed = data.environments.value;
    const renaming = envUi.renaming;
    if (listed !== undefined && renaming !== undefined && !renaming.pending) {
      if (!listed.some((e) => e.name === renaming.name)) {
        envUi.renaming = undefined;
        envUi.message = T.environmentGone(renaming.name);
        stale.add("environments");
      }
    }
    const wsRenaming = wsUi.renaming;
    const workspaces = data.workspaces.value;
    if (wsUi.linking && workspaces !== undefined) {
      const open = openWorkspace();
      if (open === undefined || open.projectKey !== undefined) {
        wsUi.linking = false;
        stale.add("workspaces");
      }
    }
    if (wsRenaming !== undefined && workspaces !== undefined) {
      if (!workspaces.some((w) => w.id === wsRenaming.id)) {
        wsUi.renaming = undefined;
        stale.add("workspaces");
      }
    }
  }

  // --- skeleton -------------------------------------------------------------------------------
  const containers = new Map<Part, HTMLElement>();
  const wraps = new Map<Part, HTMLElement>();
  const headings = new Map<Part, HTMLElement>();
  /** One live region per part, never rebuilt: set only when something is announced. */
  const announcers = new Map<Part, HTMLElement>();
  /** Parts a pushed reload held back (focus in an open form); drawn once focus leaves. */
  const stale = new Set<Part>();
  PARTS.forEach((name) => {
    const wrap = el("div", "settings-tracker-part");
    wrap.dataset["trackerPart"] = name;
    // The tab (or the header) names each part, so its heading is for screen readers and focus.
    const heading = el("h3", "settings-tracker-h sr-only", T.partTitle(name));
    heading.tabIndex = -1;
    const region = el("p", "sr-only");
    region.setAttribute("role", "status");
    region.dataset["role"] = "announcement";
    const body = el("div", "settings-tracker-body");
    containers.set(name, body);
    wraps.set(name, wrap);
    headings.set(name, heading);
    announcers.set(name, region);
    wrap.append(heading, region, body);
    wrap.addEventListener("focusout", () => {
      // After the move, so document.activeElement is where focus went.
      queueMicrotask(() => {
        if (stale.has(name) && !holdsOpenForm(name)) render(name);
      });
    });
  });
  const announce = (name: Part, text: string): void => {
    const region = announcers.get(name);
    if (region !== undefined) region.textContent = text;
  };
  const holdsOpenForm = (name: Part): boolean =>
    wraps.get(name)?.contains(document.activeElement) === true && hasOpenForm(name);

  // One confirm dialog for every removal (collab-modal: Esc, the Tab trap, focus back). When its
  // opener was redrawn away, focus goes back to the same control by key, or the part's heading.
  const scrim = el("div", "settings-tracker-scrim");
  scrim.hidden = true;
  const box = el("div", "settings-tracker-dialog");
  const boxTitle = el("h4", "settings-tracker-dialog-title");
  boxTitle.id = uid("dialog");
  box.setAttribute("aria-labelledby", boxTitle.id);
  const boxBody = el("div", "settings-tracker-dialog-body");
  const boxActions = el("div", "settings-tracker-actions");
  scrim.append(box);
  box.append(boxTitle, boxBody, boxActions);
  let answer: ((yes: boolean) => void) | undefined;
  let dialogReturn: { part: Part; key?: string } | undefined;
  const modal = createModal({
    host: scrim,
    dialog: box,
    hostKey: "settings-tracker-confirm",
    onClose: () => {
      const pending = answer;
      answer = undefined;
      pending?.(false);
    },
    fallbackFocus: () => {
      const back = dialogReturn;
      if (back === undefined) return null;
      const key = back.key;
      const same =
        key === undefined
          ? null
          : (wraps.get(back.part)?.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`) ??
            null);
      if (same !== null && same.closest(".tkr-menu[hidden]") === null) return same;
      // A ⋯ menu item closed with its menu: focus goes back to the menu's button.
      const menuButton =
        back.part === "workspaces"
          ? (wraps.get("workspaces")?.querySelector<HTMLElement>('[data-k="ws:menu"]') ?? null)
          : null;
      return menuButton ?? headings.get(back.part) ?? null;
    },
  });
  // Leaving Settings with the dialog open closes it (an answer of no), which also releases its
  // hold on the hosted view; otherwise the workspace page would stay hidden behind nothing.
  onViewChange((view) => {
    if (view !== "settings" && modal.isOpen()) modal.hide();
  });
  const confirmDialog = (opts: {
    part: Part;
    title: string;
    body: string[];
    confirm: string;
    destructive?: boolean;
  }): Promise<boolean> => {
    const active = document.activeElement;
    const key = active instanceof HTMLElement ? active.dataset["k"] : undefined;
    dialogReturn = key === undefined ? { part: opts.part } : { part: opts.part, key };
    boxTitle.textContent = opts.title;
    boxBody.replaceChildren(...opts.body.map((line) => el("p", undefined, line)));
    const yes = makeButton(
      opts.confirm,
      () => {
        const pending = answer;
        answer = undefined;
        modal.hide();
        pending?.(true);
      },
      opts.destructive === true ? { kind: "danger" } : { kind: "primary" },
    );
    const no = makeButton(T.cancel, () => modal.hide());
    boxActions.replaceChildren(no, yes);
    return new Promise((resolve) => {
      answer = resolve;
      modal.show(yes);
    });
  };

  // --- page chrome: header, empty state, tabs ---------------------------------------------------
  // Header: the tracker picker with its ⋯ menu (the "workspaces" part), then the two ways to make
  // a tracker. Below: the empty state, or the tab bar over one panel per tab.
  const partWrap = (name: Part): HTMLElement => {
    const found = wraps.get(name);
    if (found === undefined) throw new Error(`no part ${name}`);
    return found;
  };
  const byHand = makeButton(T.setUpByHand, () => setUpByHand(), { k: "tkr:by-hand" });
  const fillAi = makeButton(T.fillWithAi, () => openFill(), { kind: "primary", k: "tkr:fill-ai" });
  fillAi.classList.add("tkr-btn-ai");
  const headerActions = el("div", "tkr-header-actions");
  headerActions.append(byHand, fillAi);
  const header = el("div", "tkr-header");
  header.append(partWrap("workspaces"), headerActions);

  const emptyBox = el("div", "tkr-empty");
  emptyBox.dataset["testid"] = "tracker-empty";
  const emptyIcon = el("div", "tkr-empty-icon", "🗂️");
  emptyIcon.setAttribute("aria-hidden", "true");
  const emptyActions = el("div", "settings-tracker-actions");
  emptyActions.append(
    makeButton(T.fillWithAi, () => openFill(), { kind: "primary", k: "tkr:empty-fill-ai" }),
    makeButton(T.setUpByHand, () => setUpByHand(), { k: "tkr:empty-by-hand" }),
    makeButton(T.emptyAddAccount, () => openAccounts(), { k: "tkr:empty-accounts" }),
  );
  emptyBox.append(
    emptyIcon,
    el("h4", "tkr-empty-title", T.emptyTitle),
    el("p", "settings-note", T.emptyBody),
    emptyActions,
    el("p", "settings-note", T.emptyNote),
  );

  const tabPrefix = uid("tkr");
  const tabList = el("div", "tkr-tabs");
  tabList.setAttribute("role", "tablist");
  tabList.setAttribute("aria-label", T.tabsLabel);
  const tabButtons = new Map<Tab, HTMLButtonElement>();
  const tabCounts = new Map<Tab, HTMLElement>();
  const panels = new Map<Tab, HTMLElement>();
  const overviewHost = el("div", "tkr-overview");
  const tabLabel = (id: Tab): string =>
    id === "overview"
      ? T.tabOverview
      : id === "environments"
        ? T.tabEnvironments
        : id === "repositories"
          ? T.tabRepositories
          : id === "accounts"
            ? T.tabAccounts
            : T.tabRules;
  for (const { id, part } of TABS) {
    const tab = el("button", "tkr-tab");
    tab.type = "button";
    tab.id = `${tabPrefix}-tab-${id}`;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", `${tabPrefix}-panel-${id}`);
    if (part !== undefined) tab.dataset["tabPart"] = part;
    tab.dataset["k"] = `tkr:tab:${id}`;
    const count = el("span", "tkr-tab-count");
    tabCounts.set(id, count);
    tab.append(el("span", undefined, tabLabel(id)), count);
    tab.addEventListener("click", () => selectTab(id));
    tab.addEventListener("keydown", (event) => {
      const at = TABS.findIndex((t) => t.id === activeTab);
      // The tab strip follows the reading direction: ArrowRight is "next" in English, and
      // "previous" in Arabic, where the first tab sits at the right.
      const rtl = language === "ar";
      let to = -1;
      if (event.key === "ArrowRight") to = at + (rtl ? -1 : 1);
      else if (event.key === "ArrowLeft") to = at + (rtl ? 1 : -1);
      else if (event.key === "Home") to = 0;
      else if (event.key === "End") to = TABS.length - 1;
      else return;
      event.preventDefault();
      const next = TABS[(to + TABS.length) % TABS.length];
      if (next !== undefined) selectTab(next.id, true);
    });
    tabButtons.set(id, tab);
    tabList.append(tab);
    const panel = el("div", "settings-tracker-panel");
    panel.id = `${tabPrefix}-panel-${id}`;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tab.id);
    panel.dataset["panel"] = id;
    panel.append(part === undefined ? overviewHost : partWrap(part));
    if (id === "rules") panel.prepend(el("p", "settings-note", T.rulesIntro));
    panels.set(id, panel);
  }
  const tabsAndPanels = el("div", "tkr-tabbed");
  tabsAndPanels.append(tabList, ...panels.values());

  host.replaceChildren(header, emptyBox, tabsAndPanels, scrim);

  function selectTab(id: Tab, moveFocus = false): void {
    activeTab = id;
    refreshChrome();
    if (moveFocus) tabButtons.get(id)?.focus();
  }

  // The empty page is for having no tracker at all; a tracker without repositories keeps its tabs.
  const isEmptyPage = (): boolean =>
    data.workspaces.value !== undefined && data.workspaces.value.length === 0 && !wsUi.handSetup;
  /** Show the tabs even with no tracker, on Accounts (a GitHub account is needed first). */
  function openAccounts(): void {
    wsUi.handSetup = true;
    selectTab("accounts");
  }
  let overviewDrawn = "";
  /** Tab bar, counts, panel visibility, empty state and Overview: cheap, so redrawn after any load. */
  function refreshChrome(): void {
    const empty = isEmptyPage();
    emptyBox.hidden = !empty;
    tabList.hidden = empty;
    for (const { id } of TABS) {
      const selected = id === activeTab;
      const tab = tabButtons.get(id);
      tab?.setAttribute("aria-selected", String(selected));
      if (tab !== undefined) tab.tabIndex = selected ? 0 : -1;
      const panel = panels.get(id);
      if (panel !== undefined) panel.hidden = empty || !selected;
    }
    const counts: Array<[Tab, number | undefined]> = [
      ["environments", data.environments.value?.length],
      [
        "repositories",
        data.repositories.value === undefined ? undefined : openRepositories().length,
      ],
      ["accounts", data.profiles.value?.length],
    ];
    for (const [id, n] of counts) {
      const node = tabCounts.get(id);
      if (node !== undefined) node.textContent = n === undefined ? "" : T.count(n);
    }
    const open = openWorkspace();
    const sig = JSON.stringify([
      open?.id,
      data.environments.value,
      openRepositories(),
      data.sync,
      data.profiles.value,
    ]);
    if (sig === overviewDrawn) return;
    overviewDrawn = sig;
    const focused = overviewHost.contains(document.activeElement);
    renderTrackerOverview(
      overviewHost,
      {
        workspaceId: open?.id,
        environments: data.environments.value ?? [],
        repositories: openRepositories(),
        sync: data.sync,
        profiles: data.profiles.value ?? [],
        formatDateTime,
      },
      T,
      {
        recheckWithAi,
        fillWithAi: () => openFill(),
        addRepositories: () => selectTab("repositories"),
      },
    );
    if (focused) overviewHost.querySelector<HTMLElement>("[data-k]")?.focus();
  }
  refreshChrome();

  function setUpByHand(): void {
    wsUi.handSetup = true;
    wsUi.creating = true;
    if ((data.repositories.value ?? []).length === 0) activeTab = "repositories";
    focus("ws:create");
    render("workspaces");
    refreshChrome();
  }

  /** The dialog saved trackers: read everything again and open the first one on Overview. */
  async function applied(ids: string[]): Promise<void> {
    activeTab = "overview";
    const first = ids[0];
    if (first === undefined) {
      await load({ all: true });
      return;
    }
    await openById(first);
  }
  function openFill(preselect?: string[]): void {
    openTrackerAiFill(api, {
      language,
      ...(preselect === undefined ? {} : { preselect }),
      onApplied: (ids) => void applied(ids),
      onAddAccount: () => openAccounts(),
    });
  }
  /** Re-check: tick the project the open tracker is linked to, if it is linked. */
  function recheckWithAi(): void {
    const key = openWorkspace()?.projectKey;
    if (key === undefined) {
      openFill();
      return;
    }
    void (async () => {
      const listed = await call(() => api.trackerAiFillProjects());
      const name = listed.ok ? listed.value.find((p) => p.key === key)?.name : undefined;
      openFill(name === undefined ? undefined : [name]);
    })();
  }

  // --- rendering ------------------------------------------------------------------------------
  type FocusRequest = { part: Part; keys: string[]; scope?: () => Element | null };
  let focusRequest: FocusRequest | undefined;
  const partOfKey = (k: string): Part => {
    const prefix = k.slice(0, k.indexOf(":"));
    if (prefix === "app" || prefix === "profiles") return prefix;
    if (prefix === "repos") return "repositories";
    if (prefix === "envs") return "environments";
    return "workspaces";
  };
  /**
   * Focus the first of `keys` found at the part's next draw. `scope` is where the action started
   * (a repository card); by default the whole part.
   */
  const focus = (k: string | string[], scope?: () => Element | null): void => {
    const keys = typeof k === "string" ? [k] : k;
    focusRequest = {
      part: partOfKey(keys[0] ?? ""),
      keys,
      ...(scope === undefined ? {} : { scope }),
    };
  };
  /** PT focusIfStillThere: focus is nowhere, or still inside where the action started. */
  const stillThere = (name: Part, scope?: () => Element | null): boolean => {
    const active = document.activeElement;
    if (active === null || active === document.body) return true;
    const within = scope === undefined ? (wraps.get(name) ?? null) : scope();
    return within?.contains(active) === true;
  };
  const repositoryScope = (id: string) => (): Element | null =>
    containers.get("repositories")?.querySelector(`[data-repository-id="${CSS.escape(id)}"]`) ??
    null;
  /** What each part draws from, to tell whether a reload changed it. */
  const signature = (name: Part): string => {
    const open = data.settings.value?.openWorkspaceId;
    switch (name) {
      case "app":
        return JSON.stringify([data.settings, data.overrides, data.repositories]);
      case "profiles":
        return JSON.stringify([data.profiles, [...data.tokens], data.repositories, data.gh]);
      case "repositories":
        return JSON.stringify([
          data.repositories,
          data.profiles,
          data.sync,
          [...data.checks],
          data.workspaces,
          open,
          data.environments,
          data.projects,
        ]);
      case "environments":
        return JSON.stringify([
          data.environments,
          data.workspaces,
          open,
          envUi.draft,
          envUi.orderStatus,
        ]);
      case "workspaces":
        return JSON.stringify([data.workspaces, open, data.projects, data.repositories]);
    }
  };
  const drawn = new Map<Part, string>();

  const render = (name: Part): void => {
    const body = containers.get(name);
    if (body === undefined) return;
    const request = focusRequest?.part === name ? focusRequest : undefined;
    const allowed = request !== undefined && stillThere(name, request.scope);
    if (request !== undefined && !allowed) focusRequest = undefined;
    // Read before building: building moves the kept token box out of the old subtree.
    const active = document.activeElement;
    const keep = active instanceof HTMLElement && body.contains(active) ? active : null;
    const keepKey = keep?.dataset["k"];
    const caret =
      keep instanceof HTMLInputElement && keep.type !== "radio" && keep.type !== "checkbox"
        ? { start: keep.selectionStart, end: keep.selectionEnd }
        : undefined;
    const children =
      name === "app"
        ? renderApp()
        : name === "profiles"
          ? renderProfiles()
          : name === "repositories"
            ? renderRepositories()
            : name === "environments"
              ? renderEnvironments()
              : renderWorkspaces();
    body.replaceChildren(...children);
    drawn.set(name, signature(name));
    stale.delete(name);
    refreshChrome();
    if (keepKey !== undefined) {
      const back = body.querySelector<HTMLElement>(`[data-k="${CSS.escape(keepKey)}"]`);
      back?.focus();
      if (back instanceof HTMLInputElement && caret !== undefined && caret.start !== null) {
        back.setSelectionRange(caret.start, caret.end ?? caret.start);
      }
    }
    if (allowed && request !== undefined) {
      // One try: a request whose control is gone must not linger and steal focus later.
      if (focusRequest === request) focusRequest = undefined;
      for (const key of request.keys) {
        const target = body.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`);
        // A control in the closed ⋯ menu, or a disabled one, can't take focus: try the next key.
        if (
          target !== null &&
          target.closest(".tkr-menu[hidden]") === null &&
          !(target instanceof HTMLButtonElement && target.disabled)
        ) {
          target.focus();
          break;
        }
      }
    }
  };
  const renderAll = (): void => {
    for (const name of PARTS) render(name);
    refreshChrome();
  };
  /**
   * After a reload: the parts whose data changed, the part an action asked for, and any part
   * held back before. The part holding focus while a form there is open is held back (its carets,
   * IME and open selects survive the push) unless the action was its own.
   */
  const renderChanged = (forced: ReadonlySet<Part>): void => {
    for (const name of PARTS) {
      const must = forced.has(name) || focusRequest?.part === name;
      if (!must && !stale.has(name) && drawn.get(name) === signature(name)) continue;
      if (!must && holdsOpenForm(name)) {
        stale.add(name);
        continue;
      }
      render(name);
    }
    refreshChrome();
  };

  /** Loading, load failed (Try again), or reload failed above what is still shown. */
  function loadState<T>(loaded: Loaded<T>, name: Part): Node[] | "ready" {
    if (loaded.value === undefined) {
      if (loaded.error === undefined) return [el("p", "settings-note", T.loading(name))];
      return [errorState(T.loadFailed(name), loaded.error)];
    }
    return "ready";
  }
  function errorState(title: string, message: string): HTMLElement {
    const box = el("div", "settings-tracker-alert");
    box.setAttribute("role", "alert");
    box.append(
      el("strong", undefined, title),
      " ",
      el("span", undefined, message),
      " ",
      makeButton(T.tryAgain, () => void reload()),
    );
    return box;
  }
  const reloadError = (name: Part, error: string | undefined): Node[] =>
    error === undefined ? [] : [errorState(T.reloadFailed(name), error)];

  // --- App settings ---------------------------------------------------------------------------
  function openCards(settings: Tracker.AppSettings): void {
    for (const { id } of CARDS) {
      const card = cards.get(id);
      if (card === undefined || card.pending) {
        if (card === undefined) {
          const opened = snapshotSettings(settings);
          cards.set(id, {
            opened,
            form: formFromSettings(opened),
            errors: {},
            status: undefined,
            pending: false,
            changedSince: [],
          });
        }
        continue;
      }
      const keys = CARDS.find((c) => c.id === id)?.keys ?? [];
      const rebased = rebaseForm(card.opened, card.form, settings);
      card.opened = rebased.opened;
      card.form = rebased.form;
      const changed = keys.filter((key) => isFieldChanged(key, card.opened, card.form));
      card.changedSince = changedSinceOpened(card.opened, settings, changed);
    }
  }

  function clientMessage(error: ClientErrors[string]): string {
    return error.kind === "number" ? T.enterNumber : T.labelTwice(error.label);
  }

  async function saveCard(id: CardId): Promise<void> {
    const card = cards.get(id);
    const keys = CARDS.find((c) => c.id === id)?.keys ?? [];
    if (card === undefined || card.pending) return;
    card.status = undefined;
    announce("app", "");
    card.errors = {};
    const diff = settingsDiff(card.opened, card.form, keys);
    if (diff.changedKeys.length === 0) {
      card.status = { text: T.nothingChanged, error: false };
      render("app");
      return;
    }
    const clientKeys = Object.keys(diff.errors);
    if (clientKeys.length > 0) {
      for (const key of clientKeys) {
        const error = diff.errors[key];
        if (error !== undefined) card.errors[key] = clientMessage(error);
      }
      focusFirstInvalid(id, card);
      return;
    }
    card.pending = true;
    render("app");
    const result = await call(() => api.trackerUpdateSettings(diff.edit));
    card.pending = false;
    if (result.ok) {
      data.settings = { value: result.value };
      card.opened = snapshotSettings(result.value);
      card.form = formFromSettings(card.opened);
      card.changedSince = [];
      announce("app", T.cardSaved(id));
      focus(`app:${id}:save`);
      render("app");
      void reload("app");
      return;
    }
    const key = controlKeyOf(result.error, card.form);
    if (key === null) {
      card.status = { text: result.error.message, error: true };
      focus(`app:${id}:save`);
      render("app");
    } else {
      card.errors[key] = result.error.message;
      focusFirstInvalid(id, card);
    }
  }

  function focusFirstInvalid(id: CardId, card: CardState): void {
    const may = stillThere("app");
    render("app");
    if (!may) return;
    const form = containers.get("app")?.querySelector(`[data-testid="settings-${id}"]`);
    const first = form?.querySelector<HTMLElement>('[aria-invalid="true"]');
    (first ?? form?.querySelector<HTMLElement>(`[data-k="app:${id}:save"]`))?.focus();
    void card;
  }

  function renderApp(): Node[] {
    const state = loadState(data.settings, "app");
    if (state !== "ready") return state;
    const out: Node[] = [
      el("p", "settings-note", T.appIntro),
      ...reloadError("app", data.settings.error),
    ];
    // Four cards for the reader, each holding the forms that belong to it (each form still
    // saves on its own): Sync · Lifecycle · Branches · Agent writes.
    const form = (id: CardId): HTMLElement[] => {
      const card = cards.get(id);
      return card === undefined ? [] : [renderCard(id, card)];
    };
    const group = (id: string, title: string, forms: HTMLElement[]): HTMLElement => {
      const box = el("section", "tkr-rule-card");
      box.dataset["testid"] = "rules-card";
      box.dataset["group"] = id;
      box.append(el("h4", "tkr-rule-title", title), ...forms);
      return box;
    };
    const grid = el("div", "tkr-rules-grid");
    grid.append(
      group("sync", T.ruleSync, form("sync")),
      group("lifecycle", T.ruleLifecycle, form("thresholds")),
      group("branches", T.ruleBranches, [...form("branches"), ...form("kinds")]),
      group("agents", T.ruleAgentWrites, [...form("agents"), renderOverridesCard()]),
    );
    out.push(grid);
    return out;
  }

  function renderCard(id: CardId, card: CardState): HTMLElement {
    const form = el("form", "settings-tracker-card");
    form.noValidate = true;
    form.dataset["testid"] = `settings-${id}`;
    const title = el("h4", undefined, T.cardTitle(id));
    title.id = uid("card");
    form.setAttribute("aria-labelledby", title.id);
    form.append(title, el("p", "settings-note", T.cardDescription(id)));
    const f = card.form;
    const k = (key: string): string => `app:${id}:${key}`;
    const redraw = (): void => render("app");
    const num = (
      key:
        | "syncIntervalMinutes"
        | "firstSyncWindowDays"
        | "staleAfterDays"
        | "doneAfterDays"
        | "patchIdOverlapThreshold",
      unit: string,
      inputMode = "numeric",
    ) =>
      textField({
        k: k(key),
        label: T.fieldLabel(key),
        hint: T.fieldHint(key),
        unit,
        narrow: true,
        inputMode,
        value: f[key],
        disabled: card.pending,
        onInput: (value) => {
          f[key] = value;
        },
        ...(card.errors[key] === undefined ? {} : { error: card.errors[key] }),
      });
    const list = (
      rows: ListRow[],
      key: string,
      legend: string,
      item: string,
      extra: {
        hint?: string;
        empty: string;
        placeholder?: string;
        listError?: string;
      },
    ) =>
      listField({
        k: k(key),
        legend,
        item,
        rows,
        errors: card.errors,
        errorKey: key,
        disabled: card.pending,
        T,
        onChange: redraw,
        focus,
        ...extra,
      });
    if (id === "sync") {
      form.append(
        num("syncIntervalMinutes", T.unitMinutes),
        num("firstSyncWindowDays", T.unitDays),
      );
    } else if (id === "thresholds") {
      form.append(
        num("staleAfterDays", T.unitDays),
        num("doneAfterDays", T.unitDays),
        num("patchIdOverlapThreshold", "%", "decimal"),
      );
    } else if (id === "branches") {
      form.append(
        list(
          f.branchExclusions,
          "branchExclusions",
          T.fieldLabel("branchExclusions"),
          T.itemPattern,
          {
            hint: T.fieldHint("branchExclusions"),
            empty: T.exclusionsEmpty,
            placeholder: "dependabot/*",
            ...(card.errors["branchExclusions"] === undefined
              ? {}
              : { listError: card.errors["branchExclusions"] }),
          },
        ),
        textField({
          k: k("copyBranchPattern"),
          label: T.fieldLabel("copyBranchPattern"),
          hint: T.fieldHint("copyBranchPattern"),
          value: f.copyBranchPattern,
          ltr: true,
          disabled: card.pending,
          onInput: (value) => {
            f.copyBranchPattern = value;
          },
          ...(card.errors["copyBranchPattern"] === undefined
            ? {}
            : { error: card.errors["copyBranchPattern"] }),
        }),
      );
    } else if (id === "agents") {
      form.append(renderApprovalChoice(card, k));
    } else {
      form.append(renderLabelMap(card, k, redraw));
      const prefixes = el("div", "settings-tracker-prefixes");
      prefixes.append(el("h5", "settings-tracker-legend", T.branchPrefixes));
      if (card.errors["kindBranchPrefixes"] !== undefined) {
        prefixes.append(el("p", "settings-tracker-error", card.errors["kindBranchPrefixes"]));
      }
      for (const kind of KINDS) {
        const listError = card.errors[`kindBranchPrefixes.${kind}`];
        prefixes.append(
          list(
            f.kindBranchPrefixes[kind],
            `kindBranchPrefixes.${kind}`,
            T.prefixesLegend(kind),
            T.itemPrefix,
            {
              hint: T.prefixesHint(kind),
              empty: T.none,
              placeholder: `${kind}/`,
              ...(listError === undefined ? {} : { listError }),
            },
          ),
        );
      }
      form.append(prefixes);
    }
    if (card.changedSince.length > 0) {
      form.append(
        el(
          "p",
          "settings-note settings-tracker-warn",
          T.changedSince(card.changedSince.map((key) => T.settingName(key))),
        ),
      );
    }
    form.append(
      cardFooter(
        card.pending,
        k("save"),
        () => {
          card.status = undefined;
          card.errors = {};
          card.changedSince = [];
          const live = data.settings.value;
          if (live !== undefined) {
            card.opened = snapshotSettings(live);
            card.form = formFromSettings(card.opened);
          }
          redraw();
        },
        card.status,
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void saveCard(id);
    });
    return form;
  }

  function cardFooter(
    pending: boolean,
    saveKey: string,
    onCancel: () => void,
    status: Status,
    locked = false,
  ): HTMLElement {
    const footer = el("div", "settings-tracker-actions");
    const save = makeButton(pending ? T.saving : T.save, () => {}, {
      kind: "primary",
      submit: true,
      k: saveKey,
    });
    save.disabled = pending || locked;
    const cancel = makeButton(T.cancel, onCancel);
    cancel.disabled = pending || locked;
    footer.append(save, cancel, statusLine(status));
    return footer;
  }

  /** PT agents-card: the global agent approval mode, two radios with their explanation. */
  function renderApprovalChoice(card: CardState, k: (key: string) => string): HTMLElement {
    const set = el("fieldset", "settings-tracker-list");
    set.append(el("legend", "settings-tracker-legend", T.fieldLabel("agentWriteApproval")));
    const name = uid("approval");
    const error = card.errors["agentWriteApproval"];
    const errorId = error === undefined ? undefined : uid("err");
    for (const mode of ["user", "self"] as const) {
      const option = T.approvalOption(mode);
      const radio = el("input");
      radio.type = "radio";
      radio.name = name;
      radio.id = uid("radio");
      radio.value = mode;
      radio.checked = card.form.agentWriteApproval === mode;
      radio.disabled = card.pending;
      radio.dataset["k"] = k(`agentWriteApproval.${mode}`);
      radio.dataset["testid"] = `settings-approval-${mode}`;
      if (errorId !== undefined) {
        radio.setAttribute("aria-invalid", "true");
        radio.setAttribute("aria-describedby", errorId);
      }
      radio.addEventListener("change", () => {
        if (radio.checked) card.form.agentWriteApproval = mode;
        render("app");
      });
      const label = el("label", "settings-tracker-radio");
      label.htmlFor = radio.id;
      label.append(
        el("span", "settings-tracker-caption", option.label),
        " ",
        el("span", "settings-note", option.explanation),
      );
      const row = el("div", "settings-tracker-radio-row");
      row.append(radio, label);
      set.append(row);
    }
    if (error !== undefined && errorId !== undefined) {
      const p = el("p", "settings-tracker-error", error);
      p.id = errorId;
      set.append(p);
    }
    return set;
  }

  // --- Approval overrides (P4; PT approval-overrides-card + use-approval-overrides) ----------
  const overridableKinds = (overrides: Tracker.ApprovalOverrides): Tracker.ActionKind[] =>
    overrideKinds(OVERRIDABLE_ACTION_KINDS, overrides, USER_ONLY_ACTION_KINDS);
  const repositoryIds = (): string[] => (data.repositories.value ?? []).map((r) => r.id);

  /**
   * After a load: opens the card, or follows the reload into the choices left alone. A repo added
   * or removed elsewhere joins or leaves the form; choices already made stay (PT).
   */
  function openOverrides(overrides: Tracker.ApprovalOverrides): void {
    const fresh = formFromOverrides(overrides, repositoryIds(), overridableKinds(overrides));
    const card = overridesCard;
    if (card === undefined) {
      overridesCard = { opened: overrides, form: fresh, status: undefined, pending: false };
      return;
    }
    if (card.pending) return;
    const kept = card.form;
    const before = formFromOverrides(
      card.opened,
      Object.keys(kept.byRepository),
      Object.keys(kept.byKind),
    );
    const follow = (
      next: Record<string, string>,
      typed: Record<string, string>,
      was: Record<string, string>,
    ): void => {
      for (const id of Object.keys(next)) {
        const choice = typed[id];
        // A choice the user changed stays; one left alone follows the reload.
        if (choice !== undefined && choice !== was[id]) next[id] = choice;
      }
    };
    follow(fresh.byRepository, kept.byRepository, before.byRepository);
    follow(fresh.byKind, kept.byKind, before.byKind);
    card.opened = overrides;
    card.form = fresh;
  }

  async function saveOverrides(): Promise<void> {
    const card = overridesCard;
    if (card === undefined || card.pending) return;
    card.status = undefined;
    announce("app", "");
    const update = overridesUpdate(card.opened, card.form);
    if (update === null) {
      card.status = { text: T.nothingChanged, error: false };
      render("app");
      return;
    }
    card.pending = true;
    render("app");
    const result = await call(() => api.trackerUpdateApprovalOverrides(update));
    card.pending = false;
    if (result.ok) {
      data.overrides = { value: result.value };
      card.opened = result.value;
      card.form = formFromOverrides(result.value, repositoryIds(), overridableKinds(result.value));
      announce("app", T.overridesSaved);
      focus("app:overrides:save");
      render("app");
      void reload("app");
      return;
    }
    // Core's refusal next to Save, keeping the choices (PT).
    card.status = { text: result.error.message, error: true };
    focus("app:overrides:save");
    render("app");
  }

  function renderOverridesCard(): HTMLElement {
    const form = el("form", "settings-tracker-card");
    form.noValidate = true;
    form.dataset["testid"] = "settings-approval-overrides";
    const title = el("h4", undefined, T.overridesTitle);
    title.id = uid("card");
    form.setAttribute("aria-labelledby", title.id);
    form.append(title, el("p", "settings-note", T.overridesDescription));
    const card = overridesCard;
    if (card === undefined) {
      if (data.overrides.error === undefined) {
        form.append(el("p", "settings-note", T.overridesLoading));
      } else {
        const box = errorState(T.overridesLoadFailed, data.overrides.error);
        box.dataset["testid"] = "settings-approval-overrides-error";
        form.append(box);
      }
      return form;
    }
    const select = (
      key: string,
      label: string,
      value: string,
      inherit: string,
      onChange: (choice: Tracker.ApprovalMode | "inherit") => void,
      opts: { ltr?: boolean; hint?: string; hintTestId?: string } = {},
    ): HTMLElement => {
      const row = el("div", "settings-tracker-field");
      const control = el("select");
      control.id = uid("f");
      control.dataset["k"] = `app:overrides:${key}`;
      control.dataset["testid"] = `approval-override-${key}`;
      control.disabled = card.pending;
      for (const [choice, text] of [
        ["inherit", inherit],
        ["user", T.approvalMode("user")],
        ["self", T.approvalMode("self")],
      ] as const) {
        const option = el("option", undefined, text);
        option.value = choice;
        control.append(option);
      }
      control.value = value;
      control.addEventListener("change", () => {
        onChange(control.value as Tracker.ApprovalMode | "inherit");
        card.status = undefined;
        render("app");
      });
      const caption = el("label", "settings-tracker-caption");
      caption.htmlFor = control.id;
      const name = el("span", undefined, label);
      caption.append(opts.ltr === true ? ltr(name) : name);
      const box = el("div", "settings-tracker-box");
      box.append(control);
      row.append(caption, box);
      if (opts.hint !== undefined) {
        describe(control, row, opts.hint);
        const hint = row.querySelector<HTMLElement>(".settings-note");
        if (hint !== null && opts.hintTestId !== undefined)
          hint.dataset["testid"] = opts.hintTestId;
      }
      return row;
    };
    const repos = el("fieldset", "settings-tracker-list");
    repos.disabled = card.pending;
    repos.append(el("legend", "settings-tracker-legend", T.overridesPerRepo));
    const repositories = data.repositories.value ?? [];
    if (repositories.length === 0) repos.append(el("p", "settings-note", T.overridesNoRepos));
    for (const repository of repositories) {
      repos.append(
        select(
          `repo-${repository.id}`,
          repository.label,
          card.form.byRepository[repository.id] ?? "inherit",
          T.sameAsGlobal,
          (choice) => {
            card.form.byRepository[repository.id] = choice;
          },
          { ltr: true },
        ),
      );
    }
    const kinds = el("fieldset", "settings-tracker-list");
    kinds.disabled = card.pending;
    kinds.append(el("legend", "settings-tracker-legend", T.overridesPerKind));
    const listed = Object.keys(card.form.byKind);
    if (listed.length === 0) {
      const none = el("p", "settings-note", T.overridesNoKinds);
      none.dataset["testid"] = "approval-override-no-kinds";
      kinds.append(none);
    }
    for (const kind of listed) {
      kinds.append(
        select(
          `kind-${kind}`,
          T.overrideKindName(kind),
          card.form.byKind[kind] ?? "inherit",
          T.sameAsRepo,
          (choice) => {
            card.form.byKind[kind] = choice;
          },
          (() => {
            const hint = T.overrideKindHint(kind);
            return hint === undefined ? {} : { hint, hintTestId: `approval-override-hint-${kind}` };
          })(),
        ),
      );
    }
    form.append(repos, kinds, el("p", "settings-note", T.overridesForcePush));
    form.append(
      cardFooter(
        card.pending,
        "app:overrides:save",
        () => {
          card.status = undefined;
          const live = data.overrides.value ?? card.opened;
          card.opened = live;
          card.form = formFromOverrides(live, repositoryIds(), overridableKinds(live));
          render("app");
        },
        card.status,
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void saveOverrides();
    });
    return form;
  }

  function renderLabelMap(
    card: CardState,
    k: (key: string) => string,
    redraw: () => void,
  ): HTMLElement {
    const set = el("fieldset", "settings-tracker-list");
    set.append(el("legend", "settings-tracker-legend", T.fieldLabel("kindLabelMap")));
    set.append(el("p", "settings-note", T.fieldHint("kindLabelMap")));
    const rows = card.form.kindLabelMap;
    if (rows.length === 0) set.append(el("p", "settings-note", T.labelsEmpty));
    const ul = el("ul");
    rows.forEach((row, index) => {
      const li = el("li", "settings-tracker-list-row");
      const nameOf = (): string => row.label.trim() || String(index + 1);
      const input = ltr(el("input", "mono"));
      input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = "bug";
      input.value = row.label;
      input.disabled = card.pending;
      input.dataset["k"] = k(`kindLabelMap.${row.id}`);
      input.setAttribute("aria-label", T.labelN(index + 1));
      const select = el("select");
      select.dataset["k"] = k(`kindLabelMap.${row.id}.kind`);
      select.disabled = card.pending;
      for (const kind of KINDS) {
        const option = el("option", undefined, T.kindName(kind));
        option.value = kind;
        select.append(option);
      }
      select.value = row.kind;
      select.setAttribute("aria-label", T.kindForLabel(nameOf()));
      select.addEventListener("change", () => {
        row.kind = select.value as FeatureKind;
      });
      const remove = makeButton(
        "×",
        () => {
          const at = rows.indexOf(row);
          if (at >= 0) rows.splice(at, 1);
          focus(k("kindLabelMap.add"));
          redraw();
        },
        { aria: T.removeLabel(nameOf()) },
      );
      remove.disabled = card.pending;
      input.addEventListener("input", () => {
        row.label = input.value;
        select.setAttribute("aria-label", T.kindForLabel(nameOf()));
        remove.setAttribute("aria-label", T.removeLabel(nameOf()));
      });
      li.append(input, select, remove);
      describe(input, li, undefined, card.errors[`kindLabelMap.${row.id}`]);
      ul.append(li);
    });
    set.append(ul);
    const add = makeButton(
      T.addLabel,
      () => {
        const row = labelRow();
        rows.push(row);
        focus(k(`kindLabelMap.${row.id}`));
        redraw();
      },
      { k: k("kindLabelMap.add") },
    );
    add.disabled = card.pending;
    set.append(add);
    if (card.errors["kindLabelMap"] !== undefined)
      set.append(el("p", "settings-tracker-error", card.errors["kindLabelMap"]));
    return set;
  }

  // --- Profiles -------------------------------------------------------------------------------
  const profilesBusy = (): boolean => profilesUi.pendingWrites > 0;

  async function profileWrite<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
    profilesUi.pendingWrites += 1;
    render("profiles");
    try {
      return await call(run);
    } finally {
      profilesUi.pendingWrites -= 1;
    }
  }

  async function saveProfile(): Promise<void> {
    const state = profilesUi.form;
    if (state === undefined || state.pending) return;
    state.status = undefined;
    state.errors = {};
    let result: Result<Tracker.AccountProfile>;
    if (state.mode === "edit" && state.opened !== undefined && state.id !== undefined) {
      const id = state.id;
      const changes = profileChanges(state.opened, state.form);
      if (Object.keys(changes).length === 0) {
        state.status = { text: T.nothingChanged, error: false };
        render("profiles");
        return;
      }
      state.pending = true;
      result = await profileWrite(() => api.trackerUpdateAccountProfile(id, changes));
    } else {
      const input = profileInputOf(state.form);
      state.pending = true;
      result = await profileWrite(() => api.trackerAddAccountProfile(input));
    }
    state.pending = false;
    if (result.ok) {
      announce(
        "profiles",
        state.mode === "add"
          ? T.profileAdded(result.value.label)
          : T.profileSaved(result.value.label),
      );
      // A form a reopen or a reload already dropped is not this one any more.
      if (profilesUi.form === state) profilesUi.form = undefined;
      focus(`profiles:edit:${result.value.id}`);
      await reload("profiles");
      return;
    }
    const key = profileControlKeyOf(result.error, state.form);
    if (key === null) state.status = { text: result.error.message, error: true };
    else state.errors[key] = result.error.message;
    const may = stillThere("profiles");
    render("profiles");
    if (!may) return;
    const form = containers.get("profiles")?.querySelector("form.settings-tracker-card");
    (
      form?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      form?.querySelector<HTMLElement>('[data-k="profiles:form:save"]')
    )?.focus();
  }

  async function removeProfile(profile: Tracker.AccountProfile): Promise<void> {
    if (profilesBusy()) return;
    const users = repositoriesUsing(profile.id, data.repositories.value ?? []);
    const yes = await confirmDialog({
      part: "profiles",
      title: T.removeProfileTitle(profile.label),
      body: [T.removeProfileBody(profile.label, profile.githubLogin, users)],
      confirm: T.remove,
    });
    if (!yes) return;
    profilesUi.refusals.delete(profile.id);
    profilesUi.removing = profile.id;
    const result = await profileWrite(() => api.trackerRemoveAccountProfile(profile.id));
    profilesUi.removing = undefined;
    if (result.ok) {
      announce("profiles", T.profileRemoved(profile.label));
      dropTokenInput(profile.id);
      profilesUi.tokens.delete(profile.id);
      focus("profiles:add");
    } else {
      profilesUi.refusals.set(profile.id, result.error.message);
    }
    await reload("profiles");
  }

  async function writeToken(
    profile: Tracker.AccountProfile,
    kind: "save" | "clear",
  ): Promise<void> {
    const ui = profilesUi.tokens.get(profile.id) ?? {};
    if (ui.pending !== undefined) return;
    profilesUi.tokens.set(profile.id, ui);
    // Emptied before the call goes out: the token never outlives its submit.
    const input = tokenInputs.get(profile.id);
    const typed = kind === "save" ? (input?.value ?? "") : "";
    if (input !== undefined) input.value = "";
    announce("profiles", "");
    if (kind === "save" && typed.trim() === "") {
      // Said here rather than sent: core would answer the same (PT profileTokenSchema).
      ui.error = T.enterToken;
      focus(`profiles:token:${profile.id}`);
      render("profiles");
      return;
    }
    ui.pending = kind;
    ui.error = undefined;
    const result = await profileWrite(() =>
      kind === "save"
        ? api.trackerSetProfileToken(profile.id, typed)
        : api.trackerClearProfileToken(profile.id),
    );
    ui.pending = undefined;
    if (result.ok) announce("profiles", kind === "save" ? T.tokenStored : T.tokenCleared);
    else {
      const message = result.error.message;
      const trimmed = typed.trim();
      // Main already redacts; this second guard means a refusal can never put the token on screen.
      ui.error = trimmed !== "" && message.includes(trimmed) ? T.tokenNotStored : message;
    }
    // The box, or a gh profile's Clear button; once that is gone, the status line (PT).
    focus([`profiles:token:${profile.id}`, `profiles:token-status:${profile.id}`]);
    await reload("profiles");
  }

  async function askGh(state: ProfileFormState): Promise<void> {
    if (state.gh.asking) return;
    state.gh = { asking: true };
    render("profiles");
    const result = await call(() => api.trackerListGhAccounts());
    if (!result.ok)
      state.gh = {
        asking: false,
        message: { text: T.ghFailed(result.error.message), error: true },
      };
    else if (result.value.length === 0)
      state.gh = { asking: false, message: { text: T.ghNone, error: false } };
    else state.gh = { asking: false, accounts: result.value };
    focus(
      result.ok && result.value[0] !== undefined
        ? `profiles:gh:${result.value[0].login}`
        : "profiles:gh",
    );
    render("profiles");
  }

  /** The GitHub CLI line over the profiles: where gh was found, or that it is missing. */
  function renderGhStatus(): HTMLElement | undefined {
    const gh = data.gh;
    if (gh === undefined) return undefined;
    const box = el("div", "tkr-callout");
    box.dataset["testid"] = "gh-status";
    if ("error" in gh) {
      box.classList.add("tkr-callout--warn");
      box.append(el("span", undefined, T.ghUnknown));
      return box;
    }
    if (gh.installed && gh.path !== undefined) {
      const line = el("div", undefined);
      line.append(el("strong", undefined, T.ghFound), " ");
      const where = el("span", "tkr-mono", T.ghAt(gh.path));
      where.dir = "ltr";
      line.append(where);
      box.append(line);
    } else {
      box.classList.add("tkr-callout--warn");
      box.append(el("span", undefined, T.ghMissing));
    }
    return box;
  }

  function renderProfiles(): Node[] {
    const gh = renderGhStatus();
    const out: Node[] = [
      ...(gh === undefined ? [] : [gh]),
      el("p", "settings-note", T.profilesIntro),
    ];
    const state = loadState(data.profiles, "profiles");
    if (state !== "ready") return [...out, ...state];
    out.push(...reloadError("profiles", data.profiles.error));
    const busy = profilesBusy();
    const form = profilesUi.form;
    if (form?.mode === "add") {
      if (profilesUi.note !== undefined) out.push(el("p", "settings-note", profilesUi.note));
      out.push(renderProfileForm(form));
    } else {
      const add = makeButton(
        T.addProfile,
        () => {
          if (profilesBusy() || profilesUi.form !== undefined) return;
          profilesUi.form = {
            mode: "add",
            form: emptyProfileForm(),
            errors: {},
            status: undefined,
            pending: false,
            gh: { asking: false },
          };
          focus("profiles:form:label");
          render("profiles");
        },
        { kind: "primary", k: "profiles:add" },
      );
      add.disabled = busy || form !== undefined;
      out.push(add);
    }
    const profiles = data.profiles.value ?? [];
    if (profiles.length === 0 && form?.mode !== "add") {
      out.push(emptyState(T.profilesEmptyTitle, T.profilesEmptyBody));
    }
    for (const profile of profiles) {
      if (form?.mode === "edit" && form.id === profile.id) out.push(renderProfileForm(form));
      else out.push(renderProfileCard(profile, busy || form !== undefined));
    }
    return out;
  }

  function emptyState(title: string, body: string): HTMLElement {
    const box = el("div", "settings-tracker-empty");
    box.append(el("strong", undefined, title), el("p", "settings-note", body));
    return box;
  }

  function renderProfileCard(profile: Tracker.AccountProfile, locked: boolean): HTMLElement {
    const card = el("article", "settings-tracker-card");
    const title = el("h4", undefined, profile.label);
    title.id = uid("profile");
    card.setAttribute("aria-labelledby", title.id);
    const head = el("div", "settings-tracker-head");
    const edit = makeButton(
      T.edit,
      () => {
        if (profilesBusy() || profilesUi.form !== undefined) return;
        profilesUi.form = {
          mode: "edit",
          id: profile.id,
          opened: profile,
          form: profileFormFrom(profile),
          errors: {},
          status: undefined,
          pending: false,
          gh: { asking: false },
        };
        focus("profiles:form:label");
        render("profiles");
      },
      { aria: T.editNamed(profile.label), k: `profiles:edit:${profile.id}` },
    );
    const removing = profilesUi.removing === profile.id;
    const remove = makeButton(removing ? T.removing : T.remove, () => void removeProfile(profile), {
      aria: T.removeNamed(profile.label),
    });
    edit.disabled = locked || removing;
    remove.disabled = locked || removing;
    head.append(title, el("span", "spacer"), edit, remove);
    const rows: Array<[string, string, { ltr?: boolean }?]> = [
      [T.githubLogin, profile.githubLogin, { ltr: true }],
      [T.tokenSource, T.tokenSourceName(profile.tokenSource)],
      [T.sshHost, profile.sshHost, { ltr: true }],
      [T.commitsAs, `${profile.commitName} <${profile.commitEmail}>`, { ltr: true }],
      [
        T.meIdentities,
        profile.myIdentities.length === 0 ? T.none : profile.myIdentities.join(", "),
        profile.myIdentities.length === 0 ? undefined : { ltr: true },
      ],
    ];
    // Hidden until repos have loaded, so a failed read never claims "unused".
    if (data.repositories.value !== undefined) {
      const users = repositoriesUsing(profile.id, data.repositories.value);
      rows.push([
        T.usedBy,
        users.length === 0 ? T.noRepositories : users.join(", "),
        users.length === 0 ? undefined : { ltr: true },
      ]);
    }
    card.append(head, defList(rows), renderToken(profile, locked));
    const refusal = profilesUi.refusals.get(profile.id);
    card.append(statusLine(refusal === undefined ? undefined : { text: refusal, error: true }));
    return card;
  }

  function renderToken(profile: Tracker.AccountProfile, locked: boolean): HTMLElement {
    const block = el("div", "settings-tracker-token");
    const status = data.tokens.get(profile.id);
    const ui = profilesUi.tokens.get(profile.id) ?? {};
    const gh = profile.tokenSource === "gh";
    const line = el("p", "settings-tracker-token-status");
    line.tabIndex = -1;
    line.dataset["k"] = `profiles:token-status:${profile.id}`;
    let stored = false;
    let unknown = false;
    if (status === undefined) line.textContent = T.tokenChecking;
    else if ("error" in status) {
      unknown = true;
      line.textContent = gh ? `${status.error} ${T.tokenUnknownGh}` : status.error;
      line.classList.add("settings-tracker-bad");
    } else {
      stored = status.stored;
      line.textContent = gh
        ? stored
          ? T.tokenFromGhLeftover
          : T.tokenFromGh
        : stored
          ? T.tokenStoredState
          : T.tokenNone;
    }
    block.append(line);
    const disabled = locked || ui.pending !== undefined;
    if (!gh) {
      const form = el("form", "settings-tracker-token-form");
      form.noValidate = true;
      // The same node every redraw: what is typed stays in the box, never in a string.
      let input = tokenInputs.get(profile.id);
      if (input === undefined) {
        input = el("input");
        input.type = "password";
        input.id = uid("token");
        input.autocomplete = "new-password";
        input.spellcheck = false;
        input.dataset["k"] = `profiles:token:${profile.id}`;
        tokenInputs.set(profile.id, input);
      }
      input.disabled = disabled;
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
      const label = el("label", "settings-tracker-caption", stored ? T.replaceToken : T.pasteToken);
      label.htmlFor = input.id;
      const save = makeButton(ui.pending === "save" ? T.saving : T.saveToken, () => {}, {
        kind: "primary",
        submit: true,
      });
      save.disabled = disabled;
      form.append(label, input, save);
      if (stored || unknown) {
        const clear = makeButton(
          ui.pending === "clear" ? T.clearing : T.clearToken,
          () => void writeToken(profile, "clear"),
        );
        clear.disabled = disabled;
        form.append(clear);
      }
      // A token error belongs to the box: aria-invalid, and the message as its description.
      describe(input, form, undefined, ui.error);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void writeToken(profile, "save");
      });
      block.append(form);
    } else {
      if (stored || unknown) {
        const clear = makeButton(
          ui.pending === "clear" ? T.clearing : T.clearPastedToken,
          () => void writeToken(profile, "clear"),
          { k: `profiles:token:${profile.id}` },
        );
        clear.disabled = disabled;
        block.append(clear);
      }
      block.append(
        statusLine(ui.error === undefined ? undefined : { text: ui.error, error: true }),
      );
    }
    return block;
  }

  function renderProfileForm(state: ProfileFormState): HTMLElement {
    const form = el("form", "settings-tracker-card");
    form.noValidate = true;
    const title = el(
      "h4",
      undefined,
      state.mode === "add" ? T.addProfile : T.editNamed(state.opened?.label ?? ""),
    );
    title.id = uid("pform");
    form.setAttribute("aria-labelledby", title.id);
    form.append(title, el("p", "settings-note", T.profileFormDescription));
    const f = state.form;
    const text = (
      key: "label" | "githubLogin" | "sshHost" | "commitName" | "commitEmail",
      opts: { hint?: string; ltr?: boolean } = {},
    ) =>
      textField({
        k: `profiles:form:${key}`,
        label: T.profileField(key),
        value: f[key],
        disabled: state.pending,
        onInput: (value) => {
          f[key] = value;
        },
        ...opts,
        ...(state.errors[key] === undefined ? {} : { error: state.errors[key] }),
      });
    form.append(
      text("label", { hint: T.profileLabelHint }),
      text("githubLogin", { ltr: true }),
      renderGhPicker(state),
    );
    // Token source: two radios with their explanation.
    const set = el("fieldset", "settings-tracker-list");
    set.append(el("legend", "settings-tracker-legend", T.tokenFieldset));
    const name = uid("source");
    for (const source of ["gh", "keychain"] as const) {
      const radio = el("input");
      radio.type = "radio";
      radio.name = name;
      radio.id = uid("radio");
      radio.value = source;
      radio.checked = f.tokenSource === source;
      radio.disabled = state.pending;
      radio.dataset["k"] = `profiles:form:source:${source}`;
      radio.addEventListener("change", () => {
        if (radio.checked) f.tokenSource = source;
        render("profiles");
      });
      const label = el("label", "settings-tracker-radio");
      label.htmlFor = radio.id;
      label.append(
        el("span", "settings-tracker-caption", T.tokenSourceName(source)),
        " ",
        el("span", "settings-note", T.tokenSourceHint(source)),
      );
      const row = el("div", "settings-tracker-radio-row");
      row.append(radio, label);
      set.append(row);
    }
    if (state.errors["tokenSource"] !== undefined)
      set.append(el("p", "settings-tracker-error", state.errors["tokenSource"]));
    form.append(
      set,
      text("sshHost", { hint: T.sshHostHint, ltr: true }),
      text("commitName"),
      text("commitEmail", { ltr: true }),
    );
    form.append(
      listField({
        k: "profiles:form:myIdentities",
        legend: T.meIdentities,
        item: T.itemIdentity,
        rows: f.myIdentities,
        errors: state.errors,
        errorKey: "myIdentities",
        hint: state.mode === "add" ? T.identitiesHintAdd : T.identitiesHintEdit,
        empty: T.identitiesEmpty,
        placeholder: T.identitiesPlaceholder,
        disabled: state.pending,
        T,
        onChange: () => render("profiles"),
        focus,
        ...(state.errors["myIdentities"] === undefined
          ? {}
          : { listError: state.errors["myIdentities"] }),
      }),
    );
    form.append(
      cardFooter(
        state.pending,
        "profiles:form:save",
        () => {
          if (state.pending) return;
          const id = state.id;
          profilesUi.form = undefined;
          focus(id === undefined ? "profiles:add" : `profiles:edit:${id}`);
          render("profiles");
        },
        state.status,
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void saveProfile();
    });
    return form;
  }

  function renderGhPicker(state: ProfileFormState): HTMLElement {
    const wrap = el("div", "settings-tracker-gh");
    const listId = uid("gh");
    const ask = makeButton(state.gh.asking ? T.ghAsking : T.ghPick, () => void askGh(state), {
      k: "profiles:gh",
    });
    ask.disabled = state.gh.asking || state.pending;
    ask.setAttribute("aria-expanded", String(state.gh.accounts !== undefined));
    ask.setAttribute("aria-controls", listId);
    const message = statusLine(state.gh.message);
    message.dataset["role"] = "gh-status";
    wrap.append(ask, message);
    if (state.gh.accounts !== undefined) {
      const ul = el("ul", "settings-tracker-gh-list");
      ul.id = listId;
      ul.setAttribute("aria-label", T.ghAccounts);
      for (const account of state.gh.accounts) {
        const pick = makeButton(
          "",
          () => {
            state.form.githubLogin = account.login;
            state.gh = { asking: false };
            focus("profiles:gh");
            render("profiles");
          },
          { k: `profiles:gh:${account.login}` },
        );
        pick.append(ltr(el("span", undefined, account.login)));
        if (account.active) pick.append(" ", el("span", "settings-tracker-badge", T.ghActive));
        if (account.state !== "success")
          pick.append(
            " ",
            el("span", "settings-tracker-badge settings-tracker-bad", T.ghState(account.state)),
          );
        const li = el("li");
        li.append(pick);
        ul.append(li);
      }
      wrap.append(ul);
    }
    return wrap;
  }

  // --- Repositories ---------------------------------------------------------------------------
  const profileOf = (id: string): Tracker.AccountProfile | undefined =>
    data.profiles.value?.find((p) => p.id === id);

  async function repoWrite<T>(
    write: RepoWrite,
    run: () => Promise<Result<T>>,
  ): Promise<Result<T> | "busy"> {
    if (repoUi.write !== undefined) return "busy";
    repoUi.write = write;
    render("repositories");
    try {
      return await call(run);
    } finally {
      repoUi.write = undefined;
    }
  }

  async function runCheck(repo: Tracker.Repository): Promise<void> {
    if (repoUi.write !== undefined) return;
    repoUi.notices.delete(repo.id);
    announce("repositories", "");
    const result = await repoWrite({ kind: "check", id: repo.id }, () =>
      api.trackerCheckRepositoryAccess(repo.id),
    );
    if (result === "busy") return;
    if (result.ok) {
      data.checks.set(repo.id, result.value);
      repoUi.outdated.delete(repo.id);
      repoUi.notices.set(repo.id, {
        tone: result.value.passed ? "info" : "error",
        text: result.value.passed
          ? T.checkPassed(repo.label)
          : repo.enabled
            ? T.checkFailedOff(repo.label)
            : T.checkFailedStays(repo.label),
      });
    } else {
      repoUi.notices.set(repo.id, { tone: "error", text: result.error.message });
    }
    // Only if focus is nowhere or still in this repository's card (PT focusIfStillThere).
    focus(`repos:check:${repo.id}`, repositoryScope(repo.id));
    await reload("repositories");
  }

  async function disableRepo(repo: Tracker.Repository): Promise<void> {
    repoUi.notices.delete(repo.id);
    announce("repositories", "");
    const result = await repoWrite({ kind: "disable", id: repo.id }, () =>
      api.trackerDisableRepository(repo.id),
    );
    if (result === "busy") return;
    repoUi.notices.set(
      repo.id,
      result.ok
        ? { tone: "info", text: T.switchedOff(repo.label) }
        : { tone: "error", text: result.error.message },
    );
    // Switch off is gone once the repo is off; Switch on stands in the same place.
    focus(`repos:check:${repo.id}`, repositoryScope(repo.id));
    await reload("repositories");
  }

  async function removeRepo(repo: Tracker.Repository): Promise<void> {
    if (repoUi.write !== undefined) return;
    const yes = await confirmDialog({
      part: "repositories",
      title: T.removeRepositoryTitle(repo.label),
      body: [T.removeRepositoryBody(`${repo.owner}/${repo.name}`)],
      confirm: T.remove,
    });
    if (!yes) return;
    repoUi.notices.delete(repo.id);
    const result = await repoWrite({ kind: "remove", id: repo.id }, () =>
      api.trackerRemoveRepository(repo.id),
    );
    if (result === "busy") return;
    if (result.ok) {
      repoUi.notices.delete(repo.id);
      repoUi.outdated.delete(repo.id);
      data.checks.delete(repo.id);
      announce("repositories", T.repositoryRemoved(repo.label));
      focus("repos:add");
    } else repoUi.notices.set(repo.id, { tone: "error", text: result.error.message });
    await reload("repositories");
  }

  async function saveRepoForm(confirmed = false): Promise<void> {
    const state = repoUi.form;
    if (state === undefined || state.pending) return;
    state.status = undefined;
    state.errors = {};
    announce("repositories", "");
    if (state.kind === "envs") return saveEnvironmentBranches(state);
    const fail = (error: Tracker.TrackerError, mapping: Tracker.RepoEnvironmentBranch[]): void => {
      const conflict =
        error.kind === "conflict"
          ? conflictControlKey(state.form, data.repositories.value ?? [], state.id ?? null)
          : null;
      const key = repositoryControlKeyOf(error, mapping, conflict ?? "label");
      if (key === null) state.status = { text: error.message, error: true };
      else state.errors[key] = error.message;
    };
    if (state.kind === "add") {
      const read = repositoryInputOf(state.form);
      if ("orderError" in read) {
        state.errors["order"] = T.orderError;
        return focusRepoInvalid();
      }
      const workspace = workspaceArg();
      const input: Tracker.RepositoryInput =
        workspace[0] === undefined ? read.value : { ...read.value, workspaceId: workspace[0] };
      state.pending = true;
      const result = await repoWrite({ kind: "add" }, () => api.trackerAddRepository(input));
      state.pending = false;
      if (result === "busy") {
        state.status = { text: T.repositoryBusy, error: true };
        return focusRepoInvalid();
      }
      if (result.ok) {
        const notice = T.staysOff(result.value.label);
        repoUi.notices.set(result.value.id, { tone: "info", text: notice });
        announce("repositories", `${T.repositoryAdded(result.value.label)} ${notice}`);
        repoUi.form = undefined;
        focus(`repos:edit:${result.value.id}`);
        await reload("repositories");
        return;
      }
      fail(result.error, input.environments ?? []);
      return focusRepoInvalid();
    }
    const opened = state.opened;
    const id = state.id;
    if (opened === undefined || id === undefined) return;
    const read = repositoryChanges(opened, state.form);
    if ("orderError" in read) {
      state.errors["order"] = T.orderError;
      return focusRepoInvalid();
    }
    const changes = read.value;
    if (Object.keys(changes).length === 0) {
      state.status = { text: T.nothingChanged, error: false };
      return focusRepoInvalid();
    }
    if (!confirmed && renamesRepository(opened, changes)) {
      const from = `${opened.owner}/${opened.name}`;
      const to = `${changes.owner ?? opened.owner}/${changes.name ?? opened.name}`;
      const yes = await confirmDialog({
        part: "repositories",
        title: T.renameTitle(from),
        body: [T.renameBody(from, to)],
        confirm: T.rename,
      });
      // Closing any other way drops the waiting change.
      if (yes) await saveRepoForm(true);
      return;
    }
    state.pending = true;
    const result = await repoWrite({ kind: "edit", id }, () =>
      api.trackerUpdateRepository(id, changes),
    );
    state.pending = false;
    if (result === "busy") {
      state.status = { text: T.repositoryBusy, error: true };
      return focusRepoInvalid();
    }
    if (!result.ok) {
      fail(result.error, []);
      return focusRepoInvalid();
    }
    const { repository, wipedFeatureLinks } = result.value;
    const lines: string[] = [];
    if (wipedFeatureLinks !== undefined)
      lines.push(T.renamedTo(`${repository.owner}/${repository.name}`, wipedFeatureLinks));
    if (opened.enabled && !repository.enabled) {
      lines.push(
        T.switchedOffBecause(
          wipedFeatureLinks !== undefined
            ? "rename"
            : changes.accountProfileId === undefined
              ? null
              : "profile",
        ),
      );
    }
    const before = effectiveRemoteUrl(opened, profileOf(opened.accountProfileId));
    const after = effectiveRemoteUrl(repository, profileOf(repository.accountProfileId));
    // Unknown when a profile isn't loaded; then nothing is claimed.
    if (before !== null && after !== null && before !== after) lines.push(T.reclones);
    if (
      renamesRepository(opened, changes) ||
      changes.accountProfileId !== undefined ||
      changes.remoteUrl !== undefined
    ) {
      repoUi.outdated.add(id);
    }
    if (lines.length > 0) repoUi.notices.set(id, { tone: "info", text: lines.join(" ") });
    announce("repositories", T.repositorySaved(repository.label));
    repoUi.form = undefined;
    focus(`repos:edit:${id}`);
    await reload("repositories");
  }

  async function saveEnvironmentBranches(
    state: Extract<RepoForm, { kind: "envs" }>,
  ): Promise<void> {
    const repo = data.repositories.value?.find((r) => r.id === state.id);
    const label = repo?.label ?? "";
    state.pending = true;
    render("repositories");
    const [repos, envs] = await Promise.all([
      call(() => api.trackerListRepositories()),
      call(() =>
        repo === undefined
          ? api.trackerListEnvironments()
          : api.trackerListEnvironments(repo.workspaceId),
      ),
    ]);
    state.pending = false;
    if (!repos.ok || !envs.ok) {
      state.status = {
        text: (!repos.ok ? repos.error : !envs.ok ? envs.error : { message: "" }).message,
        error: true,
      };
      return focusRepoInvalid();
    }
    const fresh = repos.value.find((r) => r.id === state.id);
    if (fresh === undefined) {
      state.status = { text: T.repositoryGone(label), error: true };
      return focusRepoInvalid();
    }
    const mapping = mergedMapping(state.rows, state.opened, fresh, envs.value);
    if (sameMapping(mapping, fresh.environments)) {
      state.status = { text: T.nothingChanged, error: false };
      return focusRepoInvalid();
    }
    state.pending = true;
    const result = await repoWrite({ kind: "environments", id: state.id }, () =>
      api.trackerSetRepositoryEnvironments(state.id, mapping),
    );
    state.pending = false;
    if (result === "busy") {
      state.status = { text: T.repositoryBusy, error: true };
      return focusRepoInvalid();
    }
    if (!result.ok) {
      const key = repositoryControlKeyOf(result.error, mapping);
      if (key === null) state.status = { text: result.error.message, error: true };
      else state.errors[key] = result.error.message;
      return focusRepoInvalid();
    }
    announce("repositories", T.environmentBranchesSaved(result.value.label));
    repoUi.form = undefined;
    focus(`repos:envs:${state.id}`);
    await reload("repositories");
  }

  function focusRepoInvalid(): void {
    const may = stillThere("repositories");
    render("repositories");
    if (!may) return;
    const form = containers.get("repositories")?.querySelector("form.settings-tracker-card");
    (
      form?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
      form?.querySelector<HTMLElement>('[data-k="repos:form:save"]')
    )?.focus();
  }

  /** A tracker's name as the picker shows it: its project's current name, else the stored one. */
  const trackerLabel = (workspace: Tracker.Workspace): string =>
    trackerOptions(data.workspaces.value ?? [], data.projects).find(
      (option) => option.workspaceId === workspace.id,
    )?.label ?? workspace.name;

  function renderRepositories(): Node[] {
    const out: Node[] = [el("p", "settings-note", T.repositoriesIntro)];
    const open = openWorkspace();
    if (open !== undefined)
      out.push(el("p", "settings-note", T.repositoriesWorkspace(trackerLabel(open))));
    const state = loadState(data.repositories, "repositories");
    if (state !== "ready") return [...out, ...state];
    out.push(...reloadError("repositories", data.repositories.error));
    if (open !== undefined && openRepositories().length > 0) {
      out.push(
        renderBranchTable(
          branchTable(data.repositories.value ?? [], data.environments.value ?? [], open.id),
          T,
          el,
        ),
      );
    }
    const profiles = data.profiles.value;
    const busy = repoUi.write !== undefined;
    const form = repoUi.form;
    if (form?.kind === "add") out.push(renderRepoForm(form));
    else {
      const add = makeButton(
        T.addRepository,
        () => {
          if (repoUi.write !== undefined || repoUi.form !== undefined) return;
          repoUi.form = {
            kind: "add",
            form: emptyRepositoryForm(data.profiles.value ?? [], data.environments.value ?? []),
            errors: {},
            status: undefined,
            pending: false,
          };
          focus("repos:form:owner");
          render("repositories");
        },
        { kind: "primary", k: "repos:add" },
      );
      add.disabled = busy || profiles === undefined || profiles.length === 0 || form !== undefined;
      out.push(add);
      if (profiles !== undefined && profiles.length === 0)
        out.push(el("p", "settings-note", T.needsProfile));
    }
    const repos = openRepositories();
    if (repos.length === 0 && form?.kind !== "add")
      out.push(emptyState(T.repositoriesEmptyTitle, T.repositoriesEmptyBody));
    for (const repo of repos) {
      if (form !== undefined && form.kind !== "add" && form.id === repo.id)
        out.push(renderRepoForm(form));
      else out.push(renderRepoCard(repo, busy || form !== undefined));
    }
    return out;
  }

  function renderRepoCard(repo: Tracker.Repository, locked: boolean): HTMLElement {
    const card = el("article", "settings-tracker-card");
    card.dataset["repositoryId"] = repo.id;
    const title = el("h4", undefined, repo.label);
    title.id = uid("repo");
    card.setAttribute("aria-labelledby", title.id);
    const head = el("div", "settings-tracker-head");
    const badge = el(
      "span",
      repo.enabled ? "settings-tracker-badge settings-tracker-badge--on" : "settings-tracker-badge",
      repo.enabled ? T.on : T.off,
    );
    const write = repoUi.write;
    const edit = makeButton(
      T.edit,
      () =>
        openRepoForm({
          kind: "edit",
          id: repo.id,
          opened: repo,
          form: repositoryFormFrom(repo),
          errors: {},
          status: undefined,
          pending: false,
        }),
      { aria: T.editNamed(repo.label), k: `repos:edit:${repo.id}` },
    );
    const envs = makeButton(
      T.environmentBranches,
      () =>
        openRepoForm({
          kind: "envs",
          id: repo.id,
          rows: branchRowsFrom(repo, data.environments.value ?? []),
          opened: repo.environments,
          errors: {},
          status: undefined,
          pending: false,
        }),
      { aria: T.environmentBranchesOf(repo.label), k: `repos:envs:${repo.id}` },
    );
    const removing = write?.kind === "remove" && write.id === repo.id;
    const remove = makeButton(removing ? T.removing : T.remove, () => void removeRepo(repo), {
      aria: T.removeNamed(repo.label),
    });
    for (const b of [edit, envs, remove]) b.disabled = locked;
    head.append(title, badge, el("span", "spacer"), edit, envs, remove);
    const profile = profileOf(repo.accountProfileId);
    const mapping = repo.environments.map((e) => `${e.environment} → ${e.branch}`).join(", ");
    const rows: Array<[string, string, { ltr?: boolean; bad?: boolean }?]> = [
      [T.repository, `${repo.owner}/${repo.name}`, { ltr: true }],
      [T.profile, profile?.label ?? T.unknownProfile],
      [T.order, repo.order === undefined ? T.none : String(repo.order)],
      [
        T.remote,
        repo.remoteUrl ?? T.fromProfile,
        repo.remoteUrl === undefined ? undefined : { ltr: true },
      ],
      [T.branches, mapping === "" ? T.none : mapping, mapping === "" ? undefined : { ltr: true }],
    ];
    const sync = data.sync.find((s) => s.repositoryId === repo.id);
    if (sync !== undefined) {
      const success = sync.status?.lastSuccessAt;
      rows.push([T.lastSync, success === undefined ? T.notSynced : formatDateTime(success)]);
      if (sync.mirrorProblem !== undefined)
        rows.push([T.mirror, sync.mirrorProblem.message, { bad: true }]);
      if (sync.accountProblem !== undefined)
        rows.push([T.account, sync.accountProblem.message, { bad: true }]);
    }
    card.append(head, defList(rows));
    // Test connection: the account check, run only on a click.
    const section = el("div", "settings-tracker-check");
    const checking = write?.kind === "check" && write.id === repo.id;
    if (checking) section.setAttribute("aria-busy", "true");
    section.append(el("h5", "settings-tracker-legend", T.testConnection), renderCheck(repo.id));
    const actions = el("div", "settings-tracker-actions");
    const run = makeButton(
      checking ? T.checking : repo.enabled ? T.testConnection : T.switchOn,
      () => void runCheck(repo),
      { kind: "primary", k: `repos:check:${repo.id}` },
    );
    run.disabled = locked;
    actions.append(run);
    if (repo.enabled) {
      const disabling = write?.kind === "disable" && write.id === repo.id;
      const off = makeButton(
        disabling ? T.switchingOff : T.switchOff,
        () => void disableRepo(repo),
      );
      off.disabled = locked;
      actions.append(off);
    }
    section.append(actions);
    if (checking) section.append(el("p", "settings-note", T.checkingHint));
    card.append(section);
    const notice = repoUi.notices.get(repo.id);
    const line = statusLine(
      notice === undefined ? undefined : { text: notice.text, error: notice.tone === "error" },
    );
    line.dataset["testid"] = "repository-notice";
    card.append(line);
    return card;
  }

  function renderCheck(id: string): HTMLElement {
    const box = el("div", "settings-tracker-check-result");
    const check = data.checks.get(id);
    if (!data.checks.has(id)) box.append(el("p", "settings-note", T.checkReading));
    else if (check === null || check === undefined)
      box.append(el("p", "settings-note", T.checkNever));
    else if ("error" in check)
      box.append(el("p", "settings-tracker-bad", T.checkUnreadable(check.error)));
    else {
      const when = formatDateTime(check.checkedAt);
      box.append(
        el(
          "p",
          check.passed ? undefined : "settings-tracker-bad",
          check.passed ? T.passedAt(when) : T.failedAt(when),
        ),
      );
      if (repoUi.outdated.has(id)) box.append(el("p", "settings-tracker-warn", T.checkOutdated));
      // Core's one-line summary: "API as X ✓, SSH as X ✓, push ✓".
      box.append(ltr(el("p", "settings-tracker-check-summary", check.message)));
      const ul = el("ul", "settings-tracker-parts");
      for (const name of CHECK_PARTS) {
        const piece = check.parts[name];
        const li = el(
          "li",
          piece.passed ? "settings-tracker-part-ok" : "settings-tracker-part-bad",
        );
        li.dataset["testid"] = "repository-check-part";
        const mark = el("span", "settings-tracker-mark", piece.passed ? "✓" : "✗");
        mark.setAttribute("aria-hidden", "true");
        li.append(
          mark,
          " ",
          el("strong", undefined, T.checkPart(name)),
          el("span", "sr-only", piece.passed ? T.partPassed : T.partFailed),
          " ",
          el("span", undefined, piece.message),
        );
        ul.append(li);
      }
      box.append(ul);
    }
    return box;
  }

  function openRepoForm(next: RepoForm): void {
    if (repoUi.write !== undefined || repoUi.form !== undefined) return;
    repoUi.form = next;
    focus(next.kind === "envs" ? "repos:form:save" : "repos:form:owner");
    render("repositories");
  }

  function renderRepoForm(state: RepoForm): HTMLElement {
    const form = el("form", "settings-tracker-card");
    form.noValidate = true;
    const repo =
      state.kind === "add" ? undefined : data.repositories.value?.find((r) => r.id === state.id);
    const titleText =
      state.kind === "add"
        ? T.addRepository
        : state.kind === "edit"
          ? T.editNamed(repo?.label ?? "")
          : T.environmentBranchesOf(repo?.label ?? "");
    const title = el("h4", undefined, titleText);
    title.id = uid("rform");
    form.setAttribute("aria-labelledby", title.id);
    form.append(title);
    const redraw = (): void => render("repositories");
    const busy = state.pending || repoUi.write !== undefined;
    if (state.kind === "envs") {
      form.append(
        el("p", "settings-note", T.environmentBranchesDescription),
        renderBranchRows(state.rows, state.errors, busy, redraw),
      );
    } else {
      if (state.kind === "add") form.append(el("p", "settings-note", T.addRepositoryDescription));
      const workspace =
        state.kind === "add"
          ? openWorkspace()
          : data.workspaces.value?.find((w) => w.id === repo?.workspaceId);
      if (workspace !== undefined)
        form.append(el("p", "settings-note", T.formWorkspace(trackerLabel(workspace))));
      const f = state.form;
      if (state.kind === "add") {
        const suggestions = projectSuggestions(
          data.projects ?? [],
          data.repositories.value ?? [],
          data.profiles.value ?? [],
        );
        if (suggestions.length > 0) form.append(renderSuggestions(suggestions, f, redraw));
      }
      const text = (
        key: "owner" | "name" | "label" | "order" | "remoteUrl",
        opts: { hint?: string; ltr?: boolean; narrow?: boolean; inputMode?: string } = {},
      ) =>
        textField({
          k: `repos:form:${key}`,
          label: T.repositoryField(key),
          value: f[key],
          disabled: busy,
          onInput: (value) => {
            f[key] = value;
          },
          ...opts,
          ...(state.errors[key] === undefined ? {} : { error: state.errors[key] }),
        });
      const pair = el("div", "settings-tracker-pair");
      pair.append(text("owner", { hint: T.ownerHint, ltr: true }), text("name", { ltr: true }));
      form.append(pair);
      if (state.kind === "edit") form.append(el("p", "settings-note", T.renameNote));
      form.append(
        text("label", { hint: T.labelHint }),
        renderProfileSelect(state.kind, f, state.errors, busy),
      );
      form.append(text("order", { hint: T.orderHint, narrow: true, inputMode: "numeric" }));
      const fallback = defaultRemoteUrl(profileOf(f.accountProfileId), f.owner, f.name);
      const profile = profileOf(f.accountProfileId);
      const hint =
        fallback !== null
          ? T.remoteHintKnown(fallback)
          : T.remoteHintHost(profile?.sshHost ?? "github.com");
      form.append(
        text("remoteUrl", {
          hint: state.kind === "edit" ? `${hint} ${T.remoteHintEdit}` : hint,
          ltr: true,
        }),
      );
      if (state.kind === "add")
        form.append(renderBranchRows(f.branches, state.errors, busy, redraw));
    }
    form.append(
      cardFooter(
        state.pending,
        "repos:form:save",
        () => {
          if (state.pending) return;
          repoUi.form = undefined;
          focus(
            state.kind === "add"
              ? "repos:add"
              : state.kind === "edit"
                ? `repos:edit:${state.id}`
                : `repos:envs:${state.id}`,
          );
          redraw();
        },
        state.status,
        repoUi.write !== undefined && !state.pending,
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (repoUi.write !== undefined && !state.pending) {
        state.status = { text: T.repositoryBusy, error: true };
        redraw();
        return;
      }
      void saveRepoForm();
    });
    return form;
  }

  function renderSuggestions(
    suggestions: ProjectSuggestion[],
    f: RepositoryForm,
    redraw: () => void,
  ): HTMLElement {
    const row = el("div", "settings-tracker-field");
    const select = el("select");
    select.id = uid("suggest");
    select.dataset["k"] = "repos:form:suggest";
    const none = el("option", undefined, T.pickProject);
    none.value = "";
    select.append(none);
    for (const s of suggestions) {
      const option = el("option", undefined, `${s.project} (${s.owner}/${s.name})`);
      option.value = s.project;
      select.append(option);
    }
    select.addEventListener("change", () => {
      const picked = suggestions.find((s) => s.project === select.value);
      if (picked === undefined) return;
      f.owner = picked.owner;
      f.name = picked.name;
      f.label = picked.project;
      // An origin through a profile's SSH alias names its profile.
      if (picked.profileId !== undefined) f.accountProfileId = picked.profileId;
      focus("repos:form:label");
      redraw();
    });
    const label = el("label", "settings-tracker-caption", T.fromProject);
    label.htmlFor = select.id;
    row.append(label, select);
    describe(select, row, T.fromProjectHint);
    return row;
  }

  function renderProfileSelect(
    kind: "add" | "edit",
    f: RepositoryForm,
    errors: FormErrors,
    disabled: boolean,
  ): HTMLElement {
    const row = el("div", "settings-tracker-field");
    const select = el("select");
    select.id = uid("profile");
    select.dataset["k"] = "repos:form:accountProfileId";
    select.disabled = disabled;
    const profiles = data.profiles.value ?? [];
    if (f.accountProfileId === "" || !profiles.some((p) => p.id === f.accountProfileId)) {
      const placeholder = el("option", undefined, T.pickProfile);
      placeholder.value = "";
      placeholder.disabled = true;
      select.append(placeholder);
    }
    for (const profile of profiles) {
      const option = el("option", undefined, `${profile.label} (${profile.githubLogin})`);
      option.value = profile.id;
      select.append(option);
    }
    select.value = f.accountProfileId;
    select.addEventListener("change", () => {
      f.accountProfileId = select.value;
      render("repositories");
    });
    const label = el("label", "settings-tracker-caption", T.profile);
    label.htmlFor = select.id;
    row.append(label, select);
    describe(
      select,
      row,
      kind === "add" ? T.profileHintAdd : T.profileHintEdit,
      errors["accountProfileId"],
    );
    return row;
  }

  /** PT branch-rows: one row per environment, its branch, and "Not in this repo". */
  function renderBranchRows(
    rows: BranchRow[],
    errors: FormErrors,
    disabled: boolean,
    redraw: () => void,
  ): HTMLElement {
    const set = el("fieldset", "settings-tracker-list");
    set.append(
      el("legend", "settings-tracker-legend", T.environmentBranches),
      el("p", "settings-note", T.branchRowsHint),
    );
    if (rows.length === 0) set.append(el("p", "settings-note", T.branchRowsEmpty));
    const ul = el("ul");
    for (const row of rows) {
      const li = el("li", "settings-tracker-branch-row");
      const input = ltr(el("input", "mono"));
      input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.value = row.branch;
      input.disabled = disabled || !row.inRepo;
      input.dataset["k"] = `repos:form:${branchKey(row.environment)}`;
      input.setAttribute("aria-label", T.branchFor(row.environment));
      input.addEventListener("input", () => {
        row.branch = input.value;
      });
      const check = el("input");
      check.type = "checkbox";
      check.id = uid("notin");
      check.checked = !row.inRepo;
      check.disabled = disabled;
      check.dataset["k"] = `repos:form:notin:${row.environment}`;
      check.setAttribute("aria-label", T.notInRepoFor(row.environment));
      check.addEventListener("change", () => {
        row.inRepo = !check.checked;
        redraw();
      });
      const notIn = el("label", "settings-tracker-inline", T.notInRepo);
      notIn.htmlFor = check.id;
      li.append(ltr(el("strong", "settings-tracker-env", row.environment)), input, check, notIn);
      describe(input, li, undefined, errors[branchKey(row.environment)]);
      ul.append(li);
    }
    set.append(ul);
    return set;
  }

  // --- Environments ---------------------------------------------------------------------------
  const envNames = (): string[] => envUi.draft ?? namesOf(data.environments.value ?? []);
  const orderUnsaved = (): boolean =>
    envUi.draft !== undefined && !sameOrder(envUi.draft, namesOf(data.environments.value ?? []));
  const envCanOpen = (): boolean =>
    envUi.pending === undefined &&
    envUi.add === undefined &&
    envUi.renaming === undefined &&
    !orderUnsaved();

  async function freshEnvironments(): Promise<Result<Tracker.Environment[]>> {
    const workspace = workspaceArg();
    return call(() =>
      workspace[0] === undefined
        ? api.trackerListEnvironments()
        : api.trackerListEnvironments(workspace[0]),
    );
  }
  async function writeEnvironments(
    list: Tracker.Environment[],
  ): Promise<Result<Tracker.Environment[]>> {
    const workspace = workspaceArg();
    return call(() =>
      workspace[0] === undefined
        ? api.trackerUpdateEnvironments(list)
        : api.trackerUpdateEnvironments(list, workspace[0]),
    );
  }

  function moveEnvironment(index: number, step: -1 | 1): void {
    if (envUi.pending !== undefined || envUi.add !== undefined || envUi.renaming !== undefined)
      return;
    const names = moveName(envNames(), index, step);
    envUi.draft = names;
    envUi.orderStatus = undefined;
    const name = names[index + step] ?? "";
    const at = index + step;
    announce("environments", T.movedTo(name, at + 1, names.length));
    // Focus stays on the same move button; at an end it switches to the other one.
    const direction =
      step === -1 ? (at === 0 ? "down" : "up") : at === names.length - 1 ? "up" : "down";
    focus(`envs:move:${name}:${direction}`);
    render("environments");
  }

  async function saveOrder(): Promise<void> {
    if (envUi.pending !== undefined) return;
    envUi.orderStatus = undefined;
    const draft = envUi.draft;
    if (draft === undefined || !orderUnsaved()) {
      envUi.orderStatus = { text: T.nothingChanged, error: false };
      envUi.draft = undefined;
      focus("envs:save-order");
      render("environments");
      return;
    }
    envUi.pending = "order";
    render("environments");
    const current = await freshEnvironments();
    if (!current.ok) {
      envUi.pending = undefined;
      envUi.orderStatus = { text: current.error.message, error: true };
      focus("envs:save-order");
      render("environments");
      return;
    }
    if (!sameMembers(namesOf(current.value), draft)) {
      envUi.pending = undefined;
      envUi.draft = undefined;
      data.environments = { value: current.value };
      envUi.orderStatus = { text: T.orderChangedElsewhere, error: true };
      focus("envs:save-order");
      render("environments");
      return;
    }
    const result = await writeEnvironments(listInOrder(current.value, draft));
    envUi.pending = undefined;
    if (result.ok) {
      data.environments = { value: result.value };
      envUi.draft = undefined;
      announce("environments", T.orderSaved);
    } else envUi.orderStatus = { text: result.error.message, error: true };
    focus("envs:save-order");
    render("environments");
    if (result.ok) await reload("environments");
  }

  async function addEnvironment(): Promise<void> {
    const add = envUi.add;
    if (add === undefined || add.pending) return;
    add.error = undefined;
    add.status = undefined;
    add.pending = true;
    render("environments");
    const current = await freshEnvironments();
    const result = current.ok
      ? await writeEnvironments(listWithAdded(current.value, add.name.trim()))
      : current;
    add.pending = false;
    if (result.ok) {
      data.environments = { value: result.value };
      envUi.add = undefined;
      announce("environments", T.environmentAdded(add.name.trim()));
      focus("envs:add");
      render("environments");
      await reload("environments");
      return;
    }
    const nameError = current.ok ? addNameErrorOf(result.error, current.value.length) : null;
    if (nameError !== null) add.error = nameError;
    else add.status = { text: result.error.message, error: true };
    focus(nameError !== null ? "envs:add:name" : "envs:add:save");
    render("environments");
  }

  async function renameEnvironment(): Promise<void> {
    const state = envUi.renaming;
    if (state === undefined || state.pending) return;
    state.error = undefined;
    state.status = undefined;
    const to = state.value.trim();
    if (to === state.name) {
      state.status = { text: T.nothingChanged, error: false };
      render("environments");
      return;
    }
    state.pending = true;
    render("environments");
    const workspace = workspaceArg();
    const result = await call(() =>
      workspace[0] === undefined
        ? api.trackerRenameEnvironment(state.name, to)
        : api.trackerRenameEnvironment(state.name, to, workspace[0]),
    );
    state.pending = false;
    if (result.ok) {
      data.environments = { value: result.value };
      envUi.renaming = undefined;
      announce("environments", T.environmentRenamed(state.name, to));
      focus(`envs:rename:${to}`);
      render("environments");
      await reload("environments");
      return;
    }
    if (result.error.kind === "not-found") {
      envUi.renaming = undefined;
      envUi.message = T.environmentGone(state.name);
      focus("envs:add");
      await reload("environments");
      return;
    }
    const nameError = renameNameErrorOf(result.error);
    if (nameError !== null) state.error = nameError;
    else state.status = { text: result.error.message, error: true };
    focus(nameError !== null ? "envs:rename-box" : "envs:rename-save");
    render("environments");
  }

  async function removeEnvironment(name: string): Promise<void> {
    if (!envCanOpen()) return;
    const mapped = mappingsTo(name, openRepositories());
    const yes = await confirmDialog({
      part: "environments",
      title: T.removeEnvironmentTitle(name),
      body: T.removeEnvironmentBody(name, mapped),
      confirm: T.remove,
    });
    if (!yes) return;
    envUi.rowErrors.delete(name);
    envUi.pending = "remove";
    envUi.removing = name;
    render("environments");
    const current = await freshEnvironments();
    if (current.ok && !current.value.some((e) => e.name === name)) {
      envUi.pending = undefined;
      envUi.removing = undefined;
      envUi.message = T.environmentGone(name);
      await reload("environments");
      return;
    }
    const result = current.ok ? await writeEnvironments(listWithout(current.value, name)) : current;
    envUi.pending = undefined;
    envUi.removing = undefined;
    if (result.ok) {
      data.environments = { value: result.value };
      announce("environments", T.environmentRemoved(name));
      focus("envs:add");
      render("environments");
      await reload("environments");
      return;
    }
    envUi.rowErrors.set(name, result.error.message);
    focus(`envs:remove:${name}`);
    render("environments");
  }

  function renderEnvironments(): Node[] {
    const out: Node[] = [el("p", "settings-note", T.environmentsIntro)];
    const open = openWorkspace();
    if (open !== undefined)
      out.push(el("p", "settings-note", T.environmentsWorkspace(trackerLabel(open))));
    const message = statusLine(
      envUi.message === "" ? undefined : { text: envUi.message, error: false },
    );
    message.dataset["testid"] = "environments-message";
    out.push(message);
    const state = loadState(data.environments, "environments");
    if (state !== "ready") return [...out, ...state];
    out.push(...reloadError("environments", data.environments.error));
    if (envUi.add !== undefined) out.push(renderAddEnvironment(envUi.add));
    else {
      const add = makeButton(
        T.addEnvironment,
        () => {
          if (!envCanOpen()) return;
          envUi.add = { name: "", status: undefined, pending: false };
          envUi.message = "";
          focus("envs:add:name");
          render("environments");
        },
        { kind: "primary", k: "envs:add" },
      );
      add.disabled = !envCanOpen();
      out.push(add);
    }
    const names = envNames();
    if (names.length === 0) {
      out.push(emptyState(T.environmentsEmptyTitle, T.environmentsEmptyBody));
    } else {
      const section = el("section", "settings-tracker-card");
      const title = el("h4", undefined, T.promotionOrder);
      title.id = uid("order");
      section.setAttribute("aria-labelledby", title.id);
      section.dataset["testid"] = "environments-order";
      section.append(title, el("p", "settings-note", T.promotionOrderHint));
      const ol = el("ol", "settings-tracker-envs");
      const canMove =
        envUi.pending === undefined && envUi.add === undefined && envUi.renaming === undefined;
      names.forEach((name, index) => {
        ol.append(renderEnvironmentRow(name, index, names.length, canMove));
      });
      section.append(ol);
      if (orderUnsaved()) section.append(el("p", "settings-tracker-warn", T.orderUnsaved));
      const actions = el("div", "settings-tracker-actions");
      const save = makeButton(
        envUi.pending === "order" ? T.saving : T.saveOrder,
        () => void saveOrder(),
        { kind: "primary", k: "envs:save-order" },
      );
      save.disabled =
        envUi.pending !== undefined || envUi.add !== undefined || envUi.renaming !== undefined;
      const cancel = makeButton(T.cancel, () => {
        envUi.draft = undefined;
        envUi.orderStatus = undefined;
        render("environments");
      });
      cancel.disabled = envUi.pending !== undefined || !orderUnsaved();
      const status = statusLine(envUi.orderStatus);
      status.dataset["testid"] = "environments-order-status";
      actions.append(save, cancel, status);
      section.append(actions);
      out.push(section);
    }
    return out;
  }

  function renderEnvironmentRow(
    name: string,
    index: number,
    count: number,
    canMove: boolean,
  ): HTMLElement {
    const li = el("li", "settings-tracker-env-row");
    li.dataset["environmentName"] = name;
    const renaming = envUi.renaming;
    if (renaming !== undefined && renaming.name === name) {
      li.append(renderRenameEnvironment(renaming));
      return li;
    }
    const position = el("span", "settings-tracker-pos", `${index + 1}.`);
    position.setAttribute("aria-hidden", "true");
    li.append(position, ltr(el("strong", "settings-tracker-env", name)));
    const env = data.environments.value?.find((e) => e.name === name);
    if (env?.color !== undefined) {
      // Painted only when CSS reads it as a colour; the name is shown either way.
      if (isCssColor(env.color)) {
        const swatch = el("span", "settings-tracker-swatch");
        swatch.style.backgroundColor = env.color;
        swatch.setAttribute("aria-hidden", "true");
        li.append(swatch);
      }
      li.append(ltr(el("span", "settings-note", env.color)));
    }
    li.append(el("span", "spacer"));
    const up = makeButton("↑", () => moveEnvironment(index, -1), {
      aria: T.moveUp(name),
      k: `envs:move:${name}:up`,
    });
    up.title = T.moveUpTitle;
    up.disabled = index === 0 || !canMove;
    const down = makeButton("↓", () => moveEnvironment(index, 1), {
      aria: T.moveDown(name),
      k: `envs:move:${name}:down`,
    });
    down.title = T.moveDownTitle;
    down.disabled = index === count - 1 || !canMove;
    const removing = envUi.removing === name;
    const rename = makeButton(
      T.rename,
      () => {
        if (!envCanOpen()) return;
        envUi.renaming = { name, value: name, status: undefined, pending: false };
        envUi.message = "";
        focus("envs:rename-box");
        render("environments");
      },
      { aria: T.renameNamed(name), k: `envs:rename:${name}` },
    );
    rename.disabled = !envCanOpen() || removing;
    const remove = makeButton(
      removing ? T.removing : T.remove,
      () => void removeEnvironment(name),
      { aria: T.removeNamed(name), k: `envs:remove:${name}` },
    );
    remove.disabled = !envCanOpen() || removing;
    li.append(up, down, rename, remove);
    const refusal = envUi.rowErrors.get(name);
    li.append(statusLine(refusal === undefined ? undefined : { text: refusal, error: true }));
    return li;
  }

  function renderRenameEnvironment(state: NonNullable<typeof envUi.renaming>): HTMLElement {
    const form = el("form", "settings-tracker-inline-form");
    form.noValidate = true;
    form.setAttribute("aria-label", T.renameNamed(state.name));
    form.append(
      textField({
        k: "envs:rename-box",
        label: T.newNameFor(state.name),
        value: state.value,
        ltr: true,
        hint: T.renameEnvironmentHint(state.name),
        disabled: state.pending,
        onInput: (value) => {
          state.value = value;
        },
        ...(state.error === undefined ? {} : { error: state.error }),
      }),
    );
    form.append(
      cardFooter(
        state.pending,
        "envs:rename-save",
        () => {
          envUi.renaming = undefined;
          focus(`envs:rename:${state.name}`);
          render("environments");
        },
        state.status,
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void renameEnvironment();
    });
    return form;
  }

  function renderAddEnvironment(state: NonNullable<typeof envUi.add>): HTMLElement {
    const form = el("form", "settings-tracker-card");
    form.noValidate = true;
    const title = el("h4", undefined, T.addEnvironment);
    title.id = uid("eadd");
    form.setAttribute("aria-labelledby", title.id);
    form.append(title, el("p", "settings-note", T.addEnvironmentDescription));
    form.append(
      textField({
        k: "envs:add:name",
        label: T.environmentName,
        hint: T.environmentNameHint,
        value: state.name,
        ltr: true,
        disabled: state.pending,
        onInput: (value) => {
          state.name = value;
        },
        ...(state.error === undefined ? {} : { error: state.error }),
      }),
    );
    form.append(
      cardFooter(
        state.pending,
        "envs:add:save",
        () => {
          envUi.add = undefined;
          focus("envs:add");
          render("environments");
        },
        state.status,
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void addEnvironment();
    });
    return form;
  }

  // --- Workspaces -----------------------------------------------------------------------------
  async function workspaceWrite(run: () => Promise<void>): Promise<void> {
    if (wsUi.pending) {
      wsUi.error = T.workspaceBusy;
      render("workspaces");
      return;
    }
    wsUi.pending = true;
    wsUi.error = "";
    announce("workspaces", "");
    render("workspaces");
    try {
      await run();
    } finally {
      wsUi.pending = false;
      // After every write, success or failure, the lists reload.
      await reload("workspaces");
    }
  }

  const createWorkspace = (): Promise<void> =>
    workspaceWrite(async () => {
      const name = wsUi.create;
      const result = await call(() => api.trackerCreateWorkspace(name));
      if (result.ok) {
        wsUi.create = "";
        wsUi.creating = false;
        announce("workspaces", T.workspaceCreated(result.value.name));
      } else wsUi.error = result.error.message;
    });

  const renameWorkspace = (id: string, name: string): Promise<void> =>
    workspaceWrite(async () => {
      const result = await call(() => api.trackerRenameWorkspace(id, name));
      if (result.ok) announce("workspaces", T.workspaceRenamed(result.value.name));
      else wsUi.error = result.error.message;
      focus([`ws:rename:${id}`, "ws:menu"]);
    });

  async function deleteWorkspace(workspace: Tracker.Workspace): Promise<void> {
    if (wsUi.pending) return;
    const workspaces = data.workspaces.value ?? [];
    wsUi.error = "";
    announce("workspaces", "");
    const contents = await call(() => api.trackerGetWorkspaceContents(workspace.id));
    if (!contents.ok) {
      wsUi.error = contents.error.message;
      render("workspaces");
      return;
    }
    const block = workspaceDeleteBlock(workspace.id, workspaces, contents.value);
    if (block !== null) {
      wsUi.error = T.cantDelete(trackerLabel(workspace), block);
      render("workspaces");
      return;
    }
    const yes = await confirmDialog({
      part: "workspaces",
      title: T.deleteWorkspaceTitle(trackerLabel(workspace)),
      body: [T.deleteWorkspaceBody(trackerLabel(workspace), contents.value.features)],
      confirm: T.deleteWorkspace,
      destructive: true,
    });
    if (!yes) return;
    const wasOpen = openWorkspace()?.id === workspace.id;
    const fallback = workspaces[0];
    const deletedLabel = trackerLabel(workspace);
    const fallbackLabel = fallback === undefined ? "" : trackerLabel(fallback);
    await workspaceWrite(async () => {
      const result = await call(() => api.trackerDeleteWorkspace(workspace.id));
      if (!result.ok) {
        wsUi.error = result.error.message;
        return;
      }
      if (!wasOpen) {
        announce("workspaces", T.workspaceDeleted(deletedLabel));
        return;
      }
      // The open one went: open the default (stored as null, PT workspace-display).
      const opened = await call(() => api.trackerUpdateSettings({ openWorkspaceId: null }));
      if (opened.ok) announce("workspaces", T.workspaceDeletedOpened(deletedLabel, fallbackLabel));
      else wsUi.error = T.workspaceDeletedOpenFailed(deletedLabel, opened.error.message);
    });
  }

  /** Opens another tracker, stored as null for the first one (PT workspace-display). */
  const pickTracker = (id: string): Promise<void> =>
    workspaceWrite(async () => {
      const first = data.workspaces.value?.[0]?.id;
      wsUi.renaming = undefined;
      wsUi.linking = false;
      focus("ws:pick");
      const result = await call(() =>
        api.trackerUpdateSettings({ openWorkspaceId: id === first ? null : id }),
      );
      if (!result.ok) wsUi.error = result.error.message;
    });

  const linkTracker = (workspace: Tracker.Workspace, projectKey: string | null): Promise<void> =>
    workspaceWrite(async () => {
      const options = trackerOptions(data.workspaces.value ?? [], data.projects);
      const before = options.find((o) => o.workspaceId === workspace.id)?.label ?? workspace.name;
      const result = await call(() => api.trackerLinkWorkspaceProject(workspace.id, projectKey));
      if (!result.ok) {
        wsUi.error = result.error.message;
        return;
      }
      wsUi.linking = false;
      if (projectKey === null) announce("workspaces", T.unlinked(before));
      else {
        const name = data.projects?.find((p) => p.key === projectKey)?.name ?? projectKey;
        announce("workspaces", T.linked(name));
      }
      focus([projectKey === null ? "ws:link" : "ws:unlink", "ws:menu"]);
    });

  function renderWorkspaces(): Node[] {
    const out: Node[] = [el("p", "settings-note", T.workspacesIntro)];
    const state = loadState(data.workspaces, "workspaces");
    if (state !== "ready") return [...out, ...state];
    out.push(...reloadError("workspaces", data.workspaces.error));
    const workspaces = data.workspaces.value ?? [];
    const open = openWorkspace();
    const linking = wsUi.linking && open !== undefined && open.projectKey === undefined;
    // A linked tracker is named by its project, so only an unlinked one is renamed (from the menu).
    let renameItem: HTMLButtonElement | undefined;
    if (open !== undefined && open.projectKey === undefined && wsUi.renaming?.id !== open.id) {
      renameItem = makeButton(
        `✎ ${T.rename}`,
        () => {
          if (wsUi.pending) return;
          wsUi.renaming = { id: open.id, name: open.name, value: open.name };
          focus("ws:rename-box");
          render("workspaces");
        },
        { aria: T.renameNamed(open.name), k: `ws:rename:${open.id}` },
      );
      renameItem.disabled = wsUi.pending;
    }
    out.push(
      ...renderTrackerPicker({
        el,
        makeButton,
        T,
        options: trackerOptions(workspaces, data.projects),
        openId: open?.id,
        projectRemovedLabel: T.projectRemoved,
        linkable: linkableProjects(data.projects ?? [], workspaces),
        linking,
        pending: wsUi.pending,
        menuOpen: wsUi.menuOpen,
        extraItems: renameItem === undefined ? [] : [renameItem],
        onToggleMenu: (menuOpen, how) => {
          wsUi.menuOpen = menuOpen;
          if (how === "escape") focus("ws:menu");
          else if (how === "key" && menuOpen) {
            focus([`ws:rename:${open?.id ?? ""}`, "ws:link", "ws:unlink", "ws:delete"]);
          }
          render("workspaces");
        },
        deleteUnknown: data.repositories.value === undefined,
        deleteBlock:
          open === undefined || data.repositories.value === undefined
            ? null
            : workspaceDeleteBlock(open.id, workspaces, {
                repositories: (data.repositories.value ?? []).filter(
                  (r) => r.workspaceId === open.id,
                ).length,
                features: 0,
              }),
        onPick: (id) => void pickTracker(id),
        onStartLink: () => {
          if (wsUi.pending) return;
          wsUi.linking = true;
          focus("ws:link-pick");
          render("workspaces");
        },
        onCancelLink: () => {
          wsUi.linking = false;
          focus(["ws:link", "ws:menu"]);
          render("workspaces");
        },
        onLink: (key) => {
          if (open !== undefined) void linkTracker(open, key);
        },
        onUnlink: () => {
          if (open !== undefined) void linkTracker(open, null);
        },
        onDelete: () => {
          if (open !== undefined) void deleteWorkspace(open);
        },
      }),
    );
    const renaming = wsUi.renaming;
    if (open !== undefined && open.projectKey === undefined && renaming?.id === open.id) {
      out.push(renderRenameWorkspace(renaming));
    }
    const create = el("form", "settings-tracker-inline-form");
    create.noValidate = true;
    const input = el("input");
    input.type = "text";
    input.id = uid("wsnew");
    input.autocomplete = "off";
    input.value = wsUi.create;
    input.dataset["k"] = "ws:create";
    input.addEventListener("input", () => {
      wsUi.create = input.value;
    });
    const label = el("label", "settings-tracker-caption", T.newTracker);
    label.htmlFor = input.id;
    const submit = makeButton(`+ ${T.create}`, () => {}, {
      kind: "primary",
      submit: true,
      k: "ws:create-submit",
    });
    submit.disabled = wsUi.pending;
    create.append(label, input, submit);
    create.addEventListener("submit", (event) => {
      event.preventDefault();
      void createWorkspace();
    });
    // "Set up by hand" shows it; kept in the page while hidden so what was typed survives.
    const createBox = el("div", "tkr-create");
    createBox.hidden = !wsUi.creating;
    createBox.append(create);
    out.push(createBox);
    const error = statusLine(wsUi.error === "" ? undefined : { text: wsUi.error, error: true });
    error.dataset["testid"] = "workspaces-error";
    out.push(error);
    return out;
  }

  function renderRenameWorkspace(state: NonNullable<typeof wsUi.renaming>): HTMLElement {
    const form = el("form", "settings-tracker-inline-form");
    form.noValidate = true;
    form.setAttribute("aria-label", T.renameNamed(state.name));
    const input = el("input");
    input.type = "text";
    input.id = uid("wsren");
    input.value = state.value;
    input.dataset["k"] = "ws:rename-box";
    input.addEventListener("input", () => {
      state.value = input.value;
    });
    const label = el("label", "settings-tracker-caption sr-only", T.newNameFor(state.name));
    label.htmlFor = input.id;
    const save = makeButton(T.save, () => {}, { kind: "primary", submit: true });
    save.disabled = wsUi.pending;
    const cancel = makeButton(T.cancel, () => {
      wsUi.renaming = undefined;
      focus([`ws:rename:${state.id}`, "ws:menu"]);
      render("workspaces");
    });
    form.append(label, input, save, cancel);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      // Closes at once whatever the outcome; errors show in the screen's error line (PT).
      wsUi.renaming = undefined;
      void renameWorkspace(state.id, state.value);
    });
    return form;
  }

  // --- loading --------------------------------------------------------------------------------
  const settle = <T>(slot: Loaded<T>, result: Result<T>): Loaded<T> =>
    result.ok
      ? { value: result.value }
      : { ...(slot.value === undefined ? {} : { value: slot.value }), error: result.error.message };

  async function loadOnce(): Promise<void> {
    const [settings, overrides, workspaces, profiles, repositories, sync, gh] = await Promise.all([
      call(() => api.trackerGetSettings()),
      call(() => api.trackerGetApprovalOverrides()),
      call(() => api.trackerListWorkspaces()),
      call(() => api.trackerListAccountProfiles()),
      call(() => api.trackerListRepositories()),
      call(() => api.trackerGetAllSyncStatus()),
      call(() => api.trackerGhStatus()),
    ]);
    data.settings = settle(data.settings, settings);
    data.overrides = settle(data.overrides, overrides);
    data.workspaces = settle(data.workspaces, workspaces);
    data.profiles = settle(data.profiles, profiles);
    data.repositories = settle(data.repositories, repositories);
    if (sync.ok) data.sync = sync.value;
    if (gh.ok) data.gh = gh.value;
    else if (data.gh === undefined) data.gh = { error: gh.error.message };
    const environments = await freshEnvironments();
    data.environments = settle(data.environments, environments);
    // Opening the screen reads the stored checks and token states; it never runs a check.
    await Promise.all([
      ...(data.profiles.value ?? []).map(async (profile) => {
        const has = await call(() => api.trackerHasProfileToken(profile.id));
        data.tokens.set(profile.id, has.ok ? { stored: has.value } : { error: has.error.message });
      }),
      ...(data.repositories.value ?? []).map(async (repo) => {
        const check = await call(() => api.trackerGetRepositoryAccessCheck(repo.id));
        data.checks.set(repo.id, check.ok ? (check.value ?? null) : { error: check.error.message });
      }),
      // Re-read every time: a project added or re-pointed since is offered at once.
      (async () => {
        if (api.collabProjects === undefined) return;
        try {
          data.projects = await api.collabProjects();
        } catch {
          // The list read last stands.
        }
      })(),
    ]);
    if (data.settings.value !== undefined) openCards(data.settings.value);
    if (data.overrides.value !== undefined) openOverrides(data.overrides.value);
    dropStaleForms();
    // An environment list from another workspace, or names changed, leaves no stale draft.
    if (
      envUi.draft !== undefined &&
      !sameMembers(envUi.draft, namesOf(data.environments.value ?? []))
    ) {
      envUi.draft = undefined;
      envUi.orderStatus = { text: T.orderReset, error: true };
    }
  }

  let loading: Promise<void> | undefined;
  let again = false;
  let everything = false;
  const forced = new Set<Part>();
  /** Loads (coalescing calls made meanwhile), then draws what changed, or everything. */
  function load(opts: { part?: Part; all?: boolean }): Promise<void> {
    if (opts.part !== undefined) forced.add(opts.part);
    if (opts.all === true) everything = true;
    if (loading !== undefined) {
      again = true;
      return loading;
    }
    loading = (async () => {
      do {
        again = false;
        await loadOnce();
      } while (again);
      const all = everything;
      const acted = new Set(forced);
      everything = false;
      forced.clear();
      if (all) renderAll();
      else renderChanged(acted);
    })().finally(() => {
      loading = undefined;
    });
    return loading;
  }
  /** After an action in `part` (always redrawn), or a push from the tracker (no part). */
  const reload = (part?: Part): Promise<void> => load(part === undefined ? {} : { part });

  /** Opens a tracker (stored as null for the first one) and redraws everything. */
  async function openById(id: string): Promise<void> {
    const first = data.workspaces.value?.[0]?.id;
    const opened = await call(() =>
      api.trackerUpdateSettings({ openWorkspaceId: id === first ? null : id }),
    );
    wsUi.error = opened.ok ? "" : opened.error.message;
    await load({ all: true });
    if (opened.ok) headings.get("workspaces")?.focus();
  }

  // A click anywhere else closes the ⋯ menu. The path is read at dispatch, so a click on the
  // button itself (which redraws it away) still counts as inside.
  document.addEventListener("click", (event) => {
    if (!host.isConnected || !wsUi.menuOpen) return;
    const inside = event
      .composedPath()
      .some((n) => n instanceof Element && n.classList.contains("tkr-menu-wrap"));
    if (inside) return;
    wsUi.menuOpen = false;
    render("workspaces");
  });

  renderAll();
  api.onTrackerChanged(() => void reload());
  void reload();
  return {
    reload: () => {
      resetUi();
      return load({ all: true });
    },
    open: async (request) => {
      if ("workspaceId" in request) {
        activeTab = "overview";
        await openById(request.workspaceId);
        return;
      }
      profilesUi.note = MESSAGES.projectTrackerUi(language).addProfileFirst(request.addProfileFor);
      if (profilesUi.form === undefined && !profilesBusy()) {
        profilesUi.form = {
          mode: "add",
          form: emptyProfileForm(),
          errors: {},
          status: undefined,
          pending: false,
          gh: { asking: false },
        };
      }
      focus("profiles:form:label");
      render("profiles");
    },
  };
}
