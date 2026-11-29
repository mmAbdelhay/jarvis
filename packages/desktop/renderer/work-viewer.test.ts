// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { WorkShare, WorkViewingText } from "../src/core/collab-work.js";
import { renderShareBanner, renderWorkViewer } from "./work-viewer.js";

const viewing = (over: Partial<WorkViewingText> = {}): WorkViewingText => ({
  id: "share-remote-1",
  login: "bob",
  kind: "terminal",
  title: "app · terminal",
  state: "live",
  seq: 3,
  at: 1,
  text: '$ echo "<img src=x onerror=alert(1)>"\n',
  ...over,
});

describe("renderWorkViewer", () => {
  it("shows who shares what, the text as text, and a stop button; no input", () => {
    const onStop = vi.fn();
    const node = renderWorkViewer(viewing(), onStop);
    expect(node.querySelector("img")).toBeNull();
    expect(node.querySelector("input, textarea")).toBeNull();
    expect(node.querySelector(".work-viewer-text")?.textContent).toBe(viewing().text);
    expect(node.textContent).toContain("@bob is sharing app · terminal (view only)");
    node.querySelector("button")?.click();
    expect(onStop).toHaveBeenCalledWith("share-remote-1");
  });

  it("a stopped share says so and has no stop button", () => {
    const node = renderWorkViewer(viewing({ state: "stopped" }), vi.fn());
    expect(node.textContent).toContain("stopped");
    expect(node.querySelector("button")).toBeNull();
  });
});

describe("renderShareBanner", () => {
  it("says what is shared with whom, each with a stop button", () => {
    const shares: WorkShare[] = [
      { id: "s1", login: "bob", kind: "transcript", title: "app · agent session", at: 1 },
    ];
    const onStop = vi.fn();
    const node = renderShareBanner(shares, onStop);
    expect(node?.textContent).toContain("Sharing app · agent session with @bob");
    node?.querySelector("button")?.click();
    expect(onStop).toHaveBeenCalledWith("s1");
    expect(renderShareBanner([], onStop)).toBeUndefined();
  });
});
