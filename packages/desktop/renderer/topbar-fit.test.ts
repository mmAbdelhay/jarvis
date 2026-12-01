// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
  STATUSBAR_COLLAPSE_ORDER,
  TOPBAR_COLLAPSE_ORDER,
  TOPBAR_COLLAPSED_CLASS,
  fitTopbar,
} from "./topbar-fit.js";

const html = readFileSync("packages/desktop/renderer/index.html", "utf8");
const css = readFileSync("packages/desktop/renderer/styles.css", "utf8");

function loadTopbar(): HTMLElement {
  document.body.innerHTML = html.match(/<div class="topbar">[\s\S]*?\n {2}<\/div>/)?.[0] ?? "";
  return document.querySelector(".topbar") as HTMLElement;
}

function loadStatusbar(): HTMLElement {
  document.body.innerHTML = html.match(/<section id="statusbar"[\s\S]*?<\/section>/)?.[0] ?? "";
  return document.getElementById("statusbar") as HTMLElement;
}

const collapsed = (bar: HTMLElement): string[] =>
  [...bar.querySelectorAll(`.${TOPBAR_COLLAPSED_CLASS}`)].map((el) => el.id || el.className);

describe("fitTopbar on the topbar", () => {
  let bar: HTMLElement;
  beforeEach(() => {
    bar = loadTopbar();
  });

  it("hides nothing when the bar fits", () => {
    expect(fitTopbar(bar, () => false)).toBe(0);
    expect(collapsed(bar)).toEqual([]);
  });

  it("matches a real element for every step", () => {
    for (const selector of TOPBAR_COLLAPSE_ORDER) {
      expect(bar.querySelectorAll(selector).length, selector).toBeGreaterThan(0);
    }
  });

  it("never hides the nav, the bell, History or the avatar", () => {
    fitTopbar(bar, () => true);
    for (const id of ["inbox-button", "history-button", "account-button", "signin-chip"]) {
      expect(bar.querySelector(`#${id}`)?.closest(`.${TOPBAR_COLLAPSED_CLASS}`), id).toBeNull();
    }
    expect(bar.querySelector(".nav")?.closest(`.${TOPBAR_COLLAPSED_CLASS}`)).toBeNull();
  });
});

describe("fitTopbar on the status bar", () => {
  let bar: HTMLElement;
  beforeEach(() => {
    bar = loadStatusbar();
  });

  it("hides in order until the bar fits", () => {
    let budget = 3;
    expect(fitTopbar(bar, () => budget-- > 0, STATUSBAR_COLLAPSE_ORDER)).toBe(3);
    expect(collapsed(bar).sort()).toEqual(["clock-date", "header-net", "remote-pill-text"]);
  });

  it("starts over on each fit, so a wider window gets items back", () => {
    fitTopbar(bar, () => true, STATUSBAR_COLLAPSE_ORDER);
    expect(collapsed(bar).length).toBeGreaterThan(0);
    fitTopbar(bar, () => false, STATUSBAR_COLLAPSE_ORDER);
    expect(collapsed(bar)).toEqual([]);
  });

  it("matches a real element for every step", () => {
    for (const selector of STATUSBAR_COLLAPSE_ORDER) {
      expect(bar.querySelectorAll(selector).length, selector).toBeGreaterThan(0);
    }
  });

  it("never hides the time, Screenshot or Keep awake", () => {
    fitTopbar(bar, () => true, STATUSBAR_COLLAPSE_ORDER);
    for (const id of ["clock-time", "screenshot-button", "awake-button"]) {
      expect(bar.querySelector(`#${id}`)?.closest(`.${TOPBAR_COLLAPSED_CLASS}`), id).toBeNull();
    }
  });
});

describe("the collapsed class", () => {
  it("hides whatever it is on, in either bar", () => {
    expect(css).toMatch(/\.topbar \.topbar-collapsed \{ display: none; \}/);
    expect(css).toMatch(/\.statusbar \.topbar-collapsed \{ display: none; \}/);
  });

  it("the status bar's rule comes after every other .statusbar rule that sets display", () => {
    const at = css.lastIndexOf(".statusbar .topbar-collapsed { display: none; }");
    const after = css.slice(at + 10);
    expect(after).not.toMatch(/\.statusbar [^{]*\{[^}]*display:/);
  });
});
