// A read-only diff listing for the phone's edit cards: classified lines,
// capped so a large patch cannot stall rendering. Text only. Invisible and
// direction-changing characters are shown as ⟨U+XXXX⟩ (fix round I6), and
// `truncated` says the owner is not seeing the whole change, so Apply stays
// off.

import { revealInvisible } from "./work-store";

export type DiffLine = { kind: "head" | "hunk" | "add" | "del" | "ctx"; text: string };

export const MAX_DIFF_LINES = 400;
const MAX_LINE = 400;

export function diffLines(diff: string): { lines: DiffLine[]; more: number; truncated: boolean } {
  const raw = diff.endsWith("\n") ? diff.slice(0, -1).split("\n") : diff.split("\n");
  let cut = false;
  const lines = raw.slice(0, MAX_DIFF_LINES).map((line): DiffLine => {
    const shown = revealInvisible(line);
    if (shown.length > MAX_LINE) cut = true;
    const text = shown.length > MAX_LINE ? `${shown.slice(0, MAX_LINE)}…` : shown;
    if (/^(diff --git |--- |\+\+\+ |index |new file|deleted file|old mode|new mode)/.test(line))
      return { kind: "head", text };
    if (line.startsWith("@@")) return { kind: "hunk", text };
    if (line.startsWith("+")) return { kind: "add", text };
    if (line.startsWith("-")) return { kind: "del", text };
    return { kind: "ctx", text };
  });
  const more = Math.max(0, raw.length - MAX_DIFF_LINES);
  return { lines, more, truncated: more > 0 || cut };
}
