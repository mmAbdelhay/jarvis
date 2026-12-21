// The header's inline edit form (PT components/feature/header/edit-feature-form.vue; catalog
// §4.5.5): title, kind, target environments and notes. A save sends only what changed since the
// form opened (a snapshot), so a reload under the open form doesn't turn a field the user left
// alone into a change; one the user changed that also changed meanwhile is named. Core's
// validation errors go next to the field they name, the first field in error takes focus.
import type { Feature, FeatureEdit, FeatureKind } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el, ltr } from "./dom.js";
import {
  button,
  EDIT_KEY,
  type FeatureWriteError,
  type PartContext,
  setButton,
  setLine,
  uid,
} from "./feature-parts.js";
import {
  changedSinceOpened,
  editDiff,
  editFieldOf,
  FEATURE_KINDS,
  type FeatureEditErrors,
  type FeatureEditField,
  type FeatureEditForm,
  firstEditError,
  formFromFeature,
  snapshotOf,
  toggleTarget,
  validateEditForm,
} from "./lib/feature/feature-edit.js";
import { kindLabel } from "./lib/matrix/status-display.js";

export type EditFormPart = {
  readonly element: HTMLFormElement;
  /** The live feature (for "changed since you opened this") and the write state. */
  update(feature: Feature): void;
};

