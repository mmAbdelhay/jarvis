import { MESSAGES, PRIMARY_LANGUAGE, type TaskRefusalReason } from "../src/messages.js";

/** The refusal codes the share channels throw (MESSAGES.taskShareRefusal words each). */
const REFUSAL_CODES: readonly TaskRefusalReason[] = [
  "conv",
  "assignee",
  "unreachable",
  "shared",
  "subtask",
  "deep",
  "notShared",
  "notOwner",
  "self",
  "tooLarge",
  "title",
  "notes",
  "subtasks",
  "subTitle",
  "tags",
];

/**
 * A share channel's refusal. The error text is "<channel>: <code>" (or
 * "<channel>: <free text>"); IPC may prefix it, so only what follows the last
 * ": " counts. A known code gets its worded reason, anything else is shown as is.
 */
export function refusalOf(error: unknown): { code?: string; text: string } {
  const message = error instanceof Error ? error.message : String(error);
  const at = message.lastIndexOf(": ");
  const tail = (at === -1 ? message : message.slice(at + 2)).trim();
  const code = REFUSAL_CODES.find((c) => c === tail);
  return code === undefined
    ? { text: tail }
    : { code, text: MESSAGES.taskShareRefusal(code, PRIMARY_LANGUAGE) };
}
