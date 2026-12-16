import type { Migration } from "../migration-runner.js";

export const settingsMigration: Migration = {
  version: 1,
  name: "settings",
  up: (database) => {
    database.exec(`
      CREATE TABLE account_profiles (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL COLLATE NOCASE UNIQUE,
        github_login TEXT NOT NULL,
        token_source TEXT NOT NULL CHECK (token_source IN ('gh', 'keychain')),
        ssh_host TEXT NOT NULL,
        commit_name TEXT NOT NULL,
        commit_email TEXT NOT NULL,
        my_identities TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(my_identities) AND json_type(my_identities) = 'array'),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE environments (
        name TEXT PRIMARY KEY CHECK (name <> ''),
        position INTEGER NOT NULL UNIQUE,
        color TEXT
      ) STRICT;

      -- NOCASE because GitHub owner/repo names are case-insensitive, and labels should not look duplicated.
      CREATE TABLE repositories (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL COLLATE NOCASE,
        name TEXT NOT NULL COLLATE NOCASE,
        label TEXT NOT NULL COLLATE NOCASE UNIQUE,
        account_profile_id TEXT NOT NULL REFERENCES account_profiles (id) ON DELETE RESTRICT,
        remote_url TEXT,
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        position INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (owner, name)
      ) STRICT;

      CREATE INDEX repositories_account_profile_id ON repositories (account_profile_id);

      CREATE TABLE repository_environments (
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        environment TEXT NOT NULL REFERENCES environments (name) ON UPDATE CASCADE ON DELETE CASCADE,
        branch TEXT NOT NULL CHECK (branch <> ''),
        PRIMARY KEY (repository_id, environment)
      ) STRICT;

      CREATE INDEX repository_environments_environment ON repository_environments (environment);

      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL CHECK (json_valid(value))
      ) STRICT;

      INSERT INTO environments (name, position) VALUES ('dev', 1), ('uat', 2), ('master', 3);
    `);
  },
};
