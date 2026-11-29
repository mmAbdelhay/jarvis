import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Contact, type ContactState, normalizeLogin, type Role } from "@jarvis/core";

// Bumped whenever a table shape changes; each bump adds a migration branch
// in migrate() instead of dropping tables.
const SCHEMA_VERSION = 7;

export type IssuedInvite = {
  nonce: string;
  exp: number;
  createdAt: number;
  consumedAt?: number;
};

export type OutboxEntry = {
  id: number;
  toMbox: string;
  kind: string;
  /** The serialized ctl message. */
  payload: string;
  createdAt: number;
  attempts: number;
  /** Not retried before this time (ms); 0 means due now. */
  nextAttemptAt: number;
};

/** A verified contact-request waiting for the owner's decision. */
export type PendingRequest = {
  login: string;
  displayLogin: string;
  name?: string;
  fp: string;
  mbox: string;
  publicSsh: string;
  nonce: string;
  receivedAt: number;
};

export type PartylineMemberRow = {
  team: string;
  name: string;
  /** A secret: never logged, never sent to the renderer or a phone. */
  token: string;
  /** The contact's login; null for this Jarvis's own agents. */
  login: string | null;
  agentId: string;
  createdAt: number;
};

/** A room we joined on a contact's Jarvis. `token` is a secret: never logged, never sent to the
 *  renderer or a phone. */
export type RemoteRoomRow = {
  hostLogin: string;
  projectKey: string;
  team: string;
  memberName: string;
  token: string;
  joinedAt: number;
};

/** One cached room message. `host` is "" for a room hosted here. */
export type RoomMessageRow = {
  host: string;
  roomId: string;
  seq: number;
  sender: string;
  text: string;
  at: number;
};

/** Messages kept per room in the cache. */
export const ROOM_MESSAGE_CACHE_MAX = 1000;

/** One finished call (schema v7). `peer` is the caller for an incoming call, else the first
 *  callee; `members` is every participant's login, comma-separated. */
export type CallHistoryRow = {
  call: string;
  /** Who started the call; with `call` the key, so a contact reusing an id cannot overwrite. */
  caller: string;
  direction: "in" | "out";
  peer: string;
  members: string;
  kind: "audio" | "video";
  outcome: string;
  startedAt: number;
  endedAt: number;
};

/** Calls kept in the history. */
export const CALL_HISTORY_MAX = 200;

