// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initStatusbar } from "./statusbar.js";

const html = readFileSync("packages/desktop/renderer/index.html", "utf8");
const css = readFileSync("packages/desktop/renderer/styles.css", "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
}

describe("the bottom status bar (markup and layout)", () => {
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  const bar = document.getElementById("statusbar") as HTMLElement;
  const app = document.getElementById("app") as HTMLElement;

  it("is a direct child of #app after every route, so the routes end above it", () => {
    expect(bar.parentElement).toBe(app);
    const children = [...app.children];
    const at = children.indexOf(bar);
    for (const route of app.querySelectorAll(":scope > .main")) {
      expect(children.indexOf(route), route.id).toBeLessThan(at);
    }
    // The workspace page slot the hosted view is pinned to is inside a route, never after the bar.
    const slot = document.getElementById("workspace-page") as HTMLElement;
    expect(bar.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it("is 28px, never grows or shrinks, and #app is the column it sits in", () => {
    const body = rule(".statusbar");
    expect(body).toMatch(/flex:\s*none/);
    expect(body).toMatch(/\bheight:\s*28px/);
    expect(body).toMatch(/background:\s*var\(--surface-dim\)/);
    expect(body).toMatch(/border-top:\s*1px solid var\(--hairline\)/);
    expect(body).toMatch(/font:\s*11px var\(--font-mono\)/);
    expect(css).toMatch(/#app \{[^}]*flex-direction: column/);
  });

  it("stands down with the topbar while a page holds full screen", () => {
    expect(css).toMatch(/body\.page-fullscreen \.statusbar \{ display: none; \}/);
  });

  it("holds the machine facts in the design's order, with their old ids", () => {
    const ids = [
      "topbar-metrics",
      "header-cpu",
      "header-mem",
      "header-disk",
      "header-net",
      "topbar-danger-dot",
      "voice-state",
      "remote-pill",
      "running-pill",
      "header-prayer",
      "battery-chip",
      "clock-date",
      "clock-time",
      "screenshot-button",
      "awake-button",
    ];
    const found = ids.map((id) => document.getElementById(id));
    for (const [i, el] of found.entries()) expect(el?.closest("#statusbar"), ids[i]).toBe(bar);
    for (let i = 1; i < found.length; i++) {
      const prev = found[i - 1] as HTMLElement;
      const next = found[i] as HTMLElement;
      if (prev.contains(next)) continue;
      expect(
        prev.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${ids[i - 1]} before ${ids[i]}`,
      ).toBeTruthy();
    }
  });
});

describe("initStatusbar", () => {
  const original = globalThis.ResizeObserver;
  afterEach(() => {
    globalThis.ResizeObserver = original;
    vi.unstubAllGlobals();
  });

  it("reports the workspace bounds after the first layout and whenever the bar's height changes", () => {
    const observers: (() => void)[] = [];
    globalThis.ResizeObserver = class {
      constructor(private cb: () => void) {
        observers.push(() => this.cb());
      }
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
    } as unknown as typeof ResizeObserver;
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    document.body.innerHTML = `<footer id="statusbar"></footer>`;
    const bar = document.getElementById("statusbar") as HTMLElement;
    let height = 28;
    bar.getBoundingClientRect = () => ({ height }) as DOMRect;
    const report = vi.fn();

    initStatusbar(bar, report);
    for (const frame of frames.splice(0)) frame(0);
    expect(report).toHaveBeenCalledTimes(1);

    // The observers: [topbar-fit's, this module's]. Only the latter reports.
    const resized = observers.at(-1) as () => void;
    resized();
    expect(report).toHaveBeenCalledTimes(2);
    resized();
    expect(report).toHaveBeenCalledTimes(2);
    height = 0;
    resized();
    expect(report).toHaveBeenCalledTimes(3);
  });

  it("does nothing without the bar", () => {
    const report = vi.fn();
    initStatusbar(null, report);
    expect(report).not.toHaveBeenCalled();
  });
});
