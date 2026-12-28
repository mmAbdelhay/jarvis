import { describe, expect, it } from "vitest";
import plugin from "../../plugins/android-no-build-paths.cjs";

describe("android-no-build-paths", () => {
  it("maps the builder's home folder away, once", () => {
    const once = plugin.addNoBuildPaths("buildscript {}\napply plugin: 'x'\n");
    expect(once).toMatch(/^buildscript \{\}\n\/\/ jarvis[\s\S]*\napply plugin: 'x'\n$/);
    expect(once).toMatch(/-ffile-prefix-map=\$\{System\.getProperty\('user\.home'\)\}=\/build/);
    expect(plugin.addNoBuildPaths(once)).toBe(once);
  });
});
