// The feature page's header (PT components/feature/header/feature-header.vue; catalog §4.5.3):
// the h1, Edit and Archive, the archive error line, the reference note, the inline edit form and
// the definition list with the holds. Every node is made once and updated in place, so a reload
// keeps an open form, focus and the live lines as they are.
import type { FeatureDetail } from "@jarvis/core/tracker";
import { el, ltr, setText } from "./dom.js";
import { createEditForm, type EditFormPart } from "./feature-edit-form.js";
import { createHolds } from "./feature-holds.js";
import {
  ARCHIVE_KEY,
  button,
  EDIT_KEY,
  errorLine,
  type PartContext,
  placeChildren,
  setButton,
  setLine,
  time,
} from "./feature-parts.js";
import { describeReference, describeTargets } from "./lib/feature/feature-display.js";
import { kindLabel, stateLabel } from "./lib/matrix/status-display.js";

export type HeaderPart = {
  readonly element: HTMLElement;
  /** `reference` is the ref in the address, which may name a merged feature, a branch or a PR. */
  update(detail: FeatureDetail, reference: string, environmentNames: readonly string[]): void;
};

export function createHeader(context: PartContext): HeaderPart {
  const { F, corrections, language } = context;
  const element = el("header", "tracker-feature-header");
  element.dataset.testid = "feature-header";

  const title = el("h1", "tracker-feature-title");
  title.tabIndex = -1;
  const titleId = ltr("tracker-feature-id", "");
  const titleText = el("span", "tracker-feature-title-text");
  const colon = el("span", "sr-only", ":");
  title.append(titleId, colon, document.createTextNode(" "), titleText);

  const editButton = button(F.edit, { icon: "pencil", k: "edit-open", testid: "edit-open" });
  editButton.addEventListener("click", () => openEdit());
  const archiveButton = button(F.archive, {
    icon: "archive",
    k: "archive-open",
    testid: "archive-open",
  });
  archiveButton.addEventListener("click", () => void askArchive());
  const buttons = el("div", "tracker-feature-actions");
  const top = el("div", "tracker-feature-header-top");
  top.append(title, buttons);

  // Always present so screen readers announce the error appearing.
  const archiveError = errorLine("archive-error");
  const referenceNote = el("p", "tracker-feature-muted tracker-feature-reference");
  referenceNote.dataset.testid = "feature-reference";
  const formSlot = el("div", "tracker-feature-form-slot");

  // The definition list: each row's nodes made once.
  const list = el("dl", "tracker-feature-facts");
  const row = (label: string, id?: string): { dt: HTMLElement; dd: HTMLElement } => {
    const dd = el("dd");
    if (id !== undefined) dd.dataset.testid = id;
    return { dt: el("dt", "tracker-feature-muted", label), dd };
  };
  const kindRow = row(F.kind, "feature-kind");
  const stateRow = row(F.state, "feature-state");
  const targetsRow = row(F.targets, "feature-targets");
  const originRow = row(F.forkedFrom, "feature-origin");
  const holdsRow = row(F.holds);
  const notesRow = row(F.notes);
  const holds = createHolds(context);
  holdsRow.dd.append(holds.element);

  element.append(top, archiveError, referenceNote, formSlot, list);

  let detail: FeatureDetail | undefined;
  let editing: EditFormPart | undefined;
  let shownId: string | undefined;
  let factsKey: string | undefined;

  function openEdit(): void {
    if (detail === undefined) return;
    corrections.clearError(EDIT_KEY);
    editing = createEditForm(context, detail, currentNames, {
      save: (edit) => void save(edit),
      cancel: () => closeEdit(),
    });
    formSlot.replaceChildren(editing.element);
    draw();
  }

  function closeEdit(): void {
    editing = undefined;
    formSlot.replaceChildren();
    draw();
    editButton.focus();
  }

  async function save(edit: Parameters<typeof corrections.saveEdit>[0]): Promise<void> {
    if (await corrections.saveEdit(edit)) closeEdit();
  }

  async function askArchive(): Promise<void> {
    if (detail === undefined) return;
    corrections.clearError(ARCHIVE_KEY);
    draw();
    const yes = await context.confirm({
      title: F.archiveTitle(detail.id),
      body: [F.archiveBody(detail.id), F.archiveLocal],
      confirm: F.archive,
    });
    if (!yes) return;
    const archived = await corrections.archive();
    if (archived) {
      // The Archive button is gone on an archived feature; the title takes focus instead.
      title.focus();
    } else if ((archiveError.textContent ?? "").trim() !== "") {
      // The error reads out where it shows, whether or not Archive is still there.
      archiveError.focus();
    }
  }

  let currentNames: readonly string[] = [];

  function drawFacts(shown: FeatureDetail): void {
    const key = JSON.stringify([
      shown.kind,
      shown.kindGuessed,
      shown.state,
      shown.doneAt,
      shown.targetEnvironments,
      shown.originBase,
      shown.notes,
    ]);
    if (key === factsKey) return;
    factsKey = key;
    kindRow.dd.replaceChildren(el("span", undefined, kindLabel(shown.kind, language)));
    if (shown.kindGuessed) {
      kindRow.dd.append(
        document.createTextNode(" "),
        el("span", "tracker-feature-muted", F.guessed),
      );
    }
    if (shown.state === "done" && shown.doneAt !== null) {
      stateRow.dd.replaceChildren(
        document.createTextNode(`${F.doneSince} `),
        time(shown.doneAt, context),
      );
    } else {
      stateRow.dd.replaceChildren(document.createTextNode(stateLabel(shown.state, language)));
    }
    setText(targetsRow.dd, describeTargets(shown.targetEnvironments, language));
    originRow.dd.classList.toggle("tracker-feature-muted", shown.originBase === null);
    originRow.dd.replaceChildren(
      shown.originBase === null
        ? document.createTextNode(F.unknownOrigin)
        : ltr("tracker-feature-mono", shown.originBase),
    );
    if (shown.notes.trim() === "") {
      notesRow.dd.replaceChildren(el("span", "tracker-feature-muted", F.noNotes));
    } else {
      const notes = el("p", "tracker-feature-notes", shown.notes);
      notes.dataset.testid = "feature-notes";
      notesRow.dd.replaceChildren(notes);
    }
  }

  function draw(): void {
    const shown = detail;
    if (shown === undefined) return;
    const busy = corrections.isBusy();
    if (titleId.textContent !== shown.id) titleId.textContent = shown.id;
    if (titleText.textContent !== shown.title) setText(titleText, shown.title);

    // Core has no unarchive, and archiving again changes nothing.
    const archived = shown.state === "archived";
    setButton(editButton, F.edit, busy);
    setButton(archiveButton, corrections.isPending(ARCHIVE_KEY) ? F.archiving : F.archive, busy);
    placeChildren(buttons, [
      ...(editing === undefined ? [editButton] : []),
      ...(archived ? [] : [archiveButton]),
    ]);
    setLine(archiveError, corrections.errorFor(ARCHIVE_KEY)?.message ?? "");

    const note = describeReference(currentReference, shown.id, language);
    if (note === null) referenceNote.remove();
    else {
      setText(referenceNote, note);
      if (!referenceNote.isConnected) element.insertBefore(referenceNote, formSlot);
    }

    drawFacts(shown);
    // Kind, Targets and Notes hide while the form above edits them, so they aren't shown twice.
    const open = editing !== undefined;
    placeChildren(list, [
      ...(open ? [] : [kindRow.dt, kindRow.dd]),
      stateRow.dt,
      stateRow.dd,
      ...(open ? [] : [targetsRow.dt, targetsRow.dd]),
      originRow.dt,
      originRow.dd,
      holdsRow.dt,
      holdsRow.dd,
      ...(open ? [] : [notesRow.dt, notesRow.dd]),
    ]);
    holds.update(shown.holds, currentNames);
    editing?.update(shown);
  }

  let currentReference = "";

  return {
    element,
    update(next, reference, environmentNames) {
      // A reload can show another feature under the same address; a form opened for the old one
      // must not save to it.
      if (shownId !== undefined && next.id !== shownId && editing !== undefined) {
        editing = undefined;
        formSlot.replaceChildren();
      }
      if (shownId !== undefined && next.id !== shownId) holds.close();
      shownId = next.id;
      detail = next;
      currentReference = reference;
      currentNames = environmentNames;
      draw();
    },
  };
}
