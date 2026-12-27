// Opens (or finds) the Claude session of a repository's project and leaves a
// message in its compose box. Nothing is sent for the user.
import { setPaneDraft } from "./pane-draft";
import type { RpcClient } from "./rpc-client";

export type AskClaude =
  | { ok: true; paneKey: string; tabId: string }
  | { ok: false; reason: "old" | "no-project" | "not-claude" | "failed" };

export async function askClaude(
  client: Pick<RpcClient, "call">,
  repository: string,
  message: string,
): Promise<AskClaude> {
  const reply = await client.call("claudeSession:open", [repository], { whenNotOpen: "reject" });
  if (!reply.ok) {
    const old = reply.error.kind === "remote" && /forbidden|unknown/i.test(reply.error.text);
    return { ok: false, reason: old ? "old" : "failed" };
  }
  const answer = reply.value as {
    ok?: unknown;
    reason?: unknown;
    value?: { paneKey?: unknown; tabId?: unknown };
  };
  const paneKey = answer?.value?.paneKey;
  const tabId = answer?.value?.tabId;
  if (answer?.ok !== true || typeof paneKey !== "string" || typeof tabId !== "string") {
    const reason = answer?.reason;
    return {
      ok: false,
      reason: reason === "no-project" || reason === "not-claude" ? reason : "failed",
    };
  }
  setPaneDraft(paneKey, message);
  return { ok: true, paneKey, tabId };
}

export type CheckInfo = { name: string; link: string; log: string; rerunnable: boolean };

/** The first message for "Fix with Claude": each failing check, its page and the end of its log. */
export function fixMessage(
  intro: string,
  pull: { repository: string; number: number; branch: string },
  checks: readonly CheckInfo[],
): string {
  return [
    `${intro} ${pull.repository}#${pull.number} (${pull.branch})`,
    ...checks.map((check) =>
      [
        `- ${check.name} ${check.link}`.trim(),
        check.log === "" ? "" : `\`\`\`\n${check.log}\n\`\`\``,
      ]
        .filter((part) => part !== "")
        .join("\n"),
    ),
  ].join("\n\n");
}
