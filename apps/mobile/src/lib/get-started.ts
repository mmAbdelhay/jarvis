// What a fresh This phone still needs before it can do work. A step is open only once the phone's
// own core has said so: an unread answer shows nothing rather than a false "not signed in".
import { STARTER_PROJECT } from "./phone-terminal";

export type StartStep = "github" | "claude" | "project";

export function openSteps(known: {
  accounts: readonly unknown[] | undefined;
  agents: readonly { command: string; signedIn: boolean }[] | undefined;
  projects: readonly { name: string }[] | undefined;
}): StartStep[] {
  const claude = known.agents?.find((agent) => /(^|\/)claude(\s|$)/.test(agent.command));
  const steps: StartStep[] = [];
  if (known.accounts?.length === 0) steps.push("github");
  if (claude !== undefined && !claude.signedIn) steps.push("claude");
  if (known.projects?.every((project) => project.name === STARTER_PROJECT)) steps.push("project");
  return steps;
}
