// A read-only diff listing for the phone's edit cards: classified lines,
// capped so a large patch cannot stall rendering. Text only.

export type DiffLine = { kind: "head" | "hunk" | "add" | "del" | "ctx"; text: string };

export const MAX_DIFF_LINES = 400;
const MAX_LINE = 400;

export function diffLines(diff: string): { lines: DiffLine[]; more: number } {
  const raw = diff.endsWith("\n") ? diff.slice(0, -1).split("\n") : diff.split("\n");
  const lines = raw.slice(0, MAX_DIFF_LINES).map((line): DiffLine => {
    const text = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line;
    if (/^(diff --git |--- |\+\+\+ |index |new file|deleted file|old mode|new mode)/.test(line))
      return { kind: "head", text };
    if (line.startsWith("@@")) return { kind: "hunk", text };
    if (line.startsWith("+")) return { kind: "add", text };
    if (line.startsWith("-")) return { kind: "del", text };
    return { kind: "ctx", text };
  });
  return { lines, more: Math.max(0, raw.length - MAX_DIFF_LINES) };
}
