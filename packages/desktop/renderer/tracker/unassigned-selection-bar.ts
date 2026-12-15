// The selection bar and its two panels (PT components/unassigned/selection-bar.vue,
// create-feature-form.vue, link-feature-picker.vue; catalog §4.7): "N selected", Create feature
// and Link to a feature, each opening its panel (aria-expanded). Cancel closes the panel and hands
// focus back to the button that opened it. The create form prefills its title from the first
// selected branch when it opens; the picker searches the open workspace's active features and
// links only to a choice the search still shows. Panels are built when they open and updated in
// place after that, so typing and focus survive the screen's redraws.
import type { FeatureKind, FeatureSummary, TrackerError } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import { button, setButton, setLine } from "./feature-parts.js";
import { createErrorState } from "./feedback.js";
import { kindLabel } from "./lib/matrix/status-display.js";
import { describeSelection, searchFeatures } from "./lib/unassigned/unassigned-display.js";
import { unassignedUid } from "./unassigned-row.js";

type Language = "ar" | "en";

export type SelectionBarState = {
  count: number;
  /** A create or link runs. */
  pending: boolean;
  suggestedTitle: string;
  createError: string | null;
  features: readonly FeatureSummary[];
  featuresLoading: boolean;
  featuresError: TrackerError | undefined;
};

export type SelectionBarCallbacks = {
  create(title: string, kind: FeatureKind): void;
  link(featureId: string): void;
  /** The create form opened, so an old error is stale. */
  openCreate(): void;
  /** The picker opened or asked again, so the features are read. */
  loadFeatures(): void;
};

export type SelectionBar = {
  readonly element: HTMLElement;
  update(state: SelectionBarState): void;
  /** The bar left the page with the selection: its panel closes, as PT's unmount did. */
  reset(): void;
};

const KINDS: FeatureKind[] = ["feature", "bug", "hotfix"];
const SKELETON_LINES = 3;

type Panel = { element: HTMLElement; update(state: SelectionBarState): void };

export function createSelectionBar(
  language: Language,
  callbacks: SelectionBarCallbacks,
): SelectionBar {
  const U = MESSAGES.trackerUnassignedUi(language);
  let state: SelectionBarState | undefined;
  let open: "create" | "link" | null = null;
  let panel: Panel | undefined;

  const element = el("section", "tracker-unassigned-bar");
  element.dataset.testid = "selection-bar";
  element.setAttribute("aria-label", U.selectionLabel);
  const top = el("div", "tracker-unassigned-bar-top");
  const count = el("p", "tracker-unassigned-bar-count");
  count.dataset.testid = "selection-count";
  const openCreate = button(U.createFeature, {
    icon: "folder-plus",
    testid: "open-create-feature",
  });
  const openLink = button(U.linkToFeature, { icon: "link", testid: "open-link-feature" });
  top.append(count, openCreate, openLink);
  const slot = el("div", "tracker-unassigned-panel-slot");
  element.append(top, slot);

  const openers = { create: openCreate, link: openLink } as const;

  function toggle(next: "create" | "link"): void {
    open = open === next ? null : next;
    panel = undefined;
    if (open === "create") {
      callbacks.openCreate();
      // The screen dropped its error; the form drawn now must not show the one this bar holds.
      if (state !== undefined) state = { ...state, createError: null };
    }
    if (open === "link") callbacks.loadFeatures();
    draw();
  }
  openCreate.addEventListener("click", () => toggle("create"));
  openLink.addEventListener("click", () => toggle("link"));

  // Cancel removes the focused button with its panel; focus goes back to the one that opened it.
  function cancel(): void {
    const opened = open;
    open = null;
    panel = undefined;
    draw();
    if (opened !== null) openers[opened].focus();
  }

  function draw(): void {
    const current = state;
    if (current === undefined) return;
    setLine(count, describeSelection(current.count, language));
    for (const [name, opener] of Object.entries(openers) as Array<
      ["create" | "link", HTMLButtonElement]
    >) {
      const expanded = open === name;
      opener.setAttribute("aria-expanded", String(expanded));
      opener.classList.toggle("tracker-btn--secondary", expanded);
      setButton(opener, name === "create" ? U.createFeature : U.linkToFeature, current.pending);
    }
    if (open !== null && panel === undefined) {
      panel =
        open === "create"
          ? createForm(language, current, callbacks, cancel)
          : linkPicker(language, callbacks, cancel);
      slot.replaceChildren(panel.element);
    } else if (open === null && slot.firstChild !== null) {
      slot.replaceChildren();
    }
    panel?.update(current);
  }

  return {
    element,
    update(next) {
      state = next;
      draw();
    },
    reset() {
      open = null;
      panel = undefined;
      slot.replaceChildren();
    },
  };
}

