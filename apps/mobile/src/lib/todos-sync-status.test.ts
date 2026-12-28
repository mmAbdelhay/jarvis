import { beforeEach, describe, expect, it, vi } from "vitest";

// No renderer in this package's tests: just enough of React to run the hook once
// and keep what it sets.
const hook = vi.hoisted(() => ({
  state: undefined as unknown,
  cleanup: undefined as undefined | (() => void),
}));
vi.mock("react", () => ({
  useState: (initial: unknown) => {
    hook.state = initial;
    return [
      initial,
      (next: unknown) => {
        hook.state = next;
      },
    ];
  },
  useEffect: (run: () => undefined | (() => void)) => {
    hook.cleanup = run() ?? undefined;
  },
}));
vi.mock("./todos-cache-file", () => ({
  todosCacheFor: () => ({ read: async () => undefined, write: async () => undefined }),
}));

import { useSyncStatus } from "./todos-sync-status";
import { setSharedTodosOfflineForTests, sharedTodosOffline } from "./todos-shared";

beforeEach(() => {
  setSharedTodosOfflineForTests("A", undefined);
  hook.state = undefined;
  hook.cleanup = undefined;
});

describe("useSyncStatus", () => {
  it("follows the machine's queue until the screen goes away", async () => {
    useSyncStatus("A");
    const offline = sharedTodosOffline("A");
    await offline.enqueue({ kind: "quickAdd", text: "x" });
    expect(hook.state).toEqual({ waiting: 1, refused: [] });
    hook.cleanup?.();
    await offline.enqueue({ kind: "quickAdd", text: "y" });
    expect(hook.state).toEqual({ waiting: 1, refused: [] });
  });

  it("is empty with no machine", () => {
    useSyncStatus(null);
    expect(hook.state).toEqual({ waiting: 0, refused: [] });
  });
});
