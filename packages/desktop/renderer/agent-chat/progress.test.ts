// @vitest-environment jsdom
//
// The to-do progress row at the top of an agent pane, and the side panel
// beside the terminal in Term. Both draw from the same agent view in either
// mode; the pane's own refit is doubled.
import type { ChatTodo } from "@jarvis/platform";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAgentProgress,
  onAgentProgress,
  progressForSession,
  refreshAgentProgress,
  STALE_MS,
  setAgentProgress,
} from "../agent-progress.js";
import { agentView, open, press, setup, settle, t, tab } from "./fixture.js";
import { progressOf, stateOf } from "./progress.js";
import { QUIET_TIMEOUT_MS } from "../agent-chat.js";

const TODOS: ChatTodo[] = [
  { text: "Read the failing test", state: "done" },
  { text: "Merge master into beta branch", state: "active" },
  { text: "Run the suite", state: "open" },
];
const ALL_DONE: ChatTodo[] = TODOS.map((todo) => ({ ...todo, state: "done" }));

beforeEach(() => {
  document.body.replaceChildren();
  clearAgentProgress();
});

const row = (host: HTMLElement): HTMLElement => {
  const found = host.querySelector<HTMLElement>(".ac-progress");
  if (found === null) throw new Error("no progress row");
  return found;
};

async function found(view = agentView({ todos: TODOS }), overrides = {}) {
  const s = setup(overrides, view);
  s.chat.focused();
  await settle();
  return s;
}

describe("the counts", () => {
  it("counts done items and names the active one", () => {
    expect(progressOf(TODOS)).toEqual({
      done: 1,
      total: 3,
      current: "Merge master into beta branch",
    });
    expect(progressOf([])).toBeUndefined();
    expect(progressOf(undefined)).toBeUndefined();
  });

  it("is done once every item is, working or not; otherwise working or idle", () => {
    const some = { done: 1, total: 3 };
    expect(stateOf(some, true)).toBe("working");
    expect(stateOf(some, false)).toBe("idle");
    expect(stateOf({ done: 3, total: 3 }, true)).toBe("done");
    expect(stateOf({ done: 3, total: 3 }, false)).toBe("done");
  });
});