function createForm(
  language: Language,
  initial: SelectionBarState,
  callbacks: SelectionBarCallbacks,
  cancel: () => void,
): Panel {
  const U = MESSAGES.trackerUnassignedUi(language);
  const form = el("form", "tracker-unassigned-panel");
  form.dataset.testid = "create-feature-form";
  form.setAttribute("aria-label", U.createLabel);
  form.noValidate = true;

  const field = el("div", "tracker-feature-field");
  const titleId = unassignedUid("title");
  const titleLabel = el("label", "tracker-feature-field-label", U.titleLabel);
  titleLabel.htmlFor = titleId;
  const title = el("input", "tracker-input");
  title.id = titleId;
  title.dataset.testid = "create-feature-title";
  title.setAttribute("aria-required", "true");
  title.value = initial.suggestedTitle;
  const titleError = el("p", "tracker-feature-field-error", U.enterTitle);
  titleError.id = unassignedUid("title-error");
  titleError.dataset.testid = "create-feature-title-error";
  let titleMissing = false;
  const showMissing = (): void => {
    titleError.hidden = !titleMissing;
    if (titleMissing) {
      title.setAttribute("aria-invalid", "true");
      title.setAttribute("aria-describedby", titleError.id);
      if (!titleError.isConnected) field.append(titleError);
    } else {
      title.removeAttribute("aria-invalid");
      title.removeAttribute("aria-describedby");
      titleError.remove();
    }
  };
  field.append(titleLabel, title);

  const kinds = el("fieldset", "tracker-feature-fieldset");
  kinds.append(el("legend", "tracker-feature-field-label", U.kindLabel));
  const choices = el("div", "tracker-feature-choices");
  const kindName = unassignedUid("kind");
  let kind: FeatureKind = "feature";
  for (const option of KINDS) {
    const label = el("label", "tracker-feature-link-option");
    const radio = el("input", "tracker-filter-checkbox");
    radio.type = "radio";
    radio.name = kindName;
    radio.value = option;
    radio.id = `${kindName}-${option}`;
    radio.dataset.testid = `create-feature-kind-${option}`;
    radio.checked = option === kind;
    radio.addEventListener("change", () => {
      if (radio.checked) kind = option;
    });
    label.htmlFor = radio.id;
    label.append(radio, el("span", undefined, kindLabel(option, language)));
    choices.append(label);
  }
  kinds.append(choices);

  const hint = el("p", "tracker-feature-note");
  const actions = el("div", "tracker-feature-actions");
  const submit = button(U.createFeature, {
    className: "tracker-btn--primary",
    testid: "create-feature-submit",
  });
  submit.type = "submit";
  const cancelButton = button(U.cancel, {
    className: "tracker-btn--ghost",
    testid: "create-feature-cancel",
  });
  cancelButton.addEventListener("click", cancel);
  // Always present so screen readers announce the error appearing.
  const error = el("p", "tracker-feature-error-line");
  error.dataset.testid = "create-feature-error";
  error.setAttribute("role", "status");
  actions.append(submit, cancelButton, error);
  form.append(field, kinds, hint, actions);

  let pending = initial.pending;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (pending) return;
    const trimmed = title.value.trim();
    titleMissing = trimmed === "";
    showMissing();
    if (!titleMissing) callbacks.create(trimmed, kind);
  });

  return {
    element: form,
    update(state) {
      pending = state.pending;
      if (title.disabled !== state.pending) title.disabled = state.pending;
      if (kinds.disabled !== state.pending) kinds.disabled = state.pending;
      setLine(hint, U.joinHint(state.count));
      setButton(submit, U.createFeature, state.pending);
      setButton(cancelButton, U.cancel, state.pending);
      setLine(error, state.createError ?? "");
    },
  };
}

