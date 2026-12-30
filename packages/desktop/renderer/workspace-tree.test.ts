// @vitest-environment jsdom
import type { WorkspaceTab } from "@jarvis/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { setPoppedTabs } from "./popped.js";
import type { AgentRow, ProjectRow, TabRow } from "./workspace-tree-model.js";
import { createWorkspaceTree } from "./workspace-tree.js";

const tab = (id: string, over: Partial<WorkspaceTab> = {}): WorkspaceTab => ({
  id,
  project: "alpha",
  url: "",
  kind: "terminal",
  title: id,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: undefined,
  hasPlayingVideo: false,
  pageFullscreen: false,
  suspended: false,
  ...over,
});
const tabRow = (id: string, over: Partial<TabRow> = {}): TabRow => ({
  tab: tab(id),
  unavailable: false,
  agents: [],
  ...over,
});
const project = (name: string, over: Partial<ProjectRow> = {}): ProjectRow => ({
  project: name,
  expanded: true,
  selected: false,
  tabs: [],
  ...over,
});
const agent = (paneKey: string, over: Partial<AgentRow> = {}): AgentRow => ({
  paneKey,
  name: "Codex",
  status: "idle",
  unavailable: false,
  ...over,
});

let host: HTMLElement;
let chips: Map<string, HTMLElement>;
let unread: number;
let chipClicks: string[];
let tree: ReturnType<typeof createWorkspaceTree>;
const actions = {
  selectProject: vi.fn(),
  toggleProject: vi.fn(),
  newTab: vi.fn(),
  openAgent: vi.fn(),
  chipFor: ({ id }: WorkspaceTab) => {
    let chip = chips.get(id);
    if (chip === undefined) {
      chip = document.createElement("div");
      chip.className = "workspace-tab";
      chip.textContent = id;
      chip.addEventListener("click", () => chipClicks.push(id));
      chips.set(id, chip);
    }
    return chip;
  },
  roomUnread: () => unread,
  releaseKeys: vi.fn(() => (document.activeElement as HTMLElement | null)?.blur()),
  tabMenu: vi.fn(),
};

const all = () => [...host.querySelectorAll<HTMLElement>("[role=treeitem]")];
const shown = () => all().filter((row) => !row.hidden);
const row = (index: number): HTMLElement => {
  const found = shown()[index];
  if (found === undefined) throw new Error(`no row ${index}`);
  return found;
};
const within = (index: number, selector: string) => row(index).querySelector<HTMLElement>(selector);
const label = (index: number) => row(index).getAttribute("aria-label") ?? "";
const press = (key: string) =>
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
const focusedRow = () => shown().indexOf(document.activeElement as HTMLElement);

beforeEach(() => {
  vi.clearAllMocks();
  setPoppedTabs([]);
  chips = new Map();
  chipClicks = [];
  unread = 0;
  document.body.innerHTML = `<div id="tree"></div>`;
  host = document.getElementById("tree") as HTMLElement;
  tree = createWorkspaceTree(host, actions);
});
afterEach(() => tree.dispose());

describe("a project row", () => {
  beforeEach(() => tree.render([project("alpha", { tabs: [tabRow("t1")] })]));

  it("only folds from its arrow", () => {
    within(0, ".workspace-tree-arrow")?.click();
    expect(actions.toggleProject).toHaveBeenCalledExactlyOnceWith("alpha");
    expect(actions.selectProject).not.toHaveBeenCalled();
    expect(actions.newTab).not.toHaveBeenCalled();
  });

  it("only switches from its name", () => {
    within(0, ".workspace-tree-name")?.click();
    expect(actions.selectProject).toHaveBeenCalledExactlyOnceWith("alpha");
    expect(actions.toggleProject).not.toHaveBeenCalled();
    expect(actions.newTab).not.toHaveBeenCalled();
  });

  it("only offers the menu from +, at the button's lower edge", () => {
    const add = within(0, ".workspace-tree-add");
    if (add !== null) add.getBoundingClientRect = () => new DOMRect(200.4, 10, 20, 20.3);
    add?.click();
    expect(actions.newTab).toHaveBeenCalledExactlyOnceWith("alpha", 200, 30);
    expect(actions.selectProject).not.toHaveBeenCalled();
    expect(actions.toggleProject).not.toHaveBeenCalled();
    expect(add?.getAttribute("aria-label")).toBe(MESSAGES.treeNewTab("alpha", PRIMARY_LANGUAGE));
  });

  it("offers the same menu from a right-click on its name, at the pointer", () => {
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: 60,
      clientY: 14,
    });
    within(0, ".workspace-tree-name")?.dispatchEvent(event);
    expect(actions.newTab).toHaveBeenCalledExactlyOnceWith("alpha", 60, 14);
    expect(event.defaultPrevented).toBe(true);
    expect(actions.selectProject).not.toHaveBeenCalled();
    expect(actions.toggleProject).not.toHaveBeenCalled();
  });

  it("shows its tab count while folded, and hides its tabs", () => {
    expect(within(0, ".workspace-tree-count")).toBeNull();
    tree.render([project("alpha", { expanded: false, tabs: [tabRow("t1"), tabRow("t2")] })]);
    expect(shown()).toHaveLength(1);
    expect(within(0, ".workspace-tree-count")?.textContent).toBe("(2)");
    expect(label(0)).toContain("2 tabs");
  });

  it("names the personal browser as the switcher does", () => {
    tree.render([project("__personal__")]);
    expect(within(0, ".workspace-tree-name")?.textContent).toBe("Personal");
  });
});

