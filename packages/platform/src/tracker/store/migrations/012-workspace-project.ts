import type { Migration } from "../migration-runner.js";

/**
 * Links a workspace to its home Jarvis project by origin key (`host/owner/name`, lowercase). Null
 * for a workspace set up by hand; one workspace per key.
 */
export const workspaceProjectMigration: Migration = {
  version: 12,
  name: "workspace-project",
  up: (database) => {
    database.exec(`
      ALTER TABLE workspaces ADD COLUMN project_key TEXT
        CHECK (project_key IS NULL OR (project_key <> '' AND project_key = lower(project_key)));
      CREATE UNIQUE INDEX workspaces_project_key ON workspaces (project_key) WHERE project_key IS NOT NULL;
    `);
  },
};
