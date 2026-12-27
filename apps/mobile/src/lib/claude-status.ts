// What the Chat view says Claude is doing, and the small labels around it.

import type { ChatTool, ClaudeView } from "@jarvis/wire";

type Claude = Extract<ClaudeView, { kind: "claude" }>;

export type ClaudeStatus = {
  kind: "working" | "waiting" | "error" | "asking";
  time?: string;
  retry?: string;
  detail?: string;
};

/** Undefined only when Claude is idle. A laptop that sends no status still
 *  shows its spinner line. */
export function claudeStatus(view: Claude): ClaudeStatus | undefined {
  if (view.prompt !== undefined) return { kind: "asking" };
  if (view.status !== undefined) return view.status;
  const working = view.working?.trim();
  if (working !== undefined && working !== "") return { kind: "working", detail: working };
  return view.turns.at(-1)?.tools.at(-1)?.running === true ? { kind: "working" } : undefined;
}

export function elapsed(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  if (whole < 60) return `${whole}s`;
  return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
}

export function retryText(retry: string): string {
  return retry.replace(/\s*seconds?$/i, "s");
}

export function toolState(tool: ChatTool): "running" | "done" | "failed" | undefined {
  if (tool.failed !== undefined) return tool.failed ? "failed" : "done";
  return tool.running === true ? "running" : undefined;
}

/** "claude-opus-5-6" as "Opus 5.6"; anything else as it came. */
export function modelName(model: string): string {
  const named = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/.exec(model);
  const older = /^claude-(\d{1,2})(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?$/.exec(model);
  const parts =
    named !== null
      ? [named[1], named[2], named[3]]
      : older !== null
        ? [older[3], older[1], older[2]]
        : undefined;
  if (parts === undefined) return model;
  const [family = "", major, minor] = parts;
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}`;
}
