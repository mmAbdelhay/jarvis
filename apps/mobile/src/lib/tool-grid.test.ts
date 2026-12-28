import { describe, expect, it } from "vitest";
import { gridTools } from "./tool-grid";

const tools = ["terminal", "docker", "editor", "cluster", "chat"].map((tool) => ({ tool }));

describe("gridTools", () => {
  it("puts what This phone cannot run last, marked", () => {
    const grid = gridTools(tools, true);
    expect(grid.map((item) => item.tool)).toEqual([
      "terminal",
      "editor",
      "chat",
      "docker",
      "cluster",
    ]);
    expect(grid.map((item) => item.unavailable)).toEqual([false, false, false, true, true]);
  });

  it("leaves a laptop's order alone", () => {
    expect(gridTools(tools, false).every((item) => !item.unavailable)).toBe(true);
    expect(gridTools(tools, false).map((item) => item.tool)).toEqual(tools.map((i) => i.tool));
  });
});
