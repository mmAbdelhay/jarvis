import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Contact, type ContactState, normalizeLogin, type Role } from "@jarvis/core";

// Bumped whenever a table shape changes; each bump adds a migration branch
// in migrate() instead of dropping tables.
const SCHEMA_VERSION = 1;

export type IssuedInvite = { nonce: string; exp: number; createdAt: number; consumedAt?: number };

export type CollabStore = {
  contacts(): Contact[];
  contact(login: string): Contact | undefined;
  upsertContact(c: Contact): void;
  removeContact(login: string): void;
  setRole(login: string, projectId: string, role: Role | undefined): void;
  recordIssuedInvite(i: IssuedInvite): void;
  issuedInvite(nonce: string): IssuedInvite | undefined;
  close(): void;
};

type ContactRow = {
  login: string;
  displayLogin: string;
  name: string | null;
  fp: string;
  mbox: string;
  state: string;
  addedAt: number;
};
type RoleRow = { login: string; projectId: string; role: string };
type InviteRow = { nonce: string; exp: number; createdAt: number; consumedAt: number | null };

function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
  const version = row?.user_version ?? 0;
  if (version >= SCHEMA_VERSION) return;
  db.exec("BEGIN");
  try {
    if (version < 1) {
      db.exec(`
        CREATE TABLE contacts (
          login TEXT PRIMARY KEY,
          displayLogin TEXT NOT NULL,
          name TEXT,
          fp TEXT NOT NULL,
          mbox TEXT NOT NULL,
          state TEXT NOT NULL,
          addedAt INTEGER NOT NULL
        );
        CREATE TABLE roles (
          login TEXT NOT NULL REFERENCES contacts(login) ON DELETE CASCADE,
          projectId TEXT NOT NULL,
          role TEXT NOT NULL,
          PRIMARY KEY (login, projectId)
        );
        CREATE TABLE issued_invites (
          nonce TEXT PRIMARY KEY,
          exp INTEGER NOT NULL,
          createdAt INTEGER NOT NULL,
          consumedAt INTEGER
        );
      `);
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Sqlite-backed store for contacts, per-project roles and issued invites. */
export function createSqliteCollabStore(dbPath: string): CollabStore {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }

  const rolesFor = db.prepare("SELECT login, projectId, role FROM roles WHERE login = ?");
  const toContact = (r: ContactRow, roles: RoleRow[]): Contact => {
    const c: Contact = {
      login: r.login,
      displayLogin: r.displayLogin,
      fp: r.fp,
      mbox: r.mbox,
      state: r.state as ContactState,
      roles: Object.fromEntries(roles.map((x) => [x.projectId, x.role as Role])),
      addedAt: r.addedAt,
    };
    if (r.name !== null) c.name = r.name;
    return c;
  };

  const upsertRow = db.prepare(`
    INSERT INTO contacts (login, displayLogin, name, fp, mbox, state, addedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(login) DO UPDATE SET
      displayLogin = excluded.displayLogin, name = excluded.name, fp = excluded.fp,
      mbox = excluded.mbox, state = excluded.state, addedAt = excluded.addedAt
  `);
  const clearRoles = db.prepare("DELETE FROM roles WHERE login = ?");
  const insertRole = db.prepare("INSERT INTO roles (login, projectId, role) VALUES (?, ?, ?)");
  const hasContact = db.prepare("SELECT 1 FROM contacts WHERE login = ?");

  return {
    contacts() {
      const rows = db
        .prepare("SELECT * FROM contacts ORDER BY addedAt ASC, login ASC")
        .all() as ContactRow[];
      const roles = db.prepare("SELECT login, projectId, role FROM roles").all() as RoleRow[];
      return rows.map((r) =>
        toContact(
          r,
          roles.filter((x) => x.login === r.login),
        ),
      );
    },
    contact(login) {
      const key = normalizeLogin(login);
      const r = db.prepare("SELECT * FROM contacts WHERE login = ?").get(key) as
        | ContactRow
        | undefined;
      return r ? toContact(r, rolesFor.all(key) as RoleRow[]) : undefined;
    },
    upsertContact(c) {
      const key = normalizeLogin(c.login);
      db.exec("BEGIN");
      try {
        upsertRow.run(key, c.displayLogin, c.name ?? null, c.fp, c.mbox, c.state, c.addedAt);
        clearRoles.run(key);
        for (const [projectId, role] of Object.entries(c.roles)) {
          insertRole.run(key, projectId, role);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    removeContact(login) {
      db.prepare("DELETE FROM contacts WHERE login = ?").run(normalizeLogin(login));
    },
    setRole(login, projectId, role) {
      const key = normalizeLogin(login);
      if (!hasContact.get(key)) return;
      if (role === undefined) {
        db.prepare("DELETE FROM roles WHERE login = ? AND projectId = ?").run(key, projectId);
        return;
      }
      db.prepare(
        `INSERT INTO roles (login, projectId, role) VALUES (?, ?, ?)
         ON CONFLICT(login, projectId) DO UPDATE SET role = excluded.role`,
      ).run(key, projectId, role);
    },
    recordIssuedInvite(i) {
      db.prepare(
        `INSERT INTO issued_invites (nonce, exp, createdAt, consumedAt) VALUES (?, ?, ?, ?)
         ON CONFLICT(nonce) DO UPDATE SET
           exp = excluded.exp, createdAt = excluded.createdAt, consumedAt = excluded.consumedAt`,
      ).run(i.nonce, i.exp, i.createdAt, i.consumedAt ?? null);
    },
    issuedInvite(nonce) {
      const r = db.prepare("SELECT * FROM issued_invites WHERE nonce = ?").get(nonce) as
        | InviteRow
        | undefined;
      if (!r) return undefined;
      const inv: IssuedInvite = { nonce: r.nonce, exp: r.exp, createdAt: r.createdAt };
      if (r.consumedAt !== null) inv.consumedAt = r.consumedAt;
      return inv;
    },
    close() {
      db.close();
    },
  };
}
