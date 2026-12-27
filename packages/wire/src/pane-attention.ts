// A question an agent is waiting at in a Terminal pane (terminal:attention), for agents the
// user started by typing, which are not Jarvis sessions. Answered with terminal:answer.
// Parsed field by field like the rest of this package.
import { isSubscriptionKey } from "./protocol.js";

export const PANE_ATTENTION_CHANNEL = "terminal:attention";
export const PANE_ATTENTION_CHANGED = "terminal:attentionChanged";

export type PaneAttention = {
  paneKey: string;
  /** The configured agent's id, which names the account ("claude-acme"). */
  agent: string;
  project: string | null;
  question: string;
  options: string[];
  /** What it is about, such as the command. Can hold secrets: for the open app, never a push. */
  about?: string[];
  /** Names this exact question; sent back with the answer. Absent from an older core. */
  digest?: string;
};

export function parsePaneAttention(value: unknown): PaneAttention[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const raw = entry as Record<string, unknown>;
    const { paneKey, agent, project, question, options, about, digest } = raw;
    if (!isSubscriptionKey(paneKey)) return [];
    if (typeof agent !== "string" || typeof question !== "string" || !Array.isArray(options)) {
      return [];
    }
    const labels = options
      .slice(0, 12)
      .filter((label): label is string => typeof label === "string")
      .map((label) => label.slice(0, 200));
    if (labels.length < 2 || labels.length !== Math.min(options.length, 12)) return [];
    return [
      {
        paneKey,
        agent: agent.slice(0, 64),
        project: typeof project === "string" && project !== "" ? project.slice(0, 120) : null,
        question: question.slice(0, 500),
        options: labels,
        ...(Array.isArray(about) && about.length > 0
          ? {
              about: about
                .filter((row): row is string => typeof row === "string")
                .slice(0, 31)
                .map((row) => row.slice(0, 1000)),
            }
          : {}),
        ...(typeof digest === "string" && /^[\w-]{1,64}$/.test(digest) ? { digest } : {}),
      },
    ];
  });
}
