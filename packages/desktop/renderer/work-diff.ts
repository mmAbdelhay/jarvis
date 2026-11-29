// B3 Task 3: the diff on a proposed-edit card. A contact wrote every byte of
// it, so each line is a span with textContent only; editing (desktop only)
// is a plain textarea whose value is read back.

/** Lines shown before the rest is summarised; the full diff is still applied. */
export const MAX_DIFF_LINES = 2000;

export type WorkDiffView = { element: HTMLElement; value(): string };

function kindOf(line: string): string {
  if (/^(?:diff --git |--- |\+\+\+ |index |(?:old|new|new file|deleted file) mode )/.test(line)) {
    return "work-diff-head";
  }
  if (line.startsWith("@@")) return "work-diff-hunk";
  if (line.startsWith("+")) return "work-diff-add";
  if (line.startsWith("-")) return "work-diff-del";
  return "work-diff-ctx";
}

export function renderWorkDiff(diff: string, opts: { editable?: boolean } = {}): WorkDiffView {
  if (opts.editable) {
    const box = document.createElement("textarea");
    box.className = "work-diff-edit";
    box.spellcheck = false;
    box.value = diff;
    const wrap = document.createElement("div");
    wrap.className = "work-diff-editor";
    wrap.append(box);
    return { element: wrap, value: () => box.value };
  }
  const pre = document.createElement("pre");
  pre.className = "work-diff";
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines.slice(0, MAX_DIFF_LINES)) {
    const span = document.createElement("span");
    span.className = `work-diff-line ${kindOf(line)}`;
    span.textContent = line;
    pre.append(span);
  }
  if (lines.length > MAX_DIFF_LINES) {
    const more = document.createElement("span");
    more.className = "work-diff-more";
    more.textContent = `… ${lines.length - MAX_DIFF_LINES} more lines`;
    pre.append(more);
  }
  return { element: pre, value: () => diff };
}