export function createEditForm(
  context: PartContext,
  feature: Feature,
  environmentNames: readonly string[],
  handlers: { save(edit: FeatureEdit): void; cancel(): void },
): EditFormPart {
  const { F, corrections, language } = context;
  // A reload while the form is open must not turn a field the user left alone into a change.
  const opened = snapshotOf(feature);
  let form: FeatureEditForm = formFromFeature(opened, environmentNames);
  let checked: FeatureEditErrors = {};
  let nothingChanged = false;
  let live: Feature = feature;
  /** The write error last shown, so a new one moves focus once. */
  let shownError: FeatureWriteError | null = null;

  const element = el("form", "tracker-feature-edit");
  element.dataset.testid = "edit-feature-form";
  element.setAttribute("aria-label", F.editForm);
  element.noValidate = true;

  const errorIds: Record<FeatureEditField, string> = {
    title: uid("edit-title-error"),
    kind: uid("edit-kind-error"),
    targets: uid("edit-targets-error"),
    notes: uid("edit-notes-error"),
  };
  const fieldError = (field: FeatureEditField): HTMLParagraphElement => {
    const line = el("p", "tracker-feature-field-error");
    line.id = errorIds[field];
    line.dataset.testid = `edit-${field}-error`;
    return line;
  };

  // Title.
  const titleInput = el("input", "tracker-input tracker-feature-edit-title");
  titleInput.id = uid("edit-title");
  titleInput.dataset.testid = "edit-title";
  titleInput.setAttribute("aria-required", "true");
  titleInput.value = form.title;
  titleInput.addEventListener("input", () => change({ title: titleInput.value }));
  const titleLabel = el("label", "tracker-feature-field");
  titleLabel.htmlFor = titleInput.id;
  titleLabel.append(el("span", "tracker-feature-field-label", F.title), titleInput);
  const titleError = fieldError("title");
  const titleBox = el("div", "tracker-feature-field-box");
  titleBox.append(titleLabel, titleError);

  // Kind.
  const kindSet = el("fieldset", "tracker-feature-fieldset");
  kindSet.append(el("legend", "tracker-feature-field-label", F.kind));
  if (opened.kindGuessed) {
    const hint = el("p", "tracker-feature-note", F.kindGuessedHint);
    hint.dataset.testid = "edit-kind-guessed";
    kindSet.append(hint);
  }
  const kindName = uid("edit-kind");
  const kindRow = el("div", "tracker-feature-choices");
  const kindRadios = new Map<FeatureKind, HTMLInputElement>();
  for (const kind of FEATURE_KINDS) {
    const radio = el("input", "tracker-filter-checkbox");
    radio.type = "radio";
    radio.name = kindName;
    radio.id = `${kindName}-${kind}`;
    radio.value = kind;
    radio.dataset.testid = `edit-kind-${kind}`;
    radio.checked = form.kind === kind;
    // Picking a kind, even the one shown, confirms a guessed one.
    radio.addEventListener("click", () => change({ kind, kindTouched: true }));
    kindRadios.set(kind, radio);
    const label = el("label", "tracker-filter-check");
    label.htmlFor = radio.id;
    label.append(radio, document.createTextNode(kindLabel(kind, language)));
    kindRow.append(label);
  }
  const kindError = fieldError("kind");
  kindSet.append(kindRow, kindError);

  // Target environments.
  const targetsSet = el("fieldset", "tracker-feature-fieldset");
  targetsSet.append(el("legend", "tracker-feature-field-label", F.targetEnvironments));
  const targetsName = uid("edit-targets");
  const scopeRow = el("div", "tracker-feature-choices");
  const scopeRadio = (all: boolean, label: string, id: string): HTMLInputElement => {
    const radio = el("input", "tracker-filter-checkbox");
    radio.type = "radio";
    radio.name = targetsName;
    radio.id = `${targetsName}-${all ? "all" : "some"}`;
    radio.dataset.testid = id;
    radio.checked = form.allTargets === all;
    radio.addEventListener("change", () => {
      if (radio.checked) change({ allTargets: all });
    });
    const wrap = el("label", "tracker-filter-check");
    wrap.htmlFor = radio.id;
    wrap.append(radio, document.createTextNode(label));
    scopeRow.append(wrap);
    return radio;
  };
  const allRadio = scopeRadio(
    true,
    MESSAGES.trackerFeatureUi(language).targetsAll,
    "edit-targets-all",
  );
  const someRadio = scopeRadio(false, F.onlyThese, "edit-targets-some");
  const boxesRow = el("div", "tracker-feature-choices tracker-feature-targets");
  const boxes = new Map<string, HTMLInputElement>();
  for (const name of environmentNames) {
    const box = el("input", "tracker-filter-checkbox");
    box.type = "checkbox";
    box.id = `${targetsName}-env-${name}`;
    box.dataset.testid = `edit-target-${name}`;
    box.addEventListener("change", () =>
      change({ targets: toggleTarget(form.targets, name, box.checked, environmentNames) }),
    );
    boxes.set(name, box);
    const label = el("label", "tracker-filter-check");
    label.htmlFor = box.id;
    label.append(box, ltr("tracker-feature-env-name", name));
    boxesRow.append(label);
  }
  const noTargets = el("p", "tracker-feature-note", F.noTargets);
  noTargets.dataset.testid = "edit-targets-none";
  const targetsError = fieldError("targets");
  targetsSet.append(scopeRow, boxesRow, noTargets, targetsError);

  // Notes.
  const notesInput = el("textarea", "tracker-input tracker-feature-edit-notes");
  notesInput.id = uid("edit-notes");
  notesInput.dataset.testid = "edit-notes";
  notesInput.rows = 3;
  notesInput.value = form.notes;
  notesInput.addEventListener("input", () => change({ notes: notesInput.value }));
  const notesLabel = el("label", "tracker-feature-field");
  notesLabel.htmlFor = notesInput.id;
  notesLabel.append(el("span", "tracker-feature-field-label", F.notes), notesInput);
  const notesError = fieldError("notes");
  const notesBox = el("div", "tracker-feature-field-box");
  notesBox.append(notesLabel, notesError);

  const footNote = el("p", "tracker-feature-note", F.editNote);
  const meanwhile = el("p", "tracker-feature-edit-meanwhile");
  meanwhile.dataset.testid = "edit-changed-meanwhile";
  const save = button(F.save, { className: "tracker-btn--primary" });
  save.type = "submit";
  save.dataset.testid = "edit-save";
  const cancel = button(F.cancel, { className: "tracker-btn--ghost" });
  cancel.dataset.testid = "edit-cancel";
  cancel.addEventListener("click", () => handlers.cancel());
  // Always present so screen readers announce the message appearing.
  const status = el("p", "tracker-feature-error-line");
  status.dataset.testid = "edit-error";
  status.setAttribute("role", "status");
  const actions = el("div", "tracker-feature-actions");
  actions.append(save, cancel, status);

  element.append(titleBox, kindSet, targetsSet, notesBox, footNote, actions);
  element.addEventListener("submit", (event) => {
    event.preventDefault();
    submit();
  });

  function change(next: Partial<FeatureEditForm>): void {
    form = { ...form, ...next };
    nothingChanged = false;
    draw();
  }

  const writeError = (): FeatureWriteError | null => corrections.errorFor(EDIT_KEY);
  const errors = (): FeatureEditErrors => {
    const error = writeError();
    const field = error === null ? null : editFieldOf(error.error);
    return field === null || error === null ? checked : { ...checked, [field]: error.message };
  };

  const radioIn = (fieldset: HTMLFieldSetElement): HTMLInputElement | null =>
    fieldset.querySelector<HTMLInputElement>("input:checked:not(:disabled)") ??
    fieldset.querySelector<HTMLInputElement>("input:not(:disabled)");
  const controlOf = (field: FeatureEditField): HTMLElement | null => {
    switch (field) {
      case "title":
        return titleInput;
      case "notes":
        return notesInput;
      case "kind":
        return radioIn(kindSet);
      case "targets":
        return radioIn(targetsSet);
    }
  };
  const focusFirstError = (): void => {
    const field = firstEditError(errors());
    if (field !== null) controlOf(field)?.focus();
  };

  function submit(): void {
    checked = validateEditForm(form, language);
    if (Object.keys(checked).length > 0) {
      draw();
      focusFirstError();
      return;
    }
    const edit = editDiff(opened, form, environmentNames);
    if (Object.keys(edit).length === 0) {
      nothingChanged = true;
      draw();
      return;
    }
    handlers.save(edit);
  }

  const describe = (
    control: HTMLElement,
    field: FeatureEditField,
    shown: FeatureEditErrors,
    invalid: boolean,
  ): void => {
    if (shown[field] === undefined) {
      control.removeAttribute("aria-describedby");
      control.removeAttribute("aria-invalid");
    } else {
      control.setAttribute("aria-describedby", errorIds[field]);
      if (invalid) control.setAttribute("aria-invalid", "true");
    }
  };

  function draw(): void {
    const pending = corrections.isPending(EDIT_KEY);
    const shown = errors();
    const error = writeError();
    const general = error !== null && editFieldOf(error.error) === null ? error.message : null;

    titleInput.disabled = pending;
    notesInput.disabled = pending;
    kindSet.disabled = pending;
    targetsSet.disabled = pending;
    for (const [kind, radio] of kindRadios) radio.checked = form.kind === kind;
    allRadio.checked = form.allTargets;
    someRadio.checked = !form.allTargets;
    boxesRow.hidden = form.allTargets;
    for (const [name, box] of boxes) box.checked = form.targets.includes(name);
    noTargets.hidden = !(!form.allTargets && form.targets.length === 0);
    if (noTargets.hidden && noTargets.isConnected) noTargets.remove();
    else if (!noTargets.hidden && !noTargets.isConnected)
      targetsSet.insertBefore(noTargets, targetsError);

    for (const [field, line] of [
      ["title", titleError],
      ["kind", kindError],
      ["targets", targetsError],
      ["notes", notesError],
    ] as const) {
      setLine(line, shown[field] ?? "");
      line.hidden = shown[field] === undefined;
    }
    describe(titleInput, "title", shown, true);
    describe(notesInput, "notes", shown, true);
    describe(kindSet, "kind", shown, false);
    describe(targetsSet, "targets", shown, false);

    const changed = changedSinceOpened(
      opened,
      live,
      editDiff(opened, form, environmentNames),
      environmentNames,
      language,
    );
    setLine(meanwhile, changed.length > 0 ? F.changedMeanwhile(changed) : "");
    if (changed.length === 0 && meanwhile.isConnected) meanwhile.remove();
    else if (changed.length > 0 && !meanwhile.isConnected) element.insertBefore(meanwhile, actions);

    setButton(save, pending ? F.saving : F.save, pending || corrections.isBusy());
    cancel.disabled = pending;
    setLine(status, general ?? (nothingChanged ? F.nothingChanged : ""));
    status.classList.toggle("tracker-feature-muted", general === null);
  }

  draw();

  return {
    element,
    update(next) {
      live = next;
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
