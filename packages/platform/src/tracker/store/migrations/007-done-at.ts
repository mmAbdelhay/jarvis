import type { Migration } from "../migration-runner.js";

/**
 * When auto `done` made a feature done (spec 007), so a reopen compares activity with that and not
 * with `updated_at`, which title refreshes and manual edits move. Only a `done` feature has one.
 */
export const doneAtMigration: Migration = {
  version: 7,
  name: "done-at",
  up: (database) => {
    database.exec(`
      ALTER TABLE features ADD COLUMN done_at TEXT CHECK (done_at IS NULL OR state = 'done');
    `);
  },
};