describe("the progress row", () => {
  it("is not drawn for a session with no to-do list", async () => {
    const s = await found(agentView());
    expect(row(s.host).hidden).toBe(true);
    expect(s.host.querySelector('[role="progressbar"]')?.closest("[hidden]")).not.toBeNull();
  });

  it("shows in Term: a bar, done/total and the active item, with the accent while working", async () => {
    const s = await found(agentView({ todos: TODOS, working: "Thinking…" }));
    expect(tab(s.host, "term").getAttribute("aria-selected")).toBe("true");
    const progress = row(s.host);
    expect(progress.hidden).toBe(false);
    expect(progress.dataset["state"]).toBe("working");
    expect(progress.querySelector(".ac-progress__count")?.textContent).toBe("1/3");
    const item = progress.querySelector(".ac-progress__item");
    expect(item?.tagName).toBe("BDI");
    expect(item?.textContent).toBe("Merge master into beta branch");
    const bar = progress.querySelector<HTMLElement>('[role="progressbar"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("1");
    expect(bar?.getAttribute("aria-valuemax")).toBe("3");
    expect(bar?.getAttribute("aria-valuemin")).toBe("0");
    expect(bar?.querySelector<HTMLElement>(".ac-progress__fill")?.style.inlineSize).toBe("33%");
    const button = progress.querySelector("button");
    expect(button?.getAttribute("aria-label")).toBe(
      "Progress 1 of 3: Merge master into beta branch",
    );
  });

  it("is muted when the agent is idle, and good when all is done", async () => {
    const s = await found(agentView({ todos: TODOS }));
    expect(row(s.host).dataset["state"]).toBe("idle");
    s.current.view = agentView({ todos: ALL_DONE, working: "Thinking…" });
    s.chat.refresh();
    await settle();
    expect(row(s.host).dataset["state"]).toBe("done");
    expect(row(s.host).querySelector(".ac-progress__count")?.textContent).toBe("3/3");
    expect(row(s.host).querySelector(".ac-progress__item")?.textContent).toBe(
      t("agentChatProgressAllDone"),
    );
    expect(row(s.host).querySelector("button")?.getAttribute("aria-label")).toBe("Progress 3 of 3");
  });

  it("keeps its nodes between updates, so the fill can glide and the focus stays", async () => {
    const s = await found();
    const fill = s.host.querySelector(".ac-progress__fill");
    row(s.host).querySelector("button")?.focus();
    s.current.view = agentView({
      todos: [
        TODOS[0] as ChatTodo,
        { ...(TODOS[1] as ChatTodo), state: "done" },
        TODOS[2] as ChatTodo,
      ],
    });
    s.chat.refresh();
    await settle();
    expect(s.host.querySelector(".ac-progress__fill")).toBe(fill);
    expect(document.activeElement).toBe(row(s.host).querySelector("button"));
    expect((fill as HTMLElement).style.inlineSize).toBe("67%");
  });

  it("shows in Chat too, and goes with the agent", async () => {
    const s = await open(agentView({ todos: TODOS }));
    expect(row(s.host).hidden).toBe(false);
    s.current.view = { kind: "none" };
    s.chat.refresh();
    await settle();
    expect(row(s.host).hidden).toBe(true);
    expect(progressForSession({ id: "x", terminalPaneKey: "t1" })).toBeUndefined();
  });

  it("opens the To-do section and focuses it on a click", async () => {
    const s = await open(agentView({ todos: TODOS }));
    s.storage.setItem("jarvis.agentChatPanel", "hidden");
    s.chat.refresh();
    await settle();
    row(s.host).querySelector("button")?.click();
    const toggle = s.host.querySelector<HTMLElement>('.ac-side [data-key="toggle:todo"]');
    expect(toggle).not.toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(s.storage.getItem("jarvis.agentChatPanel")).toBe("shown");
  });

  it("tells the running pill this pane's counts", async () => {
    await found(agentView({ todos: TODOS, sessionId: "abc" }));
    expect(progressForSession({ id: "ext-9", terminalPaneKey: "t1" })).toEqual({
      sessionId: "abc",
      done: 1,
      total: 3,
    });
    expect(progressForSession({ id: "abc" })?.done).toBe(1);
    expect(progressForSession({ id: "other" })).toBeUndefined();
  });
});

describe("the side panel in Term", () => {
  it("shows beside the terminal, the same panel as Chat's, and refits the terminal", async () => {
    const refitTerm = vi.fn();
    const s = await found(agentView({ todos: TODOS }), { refitTerm });
    const side = s.host.querySelector<HTMLElement>(".ac-termside");
    expect(side?.hidden).toBe(false);
    expect(side?.querySelector('.ac-side [data-section="todo"]')).not.toBeNull();
    expect(s.host.dataset["termSide"]).toBe("on");
    expect(refitTerm).toHaveBeenCalledTimes(1);

    // Chat takes the same panel into its own layout; the terminal's goes.
    tab(s.host, "chat").click();
    expect(side?.hidden).toBe(true);
    expect(s.host.dataset["termSide"]).toBeUndefined();
    expect(s.host.querySelector(".agent-chat .ac-side")).not.toBeNull();
    tab(s.host, "term").click();
    expect(side?.querySelector(".ac-side")).not.toBeNull();
    expect(side?.hidden).toBe(false);
    expect(refitTerm).toHaveBeenCalledTimes(2);
  });

  it("closes and opens from the header toggle, refitting each time, remembered apart from Chat", async () => {
    const refitTerm = vi.fn();
    const s = await found(agentView({ todos: TODOS }), { refitTerm });
    const toggle = s.q<HTMLButtonElement>(".agent-bar .ac-panel-toggle");
    expect(toggle.hidden).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    toggle.click();
    expect(s.q<HTMLElement>(".ac-termside").hidden).toBe(true);
    expect(s.host.dataset["termSide"]).toBeUndefined();
    expect(refitTerm).toHaveBeenCalledTimes(2);
    expect(s.storage.getItem("jarvis.agentTermPanel")).toBe("hidden");
    expect(s.storage.getItem("jarvis.agentChatPanel")).toBeNull();

    // Chat still shows its panel: the two modes remember apart.
    tab(s.host, "chat").click();
    expect(s.q<HTMLElement>(".agent-chat .ac-side").hidden).toBe(false);
    tab(s.host, "term").click();
    expect(s.q<HTMLElement>(".ac-termside").hidden).toBe(true);

    toggle.click();
    expect(s.q<HTMLElement>(".ac-termside").hidden).toBe(false);
    expect(refitTerm).toHaveBeenCalledTimes(3);
    expect(s.storage.getItem("jarvis.agentTermPanel")).toBe("shown");
  });

  it("starts hidden when it was left hidden, and the progress row still shows", async () => {
    const refitTerm = vi.fn();
    const s = setup({ refitTerm }, agentView({ todos: TODOS }));
    s.storage.setItem("jarvis.agentTermPanel", "hidden");
    s.chat.focused();
    await settle();
    expect(s.q<HTMLElement>(".ac-termside").hidden).toBe(true);
    expect(row(s.host).hidden).toBe(false);
    expect(refitTerm).not.toHaveBeenCalled();
  });

  it("goes, refitting the terminal, when the agent goes", async () => {
    const refitTerm = vi.fn();
    const s = await found(agentView({ todos: TODOS }), { refitTerm });
    s.current.view = { kind: "none" };
    s.chat.refresh();
    await settle();
    expect(s.q<HTMLElement>(".ac-termside").hidden).toBe(true);
    expect(s.host.dataset["termSide"]).toBeUndefined();
    expect(refitTerm).toHaveBeenCalledTimes(2);
  });

  it("is not drawn in a narrow pane; the row's click then opens the chat's To-do chip", async () => {
    const refitTerm = vi.fn();
    const s = setup({ refitTerm }, agentView({ todos: TODOS }));
    Object.defineProperty(s.host, "clientWidth", { configurable: true, get: () => 700 });
    s.chat.focused();
    await settle();
    expect(s.q<HTMLElement>(".ac-termside").hidden).toBe(true);
    expect(refitTerm).not.toHaveBeenCalled();
    row(s.host).querySelector("button")?.click();
    expect(tab(s.host, "chat").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(s.host.querySelector('.ac-chip[data-section="todo"]'));
    expect(s.q<HTMLElement>(".ac-popover").hidden).toBe(false);
    // Opening the list is not choosing Chat for next time.
    expect(s.storage.getItem("jarvis.agentChatMode")).not.toBe("chat");
  });

  it("hands the keys back to the terminal on Escape", async () => {
    const s = await found();
    const toggle = s.q<HTMLElement>('.ac-termside [data-key="toggle:todo"]');
    toggle.focus();
    const event = press(toggle, "Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(s.focusTerm).toHaveBeenCalledTimes(1);
  });

  it("leaves the pane clean on dispose", async () => {
    const s = await found();
    s.chat.dispose();
    expect(s.host.querySelector(".ac-progress, .ac-termside")).toBeNull();
    expect(s.host.dataset["termSide"]).toBeUndefined();
    expect(progressForSession({ id: "x", terminalPaneKey: "t1" })).toBeUndefined();
  });
});

describe("the running pill's counts", () => {
  it("a pane not on screen reads its agent quietly when asked; one on screen does not", async () => {
    let shown = true;
    const s = await found(agentView({ todos: TODOS }), { isShown: () => shown });
    const calls = s.api.terminalAgentChat.mock.calls.length;
    refreshAgentProgress();
    await settle();
    expect(s.api.terminalAgentChat).toHaveBeenCalledTimes(calls);

    shown = false;
    s.current.view = agentView({ todos: ALL_DONE });
    refreshAgentProgress();
    await settle();
    expect(s.api.terminalAgentChat).toHaveBeenCalledTimes(calls + 1);
    expect(progressForSession({ id: "x", terminalPaneKey: "t1" })).toMatchObject({
      done: 3,
      total: 3,
    });
    expect(row(s.host).dataset["state"]).toBe("done");

    // Gone with the pane: asking again reads nothing.
    s.chat.dispose();
    refreshAgentProgress();
    await settle();
    expect(s.api.terminalAgentChat).toHaveBeenCalledTimes(calls + 1);
  });

  it("leaves out a count not read for a while, and a fresh read brings it back", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      const counts = { sessionId: "s", done: 2, total: 4 };
      setAgentProgress("p", counts);
      expect(progressForSession({ id: "e", terminalPaneKey: "p" })?.done).toBe(2);
      now.mockReturnValue(1_000_000 + STALE_MS + 1);
      expect(progressForSession({ id: "e", terminalPaneKey: "p" })).toBeUndefined();
      expect(progressForSession({ id: "s" })).toBeUndefined();
      // The same counts read again count as fresh.
      setAgentProgress("p", counts);
      expect(progressForSession({ id: "e", terminalPaneKey: "p" })?.done).toBe(2);
    } finally {
      now.mockRestore();
    }
  });

  it("brings back a hidden idle pane's count on hover after it went stale, and says so", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(5_000_000);
    try {
      let shown = true;
      const s = await found(agentView({ todos: TODOS }), { isShown: () => shown });
      shown = false;
      const heard = vi.fn();
      const stop = onAgentProgress(heard);
      now.mockReturnValue(5_000_000 + STALE_MS + 1);
      expect(progressForSession({ id: "e", terminalPaneKey: "t1" })).toBeUndefined();
      // The same counts, read again on hover: the pill must redraw.
      refreshAgentProgress();
      await settle();
      expect(heard).toHaveBeenCalledTimes(1);
      expect(progressForSession({ id: "e", terminalPaneKey: "t1" })?.done).toBe(1);
      stop();
      s.chat.dispose();
    } finally {
      now.mockRestore();
    }
  });

  it("frees the next quiet read when one never answers, and ignores it if it does", async () => {
    let shown = true;
    const s = await found(agentView({ todos: TODOS }), { isShown: () => shown });
    shown = false;
    let answerLate: ((view: unknown) => void) | undefined;
    s.api.terminalAgentChat.mockImplementationOnce(
      () => new Promise((resolve) => (answerLate = resolve)),
    );
    const calls = s.api.terminalAgentChat.mock.calls.length;
    refreshAgentProgress();
    refreshAgentProgress();
    await settle();
    expect(s.api.terminalAgentChat).toHaveBeenCalledTimes(calls + 1);
    s.timers.advance(QUIET_TIMEOUT_MS);
    s.current.view = agentView({ todos: ALL_DONE });
    refreshAgentProgress();
    await settle();
    expect(s.api.terminalAgentChat).toHaveBeenCalledTimes(calls + 2);
    expect(progressForSession({ id: "e", terminalPaneKey: "t1" })?.done).toBe(3);
    answerLate?.(agentView({ todos: TODOS }));
    await settle();
    expect(progressForSession({ id: "e", terminalPaneKey: "t1" })?.done).toBe(3);
  });
});

describe("a session still being read", () => {
  it("keeps the last list for the same session, never for a new one in the same pane", async () => {
    const s = await found(agentView({ todos: TODOS, sessionId: "old" }));
    s.current.view = agentView({ sessionId: "old", deriving: true });
    s.chat.refresh();
    await settle();
    expect(row(s.host).hidden).toBe(false);
    expect(progressForSession({ id: "e", terminalPaneKey: "t1" })?.sessionId).toBe("old");

    s.current.view = agentView({ sessionId: "new", deriving: true });
    s.chat.refresh();
    await settle();
    expect(row(s.host).hidden).toBe(true);
    expect(progressForSession({ id: "e", terminalPaneKey: "t1" })).toBeUndefined();
    expect(progressForSession({ id: "old" })).toBeUndefined();
  });
});
