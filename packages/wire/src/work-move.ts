// "Move work" (`move:*`): a project's branch, unfinished changes and Claude chats from one of the
// person's machines to the other. The bytes go through copy:* and sessionCopy:*; these say what
// would move, take the saved copy, put it down, and clear the first side once the other has it.
import type { SessionCopyRow } from "./project-copy.js";

export type WorkSide = "laptop" | "phone";

/** What Claude (or another agent) is doing in the project's own folder. */
export type WorkAgentState = "idle" | "busy" | "question";

export type WorkPlace = {
  /** Whether the project is being worked on on the machine answering. */
  here: boolean;
  /** The other machine's name, as this one knows it. */
  device: string;
  at: number;
};

/** Unfinished changes kept in git, out of the way. "saved": this machine's own, set aside for
 *  what arrived. "moved": what went to the other machine, kept for a while in case. */
export type WorkKept = {
  id: string;
  branch: string;
  kind: "saved" | "moved";
  files: number;
  at: number;
};

export type WorkPreview = {
  project: string;
  exists: boolean;
  branch: string | null;
  files: string[];
  /** Changed files that stay: settings files and repositories inside this one. */
  left: string[];
  /** Ignored settings files, which stay as well. Names only. */
  ignoredFiles: string[];
  chats: SessionCopyRow[];
  agent: WorkAgentState;
  /** Unfinished files in the project's other worktrees: they stay. */
  elsewhere: number;
  place: WorkPlace | null;
  kept: WorkKept[];
};

export type WorkHeld = {
  id: string;
  branch: string;
  head: string;
  /** The saved copy's commit; null when nothing was unfinished. */
  work: string | null;
  files: number;
  left: string[];
};

export type WorkLandInput = {
  id: string;
  /** Who it came from, as copy:receiveFinish answered. */
  from: string;
  branch: string;
  head: string;
  work: string | null;
  /** The person chose to have both: this side's changes are set aside, and a branch that went
   *  its own way here gets the other's work under a new name. */
  beside?: boolean;
};

export type WorkBothReason = "dirty" | "newer" | "in-use";

export type WorkLanded =
  | {
      result: "landed";
      branch: string;
      /** Set when this side's own changes were set aside. */
      saved?: string;
      /** Other branches that went their own way on both sides, left for review. */
      review: string[];
    }
  | { result: "both"; why: WorkBothReason };

export type WorkSettleInput = {
  id: string;
  to: string;
  /** Chats that arrived: their idle Claude here is closed. */
  chats: string[];
};

export type WorkSettled = {
  /** False: the files stay here, since they changed meanwhile or the level is Read only. */
  cleared: boolean;
  why?: "changed" | "read-only";
  /** Chats still open here, in a program Jarvis could not close. */
  open: string[];
};

export type WorkAskState = "waiting" | "moving" | "both" | "failed";

/** A move asked for at the laptop. The phone app carries it when it next connects. */
export type WorkAsk = {
  id: string;
  project: string;
  to: WorkSide;
  at: number;
  state: WorkAskState;
  chats?: string[];
  beside?: boolean;
  text?: string;
};

/** One agent running on the phone, as the phone app says it. */
export type WorkThereSession = {
  project: string | null;
  title: string;
  agent: string;
  state: "running" | "waiting";
  startedAt: number;
};

/** What runs on the phone. The laptop cannot ask: the app reports it while it is open. */
export type WorkThere = {
  device: string;
  /** When the app last said so, on this machine's clock. */
  at: number;
  sessions: WorkThereSession[];
  /** The projects the phone holds. */
  projects: string[];
};

export type WorkOverview = {
  /** What this machine is called. */
  name: string;
  /** Only for whoever is at the laptop; null when no phone has reported. */
  there: WorkThere | null;
  projects: {
    project: string;
    place: WorkPlace | null;
    kept: WorkKept[];
    ask: WorkAsk | null;
  }[];
};
