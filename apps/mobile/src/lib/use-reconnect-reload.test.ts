import { describe, expect, it } from "vitest";
import { becameOpen } from "./use-reconnect-reload";

describe("becameOpen", () => {
  it("fires only on a transition into open", () => {
    expect(becameOpen("reconnecting", "open")).toBe(true);
    expect(becameOpen(undefined, "open")).toBe(true);
    expect(becameOpen("open", "open")).toBe(false);
    expect(becameOpen("open", "closed")).toBe(false);
  });
});
