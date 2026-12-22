import { describe, expect, it } from "vitest";
import type { TrayTarget } from "../src/tray.js";
import { type TrayPages, wireTrayOpen } from "./tray-open.js";

function world() {
  const calls: string[] = [];
  let push: (a: { target: TrayTarget }) => void = () => undefined;
  const pages: TrayPages = {
    thisMachine: () => calls.push("thisMachine"),
    people: () => calls.push("people"),
    activity: () => calls.push("activity"),
    office: () => calls.push("office"),
    settings: () => calls.push("settings"),
    inbox: () => calls.push("inbox"),
    outOfOffice: () => calls.push("outOfOffice"),
  };
  wireTrayOpen({ onTrayOpen: (cb) => (push = cb) }, pages);
  return { calls, push: (target: string) => push({ target: target as TrayTarget }) };
}

describe("a tray menu item's page", () => {
  it("opens People first, so the Activity list has a place to show", () => {
    const w = world();
    w.push("activity");
    expect(w.calls).toEqual(["thisMachine", "people", "activity"]);
  });

  it.each([
    ["people", "people"],
    ["office", "office"],
    ["settings", "settings"],
    ["inbox", "inbox"],
    ["out-of-office", "outOfOffice"],
  ])("leaves another machine's screen, then opens %s", (target, page) => {
    const w = world();
    w.push(target);
    expect(w.calls).toEqual(["thisMachine", page]);
  });

  it("ignores a page it does not know", () => {
    const w = world();
    w.push("constructor");
    expect(w.calls).toEqual([]);
  });

  it("does nothing on a host without the push", () => {
    expect(() => wireTrayOpen({}, {} as TrayPages)).not.toThrow();
  });
});
