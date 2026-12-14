// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { isTextTarget } from "./chat-scroll.js";

describe("isTextTarget", () => {
  it("is true for fields the End key belongs to", () => {
    document.body.innerHTML = `<input id="a"><textarea id="b"></textarea><div id="c" contenteditable="true"><b id="d"></b></div><button id="e"></button><div id="f"></div>`;
    const el = (id: string) => document.getElementById(id);
    expect(isTextTarget(el("a"))).toBe(true);
    expect(isTextTarget(el("b"))).toBe(true);
    expect(isTextTarget(el("c"))).toBe(true);
    expect(isTextTarget(el("d"))).toBe(true);
    expect(isTextTarget(el("e"))).toBe(false);
    expect(isTextTarget(el("f"))).toBe(false);
    expect(isTextTarget(null)).toBe(false);
  });
});