describe("tree semantics", () => {
  it("levels rows and says which can fold", () => {
    tree.render([
      project("alpha", {
        tabs: [tabRow("t1", { agents: [agent("t1"), agent("t1:p2")] })],
      }),
      project("beta", { expanded: false, tabs: [tabRow("t2")] }),
      project("empty"),
    ]);
    expect(host.getAttribute("role")).toBe("tree");
    expect(
      shown().map((item) => [item.getAttribute("aria-level"), item.getAttribute("aria-expanded")]),
    ).toEqual([
      ["1", "true"],
      ["2", null],
      ["3", null],
      ["3", null],
      ["1", "false"],
      ["1", null],
    ]);
  });

  it("marks the active tab's row as selected", () => {
    actions.chipFor(tab("t2")).classList.add("workspace-tab--on");
    tree.render([project("alpha", { tabs: [tabRow("t1"), tabRow("t2")] })]);
    expect(shown().map((item) => item.getAttribute("aria-selected"))).toEqual([
      null,
      "false",
      "true",
    ]);
    // The one row Tab lands on.
    expect(shown().map((item) => item.tabIndex)).toEqual([-1, -1, 0]);
  });
});

describe("status", () => {
  it.each(["waiting", "working", "done", "idle"] as const)("shows %s, in words too", (status) => {
    tree.render([
      project("alpha", {
        status,
        tabs: [
          tabRow("t1", {
            status,
            agents: [agent("t1", { status }), agent("t1:p2")],
          }),
        ],
      }),
    ]);
    for (const index of [0, 1, 2]) {
      expect(row(index).dataset["status"]).toBe(status);
      expect(within(index, ".workspace-tree-mark")).not.toBeNull();
      expect(label(index)).toContain(MESSAGES.treeStatus(status, PRIMARY_LANGUAGE));
    }
  });

  it("has no mark without an agent", () => {
    tree.render([
      project("alpha", {
        status: "idle",
        tabs: [tabRow("t1", { status: "idle" })],
      }),
    ]);
    tree.render([project("alpha", { tabs: [tabRow("t1")] })]);
    expect(host.querySelector(".workspace-tree-mark")).toBeNull();
    expect(row(1).dataset["status"]).toBeUndefined();
    expect(label(1)).toBe("t1");
  });

  it("says when a status could not be read", () => {
    tree.render([
      project("alpha", {
        tabs: [tabRow("t1", { status: "idle", unavailable: true })],
      }),
    ]);
    const words = MESSAGES.treeStatusUnavailable(PRIMARY_LANGUAGE);
    expect(label(1)).toContain(words);
    expect(within(1, ".workspace-tree-mark")?.title).toBe(words);
  });

  it("answers a hover with the question, as text", () => {
    const question = `<img src=x onerror="boom()"> Run it?`;
    tree.render([
      project("alpha", {
        status: "waiting",
        tabs: [
          tabRow("t1", {
            status: "waiting",
            question,
            agents: [agent("t1", { status: "waiting", question }), agent("t1:p2")],
          }),
        ],
      }),
    ]);
    expect([row(0).title, row(1).title, row(2).title]).toEqual([question, question, question]);
    expect(host.querySelector("img")).toBeNull();
  });

  it("changes in place, leaving rows, chips and an open rename alone", () => {
    const rows = (status: "working" | "done") => [
      project("alpha", {
        status,
        tabs: [tabRow("t1", { status }), tabRow("t2")],
      }),
    ];
    tree.render(rows("working"));
    const before = all();
    const mark = within(1, ".workspace-tree-mark");
    const input = document.createElement("input");
    chips.get("t1")?.replaceChildren(input);
    input.focus();
    input.value = "half ty";

    tree.render(rows("done"));

    expect(all()).toEqual(before);
    expect(within(1, ".workspace-tree-mark")).toBe(mark);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("half ty");
  });

  it("does not move a rename when rows come and go around it", () => {
    tree.render([project("alpha", { tabs: [tabRow("t1"), tabRow("t2")] })]);
    const input = document.createElement("input");
    chips.get("t2")?.replaceChildren(input);
    input.focus();
    tree.render([
      project("new", { tabs: [tabRow("t9")] }),
      project("alpha", { tabs: [tabRow("t0"), tabRow("t2"), tabRow("t3")] }),
    ]);
    expect(document.activeElement).toBe(input);
    expect(shown().map((item) => item.getAttribute("aria-label"))).toEqual([
      "new",
      "t9",
      "alpha",
      "t0",
      "t2",
      "t3",
    ]);
  });
});

