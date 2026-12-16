// @vitest-environment jsdom
//
// The main nav as icon tiles (design/collab/beta2/nav-icons.html, option C,
// Office way 1): an icon over a small label, the Workspace tile a split
// control with the Tabs | Office menu, counts as pills, and a 58 px top bar.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { applyStaticChrome, setNavLabel } from "./changes.js";
import { initTopbar } from "./statusbar.js";
import { TOPBAR_COLLAPSE_ORDER, TOPBAR_COLLAPSED_CLASS, fitTopbar } from "./topbar-fit.js";
import { showView } from "./views.js";
import { initWorkspaceMenu } from "./workspace-menu.js";

const html = readFileSync("packages/desktop/renderer/index.html", "utf8");
const css = readFileSync("packages/desktop/renderer/styles.css", "utf8");
const design = readFileSync("design/collab/beta2/nav-icons.html", "utf8");

const TILES = [
  ["nav-dashboard", "i-dash"],
  ["nav-people", "i-people"],
  ["nav-changes", "i-changes"],
  ["nav-reviews", "i-reviews"],
  ["nav-tracker", "i-tracker"],
  ["nav-todos", "i-todos"],
  ["nav-session", "i-session"],
  ["nav-workspace", "i-work"],
  ["nav-settings", "i-settings"],
] as const;

/** The inner markup of one of the design's <symbol>s, attribute-normalised. */
function symbolPaths(id: string): string[] {
  const inner = new RegExp(`<symbol id="${id}"[^>]*>([\\s\\S]*?)</symbol>`).exec(design)?.[1];
  if (inner === undefined) throw new Error(`design has no #${id}`);
  const box = document.createElement("div");
  box.innerHTML = `<svg>${inner}</svg>`;
  return [...(box.firstElementChild?.children ?? [])].map(
    (el) => `${el.tagName}:${[...el.attributes].map((a) => `${a.name}=${a.value}`).join(",")}`,
  );
}

function iconPaths(svg: Element | null | undefined): string[] {
  return [...(svg?.children ?? [])].map(
    (el) => `${el.tagName}:${[...el.attributes].map((a) => `${a.name}=${a.value}`).join(",")}`,
  );
}

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
}

function loadBody(): void {
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
}

const $ = (id: string): HTMLElement => {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`missing #${id}`);
  return found;
};

describe("the nav tiles (markup)", () => {
  beforeEach(loadBody);

  it("lists the nine tiles in the design's order, each with the design's icon over a label", () => {
    const nav = document.querySelector(".topbar .nav") as HTMLElement;
    const ids = [...nav.querySelectorAll(".nav-tile")].map((el) => el.id);
    expect(ids).toEqual(TILES.map(([id]) => id));
    for (const [id, symbol] of TILES) {
      const tile = $(id);
      expect(tile.tagName, id).toBe("BUTTON");
      const svg = tile.firstElementChild;
      expect(svg?.tagName.toLowerCase(), id).toBe("svg");
      expect(svg?.getAttribute("aria-hidden"), id).toBe("true");
      expect(svg?.getAttribute("viewBox"), id).toBe("0 0 24 24");
      expect(iconPaths(svg), id).toEqual(symbolPaths(symbol));
      // The label comes after the icon, so it sits under it.
      expect(svg?.nextElementSibling?.classList.contains("nav-label"), id).toBe(true);
    }
  });

  it("gives every tile an accessible name and a tooltip", () => {
    for (const [id] of TILES) {
      const tile = $(id);
      const label = tile.querySelector(".nav-label")?.textContent ?? "";
      expect(label, id).not.toBe("");
      expect(tile.getAttribute("aria-label"), id).toBe(label);
      expect(tile.title, id).toBe(label);
    }
    expect($("nav-workspace-more").getAttribute("aria-label")).not.toBeNull();
  });

  it("keeps the Workspace split: the tile, its chevron, and the Office pill on the pair", () => {
    const split = document.querySelector(".nav-split") as HTMLElement;
    expect($("nav-workspace").parentElement).toBe(split);
    expect($("nav-workspace-more").parentElement).toBe(split);
    expect($("nav-workspace-more").getAttribute("aria-haspopup")).toBe("menu");
    // The count is the tile's pill now, not a badge inside the chevron.
    expect($("nav-office-dot").parentElement).toBe(split);
    expect($("nav-workspace-more").contains($("nav-office-dot"))).toBe(false);
    expect($("nav-reviews").contains($("nav-reviews-count"))).toBe(true);
    expect($("nav-settings").contains($("nav-settings-dot"))).toBe(true);
  });

  it("gives the menu's Tabs and Office their icons, with the Office count", () => {
    expect(iconPaths($("nav-menu-tabs").querySelector("svg"))).toEqual(symbolPaths("i-tabs"));
    expect(iconPaths($("nav-menu-office").querySelector("svg"))).toEqual(symbolPaths("i-office"));
    expect($("nav-menu-office").contains($("nav-office-count"))).toBe(true);
  });
});

