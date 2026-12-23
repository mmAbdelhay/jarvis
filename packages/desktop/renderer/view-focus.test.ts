// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restoreFocusOnReturn } from "./view-focus.js";
import { showView } from "./views.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const focusTerminal = vi.fn();
let stop = (): void => {};

/** What a click on a top button does: it takes the focus, then switches. */
function go(name: "people" | "workspace" | "todos"): void {
  $(`nav-${name}`).focus();
  showView(name);
}

beforeEach(() => {
  focusTerminal.mockClear();
  (window as unknown as { jarvis: unknown }).jarvis = {};
  document.body.innerHTML = `
    <button id="nav-people"></button><button id="nav-workspace"></button><button id="nav-todos"></button>
    <div id="view-people"><textarea id="message"></textarea><button id="row"></button></div>
    <div id="view-workspace" hidden>
      <div class="terminal-split"><textarea id="shell"></textarea></div>
      <input id="address" /></div>
    <div id="view-todos" hidden></div>
    <div role="dialog"><button id="in-dialog"></button></div>`;
  stop = restoreFocusOnReturn(focusTerminal);
  showView("people");
});
afterEach(() => stop());

describe("coming back to a view", () => {
  it("gives People's message box the keys and the caret back", () => {
    const message = $("message") as HTMLTextAreaElement;
    message.value = "half typed";
    message.focus();
    message.setSelectionRange(4, 4);
    go("todos");
    go("people");
    expect(document.activeElement).toBe(message);
    expect(message.selectionStart).toBe(4);
  });

  it("asks the terminal tab to take the keys, never the shell's own field", () => {
    showView("workspace");
    $("shell").focus();
    go("people");
    focusTerminal.mockClear();
    go("workspace");
    expect(focusTerminal).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe($("shell"));
  });

  it("gives another Workspace field the keys back", () => {
    showView("workspace");
    $("address").focus();
    go("people");
    focusTerminal.mockClear();
    go("workspace");
    expect(document.activeElement).toBe($("address"));
    expect(focusTerminal).not.toHaveBeenCalled();
  });

  it("passes over a field that has gone, is hidden or is disabled", () => {
    const message = $("message") as HTMLTextAreaElement;
    message.focus();
    go("todos");
    message.disabled = true;
    go("people");
    expect(document.activeElement).toBe($("nav-people"));
    message.disabled = false;
    go("todos");
    message.remove();
    go("people");
    expect(document.activeElement).toBe($("nav-people"));
  });

  it("leaves the keys with an open dialog", () => {
    $("message").focus();
    go("todos");
    $("in-dialog").focus();
    showView("people");
    expect(document.activeElement).toBe($("in-dialog"));
  });
});
