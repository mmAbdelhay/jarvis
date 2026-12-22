// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  currentView,
  onViewChange,
  setHostedOverlay,
  setMachineShown,
  setScreenshotToastOpen,
  setWorkspaceMenuOpen,
  showView,
} from "./views.js";

// Minimal harness, same shape as app.test.ts's: lay down the ids showView
// touches and nothing else.
function layout(): void {
  document.body.innerHTML = `
    <button id="nav-dashboard"></button>
    <button id="nav-people"></button>
    <button id="nav-changes"></button>
    <button id="nav-reviews"></button>
    <button id="nav-tracker"></button>
    <button id="nav-session"></button>
    <button id="nav-workspace"></button>
    <button id="nav-settings"></button>
    <div id="view-dashboard"></div>
    <div id="view-people" hidden></div>
    <div id="view-changes" hidden></div>
    <div id="view-reviews" hidden></div>
    <div id="view-tracker" hidden></div>
    <div id="view-session" hidden></div>
    <div id="view-workspace" hidden></div>
    <div id="view-office" hidden></div>
    <div id="view-settings" hidden></div>`;
}

type Call = boolean;

function stubBridge(): Call[] {
  const calls: Call[] = [];
  (globalThis as unknown as { window: Window }).window.jarvis = {
    setWorkspaceVisible: (visible: boolean) => {
      calls.push(visible);
      return Promise.resolve();
    },
  } as never;
  return calls;
}