describe("the nav tiles (behaviour)", () => {
  beforeEach(loadBody);

  it("marks the active tile, and only it, with the on class and aria-current", () => {
    showView("reviews");
    expect($("nav-reviews").classList.contains("nav-btn--on")).toBe(true);
    expect($("nav-reviews").getAttribute("aria-current")).toBe("page");
    for (const [id] of TILES.filter(([id]) => id !== "nav-reviews")) {
      expect($(id).classList.contains("nav-btn--on"), id).toBe(false);
      expect($(id).hasAttribute("aria-current"), id).toBe(false);
    }
    // The Office route lights the Workspace tile.
    showView("office");
    expect($("nav-workspace").getAttribute("aria-current")).toBe("page");
    expect($("nav-reviews").hasAttribute("aria-current")).toBe(false);
    showView("dashboard");
  });

  it("shows the Office count on the Workspace tile and in the menu", () => {
    const menu = initWorkspaceMenu({ openTabs: vi.fn(), openOffice: vi.fn(), language: "en" });
    menu?.setHands(3);
    expect($("nav-office-dot").hidden).toBe(false);
    expect($("nav-office-dot").textContent).toBe("3");
    expect($("nav-office-count").textContent).toBe("3");
    // The menu items keep their icons when their labels are written.
    expect($("nav-menu-tabs").querySelector("svg")).not.toBeNull();
    expect($("nav-menu-office").querySelector(".nav-menu-label")?.textContent).toBe(
      MESSAGES.officeMenuOffice("en"),
    );
    menu?.setHands(0);
    expect($("nav-office-dot").hidden).toBe(true);
  });

  it("writes the labels from messages.ts without dropping the icons", () => {
    applyStaticChrome();
    const words = {
      "nav-dashboard": MESSAGES.navDashboard(PRIMARY_LANGUAGE),
      "nav-people": MESSAGES.navPeople(PRIMARY_LANGUAGE),
      "nav-changes": MESSAGES.navChanges(PRIMARY_LANGUAGE),
      "nav-reviews": MESSAGES.navReviews(PRIMARY_LANGUAGE),
      "nav-tracker": MESSAGES.navTracker(PRIMARY_LANGUAGE),
      "nav-session": MESSAGES.navSession(PRIMARY_LANGUAGE),
      "nav-workspace": MESSAGES.navWorkspace(PRIMARY_LANGUAGE),
      "nav-settings": MESSAGES.navSettings(PRIMARY_LANGUAGE),
    };
    for (const [id, word] of Object.entries(words)) {
      expect($(id).querySelector("svg"), id).not.toBeNull();
      expect($(id).querySelector(".nav-label")?.textContent, id).toBe(word);
      expect($(id).getAttribute("aria-label"), id).toBe(word);
    }
    // The pills survive too.
    expect($("nav-reviews").contains($("nav-reviews-count"))).toBe(true);
    expect($("nav-settings").contains($("nav-settings-dot"))).toBe(true);
  });

  it("has every label in English and Arabic", () => {
    for (const key of [
      "navDashboard",
      "navPeople",
      "navChanges",
      "navReviews",
      "navTracker",
      "navSession",
      "navWorkspace",
      "navSettings",
    ] as const) {
      const en = MESSAGES[key]("en");
      const ar = MESSAGES[key]("ar");
      expect(en, key).not.toBe("");
      expect(ar, key).toMatch(/[؀-ۿ]/);
    }
  });

  it("names a tile in Arabic", () => {
    setNavLabel($("nav-settings"), MESSAGES.navSettings("ar"));
    expect($("nav-settings").querySelector(".nav-label")?.textContent).toBe("الإعدادات");
    expect($("nav-settings").getAttribute("aria-label")).toBe("الإعدادات");
    expect($("nav-settings").querySelector("svg")).not.toBeNull();
  });
});

