// The empty and error states every Tracker screen shows (PT components/feedback/empty-state.vue,
// error-state.vue; catalog §4.3). The empty state is a heading, not a live region: it comes with
// the page and there is nothing to announce. The error state is role="alert", so a caller keeps
// the node while the same error stands (P1 Task 11): rebuilding it would announce it again.
import type { TrackerError } from "@jarvis/core/tracker";
import { MESSAGES } from "../../src/messages.js";
import { el } from "./dom.js";
import { icon } from "./icons.js";

export type EmptyStateOptions = {
  title: string;
  description?: string;
  /** Buttons or links under the text. */
  actions?: readonly Node[];
};

export function createEmptyState(options: EmptyStateOptions): HTMLElement {
  const box = el("div", "tracker-empty-state");
  box.append(
    icon("inbox", 32, "tracker-empty-state-icon"),
    el("h2", "tracker-empty-state-title", options.title),
  );
  if (options.description !== undefined && options.description !== "") {
    box.append(el("p", "tracker-empty-state-text", options.description));
  }
  if (options.actions !== undefined && options.actions.length > 0) {
    const actions = el("div", "tracker-empty-state-actions");
    actions.append(...options.actions);
    box.append(actions);
  }
  return box;
}

export type ErrorStateOptions = {
  error: TrackerError;
  /** Overrides the title taken from the error kind. */
  title?: string;
  /** Shows a "Try again" button that calls this. */
  onRetry?: () => void;
  language: "ar" | "en";
};

export function createErrorState(options: ErrorStateOptions): HTMLElement {
  const T = MESSAGES.trackerScreenUi(options.language);
  const box = el("div", "tracker-error tracker-error-state");
  box.setAttribute("role", "alert");
  const body = el("div", "tracker-error-body");
  body.append(
    el("strong", "tracker-error-title", options.title ?? T.errorTitle(options.error.kind)),
    el("span", "tracker-error-message", options.error.message),
  );
  const onRetry = options.onRetry;
  if (onRetry !== undefined) {
    const retry = el("button", "tracker-btn tracker-btn--small", T.tryAgain);
    retry.type = "button";
    retry.addEventListener("click", () => onRetry());
    body.append(retry);
  }
  box.append(icon("circle-alert", 16, "tracker-error-icon"), body);
  return box;
}
