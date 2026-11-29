import type { Contact, ContactEvent, ContactState, Role } from "./types.js";

type Outcome = ContactState | "removed" | "invalid";
type Current = ContactState | "none";

const TRANSITIONS: Record<ContactEvent, Record<Current, Outcome>> = {
  "accept-invite": {
    none: "pending-outgoing",
    "pending-outgoing": "invalid",
    "pending-incoming": "invalid",
    active: "invalid",
    blocked: "invalid",
  },
  "receive-request": {
    none: "pending-incoming",
    "pending-outgoing": "invalid",
    "pending-incoming": "invalid",
    active: "invalid",
    // A block stays silent: the sender learns nothing.
    blocked: "blocked",
  },
  approve: {
    none: "invalid",
    "pending-outgoing": "active",
    "pending-incoming": "active",
    active: "invalid",
    blocked: "invalid",
  },
  decline: {
    none: "invalid",
    "pending-outgoing": "removed",
    "pending-incoming": "removed",
    active: "invalid",
    blocked: "invalid",
  },
  block: {
    none: "blocked",
    "pending-outgoing": "blocked",
    "pending-incoming": "blocked",
    active: "blocked",
    blocked: "blocked",
  },
  unblock: {
    none: "invalid",
    "pending-outgoing": "invalid",
    "pending-incoming": "invalid",
    active: "invalid",
    blocked: "removed",
  },
  remove: {
    none: "invalid",
    "pending-outgoing": "removed",
    "pending-incoming": "removed",
    active: "removed",
    blocked: "removed",
  },
};

export function transition(current: ContactState | undefined, event: ContactEvent): Outcome {
  return TRANSITIONS[event][current ?? "none"];
}

/** GitHub logins compare case-insensitively; store this form. */
export function normalizeLogin(login: string): string {
  return login.toLowerCase();
}

export function roleFor(contact: Contact, projectId: string): Role | undefined {
  return Object.hasOwn(contact.roles, projectId) ? contact.roles[projectId] : undefined;
}
