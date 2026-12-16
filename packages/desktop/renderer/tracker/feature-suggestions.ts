// The feature page's open suggestions (PT components/feature/suggestions/feature-suggestions.vue;
// catalog §4.5.6): each card says where accepting would put the branch, the evidence, and offers
// Accept (not for an archived feature's own suggestions: core refuses) and Dismiss, named by
// branch for screen readers. Cards are keyed, so their error lines stay one node each.
import type { FeatureState, OpenSuggestion } from "@jarvis/core/tracker";
import { el, ltr } from "./dom.js";
import {
  button,
  errorLine,
  type Keyed,
  type PartContext,
  setButton,
  setLine,
  syncKeyed,
  time,
  uid,
} from "./feature-parts.js";
import { describeSuggestionAction } from "./lib/attention/attention-display.js";
import {
  confidenceLabel,
  describeSuggestionTarget,
  evidenceKindLabel,
} from "./lib/feature/evidence-display.js";
import { describeRole } from "./lib/feature/member-display.js";

/** PT SuggestionActions, as the page runs them beside its local corrections. */
export type SuggestionActions = {
  /** True while a write runs on this suggestion's branch, or a local correction runs. */
  isBusy(suggestion: OpenSuggestion): boolean;
  errorFor(id: number): string | null;
  accept(suggestion: OpenSuggestion): void;
  dismiss(suggestion: OpenSuggestion): void;
};

export type SuggestionsPart = {
  readonly element: HTMLElement;
  update(featureId: string, state: FeatureState, suggestions: readonly OpenSuggestion[]): void;
};

export function createSuggestions(
  context: PartContext,
  actions: SuggestionActions,
): SuggestionsPart {
  const { F, language } = context;
  const element = el("section", "tracker-feature-block");
  element.dataset.testid = "feature-suggestions";
  const heading = el("h2", "tracker-feature-block-title", F.suggestions);
  heading.id = uid("suggestions-heading");
  element.setAttribute("aria-labelledby", heading.id);
  const list = el("ul", "tracker-feature-cards");
  const none = el("p", "tracker-feature-muted", F.none);
  element.append(heading, el("p", "tracker-feature-note", F.suggestionsHelp), list);
  const cards = new Map<string, Keyed>();

  function card(suggestion: OpenSuggestion, featureId: string, state: FeatureState): Keyed {
    const item = el("li", "tracker-feature-card");
    item.dataset.testid = "suggestion";
    item.dataset.suggestionId = String(suggestion.id);
    const first = el("p", "tracker-feature-line");
    first.append(
      ltr("tracker-feature-repo", context.repositoryName(suggestion.repositoryId)),
      ltr("tracker-feature-branch", suggestion.branchName),
      el("span", undefined, describeSuggestionTarget(suggestion, featureId, language)),
      el("span", "tracker-feature-muted", F.asRole(describeRole(suggestion, language))),
    );
    const second = el("p", "tracker-feature-line tracker-feature-muted");
    second.append(
      el("span", undefined, evidenceKindLabel(suggestion.kind, language)),
      el("span", undefined, confidenceLabel(suggestion.confidence, language)),
      time(suggestion.createdAt, context),
    );
    const buttons = el("div", "tracker-feature-actions");
    // Core refuses to accept a link into an archived feature; dismissing still works.
    const canAccept = !(state === "archived" && suggestion.targetFeatureId === featureId);
    let accept: HTMLButtonElement | undefined;
    if (canAccept) {
      accept = button(F.accept, {
        icon: "check",
        k: `accept:${suggestion.id}`,
        testid: "accept-suggestion",
      });
      accept.setAttribute("aria-label", describeSuggestionAction("accept", suggestion, language));
      accept.addEventListener("click", () => actions.accept(suggestion));
      buttons.append(accept);
    }
    const dismiss = button(F.dismiss, {
      className: "tracker-btn--ghost",
      icon: "x",
      k: `dismiss:${suggestion.id}`,
      testid: "dismiss-suggestion",
    });
    dismiss.setAttribute("aria-label", describeSuggestionAction("dismiss", suggestion, language));
    dismiss.addEventListener("click", () => actions.dismiss(suggestion));
    // Always present so screen readers announce the error appearing.
    const error = errorLine("suggestion-error");
    buttons.append(dismiss, error);
    item.append(first, second, el("p", "tracker-feature-detail", suggestion.detail), buttons);
    return {
      node: item,
      key: cardKey(suggestion, featureId, state),
      update() {
        const busy = actions.isBusy(suggestion);
        if (accept !== undefined) setButton(accept, F.accept, busy);
        setButton(dismiss, F.dismiss, busy);
        setLine(error, actions.errorFor(suggestion.id) ?? "");
      },
    };
  }

  const cardKey = (suggestion: OpenSuggestion, featureId: string, state: FeatureState): string =>
    JSON.stringify([
      suggestion,
      featureId,
      state === "archived",
      context.repositoryName(suggestion.repositoryId),
    ]);

  return {
    element,
    update(featureId, state, suggestions) {
      syncKeyed(list, cards, suggestions, {
        id: (suggestion) => String(suggestion.id),
        key: (suggestion) => cardKey(suggestion, featureId, state),
        make: (suggestion) => card(suggestion, featureId, state),
      });
      if (suggestions.length === 0 && !none.isConnected) element.append(none);
      else if (suggestions.length > 0) none.remove();
      list.hidden = suggestions.length === 0;
    },
  };
}
