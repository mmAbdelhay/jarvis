import type { CollabAction, Decision, Role } from "./types.js";

/** Ascending: each role includes everything the one before it may do. */
export const ROLES: readonly Role[] = [
  "viewer",
  "chat",
  "agent-chat",
  "propose-edits",
  "live-edit",
];

const A = "allow";
const K = "ask";
const D = "deny";

/** Decision per action, in ROLES order. No role at all is always `deny`. */
const MATRIX: Record<CollabAction, readonly [Decision, Decision, Decision, Decision, Decision]> = {
  "view-shared": [A, A, A, A, A],
  // Not consulted: chat and calls are open to every active contact, whatever their role
  // (SECURITY.md "People chat and file transfer", "Calls between contacts"). Kept so the matrix stays total.
  chat: [D, A, A, A, A],
  call: [D, A, A, A, A],
  "message-agent": [D, D, K, K, A],
  "join-room": [D, D, A, A, A],
  "propose-edit": [D, D, D, A, A],
  "apply-edit": [D, D, D, K, K],
  "live-edit": [D, D, D, D, A],
};

export function decide(role: Role | undefined, action: CollabAction): Decision {
  if (role === undefined) return D;
  return MATRIX[action]?.[ROLES.indexOf(role)] ?? D;
}
