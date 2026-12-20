// The non-Electron shapes from PT packages/shared/src/ipc.ts. Demo/--no-sync (`RefreshSyncOff`),
// app info, desktop integration and the window API are left out: Jarvis has its own.
import type { ChangeSetUnavailableReason, EnvironmentBranchUnreadableReason } from "./errors.js";
import type { RepositorySyncRun } from "./model.js";

export interface GitCheck {
  ok: boolean;
  /** Parsed version such as "2.56.0", or null when git could not be run. */
  version: string | null;
  minimum: string;
  message: string;
}

/** What a failed call tells the renderer: core's error classes don't survive IPC, so they're mapped. */
export type TrackerErrorKind = "not-found" | "conflict" | "validation" | "service-closed" | "other";

export interface TrackerError {
  kind: TrackerErrorKind;
  message: string;
  /** `not-found` from a lookup: what was looked for, e.g. `feature`; also `conflict` naming the workspace that holds it. */
  entity?: string;
  /** `not-found` from a lookup: the id or label that wasn't found. */
  id?: string;
  /** `validation`: the field at fault, e.g. `filter.status`. */
  field?: string;
  /**
   * `other` from a branch read (Jarvis, P3): why a branch has no change set yet, or why an
   * environment branch can't be read, so a screen says it without parsing the message.
   */
  reason?: ChangeSetUnavailableReason | EnvironmentBranchUnreadableReason;
}

export interface TrackerSuccess<Value> {
  ok: true;
  value: Value;
}

export interface TrackerFailure {
  ok: false;
  error: TrackerError;
}

/** Every service call answers this way, so a rejection never loses its kind on the way through IPC. */
export type TrackerResult<Value> = TrackerSuccess<Value> | TrackerFailure;

export interface RefreshSynced {
  outcome: "synced";
  runs: RepositorySyncRun[];
}

/** The refresh button's answer. Jarvis has no sync-off launch, so this is the only outcome. */
export type RefreshResult = RefreshSynced;

/** The MCP server as Settings shows it; never holds the token. */
export interface McpStatus {
  /** The `mcpEnabled` setting. */
  enabled: boolean;
  /** Listening now; false while off, or when starting failed. */
  running: boolean;
  port: number;
  /** Why it isn't running though enabled, e.g. the port is in use. */
  error?: string;
}
