import { describe, expect, it, vi } from "vitest";
import { whenLoaded } from "./when-loaded.js";

function fakeWindow(state: { destroyed?: boolean; loading?: boolean }) {
  let loaded: () => void = () => undefined;
  return {
    isDestroyed: () => state.destroyed === true,
    webContents: {
      isLoading: () => state.loading === true,
      once: (_event: "did-finish-load", listener: () => void) => {
        loaded = listener;
      },
    },
    finish: () => loaded(),
  };
}

describe("whenLoaded", () => {
  it("runs at once in a loaded window", () => {
    const run = vi.fn();
    whenLoaded(fakeWindow({}), run);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("waits for a window that is still loading", () => {
    const run = vi.fn();
    const w = fakeWindow({ loading: true });
    whenLoaded(w, run);
    expect(run).not.toHaveBeenCalled();
    w.finish();
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("does nothing in a closed window", () => {
    const run = vi.fn();
    whenLoaded(fakeWindow({ destroyed: true }), run);
    expect(run).not.toHaveBeenCalled();
  });
});
