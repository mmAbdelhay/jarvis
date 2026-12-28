import { describe, expect, it } from "vitest";
import { parsePaneAttention } from "./pane-attention.js";

describe("parsePaneAttention", () => {
  const good = {
    paneKey: "tab-1",
    agent: "copilot",
    project: "shop",
    question: "Run it?",
    options: ["Yes", "No"],
  };

  it("keeps a whole question and drops the extra keys", () => {
    expect(parsePaneAttention([{ ...good, keys: "y" }])).toEqual([good]);
  });

  it("takes what the question is about and its digest, and works without them", () => {
    const full = { ...good, about: ["rm -rf build"], digest: "ab_-1" };
    expect(parsePaneAttention([full])).toEqual([full]);
    expect(parsePaneAttention([{ ...good, about: 3, digest: "a b" }])).toEqual([good]);
  });

  it("drops what is not a question with a choice", () => {
    expect(
      parsePaneAttention([
        { ...good, options: ["Yes"] },
        { ...good, options: ["Yes", 2] },
        { ...good, paneKey: "" },
        null,
      ]),
    ).toEqual([]);
    expect(parsePaneAttention("nonsense")).toEqual([]);
  });
});
