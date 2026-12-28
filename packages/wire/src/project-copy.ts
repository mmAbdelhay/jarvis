// Moving projects (`copy:*`) and finished Claude conversations (`sessionCopy:*`)
// between two Jarvis cores, the laptop's and the phone's own. The cores cannot
// reach each other: the phone app reads chunks from one and appends to the other.

export const COPY_CHUNK_BYTES = 262_144;
/** base64 of one chunk: well under a request frame on the bridge. */
export const COPY_CHUNK_BASE64 = Math.ceil(COPY_CHUNK_BYTES / 3) * 4;
export const MAX_BUNDLE_BYTES = 536_870_912;
export const MAX_SESSION_BYTES = 104_857_600;
export const MAX_SESSION_FILES = 2_000;
export const MAX_COPY_BRANCHES = 200;
export const MAX_COPY_TAGS = 2_000;
export const MAX_COPY_HAVES = 500;

export type CopyRefusal =
  | "invalid"
  | "not-allowed"
  | "no-access"
  | "no-project"
  | "not-a-repo"
  | "exists"
  | "not-found"
  | "too-large"
  | "bad-hash"
  | "bad-bundle"
  | "nothing"
  | "dirty"
  | "conflicts"
  | "detached"
  | "branch-exists"
  | "moved"
  | "unsent"
  | "uncommitted"
  | "running"
  | "choose-agent"
  | "no-gh"
  | "busy"
  | "question"
  | "mid-merge"
  | "in-the-way"
  | "failed";

/** A refusal is data, not a throw: the bridge would reduce a throw to "internal". */
export type CopyFailure = {
  ok: false;
  reason: CopyRefusal;
  /** Ready to show, in `language`. */
  text: string;
  language: "ar" | "en";
  detail?: string;
  /** With "unsent" and "uncommitted": how many commits and files would be lost. */
  unsent?: number;
  uncommitted?: number;
  /** With "choose-agent": the agent ids to choose `targetAgentId` from. */
  agents?: string[];
};

export type CopyResult<T> = ({ ok: true } & T) | CopyFailure;

export type CopyRef = { name: string; sha: string };

export type CopyState = {
  currentBranch: string | null;
  branches: CopyRef[];
  /** `sha` is the tag object's for an annotated tag. */
  tags: CopyRef[];
  /** The origin address without any credentials; null when there is none. */
  origin: string | null;
  uncommitted: number;
  untracked: number;
  /** Ignored settings files that exist and are never copied. Names only. */
  ignoredFiles: string[];
};

export type CopyInfo = CopyState & {
  project: string;
  exists: boolean;
  /** Whether the core answering is the phone's own. */
  phone: boolean;
  /** Commits this core has: pass as `have` to the other core's copy:offer. */
  have: string[];
  /** The phone's per-project GitHub account; null when none is chosen. */
  githubUser: string | null;
  /** Phone only: commits neither on origin nor known to be on the laptop. */
  unsent: number;
};

export type CopyOfferOptions = {
  branches?: string[];
  have?: string[];
  /** The id move:hold gave: its saved copy comes along. */
  work?: string;
};

export type CopyWork = { id: string; sha: string };

export type CopyIdentity = { name: string | null; email: string | null };

export type CopyAgentKind = "claude" | "copilot" | "codex" | "other";

/** The project's default agent, by name: never its command, paths or environment. */
export type CopyAgent = { id: string; name: string; kind: CopyAgentKind };

export type CopyOffer = CopyState & {
  /** What git would commit as here. */
  identity: CopyIdentity;
  agent: CopyAgent | null;
  /** The GitHub account the laptop works on it with. Null when that is not certain. */
  githubUser?: string | null;
  work?: CopyWork;
  /** Null when `size` is 0: the receiver has every commit already. */
  offerId: string | null;
  size: number;
  /** Lower-case hex; "" when `size` is 0. */
  sha256: string;
  chunkSize: number;
};

export type CopyChunk = { data: string; offset: number; done: boolean };

