// @vitest-environment jsdom
import { expect, it } from "vitest";
import { chatHeight, el } from "./dom.js";

it("gives the chat's height in an element's own pixels, which a zoomed column makes larger", () => {
  const chat = el("section", "agent-chat");
  const inside = el("div");
  chat.append(inside);
  expect(chatHeight(inside)).toBe(0);
  Object.defineProperty(chat, "clientHeight", { value: 900 });
  expect(chatHeight(inside)).toBe(900);
  Object.defineProperty(inside, "currentCSSZoom", { value: 1.5 });
  expect(chatHeight(inside)).toBe(600);
  expect(chatHeight(el("div"))).toBe(0);
});
