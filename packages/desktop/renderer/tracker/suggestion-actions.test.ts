// The accept and dismiss controller shared by Needs attention and Unassigned (P3 T4).
import { describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import { createSuggestionController, type SuggestionApi } from "./suggestion-actions.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

const SUGGESTION = {
  id: 7,
  repositoryId: "repo-1",
  branchName: "feature/cart",
} as Tracker.GroupingSuggestion;

function controller(reloadAfterWrite: () => Promise<void>, api: Partial<SuggestionApi> = {}) {
  return createSuggestionController({
    api: {
      trackerAcceptSuggestion: vi.fn(async () => ({ ok: true, value: undefined }) as never),
      trackerDismissSuggestion: vi.fn(async () => ({ ok: true, value: undefined }) as never),
      ...api,
    },
    language: "en",
    shown: () => [SUGGESTION],
    loadedWithoutError: () => true,
    reloadAfterWrite,
    render: vi.fn(),
    isDisposed: () => false,
  });
}

describe("the suggestion controller", () => {
  it("frees the branch even when the reload after a write rejects", async () => {
    const actions = controller(async () => {
      throw new Error("reload failed");
    });

    actions.actions.accept(SUGGESTION);
    expect(actions.isAnyPending()).toBe(true);
    await flush();

    expect(actions.isAnyPending()).toBe(false);
    expect(actions.actions.isBusy(SUGGESTION)).toBe(false);
  });

  it("frees the branch when the reload after a refused write rejects", async () => {
    const actions = controller(
      async () => {
        throw new Error("reload failed");
      },
      {
        trackerDismissSuggestion: vi.fn(
          async () =>
            ({ ok: false, error: { kind: "conflict", message: "Changed meanwhile" } }) as never,
        ),
      },
    );

    actions.actions.dismiss(SUGGESTION);
    await flush();

    expect(actions.isBranchBusy(SUGGESTION.repositoryId, SUGGESTION.branchName)).toBe(false);
  });
});
