// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { hostPlatform, keyLabel } from "./keys.js";
import type { ProjectRow } from "./workspace-tree-model.js";
import {
  clampColumnWidth,
  type ColumnState,
  createWorkspaceColumn,
  loadColumnState,
  saveColumnState,
} from "./workspace-column.js";

const KEY = "jarvis.workspaceColumn";
const DEFAULTS: ColumnState = { width: undefined, strip: false, collapsed: [], bookmarks: false };

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("clampColumnWidth", () => {
  it.each([
    [100, 180],
    [180, 180],
    [300, 300],
    [480, 480],
    [900, 480],
  ])("makes %i into %i", (width, expected) => {
    expect(clampColumnWidth(width)).toBe(expected);
  });

  it.each([
    [900, 150, 720],
    [100, 150, 180],
    [900, 80, 384],
    [100, 80, 180],
    [900, 200, 900],
  ])("makes %i into %i at a scale of %i", (width, scale, expected) => {
    expect(clampColumnWidth(width, scale)).toBe(expected);
  });
});

describe("the remembered state", () => {
  it.each([
    ["nothing", undefined],
    ["text that does not parse", "{"],
    ["null", "null"],
    ["a list", "[]"],
    [
      "wrong types",
      JSON.stringify({ width: "300", strip: 1, collapsed: "acme", bookmarks: "yes" }),
    ],
  ])("falls back to the defaults on %s", (_what, stored) => {
    if (stored !== undefined) window.localStorage.setItem(KEY, stored);
    expect(loadColumnState()).toEqual(DEFAULTS);
  });

  it("does not lose the good fields to a bad one", () => {
    const stored = { width: null, strip: true, collapsed: ["acme", 7], bookmarks: true };
    window.localStorage.setItem(KEY, JSON.stringify(stored));
    expect(loadColumnState()).toEqual({
      width: undefined,
      strip: true,
      collapsed: ["acme"],
      bookmarks: true,
    });
  });

  it("clamps a stored width to what the largest scale allows", () => {
    window.localStorage.setItem(KEY, JSON.stringify({ width: 9000 }));
    expect(loadColumnState().width).toBe(960);
    window.localStorage.setItem(KEY, JSON.stringify({ width: 20 }));
    expect(loadColumnState().width).toBe(180);
  });

  it("saves no width for a column never dragged", () => {
    saveColumnState({ ...DEFAULTS, strip: true });
    expect(JSON.parse(window.localStorage.getItem(KEY) ?? "")).not.toHaveProperty("width");
    expect(loadColumnState()).toEqual({ ...DEFAULTS, strip: true });
  });

  it("gives back what was saved", () => {
    const state = { width: 301, strip: true, collapsed: ["b", "a"], bookmarks: true };
    saveColumnState(state);
    expect(loadColumnState()).toEqual(state);
  });

  it("keeps the 200 projects folded last", () => {
    const names = Array.from({ length: 203 }, (_, i) => `p${i}`);
    saveColumnState({ ...DEFAULTS, collapsed: names });
    expect(loadColumnState().collapsed).toEqual(names.slice(3));
  });

  it("never throws when the storage does", () => {
    const refuse = () => {
      throw new Error("denied");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    expect(loadColumnState()).toEqual(DEFAULTS);
    expect(() => saveColumnState(DEFAULTS)).not.toThrow();
  });
});

describe("the column's words", () => {
  it("exist in both languages", () => {
    for (const say of [MESSAGES.columnShrink, MESSAGES.columnExpand]) {
      expect(say("Ctrl+Shift+B", "en")).not.toBe(say("Ctrl+Shift+B", "ar"));
      expect(say("Ctrl+Shift+B", "en")).toContain("Ctrl+Shift+B");
      expect(say("Ctrl+Shift+B", "ar")).toContain("Ctrl+Shift+B");
    }
    expect(MESSAGES.columnWidth("en")).not.toBe(MESSAGES.columnWidth("ar"));
    expect(MESSAGES.columnProjects("en")).not.toBe(MESSAGES.columnProjects("ar"));
  });
});

describe("createWorkspaceColumn", () => {
  const row = (project: string, over: Partial<ProjectRow> = {}): ProjectRow => ({
    project,
    expanded: true,
    selected: false,
    tabs: [],
    ...over,
  });
  const actions = {
    selectProject: vi.fn(),
    releaseKeys: vi.fn(() => (document.activeElement as HTMLElement).blur()),
    resized: vi.fn(),
    remember: vi.fn(),
  };
  let state: ColumnState;
  let viewWidth: number;
  let view: ReturnType<typeof createWorkspaceColumn>;

  const get = (selector: string): HTMLElement => {
    const found = document.querySelector<HTMLElement>(selector);
    if (found === null) throw new Error(`no ${selector}`);
    return found;
  };
  const column = () => get("#column");
  const shrink = () => get(".workspace-column-shrink");
  const expand = () => get(".workspace-column-expand");
  const handle = () => get(".workspace-column-handle");
  const badges = () => [...document.querySelectorAll<HTMLElement>(".workspace-column-badge")];
  const width = () => column().style.getPropertyValue("--workspace-column-width");
  const now = () => handle().getAttribute("aria-valuenow");
  const mouse = (target: EventTarget, type: string, clientX = 0, buttons = 1) => {
    const event = new MouseEvent(type, { clientX, buttons, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  const press = (key: string) =>
    handle().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

  function mount(over: Partial<ColumnState> = {}, scale?: number): void {
    document.body.innerHTML = `
      <div id="view"><div id="column">
        <div id="head"><select id="switcher"></select></div>
        <div id="tree"><div id="row" tabindex="0"></div></div>
        <div id="foot"><span id="status"></span></div>
      </div></div><input id="terminal" />`;
    state = { ...DEFAULTS, ...over };
    get("#view").getBoundingClientRect = () => new DOMRect(0, 0, viewWidth, 600);
    column().getBoundingClientRect = () => new DOMRect(100, 0, 240, 600);
    view = createWorkspaceColumn(
      { column: column(), foot: get("#foot"), status: get("#status") },
      state,
      actions,
      scale,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    viewWidth = 1600;
    mount();
  });
  afterEach(() => view.dispose());

  describe("the edge", () => {
    it("starts at the remembered width and says so", () => {
      mount({ width: 300 });
      expect(width()).toBe("300px");
      expect(handle().getAttribute("role")).toBe("separator");
      expect(handle().getAttribute("aria-orientation")).toBe("vertical");
      expect(handle().getAttribute("aria-label")).toBe(MESSAGES.columnWidth(PRIMARY_LANGUAGE));
      expect(handle().tabIndex).toBe(0);
      expect(["min", "now", "max"].map((n) => handle().getAttribute(`aria-value${n}`))).toEqual([
        "180",
        "300",
        "480",
      ]);
    });

    it("follows the pointer on the window, and remembers on release only", () => {
      expect(mouse(handle(), "mousedown", 340).defaultPrevented).toBe(true);
      mouse(window, "mousemove", 420);
      expect(width()).toBe("320px");
      expect(actions.resized).toHaveBeenCalledTimes(1);
      expect(actions.remember).not.toHaveBeenCalled();
      mouse(window, "mousemove", 5000);
      expect(state.width).toBe(480);
      mouse(window, "mouseup");
      expect(actions.remember).toHaveBeenCalledTimes(1);
      mouse(window, "mousemove", 420);
      expect(state.width).toBe(480);
    });

    it("ends a drag whose release was lost, keeping the last width reached", () => {
      mouse(handle(), "mousedown", 340);
      mouse(window, "mousemove", 420);
      mouse(window, "mousemove", 500, 0);
      expect(state.width).toBe(320);
      expect(actions.remember).toHaveBeenCalledTimes(1);
      mouse(window, "mousemove", 500);
      mouse(window, "mouseup");
      expect(state.width).toBe(320);
      expect(actions.remember).toHaveBeenCalledTimes(1);
    });

    it("ends a drag when the strip takes over, keeping the last width reached", () => {
      mouse(handle(), "mousedown", 340);
      mouse(window, "mousemove", 420);
      view.toggleStrip();
      expect(actions.remember).toHaveBeenCalledTimes(1);
      mouse(window, "mousemove", 500);
      mouse(window, "mouseup");
      expect(state.width).toBe(320);
      expect(actions.remember).toHaveBeenCalledTimes(1);
    });

    it("drops a drag with the column, writing and saving nothing more", () => {
      mouse(handle(), "mousedown", 340);
      mouse(window, "mousemove", 420);
      view.dispose();
      actions.resized.mockClear();
      mouse(window, "mousemove", 500);
      mouse(window, "mouseup");
      expect(width()).toBe("");
      expect(state.width).toBe(320);
      expect(actions.resized).not.toHaveBeenCalled();
      expect(actions.remember).not.toHaveBeenCalled();
    });

    it("measures from the other side in right-to-left", () => {
      column().style.direction = "rtl";
      mouse(handle(), "mousedown", 100);
      mouse(window, "mousemove", 40);
      mouse(window, "mouseup");
      expect(state.width).toBe(300);
    });

    it("moves by 16px with the arrows, mirrored in right-to-left", () => {
      press("ArrowRight");
      expect(state.width).toBe(256);
      press("ArrowLeft");
      press("ArrowLeft");
      expect(state.width).toBe(224);
      column().style.direction = "rtl";
      press("ArrowLeft");
      expect(state.width).toBe(240);
      expect(now()).toBe("240");
      expect(actions.resized).toHaveBeenCalledTimes(4);
      expect(actions.remember).toHaveBeenCalledTimes(4);
    });

    it("forgets the dragged width on a double-click", () => {
      mount({ width: 400 });
      mouse(handle(), "dblclick");
      expect(width()).toBe("240px");
      expect(state.width).toBeUndefined();
      expect(actions.remember).toHaveBeenCalledTimes(1);
      expect(actions.resized).toHaveBeenCalledTimes(1);
    });

    it("says half the view in a narrow window, and leaves the remembered width", () => {
      mount({ width: 400 });
      viewWidth = 600;
      view.fit();
      expect(now()).toBe("300");
      expect(handle().getAttribute("aria-valuemax")).toBe("300");
      press("ArrowRight");
      mouse(handle(), "mousedown", 400);
      mouse(window, "mousemove", 900);
      mouse(window, "mouseup");
      expect(state.width).toBe(400);
      press("ArrowLeft");
      expect(state.width).toBe(284);
    });

    it.each([
      [100, "240px"],
      [150, "360px"],
      [80, "192px"],
    ])("starts a column never dragged, at a scale of %i, at %s", (scale, expected) => {
      mount({}, scale);
      expect(width()).toBe(expected);
      expect(`${now()}px`).toBe(expected);
      expect(state.width).toBeUndefined();
    });

    it("keeps a dragged width at any scale", () => {
      mount({ width: 300 });
      for (const scale of [80, 150, 200]) {
        view.setScale(scale);
        expect(width()).toBe("300px");
      }
    });

    it("follows the scale until it is dragged, in what it says too", () => {
      const said = () => ["min", "now", "max"].map((n) => handle().getAttribute(`aria-value${n}`));
      view.setScale(150);
      expect(width()).toBe("360px");
      expect(said()).toEqual(["180", "360", "720"]);
      press("ArrowRight");
      expect(state.width).toBe(376);
      view.setScale(100);
      expect(said()).toEqual(["180", "376", "480"]);
      mouse(handle(), "dblclick");
      expect(width()).toBe("240px");
      view.setScale(150);
      expect(width()).toBe("360px");
    });

    it("limits a width too wide for the scale on screen only", () => {
      mount({ width: 700 }, 150);
      view.setScale(100);
      expect(width()).toBe("480px");
      expect(now()).toBe("480");
      press("ArrowRight");
      expect(state.width).toBe(700);
      view.setScale(150);
      expect(width()).toBe("700px");
    });

    it("lets a drag reach the scaled maximum, and half a narrow view at most", () => {
      mount({}, 150);
      mouse(handle(), "mousedown", 340);
      mouse(window, "mousemove", 5000);
      mouse(window, "mouseup");
      expect(state.width).toBe(720);
      viewWidth = 1000;
      view.fit();
      expect(now()).toBe("500");
      expect(handle().getAttribute("aria-valuemax")).toBe("500");
    });

    it("takes no step under 3px for a drag, and saves nothing for it", () => {
      mouse(handle(), "mousedown", 337);
      mouse(window, "mousemove", 339);
      mouse(window, "mousemove", 335);
      mouse(window, "mouseup");
      expect(state.width).toBeUndefined();
      expect(actions.resized).not.toHaveBeenCalled();
      expect(actions.remember).not.toHaveBeenCalled();
    });

    it.each([
      ["ltr", 337, 347],
      ["rtl", 103, 93],
    ])("moves the edge by as much as the pointer, wherever it was held (%s)", (dir, from, to) => {
      column().style.direction = dir;
      mouse(handle(), "mousedown", from);
      mouse(window, "mousemove", to);
      expect(state.width).toBe(250);
      // Once it is a drag, small steps count.
      mouse(window, "mousemove", to + Math.sign(from - to));
      expect(state.width).toBe(249);
      mouse(window, "mouseup");
      expect(actions.remember).toHaveBeenCalledTimes(1);
    });

    it("counts neither the strip nor a click on the edge as a drag", () => {
      view.toggleStrip();
      view.toggleStrip();
      mouse(handle(), "mousedown", 340);
      mouse(window, "mouseup");
      expect(actions.remember).toHaveBeenCalled();
      expect(state.width).toBeUndefined();
    });

    it("leaves the keyboard where it was when dragged, taking it off a row", () => {
      get("#terminal").focus();
      mouse(handle(), "mousedown", 340);
      mouse(window, "mouseup");
      expect(actions.releaseKeys).not.toHaveBeenCalled();
      get("#row").focus();
      mouse(handle(), "mousedown", 340);
      mouse(window, "mouseup");
      expect(actions.releaseKeys).toHaveBeenCalledTimes(1);
    });
  });

  describe("the strip", () => {
    const contents = () => ["#head", "#tree", "#foot"].map((id) => get(id).hidden);

    it("replaces everything in the column, and gives it back", () => {
      expect(get(".workspace-column-strip").hidden).toBe(true);
      shrink().click();
      expect(contents()).toEqual([true, true, true]);
      expect(handle().hidden).toBe(true);
      expect(get(".workspace-column-strip").hidden).toBe(false);
      expect(column().classList.contains("workspace-column--strip")).toBe(true);
      expect(state.strip).toBe(true);
      expect(actions.resized).toHaveBeenCalledTimes(1);
      expect(actions.remember).toHaveBeenCalledTimes(1);

      expand().click();
      expect(contents()).toEqual([false, false, false]);
      expect(handle().hidden).toBe(false);
      expect(column().classList.contains("workspace-column--strip")).toBe(false);
      expect(state.strip).toBe(false);
      expect(actions.resized).toHaveBeenCalledTimes(2);
    });

    it("is on from the start when remembered, without saving it again", () => {
      mount({ strip: true });
      expect(contents()).toEqual([true, true, true]);
      expect(actions.remember).not.toHaveBeenCalled();
    });

    it("names both buttons with the shortcut", () => {
      const keys = keyLabel("toggleColumn", hostPlatform());
      expect(shrink().title).toBe(MESSAGES.columnShrink(keys, PRIMARY_LANGUAGE));
      expect(expand().title).toBe(MESSAGES.columnExpand(keys, PRIMARY_LANGUAGE));
      expect(shrink().getAttribute("aria-label")).toBe(shrink().title);
      expect(expand().getAttribute("aria-label")).toBe(expand().title);
    });

    it("moves the focus from one button to the other for the keyboard", () => {
      shrink().focus();
      shrink().click();
      expect(document.activeElement).toBe(expand());
      expand().click();
      expect(document.activeElement).toBe(shrink());
    });

    it("leaves the keyboard with the terminal for a pointer", () => {
      get("#terminal").focus();
      expect(mouse(shrink(), "mousedown").defaultPrevented).toBe(true);
      shrink().click();
      expect(document.activeElement).toBe(get("#terminal"));
      get("#terminal").blur();
      expand().focus();
      mouse(expand(), "mousedown");
      expect(actions.releaseKeys).toHaveBeenCalledTimes(1);
      expand().click();
      expect(document.activeElement).not.toBe(shrink());
    });

    it("takes the focus off a row it hides", () => {
      get("#row").focus();
      view.toggleStrip();
      expect(document.activeElement).toBe(expand());
    });

    it("shows a badge per project, in order, with initial, colour and status", () => {
      view.render([
        row("jarvis", { status: "waiting", selected: true }),
        row("_7up", { status: "done" }),
        row("𝒳-ray"),
        row("--"),
      ]);
      expect(
        badges().map((b) => b.querySelector(".workspace-column-initial")?.textContent),
      ).toEqual(["j", "7", "𝒳", "?"]);
      expect(badges().map((b) => b.dataset["status"])).toEqual([
        "waiting",
        "done",
        undefined,
        undefined,
      ]);
      expect(badges().map((b) => b.querySelector(".workspace-tree-mark") !== null)).toEqual([
        true,
        true,
        false,
        false,
      ]);
      const said = MESSAGES.treeRowName(
        ["jarvis", MESSAGES.treeStatus("waiting", PRIMARY_LANGUAGE)],
        PRIMARY_LANGUAGE,
      );
      expect(badges()[0]?.getAttribute("aria-label")).toBe(said);
      expect(badges()[0]?.title).toBe(said);
      expect(badges()[2]?.title).toBe("𝒳-ray");
      expect(badges().map((b) => b.getAttribute("aria-current"))).toEqual([
        "true",
        null,
        null,
        null,
      ]);
      expect(badges()[0]?.style.getPropertyValue("--tab-color")).not.toBe("");
    });

    it("selects a project from its badge, leaving the keyboard to the terminal", () => {
      mount({ strip: true });
      view.render([row("a"), row("b")]);
      const second = badges()[1];
      if (second === undefined) throw new Error("no badge");
      expect(mouse(second, "mousedown").defaultPrevented).toBe(true);
      second.click();
      expect(actions.selectProject).toHaveBeenCalledWith("b");
    });

    it("keeps a badge, and its focus, across renders and reorders", () => {
      mount({ strip: true });
      view.render([row("a"), row("b")]);
      const [first] = badges();
      first?.focus();
      view.render([row("b"), row("a", { status: "idle" })]);
      expect(badges()[1]).toBe(first);
      expect(document.activeElement).toBe(first);
      view.render([row("b")]);
      expect(badges()).toHaveLength(1);
      expect(document.activeElement).toBe(expand());
    });

    it("marks the expand button while the status line has an error", async () => {
      const status = get("#status");
      const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
      const plain = expand().title;
      status.textContent = "starting…";
      await settle();
      expect(expand().title).toBe(plain);

      status.textContent = "no <b>docker</b>";
      status.classList.add("workspace-tool-status--error");
      await settle();
      expect(expand().classList.contains("workspace-column-expand--error")).toBe(true);
      expect(expand().title).toContain("no <b>docker</b>");
      expect(expand().getAttribute("aria-label")).toBe(expand().title);

      status.textContent = "";
      await settle();
      expect(expand().classList.contains("workspace-column-expand--error")).toBe(false);
      expect(expand().title).toBe(plain);
    });
  });

  it("leaves the column as it found it", () => {
    view.toggleStrip();
    view.dispose();
    expect([...document.querySelectorAll("#column *")].map((element) => element.id)).toEqual([
      "head",
      "switcher",
      "tree",
      "row",
      "foot",
      "status",
    ]);
    expect(["#head", "#tree", "#foot"].map((id) => get(id).hidden)).toEqual([false, false, false]);
    expect(column().className).toBe("");
  });
});
