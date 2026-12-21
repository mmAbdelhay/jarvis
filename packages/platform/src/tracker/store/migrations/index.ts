import type { Migration } from "../migration-runner.js";

import { settingsMigration } from "./001-settings.js";
import { accessChecksMigration } from "./002-access-checks.js";
import { mirrorsMigration } from "./003-mirrors.js";
import { githubSyncMigration } from "./004-github-sync.js";
import { changeIdentityMigration } from "./005-change-identity.js";
import { featuresMigration } from "./006-features.js";
import { doneAtMigration } from "./007-done-at.js";
import { actionsMigration } from "./008-actions.js";
import { actionConflictsMigration } from "./009-action-conflicts.js";
import { statusSnapshotMigration } from "./010-status-snapshot.js";
import { workspacesMigration } from "./011-workspaces.js";
import { workspaceProjectMigration } from "./012-workspace-project.js";

/** Every schema migration the tracker knows, in version order. */
export const trackerMigrations: readonly Migration[] = [
  settingsMigration,
  accessChecksMigration,
  mirrorsMigration,
  githubSyncMigration,
  changeIdentityMigration,
  featuresMigration,
  doneAtMigration,
  actionsMigration,
  actionConflictsMigration,
  statusSnapshotMigration,
  workspacesMigration,
  workspaceProjectMigration,
];
