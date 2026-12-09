// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { icon } from "./collab-icons.js";

describe("icon", () => {
  it("builds a decorative stroke svg without text", () => {
    const svg = icon("send", 20);
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(svg.getAttribute("width")).toBe("20");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    expect(svg.getAttribute("fill")).toBe("none");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.textContent).toBe("");
    expect(svg.querySelector("path")).not.toBeNull();
  });
  it("defaults to 16px", () => {
    expect(icon("check").getAttribute("height")).toBe("16");
  });
});