describe("the nav tiles on a narrow window", () => {
  beforeEach(loadBody);

  it("hides the tile labels before anything else", () => {
    expect(TOPBAR_COLLAPSE_ORDER[0]).toBe(".nav-label");
    const bar = document.querySelector(".topbar") as HTMLElement;
    let budget = 1;
    expect(fitTopbar(bar, () => budget-- > 0)).toBe(1);
    const hidden = [...bar.querySelectorAll(`.${TOPBAR_COLLAPSED_CLASS}`)];
    expect(hidden.length).toBe(TILES.length);
    expect(hidden.every((el) => el.classList.contains("nav-label"))).toBe(true);
    // The tiles, their icons and names, the chevron, the bell and the avatar stay.
    for (const [id] of TILES) {
      expect($(id).closest(`.${TOPBAR_COLLAPSED_CLASS}`), id).toBeNull();
      expect($(id).getAttribute("aria-label"), id).not.toBe("");
    }
    for (const id of ["nav-workspace-more", "inbox-button", "account-button"]) {
      expect($(id).closest(`.${TOPBAR_COLLAPSED_CLASS}`), id).toBeNull();
    }
    expect(bar.querySelector(".brand")?.classList.contains(TOPBAR_COLLAPSED_CLASS)).toBe(false);
  });

  it("narrows the tiles once their labels are hidden", () => {
    expect(css).toMatch(
      /\.nav:has\(\.nav-label\.topbar-collapsed\) \.nav-btn \{[^}]*min-width: 40px; padding: 0 4px/,
    );
    // No id or other heavier selector on the Workspace tile outranks that rule.
    expect(css).not.toMatch(/#nav-workspace[^{]*\{[^}]*min-width/);
  });
});

describe("the nav tiles (styles)", () => {
  it("draws tiles ~70 px wide, 46 px tall, radius 10, in a 58 px bar", () => {
    const tile = rule(".nav-btn");
    expect(tile).toMatch(/min-width: 70px/);
    expect(tile).toMatch(/height: 46px/);
    expect(tile).toMatch(/border-radius: 10px/);
    expect(tile).toMatch(/flex-direction: column/);
    const bars = [...css.matchAll(/^\.topbar \{[^}]*?\bheight: (\d+)px/gm)].map((m) => m[1]);
    expect(bars.at(-1)).toBe("58");
    expect(css).toMatch(/--topbar-h: 58px;/);
  });

  it("uses the accent only for the selected tile and the counts", () => {
    expect(rule(".nav-btn--on,\n.nav-btn--on:hover")).toMatch(
      /background: var\(--accent-quiet\); color: var\(--accent-text\)/,
    );
    expect(rule(".nav-btn:hover")).toMatch(/background: var\(--surface-alt\)/);
    expect(rule(".nav-btn:hover")).not.toMatch(/accent/);
    expect(rule(".nav .nav-count")).toMatch(/background: var\(--accent\)/);
  });

  it("lays out for either direction: logical insets only on the nav", () => {
    for (const selector of [".nav .nav-count", ".nav .nav-dot", ".nav-btn--more", ".nav-split"]) {
      const body = rule(selector);
      expect(body, selector).not.toBe("");
      expect(body, selector).not.toMatch(
        /(?:^|[\s;])(left|right|margin-left|margin-right|padding-left|padding-right):/,
      );
    }
  });

  it("starts the overlays under the taller bar", () => {
    expect(css).toMatch(/\.addp-scrim \{ position: fixed; inset: var\(--topbar-h\) 0 0 0;/);
    expect(css).toMatch(/\.inbox-sheet \{ position: fixed; inset: var\(--topbar-h\) 0 0 0;/);
  });
});

describe("initTopbar", () => {
  const original = globalThis.ResizeObserver;
  afterEach(() => {
    globalThis.ResizeObserver = original;
    vi.unstubAllGlobals();
  });

  it("re-reports the workspace bounds when the bar's height changes", () => {
    const observers: (() => void)[] = [];
    globalThis.ResizeObserver = class {
      constructor(private cb: () => void) {
        observers.push(() => this.cb());
      }
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
    } as unknown as typeof ResizeObserver;
    vi.stubGlobal("requestAnimationFrame", () => 0);
    document.body.innerHTML = `<div class="topbar"></div>`;
    const bar = document.querySelector(".topbar") as HTMLElement;
    let height = 58;
    bar.getBoundingClientRect = () => ({ height }) as DOMRect;
    const report = vi.fn();

    initTopbar(bar, report);
    // The observers: [topbar-fit's, this module's]. Only the latter reports.
    const resized = observers.at(-1) as () => void;
    resized();
    expect(report).toHaveBeenCalledTimes(1);
    resized();
    expect(report).toHaveBeenCalledTimes(1);
    height = 0;
    resized();
    expect(report).toHaveBeenCalledTimes(2);
  });

  it("does nothing without the bar", () => {
    const report = vi.fn();
    initTopbar(null, report);
    expect(report).not.toHaveBeenCalled();
  });
});