/** The offer's fields, handed to the receiving core. */
export type CopyReceiveInput = Pick<
  CopyOffer,
  "size" | "sha256" | "branches" | "tags" | "currentBranch" | "origin"
> &
  Partial<Pick<CopyOffer, "identity" | "agent" | "githubUser" | "work">> & {
    project: string;
    /** The other device's name, for refs/jarvis/<from>/. The laptop ignores it
     *  and uses the signed-in phone's. */
    from?: string;
  };

export type CopyReceiveStart = {
  receiveId: string;
  /** Bytes already held: append from here. */
  received: number;
  chunkSize: number;
  firstCopy: boolean;
};

/** "created" and "moved": the local branch now is at `sha`. "same": it already
 *  was. "kept": it exists elsewhere and was left alone. "fetched": only the
 *  refs/jarvis ref was written. */
export type CopyBranchResult = "created" | "moved" | "same" | "kept" | "fetched";

export type CopyReceived = {
  project: string;
  path: string;
  from: string;
  firstCopy: boolean;
  currentBranch: string | null;
  branches: (CopyRef & { ref: string; result: CopyBranchResult })[];
  /** On the phone's first copy: the agent that is now the project's default.
   *  "plain": the laptop's could not be made, so it is plain `claude`, and
   *  `text` says so. */
  agent?: { id: string; outcome: "created" | "existing" | "plain"; text?: string };
};

export type CopyCommit = { sha: string; subject: string; author: string; at: number };

export type CopyFile = {
  path: string;
  status: "A" | "M" | "D" | "T";
  insertions: number;
  deletions: number;
};

export type CopyArrivedBranch = {
  from: string;
  branch: string;
  sha: string;
  ref: string;
  /** True when a local branch already contains it. */
  merged: boolean;
  /** Commits not in the current branch: the count, and the newest 50. */
  ahead: number;
  commits: CopyCommit[];
  files: CopyFile[];
  /** Whether merging into the current branch would conflict. */
  conflicts: boolean;
  conflictFiles: string[];
};

export type CopyArrived = {
  project: string;
  currentBranch: string | null;
  clean: boolean;
  items: CopyArrivedBranch[];
};

/** `sha` is what was reviewed: a branch that moved since is refused ("moved"). */
export type CopyTakeInput = { from: string; branch: string; sha: string } & (
  | { mode: "merge" }
  | { mode: "branch"; name: string }
);

export type CopyTaken = {
  branch: string;
  sha: string;
  result: "created" | "fast-forward" | "merged" | "already";
};

export type CopyGithubAccount = { login: string; active: boolean };

export type CopyAccounts = {
  accounts: CopyGithubAccount[];
  /** Accounts the projects here belong to that are not signed in. */
  needed: string[];
};

/** One of the phone's Claude agents. `command` is the phone's own, to open a
 *  terminal that signs it in. */
export type CopyPhoneAgent = { id: string; name: string; command: string; signedIn: boolean };

export type SessionCopyRow = {
  sessionId: string;
  agentId: string;
  summary: string;
  updatedAt: number;
  running: boolean;
};

export type SessionCopyOffer = {
  offerId: string;
  project: string;
  sessionId: string;
  agentId: string;
  size: number;
  sha256: string;
  chunkSize: number;
};

export type SessionCopyReceiveInput = Pick<
  SessionCopyOffer,
  "project" | "sessionId" | "agentId" | "size" | "sha256"
> & {
  /** Used when this core has no Claude agent called `agentId`. */
  targetAgentId?: string;
};

export type SessionCopyReceiveStart = {
  receiveId: string;
  received: number;
  chunkSize: number;
  agentId: string;
};

export type SessionCopyReceived = {
  /** A new id when the existing transcript was kept ("kept-both"). */
  sessionId: string;
  agentId: string;
  result: "written" | "updated" | "identical" | "kept-both";
  /** Set with "kept-both": what happened, ready to show. */
  text?: string;
};
