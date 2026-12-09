// B3 Task 3: the diff on a proposed-edit card. A contact wrote every byte of
// it, so each line is a span with textContent only; editing (desktop only)
// is a plain textarea whose value is read back.

// Mirrors @jarvis/core's invisible set (collab/work.ts): bidi controls, zero
// widths, tags, variation selectors and the like, shown as ⟨U+XXXX⟩ so a
// reviewer sees every character git would write (fix round I6).
const INVISIBLE_SOURCE =
  "[\\p{Cc}\\p{Cf}\\p{Co}\\u00ad\\u034f\\u115f\\u1160\\u180b-\\u180f\\u2028\\u2029\\u2800\\u3164\\ufe00-\\ufe0f\\uffa0\\u{e0000}-\\u{e007f}\\u{e0100}-\\u{e01ef}]";
const INVISIBLE = new RegExp(INVISIBLE_SOURCE, "gu");

export function revealInvisible(text: string): string {
  return text.replace(INVISIBLE, (c) =>
    c === "\t" ? c : `⟨U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );
}

/** Lines shown before the rest is summarised; the full diff is still applied. */
export const MAX_DIFF_LINES = 2000;

/** `truncated`: lines were left out, so the owner has not seen the whole change. */
export type WorkDiffView = { element: HTMLElement; value(): string; truncated: boolean };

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
    box.className = "work-diff-edit collab-control";
    box.spellcheck = false;
    box.value = diff;
    const wrap = document.createElement("div");
    wrap.className = "work-diff-editor";
    wrap.append(box);
    return { element: wrap, value: () => box.value, truncated: false };
  }
  const pre = document.createElement("pre");
  pre.className = "work-diff";
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines.slice(0, MAX_DIFF_LINES)) {
    const span = document.createElement("span");
    span.className = `work-diff-line ${kindOf(line)}`;
    span.textContent = revealInvisible(line);
    pre.append(span);
  }
  if (lines.length > MAX_DIFF_LINES) {
    const more = document.createElement("span");
    more.className = "work-diff-more";
    more.textContent = `… ${lines.length - MAX_DIFF_LINES} more lines`;
    pre.append(more);
  }
  return { element: pre, value: () => diff, truncated: lines.length > MAX_DIFF_LINES };
}