describe("showView", () => {
  beforeEach(() => {
    layout();
  });

  it("shows only the named view", () => {
    stubBridge();

    showView("workspace");

    expect(document.getElementById("view-workspace")?.hasAttribute("hidden")).toBe(false);
    expect(document.getElementById("view-dashboard")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("view-changes")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("view-session")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("view-settings")?.hasAttribute("hidden")).toBe(true);
  });

  it("shows People and hides every other route, including Workspace's hosted view", () => {
    const calls = stubBridge();
    showView("workspace");

    showView("people");

    expect(document.getElementById("view-people")?.hasAttribute("hidden")).toBe(false);
    expect(document.getElementById("view-workspace")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("view-dashboard")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("nav-people")?.classList.contains("nav-btn--on")).toBe(true);
    expect(currentView()).toBe("people");
    expect(calls[calls.length - 1]).toBe(false);
  });

  it("shows Settings and hides every other route, including Workspace's hosted view", () => {
    const calls = stubBridge();
    showView("workspace");

    showView("settings");

    expect(document.getElementById("view-settings")?.hasAttribute("hidden")).toBe(false);
    expect(document.getElementById("view-workspace")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("nav-settings")?.classList.contains("nav-btn--on")).toBe(true);
    // Leaving Workspace must still hide the hosted browser view — the same
    // choke point every other route change already goes through.
    expect(calls.at(-1)).toBe(false);
  });

  it("marks the matching nav button as current", () => {
    stubBridge();

    showView("workspace");

    expect(document.getElementById("nav-workspace")?.classList.contains("nav-btn--on")).toBe(true);
    expect(document.getElementById("nav-dashboard")?.classList.contains("nav-btn--on")).toBe(false);
  });

  it("shows the Reviews page and hides every other route", () => {
    const calls = stubBridge();
    showView("workspace");

    showView("reviews");

    expect(document.getElementById("view-reviews")?.hasAttribute("hidden")).toBe(false);
    expect(document.getElementById("view-changes")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("view-workspace")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("nav-reviews")?.classList.contains("nav-btn--on")).toBe(true);
    expect(currentView()).toBe("reviews");
    expect(calls.at(-1)).toBe(false);
  });

  it("shows the Tracker page and hides every other route", () => {
    const calls = stubBridge();
    showView("workspace");

    showView("tracker");

    expect(document.getElementById("view-tracker")?.hasAttribute("hidden")).toBe(false);
    expect(document.getElementById("view-reviews")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("view-workspace")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("nav-tracker")?.classList.contains("nav-btn--on")).toBe(true);
    expect(currentView()).toBe("tracker");
    expect(calls.at(-1)).toBe(false);
  });

  it("shows the Office route, hides the hosted view and keeps Workspace highlighted", () => {
    const calls = stubBridge();
    showView("workspace");

    showView("office");

    expect(document.getElementById("view-office")?.hasAttribute("hidden")).toBe(false);
    expect(document.getElementById("view-workspace")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("nav-workspace")?.classList.contains("nav-btn--on")).toBe(true);
    expect(currentView()).toBe("office");
    expect(calls.at(-1)).toBe(false);
    showView("workspace");
    expect(document.getElementById("view-office")?.hasAttribute("hidden")).toBe(true);
    expect(document.getElementById("nav-workspace")?.classList.contains("nav-btn--on")).toBe(true);
    showView("dashboard");
    expect(document.getElementById("nav-workspace")?.classList.contains("nav-btn--on")).toBe(false);
  });

  it("hides the hosted view while the Workspace menu is open, and brings it back after", () => {
    const calls = stubBridge();
    showView("workspace");

    setWorkspaceMenuOpen(true);
    showView("workspace");
    setWorkspaceMenuOpen(false);

    expect(calls).toEqual([true, false, false, true]);
  });

  it("hides the hosted view while the screenshot popover is showing, and brings it back after", () => {
    const calls = stubBridge();
    showView("workspace");

    setScreenshotToastOpen(true);
    setScreenshotToastOpen(false);

    expect(calls).toEqual([true, false, true]);
  });

  it("tells listeners about each route change, and survives one that throws", () => {
    stubBridge();
    const seen: string[] = [];
    const stop = onViewChange(() => {
      throw new Error("boom");
    });
    const stopSeen = onViewChange((name) => seen.push(name));
    showView("office");
    showView("workspace");
    stop();
    stopSeen();
    showView("dashboard");
    expect(seen).toEqual(["office", "workspace"]);
    expect(currentView()).toBe("dashboard");
  });

  it("reports the current view", () => {
    stubBridge();
    showView("changes");

    expect(currentView()).toBe("changes");
  });

  // The trap: a hosted view is a native overlay. Hiding #view-workspace does
  // nothing to it, so every route change must say so explicitly.
  it("shows the hosted view when entering the Workspace", () => {
    const calls = stubBridge();

    showView("workspace");

    expect(calls.at(-1)).toBe(true);
  });

  it("hides the hosted view when leaving the Workspace", () => {
    const calls = stubBridge();
    showView("workspace");

    showView("dashboard");

    expect(calls.at(-1)).toBe(false);
  });

  it("tells main on every route change, not only the workspace ones", () => {
    const calls = stubBridge();

    showView("changes");
    showView("session");

    expect(calls).toEqual([false, false]);
  });

  it("keeps the workspace pages hidden while another machine covers the window", () => {
    const calls = stubBridge();
    showView("workspace");

    setMachineShown(true);
    showView("workspace");
    setMachineShown(false);

    expect(calls).toEqual([true, false, false, true]);
  });

  // app.test.ts's harness does not stub the bridge, and a missing view
  // element is normal in the smaller harnesses.
  it("works with no bridge and a partial DOM", () => {
    document.body.innerHTML = `<div id="view-dashboard"></div><div id="view-changes" hidden></div>`;
    (globalThis as unknown as { window: Window }).window.jarvis = undefined as never;

    expect(() => showView("dashboard")).not.toThrow();
  });
});

describe("setHostedOverlay", () => {
  beforeEach(() => {
    layout();
  });

  it("hides the hosted view while any overlay is open and restores it when the last closes", () => {
    const calls = stubBridge();
    showView("workspace");
    expect(calls.at(-1)).toBe(true);
    setHostedOverlay("inbox", true);
    expect(calls.at(-1)).toBe(false);
    setHostedOverlay("add-person", true);
    setHostedOverlay("inbox", false);
    expect(calls.at(-1)).toBe(false);
    setHostedOverlay("add-person", false);
    expect(calls.at(-1)).toBe(true);
  });
});
