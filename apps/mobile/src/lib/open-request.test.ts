import { describe, expect, it } from "vitest";
import { readOpenRequest } from "./open-request";

const link = (value: string) => readOpenRequest({ kind: "link", value });

describe("readOpenRequest", () => {
  it("names the site of an https link", () => {
    expect(link("https://GitHub.com/login/device")).toEqual({
      kind: "link",
      url: "https://GitHub.com/login/device",
      host: "github.com",
    });
    expect(link("https://claude.ai:443?x=1")).toMatchObject({ host: "claude.ai" });
    expect(readOpenRequest({ kind: "text", value: "AB12" })).toEqual({
      kind: "text",
      text: "AB12",
    });
  });

  it("refuses what it cannot name honestly", () => {
    expect(link("http://github.com")).toBeUndefined();
    expect(link("https://github.com@evil.com/")).toBeUndefined();
    expect(link("https://github.com\\@evil.com")).toBeUndefined();
    expect(link("https://exa mple.com")).toBeUndefined();
    expect(link("intent://x")).toBeUndefined();
    expect(readOpenRequest({ kind: "text", value: "" })).toBeUndefined();
    expect(readOpenRequest(null)).toBeUndefined();
  });
});