export type CollabStore = {
  contacts(): Contact[];
  contact(login: string): Contact | undefined;
  upsertContact(c: Contact): void;
  removeContact(login: string): void;
  setRole(login: string, projectId: string, role: Role | undefined): void;
  recordIssuedInvite(i: IssuedInvite): void;
  issuedInvite(nonce: string): IssuedInvite | undefined;
  /** Marks the invite consumed; false when it is unknown or already consumed. */
  consumeIssuedInvite(nonce: string, at: number): boolean;
  /** The contact's GitHub-verified public key (ssh line), kept so a link can be verified without GitHub. */
  contactKey(login: string): string | undefined;
  setContactKey(login: string, publicSsh: string | undefined): void;
  enqueueOutbox(e: Omit<OutboxEntry, "id" | "attempts" | "nextAttemptAt">): number;
  outbox(): OutboxEntry[];
  removeOutbox(id: number): void;
  /** Removes every entry for `toMbox`, optionally only of one kind. */
  removeOutboxFor(toMbox: string, kind?: string): void;
  /** Makes every entry due now (the rendezvous just reconnected). */
  releaseOutbox(): void;
  /** Counts one more attempt and holds the entry back until `nextAttemptAt`. */
  scheduleOutboxRetry(id: number, nextAttemptAt: number): void;
  pendingRequests(): PendingRequest[];
  pendingRequest(login: string): PendingRequest | undefined;
  putPendingRequest(r: PendingRequest): void;
  deletePendingRequest(login: string): void;
  /** The invite nonce our contact-request to `mbox` carried (replies must echo it). */
  setSentNonce(mbox: string, nonce: string): void;
  sentNonce(mbox: string): string | undefined;
  deleteSentNonce(mbox: string): void;
  /** Partyline team name per project key (the rooms host). */
  partylineTeam(projectKey: string): string | undefined;
  partylineTeams(): { projectKey: string; team: string }[];
  putPartylineTeam(projectKey: string, team: string, createdAt: number): void;
  partylineMembers(): PartylineMemberRow[];
  putPartylineMember(m: PartylineMemberRow): void;
  deletePartylineMember(team: string, name: string): void;
  /** Rooms joined on contacts' Jarvises (schema v6). */
  remoteRooms(): RemoteRoomRow[];
  putRemoteRoom(r: RemoteRoomRow): void;
  /** Deletes every row of (host, project); the cached messages stay. */
  deleteRemoteRoom(hostLogin: string, projectKey: string): void;
  /** Cached messages of a room after `since`, oldest first, at most `limit`. */
  roomMessages(host: string, roomId: string, since: number, limit: number): RoomMessageRow[];
  /** Upserts by seq, then keeps only the newest ROOM_MESSAGE_CACHE_MAX of that room. */
  putRoomMessages(rows: RoomMessageRow[]): void;
  /** Finished calls, newest first (schema v7). */
  callHistory(limit: number): CallHistoryRow[];
  /** Upserts by call id, then keeps only the newest CALL_HISTORY_MAX. */
  putCallHistory(row: CallHistoryRow): void;
  /** A call preference (schema v7), e.g. "dnd". */
  callPref(key: string): string | undefined;
  setCallPref(key: string, value: string): void;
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
type InviteRow = {
  nonce: string;
  exp: number;
  createdAt: number;
  consumedAt: number | null;
};

function toRequest(r: Omit<PendingRequest, "name"> & { name: string | null }): PendingRequest {
  const { name, ...rest } = r;
  return name === null ? rest : { ...rest, name };
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

const CALL_HISTORY_DDL = `
  CREATE TABLE IF NOT EXISTS call_history (
    call TEXT NOT NULL,
    caller TEXT NOT NULL,
    direction TEXT NOT NULL,
    peer TEXT NOT NULL,
    members TEXT NOT NULL,
    kind TEXT NOT NULL,
    outcome TEXT NOT NULL,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER NOT NULL,
    PRIMARY KEY (call, caller)
  );
  CREATE INDEX IF NOT EXISTS call_history_ended ON call_history (endedAt);
`;

/**
 * An early call_history was keyed by `call` alone and may lack `caller`. Anything but the
 * current (call, caller) key is rebuilt: the rows are copied into the new table, `caller`
 * filled for incoming calls (the caller is the peer; outgoing rows were our own, kept as "").
 * A no-op on the current shape.
 */
function guardCallHistoryColumns(db: DatabaseSync): void {
  const columns = db.prepare("PRAGMA table_info(call_history)").all() as {
    name: string;
    pk: number;
  }[];
  const key = columns
    .filter((c) => c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name)
    .join(",");
  if (key === "call,caller") return;
  const caller = columns.some((c) => c.name === "caller")
    ? "caller"
    : "CASE WHEN direction = 'in' THEN peer ELSE '' END";
  db.exec(`
    ALTER TABLE call_history RENAME TO call_history_early;
    DROP INDEX IF EXISTS call_history_ended;
    DROP INDEX IF EXISTS call_history_key;
    ${CALL_HISTORY_DDL}
    INSERT OR IGNORE INTO call_history
      (call, caller, direction, peer, members, kind, outcome, startedAt, endedAt)
      SELECT call, ${caller}, direction, peer, members, kind, outcome, startedAt, endedAt
      FROM call_history_early;
    DROP TABLE call_history_early;
  `);
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
  const version = row?.user_version ?? 0;
  if (version > SCHEMA_VERSION) return;
  if (version === SCHEMA_VERSION) {
    if (!hasTable(db, "call_history")) return;
    db.exec("BEGIN");
    try {
      guardCallHistoryColumns(db);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return;
  }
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
    if (version < 2) {
      db.exec(`
        CREATE TABLE outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          toMbox TEXT NOT NULL,
          kind TEXT NOT NULL,
          payload TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE pending_requests (
          login TEXT PRIMARY KEY,
          displayLogin TEXT NOT NULL,
          name TEXT,
          fp TEXT NOT NULL,
          mbox TEXT NOT NULL,
          publicSsh TEXT NOT NULL,
          nonce TEXT NOT NULL,
          receivedAt INTEGER NOT NULL
        );
      `);
    }
    if (version < 3) {
      db.exec(`
        CREATE TABLE sent_requests (
          mbox TEXT PRIMARY KEY,
          nonce TEXT NOT NULL
        );
      `);
    }
    if (version < 4) {
      db.exec(`
        ALTER TABLE contacts ADD COLUMN publicSsh TEXT;
        ALTER TABLE outbox ADD COLUMN nextAttemptAt INTEGER NOT NULL DEFAULT 0;
      `);
    }
    if (version < 5) {
      db.exec(`
        CREATE TABLE partyline_teams (
          projectKey TEXT PRIMARY KEY,
          team TEXT NOT NULL,
          createdAt INTEGER NOT NULL
        );
        CREATE TABLE partyline_members (
          team TEXT NOT NULL,
          name TEXT NOT NULL,
          token TEXT NOT NULL,
          login TEXT,
          agentId TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          PRIMARY KEY (team, name)
        );
        CREATE TABLE room_bindings (
          projectKey TEXT NOT NULL,
          roomId TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          PRIMARY KEY (projectKey, roomId)
        );
      `);
    }
    if (version < 6) {
      db.exec(`
        CREATE TABLE remote_rooms (
          hostLogin TEXT NOT NULL,
          projectKey TEXT NOT NULL,
          team TEXT NOT NULL,
          memberName TEXT NOT NULL,
          token TEXT NOT NULL,
          joinedAt INTEGER NOT NULL,
          PRIMARY KEY (hostLogin, projectKey, memberName)
        );
        CREATE TABLE room_messages (
          host TEXT NOT NULL,
          roomId TEXT NOT NULL,
          seq INTEGER NOT NULL,
          sender TEXT NOT NULL,
          text TEXT NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (host, roomId, seq)
        );
      `);
    }
    if (version < 7) {
      db.exec(`
        ${CALL_HISTORY_DDL}
        CREATE TABLE IF NOT EXISTS call_prefs (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
      guardCallHistoryColumns(db);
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
    // The database holds room bearer tokens: owner-only. Only our own files are tightened, never
    // the shared config directory.
    if (dbPath !== ":memory:") {
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          chmodSync(dbPath + suffix, 0o600);
        } catch {
          // Absent (no WAL) or a filesystem without modes.
        }
      }
    }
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
      mbox = excluded.mbox, state = excluded.state, addedAt = excluded.addedAt,
      publicSsh = CASE WHEN excluded.fp = contacts.fp THEN contacts.publicSsh ELSE NULL END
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
      const inv: IssuedInvite = {
        nonce: r.nonce,
        exp: r.exp,
        createdAt: r.createdAt,
      };
      if (r.consumedAt !== null) inv.consumedAt = r.consumedAt;
      return inv;
    },
    consumeIssuedInvite(nonce, at) {
      const r = db
        .prepare("UPDATE issued_invites SET consumedAt = ? WHERE nonce = ? AND consumedAt IS NULL")
        .run(at, nonce);
      return Number(r.changes) === 1;
    },
    contactKey(login) {
      const r = db
        .prepare("SELECT publicSsh FROM contacts WHERE login = ?")
        .get(normalizeLogin(login)) as { publicSsh: string | null } | undefined;
      return r?.publicSsh ?? undefined;
    },
    setContactKey(login, publicSsh) {
      db.prepare("UPDATE contacts SET publicSsh = ? WHERE login = ?").run(
        publicSsh ?? null,
        normalizeLogin(login),
      );
    },
    enqueueOutbox(e) {
      const r = db
        .prepare("INSERT INTO outbox (toMbox, kind, payload, createdAt) VALUES (?, ?, ?, ?)")
        .run(e.toMbox, e.kind, e.payload, e.createdAt);
      return Number(r.lastInsertRowid);
    },
    outbox() {
      return db.prepare("SELECT * FROM outbox ORDER BY id ASC").all() as OutboxEntry[];
    },
    removeOutbox(id) {
      db.prepare("DELETE FROM outbox WHERE id = ?").run(id);
    },
    removeOutboxFor(toMbox, kind) {
      if (kind === undefined) db.prepare("DELETE FROM outbox WHERE toMbox = ?").run(toMbox);
      else db.prepare("DELETE FROM outbox WHERE toMbox = ? AND kind = ?").run(toMbox, kind);
    },
    releaseOutbox() {
      db.prepare("UPDATE outbox SET nextAttemptAt = 0").run();
    },
    scheduleOutboxRetry(id, nextAttemptAt) {
      db.prepare("UPDATE outbox SET attempts = attempts + 1, nextAttemptAt = ? WHERE id = ?").run(
        nextAttemptAt,
        id,
      );
    },
    pendingRequests() {
      return (
        db
          .prepare("SELECT * FROM pending_requests ORDER BY receivedAt ASC, login ASC")
          .all() as (Omit<PendingRequest, "name"> & { name: string | null })[]
      ).map(toRequest);
    },
    pendingRequest(login) {
      const r = db
        .prepare("SELECT * FROM pending_requests WHERE login = ?")
        .get(normalizeLogin(login)) as
        | (Omit<PendingRequest, "name"> & { name: string | null })
        | undefined;
      return r ? toRequest(r) : undefined;
    },
    putPendingRequest(r) {
      db.prepare(
        `INSERT INTO pending_requests (login, displayLogin, name, fp, mbox, publicSsh, nonce, receivedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(login) DO UPDATE SET
           displayLogin = excluded.displayLogin, name = excluded.name, fp = excluded.fp,
           mbox = excluded.mbox, publicSsh = excluded.publicSsh, nonce = excluded.nonce,
           receivedAt = excluded.receivedAt`,
      ).run(
        normalizeLogin(r.login),
        r.displayLogin,
        r.name ?? null,
        r.fp,
        r.mbox,
        r.publicSsh,
        r.nonce,
        r.receivedAt,
      );
    },
    deletePendingRequest(login) {
      db.prepare("DELETE FROM pending_requests WHERE login = ?").run(normalizeLogin(login));
    },
    setSentNonce(mbox, nonce) {
      db.prepare(
        "INSERT INTO sent_requests (mbox, nonce) VALUES (?, ?) ON CONFLICT(mbox) DO UPDATE SET nonce = excluded.nonce",
      ).run(mbox, nonce);
    },
    sentNonce(mbox) {
      const r = db.prepare("SELECT nonce FROM sent_requests WHERE mbox = ?").get(mbox) as
        | { nonce: string }
        | undefined;
      return r?.nonce;
    },
    deleteSentNonce(mbox) {
      db.prepare("DELETE FROM sent_requests WHERE mbox = ?").run(mbox);
    },
    partylineTeam(projectKey) {
      const r = db
        .prepare("SELECT team FROM partyline_teams WHERE projectKey = ?")
        .get(projectKey) as { team: string } | undefined;
      return r?.team;
    },
    partylineTeams() {
      return db
        .prepare(
          "SELECT projectKey, team FROM partyline_teams ORDER BY createdAt ASC, projectKey ASC",
        )
        .all() as { projectKey: string; team: string }[];
    },
    putPartylineTeam(projectKey, team, createdAt) {
      db.prepare(
        `INSERT INTO partyline_teams (projectKey, team, createdAt) VALUES (?, ?, ?)
         ON CONFLICT(projectKey) DO NOTHING`,
      ).run(projectKey, team, createdAt);
    },
    partylineMembers() {
      return db
        .prepare("SELECT * FROM partyline_members ORDER BY createdAt ASC, team ASC, name ASC")
        .all() as PartylineMemberRow[];
    },
    putPartylineMember(m) {
      db.prepare(
        `INSERT INTO partyline_members (team, name, token, login, agentId, createdAt)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(team, name) DO UPDATE SET
           token = excluded.token, login = excluded.login, agentId = excluded.agentId`,
      ).run(m.team, m.name, m.token, m.login, m.agentId, m.createdAt);
    },
    deletePartylineMember(team, name) {
      db.prepare("DELETE FROM partyline_members WHERE team = ? AND name = ?").run(team, name);
    },
    remoteRooms() {
      return db
        .prepare("SELECT * FROM remote_rooms ORDER BY joinedAt ASC, hostLogin ASC, memberName ASC")
        .all() as RemoteRoomRow[];
    },
    putRemoteRoom(r) {
      db.prepare(
        `INSERT INTO remote_rooms (hostLogin, projectKey, team, memberName, token, joinedAt)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(hostLogin, projectKey, memberName) DO UPDATE SET
           team = excluded.team, token = excluded.token, joinedAt = excluded.joinedAt`,
      ).run(r.hostLogin, r.projectKey, r.team, r.memberName, r.token, r.joinedAt);
    },
    deleteRemoteRoom(hostLogin, projectKey) {
      db.prepare("DELETE FROM remote_rooms WHERE hostLogin = ? AND projectKey = ?").run(
        hostLogin,
        projectKey,
      );
    },
    roomMessages(host, roomId, since, limit) {
      return db
        .prepare(
          `SELECT host, roomId, seq, sender, text, at FROM room_messages
           WHERE host = ? AND roomId = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
        )
        .all(host, roomId, since, limit) as RoomMessageRow[];
    },
    putRoomMessages(rows) {
      if (rows.length === 0) return;
      db.exec("BEGIN");
      try {
        const put = db.prepare(
          `INSERT INTO room_messages (host, roomId, seq, sender, text, at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(host, roomId, seq) DO UPDATE SET
             sender = excluded.sender, text = excluded.text, at = excluded.at`,
        );
        const touched = new Map<string, [string, string]>();
        for (const m of rows) {
          put.run(m.host, m.roomId, m.seq, m.sender, m.text, m.at);
          touched.set(`${m.host}\0${m.roomId}`, [m.host, m.roomId]);
        }
        const prune = db.prepare(
          `DELETE FROM room_messages WHERE host = ? AND roomId = ? AND seq <= (
             SELECT seq FROM room_messages WHERE host = ? AND roomId = ?
             ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
        );
        for (const [host, roomId] of touched.values()) {
          prune.run(host, roomId, host, roomId, ROOM_MESSAGE_CACHE_MAX);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    callHistory(limit) {
      return db
        .prepare(
          `SELECT call, caller, direction, peer, members, kind, outcome, startedAt, endedAt
           FROM call_history ORDER BY endedAt DESC, call DESC LIMIT ?`,
        )
        .all(limit) as CallHistoryRow[];
    },
    putCallHistory(r) {
      db.exec("BEGIN");
      try {
        db.prepare(
          `INSERT INTO call_history
             (call, caller, direction, peer, members, kind, outcome, startedAt, endedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(call, caller) DO UPDATE SET direction = excluded.direction, peer = excluded.peer,
             members = excluded.members, kind = excluded.kind, outcome = excluded.outcome,
             startedAt = excluded.startedAt, endedAt = excluded.endedAt`,
        ).run(
          r.call,
          r.caller,
          r.direction,
          r.peer,
          r.members,
          r.kind,
          r.outcome,
          r.startedAt,
          r.endedAt,
        );
        db.prepare(
          `DELETE FROM call_history WHERE rowid NOT IN (
             SELECT rowid FROM call_history ORDER BY endedAt DESC, call DESC LIMIT ?)`,
        ).run(CALL_HISTORY_MAX);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    callPref(key) {
      const row = db.prepare("SELECT value FROM call_prefs WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return row?.value;
    },
    setCallPref(key, value) {
      db.prepare(
        "INSERT INTO call_prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(key, value);
    },
    close() {
      db.close();
    },
  };
}
