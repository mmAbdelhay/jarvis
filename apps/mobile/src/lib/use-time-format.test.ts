import { afterEach, describe, expect, it, vi } from "vitest";
import { onTimeFormatChange, setTimeFormat } from "./collab-ui";

afterEach(() => setTimeFormat("auto"));

describe("onTimeFormatChange", () => {
  it("tells mounted screens when the format really changes, and stops after removal", () => {
    const seen = vi.fn();
    const off = onTimeFormatChange(seen);
    setTimeFormat("12h");
    setTimeFormat("12h");
    expect(seen).toHaveBeenCalledTimes(1);
    setTimeFormat("24h");
    expect(seen).toHaveBeenCalledTimes(2);
    off();
    setTimeFormat("auto");
    expect(seen).toHaveBeenCalledTimes(2);
  });
});
