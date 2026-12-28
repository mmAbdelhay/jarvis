// What the laptop lets a phone keep a copy of, per project, and whether the
// project's jobs may go to a runner. The laptop owns this table; a phone only
// reads it. `live` is the default everywhere: nothing is copied, and a signed-in
// phone works on the project over the live connection exactly as before.

export const PHONE_ACCESS_LEVELS = ["live", "read", "edit", "full"] as const;
export type PhoneAccessLevel = (typeof PHONE_ACCESS_LEVELS)[number];

export const RUNNER_ACCESS_LEVELS = ["off", "jobs"] as const;
export type RunnerAccessLevel = (typeof RUNNER_ACCESS_LEVELS)[number];

export type ProjectAccess = { phone: PhoneAccessLevel; runner: RunnerAccessLevel };

export const DEFAULT_PROJECT_ACCESS: Readonly<ProjectAccess> = Object.freeze({
  phone: "live",
  runner: "off",
});

export function isPhoneAccessLevel(value: unknown): value is PhoneAccessLevel {
  return (PHONE_ACCESS_LEVELS as readonly unknown[]).includes(value);
}

export function isRunnerAccessLevel(value: unknown): value is RunnerAccessLevel {
  return (RUNNER_ACCESS_LEVELS as readonly unknown[]).includes(value);
}

/** Whether a phone may hold any copy of the project at this level. */
export function mayKeepCopy(level: PhoneAccessLevel): boolean {
  return level !== "live";
}
