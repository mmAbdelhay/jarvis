import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  AccountProfile,
  AccountProfileInput,
  AccountProfileUpdate,
} from "@jarvis/core/tracker";

import { inTransaction } from "./transaction.js";

interface AccountProfileRow {
  id: string;
  label: string;
  github_login: string;
  token_source: AccountProfile["tokenSource"];
  ssh_host: string;
  commit_name: string;
  commit_email: string;
  my_identities: string;
}

const SELECT_PROFILE = `SELECT id, label, github_login, token_source, ssh_host, commit_name, commit_email, my_identities
  FROM account_profiles`;

const toAccountProfile = (row: AccountProfileRow): AccountProfile => ({
  id: row.id,
  label: row.label,
  githubLogin: row.github_login,
  tokenSource: row.token_source,
  sshHost: row.ssh_host,
  commitName: row.commit_name,
  commitEmail: row.commit_email,
  myIdentities: JSON.parse(row.my_identities) as string[],
});

export const listAccountProfiles = (database: DatabaseSync): AccountProfile[] =>
  database
    .prepare(`${SELECT_PROFILE} ORDER BY label`)
    .all()
    .map((row) => toAccountProfile(row as unknown as AccountProfileRow));

export const getAccountProfile = (
  database: DatabaseSync,
  id: string,
): AccountProfile | undefined => {
  const row = database.prepare(`${SELECT_PROFILE} WHERE id = ?`).get(id);
  return row === undefined ? undefined : toAccountProfile(row as unknown as AccountProfileRow);
};

/** Compares with the column's NOCASE collation, like the UNIQUE constraint: only ASCII letters fold. */
export const findAccountProfileByLabel = (
  database: DatabaseSync,
  label: string,
): AccountProfile | undefined => {
  const row = database.prepare(`${SELECT_PROFILE} WHERE label = ?`).get(label);
  return row === undefined ? undefined : toAccountProfile(row as unknown as AccountProfileRow);
};

export const insertAccountProfile = (
  database: DatabaseSync,
  input: AccountProfileInput,
): AccountProfile => {
  const id = randomUUID();
  const now = new Date().toISOString();
  database
    .prepare(
      `INSERT INTO account_profiles
        (id, label, github_login, token_source, ssh_host, commit_name, commit_email, my_identities, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.label,
      input.githubLogin,
      input.tokenSource,
      input.sshHost,
      input.commitName,
      input.commitEmail,
      JSON.stringify(input.myIdentities),
      now,
      now,
    );
  return { id, ...input, myIdentities: [...input.myIdentities] };
};

/** Updates only the given fields. Returns undefined if the profile doesn't exist. */
export const updateAccountProfile = (
  database: DatabaseSync,
  id: string,
  update: AccountProfileUpdate,
): AccountProfile | undefined =>
  inTransaction(database, () => {
    const current = getAccountProfile(database, id);
    if (current === undefined) {
      return undefined;
    }
    const next: AccountProfile = { ...current, ...update, id };
    next.myIdentities = [...next.myIdentities];
    database
      .prepare(
        `UPDATE account_profiles
        SET label = ?, github_login = ?, token_source = ?, ssh_host = ?, commit_name = ?, commit_email = ?,
            my_identities = ?, updated_at = ?
        WHERE id = ?`,
      )
      .run(
        next.label,
        next.githubLogin,
        next.tokenSource,
        next.sshHost,
        next.commitName,
        next.commitEmail,
        JSON.stringify(next.myIdentities),
        new Date().toISOString(),
        id,
      );
    return next;
  });

/** Fails with a foreign key error while a repository still uses the profile. */
export const deleteAccountProfile = (database: DatabaseSync, id: string): boolean =>
  database.prepare("DELETE FROM account_profiles WHERE id = ?").run(id).changes > 0;
