// What the Sync screen lists as waiting.
import { type Language, type MessageKey, t } from "./i18n";
import type { QueuedOp, TodosOffline } from "./todos-offline";

export function waitingLines(
  language: Language,
  queue: readonly QueuedOp[],
): { id: string; text: string }[] {
  return queue.map((op) => {
    const text =
      op.kind === "addSubtask"
        ? op.title
        : op.kind === "setStatus"
          ? t(language, `todos.status.${op.status}` as MessageKey)
          : op.text;
    return { id: op.opId, text: t(language, `sync.item.${op.kind}`, { text }) };
  });
}

/** "Sync now": done only when the laptop was reached and nothing is left over. */
export async function syncNow(
  offline: TodosOffline,
  call: Parameters<TodosOffline["replay"]>[0],
): Promise<"done" | "failed"> {
  try {
    const result = await offline.replay(call);
    return result.failed || offline.queue().length > 0 ? "failed" : "done";
  } catch {
    return "failed";
  }
}
