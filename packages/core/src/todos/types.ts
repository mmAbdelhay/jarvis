import type { ProviderVendor } from "../registry/types.js";

export type Priority = 1 | 2 | 3;
export type PointStatus = "todo" | "doing" | "blocked" | "done";

export type TodoList = {
  id: string;
  name: string;
  kind: "project" | "custom" | "shared";
  project?: string;
  // Always the local user for now; widens to a login when lists are shared.
  owner: "me";
  archived: boolean;
  order: number;
  createdAt: number;
};

// A ticket in an external system. Declared now, unused until tickets land.
export type TicketRef = {
  connectorId: string;
  // Ticket key as the system shows it, e.g. "PAY-1182" or "48213".
  key: string;
  title: string;
  status: string;
  url: string;
  type?: string;
  // Display name of the login used on the ticket system.
  account: string;
  // Set when a fetch sees the ticket closed.
  closedAt?: number;
};

// Default agent account for new sessions started from a point.
export type AgentAccountRef = {
  agentId: string;
  vendor?: ProviderVendor;
};

export type Point = {
  id: string;
  listId: string;
  parentId?: string;
  title: string;
  notes?: string;
  priority: Priority;
  status: PointStatus;
  // ISO date (YYYY-MM-DD) or ISO datetime.
  due?: string;
  remindAt?: number;
  createdAt: number;
  updatedAt: number;
  doneAt?: number;
  agentAccount?: AgentAccountRef;
  ticket?: TicketRef;
  // Lowercase, no leading "+", sorted, unique, at most MAX_TAGS.
  tags: string[];
};

export type Comment = {
  id: string;
  pointId: string;
  author: string;
  text: string;
  at: number;
  editedAt?: number;
};

export type SessionLink = {
  pointId: string;
  sessionId: string;
  agentId: string;
  vendor?: ProviderVendor;
  linkedAt: number;
};