function linkPicker(
  language: Language,
  callbacks: SelectionBarCallbacks,
  cancel: () => void,
): Panel {
  const U = MESSAGES.trackerUnassignedUi(language);
  const form = el("form", "tracker-unassigned-panel");
  form.dataset.testid = "link-feature-picker";
  form.setAttribute("aria-label", U.pickerLabel);

  const searchId = unassignedUid("search");
  const searchLabel = el("label", "tracker-feature-field");
  searchLabel.htmlFor = searchId;
  const search = el("input", "tracker-input");
  search.type = "search";
  search.id = searchId;
  search.dataset.testid = "link-feature-search";
  searchLabel.append(el("span", "tracker-feature-field-label", U.search), search);

  const body = el("div", "tracker-unassigned-picker-body");
  const errorSlot = el("div");
  let errorKey: string | undefined;
  const loadingBox = el("div", "tracker-feature-skeletons");
  loadingBox.dataset.testid = "link-feature-loading";
  loadingBox.append(el("span", "sr-only", U.featuresLoading));
  for (let line = 0; line < SKELETON_LINES; line += 1) {
    loadingBox.append(el("div", "tracker-skeleton tracker-skeleton--line"));
  }
  const none = el("p", "tracker-feature-muted");
  none.dataset.testid = "link-feature-none";
  const options = el("fieldset", "tracker-feature-fieldset tracker-unassigned-options");
  options.append(el("legend", "sr-only", U.activeFeatures));
  const optionList = el("div", "tracker-feature-link-options");
  options.append(optionList);
  let optionsKey: string | undefined;
  const optionName = unassignedUid("feature");

  const hint = el("p", "tracker-feature-note", U.linkHint);
  const actions = el("div", "tracker-feature-actions");
  const submit = button(U.linkSubmit(1), {
    className: "tracker-btn--primary",
    testid: "link-feature-submit",
  });
  submit.type = "submit";
  const cancelButton = button(U.cancel, {
    className: "tracker-btn--ghost",
    testid: "link-feature-cancel",
  });
  cancelButton.addEventListener("click", cancel);
  actions.append(submit, cancelButton);
  form.append(searchLabel, body, hint, actions);

  let chosen: string | null = null;
  let last: SelectionBarState | undefined;
  const matches = (): FeatureSummary[] => searchFeatures(last?.features ?? [], search.value);
  // A choice the search hides can't be linked to by accident.
  const chosenShown = (): boolean => matches().some(({ id }) => id === chosen);

  search.addEventListener("input", () => {
    if (last !== undefined) update(last);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (last?.pending !== false) return;
    if (chosen !== null && chosenShown()) callbacks.link(chosen);
  });

  function drawOptions(list: readonly FeatureSummary[], pending: boolean): void {
    const key = JSON.stringify(list.map(({ id, title }) => [id, title]));
    if (key !== optionsKey) {
      optionsKey = key;
      optionList.replaceChildren(
        ...list.map((feature) => {
          const label = el("label", "tracker-feature-link-option");
          label.dataset.testid = "link-feature-option";
          label.dataset.featureId = feature.id;
          const radio = el("input", "tracker-filter-checkbox");
          radio.type = "radio";
          radio.name = optionName;
          radio.value = feature.id;
          radio.id = `${optionName}-${feature.id}`;
          radio.checked = feature.id === chosen;
          radio.addEventListener("change", () => {
            if (radio.checked) {
              chosen = feature.id;
              if (last !== undefined) update(last);
            }
          });
          label.htmlFor = radio.id;
          label.append(
            radio,
            ltr("tracker-feature-mono", feature.id),
            el("span", "tracker-feature-detail", feature.title),
          );
          return label;
        }),
      );
    }
    if (options.disabled !== pending) options.disabled = pending;
  }

  function update(state: SelectionBarState): void {
    last = state;
    if (search.disabled !== state.pending) search.disabled = state.pending;
    const list = matches();
    let block: HTMLElement;
    if (state.featuresError !== undefined) {
      const key = JSON.stringify(state.featuresError);
      if (key !== errorKey) {
        errorKey = key;
        const box = createErrorState({
          error: state.featuresError,
          title: U.featuresFailed,
          onRetry: () => callbacks.loadFeatures(),
          language,
        });
        box.dataset.testid = "link-feature-load-error";
        errorSlot.replaceChildren(box);
      }
      block = errorSlot;
    } else {
      errorKey = undefined;
      if (state.featuresLoading && state.features.length === 0) {
        block = loadingBox;
      } else if (list.length === 0) {
        setLine(none, state.features.length === 0 ? U.noActiveFeatures : U.noFeatureMatches);
        block = none;
      } else {
        drawOptions(list, state.pending);
        block = options;
      }
    }
    if (body.firstChild !== block || body.childNodes.length !== 1) body.replaceChildren(block);
    setButton(submit, U.linkSubmit(state.count), state.pending || !chosenShown());
    setButton(cancelButton, U.cancel, state.pending);
  }

  return { element: form, update };
}
