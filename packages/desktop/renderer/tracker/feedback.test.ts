// @vitest-environment jsdom
//
// PT components/feedback/feedback-states.test.ts: the empty and error states every Tracker screen
// shows, rebuilt with createElement. Same cases, plus the Arabic titles.
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../../src/messages.js";
import { createEmptyState, createErrorState } from "./feedback.js";

describe("the empty state", () => {
  it("shows its title, description and actions", () => {
    const action = document.createElement("button");
    action.type = "button";
    action.textContent = "Add";
    const node = createEmptyState({
      title: "No repositories yet",
      description: "Add one to start tracking.",
      actions: [action],
    });

    // A heading, not a live region: it appears with the page, nothing to announce.
    expect(node.querySelector("h2")?.textContent).toBe("No repositories yet");
    expect(node.querySelector('[role="status"]')).toBeNull();
    expect(node.getAttribute("role")).toBeNull();
    expect(node.textContent).toContain("Add one to start tracking.");
    expect(node.querySelector("button")?.textContent).toBe("Add");
    expect(node.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("leaves out the description and actions when none are given", () => {
    const node = createEmptyState({ title: "Nothing here" });

    expect(node.querySelector(".tracker-empty-state-text")).toBeNull();
    expect(node.querySelector(".tracker-empty-state-actions")).toBeNull();
  });

  it("shows text from git as text, never as markup", () => {
    const node = createEmptyState({ title: "<img src=x onerror=alert(1)>" });

    expect(node.querySelector("img")).toBeNull();
    expect(node.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("the error state", () => {
  it("shows the message under a title for the error kind", () => {
    const node = createErrorState({
      error: { kind: "not-found", message: "No feature F-0404.", entity: "feature" },
      language: "en",
    });

    expect(node.getAttribute("role")).toBe("alert");
    expect(node.textContent).toContain("Not found");
    expect(node.textContent).toContain("No feature F-0404.");
  });

  it("titles each kind as PT does, and in Arabic", () => {
    const title = (
      kind: "conflict" | "validation" | "service-closed" | "other",
      language: "ar" | "en",
    ) =>
      createErrorState({ error: { kind, message: "m" }, language }).querySelector(
        ".tracker-error-title",
      )?.textContent;

    expect(title("conflict", "en")).toBe("Conflict");
    expect(title("validation", "en")).toBe("Invalid request");
    expect(title("service-closed", "en")).toBe("The tracker is closed");
    expect(title("other", "en")).toBe("Something went wrong");
    expect(title("other", "ar")).toBe(MESSAGES.trackerScreenUi("ar").errorTitle("other"));
    expect(title("other", "ar")).not.toBe("Something went wrong");
  });

  it("takes a title of its own over the kind", () => {
    const node = createErrorState({
      title: "Could not load the matrix",
      error: { kind: "other", message: "boom" },
      language: "en",
    });

    expect(node.textContent).toContain("Could not load the matrix");
    expect(node.textContent).not.toContain("Something went wrong");
    expect(node.textContent).toContain("boom");
  });

  it("offers a retry only when asked, and calls it", () => {
    const without = createErrorState({ error: { kind: "other", message: "x" }, language: "en" });
    expect(without.querySelector("button")).toBeNull();

    const onRetry = vi.fn();
    const node = createErrorState({
      error: { kind: "service-closed", message: "closed" },
      onRetry,
      language: "en",
    });
    const button = node.querySelector("button") as HTMLButtonElement;
    expect(button.type).toBe("button");
    expect(button.textContent).toBe("Try again");
    button.click();

    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows the message as text, never as markup", () => {
    const node = createErrorState({
      error: { kind: "other", message: "<b>branch</b>" },
      language: "en",
    });

    expect(node.querySelector("b")).toBeNull();
    expect(node.textContent).toContain("<b>branch</b>");
  });

  it("lays an Arabic message out right to left", () => {
    const node = createErrorState({ error: { kind: "other", message: "تعذّر" }, language: "ar" });

    expect(node.querySelector<HTMLElement>(".tracker-error-message")?.dir).toBe("rtl");
  });
});
