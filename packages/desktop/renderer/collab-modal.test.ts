// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createModal } from "./collab-modal.js";
import { showView } from "./views.js";

let hostCalls: boolean[];
const made: ReturnType<typeof createModal>[] = [];
function modal(name: string) {
  const host = document.createElement("div");
  host.hidden = true;
  const dialog = document.createElement("div");
  const input = document.createElement("input");
  dialog.append(input);
  host.append(dialog);
  document.body.append(host);
  const onClose = vi.fn();
  const m = createModal({ host, dialog, hostKey: name, onClose });
  made.push(m);
  return { m, host, onClose };
}
const esc = (): void => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
};

beforeEach(() => {
  document.body.innerHTML = "";
  hostCalls = [];
  (window as unknown as { jarvis: unknown }).jarvis = {
    setWorkspaceVisible: (v: boolean) => {
      hostCalls.push(v);
      return Promise.resolve();
    },
  };
});
afterEach(() => {
  for (const m of made.splice(0)) m.hide();
  (window as unknown as { jarvis: unknown }).jarvis = undefined;
});

describe("modal stack", () => {
  it("opening a second modal closes the first, and only the second is on top", () => {
    const a = modal("a");
    const b = modal("b");
    a.m.show();
    b.m.show();
    expect(a.m.isOpen()).toBe(false);
    expect(a.host.hidden).toBe(true);
    expect(a.onClose).toHaveBeenCalledTimes(1);
    expect(b.m.isTop()).toBe(true);
    esc();
    expect(b.m.isOpen()).toBe(false);
  });

  it("swapping modals never releases the hold in between (no Editor flash)", () => {
    const a = modal("a");
    const b = modal("b");
    a.m.show();
    hostCalls.length = 0;
    b.m.show();
    expect(hostCalls.every((v) => v === false)).toBe(true);
  });

  it("Esc closes only the open one in any open and close order", () => {
    const a = modal("a");
    const b = modal("b");
    b.m.show();
    a.m.show();
    expect(b.m.isOpen()).toBe(false);
    esc();
    expect(a.m.isOpen()).toBe(false);
    expect(a.onClose).toHaveBeenCalledTimes(1);
    expect(b.onClose).toHaveBeenCalledTimes(1);
    b.m.show();
    b.m.hide();
    a.m.hide();
    expect(a.onClose).toHaveBeenCalledTimes(1);
  });

  it("holds the hosted view while one is open and releases it once none is", () => {
    document.body.innerHTML =
      '<div id="view-workspace"></div><div id="view-dashboard"></div><div id="view-people" hidden></div>';
    showView("workspace");
    expect(hostCalls.at(-1)).toBe(true);
    const a = modal("a");
    const b = modal("b");
    a.m.show();
    expect(hostCalls.at(-1)).toBe(false);
    b.m.show();
    expect(hostCalls.at(-1)).toBe(false);
    b.m.hide();
    expect(hostCalls.at(-1)).toBe(true);
    expect(a.m.isTop()).toBe(false);
  });
});
