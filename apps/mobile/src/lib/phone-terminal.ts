// Opening a terminal on this phone with a command typed, not run: the owner presses enter.

import { loadProjectChoices } from "./new-session";
import type { RpcClient } from "./rpc-client";
import { type TerminalOpenOutcome, openTerminal } from "./terminal-open";

/** The project the image comes with, so a terminal can open before any work is on the phone. */
export const STARTER_PROJECT = "phone";

type Core = Pick<RpcClient, "call">;

export async function terminalProject(core: Core): Promise<string | undefined> {
  const loaded = await loadProjectChoices(core);
  if (!loaded.ok) return undefined;
  const { projects } = loaded;
  return (projects.find((p) => p.name === STARTER_PROJECT) ?? projects[0])?.name;
}

export async function typeInTerminal(
  core: Core,
  command: string,
  project?: string,
): Promise<TerminalOpenOutcome> {
  const where = project ?? (await terminalProject(core));
  if (where === undefined) return { ok: false, text: "common.loadFailed" };
  const opened = await openTerminal(core, where);
  if (opened.ok) {
    const typed = await core.call("terminal:input", [opened.tabId, command], {
      whenNotOpen: "reject",
    });
    if (!typed.ok) return { ok: false, text: "common.loadFailed" };
  }
  return opened;
}

// The image's own rules (packages/phone-image/src/clone.mjs), which also keep the shell out.
const REPO =
  /^(?:https:\/\/github\.com\/)?[A-Za-z0-9][A-Za-z0-9_-]{0,38}\/(?!-)[A-Za-z0-9._-]{1,104}\/?$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// GitHub's own rule, as packages/platform/src/github-account.ts holds it.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/;

/** Undefined for anything the image would refuse. `account` is recorded on this repository only:
 *  the phone's active GitHub account, which other projects push as, is never touched. */
export function cloneCommand(repo: string, name: string, account?: string): string | undefined {
  const from = repo.trim();
  const as = name.trim();
  if (!REPO.test(from) || (as !== "" && !NAME.test(as))) return undefined;
  if (account !== undefined && !LOGIN.test(account)) return undefined;
  const flag = account === undefined ? "" : `--account ${account} `;
  return `jarvis-phone project clone ${flag}${from}${as === "" ? "" : ` ${as}`}`;
}
