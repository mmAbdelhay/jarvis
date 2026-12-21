// Accept and dismiss in place on a list (P3 T4): PT composables/attention/use-suggestion-actions.ts
// and the row it drives, components/attention/suggestion-actions.vue, shared by Needs attention
// and Unassigned (catalog §4.6 "Suggestion row"). One write per branch at a time; a failure shows
// by its row, a `not-found` or `conflict` reloads first and says so; a success is announced in the
// screen's live region. Errors of suggestions a reload took away are listed apart ("orphaned") so
// they aren't lost with their row. No innerHTML: branch names and core's details come from git.
import type { GroupingSuggestion, TrackerResult } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import type { TrackerViewApi } from "../tracker-view.js";
import { el } from "./dom.js";
import { call } from "./ipc.js";
import { button, errorLine, setButton, setLine } from "./feature-parts.js";
import {
  describeSuggestion,
  describeSuggestionAction,
  describeSuggestionError,
  describeSuggestionEvidence,
  RELOAD_ON_ERROR,
  type SuggestionAction,
  suggestionDetailBesides,
} from "./lib/attention/attention-display.js";

type Language = "ar" | "en";

export type SuggestionApi = Pick<
  TrackerViewApi,
  "trackerAcceptSuggestion" | "trackerDismissSuggestion"
>;

/** What a row asks of the screen's actions (PT SuggestionActions). */
export interface SuggestionActions {
  /** True while a write runs for this suggestion or another one on the same branch. */
  isBusy(suggestion: GroupingSuggestion): boolean;
  errorFor(id: number): string | null;
  accept(suggestion: GroupingSuggestion): void;
  dismiss(suggestion: GroupingSuggestion): void;
}

export interface SuggestionController {
  actions: SuggestionActions;
  /** "Suggestion accepted." until the next write starts; read out, not shown. */
  announcement(): string;
  clearAnnouncement(): void;
  /** Errors of suggestions the list no longer shows. */
  orphanedErrors(): Array<{ id: number; message: string }>;
  /** A load landed: errors of suggestions it no longer lists go (PT's watch on the shown ids). */
  listChanged(): void;
  /** True while a write runs for any suggestion on this branch. */
  isBranchBusy(repositoryId: string, branchName: string): boolean;
  /** True while any write runs, even for a suggestion a reload took off the list. */
  isAnyPending(): boolean;
}

export type SuggestionControllerOptions = {
  api: SuggestionApi;
  language: Language;
  /** The suggestions the screen shows now. */
  shown(): readonly GroupingSuggestion[];
  /** After a reload: whether the screen's list read fine. */
  loadedWithoutError(): boolean;
  /** The view's reload (settings, attention count, every screen) and this screen's own load. */
  reloadAfterWrite(): Promise<void>;
  /** Draws the screen again. */
  render(): void;
  isDisposed(): boolean;
  /** An accept or dismiss worked and was announced (Unassigned drops its own results then). */
  onAnnounce?(): void;
};

const branchOf = (repositoryId: string, branchName: string): string =>
  JSON.stringify([repositoryId, branchName]);

