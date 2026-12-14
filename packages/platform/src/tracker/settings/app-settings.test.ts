import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";

import { DEFAULT_APP_SETTINGS, readAppSettings, writeAppSettings } from "./app-settings.js";

describe("app settings store", () => {
  let store: TestDatabase;

  beforeEach(async () => {
    store = await createTestDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("returns the defaults when nothing is stored", () => {
    expect(readAppSettings(store.database)).toEqual({
      syncIntervalMinutes: 3,
      branchExclusions: [],
      staleAfterDays: 30,
      doneAfterDays: 14,
      copyBranchPattern: "{branch}--{env}",
      firstSyncWindowDays: 90,
      agentWriteApproval: "user",
      kindLabelMap: { bug: "bug", hotfix: "hotfix" },
      kindBranchPrefixes: {
        feature: ["feature/", "feat/"],
        bug: ["fix/", "bug/", "bugfix/"],
        hotfix: ["hotfix/"],
      },
      patchIdOverlapThreshold: 0.8,
      mcpEnabled: false,
      mcpPort: 47_831,
      mcpOrganise: false,
      startAtLogin: false,
      keepRunningInTray: true,
      firstRunDone: false,
      theme: "system",
      openWorkspaceId: null,
    });
  });

  it("stores and reads the desktop settings", () => {
    writeAppSettings(store.database, {
      startAtLogin: true,
      keepRunningInTray: false,
      firstRunDone: true,
    });

    expect(readAppSettings(store.database)).toMatchObject({
      startAtLogin: true,
      keepRunningInTray: false,
      firstRunDone: true,
    });
  });

  it.each(["light", "dark", "system"] as const)("stores and reads the %s theme", (theme) => {
    writeAppSettings(store.database, { theme });

    expect(readAppSettings(store.database).theme).toBe(theme);
  });

  it("stores and reads the open workspace, null for the default", () => {
    writeAppSettings(store.database, { openWorkspaceId: "workspace-mobile" });
    expect(readAppSettings(store.database).openWorkspaceId).toBe("workspace-mobile");

    writeAppSettings(store.database, { openWorkspaceId: null });
    expect(readAppSettings(store.database).openWorkspaceId).toBeNull();
  });

  it("stores and reads the MCP settings", () => {
    writeAppSettings(store.database, { mcpEnabled: true, mcpPort: 50_000, mcpOrganise: true });

    expect(readAppSettings(store.database)).toMatchObject({
      mcpEnabled: true,
      mcpPort: 50_000,
      mcpOrganise: true,
    });
  });

  it("stores and reads the grouping settings", () => {
    const grouping = {
      kindLabelMap: { defect: "bug" as const, urgent: "hotfix" as const },
      kindBranchPrefixes: { feature: [], bug: ["fix-"], hotfix: ["hf/", "hotfix/"] },
      patchIdOverlapThreshold: 1,
    };

    writeAppSettings(store.database, grouping);

    expect(readAppSettings(store.database)).toMatchObject(grouping);
  });

  describe("a stored value that no longer passes validation reads as its default", () => {
    const storeRaw = (key: string, value: string): void => {
      store.database
        .prepare(
          "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        )
        .run(key, value);
    };

    it.each([
      ["kindLabelMap", '{"bug":"chore"}'],
      ["kindLabelMap", '["bug"]'],
      ["kindLabelMap", '{"":"bug"}'],
      ["kindLabelMap", '{"Bug":"bug","bug":"hotfix"}'],
      ["kindLabelMap", '{" bug":"bug","bug":"hotfix"}'],
      ["kindLabelMap", '{"  ":"bug"}'],
      ["kindLabelMap", '{"bug\\u007f":"bug"}'],
      ["kindBranchPrefixes", '{"feature":["feature/"],"bug":[]}'],
      ["kindBranchPrefixes", '{"feature":["x/"],"bug":["x/"],"hotfix":[]}'],
      ["kindBranchPrefixes", '{"feature":["has space/"],"bug":[],"hotfix":[]}'],
      ["kindBranchPrefixes", '{"feature":[""],"bug":[],"hotfix":[]}'],
      ["patchIdOverlapThreshold", "0"],
      ["patchIdOverlapThreshold", "1.5"],
      ["patchIdOverlapThreshold", '"80%"'],
      ["syncIntervalMinutes", "0"],
      ["doneAfterDays", "0"],
      ["doneAfterDays", "-3"],
      ["doneAfterDays", "2.5"],
      ["doneAfterDays", '"14"'],
      ["doneAfterDays", "null"],
      ["mcpEnabled", '"true"'],
      ["mcpOrganise", '"true"'],
      ["mcpOrganise", "1"],
      ["startAtLogin", '"true"'],
      ["startAtLogin", "1"],
      ["keepRunningInTray", '"false"'],
      ["keepRunningInTray", "null"],
      ["firstRunDone", '"true"'],
      ["firstRunDone", "0"],
      ["theme", '"blue"'],
      ["theme", '"Dark"'],
      ["theme", "1"],
      ["openWorkspaceId", '""'],
      ["openWorkspaceId", "7"],
      ["mcpPort", "80"],
      ["mcpPort", "70000"],
      ["mcpPort", '"47831"'],
    ])("%s stored as %s", (key, value) => {
      storeRaw("staleAfterDays", "14");
      storeRaw(key, value);

      expect(readAppSettings(store.database)).toEqual({
        ...DEFAULT_APP_SETTINGS,
        staleAfterDays: 14,
      });
    });
  });

  describe("kind labels", () => {
    const storeLabels = (value: string): void => {
      store.database
        .prepare(
          "INSERT INTO app_settings (key, value) VALUES ('kindLabelMap', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        )
        .run(value);
    };

    it("trims labels and collapses ones equal ignoring case that name the same kind", () => {
      storeLabels('{"Bug":"bug"," bug ":"bug","urgent":"hotfix"}');

      expect(readAppSettings(store.database).kindLabelMap).toEqual({
        Bug: "bug",
        urgent: "hotfix",
      });
    });

    it("keeps __proto__ and constructor as plain labels", () => {
      storeLabels('{"__proto__":"bug","constructor":"hotfix"}');

      const labels = readAppSettings(store.database).kindLabelMap;

      expect(Object.getPrototypeOf(labels)).toBe(Object.prototype);
      expect(Object.entries(labels)).toEqual([
        ["__proto__", "bug"],
        ["constructor", "hotfix"],
      ]);
    });

    it("writes __proto__ and constructor labels and reads them back", () => {
      const labels = JSON.parse('{"__proto__":"bug","constructor":"hotfix"}') as Record<
        string,
        "bug" | "hotfix"
      >;

      writeAppSettings(store.database, { kindLabelMap: labels });

      expect(Object.entries(readAppSettings(store.database).kindLabelMap)).toEqual([
        ["__proto__", "bug"],
        ["constructor", "hotfix"],
      ]);
    });
  });

  it("stores and reads the auto-done threshold", () => {
    writeAppSettings(store.database, { doneAfterDays: 3 });

    expect(readAppSettings(store.database).doneAfterDays).toBe(3);
  });

  it("reads every default as a fresh copy", () => {
    const settings = readAppSettings(store.database);
    settings.kindBranchPrefixes.bug.push("x/");
    settings.kindLabelMap.defect = "bug";

    expect(readAppSettings(store.database)).toEqual(DEFAULT_APP_SETTINGS);
  });

  it("writes only the given keys and merges them with the defaults", () => {
    const written = writeAppSettings(store.database, {
      syncIntervalMinutes: 10,
      branchExclusions: ["dependabot/*"],
    });

    const expected = {
      ...DEFAULT_APP_SETTINGS,
      syncIntervalMinutes: 10,
      branchExclusions: ["dependabot/*"],
    };
    expect(written).toEqual(expected);
    expect(readAppSettings(store.database)).toEqual(expected);
    const keys = store.database
      .prepare("SELECT key FROM app_settings ORDER BY key")
      .all()
      .map((row) => row.key);
    expect(keys).toEqual(["branchExclusions", "syncIntervalMinutes"]);
  });

  it("overwrites a key written before and keeps the others", () => {
    writeAppSettings(store.database, { staleAfterDays: 14, agentWriteApproval: "self" });
    writeAppSettings(store.database, { staleAfterDays: 7 });

    expect(readAppSettings(store.database)).toMatchObject({
      staleAfterDays: 7,
      agentWriteApproval: "self",
    });
  });

  it("ignores unknown keys on read and write", () => {
    store.database
      .prepare("INSERT INTO app_settings (key, value) VALUES (?, ?)")
      .run("removedSetting", '"old"');
    writeAppSettings(store.database, { unknownKey: 1 } as never);

    expect(readAppSettings(store.database)).toEqual(DEFAULT_APP_SETTINGS);
    expect(
      store.database.prepare("SELECT 1 FROM app_settings WHERE key = 'unknownKey'").get(),
    ).toBeUndefined();
  });

  it("does not let callers mutate the defaults through a read", () => {
    readAppSettings(store.database).branchExclusions.push("wip/*");

    expect(readAppSettings(store.database).branchExclusions).toEqual([]);
  });
});
