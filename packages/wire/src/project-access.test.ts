import { describe, expect, it } from "vitest";
import {
  DEFAULT_PROJECT_ACCESS,
  isPhoneAccessLevel,
  isRunnerAccessLevel,
  mayKeepCopy,
  PHONE_ACCESS_LEVELS,
  RUNNER_ACCESS_LEVELS,
} from "./index.js";

describe("project access", () => {
  it("lists the levels the config accepts", () => {
    expect(PHONE_ACCESS_LEVELS).toEqual(["live", "read", "edit", "full"]);
    expect(RUNNER_ACCESS_LEVELS).toEqual(["off", "jobs"]);
  });

  it("defaults to no copy and no runner, and the default cannot be changed", () => {
    expect(DEFAULT_PROJECT_ACCESS).toEqual({ phone: "live", runner: "off" });
    expect(Object.isFrozen(DEFAULT_PROJECT_ACCESS)).toBe(true);
  });

  it("accepts only the listed levels", () => {
    for (const level of PHONE_ACCESS_LEVELS) expect(isPhoneAccessLevel(level)).toBe(true);
    for (const level of RUNNER_ACCESS_LEVELS) expect(isRunnerAccessLevel(level)).toBe(true);
    for (const bad of ["Live", "", "toString", "jobs", 1, null, undefined, ["live"]]) {
      expect(isPhoneAccessLevel(bad)).toBe(false);
    }
    for (const bad of ["on", "live", 0, null, undefined]) {
      expect(isRunnerAccessLevel(bad)).toBe(false);
    }
  });

  it("allows a copy above live only", () => {
    expect(PHONE_ACCESS_LEVELS.map(mayKeepCopy)).toEqual([false, true, true, true]);
  });
});
