// What a fresh This phone still needs before it can do work. A step is open only once the phone's
// own core has said so: an unread answer shows nothing rather than a false "not signed in".
import { STARTER_PROJECT } from "./phone-terminal";

export type StartStep = "accounts" | "github" | "claude" | "project";

export function openSteps(known: {
  accounts: readonly unknown[] | undefined;
  /** GitHub accounts the projects here use that are not signed in. */
  needed?: readonly string[];
  agents: readonly { command: string; signedIn: boolean }[] | undefined;
  projects: readonly { name: string }[] | undefined;
}): StartStep[] {
  // One command per account: its own folder in front, or a program of its own.
  const claude = known.agents?.filter((agent) => !agent.signedIn) ?? [];
  const github = (known.needed?.length ?? 0) || (known.accounts?.length === 0 ? 1 : 0);
  const steps: StartStep[] = [];
  // Several accounts have a page of their own.
  if (github > 1 || claude.length > 1) steps.push("accounts");
  else {
    if (github === 1) steps.push("github");
    if (claude.length === 1) steps.push("claude");
  }
  if (known.projects?.every((project) => project.name === STARTER_PROJECT)) steps.push("project");
  return steps;
}
