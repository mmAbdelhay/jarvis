/** What a contact may do in one project, weakest to strongest. */
export type Role = "viewer" | "chat" | "agent-chat" | "propose-edits" | "live-edit";

export type CollabAction =
  | "view-shared"
  | "chat"
  | "call"
  | "message-agent"
  | "join-room"
  | "propose-edit"
  | "apply-edit"
  | "live-edit";

/** `ask` means the owner is prompted: anything that changes their machine. */
export type Decision = "allow" | "ask" | "deny";

export type ContactState = "pending-outgoing" | "pending-incoming" | "active" | "blocked";

export type Contact = {
  /** Lowercase GitHub login: the identity key. */
  login: string;
  /** The login as GitHub spells it. */
  displayLogin: string;
  name?: string;
  fp: string;
  mbox: string;
  /** The contact's home relay (ws(s):// mailbox URL). Absent: use our own relay. */
  relay?: string;
  state: ContactState;
  /** While blocked: the state it had before, so unblock restores exactly that. Absent: unknown. */
  blockedFrom?: Exclude<ContactState, "blocked">;
  /** Role per project id. */
  roles: Record<string, Role>;
  addedAt: number;
};

export type ContactEvent =
  | "accept-invite"
  | "receive-request"
  | "approve"
  | "decline"
  | "block"
  | "unblock"
  | "remove";
