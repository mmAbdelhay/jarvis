// The members' inline "Link a branch" form (PT components/feature/members/link-branch-form.vue;
// catalog §4.5.10): a searchable list of the open workspace's unassigned branches, the role
// (main, env copy, stack) with each role's fields, PT's checks and core's refusals next to the
// field they name. Picks no longer offered (a reload unlinked a parent) are reset, so a hidden
// choice is never sent. Nodes are made once; the branch list is keyed, so focus stays put.
import type {
  FeatureDetail,
  MemberRole,
  TrackerError,
  UnassignedBranch,
} from "@jarvis/core/tracker";
import { el, ltr } from "./dom.js";
import { createErrorState } from "./feedback.js";
import {
  button,
  type Keyed,
  LINK_KEY,
  type FeatureWriteError,
  type PartContext,
  placeChildren,
  setButton,
  setLine,
  syncKeyed,
  uid,
} from "./feature-parts.js";
import {
  firstLinkError,
  LINK_ROLES,
  type LinkChoice,
  type LinkErrors,
  type LinkField,
  linkFieldOf,
  roleLabel,
  roleOptions,
  sameRepositoryBranches,
  searchBranches,
  validateLink,
} from "./lib/feature/member-link.js";

/** The open workspace's unassigned branches (PT unassigned store), read by the screen. */
export type UnassignedState = {
  branches(): readonly UnassignedBranch[];
  loading(): boolean;
  /** Why the last read failed; it stays until the next one settles. */
  error(): TrackerError | undefined;
  /** True once a read worked. */
  loaded(): boolean;
  load(): Promise<void>;
};

export type LinkFormPart = {
  readonly element: HTMLFormElement;
  /** Clears the last link error and reads the branches (PT onMounted). */
  opened(): void;
  update(detail: FeatureDetail, environmentNames: readonly string[]): void;
};

const SKELETON_LINES = 3;

const branchKey = (branch: { repositoryId: string; name: string }): string =>
  JSON.stringify([branch.repositoryId, branch.name]);

