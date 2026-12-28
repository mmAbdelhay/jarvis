// The `copy:*` and `sessionCopy:*` answers (packages/wire/src/project-copy.ts), read field by
// field: they cross from another machine, and what is read here names files and refs to it.

export type CopyFailed = {
  ok: false;
  reason: string;
  /** Ready to show, in the answering machine's language. */
  text: string;
  unsent?: number;
  uncommitted?: number;
  agents?: string[];
};

type Body = Record<string, unknown>;
export type Parsed<T> = ({ ok: true } & T) | CopyFailed;
export type Read<T> = (value: unknown) => Parsed<T>;

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function body(value: unknown): Body {
  return typeof value === "object" && value !== null ? (value as Body) : {};
}

/** A file's time comes with fractions of a millisecond. */
export const time = (value: unknown): number =>
  count(typeof value === "number" ? Math.floor(value) : value);

export const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
export const string = (value: unknown): string => (typeof value === "string" ? value : "");
const orNull = (value: unknown): string | null => (typeof value === "string" ? value : null);
export const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
const list = (value: unknown): Body[] => (Array.isArray(value) ? value.map(body) : []);

export type Ref = { name: string; sha: string };

const refs = (value: unknown): Ref[] =>
  list(value).flatMap(({ name, sha }) =>
    typeof name === "string" && typeof sha === "string" && SHA.test(sha) ? [{ name, sha }] : [],
  );

const UNREADABLE: CopyFailed = { ok: false, reason: "unreadable", text: "" };

/** `shape` answers undefined for a success that is missing what it must carry. */
export function reader<T>(shape: (raw: Body) => T | undefined): Read<T> {
  return (value) => {
    const raw = body(value);
    if (raw.ok === false) {
      const failed: CopyFailed = {
        ok: false,
        reason: string(raw.reason) || "failed",
        text: string(raw.text),
      };
      if (typeof raw.unsent === "number") failed.unsent = count(raw.unsent);
      if (typeof raw.uncommitted === "number") failed.uncommitted = count(raw.uncommitted);
      if (Array.isArray(raw.agents)) failed.agents = strings(raw.agents);
      return failed;
    }
    const read = raw.ok === true ? shape(raw) : undefined;
    return read === undefined ? UNREADABLE : { ok: true, ...read };
  };
}

export type Info = {
  exists: boolean;
  branches: Ref[];
  uncommitted: number;
  untracked: number;
  ignoredFiles: string[];
  have: string[];
  githubUser: string | null;
  unsent: number;
};

export const readInfo = reader<Info>((raw) => ({
  exists: raw.exists === true,
  branches: refs(raw.branches),
  uncommitted: count(raw.uncommitted),
  untracked: count(raw.untracked),
  ignoredFiles: strings(raw.ignoredFiles),
  have: strings(raw.have),
  githubUser: orNull(raw.githubUser),
  unsent: count(raw.unsent),
}));

export type Offered = { offerId: string | null; size: number; sha256: string };

function offered(raw: Body): Offered | undefined {
  const { offerId, size, sha256 } = raw;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return undefined;
  if (size === 0) return { offerId: null, size: 0, sha256: "" };
  if (typeof offerId !== "string" || typeof sha256 !== "string" || !SHA256.test(sha256)) {
    return undefined;
  }
  return { offerId, size, sha256 };
}

export type ProjectOffer = Offered & {
  branches: Ref[];
  tags: Ref[];
  currentBranch: string | null;
  origin: string | null;
  /** Passed on as sent: the receiving core checks them itself. */
  identity: unknown;
  agent: unknown;
  githubUser: unknown;
  work: unknown;
};

export const readOffer = reader<ProjectOffer>((raw) => {
  const file = offered(raw);
  return file === undefined
    ? undefined
    : {
        ...file,
        branches: refs(raw.branches),
        tags: refs(raw.tags),
        currentBranch: orNull(raw.currentBranch),
        origin: orNull(raw.origin),
        identity: raw.identity,
        agent: raw.agent,
        githubUser: raw.githubUser,
        work: raw.work,
      };
});

export const readSessionOffer = reader<Offered & { offerId: string; agentId: string }>((raw) => {
  const file = offered(raw);
  return file === undefined || file.offerId === null
    ? undefined
    : { ...file, offerId: file.offerId, agentId: string(raw.agentId) };
});

export const readChunk = reader<{ data: string; offset: number }>((raw) =>
  typeof raw.data === "string" && typeof raw.offset === "number"
    ? { data: raw.data, offset: raw.offset }
    : undefined,
);

export const readBegin = reader<{ receiveId: string; received: number }>((raw) =>
  typeof raw.receiveId === "string"
    ? { receiveId: raw.receiveId, received: count(raw.received) }
    : undefined,
);

export const readAppend = reader<{ received: number }>((raw) =>
  typeof raw.received === "number" ? { received: count(raw.received) } : undefined,
);

export const readReceived = reader<{ shas: string[]; note: string; from: string }>((raw) => ({
  from: string(raw.from),
  shas: [...new Set(refs(raw.branches).map((ref) => ref.sha))],
  // The laptop's agent could not be made on the phone: it says which one runs instead.
  note: string(body(raw.agent).text),
}));

export const readSessionReceived = reader<{
  sessionId: string;
  keptBoth: boolean;
  text: string;
}>((raw) =>
  typeof raw.sessionId === "string"
    ? { sessionId: raw.sessionId, keptBoth: raw.result === "kept-both", text: string(raw.text) }
    : undefined,
);

export const readConfirm = reader<{ unsent: number }>((raw) => ({ unsent: count(raw.unsent) }));

export const readDone = reader<object>(() => ({}));

export type GithubAccounts = {
  accounts: { login: string; active: boolean }[];
  /** Accounts the phone's projects belong to that are not signed in. */
  needed: string[];
};

export const readAccounts = reader<GithubAccounts>((raw) => ({
  // Part of a command later, so only what GitHub allows as a name.
  needed: Array.isArray(raw.needed)
    ? raw.needed.filter(
        (login): login is string =>
          typeof login === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/.test(login),
      )
    : [],
  accounts: list(raw.accounts).flatMap(({ login, active }) =>
    typeof login === "string" ? [{ login, active: active === true }] : [],
  ),
}));

export type SessionRow = {
  sessionId: string;
  summary: string;
  updatedAt: number;
  running: boolean;
};

export type PhoneAgent = { id: string; name: string; command: string; signedIn: boolean };

export const readPhoneAgents = reader<{ agents: PhoneAgent[] }>((raw) => ({
  agents: list(raw.agents).flatMap(({ id, name, command, signedIn }) =>
    typeof id === "string" && typeof command === "string"
      ? [{ id, name: string(name) || id, command, signedIn: signedIn === true }]
      : [],
  ),
}));

export const readSessions = reader<{ sessions: SessionRow[] }>((raw) => ({
  sessions: list(raw.sessions).flatMap((row) =>
    typeof row.sessionId === "string"
      ? [
          {
            sessionId: row.sessionId,
            summary: string(row.summary),
            updatedAt: time(row.updatedAt),
            running: row.running === true,
          },
        ]
      : [],
  ),
}));
