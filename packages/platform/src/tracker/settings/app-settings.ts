import type { DatabaseSync } from "node:sqlite";

import type { AppSettings } from "@jarvis/core/tracker";

import { appSettingsSchema, DEFAULT_SYNC_INTERVAL_MINUTES } from "@jarvis/core/tracker";
import { inTransaction } from "./transaction.js";

export const DEFAULT_APP_SETTINGS: Readonly<AppSettings> = Object.freeze<AppSettings>({
  syncIntervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES,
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
  mcpPort: 47_831, // PR Tracker uses 47_821, so both can run (design D6).
  mcpOrganise: false,
  startAtLogin: false,
  keepRunningInTray: true,
  firstRunDone: false,
  theme: "system",
  openWorkspaceId: null,
});

interface AppSettingRow {
  key: string;
  value: string;
}

const isSettingKey = (key: string): key is keyof AppSettings =>
  Object.hasOwn(DEFAULT_APP_SETTINGS, key);

const parseStored = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

/**
 * Defaults merged with stored values. Keys are the `AppSettings` property names; unknown ones are
 * ignored, and a stored value that no longer passes its schema reads as the default (docs/03).
 */
export const readAppSettings = (database: DatabaseSync): AppSettings => {
  const settings: Record<string, unknown> = structuredClone(DEFAULT_APP_SETTINGS);
  const rows = database
    .prepare("SELECT key, value FROM app_settings")
    .all() as unknown as AppSettingRow[];
  for (const row of rows) {
    if (isSettingKey(row.key)) {
      const parsed = appSettingsSchema.shape[row.key].safeParse(parseStored(row.value));
      if (parsed.success) {
        settings[row.key] = parsed.data;
      }
    }
  }
  return settings as unknown as AppSettings;
};

/** Upserts only the given keys and returns the merged settings. */
export const writeAppSettings = (
  database: DatabaseSync,
  partial: Partial<AppSettings>,
): AppSettings =>
  inTransaction(database, () => {
    const upsert = database.prepare(
      "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    );
    for (const [key, value] of Object.entries(partial)) {
      if (isSettingKey(key) && value !== undefined) {
        upsert.run(key, JSON.stringify(value));
      }
    }
    return readAppSettings(database);
  });