export function createSuggestionController(
  options: SuggestionControllerOptions,
): SuggestionController {
  const { api, language } = options;
  const A = MESSAGES.trackerAttentionScreenUi(language);
  /** Suggestion id to its branch key, for every write in flight. */
  const pending = new Map<number, string>();
  const errors = new Map<number, string>();
  let announcement = "";

  const shownIds = (): Set<number> => new Set(options.shown().map(({ id }) => id));

  const dropErrorsNotShown = (): void => {
    const shown = shownIds();
    for (const id of [...errors.keys()]) if (!shown.has(id)) errors.delete(id);
  };

  const isBusy = (suggestion: GroupingSuggestion): boolean =>
    [...pending.values()].includes(branchOf(suggestion.repositoryId, suggestion.branchName));

  async function run(action: SuggestionAction, suggestion: GroupingSuggestion): Promise<void> {
    // The guard, not the disabled button, stops a second click landing before the redraw.
    if (isBusy(suggestion)) return;
    const { id } = suggestion;
    pending.set(id, branchOf(suggestion.repositoryId, suggestion.branchName));
    dropErrorsNotShown();
    errors.delete(id);
    announcement = "";
    options.render();
    try {
      const result: TrackerResult<unknown> = await (action === "accept"
        ? call(() => api.trackerAcceptSuggestion(id))
        : call(() => api.trackerDismissSuggestion(id)));
      if (options.isDisposed()) return;
      if (result.ok) {
        announcement = action === "accept" ? A.accepted : A.dismissed;
        options.onAnnounce?.();
        options.render();
        await options.reloadAfterWrite();
      } else {
        let reloaded = false;
        if (RELOAD_ON_ERROR.has(result.error.kind)) {
          await options.reloadAfterWrite();
          reloaded = options.loadedWithoutError();
        }
        // Set after its own reload, so the error outlives that reload even if the row went.
        errors.set(id, describeSuggestionError(action, result.error, reloaded, language));
      }
    } finally {
      // Even when the reload threw: the branch is never left busy.
      pending.delete(id);
      if (!options.isDisposed()) options.render();
    }
  }

  /** The write's outcome is on screen; a reload that threw has nothing more to say here. */
  const start = (action: SuggestionAction, suggestion: GroupingSuggestion): void => {
    run(action, suggestion).catch(() => undefined);
  };

  return {
    actions: {
      isBusy,
      errorFor: (id) => errors.get(id) ?? null,
      accept: (suggestion) => start("accept", suggestion),
      dismiss: (suggestion) => start("dismiss", suggestion),
    },
    announcement: () => announcement,
    clearAnnouncement: () => {
      announcement = "";
    },
    orphanedErrors: () => {
      const shown = shownIds();
      return [...errors].filter(([id]) => !shown.has(id)).map(([id, message]) => ({ id, message }));
    },
    listChanged: dropErrorsNotShown,
    isBranchBusy: (repositoryId, branchName) =>
      [...pending.values()].includes(branchOf(repositoryId, branchName)),
    isAnyPending: () => pending.size > 0,
  };
}

export type SuggestionRowOptions = {
  /** The item's own detail, so the row doesn't repeat it. */
  itemDetail?: string;
  /** A suggestion item's only suggestion: the item already says where it goes, so no card. */
  inline?: boolean;
};

/** One suggestion with its evidence, Accept, Dismiss and its error line (PT SuggestionActions). */
export function suggestionRow(
  suggestion: GroupingSuggestion,
  actions: SuggestionActions,
  language: Language,
  options: SuggestionRowOptions = {},
): { node: HTMLElement; update(): void } {
  const A = MESSAGES.trackerAttentionScreenUi(language);
  const inline = options.inline === true;
  const node = el(
    "div",
    inline ? "tracker-suggestion" : "tracker-suggestion tracker-suggestion--card",
  );
  node.dataset.testid = "attention-suggestion";
  node.dataset.suggestionId = String(suggestion.id);
  // The card sits under its branch's row, which already names the repo and branch.
  if (!inline) {
    node.append(
      el(
        "p",
        "tracker-suggestion-where",
        A.linkSuggestion(describeSuggestion(suggestion, language)),
      ),
    );
  }
  const evidence = el("p", "tracker-suggestion-evidence");
  evidence.dataset.testid = "suggestion-evidence";
  evidence.append(el("span", undefined, describeSuggestionEvidence(suggestion, language)));
  const detail = inline ? null : suggestionDetailBesides(suggestion, options.itemDetail ?? "");
  if (detail !== null) evidence.append(el("span", "tracker-suggestion-detail", detail));
  const buttons = el("div", "tracker-suggestion-actions");
  const accept = button(A.accept, {
    icon: "check",
    k: `accept:${suggestion.id}`,
    testid: "accept-suggestion",
  });
  accept.setAttribute("aria-label", describeSuggestionAction("accept", suggestion, language));
  accept.addEventListener("click", () => actions.accept(suggestion));
  const dismiss = button(A.dismiss, {
    className: "tracker-btn--ghost",
    icon: "x",
    k: `dismiss:${suggestion.id}`,
    testid: "dismiss-suggestion",
  });
  dismiss.setAttribute("aria-label", describeSuggestionAction("dismiss", suggestion, language));
  dismiss.addEventListener("click", () => actions.dismiss(suggestion));
  // Always present so screen readers announce the error appearing.
  const error = errorLine("suggestion-error");
  buttons.append(accept, dismiss, error);
  node.append(evidence, buttons);
  return {
    node,
    update() {
      const busy = actions.isBusy(suggestion);
      setButton(accept, A.accept, busy);
      setButton(dismiss, A.dismiss, busy);
      setLine(error, actions.errorFor(suggestion.id) ?? "");
    },
  };
}
