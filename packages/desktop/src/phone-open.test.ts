import { describe, expect, it } from "vitest";
import { phoneOpenRequest } from "./phone-open.js";

describe("phoneOpenRequest", () => {
  it("takes an https link and a text to copy", () => {
    const url = "https://github.com/login/device";
    expect(phoneOpenRequest({ op: "open", url })).toEqual({ kind: "link", value: url });
    expect(phoneOpenRequest({ op: "copy", text: "AB12-CD34" })).toEqual({
      kind: "text",
      value: "AB12-CD34",
    });
  });

  it("refuses everything else", () => {
    for (const request of [
      { op: "open", url: "http://github.com" },
      { op: "open", url: "file:///etc/passwd" },
      { op: "open", url: "intent://x#Intent;end" },
      { op: "open", url: "https://a.com/ b" },
      { op: "open", url: `https://a.com/${"x".repeat(4096)}` },
      { op: "copy", text: "" },
      { op: "copy", text: 4 },
      { op: "acquire" },
    ]) {
      expect(phoneOpenRequest(request)).toBeUndefined();
    }
  });
});
