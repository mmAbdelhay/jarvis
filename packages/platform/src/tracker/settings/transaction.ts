import type { DatabaseSync } from "node:sqlite";

let savepointCount = 0;

/** Runs `work` inside a savepoint so a caught inner failure undoes only the inner work. */
const inSavepoint = <Result>(database: DatabaseSync, work: () => Result): Result => {
  savepointCount += 1;
  const savepoint = `tracker_savepoint_${savepointCount}`;
  database.exec(`SAVEPOINT ${savepoint}`);
  try {
    const result = work();
    database.exec(`RELEASE ${savepoint}`);
    return result;
  } catch (error) {
    // SQLite may have rolled back the whole transaction, taking the savepoint with it.
    if (database.isTransaction) {
      database.exec(`ROLLBACK TO ${savepoint}`);
      database.exec(`RELEASE ${savepoint}`);
    }
    throw error;
  }
};

/**
 * Runs `work` in one write transaction; IMMEDIATE so a second process waits instead of failing mid-way.
 * Inside an open transaction it nests as a savepoint, so a service can group several store calls.
 */
export const inTransaction = <Result>(database: DatabaseSync, work: () => Result): Result => {
  if (database.isTransaction) {
    return inSavepoint(database, work);
  }
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite may already have rolled back on some errors; a second ROLLBACK would hide the cause.
    if (database.isTransaction) {
      database.exec("ROLLBACK");
    }
    throw error;
  }
};
