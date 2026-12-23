import { describe, expect, it } from "vitest";
import { labelPanes } from "./review-panes.js";

describe("labelPanes", () => {
  it("labels panes like the page did", () => {
    expect(
      labelPanes(
        [
          { id: "tab-1", kind: "terminal", project: "jarvis", title: "zsh" },
          {
            id: "tab-2",
            kind: "terminal",
            project: "api",
            customTitle: "server",
          },
          { id: "w", kind: "web", project: "x" },
        ],
        (id) =>
          id === "tab-1" ? [{ paneKey: "tab-1" }, { paneKey: "tab-1:p2" }] : [{ paneKey: "tab-2" }],
        "Terminal",
      ),
    ).toEqual([
      { paneKey: "tab-1", label: "jarvis — zsh · 1" },
      { paneKey: "tab-1:p2", label: "jarvis — zsh · 2" },
      { paneKey: "tab-2", label: "api — server" },
    ]);
  });

  it("falls back to the given name for an untitled tab and skips non-terminal tabs", () => {
    expect(
      labelPanes(
        [
          { id: "t", kind: "terminal", project: "p", title: "" },
          { id: "w", kind: "web", project: "p", title: "Docs" },
        ],
        (id) => [{ paneKey: id }],
        "Terminal",
      ),
    ).toEqual([{ paneKey: "t", label: "p — Terminal" }]);
  });

  it("exposes only paneKey and label, never a path or other tab field", () => {
    const [only] = labelPanes(
      [
        {
          id: "t",
          kind: "terminal",
          project: "p",
          title: "zsh",
          cwd: "/Users/me/secret",
        } as never,
      ],
      (id) => [{ paneKey: id, cwd: "/x" } as never],
      "Terminal",
    );
    expect(Object.keys(only!).sort()).toEqual(["label", "paneKey"]);
  });
});
