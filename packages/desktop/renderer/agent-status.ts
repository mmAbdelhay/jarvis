// What the project tree says about an agent, from what the Office's watcher
// reads. Pure, so every rule is testable with plain data.

import type { OfficeEntry } from "../src/office-activity.js";

export type AgentStatus = "waiting" | "done" | "working" | "idle";

/** Most urgent first. Done outranks working: it wants the owner to look,
 *  a running turn does not. */
const URGENCY: readonly AgentStatus[] = ["waiting", "done", "working", "idle"];

export function statusOf(entry: OfficeEntry): AgentStatus {
  if (entry.state === "question") return "waiting";
  if (entry.state === "busy") return "working";
  // "unknown" lands on idle: a failed read is no reason to call for attention.
  return entry.state === "idle" && entry.unseen === true ? "done" : "idle";
}

export function mostUrgent(statuses: readonly AgentStatus[]): AgentStatus | undefined {
  return URGENCY.find((status) => statuses.includes(status));
}