describe("agent rows", () => {
  beforeEach(() =>
    tree.render([
      project("alpha", {
        tabs: [tabRow("t1", { agents: [agent("t1", { name: "" }), agent("t1:p2")] })],
      }),
    ]),
  );

  it("are named, with words of their own for an agent the watcher has no name for", () => {
    expect(within(2, ".workspace-tree-name")?.textContent).toBe(
      MESSAGES.officeAnAgent(PRIMARY_LANGUAGE),
    );
    expect(within(3, ".workspace-tree-name")?.textContent).toBe("Codex");
  });

  it("open their pane", () => {
    row(3).click();
    expect(actions.openAgent).toHaveBeenCalledExactlyOnceWith("t1", "t1:p2");
    expect(chipClicks).toEqual([]);
  });
});

describe("a tab row", () => {
  it("opens its tab once, wherever it is clicked", () => {
    tree.render([project("alpha", { tabs: [tabRow("t1", { status: "idle" })] })]);
    chips.get("t1")?.click();
    within(1, ".workspace-tree-mark")?.click();
    expect(chipClicks).toEqual(["t1", "t1"]);
  });

  it("says that its tab is in another window", () => {
    setPoppedTabs(["t1"]);
    tree.render([project("alpha", { tabs: [tabRow("t1")] })]);
    expect(label(1)).toContain(MESSAGES.popoutTabMark(PRIMARY_LANGUAGE));
  });

  it("counts a room's unread messages, and no other tab's", () => {
    const rows = [
      project("alpha", {
        tabs: [tabRow("t1", { tab: tab("t1", { kind: "room" }) }), tabRow("t2")],
      }),
    ];
    unread = 120;
    tree.render(rows);
    expect(within(1, ".workspace-tree-unread")?.textContent).toBe("99+");
    expect(label(1)).toContain(MESSAGES.treeUnread(120, PRIMARY_LANGUAGE));
    expect(within(2, ".workspace-tree-unread")).toBeNull();
    unread = 0;
    tree.render(rows);
    expect(within(1, ".workspace-tree-unread")).toBeNull();
  });
});

describe("the selected project", () => {
  it("is the current one, in words too", () => {
    tree.render([project("alpha", { selected: true }), project("beta")]);
    expect(shown().map((item) => item.getAttribute("aria-current"))).toEqual(["true", null]);
    tree.render([project("alpha"), project("beta", { selected: true })]);
    expect(shown().map((item) => item.getAttribute("aria-current"))).toEqual([null, "true"]);
  });
});

describe("a tab's label", () => {
  it("leaves out the project its row is already under", () => {
    tree.render([
      project("alpha", {
        tabs: [
          tabRow("t1", { tab: tab("t1", { title: "alpha — Terminal" }) }),
          tabRow("t2", { tab: tab("t2", { customTitle: "alpha — mine" }) }),
        ],
      }),
    ]);
    expect([label(1), label(2)]).toEqual(["Terminal", "alpha — mine"]);
  });
});