export function createLinkForm(
  context: PartContext,
  unassigned: UnassignedState,
  handlers: { linked(): void; cancel(): void },
): LinkFormPart {
  const { F, corrections, language } = context;
  let detail: FeatureDetail | undefined;
  let environmentNames: readonly string[] = [];
  let search = "";
  let chosenKey: string | null = null;
  let choice: LinkChoice = { role: "main", parent: "", forEnvironment: "", source: "" };
  let checked: LinkErrors = {};
  let shownError: FeatureWriteError | null = null;

  const element = el("form", "tracker-feature-link");
  element.dataset.testid = "link-branch-form";
  element.setAttribute("aria-label", F.linkForm);
  element.noValidate = true;

  const errorIds: Record<LinkField, string> = {
    branch: uid("link-branch-error"),
    role: uid("link-role-error"),
    parent: uid("link-parent-error"),
    forEnvironment: uid("link-environment-error"),
    source: uid("link-source-error"),
  };
  const fieldError = (field: LinkField): HTMLParagraphElement => {
    const line = el("p", "tracker-feature-field-error");
    line.id = errorIds[field];
    line.dataset.testid = `link-branch-error-${field}`;
    return line;
  };

  // Search.
  const searchInput = el("input", "tracker-input");
  searchInput.type = "search";
  searchInput.id = uid("link-search");
  searchInput.dataset.testid = "link-branch-search";
  searchInput.addEventListener("input", () => {
    search = searchInput.value;
    draw();
  });
  const searchLabel = el("label", "tracker-feature-field");
  searchLabel.htmlFor = searchInput.id;
  searchLabel.append(el("span", "tracker-feature-field-label", F.findBranch), searchInput);

  // The list and its load states.
  const listSlot = el("div", "tracker-feature-link-list");
  const loadErrorSlot = el("div");
  loadErrorSlot.dataset.testid = "link-branch-load-error";
  let loadErrorKey: string | undefined;
  const loadingBox = el("div", "tracker-feature-skeletons");
  loadingBox.dataset.testid = "link-branch-loading";
  loadingBox.append(el("span", "sr-only", F.loadingUnassigned));
  for (let line = 0; line < SKELETON_LINES; line += 1) {
    loadingBox.append(el("div", "tracker-skeleton tracker-skeleton--line"));
  }
  const none = el("p", "tracker-feature-muted");
  none.dataset.testid = "link-branch-none";
  const branchSet = el("fieldset", "tracker-feature-fieldset tracker-feature-link-branches");
  branchSet.append(el("legend", "sr-only", F.unassignedBranches));
  const branchRows = el("div", "tracker-feature-link-options");
  branchSet.append(branchRows);
  const branchName = uid("link-branch");
  const options = new Map<string, Keyed>();
  const branchError = fieldError("branch");
  const onlyNote = el("p", "tracker-feature-note", F.onlyUnassigned);

  // Role.
  const roleSet = el("fieldset", "tracker-feature-fieldset");
  roleSet.append(el("legend", "tracker-feature-field-label", F.role));
  const roleRow = el("div", "tracker-feature-choices");
  const roleName = uid("link-role");
  const roleInputs = new Map<
    MemberRole,
    { label: HTMLLabelElement; radio: HTMLInputElement; reason: HTMLElement }
  >();
  for (const role of LINK_ROLES) {
    const radio = el("input", "tracker-filter-checkbox");
    radio.type = "radio";
    radio.name = roleName;
    radio.id = `${roleName}-${role}`;
    radio.value = role;
    radio.dataset.testid = `link-role-${role}`;
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      choice = { ...choice, role };
      checked = {};
      draw();
    });
    const reason = el("span", "sr-only");
    reason.dataset.testid = "link-role-unavailable";
    const label = el("label", "tracker-filter-check");
    label.htmlFor = radio.id;
    label.append(radio, document.createTextNode(roleLabel(role, language)));
    roleInputs.set(role, { label, radio, reason });
    roleRow.append(label);
  }
  const roleHint = el("p", "tracker-feature-note", F.stackHint);
  roleHint.dataset.testid = "link-role-hint";
  const roleError = fieldError("role");
  roleSet.append(roleRow, roleHint, roleError);

  // A select whose options follow a list of names, with "" for its placeholder.
  const select = (
    id: string,
    placeholder: string,
    onPick: (value: string) => void,
  ): { node: HTMLSelectElement; set(names: readonly string[], value: string): void } => {
    const node = el("select", "tracker-select");
    node.id = uid(id);
    node.dataset.testid = id;
    node.addEventListener("change", () => onPick(node.value));
    let key: string | undefined;
    return {
      node,
      set(names, value) {
        const next = JSON.stringify(names);
        if (next !== key) {
          key = next;
          const first = el("option", undefined, placeholder);
          first.value = "";
          node.replaceChildren(
            first,
            ...names.map((name) => {
              const option = el("option", undefined, name);
              option.value = name;
              option.dir = "ltr";
              return option;
            }),
          );
        }
        if (node.value !== value) node.value = value;
      },
    };
  };
  const field = (label: string, control: HTMLElement, error: HTMLElement, help?: string) => {
    const box = el("div", "tracker-feature-field-box");
    const wrap = el("label", "tracker-feature-field");
    wrap.htmlFor = control.id;
    wrap.append(el("span", "tracker-feature-field-label", label), control);
    box.append(wrap);
    if (help !== undefined) box.append(el("p", "tracker-feature-note", help));
    box.append(error);
    return box;
  };

  const parent = select("link-parent", F.pickABranch, (value) => {
    choice = { ...choice, parent: value };
    draw();
  });
  parent.node.setAttribute("aria-required", "true");
  const parentError = fieldError("parent");
  const parentBox = field(F.buildsOn, parent.node, parentError, F.buildsOnHelp);
  const environment = select("link-environment", F.notSet, (value) => {
    choice = { ...choice, forEnvironment: value };
    draw();
  });
  const environmentError = fieldError("forEnvironment");
  const environmentBox = field(F.madeFor, environment.node, environmentError);
  const source = select("link-source", F.notSet, (value) => {
    choice = { ...choice, source: value };
    draw();
  });
  const sourceError = fieldError("source");
  const sourceBox = field(F.copies, source.node, sourceError);
  const copyFields = el("div", "tracker-feature-choices");
  const roleFields = el("div", "tracker-feature-link-fields");

  const submit = button(F.link, { className: "tracker-btn--primary" });
  submit.type = "submit";
  submit.dataset.testid = "link-branch-submit";
  const cancel = button(F.cancel, { className: "tracker-btn--ghost" });
  cancel.dataset.testid = "link-branch-cancel";
  cancel.addEventListener("click", () => handlers.cancel());
  // Always present so screen readers announce the error appearing.
  const general = el("p", "tracker-feature-error-line");
  general.dataset.testid = "link-branch-error";
  general.setAttribute("role", "status");
  const actions = el("div", "tracker-feature-actions");
  actions.append(submit, cancel, general);

  element.append(searchLabel, listSlot, branchError, onlyNote, roleSet, roleFields, actions);
  element.addEventListener("submit", (event) => {
    event.preventDefault();
    void onSubmit();
  });

  const repositoryLabel = (id: string): string => context.repositoryName(id);
  const matches = (): UnassignedBranch[] =>
    searchBranches(unassigned.branches(), search, repositoryLabel);
  // A choice the search hides can't be linked by accident.
  const chosen = () =>
    matches().find(({ branch }) => branchKey(branch) === chosenKey)?.branch ?? null;
  const writeError = (): FeatureWriteError | null => corrections.errorFor(LINK_KEY);
  const errors = (): LinkErrors => {
    const error = writeError();
    const at = error === null ? null : linkFieldOf(error.error, choice);
    return at === null || error === null ? checked : { ...checked, [at]: error.message };
  };

  const radioIn = (fieldset: HTMLFieldSetElement): HTMLInputElement | null =>
    fieldset.isConnected
      ? (fieldset.querySelector<HTMLInputElement>("input:checked:not(:disabled)") ??
        fieldset.querySelector<HTMLInputElement>("input:not(:disabled)"))
      : null;
  const controlOf = (at: LinkField): HTMLElement | null => {
    switch (at) {
      case "branch":
        // With no branch listed, the search is the way to find one.
        return radioIn(branchSet) ?? searchInput;
      case "role":
        return radioIn(roleSet);
      case "parent":
        return parent.node;
      case "forEnvironment":
        return environment.node;
      case "source":
        return source.node;
    }
  };
  const focusFirstError = (): void => {
    const at = firstLinkError(errors());
    if (at !== null) controlOf(at)?.focus();
  };

  async function onSubmit(): Promise<void> {
    const branch = chosen();
    checked = validateLink(branch, choice, language);
    if (Object.keys(checked).length > 0 || branch === null) {
      draw();
      focusFirstError();
      return;
    }
    if (await corrections.link(branch, choice)) handlers.linked();
  }

  function optionRow(entry: UnassignedBranch): Keyed {
    const { branch } = entry;
    const key = branchKey(branch);
    const radio = el("input", "tracker-filter-checkbox");
    radio.type = "radio";
    radio.name = branchName;
    radio.id = uid("link-option");
    radio.value = key;
    radio.dataset.k = `branch:${key}`;
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      chosenKey = key;
      checked = {};
      draw();
    });
    const label = el("label", "tracker-feature-link-option");
    label.dataset.testid = "link-branch-option";
    label.dataset.branch = branch.name;
    label.htmlFor = radio.id;
    label.append(
      radio,
      ltr("tracker-feature-muted", repositoryLabel(branch.repositoryId)),
      ltr("tracker-feature-branch", branch.name),
    );
    return {
      node: label,
      key: JSON.stringify([key, repositoryLabel(branch.repositoryId)]),
      update() {
        radio.checked = chosenKey === key;
      },
    };
  }

  const describe = (control: HTMLElement, at: LinkField, shown: LinkErrors): void => {
    if (shown[at] === undefined) {
      control.removeAttribute("aria-describedby");
      control.removeAttribute("aria-invalid");
    } else {
      control.setAttribute("aria-describedby", errorIds[at]);
      if (control instanceof HTMLSelectElement) control.setAttribute("aria-invalid", "true");
    }
  };

  function drawList(): void {
    const firstLoad = !unassigned.loaded();
    const loadError = unassigned.error();
    if (loadError !== undefined && firstLoad) {
      const key = `${loadError.kind}:${loadError.message}`;
      if (key !== loadErrorKey) {
        loadErrorKey = key;
        loadErrorSlot.replaceChildren(
          createErrorState({
            error: loadError,
            title: F.unassignedFailed,
            onRetry: () => void unassigned.load(),
            language,
          }),
        );
      }
      placeChildren(listSlot, [loadErrorSlot]);
      return;
    }
    loadErrorKey = undefined;
    if (unassigned.loading() && firstLoad) {
      placeChildren(listSlot, [loadingBox]);
      return;
    }
    const found = matches();
    if (found.length === 0) {
      setLine(none, unassigned.branches().length === 0 ? F.everyBranchPlaced : F.noBranchMatches);
      placeChildren(listSlot, [none]);
      return;
    }
    syncKeyed(branchRows, options, found, {
      id: ({ branch }) => branchKey(branch),
      key: ({ branch }) =>
        JSON.stringify([branchKey(branch), repositoryLabel(branch.repositoryId)]),
      make: optionRow,
    });
    placeChildren(listSlot, [branchSet]);
  }

  function draw(): void {
    const shown = detail;
    if (shown === undefined) return;
    const pending = corrections.isPending(LINK_KEY);
    const branch = chosen();
    const roles = roleOptions(shown.members, branch, language);
    const others = branch === null ? [] : sameRepositoryBranches(shown.members, branch);
    // Picks no longer offered (another branch, or a reload that unlinked one) are reset.
    const available = roles.find(({ role }) => role === choice.role);
    if (available?.unavailable !== null) choice = { ...choice, role: "main" };
    if (!others.includes(choice.parent)) choice = { ...choice, parent: "" };
    if (!others.includes(choice.source)) choice = { ...choice, source: "" };

    searchInput.disabled = pending;
    branchSet.disabled = pending;
    roleSet.disabled = pending;
    drawList();

    for (const option of roles) {
      const entry = roleInputs.get(option.role);
      if (entry === undefined) continue;
      entry.radio.checked = choice.role === option.role;
      entry.radio.disabled = option.unavailable !== null;
      entry.label.classList.toggle("tracker-feature-muted", option.unavailable !== null);
      if (option.unavailable === null) {
        entry.label.removeAttribute("title");
        entry.reason.remove();
      } else {
        entry.label.title = option.unavailable;
        setLine(entry.reason, F.unavailable(option.unavailable));
        if (!entry.reason.isConnected) entry.label.append(entry.reason);
      }
    }
    const hint = branch !== null && roles.some((option) => option.unavailable !== null);
    if (hint && !roleHint.isConnected) roleSet.insertBefore(roleHint, roleError);
    else if (!hint) roleHint.remove();

    parent.set(others, choice.parent);
    environment.set(environmentNames, choice.forEnvironment);
    source.set(others, choice.source);
    for (const control of [parent.node, environment.node, source.node]) control.disabled = pending;
    placeChildren(copyFields, [environmentBox, ...(others.length > 0 ? [sourceBox] : [])]);
    placeChildren(
      roleFields,
      choice.role === "stack" ? [parentBox] : choice.role === "env-copy" ? [copyFields] : [],
    );

    const shownErrors = errors();
    for (const [at, line] of [
      ["branch", branchError],
      ["role", roleError],
      ["parent", parentError],
      ["forEnvironment", environmentError],
      ["source", sourceError],
    ] as const) {
      setLine(line, shownErrors[at] ?? "");
      line.hidden = shownErrors[at] === undefined;
    }
    describe(branchSet, "branch", shownErrors);
    describe(roleSet, "role", shownErrors);
    describe(parent.node, "parent", shownErrors);
    describe(environment.node, "forEnvironment", shownErrors);
    describe(source.node, "source", shownErrors);
    const error = writeError();
    setLine(
      general,
      error !== null && linkFieldOf(error.error, choice) === null ? error.message : "",
    );

    setButton(submit, pending ? F.linking : F.link, corrections.isBusy());
    cancel.disabled = pending;
  }

  return {
    element,
    opened() {
      corrections.clearError(LINK_KEY);
      void unassigned.load();
      draw();
    },
    update(next, names) {
      detail = next;
      environmentNames = names;
      draw();
      const error = writeError();
      if (error !== null && error !== shownError) {
        shownError = error;
        focusFirstError();
      } else if (error === null) {
        shownError = null;
      }
    },
  };
}
