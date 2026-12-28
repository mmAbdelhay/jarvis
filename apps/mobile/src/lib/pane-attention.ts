// Agents the user started by typing in a terminal and that now wait at a question
// (terminal:attention): for Home, Workspace and the terminal itself. Answering goes through
// terminal:answer, which reads the pane's screen again before it types.
import { PANE_ATTENTION_CHANGED, type PaneAttention, parsePaneAttention } from "@jarvis/wire";
import { useCallback, useEffect, useState } from "react";
import type { RpcClient } from "./rpc-client";
import type { AnswerOutcome } from "./session-prompt";

/** Home's card ids for a pane, apart from session ids. */
export const PANE_PREFIX = "pane:";

export function paneRoute(paneKey: string): {
  pathname: "/terminal/[paneKey]";
  params: { paneKey: string; tabId: string };
} {
  return {
    pathname: "/terminal/[paneKey]",
    params: { paneKey, tabId: paneKey.split(":")[0] ?? paneKey },
  };
}

/** "shop · claude-acme": the project and the account that asks. */
export function attentionContext(item: PaneAttention): string {
  return [item.project, item.agent].filter((part) => part !== null).join(" · ");
}

export async function fetchAttention(client: Pick<RpcClient, "call">): Promise<PaneAttention[]> {
  const result = await client.call("terminal:attention", [], { whenNotOpen: "reject" });
  return result.ok ? parsePaneAttention(result.value) : [];
}

export async function answerPane(
  client: Pick<RpcClient, "call">,
  paneKey: string,
  index: number,
  label: string,
  /** The question the card showed; an older core sent none and ignores it. */
  digest?: string,
): Promise<AnswerOutcome> {
  const args = [paneKey, index, label, ...(digest === undefined ? [] : [digest])];
  const result = await client.call("terminal:answer", args, { whenNotOpen: "reject" });
  if (!result.ok) return "offline";
  const value = result.value as { ok?: unknown } | null;
  return value?.ok === true ? "answered" : "changed";
}

export function usePaneAttention(client: RpcClient): { items: PaneAttention[]; reload(): void } {
  const [items, setItems] = useState<PaneAttention[]>([]);
  const load = useCallback(() => {
    void fetchAttention(client).then(setItems);
  }, [client]);
  useEffect(() => {
    const stopPush = client.onPush(PANE_ATTENTION_CHANGED, load);
    client.subscribe(PANE_ATTENTION_CHANGED);
    const stopState = client.onState((state) => {
      if (state === "open") load();
    });
    load();
    return () => {
      client.unsubscribe(PANE_ATTENTION_CHANGED);
      stopPush();
      stopState();
    };
  }, [client, load]);
  return { items, reload: load };
}