describe("the pointer", () => {
  /** A press as the browser makes it: mousedown, then, unless prevented,
   *  focus on the nearest thing that takes it. */
  const pressOn = (target: HTMLElement | null) => {
    const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    target?.dispatchEvent(event);
    if (!event.defaultPrevented) {
      target?.closest<HTMLElement>("input, button, [tabindex]")?.focus();
    }
    return event;
  };
  const chip = () => chips.get("t1") ?? null;
  const end = (type: string, target: EventTarget | null = chip()) =>
    target?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  beforeEach(() => {
    tree.render([
      project("alpha", { tabs: [tabRow("t1", { agents: [agent("t1"), agent("t1:p2")] })] }),
    ]);
  });

  it.each([
    ["the arrow", () => within(0, ".workspace-tree-arrow")],
    ["+", () => within(0, ".workspace-tree-add")],
    ["an agent row", () => row(2)],
    ["a tab", chip],
  ])("never leaves the keys in the tree after a press on %s", (_name, target) => {
    pressOn(target());
    end("mouseup", target());
    expect(host.contains(document.activeElement)).toBe(false);
  });

  it("gives back keys that the keyboard had brought here", () => {
    row(0).focus();
    expect(actions.releaseKeys).not.toHaveBeenCalled();
    pressOn(within(0, ".workspace-tree-arrow"));
    expect(actions.releaseKeys).toHaveBeenCalled();
    expect(host.contains(document.activeElement)).toBe(false);
  });

  // Preventing the press would stop the drag it may be the start of.
  it("lets a press on a tab go on to a drag", () => {
    expect(pressOn(chip()).defaultPrevented).toBe(false);
  });

  // Chromium cancels a drag when the focus moves under the press.
  it.each([
    ["mouseup", false],
    ["mouseup", true],
    ["dragend", false],
    ["dragend", true],
  ])("moves no focus from a press on a tab until its %s (keys here: %s)", (type, keysHere) => {
    if (keysHere) row(0).focus();
    pressOn(chip());
    expect(focusedRow()).toBe(1);
    expect(host.hasAttribute("data-pressed")).toBe(true);
    tree.render([project("alpha", { tabs: [tabRow("t1", { status: "working" })] })]);
    expect(focusedRow()).toBe(1);
    expect(actions.releaseKeys).not.toHaveBeenCalled();
    end(type);
    expect(actions.releaseKeys).toHaveBeenCalledTimes(1);
    expect(host.contains(document.activeElement)).toBe(false);
    expect(host.hasAttribute("data-pressed")).toBe(false);
  });

  it("hears a release anywhere in the window, once", () => {
    pressOn(chip());
    end("mouseup", window);
    expect(actions.releaseKeys).toHaveBeenCalledTimes(1);
    row(0).focus();
    end("mouseup", window);
    end("dragend", window);
    expect(actions.releaseKeys).toHaveBeenCalledTimes(1);
    expect(focusedRow()).toBe(0);
  });

  // The native menu this opens takes the release for itself.
  it("does not wait for the release of another button, which drags nothing", () => {
    row(0).focus();
    const event = new MouseEvent("mousedown", { button: 2, bubbles: true, cancelable: true });
    chip()?.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(actions.releaseKeys).toHaveBeenCalledTimes(1);
    expect(host.hasAttribute("data-pressed")).toBe(false);
  });

  it("ends a press that turned into the menu", () => {
    pressOn(chip());
    end("contextmenu");
    expect(actions.releaseKeys).toHaveBeenCalledTimes(1);
  });

  it("forgets a press when the tree goes", () => {
    pressOn(chip());
    tree.dispose();
    end("mouseup", window);
    end("dragend", window);
    expect(actions.releaseKeys).not.toHaveBeenCalled();
    expect(host.hasAttribute("data-pressed")).toBe(false);
  });

  it("leaves a rename its own presses", () => {
    const input = document.createElement("input");
    chips.get("t1")?.replaceChildren(input);
    input.focus();
    pressOn(input);
    expect(document.activeElement).toBe(input);
    expect(actions.releaseKeys).not.toHaveBeenCalled();
  });

  it("leaves the keys with a rename opened during a press", () => {
    pressOn(chip());
    const input = document.createElement("input");
    chips.get("t1")?.replaceChildren(input);
    input.focus();
    end("mouseup");
    expect(actions.releaseKeys).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it("does not mistake later keyboard focus for its own", () => {
    pressOn(chip());
    end("mouseup");
    row(0).focus();
    expect(focusedRow()).toBe(0);
  });
});

// Chromium turns both the Menu key and Shift+F10 into this event, on
// whatever has the focus.
describe("the menu key", () => {
  it("opens a tab's menu at its row", () => {
    tree.render([project("alpha", { tabs: [tabRow("t1")] })]);
    row(1).getBoundingClientRect = () => new DOMRect(4.4, 30, 200, 27.8);
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    row(1).dispatchEvent(event);
    expect(actions.tabMenu).toHaveBeenCalledExactlyOnceWith("t1", 4, 58);
    expect(event.defaultPrevented).toBe(true);
    expect(actions.newTab).not.toHaveBeenCalled();
  });

  it("opens a project's new-tab menu at its row", () => {
    tree.render([project("alpha", { tabs: [tabRow("t1")] })]);
    row(0).getBoundingClientRect = () => new DOMRect(4.4, 2, 200, 27.8);
    row(0).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(actions.newTab).toHaveBeenCalledExactlyOnceWith("alpha", 4, 30);
    expect(actions.tabMenu).not.toHaveBeenCalled();
  });
});

describe("the keyboard", () => {
  const rows = (expanded = true) => [
    project("alpha", {
      expanded,
      tabs: [tabRow("t1", { agents: [agent("t1"), agent("t1:p2")] }), tabRow("t2")],
    }),
    project("beta"),
  ];
  beforeEach(() => {
    tree.render(rows());
    row(0).focus();
  });

  it("moves with Up and Down, stopping at the ends", () => {
    press("ArrowUp");
    expect(focusedRow()).toBe(0);
    press("ArrowDown");
    press("ArrowDown");
    expect(focusedRow()).toBe(2);
    press("ArrowUp");
    expect(focusedRow()).toBe(1);
    expect(shown().filter((item) => item.tabIndex === 0)).toEqual([row(1)]);
  });

  it("skips the tabs of a folded project", () => {
    tree.render(rows(false));
    press("ArrowDown");
    expect(label(focusedRow())).toBe("beta");
  });

  it("folds with Left and unfolds with Right", () => {
    press("ArrowLeft");
    expect(actions.toggleProject).toHaveBeenCalledExactlyOnceWith("alpha");
    tree.render(rows(false));
    press("ArrowLeft");
    expect(actions.toggleProject).toHaveBeenCalledTimes(1);
    press("ArrowRight");
    expect(actions.toggleProject).toHaveBeenCalledTimes(2);
  });

  it("goes in with Right and out with Left", () => {
    press("ArrowRight");
    press("ArrowRight");
    expect(focusedRow()).toBe(2);
    press("ArrowRight");
    expect(focusedRow()).toBe(2);
    press("ArrowLeft");
    expect(focusedRow()).toBe(1);
    press("ArrowLeft");
    expect(focusedRow()).toBe(0);
    expect(actions.toggleProject).not.toHaveBeenCalled();
  });

  describe("in a right-to-left language", () => {
    beforeEach(() => {
      document.documentElement.dir = "rtl";
      document.documentElement.style.direction = "rtl";
    });
    afterEach(() => {
      document.documentElement.removeAttribute("dir");
      document.documentElement.style.removeProperty("direction");
    });

    it("folds with Right and unfolds with Left", () => {
      press("ArrowRight");
      expect(actions.toggleProject).toHaveBeenCalledExactlyOnceWith("alpha");
      tree.render(rows(false));
      press("ArrowRight");
      expect(actions.toggleProject).toHaveBeenCalledTimes(1);
      press("ArrowLeft");
      expect(actions.toggleProject).toHaveBeenCalledTimes(2);
    });

    it("goes in with Left and out with Right", () => {
      press("ArrowLeft");
      press("ArrowLeft");
      expect(focusedRow()).toBe(2);
      press("ArrowRight");
      expect(focusedRow()).toBe(1);
      press("ArrowRight");
      expect(focusedRow()).toBe(0);
      expect(actions.toggleProject).not.toHaveBeenCalled();
    });
  });

  it("opens with Enter, each kind of row its own way", () => {
    press("Enter");
    expect(actions.selectProject).toHaveBeenCalledExactlyOnceWith("alpha");
    row(1).focus();
    press("Enter");
    expect(chipClicks).toEqual(["t1"]);
    row(3).focus();
    press("Enter");
    expect(actions.openAgent).toHaveBeenCalledExactlyOnceWith("t1", "t1:p2");
  });

  it("leaves the + button its own Enter", () => {
    within(0, ".workspace-tree-add")?.focus();
    press("Enter");
    expect(actions.selectProject).not.toHaveBeenCalled();
  });

  it("keeps its place when the rows are reordered", () => {
    row(4).focus();
    const at = document.activeElement;
    tree.render([...rows()].reverse());
    expect(document.activeElement).toBe(at);
  });

  it("falls back to a row that is there when its own goes", () => {
    row(4).focus();
    tree.render([project("alpha")]);
    expect(focusedRow()).toBe(0);
  });
});
