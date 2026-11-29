// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { MAX_DIFF_LINES, renderWorkDiff } from "./work-diff.js";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,2 @@",
  " keep",
  '-<img src=x onerror="alert(1)">',
  "+new",
  "",
].join("\n");

describe("renderWorkDiff", () => {
  it("renders each line as text with its kind, never as markup", () => {
    const view = renderWorkDiff(DIFF);
    expect(view.element.querySelector("img")).toBeNull();
    const lines = [...view.element.querySelectorAll(".work-diff-line")];
    expect(lines.map((l) => l.textContent)).toEqual(DIFF.split("\n").slice(0, -1));
    expect(lines.map((l) => l.className.replace("work-diff-line ", ""))).toEqual([
      "work-diff-head",
      "work-diff-head",
      "work-diff-head",
      "work-diff-hunk",
      "work-diff-ctx",
      "work-diff-del",
      "work-diff-add",
    ]);
    expect(view.value()).toBe(DIFF);
  });

  it("shows only the first lines of a very long diff, with a note", () => {
    const long = Array.from({ length: MAX_DIFF_LINES + 10 }, (_, i) => `+${i}`).join("\n");
    const view = renderWorkDiff(long);
    expect(view.element.querySelectorAll(".work-diff-line")).toHaveLength(MAX_DIFF_LINES);
    expect(view.element.textContent).toContain("10 more lines");
    expect(view.truncated).toBe(true);
    expect(renderWorkDiff(DIFF).truncated).toBe(false);
  });

  it("shows bidi and invisible characters visibly, tabs kept", () => {
    const diff = " a\u202eb\u200bc\u{e0041}\td\n-x\u00ady\n x\u2028y\u2029z\u2800\n";
    const lines = [...renderWorkDiff(diff).element.querySelectorAll(".work-diff-line")];
    expect(lines.map((l) => l.textContent)).toEqual([
      " a⟨U+202E⟩b⟨U+200B⟩c⟨U+E0041⟩\td",
      "-x⟨U+00AD⟩y",
      " x⟨U+2028⟩y⟨U+2029⟩z⟨U+2800⟩",
    ]);
  });

  it("lets the owner edit the diff in a text box when editable", () => {
    const view = renderWorkDiff(DIFF, { editable: true });
    const box = view.element.querySelector("textarea");
    expect(box?.value).toBe(DIFF);
    if (box) box.value = DIFF.replace("+new", "+newer");
    expect(view.value()).toBe(DIFF.replace("+new", "+newer"));
  });
});
