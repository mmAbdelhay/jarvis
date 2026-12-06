import { describe, expect, it } from "vitest";
import { captionRows, engineNotice } from "./call-extras-view";
import { SELF_KEY } from "./call-extras-store";

const line = (login: string, id: number, text: string, final: boolean) => ({
  login,
  id,
  text,
  final,
  lang: "ar",
});

describe("captionRows", () => {
  it("shows the translation as the main line with the original under it", () => {
    const rows = captionRows([line("bob", 1, "مرحبا", true)], { "bob:1": "Hello" });
    expect(rows).toEqual([
      { key: "bob:1", login: "bob", primary: "Hello", original: "مرحبا", final: true },
    ]);
  });

  it("keeps the original while interim and when there is no translation", () => {
    expect(captionRows([line("bob", 1, "مر", false)], { "bob:1": "x" })[0]).toMatchObject({
      primary: "مر",
    });
    expect(captionRows([line("bob", 2, "hi", true)], {})[0]).toEqual({
      key: "bob:2",
      login: "bob",
      primary: "hi",
      final: true,
    });
  });

  it("marks mine and shows only the newest rows", () => {
    const rows = captionRows(
      [line("a", 1, "1", true), line("b", 1, "2", true), line(SELF_KEY, 1, "3", true)],
      {},
    );
    expect(rows.map((r) => r.login)).toEqual(["b", null]);
  });
});

describe("engineNotice", () => {
  it("is quiet unless the recognizer failed", () => {
    expect(engineNotice("idle")).toBeUndefined();
    expect(engineNotice("running")).toBeUndefined();
    expect(engineNotice({ error: "unavailable" })).toBe("call.cc.unavailable");
    expect(engineNotice({ error: "no-language-pack" })).toBe("call.cc.nolang");
    expect(engineNotice({ error: "permission" })).toBe("call.cc.permission");
    expect(engineNotice({ error: "failed" })).toBe("call.cc.failed");
  });
});
