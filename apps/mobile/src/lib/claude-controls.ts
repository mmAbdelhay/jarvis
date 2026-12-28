// The Chat view's own controls, as steps over what the pane already
// understands: keys and typed text.

import type { ClaudeMode, ClaudeView } from "@jarvis/wire";

export const CLAUDE_MODES: readonly ClaudeMode[] = ["default", "acceptEdits", "plan", "auto"];

/** What a pane shows right before keys go to it. "asking": a question is up,
 *  where Enter would accept its highlighted "Yes". "unknown": it could not be
 *  read, or is not the program the keys are for. Only "clear" takes keys. */
export type PaneRead = "clear" | "asking" | "unknown";

/** `view` is a fresh one, undefined when the read failed. "missing": a laptop
 *  too old to have the Claude view; its shell lines go as they always did. */
export function paneRead(
  view: ClaudeView | "missing" | undefined,
  expected?: "claude" | "shell",
): PaneRead {
  if (view === "missing") return expected === "claude" ? "unknown" : "clear";
  if (view === undefined) return "unknown";
  if (view.kind === "claude" && (view.prompt !== undefined || view.asking)) return "asking";
  if (expected === undefined) return "clear";
  return (view.kind === "claude") === (expected === "claude") ? "clear" : "unknown";
}

/** Shift+Tab is the only way Claude changes mode, and which modes its cycle
 *  holds depends on the account: press until the screen shows the wanted one,
 *  at most once around. Read before every press: a question may come up. */
export async function switchMode(deps: {
  target: ClaudeMode;
  read(): Promise<{ held: PaneRead; mode?: ClaudeMode | undefined }>;
  /** False when the key did not go. */
  press(): Promise<boolean>;
  wait(): Promise<void>;
}): Promise<"done" | "stopped" | "asking" | "unknown"> {
  for (let presses = 0; presses <= CLAUDE_MODES.length; presses++) {
    const { held, mode } = await deps.read();
    if (held !== "clear") return held;
    if ((mode ?? "default") === deps.target) return "done";
    if (presses === CLAUDE_MODES.length || !(await deps.press())) break;
    await deps.wait();
  }
  return "stopped";
}

/** How often to look for the question to go after Esc. */
const ESC_LOOKS = 3;

/** A message, or another answer to a pending question. Typed straight into
 *  Claude's menu, Enter would accept the highlighted "Yes": the question is
 *  closed with Esc first, and only one the person has seen. */
export async function answerInstead<R>(deps: {
  /** The question was on this screen when they pressed send. */
  seen: boolean;
  look(): Promise<PaneRead>;
  refuse(held: Exclude<PaneRead, "clear">): R;
  escape(): Promise<R>;
  sent(result: R): boolean;
  wait(): Promise<void>;
  submit(): Promise<R>;
}): Promise<R> {
  let held = await deps.look();
  if (held === "asking" && deps.seen) {
    const escaped = await deps.escape();
    if (!deps.sent(escaped)) return escaped;
    for (let looks = 0; looks < ESC_LOOKS && held === "asking"; looks++) {
      await deps.wait();
      held = await deps.look();
    }
  }
  return held === "clear" ? deps.submit() : deps.refuse(held);
}

type Claude = Extract<ClaudeView, { kind: "claude" }>;

/** The tool a pending question is about: the newest one with no result yet. */
export function pendingTool(view: Claude) {
  if (view.prompt === undefined) return undefined;
  const tool = view.turns.at(-1)?.tools.at(-1);
  if (tool === undefined || tool.failed !== undefined) return undefined;
  return tool.command === undefined && tool.diff === undefined ? undefined : tool;
}

/** The last thing the user asked, for "Try again". */
export function lastAsked(view: Claude): string | undefined {
  return view.turns.findLast((turn) => turn.role === "user" && turn.text.trim() !== "")?.text;
}
