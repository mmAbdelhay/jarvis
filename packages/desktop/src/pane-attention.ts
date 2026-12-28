// Which Terminal panes have an agent waiting at a question. An agent the user typed into a
// pane is not a Jarvis session, so nothing else notices it waiting: its screen is read once it
// goes quiet, and the process scan only runs when the screen looks like a question. Nothing
// here types anything; answers go through terminal:answer, which reads the screen again.
import { createHash } from "node:crypto";
import { type PanePrompt, readClaudeScreen, readPanePrompt } from "@jarvis/core";
import type { ExternalAgentProcess } from "@jarvis/platform";
import type { PaneAttention, TerminalPaneInfo } from "@jarvis/wire";

/** How long a pane stays quiet before its screen is read. */
export const ATTENTION_QUIET_MS = 1_500;

export type PaneAttentionDeps = {
  panes(): readonly TerminalPaneInfo[];
  screenText(paneKey: string): string | undefined;
  scanAgents(): Promise<readonly ExternalAgentProcess[]>;
  projectOf(cwd: string): string | null;
  onOutput(cb: (paneKey: string) => void): () => void;
  onExit(cb: (paneKey: string) => void): () => void;
  schedule(fn: () => void, ms: number): () => void;
  /** The list changed. */
  changed(): void;
  /** A question that was not there before. */
  asked(item: PaneAttention): void;
};

/** Tells two questions with the same words apart by what they are about. */
export const promptDigest = (prompt: PanePrompt): string =>
  createHash("sha256")
    .update(JSON.stringify([prompt.question, prompt.options.map((o) => o.label), prompt.about]))
    .digest("base64url")
    .slice(0, 22);

export function createPaneAttention(deps: PaneAttentionDeps): {
  list(): PaneAttention[];
  dispose(): void;
} {
  const waiting = new Map<string, PaneAttention>();
  const timers = new Map<string, () => void>();
  let disposed = false;

  const promptOf = (paneKey: string) => readPanePrompt(deps.screenText(paneKey) ?? "");

  function drop(paneKey: string): void {
    if (waiting.delete(paneKey)) deps.changed();
  }

  async function look(paneKey: string): Promise<void> {
    const prompt = promptOf(paneKey);
    if (prompt === undefined) return drop(paneKey);
    const found = {
      question: prompt.question,
      options: prompt.options.map((o) => o.label),
      ...(prompt.about.length > 0 ? { about: prompt.about } : {}),
      digest: promptDigest(prompt),
    };
    const known = waiting.get(paneKey);
    if (known?.digest === found.digest) return;
    // Only an agent in the foreground: a script's own y/n is the shell's business.
    const agent = (await deps.scanAgents()).find(
      (process) => process.terminalPaneKey === paneKey && process.foreground !== false,
    );
    const now = promptOf(paneKey);
    if (disposed) return;
    if (agent === undefined || now === undefined || promptDigest(now) !== found.digest) {
      return drop(paneKey);
    }
    const item: PaneAttention = {
      paneKey,
      agent: agent.agentId,
      project: deps.projectOf(agent.cwd ?? ""),
      ...found,
    };
    waiting.set(paneKey, item);
    deps.changed();
    deps.asked(item);
  }

  function forget(paneKey: string): void {
    timers.get(paneKey)?.();
    timers.delete(paneKey);
    drop(paneKey);
  }

  const stopOutput = deps.onOutput((paneKey) => {
    // Claude works again: that question is over, and the same one may come next.
    if (waiting.has(paneKey) && readClaudeScreen(deps.screenText(paneKey) ?? "").working) {
      drop(paneKey);
    }
    timers.get(paneKey)?.();
    timers.set(
      paneKey,
      deps.schedule(() => {
        timers.delete(paneKey);
        // A failed scan leaves the list as it was; the next output looks again.
        look(paneKey).catch(() => {});
      }, ATTENTION_QUIET_MS),
    );
  });
  const stopExit = deps.onExit(forget);

  return {
    list() {
      const live = new Set(
        deps
          .panes()
          .filter((pane) => !pane.exited)
          .map((pane) => pane.paneKey),
      );
      // Checked again now: an answer typed elsewhere must not linger.
      return [...waiting.values()].filter((item) => {
        const prompt = live.has(item.paneKey) ? promptOf(item.paneKey) : undefined;
        return prompt !== undefined && promptDigest(prompt) === item.digest;
      });
    },
    dispose() {
      disposed = true;
      stopOutput();
      stopExit();
      for (const cancel of timers.values()) cancel();
      timers.clear();
      waiting.clear();
    },
  };
}
