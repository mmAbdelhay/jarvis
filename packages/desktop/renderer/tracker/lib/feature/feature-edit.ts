// PT lib/feature/feature-edit.ts. Its two worded results (the field names of
// `changedSinceOpened`, the "Enter a title." check) take the language; the words are in
// MESSAGES (trackerFeatureUi).
import type {
  Feature,
  FeatureEdit,
  FeatureKind,
  TargetEnvironments,
  TrackerError,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

export const FEATURE_KINDS: readonly FeatureKind[] = ["feature", "bug", "hotfix"];

/** The header's edit form; `targets` matters only while `allTargets` is off. */
export interface FeatureEditForm {
  title: string;
  kind: FeatureKind;
  /** The user picked a kind, even the one shown: that confirms a guessed kind. */
  kindTouched: boolean;
  allTargets: boolean;
  targets: string[];
  notes: string;
}

/** The feature as the form opened on it: what a save diffs against. */
export type FeatureSnapshot = Pick<
  Feature,
  "title" | "kind" | "kindGuessed" | "targetEnvironments" | "notes"
>;

export type FeatureEditField = "title" | "kind" | "targets" | "notes";

export type FeatureEditErrors = Partial<Record<FeatureEditField, string>>;

// Form fields in the order they show, for focusing the first one in error.
const EDIT_FIELD_ORDER: readonly FeatureEditField[] = ["title", "kind", "targets", "notes"];

/** A copy that later reloads of the feature can't change. */
export const snapshotOf = (feature: FeatureSnapshot): FeatureSnapshot => ({
  title: feature.title,
  kind: feature.kind,
  kindGuessed: feature.kindGuessed,
  targetEnvironments:
    feature.targetEnvironments === "all" ? "all" : [...feature.targetEnvironments],
  notes: feature.notes,
});

/** Only environments the settings know count: core refuses any other name. */
const knownTargets = (targets: readonly string[], environmentNames: readonly string[]): string[] =>
  environmentNames.filter((name) => targets.includes(name));

/** The form as the feature stands; "all" starts with every box ticked, ready to narrow down. */
export const formFromFeature = (
  feature: Pick<Feature, "title" | "kind" | "targetEnvironments" | "notes">,
  environmentNames: readonly string[],
): FeatureEditForm => ({
  title: feature.title,
  kind: feature.kind,
  kindTouched: false,
  allTargets: feature.targetEnvironments === "all",
  targets:
    feature.targetEnvironments === "all"
      ? [...environmentNames]
      : knownTargets(feature.targetEnvironments, environmentNames),
  notes: feature.notes,
});

/** The targets the form picks, in promotion order. */
export const selectedTargets = (
  form: Pick<FeatureEditForm, "allTargets" | "targets">,
  environmentNames: readonly string[],
): TargetEnvironments => (form.allTargets ? "all" : knownTargets(form.targets, environmentNames));

/** Ticks or unticks one environment, keeping promotion order. */
export const toggleTarget = (
  targets: readonly string[],
  name: string,
  on: boolean,
  environmentNames: readonly string[],
): string[] => environmentNames.filter((each) => (each === name ? on : targets.includes(each)));

const sameTargets = (left: TargetEnvironments, right: TargetEnvironments): boolean => {
  if (left === "all" || right === "all") {
    return left === right;
  }
  return left.length === right.length && left.every((name) => right.includes(name));
};

// Names the settings no longer know can't be kept, so they don't count as a change on their own.
const knownTargetsOf = (
  feature: Pick<Feature, "targetEnvironments">,
  environmentNames: readonly string[],
): TargetEnvironments =>
  feature.targetEnvironments === "all"
    ? "all"
    : knownTargets(feature.targetEnvironments, environmentNames);

/**
 * Only the fields changed since `opened`, the feature as the form opened on it, so one save never
 * rewrites what the user left alone, even a title grouping changed meanwhile.
 */
export const editDiff = (
  opened: FeatureSnapshot,
  form: FeatureEditForm,
  environmentNames: readonly string[],
): FeatureEdit => {
  const edit: FeatureEdit = {};
  const title = form.title.trim();
  if (title !== opened.title) {
    edit.title = title;
  }
  // Sending the same kind makes it manual, which is how a guessed kind gets confirmed.
  if (form.kind !== opened.kind || (form.kindTouched && opened.kindGuessed)) {
    edit.kind = form.kind;
  }
  const targets = selectedTargets(form, environmentNames);
  if (!sameTargets(targets, knownTargetsOf(opened, environmentNames))) {
    edit.targetEnvironments = targets;
  }
  if (form.notes !== opened.notes) {
    edit.notes = form.notes;
  }
  return edit;
};

/** The fields an edit sends that also changed in the live feature since the form opened. */
export const changedSinceOpened = (
  opened: FeatureSnapshot,
  live: FeatureSnapshot,
  edit: FeatureEdit,
  environmentNames: readonly string[],
  language: Language,
): string[] => {
  const changed: FeatureEditField[] = [];
  if (edit.title !== undefined && live.title !== opened.title) {
    changed.push("title");
  }
  if (edit.kind !== undefined && live.kind !== opened.kind) {
    changed.push("kind");
  }
  if (
    edit.targetEnvironments !== undefined &&
    !sameTargets(knownTargetsOf(live, environmentNames), knownTargetsOf(opened, environmentNames))
  ) {
    changed.push("targets");
  }
  if (edit.notes !== undefined && live.notes !== opened.notes) {
    changed.push("notes");
  }
  const T = MESSAGES.trackerFeatureUi(language);
  return changed.map((field) => T.editField(field));
};

/** What the form can tell before asking core; core still checks everything. */
export const validateEditForm = (form: FeatureEditForm, language: Language): FeatureEditErrors => {
  const errors: FeatureEditErrors = {};
  if (form.title.trim() === "") {
    errors.title = MESSAGES.trackerFeatureUi(language).enterTitle;
  }
  return errors;
};

/** The first field in error, in the order the form shows them; null when none. */
export const firstEditError = (errors: FeatureEditErrors): FeatureEditField | null =>
  EDIT_FIELD_ORDER.find((field) => errors[field] !== undefined) ?? null;

// Core's field names, as `featureEditSchema` reports them, to the form's.
const EDIT_FIELDS: Readonly<Record<string, FeatureEditField>> = {
  title: "title",
  kind: "kind",
  notes: "notes",
  targetEnvironments: "targets",
};

/** The form field a core validation error names, e.g. `targetEnvironments.1`; null when none. */
export const editFieldOf = (error: TrackerError): FeatureEditField | null => {
  if (error.kind !== "validation" || error.field === undefined) {
    return null;
  }
  const [head = ""] = error.field.split(".");
  return EDIT_FIELDS[head] ?? null;
};
