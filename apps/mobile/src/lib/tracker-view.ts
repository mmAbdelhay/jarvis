// What the Tracker screens show, worked out from the core's answers. Pure: no
// React, no bridge.
import type {
  Action,
  ActionKind,
  EnvironmentStatus,
  FeatureStatus,
  PullRequest,
} from "@jarvis/core/tracker";
import type { MessageKey } from "./i18n";

export type Tone = "good" | "warn" | "bad" | "info" | "dim";

const ENV_TONE: Record<EnvironmentStatus, Tone> = {
  in: "good",
  partial: "warn",
  "pr-open": "info",
  "blocked-by-stack": "bad",
  missing: "dim",
  held: "warn",
  "not-targeted": "dim",
  unknown: "warn",
};

export const envTone = (status: EnvironmentStatus): Tone => ENV_TONE[status] ?? "dim";

export const envKey = (status: EnvironmentStatus): MessageKey =>
  `tracker.env.${status}` as MessageKey;

/** The environment a feature goes to next: the first, in promotion order, it is targeted at and
 *  is not fully in. Held ones are skipped, as their hold says. Undefined: nothing left. */
export function nextEnvironment(status: FeatureStatus): string | undefined {
  return status.environments.find(
    (cell) => cell.status !== "in" && cell.status !== "not-targeted" && cell.status !== "held",
  )?.environment;
}

export function failingChecks(status: FeatureStatus | null): boolean {
  return status?.environments.some((cell) => cell.flags.includes("checks-failing")) ?? false;
}

export type Checks = "passing" | "failing" | "pending" | "none";

/** One word for a pull request's checks, whatever the core's spelling of the state. */
export function checksOf(pull: Pick<PullRequest, "checksState">): Checks {
  const state = String(pull.checksState);
  if (/pass|success/i.test(state)) return "passing";
  if (/fail|error/i.test(state)) return "failing";
  if (/pend|running|progress/i.test(state)) return "pending";
  return "none";
}

export const checksKey = (checks: Checks): MessageKey => `tracker.checks.${checks}` as MessageKey;

const KINDS: readonly ActionKind[] = [
  "send-to-environment",
  "continue-conflict",
  "sync-copy",
  "merge-stack-next",
  "rebase-stack-child",
  "delete-branches",
  "restore-branch",
];

export const kindKey = (kind: ActionKind): MessageKey =>
  `tracker.kind.${KINDS.includes(kind) ? kind : "other"}` as MessageKey;

export const stateKey = (state: Action["state"]): MessageKey =>
  `tracker.state.${state}` as MessageKey;

/** States that will still change on their own. */
export const stillRunning = (state: Action["state"]): boolean =>
  state === "approved" || state === "running";
