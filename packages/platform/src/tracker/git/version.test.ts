import { describe, expect, it } from "vitest";

import {
  checkGitVersion,
  compareVersions,
  MIN_GIT_VERSION,
  parseGitVersion,
  supportsReftable,
} from "./version.js";

describe("parseGitVersion", () => {
  it.each([
    ["git version 2.56.0", "2.56.0"],
    ["git version 2.39.5 (Apple Git-154)", "2.39.5"],
    ["git version 2.45.1.windows.1", "2.45.1"],
    ["git version 2.39", "2.39.0"],
  ])("parses %j", (output, expected) => {
    expect(parseGitVersion(output)).toBe(expected);
  });

  it("returns null for unrecognised output", () => {
    expect(parseGitVersion("command not found: git")).toBeNull();
  });
});

describe("compareVersions", () => {
  it("compares numerically, not as strings", () => {
    expect(compareVersions("2.39.0", "2.9.0")).toBeGreaterThan(0);
    expect(compareVersions("2.26.2", "2.39.0")).toBeLessThan(0);
    expect(compareVersions("2.39.0", "2.39.0")).toBe(0);
  });
});

describe("checkGitVersion", () => {
  it("requires git 2.39 for patch-id --verbatim", () => {
    expect(MIN_GIT_VERSION).toBe("2.39.0");
  });

  it("turns away the last git before it", () => {
    expect(checkGitVersion("git version 2.38.5").ok).toBe(false);
    expect(checkGitVersion("git version 2.39.0").ok).toBe(true);
  });

  it("accepts a new enough git", () => {
    expect(checkGitVersion("git version 2.56.0")).toMatchObject({ ok: true, version: "2.56.0" });
  });

  it("rejects an old git with an actionable message", () => {
    const check = checkGitVersion("git version 2.26.2");
    expect(check.ok).toBe(false);
    expect(check.version).toBe("2.26.2");
    expect(check.message).toContain("2.39");
    expect(check.message).toContain("patch-id --verbatim");
  });

  it("reports when git could not be run", () => {
    expect(checkGitVersion(null)).toMatchObject({ ok: false, version: null });
  });
});

describe("supportsReftable", () => {
  it.each([
    ["git version 2.56.0", true],
    ["git version 2.45.0", true],
    ["git version 2.44.2", false],
    ["git version 2.39.5 (Apple Git-154)", false],
    ["command not found: git", false],
  ])("%j → %s", (output, expected) => {
    expect(supportsReftable(output)).toBe(expected);
  });
});
