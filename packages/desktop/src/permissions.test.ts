import { describe, expect, it } from "vitest";
import { decidePermission } from "./permissions.js";

describe("decidePermission", () => {
  it.each(["clipboard-read", "notifications"])("allows %s", (permission) => {
    expect(decidePermission(permission, false)).toBe(true);
  });

  it("allows geolocation only for the Jarvis window", () => {
    expect(decidePermission("geolocation", true)).toBe(true);
    expect(decidePermission("geolocation", false)).toBe(false);
  });

  // B2: the camera and microphone only for the Jarvis window, and only
  // while a click has armed them (call-media.ts).
  it("allows media only for the Jarvis window while armed", () => {
    expect(decidePermission("media", true, true)).toBe(true);
    expect(decidePermission("media", true, false)).toBe(false);
    expect(decidePermission("media", true)).toBe(false);
    expect(decidePermission("media", false, true)).toBe(false);
  });
});
