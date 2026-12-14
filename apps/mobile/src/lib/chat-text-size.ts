// The chat's own text scale (Settings → Chat text size): a multiplier for the fonts of messages,
// their times and the composer, never the rest of the app. The OS font scale still applies on
// top of it. Read synchronously by the chat components (like the clock's format), set from the
// chat-local file whenever it loads or changes.
import { TEXT_SCALE, type TextSize } from "./chat-local";

let scale = 1;
const listeners = new Set<() => void>();

export const chatTextScale = (): number => scale;

export function setChatTextSize(size: TextSize): void {
  const next = TEXT_SCALE[size];
  if (next === scale) return;
  scale = next;
  for (const l of [...listeners]) l();
}

/** Runs `fn` after the scale changes. Returns its removal. */
export function onChatTextScaleChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** `size` (and `lineHeight` when given) multiplied, rounded to a half point, as a style override. */
export function scaledFont(
  base: { fontSize: number; lineHeight?: number },
  by: number = scale,
): { fontSize: number; lineHeight?: number } {
  const r = (n: number): number => Math.round(n * by * 2) / 2;
  return {
    fontSize: r(base.fontSize),
    ...(base.lineHeight === undefined ? {} : { lineHeight: r(base.lineHeight) }),
  };
}
